import { NOTATION_CONTROL_PPQ, type ScoreMidiControl } from './midi-control-types.js';
import { notationControlRoutes } from './notation-control-tracks.js';
import { playableInstrumentChange } from './instrument-change-read.js';
import { MidiOutputLimitation } from './midi-output-limitation.js';
import type { captureRouteChecks } from './recording-route-scope.js';
import { hasNativeInstrumentRoute } from './native-instrument-route.js';
import { yieldPlayback } from './playback-steps.js';
import { layoutNoteSelected } from './layout-selection.js';
import { clipsPlaybackSpan, playbackControlProjection, selectedPlaybackSpans, type PlaybackMember } from './layout-selection-playback.js';
import { namedScoreLayout } from './layouts.js';
import {instrument,routedInstrument,partInstruments,boundPartChannels,instrumentPort,playbackInteger as integer} from './playback-instruments.js';
import { Buffer } from 'node:buffer';
import { playbackFine } from './playback-fine.js';
import { hasPlaybackPitch, isSoundingPlaybackNote, playbackDynamicValue, playbackNoteContext, resolvePlaybackNote, playbackDynamics as percent, type PlaybackNoteContext } from './playback-note.js';
import { joinPlaybackTies } from './playback-ties.js';
import { automaticMidiChannel } from './mixed-part-route.js';
import { readNotePlayback } from './note-playback.js';
import { indexPlaybackTies, soundTieAtPass, tieNumber } from './ties.js';
import { allocatePlaybackLanes, declaredInstrumentChannels } from './playback-routing.js';
import { soundInstruction, unsupportedPlayback } from './playback-diagnostic.js';
import { notationMidiTickGrid } from './midi-tick-grid.js';
import Fraction from 'fraction.js';
import { uiMessage, type UiMessageDescriptor } from '../i18n/ui-message.js';
import { writeMidi, type MidiEvent } from 'midi-file';
import type { Element } from '@xmldom/xmldom';
import { MAX_MIDI_ATTACHMENT_BYTES } from '../attachments/contracts.js';
import { MAX_STANDARD_MIDI_EVENTS } from '../attachments/midi.js';
import { throwIfAborted } from '../runtime/host.js';
import { indexMusicXml, type IndexedScoreMeasure, type IndexedScoreNote } from './index.js';
import { parseMusicXml, child, childElements, childText, XML_NAMESPACE } from './xml.js';
import { ScoreError, type ScoreDocument, type ScoreLayout } from './types.js';
import { playbackItinerarySteps, playbackContains } from './playback-itinerary.js';
import { measureTimeline, type MeasureTimeline } from './measure-timeline.js';
import { offsetPlaybackNote, notePositionInRun, occurrenceEdges, playbackRuns, playbackHasTail, playbackContext, playbackNoteOccurrences, restoredPlaybackMaps, type PlaybackRun } from './playback-clock.js';
import { DEFAULT_PLAYBACK_TEMPO, globalControlsAt, playbackPasses } from './global-controls.js';
import { soundingPlaybackPoints, pedalMidiValue, projectsInstrumentField, instrumentControlField } from './playback-control-specs.js';
import { applyGraceTiming, type GraceTimingNote, type PlayedNote } from './midi-export-grace.js';
import { playbackMapChecks } from './midi-export-maps.js';
import { instrumentPatchesByPart } from './note-playback-controls.js';
import { sourceStateCursor, sourceTimelineSteps, sharedChannelChecks, type SourceTimeline, type RecordingInstrumentState } from './midi-export-state.js';
import { scoreMidiSteps, projectScorePerformance } from './midi-export-mixed.js';
import { indexPlaybackBindings } from './playback-bindings.js';
import type { PlaybackEvent } from './source-playback.js';
import { projectedMeterMaps } from './meter-projection.js';

