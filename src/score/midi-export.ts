import { Buffer } from 'node:buffer';
import { playbackFine } from './playback-fine.js';
import { isSoundingPlaybackNote, playbackNoteContext, resolvePlaybackNote, playbackDynamics as percent, type PlaybackNoteContext } from './playback-note.js';
import { indexPlaybackTies, tieNumber } from './ties.js';
import { allocatePlaybackLanes, declaredInstrumentChannels } from './playback-routing.js';
import { soundInstruction, unsupportedPlayback } from './playback-diagnostic.js';
import { performancePosition } from './annotation-time.js';
import { scorePerformanceView } from './performance-groups.js';
import { midiTickGrid } from './midi-tick-grid.js';
import Fraction from 'fraction.js';
import { uiMessage, type UiMessageDescriptor } from '../i18n/ui-message.js';
import { writeMidi, type MidiEvent } from 'midi-file';
import type { Element } from '@xmldom/xmldom';
import { MAX_MIDI_ATTACHMENT_BYTES } from '../attachments/contracts.js';
import { MAX_STANDARD_MIDI_EVENTS } from '../attachments/midi.js';
import { throwIfAborted, yieldToHost } from '../runtime/host.js';
import { indexMusicXml, type IndexedScoreMeasure, type IndexedScoreNote } from './index.js';
import { parseMusicXml, child, childElements, childText } from './xml.js';
import { ScoreError, type ScoreDocument } from './types.js';
import { derivePlaybackItinerary, playbackContains } from './playback-itinerary.js';
import { measureTimeline } from './measure-timeline.js';
import { playbackRuns, playbackHasTail, playbackContext, playbackNoteOccurrences, restoredPlaybackMaps, type PlaybackRun } from './playback-clock.js';
import { DEFAULT_PLAYBACK_TEMPO, globalControlsAt, playbackPasses } from './global-controls.js';
import { localPlaybackControlSpecs } from './playback-control-specs.js';
import { applyGraceTiming, type PlayedNote } from './midi-export-grace.js';
import { validatePlaybackMaps } from './midi-export-maps.js';
import { resolveSourceTimeline, validateSharedChannels, midiStateField, type SourceTimeline } from './midi-export-state.js';
import { exportMixedScoreMidi, exportProjectMidi, projectScorePerformance } from './midi-export-mixed.js';
import { projectedMeterMaps } from './meter-projection.js';