const fail = (message: string | UiMessageDescriptor): never => { throw new ScoreError('unsupported-musicxml', message); };
export interface Instrument { recordingIssues?: ReadonlyMap<string,ScoreError>; id: string; port: number; channel: number; explicit: boolean; program: number; unpitched?: number; bank?: number; volume?: number; pan?: number }
export interface SourceEvent { notationControl?: ScoreMidiControl; recordingIssue?: ScoreError; element?: Element; nodeId?: string; intervalIndex?:number; part: string; measure: number; at: Fraction; key: string; event?: MidiEvent; dynamics?: number; staff?: number | undefined; pass?: number[] | undefined; instrumentId?: string; instrumentPatch?: Element; pedal?: { controller: number; value: number } }
type RecordingInstrumentHistory = Map<string,(RecordingInstrumentState & {at:Fraction; traversal:number})[]>;
export interface TimedEvent { notationControl?: true; restoredState?: RecordingInstrumentState; phase?: number; port?: number; traversal?:number; intervalIndex?:number; at: Fraction; event: MidiEvent; part: string; order: number; instrumentId?: string; sourceControl?: SourceEvent; initial?: boolean; restored?: true }
const passes=playbackPasses;
export { hasDeclaredInstrumentControl, instrumentControlField } from './playback-control-specs.js';
export function hasExplicitInitialControl(value: TimedEvent, declaration: Element | undefined): boolean {
  const field = value.initial ? instrumentControlField(value.event) : undefined;
  const definition = declaration && field && childElements(declaration, 'midi-instrument').find(element => element.getAttribute('id') === value.instrumentId);
  return !!(definition && field && child(definition, field));
}
const fileInstrument: typeof instrument = (element, fallback) => {
  try { return instrument(element, fallback); }
  catch (error) { return MidiOutputLimitation.xml('instrument', error, element, fallback); }
};
const fileNote: typeof resolvePlaybackNote = context => {
  try { return resolvePlaybackNote(context); }
  catch (error) {
    const {source, ...state} = context;
    return MidiOutputLimitation.xml('note-expression', error, source.element, [state,source.unsupportedPlayback]);
  }
};
function instrumentEvents(value: Instrument, patch?: Element, programBank?: number): MidiEvent[] {
  const channel = value.channel, result: MidiEvent[] = [];
  function selectBank(bank: number) {
    result.push({ type: 'controller', deltaTime: 0, channel, controllerType: 0, value: bank >> 7 },
      { type: 'controller', deltaTime: 0, channel, controllerType: 32, value: bank & 127 });
  }
  // On a channel change, recreate the sounding patch before restoring an uncommitted bank.
  const bank = patch && child(patch, 'midi-channel') && value.bank !== undefined ? programBank : value.bank;
  if (bank !== undefined) selectBank(bank);
  result.push({ type: 'programChange', deltaTime: 0, channel, programNumber: value.program });
  if (value.bank !== undefined && value.bank !== bank) selectBank(value.bank);
  for (const [controllerType, amount] of [[7, value.volume], [10, value.pan]] as const) if (amount !== undefined) {
    result.push({ type: 'controller', deltaTime: 0, channel, controllerType, value: amount });
  }
  return patch ? result.filter(event => projectsInstrumentField(patch,instrumentControlField(event))) : result;
}
function appendPlaybackControl<T>(controls: T[], control: T) {
  if (controls.length >= MAX_STANDARD_MIDI_EVENTS) fail('Score playback controls exceed the MIDI event processing budget.');
  controls.push(control);
}
function* sourceEvents(measures: IndexedScoreMeasure[], clock: MeasureTimeline, selectedParts: ReadonlySet<string>, partList: Element,
  options: {signal?: AbortSignal | undefined; includeMeter: boolean; meterPart: string | undefined; includeTempo: boolean; projection: boolean; recordingChecks?: MixedXmlContext['routeChecks']}): Generator<void,SourceEvent[]> {
  const {signal, includeMeter, meterPart, includeTempo, projection} = options;
  const parts = new Map(childElements(partList, 'score-part').map(part => [part.getAttribute('id'), part]));
  const result: SourceEvent[] = [];
  let work = 0;
  for (const measure of measures) {
    throwIfAborted(signal);
    for (const [entryIndex, entry] of measure.entries.entries()) {
      if (++work % 256 === 0) yield;
      if (entry.node.nodeType !== 1) continue;
      const element = entry.node as Element;
      if (element.namespaceURI !== measure.element.namespaceURI) continue;
      for (const control of globalControlsAt(measure, entry, includeMeter && (!meterPart || meterPart === measure.partId), includeTempo)) {
        appendPlaybackControl(result, control);
      }
      const sounding = selectedParts.has(measure.partId);
      const localEvents: SourceEvent[] = [];
      try {
        for (const {direction, sound, at, specs:local, pass:condition} of soundingPlaybackPoints(measure,entry,clock)) {
          if (!sounding && !sound?.hasAttribute('dynamics') && !local.pedals.length && !local.instruments.length) continue;
          const staff = direction && childText(direction, 'staff') !== undefined ? Number(childText(direction, 'staff')) : undefined;
          const strict = sounding || !projection;
          const pass = passes(condition, strict);
          if (sound?.hasAttribute('dynamics')) {
            const raw = sound.getAttribute('dynamics')!;
            const dynamics = strict ? percent(raw) : playbackDynamicValue(raw);
            if (dynamics !== undefined) localEvents.push({element,nodeId:element.getAttribute('id') ?? `${element.localName}:${entryIndex}`,part:measure.partId,measure:measure.measureIndex,at,key:`dynamics:${staff ?? '*'}`,dynamics,staff,pass});
          }
          if (!sounding) {
            const position = {element, part:measure.partId, measure:measure.measureIndex, at, pass, key:'local-control-end'};
            if (local.pedals.length) localEvents.push({...position, staff});
            for (const patch of local.instruments) {
              const instrumentId = patch.getAttribute('id')!;
              const key = projectsInstrumentField(patch) ? position.key : `instrument:${instrumentId}`;
              localEvents.push({...position, key, instrumentId, instrumentPatch:patch});
            }
            continue;
          }
          const unsupported = (message: string | UiMessageDescriptor) => {
            if (!options.recordingChecks) fail(message);
            localEvents.push({part:measure.partId,measure:measure.measureIndex,element,at,staff,pass,key:'unsupported-local',
              recordingIssue:new ScoreError('unsupported-musicxml',message)});
          };
          if (sound) {
            for (let index = 0; index < sound.attributes.length; index++) {
              const attribute = sound.attributes.item(index)!;
              if (attribute.namespaceURI === XML_NAMESPACE && attribute.localName === 'id') continue;
              switch (attribute.name) {
                case 'tempo': break;
                case 'dynamics': break;
                case 'damper-pedal': case 'soft-pedal': case 'sostenuto-pedal': break;
                case 'id': case 'divisions': case 'time-only': case 'dacapo': case 'dalsegno': case 'tocoda': case 'segno': case 'coda': case 'fine': case 'forward-repeat': break;
                default: unsupported(unsupportedPlayback(measure, soundInstruction(attribute.name)));
              }
            }
            for (const nested of childElements(sound)) {
              if (nested.localName === 'offset' || nested.localName === 'midi-instrument') continue;
              if (nested.localName === 'instrument-change' && nested.namespaceURI === sound.namespaceURI && playableInstrumentChange(sound, nested, parts.get(measure.partId)!)) continue;
              unsupported(unsupportedPlayback(measure, uiMessage('playback instruction {element}', { element: nested.localName! })));
            }
            for (const nested of local?.instruments ?? []) {
              const id = nested.getAttribute('id');
              localEvents.push({ element, nodeId: element.getAttribute('id') ?? `${element.localName}:${entryIndex}`, part: measure.partId, measure: measure.measureIndex, at, key: `instrument:${id}`, instrumentPatch: nested, pass });
            }
          }
          if (local?.invalidPedal) unsupported('MIDI export does not yet interpret this pedal change.');
          for (const { controller, value } of local?.pedals ?? []) {
            const amount = pedalMidiValue(value);
            localEvents.push({ element, nodeId: element.getAttribute('id') ?? `${element.localName}:${entryIndex}`, part: measure.partId, measure: measure.measureIndex, at, key: `pedal:${controller}`, pedal: { controller, value: amount }, staff, pass });
          }
        }
      } catch (error) { MidiOutputLimitation.xml('local-control', error, element, [measure.partId, entry.before.toFraction(), entry.divisions.toFraction(), sounding]); }
      for (const control of localEvents) appendPlaybackControl(result,control);
    }
  }
  return result.sort((a, b) => a.at.compare(b.at));
}
function playbackTieKey(note: Pick<PlayedNote, 'part' | 'source' | 'port' | 'channel' | 'pitch' | 'traversal'>, edge: 'start' | 'stop', mixed: boolean) {
  return JSON.stringify([note.part, note.source.view.voice, tieNumber(note.source, edge), note.port, note.channel, note.pitch, note.traversal, mixed && hasNativeInstrumentRoute(note.source.element)]);
}

function mergeTies(notes: PlayedNote[], mixed: boolean, unavailable?: Set<string>, members?: Map<PlayedNote, PlaybackMember[]>): PlayedNote[] {
  return joinPlaybackTies(notes.filter(isSoundingPlaybackNote), (note, edge) => playbackTieKey(note, edge, mixed),
    (attack, release) => {
      if (members) {
        const segments = members.get(attack) ?? [{note:attack.source,at:attack.start}];
        segments.push({note:release.source,at:release.start});
        members.set(attack,segments);
      }
      attack.release = release.release;
      attack.performedMembers = (attack.performedMembers ?? 1) + (release.performedMembers ?? 1);
      if (release.cropped) attack.cropped = true;
      attack.releaseNoteId = release.source.view.id;
      if (release.endIntervalIndex !== undefined) attack.endIntervalIndex = release.endIntervalIndex;
      attack.sourceComplete = attack.sourceComplete && release.sourceComplete;
      if (attack.sourceNoteIds !== release.sourceNoteIds) attack.sourceNoteIds = new Set([...attack.sourceNoteIds, ...release.sourceNoteIds]);
    }, undefined, unavailable ? note => { for (const id of note.sourceNoteIds) unavailable.add(id); } : undefined);
}

/** Derives a bounded MIDI 1.0 performance. Unspecified grace groups borrow 1/8
 * of the following note, capped at half a quarter. Timing stays rational until
 * SMF encoding; beyond exact 15-bit PPQN, 32760 PPQN rounds to the nearest tick
 * (maximum 1/65520 quarter), rejecting collapsed notes and map collisions. */
export async function exportScoreMidi(document: import('./project.js').ScoreOwnerDocument, options: { signal?: AbortSignal; layoutId?: string } = {}): Promise<Uint8Array> {
  const { signal } = options;
  throwIfAborted(signal);
  const {partIds,partSelections} = namedScoreLayout(document.layouts, options.layoutId);
  const playback = { ...(signal ? { signal } : {}), ...(partIds ? { parts: new Set(partIds) } : {}), ...(partSelections ? {partSelections} : {}) };
  return (await yieldPlayback(scoreMidiSteps(document, playback), signal)).bytes;
}

interface MixedXmlContext { excluded: ReadonlySet<string>; routeChecks?: ReturnType<typeof captureRouteChecks>; omittedPressureKeys?:ReadonlyMap<string,ReadonlySet<number>> }
export interface ScorePlaybackOptions { readbackOrigins?: boolean; signal?: AbortSignal; parts?: ReadonlySet<string>; partSelections?: ScoreLayout['partSelections']; authoredRestTail?: boolean; projectMeter?: 'primary' | 'omit'; omitTempo?:boolean }
type ReleaseInspection = {index: ReturnType<typeof indexMusicXml>; unavailable: Set<string>};
function* prepareXmlPlayback(document: ScoreDocument, options: ScorePlaybackOptions, mixed: boolean, projection = false, inspection?: ReleaseInspection, routeChecks?: MixedXmlContext['routeChecks']) {
  const { signal } = options;
  yield;
  const xml = inspection?.index.measures[0]?.element.ownerDocument ?? parseMusicXml(document.xml);
  const index = inspection?.index ?? indexMusicXml(xml);
  const partList = child(xml.documentElement!, 'part-list')!;
  const instruments = new Map<string,Instrument[]>();
  const selectedParts = options.parts ?? new Set(index.view.parts.map(part => part.id));
  const clock = measureTimeline(index);
  const events = yield* sourceEvents(index.measures, clock, selectedParts, partList, {
    signal, projection, recordingChecks:routeChecks, includeTempo: !options.omitTempo, includeMeter: !projection && options.projectMeter !== 'omit',
    meterPart: options.projectMeter === 'primary' || document.meterPlayback==='primary-part' ? index.view.parts[0]?.id : undefined,
  });
  const changes = instrumentPatchesByPart(events);
  const {channels}=declaredInstrumentChannels(partList,boundPartChannels(document.groups), false, selectedParts, changes, routeChecks?.port);
  for (const part of childElements(partList, 'score-part')) {
    const id = part.getAttribute('id')!;
    if (!selectedParts.has(id)) continue;
    const values = partInstruments(part, channels, inspection ? routedInstrument : routeChecks?.instrument ?? fileInstrument, undefined, routeChecks && (instrument => routeChecks.port(part,instrument)));
    instruments.set(id, values);
    for (const patch of changes.get(id) ?? []) if (!values.some(value => value.id === patch.getAttribute('id')))
      fail('A playback instrument change references an unknown instrument.');
  }
  for (const event of events) {
    const measure=clock.measureMap.get(JSON.stringify([event.part,event.measure]))!;
    event.at=clock.at(measure,event.at);event.intervalIndex=clock.intervalAt(measure,event.at)??(event.at.compare(0)<0?-1:clock.intervals.length);
  }
  // Track ticks use the shared written clock. Assign a bar once, before repeats and grace timing.
  if (!projection && document.controlTracks?.length) {
    const routes = notationControlRoutes(partList);
    let work = 0;
    for (const {partId, events:points} of document.controlTracks) {
      if (!selectedParts.has(partId)) continue;
      const measures = index.measures.filter(measure => measure.partId === partId);
      let bar = 0;
      for (const {tick,channel,control} of points) {
        if (++work % 256 === 0) yield;
        const at = new Fraction(tick,NOTATION_CONTROL_PPQ);
        while (bar+1 < measures.length && clock.start(measures[bar+1]!).compare(at) <= 0) bar++;
        const owner = measures[bar]!, route = routes.get(partId)?.get(channel);
        if (!route) return fail('Choose an unambiguous destination instrument for MIDI playback.');
        appendPlaybackControl(events, {part:partId,measure:owner.measureIndex,at,intervalIndex:clock.intervalAt(owner,at) ?? clock.intervals.length,
          key:'notation',instrumentId:route.instrumentId,notationControl:control});
      }
    }
  }
  events.sort((a,b)=>a.at.compare(b.at)||(a.intervalIndex??0)-(b.intervalIndex??0));
  const eventsByPart = new Map(index.view.parts.map(part => [part.id, events.filter(event => event.part === part.id)]));
  const { itinerary, clock: playbackTimeline, maps } = yield* playbackMapSteps(document, index, events, mixed, signal, clock);
  return { index, instruments, eventsByPart, partList, itinerary, clock: playbackTimeline, maps };
}

/** Parse the canonical tempo and meter timeline without assigning MIDI channels. */
export function* playbackMapSteps(document: ScoreDocument, index: ReturnType<typeof indexMusicXml>, events: SourceEvent[], mixed: boolean, signal: AbortSignal | undefined, clock: MeasureTimeline) {
  const itinerary = yield* playbackItinerarySteps(clock, signal);
  let maps = events.filter(value => value.event?.type === 'setTempo' || value.event?.type === 'timeSignature');
  if(document.meterPlayback) {
    const primary=index.view.parts[0]!.id;
    const route=document.defaults.find(d=>d.partId===primary), group=document.groups.find(g=>g.id===route?.groupId);
    if(group?.kind==='midi' && !group.routing) {
      const native=group.parts.find(p=>p.partId===primary)?.trackId, tracks=group.performance.tracks;
      const hasMeter=(t:typeof tracks[number])=>t.events.some(e=>e.kind==='meta' && e.metaType===0x58);
      const preferred=tracks.find(t=>t.id===native && hasMeter(t))??tracks.find(hasMeter);
      const meters=new Map<string,Buffer>();
      for(const track of new Set([tracks[0],preferred]))for(const event of track?.events??[])if(event.kind==='meta' && event.metaType===0x58)
        meters.set(new Fraction(event.tick,group.performance.ticksPerQuarterNote).toFraction(),Buffer.from(event.dataBase64,'base64'));
      for(const map of maps)if(map.event?.type==='timeSignature') {
        const raw=meters.get(map.at.toFraction());
        if(raw?.length===4)map.event={...map.event,metronome:raw[2]!,thirtyseconds:raw[3]!};
      }
    }
  }
  if (mixed && !document.meterPlayback && document.meterProjections?.length) {
    const current = projectedMeterMaps(document.xml);
    const signature = (value: { at: string; numerator: number; denominator: number }) => JSON.stringify([value.at,value.numerator,value.denominator]);
    const projected = new Map(document.meterProjections.map(projection => {
      const present = new Set(current?.get(projection.partId)?.map(signature));
      return [projection.partId,new Set(projection.changes.map(signature).filter(value=>present.has(value)))];
    }));
    maps = maps.filter(value => value.event?.type !== 'timeSignature' || !projected.get(value.part)?.has(signature({at:value.at.toFraction(),numerator:value.event.numerator,denominator:value.event.denominator})));
  }
  return { itinerary, clock, maps };
}