const fail = (message: string | UiMessageDescriptor): never => { throw new ScoreError('unsupported-musicxml', message); };
export interface Instrument { id: string; port: number; channel: number; explicit: boolean; program: number; unpitched?: number; bank?: number; volume?: number; pan?: number }
export interface SourceEvent { element?: Element; nodeId?: string; intervalIndex?:number; part: string; measure: number; at: Fraction; key: string; event?: MidiEvent; dynamics?: number; staff?: number | undefined; pass?: number[] | undefined; instrumentId?: string; instrumentPatch?: Element; pedal?: { controller: number; value: number } }
export interface TimedEvent { phase?: number; port?: number; traversal?:number; intervalIndex?:number; at: Fraction; event: MidiEvent; part: string; order: number; instrumentId?: string; sourceControl?: SourceEvent; initial?: boolean }
const number = (value: string, label: string): number => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) fail(uiMessage('MIDI export requires a finite {label}.', { label: uiMessage(label) }));
  return parsed;
};
const integer = (value: number, min: number, max: number, label: string): number => {
  if (!Number.isSafeInteger(value) || value < min || value > max) fail(uiMessage('MIDI export cannot represent this {label}.', { label: uiMessage(label) }));
  return value;
};
const passes = playbackPasses;
function instrument(element: Element, fallback: Instrument): Instrument {
  const value = (name: string) => childText(element, name);
  const channel = value('midi-channel'), program = value('midi-program'), unpitched = value('midi-unpitched'), bank = value('midi-bank');
  if (value('elevation') !== undefined && number(value('elevation')!, 'elevation') !== 0) fail('MIDI 1.0 export does not represent spatial elevation.');
  return { ...fallback, id: element.getAttribute('id') ?? fallback.id,
    ...(channel === undefined ? {} : { channel: integer(Number(channel), 1, 16, 'MIDI channel') - 1, explicit: true }),
    ...(program === undefined ? {} : { program: integer(Number(program), 1, 128, 'MIDI program') - 1 }),
    ...(unpitched === undefined ? {} : { unpitched: integer(Number(unpitched), 1, 128, 'unpitched MIDI note') - 1 }),
    ...(bank === undefined ? {} : { bank: integer(Number(bank), 1, 16384, 'MIDI bank') - 1 }),
    ...(value('volume') === undefined ? {} : { volume: integer(Math.round(number(value('volume')!, 'volume') * 1.27), 0, 127, 'MIDI volume') }),
    ...(value('pan') === undefined ? {} : { pan: integer(Math.round((number(value('pan')!, 'pan') + 90) * 127 / 180), 0, 127, 'MIDI pan') }),
  };
}
function instrumentEvents(value: Instrument): MidiEvent[] {
  const channel = value.channel, result: MidiEvent[] = [];
  if (value.bank !== undefined) {
    result.push({ type: 'controller', deltaTime: 0, channel, controllerType: 0, value: value.bank >> 7 },
      { type: 'controller', deltaTime: 0, channel, controllerType: 32, value: value.bank & 127 });
  }
  result.push({ type: 'programChange', deltaTime: 0, channel, programNumber: value.program });
  for (const [controllerType, amount] of [[7, value.volume], [10, value.pan]] as const) if (amount !== undefined) {
    result.push({ type: 'controller', deltaTime: 0, channel, controllerType, value: amount });
  }
  return result;
}
async function sourceEvents(measures: IndexedScoreMeasure[], instruments: Map<string, Instrument[]>, signal?: AbortSignal, includeMeter = true, meterPart?: string): Promise<SourceEvent[]> {
  const result: SourceEvent[] = [];
  let work = 0;
  for (const measure of measures) {
    throwIfAborted(signal);
    for (const entry of measure.entries) {
      if (++work % 256 === 0) await yieldToHost(signal);
      if (entry.node.nodeType !== 1) continue;
      const element = entry.node as Element;
      if (element.namespaceURI !== measure.element.namespaceURI) continue;
      const base = measure.start.add(entry.before);
      result.push(...globalControlsAt(measure, entry, includeMeter && (!meterPart || meterPart === measure.partId)));
      if (element.localName === 'attributes') {
        for (const transpose of childElements(element, 'transpose')) if (child(transpose, 'double')) fail('MIDI export does not yet interpret doubled instrument transposition.');
        if (child(element, 'measure-style') && childElements(child(element, 'measure-style')!).some(value => ['measure-repeat', 'beat-repeat'].includes(value.localName ?? ''))) fail('MIDI export does not yet expand measure or beat repeat shorthand.');
      }
      if (element.localName !== 'sound' && element.localName !== 'direction') continue;
      const direction = element.localName === 'direction' ? element : undefined;
      const sound = direction ? child(direction, 'sound') : element;
      const at = sound ? performancePosition(sound, base, entry.divisions, direction)
        : performancePosition(element, base, entry.divisions, direction);
      const staff = direction && childText(direction, 'staff') !== undefined ? Number(childText(direction, 'staff')) : undefined;
      const pass = passes(sound?.getAttribute('time-only') ?? null);
      const defaults = instruments.get(measure.partId) ?? [];
      const local = localPlaybackControlSpecs(direction, sound);
      if (sound) {
        for (let index = 0; index < sound.attributes.length; index++) {
          const attribute = sound.attributes.item(index)!;
          switch (attribute.name) {
            case 'tempo': break;
            case 'dynamics': result.push({ element, nodeId: element.getAttribute('id') ?? `${element.localName}:${measure.entries.indexOf(entry)}`, part: measure.partId, measure: measure.measureIndex, at, key: `dynamics:${staff ?? '*'}`, dynamics: percent(attribute.value), staff, pass }); break;
            case 'damper-pedal': case 'soft-pedal': case 'sostenuto-pedal': break;
            case 'id': case 'divisions': case 'time-only': case 'dacapo': case 'dalsegno': case 'tocoda': case 'segno': case 'coda': case 'fine': case 'forward-repeat': break;
            default: fail(unsupportedPlayback(measure, soundInstruction(attribute.name)));
          }
        }
        for (const nested of childElements(sound)) if (nested.localName !== 'offset' && nested.localName !== 'midi-instrument') fail(unsupportedPlayback(measure, uiMessage('playback instruction {element}', { element: nested.localName! })));
        for (const nested of local?.instruments ?? []) {
          const id = nested.getAttribute('id');
          if (!defaults.some(value => value.id === id)) fail('A playback instrument change references an unknown instrument.');
          result.push({ element, nodeId: element.getAttribute('id') ?? `${element.localName}:${measure.entries.indexOf(entry)}`, part: measure.partId, measure: measure.measureIndex, at, key: `instrument:${id}`, instrumentPatch: nested, pass });
        }
      }
      if (direction) for (const type of childElements(direction, 'direction-type')) for (const nested of childElements(type)) {
        if (nested.localName === 'octave-shift') fail('MIDI export does not yet interpret octave-shift playback.');
      }
      if (local?.invalidPedal) fail('MIDI export does not yet interpret this pedal change.');
      for (const { controller, value } of local?.pedals ?? []) {
        const amount = typeof value === 'number' ? value : value === 'yes' ? 127 : value === 'no' ? 0 : integer(Math.round(number(value, 'pedal percentage') * 1.27), 0, 127, 'pedal percentage');
        result.push({ element, nodeId: element.getAttribute('id') ?? `${element.localName}:${measure.entries.indexOf(entry)}`, part: measure.partId, measure: measure.measureIndex, at, key: `pedal:${controller}`, pedal: { controller, value: amount }, pass });
      }
    }
  }
  return result.sort((a, b) => a.at.compare(b.at));
}
function mergeTies(notes: PlayedNote[]): PlayedNote[] {
  const sounding = notes.filter(isSoundingPlaybackNote).sort((a, b) => a.start.compare(b.start));
  const active = new Map<string, PlayedNote[]>(), result: PlayedNote[] = [];
  const key = (note: PlayedNote, type: 'start' | 'stop') => JSON.stringify([note.part, note.source.view.voice, tieNumber(note.source, type), note.port, note.channel, note.pitch, note.traversal]);
  for (const note of sounding) {
    const ties = childElements(note.source.element, 'tie').filter(tie => {
      const only = passes(tie.getAttribute('time-only')); return !only || only.includes(note.pass);
    });
    const start = note.tieStart ?? ties.some(tie => tie.getAttribute('type') === 'start'), stop = note.tieStop ?? ties.some(tie => tie.getAttribute('type') === 'stop');
    let origin = note;
    if (stop) {
      const candidates = active.get(key(note, 'stop')) ?? [];
      const matches = candidates.filter(value => value.end.equals(note.start));
      if (matches.length !== 1) fail('A sound tie has a missing or ambiguous contiguous note.');
      origin = matches[0]!; origin.end = note.end; origin.release = note.release; if(note.endIntervalIndex!==undefined)origin.endIntervalIndex=note.endIntervalIndex;
      origin.sourceComplete = origin.sourceComplete && note.sourceComplete;
      if (origin.sourceNoteIds !== note.sourceNoteIds) origin.sourceNoteIds = new Set([...origin.sourceNoteIds, ...note.sourceNoteIds]);
      candidates.splice(candidates.indexOf(origin), 1);
    } else { result.push(note); if (result.length > 4096) fail('MIDI performance may contain at most 4096 notes.'); }
    if (start) { const identity = key(note, 'start'), candidates = active.get(identity) ?? []; candidates.push(origin); active.set(identity, candidates); }
  }
  if ([...active.values()].some(values => values.length)) fail('A sound tie has no contiguous stopping note in the playback sequence.');
  return result;
}