export function* xmlPlaybackSteps(document: ScoreDocument, options: ScorePlaybackOptions, mixed?: MixedXmlContext, projection = false, inspection?: ReleaseInspection) {
  const unavailableReleases = inspection?.unavailable;
  const { signal } = options;
  const { index, instruments, eventsByPart, partList, itinerary, clock, maps } = yield* prepareXmlPlayback(document, options, !!mixed, projection, inspection, mixed?.routeChecks);
  const hiddenByLayout = new Set<string>();
  if (options.partSelections) for (const {view} of index.notes.values())
    if (!layoutNoteSelected({partSelections:options.partSelections},view.partId,view.staff,view.voice)) hiddenByLayout.add(view.id);
  const bindings = indexPlaybackBindings(document.bindings, index);
  const playbackNotes = [...index.notes.values()].filter(note => !note.alternate && (!note.view.grace || !note.view.cue));
  const notesByPart = new Map<string, IndexedScoreNote[]>(index.view.parts.map(part => [part.id, []]));
  for (const note of playbackNotes) notesByPart.get(note.view.partId)!.push(note);
  const timelines = new Map<string, SourceTimeline | null>();
  let stateWork = 0;
  const atNote = (note: IndexedScoreNote) => { const measure = clock.measureMap.get(JSON.stringify([note.view.partId, note.view.measureIndex]))!; return itinerary.point(measure, clock.at(measure, new Fraction(note.view.at)), note.element); };
  const atEvent = (event: SourceEvent, owner = clock.measureMap.get(JSON.stringify([event.part,event.measure]))!) =>
    itinerary.point(owner,event.at,event.notationControl ? 'control-track' : event.element);
  const appliesNote = (run: PlaybackRun, note: IndexedScoreNote, value: string | null) => { const point = atNote(note); return itinerary.applies(passes(value), point, playbackContext(run, point)); };
  const eventApplies = (run: PlaybackRun, event: SourceEvent) => {
    const point = atEvent(event);
    return itinerary.applies(event.pass, point, playbackContext(run, point));
  };
  const timelineKey = (part: string, run: PlaybackRun, events: readonly SourceEvent[]) =>
    JSON.stringify([part, run.start.toFraction(), run.firstInterval, run.from.order,
      events.filter(event => event.pass).map(event => eventApplies(run, event))]);
  const projectControl = options.partSelections && playbackControlProjection(index,options.partSelections);
  const includeControl = projectControl && ((source:SourceEvent) => projectControl(source)!==undefined);
  function* timelineFor(part: string, run: PlaybackRun, hidden?: Instrument[], sourceNotes=notesByPart.get(part)!) {
    const sourceEvents = eventsByPart.get(part)!.filter(event => !event.event || !['setTempo', 'timeSignature'].includes(event.event.type) || maps.includes(event));
    const key = timelineKey(part, run, sourceEvents);
    let cached = timelines.get(key);
    if (cached === undefined) {
      stateWork += sourceNotes.length + sourceEvents.length;
      if (stateWork > 400000) fail('Playback state resolution exceeds the 400000-step MIDI processing budget.');
      try {
        cached = yield* sourceTimelineSteps(sourceEvents, sourceNotes, hidden ?? instruments.get(part)!, event => eventApplies(run, event),
          inspection || hidden ? routedInstrument : mixed?.routeChecks?.instrument ?? fileInstrument, instrumentEvents,
          note => notePositionInRun(clock, note, run), atEvent,
          {includeControl,hidden:!!hidden,entry:runs.length > 1 ? run.from : undefined});
      } catch (error) {
        if (!hidden || !(error instanceof ScoreError)) throw error;
        // Unplayable routing in an omitted part cannot block the selected MIDI.
        cached = null;
      }
      timelines.set(key, cached);
    }
    return cached;
  }
  type SourceIdentity = Pick<PlayedNote, 'logicalId' | 'sourceNoteIds' | 'sourceComplete'>;
  const contexts = new Map<SourceTimeline, { notes: Map<string, PlaybackNoteContext>; sources: Map<string, Map<string, SourceIdentity>> }>();
  let tieWork = 0;
  function* contextFor(part: string, run: PlaybackRun, timeline: SourceTimeline) {
    const sourceNotes = notesByPart.get(part)!;
    let context = contexts.get(timeline);
    if (!context) {
      const notes = new Map<string, PlaybackNoteContext>();
      for (const [i, source] of sourceNotes.entries()) { if (i % 256 === 0) yield; notes.set(source.view.id, playbackNoteContext(source, timeline.notes.get(source.view.id)!)); }
      context = { notes, sources: new Map() }; contexts.set(timeline, context);
    }
    const category = JSON.stringify(sourceNotes.flatMap(source => [source.element, ...childElements(source.element, 'tie')].filter(element => element.hasAttribute('time-only')).map(element => appliesNote(run, source, element.getAttribute('time-only')))));
    let sources = context.sources.get(category);
    if (!sources) {
      tieWork += sourceNotes.length;
      if (tieWork > 400000) fail('Playback state resolution exceeds the 400000-step MIDI processing budget.');
      const complete = sourceNotes.filter(source => !mixed?.excluded.has(source.view.id)).map(source => {
        const measure = clock.measureMap.get(JSON.stringify([source.view.partId, source.view.measureIndex]))!, start = clock.at(measure, new Fraction(source.view.at));
        return { ...context!.notes.get(source.view.id)!, start, end: start.add(source.view.duration) };
      });
      const ties = indexPlaybackTies(complete, (source, value) => appliesNote(run, source, value)), groups = new Map<readonly IndexedScoreNote[], SourceIdentity>();
      sources = new Map([...ties.groups].map(([id, group]) => {
        let source = groups.get(group);
        if (!source) { source = { logicalId: [...group].sort((a, b) => new Fraction(a.view.at).compare(b.view.at))[0]!.view.id, sourceNoteIds: new Set(group.map(note => note.view.id)), sourceComplete: !ties.uncertain.has(id) }; groups.set(group, source); }
        return [id, source];
      }));
      for (const source of sourceNotes) if (!sources.has(source.view.id)) sources.set(source.view.id, { logicalId: source.view.id, sourceNoteIds: new Set([source.view.id]), sourceComplete: false });
      context.sources.set(category, sources);
    }
    return { notes: context.notes, sources };
  }
  const played: PlayedNote[] = [], timed: TimedEvent[] = [];
  const limits: (SourceTimeline['limits'][number] & {at:Fraction})[] = [];
  const recordingStates: RecordingInstrumentHistory = new Map();
  function rememberState(part: string, state: RecordingInstrumentState, at: Fraction, traversal: number) {
    const key = JSON.stringify([part,state.instrument.id]), changes = recordingStates.get(key);
    if (!changes?.at(-1)?.instrument.recordingIssues?.size && !state.instrument.recordingIssues?.size) return;
    const change = {instrument:state.instrument,staff:state.staff,at,traversal};
    if (changes) changes.push(change);
    else recordingStates.set(key,[change]);
  }
  const expressions: { recordingCheck?: PlaybackEvent['recordingCheck']; note: IndexedScoreNote; traversal: number; velocity?: number; release?: number; channel?: number; startOffset?: Fraction; endOffset?: Fraction }[] = [];
  const timing = new Map<GraceTimingNote, { start:Fraction; end:Fraction; attack:Fraction; release:Fraction; expression?:typeof expressions[number] }>();
  for (const [part, values] of instruments) {
    appendPlaybackControl(timed, { at: new Fraction(0), event: { type: 'portPrefix', deltaTime: 0, port: values[0]!.port }, part, order: 0, initial: true });
    for (const value of values) {
      for (const event of instrumentEvents(value)) appendPlaybackControl(timed, { at: new Fraction(0), event, part, order: 0, instrumentId: value.id, initial: true });
    }
  }
  if (!mixed) appendPlaybackControl(timed, { at: new Fraction(0), event: { type: 'setTempo', deltaTime: 0, microsecondsPerBeat: DEFAULT_PLAYBACK_TEMPO }, part: '', order: 0 });
  let cursor = new Fraction(0);
  const controlEnds = new Map<string, { source:SourceEvent; at:Fraction }>();
  const projectedParts = projection ? options.parts : undefined;
  const runs=playbackRuns(itinerary), fine=playbackFine(index,clock,itinerary,runs.at(-1),projectedParts);
  const occurrences=new Map<number,ReturnType<typeof playbackNoteOccurrences>>();
  const performed = playbackNoteOccurrences(index,clock,itinerary,playbackNotes,projectedParts);
  for(const note of performed){const values=occurrences.get(note.runIndex)??[];values.push(note);occurrences.set(note.runIndex,values);}
  for (const [runIndex,run] of runs.entries()) {
    cursor=run.cursor;
    if(cursor.compare(100000)>0)fail('Expanded MIDI playback exceeds 100000 quarter notes.');
    yield;
    const final=playbackHasTail(itinerary,run);
    const contains=(event:SourceEvent)=>{
      const owner=clock.measureMap.get(JSON.stringify([event.part,event.measure]))!,interval=clock.intervalAt(owner,event.at);
      return interval===undefined?final&&event.at.compare(run.end)>=0:playbackContains(run,atEvent(event,owner));
    };
    const atEntry = (event: SourceEvent) => event.at.equals(run.start) && atEvent(event).phase === run.from.phase && contains(event);
    const entryMaps = maps.filter(event => atEntry(event) && itinerary.applies(event.pass,atEvent(event),playbackContext(run,atEvent(event))));
    const restoreMaps = restoredPlaybackMaps(maps,run,itinerary,clock).filter(event => !entryMaps.some(immediate => immediate.key === event.key));
    if(!mixed&&!restoreMaps.some(event=>event.key==='tempo')&&!entryMaps.some(event=>event.key==='tempo'))appendPlaybackControl(timed, {traversal:runIndex,intervalIndex:run.firstInterval,at:cursor,event:{type:'setTempo',deltaTime:0,microsecondsPerBeat:DEFAULT_PLAYBACK_TEMPO},part:'',order:0});
    for(const map of restoreMaps)if(!projection||map.event?.type!=='timeSignature')appendPlaybackControl(timed, {traversal:runIndex,intervalIndex:run.firstInterval,at:cursor,event:map.event!,part:map.part,order:0,sourceControl:map});
    for(const part of index.view.parts) {
      if (!instruments.has(part.id)) {
        for (const event of eventsByPart.get(part.id)!) {
          if (event.key !== 'local-control-end' && !maps.includes(event)) continue;
          const point = atEvent(event);
          if (!contains(event) || !itinerary.applies(event.pass, point, playbackContext(run, point))) continue;
          const at = cursor.add(event.at.sub(run.start));
          if (event.key === 'local-control-end') {
            const key = JSON.stringify([event.part, event.staff, event.instrumentId]);
            if (!controlEnds.has(key) || controlEnds.get(key)!.at.compare(at) < 0) controlEnds.set(key,{source:event,at});
          } else appendPlaybackControl(timed, {traversal:runIndex, intervalIndex:event.intervalIndex!, at, event:event.event!, part:part.id, order:0, sourceControl:event});
        }
        continue;
      }
      const timeline=(yield* timelineFor(part.id,run))!;
      const entryStates = mixed?.routeChecks && new Map<string,RecordingInstrumentState>();
      if (entryStates) for (const instrument of instruments.get(part.id)!) {
        const state = timeline.instrumentBefore(instrument,run.from);
        if (state.instrument.recordingIssues?.size) entryStates.set(instrument.id,state);
        rememberState(part.id,state,cursor,runIndex);
      }
      for (const {sourceControl,instrument} of timeline.recordingChanges) if (contains(sourceControl))
        rememberState(part.id,{instrument,staff:sourceControl.staff},cursor.add(sourceControl.at.sub(run.start)),runIndex);
      for (const limit of timeline.limits) if (contains(limit.sourceControl) && (!includeControl || includeControl(limit.sourceControl)))
        appendPlaybackControl(limits,{...limit,at:cursor.add(limit.sourceControl.at.sub(run.start))});
      const context = yield* contextFor(part.id, run, timeline);
      if (runIndex) {
        const immediate = timeline.controls.filter(value => value.event && atEntry(value) && (!includeControl || includeControl(value)));
        for (const restored of timeline.restore(immediate,runs[runIndex-1]!.to)) {
          const restoredState = entryStates?.get(restored.instrumentId);
          appendPlaybackControl(timed, {
            traversal:runIndex, intervalIndex:run.firstInterval, at:cursor, event:restored.event, part:part.id,
            order:0, instrumentId:restored.instrumentId, restored:true, ...(restoredState ? {restoredState} : {}),
            ...(restored.sourceControl ? {sourceControl:restored.sourceControl} : {initial:true}),
          });
        }
      }
      for(const event of timeline.controls)if(event.event&&contains(event)&&(!projection||event.event.type!=='timeSignature'))appendPlaybackControl(timed, {traversal:runIndex,intervalIndex:event.intervalIndex??run.lastInterval,at:cursor.add(event.at.sub(run.start)),event:event.event,part:part.id,order:0,sourceControl:event,...(event.instrumentId?{instrumentId:event.instrumentId}:{})});
      for(const occurrence of (occurrences.get(runIndex)??[]).filter(value=>value.part===part.id)) {
        throwIfAborted(signal);
        const {source,start,end:stop}=occurrence;
        const fineEnd = runIndex===runs.length-1 ? fine?.ends.get(source.view.id) : undefined;
        const measure = clock.measureMap.get(JSON.stringify([part.id, source.view.measureIndex]))!;
        const originalStart=clock.at(measure,new Fraction(source.view.at)),originalEnd=originalStart.add(source.view.duration);
        let expression: ReturnType<typeof resolvePlaybackNote>, edges: ReturnType<typeof occurrenceEdges>;
        try {
          const noteContext = context.notes.get(source.view.id)!;
          expression = inspection ? resolvePlaybackNote(noteContext,'ownership') :
            mixed?.routeChecks ? mixed.routeChecks.note(noteContext) : fileNote(noteContext);
          edges = occurrenceEdges(source,originalStart,run,runIndex,final);
        } catch (error) {
          if (!unavailableReleases || !(error instanceof ScoreError)) throw error;
          for (const id of context.sources.get(source.view.id)!.sourceNoteIds) unavailableReleases.add(id);
          // Grace borrowing precedes attack/release offsets and still reads this written duration.
          timing.set({source,part:part.id,start,end:fineEnd ?? stop},{start,end:stop,attack:new Fraction(0),release:new Fraction(0)});
          continue;
        }
        const issue = expression.recordingIssue, instrumentIssue = expression.instrument.recordingIssues?.values().next().value;
        expressions.push({ note: source, traversal: runIndex, ...(issue || instrumentIssue ? {recordingCheck:{issue,instrumentIssue}} : {}), ...(expression.instrument.explicit ? { channel: expression.instrument.channel } : {}),
          ...(expression.authoredVelocity === undefined ? {} : { velocity: expression.authoredVelocity }),
          ...(expression.authoredRelease === undefined ? {} : { release: expression.authoredRelease }) });
        if(played.length>=MAX_STANDARD_MIDI_EVENTS)fail('Expanded score exceeds the MIDI event processing budget.');
        const {attack,release,...tieEdges}=edges;
        const note:PlayedNote={...expression,...context.sources.get(source.view.id)!,...(originalStart.compare(run.start)<0 || originalEnd.compare(run.end)>0 && !final || fineEnd && !fineEnd.equals(stop) ? {cropped:true} : {}),sourceAt:originalStart.compare(run.start)<0?run.start:originalStart,start,end:fineEnd ?? stop,traversal:runIndex,intervalIndex:Math.max(clock.intervalAt(measure,originalStart)!,run.firstInterval),endIntervalIndex:Math.min(clock.intervalAt(measure,originalEnd)??run.lastInterval,run.lastInterval),...tieEdges,part:part.id,pass:occurrence.pass};
        timing.set(note,{start,end:stop,attack,release,expression:expressions.at(-1)!}); played.push(note);
      }
    }
    cursor=cursor.add(run.end.sub(run.start));
  }
  for (const event of timed) {
    if (event.sourceControl?.notationControl) event.notationControl = true;
    const run = runs[event.traversal ?? 0];
    const physical = run ? run.start.add(event.at.sub(run.cursor)) : event.at;
    if (event.part) {
      const values = instruments.get(event.part);
      event.port = mixed?.routeChecks && event.instrumentId
        ? values!.find(instrument => instrument.id === event.instrumentId)!.port
        : values?.[0]?.port ?? 0;
    }
    event.phase = event.initial ? 0 : clock.controlPhase(physical, event.intervalIndex ?? 0);
  }
  if (!inspection) yield* playbackMapChecks(timed.filter(value => value.sourceControl && ['setTempo', 'timeSignature'].includes(value.event.type)), signal, clock);
  const controlParts = new Set([...controlEnds.values()].map(end => end.source.part));
  const hiddenWrittenParts = new Set<string>(), hiddenBoundNotes = new Set<string>();
  type OmittedNote = Pick<PlayedNote,'part'|'source'|'sourceAt'|'instrument'|'pitch'>;
  const omittedWritten: (OmittedNote & {declaration: Instrument})[] = [];
  function omitWritten({part, source, sourceAt, instrument, pitch}: OmittedNote, definitions: Instrument[]) {
    // A timed channel change does not alter the original recording port assignment.
    const declaration = definitions.find(value => value.id === instrument.id)!;
    omittedWritten.push({part,source,sourceAt,instrument,pitch,declaration});
  }
  const hiddenEnds: (GraceTimingNote & { traversal: number; pass: number; tieStart?: boolean; tieStop?: boolean; muted?: boolean; route?: PlaybackNoteContext })[] = [];
  const hiddenDynamics = new Map<string, Map<string, number>>();
  const dynamicsByVisit = new Map<string, Map<string, number>>();
  function* hiddenDynamicsFor(part: string, runIndex: number) {
    const visitKey = JSON.stringify([part, runIndex]);
    const visited = dynamicsByVisit.get(visitKey);
    if (visited) return visited;
    const events = eventsByPart.get(part)!.filter(event => event.dynamics !== undefined), run = runs[runIndex]!;
    const key = timelineKey(part, run, events);
    let values = hiddenDynamics.get(key);
    if (!values) {
      values = new Map();
      if (events.length) {
        const notes = notesByPart.get(part)!;
        stateWork += notes.length + events.length;
        if (stateWork > 400000) fail('Playback state resolution exceeds the 400000-step MIDI processing budget.');
        // Reuse the selected-note state cursor with only dynamic events for this hidden part.
        const dynamics = sourceStateCursor(events, [], event => eventApplies(run, event), instrument);
        const ordered = notes.map(note => ({note, ...notePositionInRun(clock, note, run)}))
          .sort((a, b) => a.at.compare(b.at) || a.intervalIndex - b.intervalIndex);
        for (const [index, position] of ordered.entries()) {
          if (index % 256 === 0) yield;
          yield* dynamics.advance(position);
          const {value, sequence} = dynamics.dynamicForStaff(position.note.view.staff);
          if (sequence >= 0) values.set(position.note.view.id, value);
        }
      }
      hiddenDynamics.set(key, values);
    }
    dynamicsByVisit.set(visitKey, values);
    return values;
  }
  if (options.parts) {
    const readDynamic = projection ? playbackDynamicValue : percent;
    const lane = (note: IndexedScoreNote) => JSON.stringify([note.view.partId,note.view.staff,note.view.voice]);
    const voice = (note: IndexedScoreNote) => JSON.stringify([note.view.partId, note.view.voice]);
    const hidden = performed.filter(({part}) => !options.parts!.has(part));
    const timingLanes = new Set(hidden.filter(({source}) =>
      source.element.hasAttribute('release') || child(source.element,'grace')?.hasAttribute('make-time') || fine?.ends.has(source.view.id)).map(({source}) => lane(source)));
    const adjustedEnds = hidden.filter(({source}) => source.element.hasAttribute('release') || fine?.ends.has(source.view.id));
    const partsWithLateEnds = new Set(adjustedEnds.map(({part}) => part));
    const hiddenRouteParts = new Set(projection ? [] : hidden.filter(({source,part}) => partsWithLateEnds.has(part) &&
      !mixed?.excluded.has(source.view.id) && readNotePlayback(source.element).muted).map(({part}) => part));
    const endingVoices = new Set(adjustedEnds.filter(({part}) => hiddenRouteParts.has(part)).map(({source}) => voice(source)));
    const hiddenDefinitions = new Map<string, Instrument[]>(), hiddenRunTimelines = new Map<string, SourceTimeline | null>();
    const declarations = new Map(childElements(partList, 'score-part').map(part => [part.getAttribute('id')!, part]));
    const pressureCandidates=new Map<IndexedScoreNote,ReadonlySet<number>>(), pressureNotes=new Map<string,IndexedScoreNote[]>();
    for (const [part,keys] of mixed?.omittedPressureKeys ?? []) {
      const notes=notesByPart.get(part)!.filter(source=>!mixed?.excluded.has(source.view.id) && hasPlaybackPitch(source) &&
        (source.view.kind==='unpitched' || keys.has(source.view.midiPitch!)));
      if (!notes.length) continue;
      for (const note of notes) pressureCandidates.set(note,keys);
      if (!hiddenRouteParts.has(part)) pressureNotes.set(part,notes);
    }
    const readableParts = new Set<string>();
    for (const part of new Set([...hiddenRouteParts,...pressureNotes.keys()])) {
      try { instrumentPort(declarations.get(part)!); readableParts.add(part); }
      catch (error) { if (!(error instanceof ScoreError)) throw error; }
    }
    const {channels} = declaredInstrumentChannels(partList, boundPartChannels(document.groups), false, readableParts);
    for (const part of readableParts) {
      try { hiddenDefinitions.set(part, partInstruments(declarations.get(part)!, channels, routedInstrument)); }
      catch (error) { if (!(error instanceof ScoreError)) throw error; }
    }
    function* hiddenState(source:IndexedScoreNote,runIndex:number) {
      const part=source.view.partId, definitions=hiddenDefinitions.get(part);
      if (!definitions) return;
      const runKey=JSON.stringify([part,runIndex]);
      if (!hiddenRunTimelines.has(runKey)) hiddenRunTimelines.set(runKey,yield* timelineFor(part,runs[runIndex]!,definitions,pressureNotes.get(part)??notesByPart.get(part)!));
      return hiddenRunTimelines.get(runKey)?.notes.get(source.view.id);
    }
    function* collectPressureReceiver(source:IndexedScoreNote, runIndex:number, pass:number, keys:ReadonlySet<number>) {
      const state=yield* hiddenState(source,runIndex);
      if (!state) return;
      const {pitch,velocity,instrument}=playbackNoteContext(source,state), part=source.view.partId;
      if (pitch===undefined || !keys.has(pitch) ||
          velocity===undefined || velocity<=0 || readNotePlayback(source.element).muted) return;
      const run=runs[runIndex]!, written=atNote(source).at;
      const edges=occurrenceEdges(source,written,run,runIndex,playbackHasTail(itinerary,run),false);
      try {
        if (edges.tieStop ?? soundTieAtPass(source,'stop',pass)) return;
      } catch (error) { if (error instanceof ScoreError) return; throw error; }
      omitWritten({part, source, sourceAt:written.compare(run.start)<0 ? run.start : written, instrument, pitch}, hiddenDefinitions.get(part)!);
    }
    const boundParts = new Set(performed.filter(({source}) => timingLanes.has(lane(source)) && mixed?.excluded.has(source.view.id)).map(visit => visit.part));
    for (const [i,visit] of performed.entries()) {
      if (i % 256 === 0) yield;
      const {source,part,runIndex,start,end,pass} = visit;
      if (options.parts.has(part)) continue;
      const bound = mixed?.excluded.has(source.view.id);
      const timed = projection || timingLanes.has(lane(source)) || !bound && endingVoices.has(voice(source));
      const needsExpression = bound && (projection || boundParts.has(part));
      const needsRoute = !projection && mixed && !bound && hasPlaybackPitch(source) &&
        controlParts.has(part) && !hiddenWrittenParts.has(part);
      const keys=pressureCandidates.get(source);
      if (keys) yield* collectPressureReceiver(source,runIndex,pass,keys);
      if (!timed && !needsExpression && !needsRoute) continue;
      const run = runs[runIndex]!, point = atNote(source);
      const writtenVelocity = source.element.hasAttribute('dynamics') ? readDynamic(source.element.getAttribute('dynamics')!) : undefined;
      const velocity = writtenVelocity ?? (projection ? (yield* hiddenDynamicsFor(part, runIndex)).get(source.view.id) :
        eventsByPart.get(part)!.findLast(event => event.dynamics !== undefined && (event.staff === undefined || event.staff === source.view.staff)
          && (event.at.compare(point.at) < 0 || event.at.equals(point.at) && (event.intervalIndex ?? 0) <= point.intervalIndex)
          && itinerary.applies(event.pass,atEvent(event),playbackContext(run,atEvent(event))))?.dynamics);
      const audible = hasPlaybackPitch(source) && velocity !== 0;
      if (needsRoute && audible) hiddenWrittenParts.add(part);
      const expression = {note:source,traversal:runIndex,...(velocity === undefined ? {} : {velocity})};
      if (needsExpression) expressions.push(expression);
      if (!timed) continue;
      const measure = clock.measureMap.get(JSON.stringify([part,source.view.measureIndex]))!;
      const written = clock.at(measure,new Fraction(source.view.at));
      const {attack,release,...ties} = occurrenceEdges(source,written,run,runIndex,playbackHasTail(itinerary,run),!projection);
      const state = !bound && audible ? yield* hiddenState(source,runIndex) : undefined;
      const note = {source,part,start,end:runIndex === runs.length-1 ? fine?.ends.get(source.view.id) ?? end : end,
        traversal:runIndex, pass, ...ties, ...readNotePlayback(source.element),
        ...(state ? { route: playbackNoteContext(source, state) } : {})};
      timing.set(note,{start,end,attack,release,...(needsExpression ? {expression} : {})});
      if (bound) hiddenBoundNotes.add(source.view.id);
      else if (audible) hiddenEnds.push(note);
    }
  }
  const graceIssues = mixed?.routeChecks && new Map<GraceTimingNote,ScoreError>();
  const {mapTime, omitted} = applyGraceTiming([...timing.keys()], signal, options.parts ? performed : undefined,
    inspection || mixed?.routeChecks ? new Set() : projection ? options.parts : undefined, relation => {
      if (!('diagnostic' in relation)) return;
      const related = [...relation.group, ...relation.previous, ...relation.following];
      if (inspection) {
        for (const note of related) inspection.unavailable.add(note.source.view.id);
      } else if (graceIssues) {
        for (const note of related) graceIssues.set(note, relation.diagnostic);
      } else if (!projection || !options.parts || options.parts.has(relation.group[0]!.part)) {
        MidiOutputLimitation.xml('grace-timing', relation.diagnostic, relation.group[0]!.source.element,
          related.map(note => [note.source.element.toString(), note.start.toFraction(), note.end.toFraction()]));
      }
    });
  if (graceIssues?.size) for (const note of played) {
    const issue = graceIssues.get(note);
    if (!issue) continue;
    if (omitted.has(note)) note.timingIssue = {at:mapTime(note.start,true), issue};
    else note.recordingIssue = issue;
    const expression = timing.get(note)!.expression!;
    expression.recordingCheck = {...expression.recordingCheck,issue};
  }
  for (const value of timed) value.at = mapTime(value.at, true);
  for (const limit of limits) limit.at = mapTime(limit.at,true);
  for (const changes of recordingStates.values()) for (const change of changes) change.at = mapTime(change.at,true);
  for (const [note, value] of timing) {
    if (omitted.has(note)) continue;
    const adjusted=offsetPlaybackNote(note,value,mapTime);
    note.start=adjusted.start; note.end=adjusted.end;
    if (value.expression) {
      value.expression.startOffset=adjusted.startOffset;
      value.expression.endOffset=adjusted.endOffset;
    }
  }
  let releaseTail = new Fraction(0);
  const hiddenPerformed = hiddenEnds.filter(note => !omitted.has(note));
  let hiddenReleases = hiddenPerformed;
  if (!projection && hiddenPerformed.some(note => note.muted)) {
    const routed = hiddenPerformed.flatMap(note => note.route?.pitch === undefined ? [] :
      [{ ...note, port:note.route.port, channel:note.route.channel, pitch:note.route.pitch }]);
    const unresolved = new Set<typeof hiddenPerformed[number]>(hiddenPerformed.filter(note => note.route?.pitch === undefined));
    const joined = joinPlaybackTies(routed, (note, edge) => playbackTieKey(note, edge, !!mixed), () => {}, undefined, note => unresolved.add(note));
    hiddenReleases = [...joined, ...unresolved].filter(note => !note.muted);
  }
  for (const note of hiddenReleases) {
    if (projection) hiddenWrittenParts.add(note.part);
    if (note.end.compare(releaseTail) > 0) releaseTail = note.end;
  }
  cursor = mapTime(fine?.terminal ?? itinerary.terminal.cursor, true);
  if (cursor.compare(100000) > 0) fail('Expanded MIDI playback exceeds 100000 quarter notes.');
  // Recorded notes keep their own binding identities through simultaneous unisons.
  const members = hiddenByLayout.size ? new Map<PlayedNote, PlaybackMember[]>() : undefined;
  const completeNotes = mergeTies(played.filter(note => !mixed?.excluded.has(note.source.view.id) && !unavailableReleases?.has(note.source.view.id)), !!mixed, unavailableReleases,members);
  const notes = members ? completeNotes.flatMap(note => {
    if ((projection || !note.muted) && note.end.compare(releaseTail)>0) releaseTail=note.end;
    const segments = members.get(note);
    if (!segments && !hiddenByLayout.has(note.source.view.id)) return [note];
    const spans=segments ? selectedPlaybackSpans(note,segments.map(({at,note})=>({at,visible:!hiddenByLayout.has(note.view.id)}))) : [];
    if (!spans.length) hiddenWrittenParts.add(note.part);
    if (!note.muted && clipsPlaybackSpan(spans,note.start,note.end)) omitWritten(note,instruments.get(note.part)!);
    return spans.map(span =>
      span.start.equals(note.start) && span.end.equals(note.end) ? note : {...note,...span,cropped:true as const});
  }) : completeNotes;
  if (!projection && notes.filter(note => !note.muted).length > 4096) fail('MIDI performance may contain at most 4096 notes.');
  for (const note of notes) if (!note.timingIssue && (note.start.compare(0)<0 || note.end.compare(note.start)<=0)) {
    if (inspection) {
      for (const id of note.sourceNoteIds) inspection.unavailable.add(id);
      continue;
    }
    const issue = new ScoreError('unsupported-musicxml','MIDI note attack, release or grace timing produces an invalid endpoint.');
    if (!mixed?.routeChecks) MidiOutputLimitation.xml('note-timing', issue, note.source.element,
      [note.traversal, note.start.toFraction(), note.end.toFraction(), [...note.sourceNoteIds]]);
    const run = runs[note.traversal!]!;
    note.timingIssue = {at:mapTime(run.cursor.add(note.sourceAt.sub(run.start))),issue};
  }
  const boundGraceTiming=!!mixed && played.some(note=>note.source.view.grace) && played.some(note=>!note.source.view.cue && mixed.excluded.has(note.source.view.id));
  const hiddenControls = [...controlEnds.values()].map(end => ({...end, at:mapTime(end.at,true)})).filter(end => !fine || end.at.compare(cursor)<=0);
  const controls = timed.filter(value => {
    if (fine && value.at.compare(cursor)>0) return false;
    if (!projectControl || !value.sourceControl) return true;
    const source=projectControl(value.sourceControl);
    if (source) { value.sourceControl=source; return true; }
    hiddenControls.push({source:value.sourceControl,at:value.at});
    return false;
  });
  return { bindings, notes, ...(mixed?.routeChecks ? {inspectRecording:true as const} : {}), recordingStates, limits:fine ? limits.filter(limit => limit.at.compare(cursor)<=0) : limits, omittedWritten, releaseTail, hiddenByLayout, hiddenBoundNotes, hiddenControls, hiddenWrittenParts, timed:controls, cursor, expressions, index, partList, clock, itinerary, runs, mapTime, instruments, maps, boundGraceTiming };
}