/** Derives a bounded MIDI 1.0 performance. Unspecified grace groups borrow 1/8
 * of the following note, capped at half a quarter. Timing stays rational until
 * SMF encoding; beyond exact 15-bit PPQN, 32760 PPQN rounds to the nearest tick
 * (maximum 1/65520 quarter), rejecting collapsed notes and map collisions. */
export async function exportScoreMidi(document: import('./project.js').ScoreOwnerDocument, options: { signal?: AbortSignal } = {}): Promise<Uint8Array> {
  const { signal } = options;
  throwIfAborted(signal);
  if (document.version === 3) return exportProjectMidi(document, options);
  const validated = scorePerformanceView(document);
  if (validated.groups.length) return exportMixedScoreMidi(validated, options);
  return exportXmlScoreMidi(document, options);
}

interface MixedXmlContext { excluded: ReadonlySet<string> }
export interface ScorePlaybackOptions { signal?: AbortSignal; authoredRestTail?: boolean; projectMeter?: 'primary' | 'omit' }
async function prepareXmlPlayback(document: ScoreDocument, options: ScorePlaybackOptions, mixed: boolean, projection = false) {
  const { signal } = options;
  await yieldToHost(signal);
  const xml = parseMusicXml(document.xml), index = indexMusicXml(xml);
  const partList = child(xml.documentElement!, 'part-list')!;
  const instruments = new Map<string, Instrument[]>(), bound = new Map<string, number>();
  if (document.version === 2) for (const group of document.groups) if (group.kind === 'midi' && !group.routing) {
    for (const part of group.parts) if (!bound.has(part.partId)) bound.set(part.partId, part.channel - 1);
  }
  const { channels, occupied } = declaredInstrumentChannels(partList, bound);
  for (const declaration of childElements(partList, 'score-part')) {
    const id = declaration.getAttribute('id')!, definitions = childElements(declaration, 'midi-instrument');
    const ports = childElements(declaration, 'midi-device').flatMap(device => device.hasAttribute('port') ? [integer(Number(device.getAttribute('port')), 1, 16, 'MIDI device port') - 1] : []);
    if (new Set(ports).size > 1) fail('MIDI export requires one explicit MIDI device port per part.');
    const port = ports[0] ?? 0;
    const values: Instrument[] = [];
    for (const definition of definitions.length ? definitions : [declaration]) {
      const channel = channels.get(definition);
      if (channel === undefined) fail('MIDI export has exhausted the available instrument channels.');
      values.push(instrument(definition, { id: definition.getAttribute('id') ?? id, port, channel: channel!, explicit: false, program: 0 }));
    }
    instruments.set(id, values);
  }
  const events = await sourceEvents(index.measures, instruments, signal, !projection && options.projectMeter !== 'omit', options.projectMeter === 'primary' || document.version===2 && document.meterPlayback==='primary-part' ? index.view.parts[0]?.id : undefined);
  if (events.length > MAX_STANDARD_MIDI_EVENTS) fail('Score playback controls exceed the MIDI event processing budget.');
  const clock = measureTimeline(index);
  for (const event of events) {
    const measure=clock.measureMap.get(JSON.stringify([event.part,event.measure]))!;
    event.at=clock.at(measure,event.at);event.intervalIndex=clock.intervalAt(measure,event.at)??(event.at.compare(0)<0?-1:clock.intervals.length);
  }
  events.sort((a,b)=>a.at.compare(b.at)||(a.intervalIndex??0)-(b.intervalIndex??0));
  const eventsByPart = new Map(index.view.parts.map(part => [part.id, events.filter(event => event.part === part.id)]));
  const { itinerary, clock: playbackTimeline, maps } = await preparePlaybackMaps(document, index, events, mixed, signal);
  return { index, instruments, events, eventsByPart, occupied, itinerary, clock: playbackTimeline, maps };
}