/** Generated XML voices for captured Clip writeback; bound grace donors require the complete forward projection. */
export function deriveXmlPlayback(...args:Parameters<typeof xmlPlaybackSteps>) {
  return yieldPlayback(xmlPlaybackSteps(...args),args[1].signal);
}

export async function projectXmlPlayback(document: ScoreDocument, partId: string, excluded: ReadonlySet<string>, signal?: AbortSignal) {
  const result = await projectScorePerformance(document, signal ? { signal } : {}, 'notes');
  return linkedXmlNotes(result, partId, excluded);
}
export function linkedXmlNotes(result: Awaited<ReturnType<typeof projectScorePerformance>>, partId: string, excluded: ReadonlySet<string>) {
  if(result.boundGraceTiming) fail('Grace timing with bound notes cannot be projected to the linked Clip.');
  return result.xmlNotes.filter(note => note.part === partId && !excluded.has(note.source.view.id));
}

/** Route only the written instruments used by a performed note or an authored control. */
function assignWrittenChannels(notes: PlayedNote[], timed: TimedEvent[], partList: Element) {
  const active = new Set<string>(), activeParts = new Set<string>(), occupied = new Set<string>();
  const logical = new Map<number, Set<number>>(), physical = new Map<string, number>();
  const owner = (part: string, instrumentId: string | undefined, channel: number) => JSON.stringify([part, instrumentId, channel]);
  function retain(part: string, instrumentId: string | undefined, port: number, channel: number) {
    active.add(owner(part, instrumentId, channel));
    activeParts.add(part);
    if (channel < 16) occupied.add(`${port}:${channel}`);
    else {
      const channels = logical.get(port) ?? new Set<number>();
      channels.add(channel);
      logical.set(port, channels);
    }
  }
  for (const note of notes) retain(note.part, note.instrument.id, note.port, note.channel);
  const parts = new Map(childElements(partList, 'score-part').map(part => [part.getAttribute('id'), part]));
  for (const value of timed) if ('channel' in value.event) {
    if (value.sourceControl || hasExplicitInitialControl(value, parts.get(value.part)))
      retain(value.part, value.instrumentId, value.port ?? 0, value.event.channel);
  }
  for (const [port, channels] of logical) for (const channel of [...channels].sort((a, b) => a - b)) {
    const next = automaticMidiChannel(port, occupied);
    if (next === undefined) return fail('MIDI export has exhausted the available instrument channels.');
    occupied.add(`${port}:${next}`);
    physical.set(`${port}:${channel}`, next);
  }
  const channelAt = (port: number, channel: number) => physical.get(`${port}:${channel}`) ?? channel;
  for (const note of notes) note.channel = channelAt(note.port, note.channel);
  const explicitPorts = new Set([...parts].filter(([, declaration]) =>
    childElements(declaration, 'midi-device').length > 0).map(([id]) => id));
  const controls = timed.flatMap(value => {
    if (value.event.type === 'portPrefix' && !activeParts.has(value.part) && !explicitPorts.has(value.part)) return [];
    if (!('channel' in value.event)) return [value];
    if (!active.has(owner(value.part, value.instrumentId, value.event.channel))) return [];
    return [{...value, event:{...value.event, channel:channelAt(value.port ?? 0, value.event.channel)}}];
  });
  return { occupied, controls };
}