/** Parse the canonical tempo and meter timeline without assigning MIDI channels. */
export async function preparePlaybackMaps(document: ScoreDocument, index: ReturnType<typeof indexMusicXml>, events: SourceEvent[], mixed: boolean, signal?: AbortSignal) {
  const clock=measureTimeline(index);
  const itinerary = await derivePlaybackItinerary(clock, signal);
  let maps = events.filter(value => value.event?.type === 'setTempo' || value.event?.type === 'timeSignature');
  if(document.version===2 && document.meterPlayback) {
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
  if (mixed && document.version === 2 && !document.meterPlayback && document.meterProjections?.length) {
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

export async function deriveXmlPlayback(document: ScoreDocument, options: ScorePlaybackOptions, mixed?: MixedXmlContext, projection = false) {
  const { signal } = options;
  const { index, instruments, events, eventsByPart, occupied, itinerary, clock, maps } = await prepareXmlPlayback(document, options, !!mixed, projection);
  const notesByPart = new Map<string, IndexedScoreNote[]>(index.view.parts.map(part => [part.id, []]));
  for (const note of index.notes.values()) notesByPart.get(note.view.partId)!.push(note);
  const timelines = new Map<string, SourceTimeline>();
  let stateWork = 0;
  const atNote = (note: IndexedScoreNote) => { const measure = clock.measureMap.get(JSON.stringify([note.view.partId, note.view.measureIndex]))!; return itinerary.point(measure, clock.at(measure, new Fraction(note.view.at)), note.element); };
  const atEvent = (event: SourceEvent) => itinerary.point(clock.measureMap.get(JSON.stringify([event.part,event.measure]))!,event.at,event.element);
  const appliesNote = (run: PlaybackRun, note: IndexedScoreNote, value: string | null) => { const point = atNote(note); return itinerary.applies(passes(value), point, playbackContext(run, point)); };
  const timelineFor = async (part: string, run: PlaybackRun) => {
    const entry = run.start, entryInterval = run.firstInterval;
    const sourceEvents = eventsByPart.get(part)!.filter(event => !event.event || !['setTempo', 'timeSignature'].includes(event.event.type) || maps.includes(event));
    const applies = (event: SourceEvent) => { const point = atEvent(event); return itinerary.applies(event.pass, point, playbackContext(run, point)); };
    const key = JSON.stringify([part, entry.toFraction(), entryInterval, run.from.order, sourceEvents.filter(event => event.pass).map(applies)]);
    let cached = timelines.get(key);
    if (!cached) {
      const sourceNotes = notesByPart.get(part)!;
      stateWork += sourceNotes.length + sourceEvents.length;
      if (stateWork > 400000) fail('Playback state resolution exceeds the 400000-step MIDI processing budget.');
      const timeline = await resolveSourceTimeline(sourceEvents, sourceNotes, instruments.get(part)!, applies, instrument, instrumentEvents, signal, note=>{const measure=clock.measureMap.get(JSON.stringify([note.view.partId,note.view.measureIndex]))!,at=clock.at(measure,new Fraction(note.view.at)),intervalIndex=clock.intervalAt(measure,at)!;return at.compare(entry)<0||at.equals(entry)&&intervalIndex<entryInterval?{at:entry,intervalIndex:entryInterval}:{at,intervalIndex};},atEvent);
      cached = timeline; timelines.set(key, cached);
    }
    return cached;
  };
  type SourceIdentity = Pick<PlayedNote, 'logicalId' | 'sourceNoteIds' | 'sourceComplete'>;
  const contexts = new Map<SourceTimeline, { notes: Map<string, PlaybackNoteContext>; sources: Map<string, Map<string, SourceIdentity>> }>();
  let tieWork = 0;
  const contextFor = async (part: string, run: PlaybackRun, timeline: SourceTimeline) => {
    const sourceNotes = notesByPart.get(part)!;
    let context = contexts.get(timeline);
    if (!context) {
      const notes = new Map<string, PlaybackNoteContext>();
      for (const [i, source] of sourceNotes.entries()) { if (i % 256 === 0) await yieldToHost(signal); notes.set(source.view.id, playbackNoteContext(source, timeline.notes.get(source.view.id)!)); }
      context = { notes, sources: new Map() }; contexts.set(timeline, context);
    }
    const category = JSON.stringify(sourceNotes.flatMap(source => [source.element, ...childElements(source.element, 'tie')].filter(element => element.hasAttribute('time-only')).map(element => appliesNote(run, source, element.getAttribute('time-only')))));
    let sources = context.sources.get(category);
    if (!sources) {
      tieWork += sourceNotes.length;
      if (tieWork > 400000) fail('Playback state resolution exceeds the 400000-step MIDI processing budget.');
      const complete = sourceNotes.map(source => {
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
  };
  const played: PlayedNote[] = [], timed: TimedEvent[] = [];
  const expressions: { note: IndexedScoreNote; traversal: number; velocity?: number; release?: number; channel?: number; startOffset?: Fraction; endOffset?: Fraction }[] = [];
  const offsets=new Map<PlayedNote,{attack:Fraction;release:Fraction}>();
  const expressionTiming = new Map<PlayedNote, { expression: typeof expressions[number]; start: Fraction; end: Fraction }>();
  for (const event of events) if (event.instrumentPatch) {
    const channel = childText(event.instrumentPatch, 'midi-channel');
    if (channel !== undefined) { occupied.add(Number(channel) - 1); }
  }
  for (const [part, values] of instruments) {
    timed.push({ at: new Fraction(0), event: { type: 'portPrefix', deltaTime: 0, port: values[0]!.port }, part, order: 0, initial: true });
    for (const value of values) {
      for (const event of instrumentEvents(value)) timed.push({ at: new Fraction(0), event, part, order: 0, instrumentId: value.id, initial: true });
    }
  }
  if (!mixed) timed.push({ at: new Fraction(0), event: { type: 'setTempo', deltaTime: 0, microsecondsPerBeat: DEFAULT_PLAYBACK_TEMPO }, part: '', order: 0 });
  let cursor = new Fraction(0);
  const runs=playbackRuns(itinerary), fine=playbackFine(index,clock,itinerary,runs.at(-1));
  const occurrences=new Map<number,ReturnType<typeof playbackNoteOccurrences>>();
  for(const note of playbackNoteOccurrences(index,clock,itinerary)){const values=occurrences.get(note.runIndex)??[];values.push(note);occurrences.set(note.runIndex,values);}
  for (const [runIndex,run] of runs.entries()) {
    cursor=run.cursor;
    if(cursor.compare(100000)>0)fail('Expanded MIDI playback exceeds 100000 quarter notes.');
    await yieldToHost(signal);
    const final=playbackHasTail(itinerary,run);
    const contains=(event:SourceEvent)=>{
      const owner=clock.measureMap.get(JSON.stringify([event.part,event.measure]))!,interval=clock.intervalAt(owner,event.at);
      return interval===undefined?final&&event.at.compare(run.end)>=0:playbackContains(run,itinerary.point(owner,event.at,event.element));
    };
    const atEntry = (event: SourceEvent) => event.at.equals(run.start) && atEvent(event).phase === run.from.phase && contains(event);
    const entryMaps = maps.filter(event => atEntry(event) && itinerary.applies(event.pass,atEvent(event),playbackContext(run,atEvent(event))));
    const restoreMaps = restoredPlaybackMaps(maps,run,itinerary,clock).filter(event => !entryMaps.some(immediate => immediate.key === event.key));
    if(!mixed&&!restoreMaps.some(event=>event.key==='tempo')&&!entryMaps.some(event=>event.key==='tempo'))timed.push({traversal:runIndex,intervalIndex:run.firstInterval,at:cursor,event:{type:'setTempo',deltaTime:0,microsecondsPerBeat:DEFAULT_PLAYBACK_TEMPO},part:'',order:0});
    for(const map of restoreMaps)if(!projection||map.event?.type!=='timeSignature')timed.push({traversal:runIndex,intervalIndex:run.firstInterval,at:cursor,event:map.event!,part:map.part,order:0,sourceControl:map});
    for(const part of index.view.parts) {
      if(!instruments.has(part.id))continue;
      const timeline=await timelineFor(part.id,run);
      const context = await contextFor(part.id, run, timeline);
      const immediate=new Set(timeline.controls.filter(value=>value.event&&atEntry(value)).map(value=>JSON.stringify([value.instrumentId,midiStateField(value.event!)])));
      for(const restored of runIndex ? timeline.restore(run.from) : [])if(!immediate.has(JSON.stringify([restored.instrumentId,midiStateField(restored.event)])))timed.push({traversal:runIndex,intervalIndex:run.firstInterval,at:cursor,event:restored.event,part:part.id,order:0,instrumentId:restored.instrumentId,...(restored.sourceControl?{sourceControl:restored.sourceControl}:{initial:true})});
      for(const event of timeline.controls)if(event.event&&contains(event)&&(!projection||event.event.type!=='timeSignature'))timed.push({traversal:runIndex,intervalIndex:event.intervalIndex??run.lastInterval,at:cursor.add(event.at.sub(run.start)),event:event.event,part:part.id,order:0,sourceControl:event,...(event.instrumentId?{instrumentId:event.instrumentId}:{})});
      for(const occurrence of (occurrences.get(runIndex)??[]).filter(value=>value.part===part.id)) {
        throwIfAborted(signal);
        const {source,start,end:stop}=occurrence,element=source.element;
        const fineEnd = runIndex===runs.length-1 ? fine?.ends.get(source.view.id) : undefined;
        const expression = resolvePlaybackNote(context.notes.get(source.view.id)!);
        expressions.push({ note: source, traversal: runIndex, ...(expression.instrument.explicit ? { channel: expression.instrument.channel } : {}),
          ...(expression.authoredVelocity === undefined ? {} : { velocity: expression.authoredVelocity }),
          ...(expression.authoredRelease === undefined ? {} : { release: expression.authoredRelease }) });
        if(played.length>=200000)fail('Expanded score exceeds the MIDI event processing budget.');
        const measure=clock.measureMap.get(JSON.stringify([source.view.partId,source.view.measureIndex]))!,originalStart=clock.at(measure,new Fraction(source.view.at)),originalEnd=originalStart.add(source.view.duration);
        const note:PlayedNote={...expression,...context.sources.get(source.view.id)!,sourceAt:originalStart.compare(run.start)<0?run.start:originalStart,start,end:fineEnd ?? stop,traversal:runIndex,intervalIndex:Math.max(clock.intervalAt(measure,originalStart)!,run.firstInterval),endIntervalIndex:Math.min(clock.intervalAt(measure,originalEnd)??run.lastInterval,run.lastInterval),...(runIndex>0&&originalStart.compare(run.start)<=0?{tieStop:false}:{}),...(!final&&originalEnd.compare(run.end)>=0?{tieStart:false}:{}),part:part.id,pass:occurrence.pass};
        const attack=new Fraction(element.getAttribute('attack')??'0').div(source.divisions),release=new Fraction(element.getAttribute('release')??'0').div(source.divisions);
        const shiftedStart=originalStart.add(attack),shiftedEnd=originalEnd.add(release);
        const performedAttack=runIndex>0&&shiftedStart.compare(run.start)<0?(originalStart.compare(run.start)<0?new Fraction(0):run.start.sub(originalStart)):originalStart.compare(run.start)<0?(shiftedStart.compare(run.start)>0?shiftedStart.sub(run.start):new Fraction(0)):attack;
        const performedRelease=!final&&originalEnd.compare(run.end)>=0?(shiftedEnd.compare(run.end)<0?shiftedEnd.sub(run.end):new Fraction(0)):!final&&shiftedEnd.compare(run.end)>0?run.end.sub(originalEnd):release;
        offsets.set(note,{attack:performedAttack,release:performedRelease}); expressionTiming.set(note, { expression: expressions.at(-1)!, start, end: stop }); played.push(note);
      }
    }
    cursor=cursor.add(run.end.sub(run.start));
  }
  if (projection && mixed && played.some(note => note.source.view.grace) && played.some(note => mixed.excluded.has(note.source.view.id))) fail('Grace timing with bound notes cannot be projected to the linked Clip.');
  for (const event of timed) {
    const run = runs[event.traversal ?? 0];
    const physical = run ? run.start.add(event.at.sub(run.cursor)) : event.at;
    if (event.part) event.port = instruments.get(event.part)![0]!.port;
    event.phase = event.initial ? 0 : clock.controlPhase(physical, event.intervalIndex ?? 0);
  }
  await validatePlaybackMaps(timed.filter(value => value.sourceControl && ['setTempo', 'timeSignature'].includes(value.event.type)), signal, clock);
  if (!mixed) await validateSharedChannels(timed, instruments, signal, part => index.view.parts.find(value => value.id === part)?.name ?? part);
  const mapTime = applyGraceTiming(played, signal);
  for (const value of timed) value.at = mapTime(value.at, true);
  for (const note of played) {
    note.start = note.start.add(offsets.get(note)!.attack);
    note.end = note.end.add(offsets.get(note)!.release);
    const timing = expressionTiming.get(note)!;
    timing.expression.startOffset = note.start.sub(mapTime(timing.start));
    timing.expression.endOffset = note.end.sub(mapTime(timing.end, true));
  }
  cursor = mapTime(fine?.terminal ?? itinerary.terminal.cursor, true);
  if (cursor.compare(100000) > 0) fail('Expanded MIDI playback exceeds 100000 quarter notes.');
  const notes = mergeTies(played);
  if (notes.length > 4096) fail('MIDI performance may contain at most 4096 notes.');
  return { notes, timed: fine ? timed.filter(event=>event.at.compare(cursor)<=0) : timed, cursor, occupied, expressions, index, clock, itinerary, runs, mapTime, instruments, maps };
}

/** Shared rational playback before MIDI channel allocation and tick quantization. */
export async function projectXmlPlayback(document: ScoreDocument, partId: string, excluded: ReadonlySet<string>, signal?: AbortSignal) {
  const result = await projectScorePerformance(document, signal ? { signal } : {}, true);
  return result.xmlNotes.filter(note => note.part === partId && !excluded.has(note.source.view.id));
}

async function exportXmlScoreMidi(document: ScoreDocument, options: { signal?: AbortSignal } = {}, mixed?: MixedXmlContext): Promise<Uint8Array> {
  const { signal } = options;
  const { notes, timed, cursor, occupied } = await deriveXmlPlayback(document, options, mixed);
  allocatePlaybackLanes(notes, timed, new Set([...occupied].map(channel => `0:${channel}`)), signal);
  for (const note of notes) {
    if (note.start.compare(0) < 0 || note.end.compare(note.start) <= 0) fail('MIDI note attack, release or grace timing produces an invalid endpoint.');
    timed.push({ traversal:note.traversal??0,intervalIndex:note.intervalIndex??0,at: note.start, part: note.part, order: 2, event: { type: 'noteOn', deltaTime: 0, channel: note.channel, noteNumber: note.pitch!, velocity: note.velocity } },
      { traversal:note.traversal??0,intervalIndex:note.endIntervalIndex??0,at: note.end, part: note.part, order: 1, event: { type: 'noteOff', deltaTime: 0, channel: note.channel, noteNumber: note.pitch!, velocity: note.release } });
  }
  const { division, tick } = midiTickGrid(timed.map(value => value.at), cursor);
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
    await yieldToHost(signal);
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
    const end = Math.max(previousTick, tick(cursor));
    output.push({ type: 'endOfTrack', deltaTime: integer(end - previousTick, 0, 0x0fffffff, 'MIDI track end') }); encoded.push(output);
  }
  const bytes = Uint8Array.from(writeMidi({ header: { format: 1, numTracks: encoded.length, ticksPerBeat: division }, tracks: encoded }));
  if (bytes.byteLength > MAX_MIDI_ATTACHMENT_BYTES) fail('MIDI performance output exceeds 8 MiB.');
  throwIfAborted(signal);
  return bytes;
}