export function* xmlScoreMidiSteps(document: ScoreDocument, options: ScorePlaybackOptions) {
  const { signal } = options;
  const { notes: writtenNotes, timed: logical, cursor, releaseTail, hiddenControls, index, partList } = yield* xmlPlaybackSteps(document, options);
  const notes = writtenNotes.filter(note => !note.muted);
  const endOfScore = hiddenControls.reduce((end, event) => event.at.compare(end) > 0 ? event.at : end,
    releaseTail && releaseTail.compare(cursor) > 0 ? releaseTail : cursor);
  const { occupied, controls } = assignWrittenChannels(notes, logical, partList);
  const declarations = new Map<string, Instrument[]>();
  for (const note of notes) {
    const values = declarations.get(note.part) ?? [];
    if (!values.some(item => item.id === note.instrument.id && item.channel === note.channel))
      values.push({...note.instrument, channel:note.channel});
    declarations.set(note.part, values);
  }
  yield* sharedChannelChecks(controls, declarations, part => index.view.parts.find(value => value.id === part)?.name ?? part);
  const entries = notes.map(note=>({note,start:note.start,end:note.end,pitch:note.pitch!,port:note.port,channel:note.channel,fixed:false,percussion:note.source.view.kind==='unpitched'}));
  const lanes = allocatePlaybackLanes(entries, occupied, signal), timed = [...controls];
  // Match mixed-track sends: release the old key before a same-tick track write and the new attack.
  for (const value of controls) if (value.notationControl && !value.restored) value.order = 2;
  for (const entry of entries) entry.note.channel=entry.channel;
  for (const lane of lanes) {
    const part=entries.find(entry=>entry.port===lane.port && entry.channel===lane.channel)!.note.part;
    for (const value of controls) if ((value.port ?? 0)===lane.port && 'channel' in value.event && value.event.channel===lane.sourceChannel) {
      timed.push({...value,part,port:lane.port,event:{...value.event,channel:lane.channel}});
    }
  }
  for (const note of notes) {
    timed.push({ traversal:note.traversal??0,intervalIndex:note.intervalIndex??0,at: note.start, part: note.part, order: 3, event: { type: 'noteOn', deltaTime: 0, channel: note.channel, noteNumber: note.pitch!, velocity: note.velocity } },
      { traversal:note.traversal??0,intervalIndex:note.endIntervalIndex??0,at: note.end, part: note.part, order: 1, event: { type: 'noteOff', deltaTime: 0, channel: note.channel, noteNumber: note.pitch!, velocity: note.release } });
  }
  const grid = notationMidiTickGrid(timed.map(value => value.at), endOfScore, timed.flatMap(value=>value.event.type==='setTempo' ? [value.at] : []), notes);
  const { division, tick } = grid;
  for (const note of notes) if (tick(note.end) <= tick(note.start)) fail('The MIDI tick grid collapses a positive note duration.');
  const tracks = new Map<string, (TimedEvent & {tick:number})[]>([['', []]]);
  for (const value of timed) {
    const key = value.event.type === 'setTempo' || value.event.type === 'timeSignature' ? '' : value.part;
    const track = tracks.get(key) ?? []; track.push({ ...value, tick: tick(value.at) }); tracks.set(key, track);
  }
  if (tracks.size > 32) fail('MIDI performance supports at most 32 tracks.');
  if (timed.length + tracks.size > MAX_STANDARD_MIDI_EVENTS) fail('MIDI performance may contain at most 200000 events.');
  const encoded: MidiEvent[][] = [];
  for (const track of tracks.values()) {
    yield;
    track.sort((a, b) => a.tick - b.tick || (a.traversal??0)-(b.traversal??0) || (a.intervalIndex??0)-(b.intervalIndex??0) || a.order - b.order || a.at.compare(b.at));
    let previousTick = 0;
    const seen = new Map<string, { at: Fraction; tick: number; event: string }>();
    const output: MidiEvent[] = [];
    for (const value of track) {
      throwIfAborted(signal);
      if (value.event.type === 'setTempo' || value.event.type === 'timeSignature') {
        const key = value.event.type, prior = seen.get(key), identity = JSON.stringify(value.event);
        if (prior?.tick === value.tick && !prior.at.equals(value.at) && prior.event !== identity) fail('The MIDI tick grid collapses distinct tempo or meter changes.');
        if (prior?.tick === value.tick && prior.event === identity) continue;
        seen.set(key, { at: value.at, tick: value.tick, event: identity });
      }
      output.push({ ...value.event, deltaTime: integer(value.tick - previousTick, 0, 0x0fffffff, 'MIDI event delta') }); previousTick = value.tick;
    }
    const end = Math.max(previousTick, tick(endOfScore));
    output.push({ type: 'endOfTrack', deltaTime: integer(end - previousTick, 0, 0x0fffffff, 'MIDI track end') }); encoded.push(output);
  }
  const bytes = Uint8Array.from(writeMidi({ header: { format: 1, numTracks: encoded.length, ticksPerBeat: division }, tracks: encoded }));
  if (bytes.byteLength > MAX_MIDI_ATTACHMENT_BYTES) fail('MIDI performance output exceeds 8 MiB.');
  throwIfAborted(signal);
  return { bytes, grid };
}
