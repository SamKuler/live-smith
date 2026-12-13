import { checkSplitSysEx } from './midi-sysex.js';
import { inheritRecordingControls } from './recording-control-inheritance.js';
import { mixedPatchChecks } from './midi-window-patch.js';
import { MidiOutputLimitation } from './midi-output-limitation.js';
import { hasNativeInstrumentRoute } from './native-instrument-route.js';
import { finishPlayback, yieldPlayback } from './playback-steps.js';
import { clipsPlaybackSpan } from './layout-selection-playback.js';
import { recordedPartSelection } from './midi-export-parts.js';
import { laneDisplayPrefix } from './project-notation.js';
import { effectiveMeters, tempoSamples, tempoPeriod } from './project-timing.js';
import { performanceTempoBpm } from './global-controls.js';
import { midiMeter } from './meter-projection.js';
import { createStorageId } from '../storage/id.js';
import type { ScoreProjectTiming } from './types.js';
import type { ScoreSection } from './section-mark.js';
import { rational } from './rhythm-time.js';
import { captureAddresses, captureRouteChecks, channelAddress, checkCaptureSends, retainCaptureTracks, type ControlImpact } from './recording-route-scope.js';
import type { RecordingRouteImpact } from './source-sync.js';
import { occurrenceVisits } from './occurrence-playback.js';
import { playbackWindowSteps, playbackMapIndex, playbackRunVisit, playbackRunWindow, projectPlaybackRuns, restoreSourceControls, windowPlaybackMap, type ProjectPlaybackRun } from './project-midi-window.js';
import { projectChannelAssignments, restoreProjectRouteEntries, type RouteRegion } from './project-midi-routing.js';
import { placedSourceNotation } from './project-source-tail.js';
import { retainedConductorTracks, sourceDeclaresTempo } from './project-conductor.js';
import { Buffer } from 'node:buffer';
import Fraction from 'fraction.js';
import { orderedPlaybackSends, orderedTrackSends, sequencedAttackControl } from './playback-send-order.js';
import { MAX_STANDARD_MIDI_EVENTS } from '../attachments/midi.js';
import { throwIfAborted } from '../runtime/host.js';
import { uiMessage } from '../i18n/ui-message.js';
import { clipPlaybackExpression, clipPlaybackNotes, orderedClipNotes, type ClipPlaybackExpression } from './clip-midi-export.js';
import { allocateTrackLanes } from './playback-routing.js';
import { sharedChannelChecks, type RecordingInstrumentState } from './midi-export-state.js';
import type { PlayedNote } from './midi-export-grace.js';
import { xmlPlaybackSteps, xmlScoreMidiSteps, instrumentControlField, hasExplicitInitialControl, type Instrument, type ScorePlaybackOptions, type TimedEvent } from './midi-export.js';
import { midiTickGrid, preferredMidiDivision, sectionTickGrid, sampledTempoGrid } from './midi-tick-grid.js';
import { activeDefaultClipGroups, midiPartRoute, mixedRouteAllocation, usesMidiRecordingPort, reservePartRecordings, type PlaybackRoute as Route } from './mixed-part-route.js';
import { pressureReceiverScope, retainPitchDependencies, retainSelectedKeyPressure } from './recorded-pitch-dependencies.js';
import { isMidiKeyPressure, materializeMidiPorts, MidiPerformanceError, performanceNotes, writeMidiPerformance, type MidiPerformanceNote, type MidiPerformanceEvent, type MidiPerformanceState } from './midi-performance.js';
import type { ScoreOwnerDocument, ScoreProjectV3 } from './project.js';
import { snapshotScoreDocument } from './snapshot.js';
import { measureTimeline } from './measure-timeline.js';
import { indexMusicXml } from './index.js';
import { playbackControlMembers, receivesPlaybackControl, playbackBindingKey } from './playback-bindings.js';
import { playbackLocation } from './playback-diagnostic.js';
import { child, childElements, parseMusicXml } from './xml.js';
import { ScoreError, type ScoreDocument, type ScoreLayout, type ScorePerformanceGroup, type MidiPerformanceGroup } from './types.js';
import { authorMidiEvent, comparePlaybackEvents, isEnd, playbackStateKey, sourceTrackSteps, rawPlaybackTracks, sourceNoteProjector, recordedReleaseReader, recordedVisitPlays, linkedSourceAttack, type PlaybackEvent, type PlaybackNote, type PlaybackTrack } from './source-playback.js';

export { performanceTempoBpm };

const fail = (message: string): never => { throw new ScoreError('unsupported-musicxml', message); };
type MapValue = { source: string; stream: string; kind: 'tempo' | 'meter'; at: Fraction; value: string };

type PlacedControls = ReadonlyMap<ScorePerformanceGroup, ReadonlySet<string>>;
type MixedPlaybackOptions = ScorePlaybackOptions & { placedControls?: PlacedControls };

/** All source backends enter this rational projection before MIDI encoding. */
function* scorePerformanceSteps(document: ScoreDocument, options: MixedPlaybackOptions = {}, output: 'midi' | 'project' | 'notes' | 'linked' = 'midi', inspectRecording?: Pick<RecordingRouteImpact,'sources'|'writtenNoteIds'>) {
  const includeMuted = output === 'notes';
  const projectionKind = output === 'notes' || output === 'linked' ? output : undefined;
  const projection = projectionKind !== undefined;
  const score = snapshotScoreDocument(document), excluded = new Set(score.bindings.map(value => value.noteId));
  const restrictedParts = new Set(options.partSelections?.map(selection=>selection.partId));
  const defaultGroups = new Map(score.defaults.map(value => [value.partId,value.groupId]));
  const pressureGroups=new Map<string,MidiPerformanceGroup>(), pressureTracks=new Map<string,string>();
  const omittedPressureKeys=new Map<string,ReadonlySet<number>>(), pressureScope=pressureReceiverScope();
  if (!projection && (options.parts || restrictedParts.size)) for (const group of score.groups) {
    if (group.kind!=='midi' || group.routing || !group.parts.some(part=>options.parts && !options.parts.has(part.partId) || restrictedParts.has(part.partId))) continue;
    const keys=new Set<number>();
    for (const track of group.performance.tracks) for (const e of track.events)
      if (e.kind==='channel' && isMidiKeyPressure(e)) keys.add(e.data[0]!);
    if (!keys.size) continue;
    pressureGroups.set(group.id,group);
    for (const track of group.performance.tracks) pressureTracks.set(group.id+':'+track.id,group.id);
    for (const {partId} of group.parts) if (defaultGroups.get(partId)===group.id && options.parts && !options.parts.has(partId))
      omittedPressureKeys.set(partId,keys);
  }
  const routeChecks = inspectRecording ? captureRouteChecks() : undefined;
  const xml = yield* xmlPlaybackSteps(score, options, { excluded, omittedPressureKeys, ...(routeChecks ? {routeChecks} : {}) }, projection);
  const visibleParts = options.parts ?? new Set(xml.index.view.parts.map(part=>part.id));
  const rawNotes = new Map(score.groups.flatMap(group => group.kind === 'midi' ? [[group.id, performanceNotes(group.performance)] as const] : []));
  const tracks = new Map<string, PlaybackTrack>(), used = new Set<string>();
  const { bindings } = xml, projectNote = sourceNoteProjector(xml, projection ? options.parts : undefined);
  const bindingHasVisibleMembers = new Map<string,boolean>();
  if (xml.hiddenByLayout.size) for (const [key,{notes}] of bindings) {
    if (notes.some(note=>xml.hiddenByLayout.has(note.view.id)))
      bindingHasVisibleMembers.set(key,notes.some(note=>!xml.hiddenByLayout.has(note.view.id)));
  }
  const affectedParts = new Set<string>();
  for (const id of xml.hiddenByLayout) {
    const {view}=xml.index.notes.get(id)!;
    if (view.kind!=='rest') affectedParts.add(view.partId);
  }
  function usesRecordedPort(note: Pick<PlayedNote,'part'|'source'|'instrument'> & {declaration?:Instrument}) {
    return usesMidiRecordingPort(hasNativeInstrumentRoute(note.source.element),
      note.declaration ?? xml.instruments.get(note.part)?.find(instrument => instrument.id === note.instrument.id));
  }
  function partPressureRoute(part:string,at:Fraction,instrument?:Instrument) {
    const groupId=defaultGroups.get(part), group=groupId && pressureGroups.get(groupId);
    return group ? midiPartRoute(group,part,at,instrument) : undefined;
  }
  if (pressureGroups.size) for (const note of xml.omittedWritten) {
    if (!usesRecordedPort(note)) continue;
    const route=partPressureRoute(note.part,note.sourceAt,note.instrument);
    if (route) pressureScope.observe(route.owner,route.port,route.channel,note.pitch!,'hidden');
  }
  const recordedNotes = new Map<string,PlaybackTrack>();
  let recordedTail = new Fraction(0), extentWork = 0;
  function* playingVisits(binding: ReturnType<typeof bindings.get>, start: Fraction, stop: Fraction, recorded: ClipPlaybackExpression) {
    for (let i = 0; i < xml.runs.length; i++) {
      if (++extentWork % 256 === 0) yield;
      throwIfAborted(options.signal);
      if (extentWork > 400000) fail('Playback state resolution exceeds the 400000-step MIDI processing budget.');
      const visit = projectNote(binding, start, stop, i);
      if (visit && recordedVisitPlays(visit, recorded, includeMuted)) yield visit;
    }
  }
  function* measureRecordedEnd(binding: ReturnType<typeof bindings.get>, start: Fraction, stop: Fraction, recorded: ClipPlaybackExpression = {}) {
    let played = false;
    for (const visit of playingVisits(binding, start, stop, recorded)) {
      if (visit === undefined) { yield; continue; }
      played = true;
      if (visit.off.compare(recordedTail) > 0) recordedTail = visit.off;
    }
    return played;
  }
  function* hasPlayingVisit(group: ScorePerformanceGroup, sourceId: string, start: Fraction, stop: Fraction, pitch:number, recorded: ClipPlaybackExpression = {}, raw?:MidiPerformanceNote) {
    const key = playbackBindingKey(group.id,sourceId), binding = bindings.get(key)!;
    if (binding?.cue || binding?.alternate) return false;
    let plays = false;
    const measureTail = bindingHasVisibleMembers.has(key);
    const part=binding.notes[0]!.view.partId, omittedPart=!visibleParts.has(part);
    let receiver: Pick<Route,'owner'|'port'|'channel'> | undefined;
    if (pressureGroups.size && (measureTail || omittedPart)) {
      if (group.routing) receiver=partPressureRoute(part,start);
      else if (raw && pressureGroups.has(group.id)) receiver={owner:group.id,port:raw.port,channel:raw.channel-1};
    }
    for (const visit of playingVisits(binding, start, stop, recorded)) {
      if (visit === undefined) { yield; continue; }
      if (!measureTail && !(receiver && omittedPart)) return true;
      if (measureTail && visit.off.compare(recordedTail)>0) recordedTail=visit.off;
      const spans=visit.clippedSpans;
      if (receiver && (omittedPart || spans && clipsPlaybackSpan(spans,visit.on,visit.off)))
        pressureScope.observe(receiver.owner,receiver.port,visit.channel??receiver.channel,pitch,'hidden');
      if (!visit.clippedSpans || visit.clippedSpans.length) plays=true;
    }
    return plays;
  }
  const notePart = (groupId: string, sourceId: string) => bindings.get(playbackBindingKey(groupId, sourceId))?.notes[0]?.view.partId ?? '';
  const selectedNote = (groupId: string, sourceId: string) => visibleParts.has(notePart(groupId,sourceId)) &&
    bindingHasVisibleMembers.get(playbackBindingKey(groupId,sourceId))!==false;
  const isCue = (groupId: string, sourceId: string) => bindings.get(playbackBindingKey(groupId, sourceId))?.cue === true;
  const isAlternate = (groupId: string, sourceId: string) => bindings.get(playbackBindingKey(groupId, sourceId))?.alternate === true;
  const clipSources = new Map(score.groups.flatMap(group => group.kind === 'clip'
    ? [[group.id, group.sources.filter(source => !isCue(group.id, source.id) && !isAlternate(group.id, source.id))] as const] : []));
  const audibleRecordings = new Set<string>();
  for (const group of score.groups) {
    if (group.kind === 'midi') {
      for (const note of rawNotes.get(group.id)!) {
        if (yield* hasPlayingVisit(group, note.id, new Fraction(note.startTick, group.performance.ticksPerQuarterNote), new Fraction(note.endTick, group.performance.ticksPerQuarterNote),
            note.pitch,{},note))
          audibleRecordings.add(playbackBindingKey(group.id, note.id));
      }
    } else {
      for (const note of orderedClipNotes({ ...group, sources: clipSources.get(group.id)! }, true)) {
        if (yield* hasPlayingVisit(group, note.source.id, note.start, note.end, note.source.pitch,note.source))
          audibleRecordings.add(playbackBindingKey(group.id, note.source.id));
      }
    }
  }
  const recordingPlays = (groupId: string, sourceId: string) => audibleRecordings.has(playbackBindingKey(groupId, sourceId));
  const trackFor = (id: string) => { let track = tracks.get(id); if (!track) { track = { id, events: [], notes: [] }; tracks.set(id, track); } return track; };
  const writtenDestinations = new Map<PlayedNote,Route>();
  const rawRoutes = new Set<string>();
  const selections: ReturnType<typeof recordedPartSelection>[] = [];
  for (const [index,group] of score.groups.entries()) if (group.kind === 'midi' && !group.routing) {
    const raw = rawPlaybackTracks(group.id, group.performance, rawNotes.get(group.id)!);
    // Native IDs are unique within one group only. Match the candidate group before projecting its snapshot.
    const placed = options.placedControls?.get(document.groups[index]!);
    if (placed) for (const track of raw) for (const point of track.events) if (placed.has(point.event.id)) point.placedControl = true;
    if (options.readbackOrigins) retainPitchDependencies(raw);
    for (const track of raw) for (const note of track.notes) note.partId = notePart(group.id, note.sourceId);
    let sourceTracks = raw;
    if (group.parts.some(part => restrictedParts.has(part.partId)) ||
        options.parts && (!group.parts.length || group.parts.some(part => !visibleParts.has(part.partId)))) {
      const selection = recordedPartSelection(raw,group.id,group.parts,visibleParts,restrictedParts);
      for (const track of raw) {
        const notes = track.notes.filter(note => selectedNote(group.id,note.sourceId));
        if (!notes.length) continue;
        const take = yield* sourceTrackSteps({id:track.id,events:[],notes},xml,options.signal,projectNote,projectionKind,options.readbackOrigins);
        selection.retainNotes(take); recordedNotes.set(track.id,take);
      }
      for (const note of xml.notes) if (defaultGroups.get(note.part) === group.id && usesRecordedPort(note)) {
        const route = midiPartRoute(group,note.part,note.sourceAt,note.instrument);
        if (route) {
          writtenDestinations.set(note,route);
          if (projection || !note.muted) selection.retain(note.part,route.port,route.channel);
        }
      }
      for (const route of selection.reservations()) used.add(route);
      selections.push(selection);
      sourceTracks = raw.map(track => ({id:track.id,events:[],notes:[]}));
    }
    for (const track of sourceTracks) {
      if(score.meterPlayback)track.events=track.events.filter(point=>!isMapEvent(point,0x58));
      tracks.set(track.id, track);
      const excludedEndpoints = new Set(track.notes.filter(note => !recordingPlays(group.id, note.sourceId)).flatMap(note => [note.on, note.off]));
      for (const value of track.events) if (value.event.kind === 'channel' && !excludedEndpoints.has(value)) {
        const address = value.port+':'+(value.event.status & 15);
        used.add(address); rawRoutes.add(address);
      }
    }
  }
  const fixedRoutes = new Set(used);
  let routingWork = 0;
  const countRoutingWork = (steps: number) => {
    routingWork += steps;
    if (routingWork > 400000) fail('Playback state resolution exceeds the 400000-step MIDI processing budget.');
  };
  let controlMembersByPart: ReturnType<typeof playbackControlMembers> | undefined;
  const controlSelections = new Map<string, { sourceIds: string[]; hasCue: boolean; hasOrdinary: boolean }>();
  const controlBindings = (groupId:string, part:string, staff?:number, instrumentId?:string, includeHidden = false) => {
    const scope = JSON.stringify([groupId, part, staff, instrumentId, includeHidden]);
    const cached = controlSelections.get(scope);
    if (cached) return cached;
    if (!controlMembersByPart) {
      countRoutingWork(score.bindings.length);
      controlMembersByPart = playbackControlMembers(score.bindings, xml.index.notes);
    }
    const members = controlMembersByPart(groupId, part);
    if (!members) return undefined;
    countRoutingWork(members.length);
    const selection = { sourceIds: [] as string[], hasCue: false, hasOrdinary: false };
    for (const { note, sourceId } of members) {
      if (!includeHidden && xml.hiddenByLayout.has(note.view.id) || !receivesPlaybackControl(note, { partId: part, staff, instrumentId })) continue;
      selection.sourceIds.push(sourceId);
      if (isCue(groupId, sourceId)) selection.hasCue = true;
      else selection.hasOrdinary = true;
    }
    controlSelections.set(scope, selection);
    return selection;
  };
  const controlParts = new Set(score.controlTracks?.map(track => track.partId));
  const declaredParts = new Map(childElements(xml.partList, 'score-part').map(part => [part.getAttribute('id'), part]));
  const controlPolicy = (value: TimedEvent) => {
    const explicitInitial = hasExplicitInitialControl(value, declaredParts.get(value.part));
    const keepIndependentControl = explicitInitial || !!value.sourceControl;
    return { explicitInitial, keepIndependentControl };
  };
  function instrumentFor(part: string, id?: string) {
    const values = xml.instruments.get(part)!;
    return id ? values.find(value => value.id === id) : values.length === 1 ? values[0] : undefined;
  }
  if (!projection) {
    for (const note of xml.notes) if (!note.muted && note.instrument.explicit)
      fixedRoutes.add(`${note.port}:${note.channel}`);
    for (const { noteId, source } of score.bindings) {
      if (!recordingPlays(source.groupId, source.sourceId) || !selectedNote(source.groupId, source.sourceId)) continue;
      const note = xml.index.notes.get(noteId)!;
      const declared = instrumentFor(note.view.partId, child(note.element, 'instrument')?.getAttribute('id') ?? undefined);
      if (declared?.explicit) fixedRoutes.add(`${declared.port}:${declared.channel}`);
    }
    for (const value of xml.timed) if ('channel' in value.event && value.event.channel < 16 && controlPolicy(value).keepIndependentControl)
      fixedRoutes.add(`${value.port ?? 0}:${value.event.channel}`);
  }
  function* independentControls() {
    if (projection) return;
    for (const value of xml.timed) yield 'channel' in value.event && controlPolicy(value).keepIndependentControl
      ? { partId: value.part, staff: value.sourceControl?.staff, instrumentId: value.instrumentId }
      : undefined;
  }
  const nativeDestinations = yield* activeDefaultClipGroups(score.groups,
    id => clipSources.get(id)!.filter(source => projection || selectedNote(id, source.id)), recordingPlays, independentControls(),
    (id, scope) => controlBindings(id, scope.partId, scope.staff, scope.instrumentId)?.hasOrdinary === true);
  const {partRoute,boundPartRoute,partTrack,xmlRoute,clipRoutes}=mixedRouteAllocation(score.groups,defaultGroups,used,fixedRoutes,
    id=>nativeDestinations.has(id),instrumentFor,projection);
  function deviceRoutes(part: string, id: string | undefined, route: Route, instrument?: Instrument) {
    const routes = [route];
    if (routeChecks && instrument && id && route.owner === 'xml:' + part) {
      for (const port of routeChecks.additionalPorts(part,id,route.port))
        routes.push(xmlRoute(part,id,{...instrument,port}));
    }
    return routes;
  }
  const hiddenTracks = new Map<string, boolean>();
  function retainHiddenTrack(track: string, playedClip = false) {
    hiddenTracks.set(track, playedClip || hiddenTracks.get(track) === true);
  }
  if (projection) for (const part of xml.hiddenWrittenParts) retainHiddenTrack(partTrack(part));

  const hiddenSources = new Set(score.bindings.filter(binding => xml.hiddenBoundNotes.has(binding.noteId))
    .map(binding => playbackBindingKey(binding.source.groupId, binding.source.sourceId)));
  const selectedParts = options.parts;
  const hasHiddenParts = projection && selectedParts && xml.index.view.parts.some(part => !selectedParts.has(part.id));
  if (hasHiddenParts || hiddenSources.size) {
    for (const group of score.groups) {
      const hiddenBinding = (id: string) => {
        const key = playbackBindingKey(group.id, id), binding = bindings.get(key);
        const hidden = projection ? !visibleParts.has(notePart(group.id,id)) : hiddenSources.has(key);
        return hidden && binding && !binding.cue && !binding.alternate ? binding : undefined;
      };
      if (group.kind === 'midi') {
        for (const note of rawNotes.get(group.id)!) {
          const binding = hiddenBinding(note.id);
          if (!binding) continue;
          const played = yield* measureRecordedEnd(binding, new Fraction(note.startTick, group.performance.ticksPerQuarterNote),
            new Fraction(note.endTick, group.performance.ticksPerQuarterNote));
          if (played && projection && group.routing) retainHiddenTrack(partTrack(binding.notes[0]!.view.partId));
        }
      } else {
        for (const note of orderedClipNotes(group, true)) {
          const binding = hiddenBinding(note.source.id);
          if (!binding) continue;
          const played = yield* measureRecordedEnd(binding, note.start, note.end, note.source);
          if (played && projection) {
            const track = group.routing ? partTrack(binding.notes[0]!.view.partId) : clipRoutes.get(group.id)!.track;
            retainHiddenTrack(track, true);
          }
        }
      }
    }
  }
  const boundRoutes=reservePartRecordings(score.groups,(group,id)=>{
    const binding=bindings.get(playbackBindingKey(group,id));
    return recordingPlays(group,id) && selectedNote(group,id) ? binding?.notes : undefined;
  },boundPartRoute,true);
  const noteRoute=(groupId:string,sourceId:string,at:Fraction,before = false)=>
    boundPartRoute(bindings.get(playbackBindingKey(groupId,sourceId))?.notes??[],at,before);
  const routeEvent = (value: PlaybackEvent, route: Route): PlaybackEvent => ({ ...value, port: route.port, event: value.event.kind === 'channel' ? { ...value.event, status: (value.event.status & 0xf0) | route.channel } : value.event });
  for (const group of score.groups) {
    throwIfAborted(options.signal);
    if (group.kind === 'midi' && group.routing) {
      const raw = rawPlaybackTracks(group.id, group.performance, rawNotes.get(group.id)!);
      if (options.readbackOrigins) retainPitchDependencies(raw);
      for (const source of raw) for (const note of source.notes) {
        const destination = boundRoutes.get(playbackBindingKey(group.id, note.sourceId));
        if (!destination) continue;
        const { route, partId } = destination, track = trackFor(route.track);
        const on = routeEvent(note.on, route), off = routeEvent(note.off, route);
        track.events.push(on, off); track.notes.push({ ...note, on, off, partId });
      }
    } else if (group.kind === 'clip') {
      const sources = clipSources.get(group.id)!.filter(source => selectedNote(group.id, source.id) && recordingPlays(group.id, source.id));
      for (const note of clipPlaybackNotes({ ...group, sources }, true)) {
        const partId = bindings.get(playbackBindingKey(group.id, note.source.id))!.notes[0]!.view.partId;
        const route = group.routing ? boundRoutes.get(playbackBindingKey(group.id,note.source.id))!.route : clipRoutes.get(group.id)!;
        const track = trackFor(route.track), order = track.events.length;
        const event = (at: Fraction, on: boolean): PlaybackEvent => ({ at, exact: false, port: route.port, order: order + (on ? 0 : 1), traversal: 0, intervalIndex: 0, source: group.id,
          event: { id: `${group.id}:${note.source.id}:${on ? 'on' : 'off'}`, tick: 0, kind: 'channel', status: (on ? 0x90 : 0x80) | route.channel, data: [note.source.pitch, on ? note.velocity : note.release] } });
        const on = event(note.start, true), off = event(note.end, false);
        track.events.push(on, off); track.notes.push({ on, off, groupId: group.id, sourceId: note.source.id, partId, releaseVelocity:note.release, ...clipPlaybackExpression(note.source) });
      }
    }
  }
  // Preserve each raw stream's equal-tick sequence. Other sources are merged as independent streams.
  const controlSources = !projection && xml.runs.length > 1 ? [] as PlaybackTrack[] : undefined;
  let noteCount = xml.notes.filter(note => projection || !note.muted).length, controlCount = xml.timed.length;
  for (const [id, track] of tracks) {
    controlSources?.push(track);
    const played = yield* sourceTrackSteps(track, xml, options.signal, projectNote, projectionKind, options.readbackOrigins);
    const recording = recordedNotes.get(id);
    if (recording) {
      played.notes.push(...recording.notes);
      for (const event of recording.events) {
        played.events.push(event);
        if (event.event.kind === 'channel') rawRoutes.add(event.port+':'+(event.event.status & 15));
      }
      played.events.sort(comparePlaybackEvents);
    }
    noteCount += played.notes.length;
    controlCount += played.events.length - 2 * played.notes.length;
    if (!projection && noteCount > 4096) fail('MIDI performance may contain at most 4096 notes.');
    if (noteCount > MAX_STANDARD_MIDI_EVENTS || controlCount > MAX_STANDARD_MIDI_EVENTS) fail('Expanded score exceeds the MIDI event processing budget.');
    tracks.set(id, played);
  }
  // All voices routed into a native destination share its original physical control stream.
  for (const selection of selections) {
    for (const source of selection.tracks) selection.retainNotes(tracks.get(source.id)!);
    const routes = selection.addresses();
    for (const route of selection.reservations(routes)) {
      used.add(route); fixedRoutes.add(route);
    }
    for (const controlTrack of selection.controls(routes)) {
      controlSources?.push(controlTrack);
      if (score.meterPlayback) controlTrack.events = controlTrack.events.filter(point => !isMapEvent(point,0x58));
      const controls = yield* sourceTrackSteps(controlTrack,xml,options.signal,projectNote,projectionKind,options.readbackOrigins);
      controlCount += controls.events.length;
      if (controlCount > MAX_STANDARD_MIDI_EVENTS) fail('Expanded score exceeds the MIDI event processing budget.');
      const destination = tracks.get(controlTrack.id)!;
      for (const event of controls.events) {
        destination.events.push(event);
        if (event.event.kind === 'channel') rawRoutes.add(event.port+':'+(event.event.status & 15));
      }
      destination.events.sort(comparePlaybackEvents);
    }
  }
  if (controlSources) {
    controlCount += yield* restoreSourceControls(controlSources,tracks,xml,countRoutingWork);
    if (controlCount > MAX_STANDARD_MIDI_EVENTS) fail('Expanded score exceeds the MIDI event processing budget.');
  }
  const simultaneous = new Map<PlaybackTrack,Map<string,PlaybackEvent[]>>();
  function controlSlot(point: PlaybackEvent, key: string) {
    return JSON.stringify([point.at.toFraction(),point.traversal,key]);
  }
  function trackControls(track: PlaybackTrack) {
    let slots = simultaneous.get(track);
    if (!slots) {
      slots = new Map();
      for (const point of track.events) {
        const key = playbackStateKey(point.event,point.port);
        if (!key) continue;
        const slot = controlSlot(point,key), values = slots.get(slot) ?? [];
        values.push(point); slots.set(slot,values);
      }
      simultaneous.set(track,slots);
    }
    return slots;
  }
  const emitAuthor = (value: TimedEvent, route: Route, instrumentIssue: ScoreError | undefined, stream?: string, attack?: PlaybackEvent) => {
    const track = trackFor(route.track), event = authorMidiEvent('channel' in value.event ? { ...value.event, channel: route.channel } : value.event, `author:${track.events.length}`);
    const entry: PlaybackEvent = { event, at: value.at, exact: false, port: route.port, order: -1, traversal: value.traversal ?? 0, intervalIndex: value.intervalIndex ?? 0, source: stream ?? `xml:${value.part}:${value.initial ? 'initial' : value.sourceControl?.nodeId ?? value.instrumentId ?? 'map'}`, controlOwner: JSON.stringify(controlParts.has(value.part) ? [value.part] : [value.part, value.instrumentId]) };
    if (value.notationControl) entry.notationControl = true;
    if (value.event.type==='controller' && [64,66,67].includes(value.event.controllerType))
      entry.writtenPedal = {part:value.part,instrument:value.instrumentId!,traversal:entry.traversal,origin:value.restored ? 'jump' : 'written'};
    if (attack) entry.beforeAttack = attack;
    const key = playbackStateKey(event, route.port);
    let conflict: PlaybackEvent | undefined;
    if (key) {
      const slots = trackControls(track), slot = controlSlot(entry,key), values = slots.get(slot) ?? [];
      conflict = values.find(prior => prior.source !== entry.source && !prior.source.endsWith(':initial') &&
        !(entry.notationControl && prior.controlOwner === entry.controlOwner) &&
        payload(prior.event) !== payload(event) && !sequencedAttackControl(entry,prior));
      values.push(entry); slots.set(slot,values);
    }
    const conflictError = conflict ? MidiOutputLimitation.channelError('authored-source-state',uiMessage('Part {part}, measure {measure}, control {field}: authored and source MIDI state conflict at beat {beat}.', { ...playbackLocation(xml.clock.measureMap.get(JSON.stringify([value.part, value.sourceControl?.measure ?? 0]))!), field: value.event.type === 'programChange' ? uiMessage('instrument program') : value.event.type === 'controller' ? uiMessage('MIDI controller {controller}', { controller: value.event.controllerType }) : key!, beat: value.at.toFraction() }),route.port + ':' + route.channel,
      [track.id,key,entry.controlOwner,entry.source,entry.traversal,entry.at.toFraction(),entry.event,conflict.source,conflict.event]) : undefined;
    if (routeChecks) entry.recordingCheck = {
      authored:{part:value.part,...(value.instrumentId ? {instrumentId:value.instrumentId} : {}),...(value.phase !== undefined ? {phase:value.phase} : {})},
      issue:routeChecks.issue(value.part) ?? conflictError, instrumentIssue,
    };
    else if (conflictError) throw conflictError;
    track.events.push(entry);
    return entry;
  };
  const mappedAuthors: (TimedEvent & { route: Route })[] = [];
  const addAuthor = (value: TimedEvent, route: Route) => mappedAuthors.push({ ...value, port: route.port, event: 'channel' in value.event ? { ...value.event, channel: route.channel } : value.event, route });
  const alternateParts = new Set([...xml.index.notes.values()].filter(note => note.alternate).map(note => note.view.partId));
  const writtenParts = new Set(xml.notes.map(note => note.part));
  const defaultParts = new Set<string>(), defaultReceivers = new Set<string>();
  const nativeInstruments = new Map<string, Set<string>>();
  for (const note of xml.notes) {
    if (hasNativeInstrumentRoute(note.source.element)) {
      const ids = nativeInstruments.get(note.part) ?? new Set<string>();
      ids.add(note.instrument.id);
      nativeInstruments.set(note.part, ids);
    } else {
      defaultParts.add(note.part);
      if (!note.muted) defaultReceivers.add(JSON.stringify([note.part, note.instrument.id, note.channel]));
    }
  }
  const sourceRoutes = (value: Pick<TimedEvent,'part' | 'instrumentId'>, keepIndependentControl: boolean,
    resolved: Instrument | undefined, at: Fraction, staff?: number, before = false): Route[] => {
    const routes = new Map<string, Route>();
    let cueDestination = false;
    for (const group of score.groups) {
      const selected = controlBindings(group.id,value.part,staff,value.instrumentId);
      if (!selected?.sourceIds.length) continue;
      if (group.kind === 'midi' && !group.routing) {
        const recording = rawNotes.get(group.id)!;
        countRoutingWork(selected.sourceIds.length + recording.length);
        const selectedIds = new Set(selected.sourceIds);
        const position = at.mul(group.performance.ticksPerQuarterNote);
        const activeNotes = recording.filter(note => selectedIds.has(note.id) && (before
          ? position.compare(note.startTick)>0 && position.compare(note.endTick)<=0
          : position.compare(note.startTick)>=0 && position.compare(note.endTick)<0));
        for (const note of activeNotes) {
          const route: Route = { port: note.port, channel: note.channel - 1, track: `${group.id}:${note.trackId}`, owner: group.id };
          routes.set(JSON.stringify(route), route);
        }
        if (!activeNotes.length) { const route = midiPartRoute(group, value.part, at,undefined,before); if (route) routes.set(JSON.stringify(route), route); }
      } else if (group.kind === 'clip' && !group.routing) {
        const route = clipRoutes.get(group.id);
        if (route) routes.set(JSON.stringify(route), route);
        else if (selected.hasCue) cueDestination = true;
      } else {
        countRoutingWork(selected.sourceIds.length);
        for (const id of selected.sourceIds) {
          if (isCue(group.id, id)) cueDestination = true;
          else if (keepIndependentControl || recordingPlays(group.id, id)) {
            const route = noteRoute(group.id, id, at, before).route;
            routes.set(JSON.stringify(route), route);
          }
        }
      }
    }
    if (value.instrumentId && nativeInstruments.get(value.part)?.has(value.instrumentId)) {
      const route = partRoute(value.part, at, value.instrumentId, resolved, true,before);
      routes.set(JSON.stringify(route), route);
    }
    const defaultReceiver = keepIndependentControl ? defaultParts.has(value.part) :
      resolved && defaultReceivers.has(JSON.stringify([value.part, value.instrumentId, resolved.channel]));
    if (defaultReceiver || nativeInstruments.has(value.part) && !routes.size && keepIndependentControl && resolved?.explicit) {
      const route = partRoute(value.part, at, value.instrumentId, resolved,false,before);
      routes.set(JSON.stringify(route), route);
    }
    if (!routes.size && keepIndependentControl && (alternateParts.has(value.part) || controlParts.has(value.part))) {
      const route = partRoute(value.part,at,value.instrumentId,resolved,false,before);
      routes.set(JSON.stringify(route),route);
    }
    // Authored controls still belong to the written destination when all its notes are cue.
    if (!routes.size && cueDestination && keepIndependentControl) {
      const route = xmlRoute(value.part,value.instrumentId,resolved);
      routes.set(JSON.stringify(route),route);
    }
    const selected = [...routes.values()].map(route => resolved?.explicit ? { ...route, channel: resolved.channel } : route);
    return routeChecks ? selected.flatMap(route => deviceRoutes(value.part,value.instrumentId,route,resolved)) : selected;
  };
  const activeRoutes = new WeakMap<Instrument,Map<string,Set<string>>>();
  function issueOnRoute(part: string, state: RecordingInstrumentState | undefined, at: Fraction, before: boolean, port: number, channel: number) {
    const instrument = state?.instrument, issue = instrument?.recordingIssues?.values().next().value;
    if (!state || !instrument || !issue) return;
    const positions = activeRoutes.get(instrument) ?? new Map<string,Set<string>>();
    activeRoutes.set(instrument,positions);
    const key = JSON.stringify([part,state.staff,at.toFraction(),before]);
    let addresses = positions.get(key);
    if (!addresses) {
      const owner = {part,instrumentId:instrument.id};
      addresses = new Set(sourceRoutes(owner,true,instrument,at,state.staff,before).map(route => route.port + ':' + route.channel));
      positions.set(key,addresses);
    }
    return addresses.has(port + ':' + channel) ? issue : undefined;
  }
  // Window restoration precedes the original events at the entry beat, including SMF port prefixes.
  function recordingIssueAt(part: string, instrumentId: string, port: number, channel: number, at: Fraction) {
    const changes = xml.recordingStates.get(JSON.stringify([part,instrumentId]));
    if (!changes) return;
    const state = changes[playbackMapIndex(changes,at)-1];
    if (!state?.instrument.recordingIssues?.size) return;
    const run = xml.runs[state.traversal]!, played = xml.mapTime.inverse(at);
    return issueOnRoute(part,state,run.start.add(played.sub(run.cursor)),xml.mapTime(played,true).equals(at),port,channel);
  }
  const initialPatch = new Set<TimedEvent>();
  for (const [controlIndex, value] of xml.timed.entries()) {
    if (controlIndex % 256 === 0) yield;
    if (value.event.type === 'setTempo' || value.event.type === 'timeSignature') {
      addAuthor(value, { port: 0, channel: 0, track: 'conductor', owner: 'xml' }); continue;
    }
    if (projection) continue;
    if (value.event.type === 'portPrefix') continue;
    const { explicitInitial, keepIndependentControl } = controlPolicy(value);
    const field = value.initial ? instrumentControlField(value.event) : undefined;
    const initial = xml.instruments.get(value.part)?.find(instrument => instrument.id === value.instrumentId);
    const resolved = initial && 'channel' in value.event
      ? { ...initial, channel: value.event.channel, explicit: initial.explicit || value.event.channel !== initial.channel }
      : initial;
    const at = value.sourceControl?.at ?? xml.runs[value.traversal ?? 0]?.start ?? new Fraction(0);
    for (const route of sourceRoutes(value,keepIndependentControl,resolved,at,value.sourceControl?.staff)) {
      if (value.initial && (!route.owner.startsWith('xml:') || rawRoutes.has(`${route.port}:${route.channel}`)) && !explicitInitial) continue;
      if (explicitInitial && (field === 'midi-bank' || field === 'midi-program')) initialPatch.add(value);
      addAuthor(value,route);
    }
  }
  const resolvedNotes: PlayedNote[] = [], noteRoutes = new Map<PlayedNote, Route>();
  for (const note of xml.notes) {
    if (!projection && note.muted) continue;
    const route = writtenDestinations.get(note) ?? partRoute(note.part, note.sourceAt, note.instrument.id, note.instrument, hasNativeInstrumentRoute(note.source.element));
    for (const destination of deviceRoutes(note.part,note.instrument.id,route,note.instrument)) {
      const resolved = { ...note, port: destination.port, channel: destination.channel };
      resolvedNotes.push(resolved); noteRoutes.set(resolved, destination);
    }
  }
  if (routeChecks) for (const track of tracks.values()) for (const note of track.notes) {
    if (inspectRecording!.sources.has(playbackBindingKey(note.groupId,note.sourceId))) note.reassignedRecording = true;
    if (note.on.event.kind !== 'channel') continue;
    const issue = routeChecks.issue(note.partId);
    if (issue) note.on.recordingCheck = note.off.recordingCheck = {issue};
  }
  const declarations = new Map<string, Instrument[]>();
  for (const value of mappedAuthors) if (value.instrumentId && 'channel' in value.event) {
    const initial = xml.instruments.get(value.part)!.find(instrument => instrument.id === value.instrumentId)!, channel = value.event.channel;
    const values = declarations.get(value.part) ?? [];
    if (!values.some(instrument => instrument.id === value.instrumentId && instrument.port === value.port && instrument.channel === channel)) values.push({ ...initial, port: value.port!, channel });
    declarations.set(value.part, values);
  }
  if (!projection && !inspectRecording) yield* sharedChannelChecks(mappedAuthors, declarations, part => xml.index.view.parts.find(value => value.id === part)?.name ?? part);
  for (const value of mappedAuthors) {
    let issue;
    if (routeChecks) {
      if (value.restored) issue = issueOnRoute(value.part,value.restoredState,xml.runs[value.traversal!]!.start,true,value.route.port,value.route.channel);
      else if (value.sourceControl) issue = value.sourceControl.recordingIssue;
      else issue = xml.instruments.get(value.part)?.find(item => item.id === value.instrumentId)?.recordingIssues?.values().next().value;
    }
    // A beat's ordered track writes follow its XML instructions, including the initial patch.
    const stream = value.restored ? 'xml:jump:' + JSON.stringify([value.part,value.instrumentId,value.route.port,value.route.channel])
      : value.notationControl ? 'xml:control:' + JSON.stringify([value.part,value.at.toFraction(),value.traversal]) : undefined;
    emitAuthor(value,value.route,issue,stream);
  }
  if (!projection) yield* inheritRecordingControls(xml.timed,initialPatch,tracks,bindings,xml.hiddenByLayout,emitAuthor);
  for (const note of resolvedNotes) {
    const route = { ...noteRoutes.get(note)!, channel: note.channel }, track = trackFor(route.track);
    if (note.timingIssue) {
      (track.recordingLimits ??= []).push({...note.timingIssue, port:route.port, channel:route.channel});
      continue;
    }
    const event = (at: Fraction, on: boolean): PlaybackEvent => ({ at, exact: false, port: route.port, order: on ? 2 : 1, traversal: note.traversal ?? 0, intervalIndex: (on ? note.intervalIndex : note.endIntervalIndex) ?? 0, source: `xml:${note.part}`,
      event: { id: `xml:${note.source.view.id}:${note.traversal}:${on}`, tick: 0, kind: 'channel', status: (on ? 0x90 : 0x80) | route.channel, data: [note.pitch!, on ? note.velocity : note.release] } });
    const on = event(note.start, true), off = event(note.end, false);
    const issue = routeChecks?.issue(note.part,note.recordingIssue ?? note.instrument.recordingIssues?.values().next().value);
    if (issue) on.recordingCheck = off.recordingCheck = {issue};
    const reassigned = inspectRecording?.writtenNoteIds;
    const routed = reassigned && [...note.sourceNoteIds].some(id=>reassigned.has(id));
    track.events.push(on, off); track.notes.push({ on, off, ...(routed && {reassignedRecording:true}), groupId: `xml:${note.part}`, sourceId: note.logicalId, partId: note.part, xml: note, releaseVelocity:note.release, ...clipPlaybackExpression(note) });
  }
  for (const {at,instrument,issue,sourceControl} of xml.limits) {
    const owner = {part:sourceControl.part,instrumentId:instrument.id};
    for (const route of sourceRoutes(owner,true,instrument,sourceControl.at,sourceControl.staff)) {
      const track = trackFor(route.track);
      (track.recordingLimits ??= []).push({at,port:route.port,channel:route.channel,issue});
    }
  }
  const expanded = xml.runs.length !== 1 || !xml.runs[0]!.start.equals(0) || !xml.runs[0]!.end.equals(xml.clock.scoreEnd) || xml.itinerary.terminal.reason !== 'end';
  const clipGroups = new Map(score.groups.flatMap(group => group.kind === 'clip' ? [[group.id, group] as const] : []));
  const capturedEnd = !expanded && !options.authoredRestTail && score.groups.length === 1 && score.groups[0]?.kind === 'clip'
    ? score.groups[0].sourceEnd : undefined;
  // A meter-only conductor track shares the retained recording's end; engraving padding is outside its performance.
  const recorded = !expanded && score.meterPlayback && score.groups.length===1 && score.groups[0]?.kind==='midi' && !score.groups[0].routing
    ? score.groups[0].performance : undefined;
  const conductorEnd = recorded && !options.authoredRestTail
    ? new Fraction(Math.max(...recorded.tracks.map(track=>track.events.at(-1)?.tick??0)),recorded.ticksPerQuarterNote) : undefined;
  const clipEnd = capturedEnd === undefined ? xml.cursor : xml.mapTime(new Fraction(capturedEnd), true);
  if (!tracks.size && !hiddenTracks.size) trackFor(clipGroups.size ? 'clip:silent' : 'xml:silent');
  if (options.authoredRestTail) {
    const destination = tracks.values().next().value ?? trackFor('xml:silent');
    destination.events.push({ event: { id: 'written-rest-end', tick: 0, kind: 'meta', metaType: 0x2f, dataBase64: '' },
      at: xml.cursor, exact: false, port: 0, order: Number.MAX_SAFE_INTEGER, traversal: xml.runs.length, intervalIndex: 0, source: 'xml:end' });
  }
  function trackEnd(id: string, playedClip: boolean) {
    if (id === 'conductor' && conductorEnd) return xml.mapTime(conductorEnd, true);
    if (expanded || id === 'conductor' || id.startsWith('xml:') || id === 'clip:silent' || playedClip) return clipEnd;
  }
  for (const track of tracks.values()) {
    const at = trackEnd(track.id, track.notes.some(note => clipGroups.has(note.groupId)));
    if (at !== undefined) track.events.push({ event: { id: 'author-end', tick: 0, kind: 'meta', metaType: 0x2f, dataBase64: '' },
      at, exact: false, port: 0, order: Number.MAX_SAFE_INTEGER, traversal: xml.runs.length, intervalIndex: 0, source: 'xml:end' });
  }
  if (options.projectMeter === 'omit' || options.omitTempo) {
    for (const track of tracks.values()) track.events = track.events.filter(point => !(options.projectMeter==='omit' && isMapEvent(point,0x58) || options.omitTempo && isMapEvent(point,0x51)));
  }
  if (xml.itinerary.terminal.fine) for (const track of tracks.values()) {
    const endpoints = new Set(track.notes.flatMap(note=>[note.on,note.off]));
    track.events = track.events.filter(event=>endpoints.has(event) || event.at.compare(xml.cursor)<=0);
  }
  if (options.readbackOrigins) {
    retainPitchDependencies([...tracks.values()]);
    if (projection) for (const track of tracks.values()) track.events = track.events.filter(point=>!isMidiKeyPressure(point.event));
  }
  if (pressureTracks.size) {
    for (const [id,source] of pressureTracks) for (const note of tracks.get(id)!.notes) {
      if (note.on.event.kind!=='channel') continue;
      pressureScope.observe(source,note.on.port,note.on.event.status&15,note.on.event.data[0]!,affectedParts.has(note.partId) ? 'selected' : 'complete');
    }
    retainSelectedKeyPressure([...tracks.values()],pressureScope);
  }
  let result = [...tracks.values()].filter(track => track.events.length || track.recordingLimits?.length);
  let end = result.flatMap(track => track.events).reduce((end, value) => value.at.compare(end) > 0 ? value.at : end, new Fraction(0));
  if (options.parts || options.partSelections) {
    if (xml.releaseTail.compare(end)>0) end = xml.releaseTail;
    if (recordedTail.compare(end)>0) end = recordedTail;
    if (projection) {
      for (const [track, playedClip] of hiddenTracks) {
        const at = trackEnd(track, playedClip);
        if (at && (!xml.itinerary.terminal.fine || at.compare(xml.cursor) <= 0) && at.compare(end) > 0) end = at;
      }
    } else {
      for (const {source, at} of xml.hiddenControls) {
        if (at.compare(end)<=0) continue;
        const routed = writtenParts.has(source.part) || xml.hiddenWrittenParts.has(source.part) || alternateParts.has(source.part) ||
          score.groups.some(group => controlBindings(group.id, source.part, source.staff, source.instrumentId,true)?.sourceIds.length);
        if (routed) end = at;
      }
    }
    result = result.filter(track => track.recordingLimits?.length || track.events.some(point => !isEnd(point.event) && !isMapEvent(point, 0x21)));
    if (!result.some(track => track.events.some(point => point.at.equals(end)))) {
      const terminal = { event:authorMidiEvent({type:'endOfTrack',deltaTime:0},'part-end'),
        at:end, exact:false, port:0, order:Number.MAX_SAFE_INTEGER, traversal:xml.runs.length, intervalIndex:0, source:'xml:end' };
      const conductor = result.find(track => track.id === 'conductor');
      if (conductor) conductor.events.push(terminal);
      else result.unshift({id:'conductor', events:[terminal], notes:[]});
    }
  }
  if (output==='midi' && !inspectRecording) allocateTrackLanes(result, used, options.signal);
  for (const track of result) track.events.sort(comparePlaybackEvents);
  const occurrences = new Map<string,number>();
  for (const note of result.flatMap(track=>track.notes).sort((a,b)=>comparePlaybackEvents(a.on,b.on))) {
    const key=JSON.stringify([note.groupId,note.sourceId]), occurrence=occurrences.get(key)??0;
    note.occurrence=occurrence;occurrences.set(key,occurrence+1);
  }
  if (options.readbackOrigins) {
    const firstPlay = new Map<string, NonNullable<PlaybackNote['origin']>>();
    for (const track of result) for (const note of track.notes) {
      const key = playbackBindingKey(note.groupId, note.sourceId);
      const members = note.xml ? [...note.xml.sourceNoteIds] : bindings.get(key)?.notes.map(n => n.view.id) ?? [];
      const run = xml.runs[note.on.traversal]!;
      const origin = {
        clock: {mapTime:xml.mapTime,runOffset:run.cursor.sub(run.start),...(note.recordedSpan ? {recorded:note.recordedSpan} : {})},
        groupId: note.groupId, members: members.sort(), repeated: false,
        ...(note.percussion ? {percussion:true as const} : {}),
        ...(note.pressureKeys ? {pressureKeys:note.pressureKeys} : {}),
        ordinary: !note.percussion && members.every(id => {
          const n=xml.index.notes.get(id);
          return n?.view.kind==='pitched' && !n.view.tab && !n.declaredString && !n.view.grace && n.clef!=='TAB' && n.clef!=='percussion';
        }),
        complete: members.length > 0 && !note.clipped && (!note.xml || note.xml.sourceComplete &&
          !note.xml.cropped && (note.xml.performedMembers ?? 1) === members.length),
      };
      note.origin = origin;
      for (const id of members) {
        const prior = firstPlay.get(id);
        if (prior) { prior.repeated = true; origin.repeated = true; }
        else firstPlay.set(id, origin);
      }
    }
  }
  if (!inspectRecording) validateTrackMaps(result, end.compare(xml.cursor) > 0 ? end : xml.cursor);
  if (output==='midi' && !inspectRecording) validateRoutes(result);
  const declaredPorts = new Set(Array.from(xml.index.measures[0]!.element.ownerDocument!.getElementsByTagName('midi-device'))
    .filter(item => item.hasAttribute('port')).map(item => Number(item.getAttribute('port')) - 1));
  return { tracks: result, ...(xml.recordingStates.size ? {recordingIssueAt} : {}), xmlNotes: resolvedNotes, linkedReleases:output==='linked' ? recordedReleaseReader(xml, projectNote) : undefined,
    linkedAttack:output==='linked' ? linkedSourceAttack.bind(undefined, xml.clock) : undefined, end, score, noteClock: {mapTime:xml.mapTime,runs:xml.runs,terminal:xml.cursor}, itinerary: xml.itinerary, fixedRoutes, declaredPorts, boundGraceTiming:xml.boundGraceTiming };
}
export function projectScorePerformance(document: ScoreDocument, options: ScorePlaybackOptions = {}, output: 'midi' | 'project' | 'notes' | 'linked' = 'midi') {
  return yieldPlayback(scorePerformanceSteps(document, options, output), options.signal);
}

/** Resolve authored sends after routing and attack inheritance, including their order among recorded events. */
export function recordingControlSends(document: ScoreDocument, partId: string) {
  const { tracks } = finishPlayback(scorePerformanceSteps(document, { omitTempo: true, projectMeter: 'omit' }, 'midi', { sources: new Set() }));
  const sends = new Map<string, { at: string; order: number; status: number; data: number[] }[]>();
  for (const track of tracks) {
    const positions = new Map<string, number>();
    for (const point of orderedTrackSends(track)) {
      const { event } = point;
      if (event.kind !== 'channel') continue;
      const key = JSON.stringify([track.id, point.port, event.status & 15]);
      const order = positions.get(key) ?? 0;
      positions.set(key, order + 1);
      if (point.recordingCheck?.authored?.part !== partId) continue;
      const stream = sends.get(key) ?? [];
      stream.push({ at: point.at.toFraction(), order, status: event.status, data: event.data });
      sends.set(key, stream);
    }
  }
  return sends;
}

function validateTrackMaps(result: PlaybackTrack[], end: Fraction) {
  const maps: MapValue[] = [];
  for (const track of result) for (const value of track.events) {
    const event = value.event;
    if (event.kind !== 'meta' || ![0x51, 0x58].includes(event.metaType)) continue;
    const data = Buffer.from(event.dataBase64, 'base64');
    maps.push({ source: value.source, stream: track.id, kind: event.metaType === 0x51 ? 'tempo' : 'meter', at: value.at, value: event.metaType === 0x51 ? String(data.readUIntBE(0, 3)) : `${data[0]}/${2 ** data[1]!}` });
  }
  validateMaps(maps, end);
}
function payload(event: MidiPerformanceEvent): string { return JSON.stringify(event.kind === 'channel' ? event.data : event.dataBase64); }
function validateRoutes(tracks: PlaybackTrack[]) {
  const owners = new Map<string, PlaybackNote[]>();
  for (const note of tracks.flatMap(track => track.notes)) {
    if (note.on.event.kind !== 'channel') continue;
    const key = `${note.on.port}:${note.on.event.status & 15}:${note.on.event.data[0]}`, prior = owners.get(key) ?? [];
    for (const other of prior) if (other.groupId !== note.groupId && other.on.at.compare(note.off.at) < 0 && note.on.at.compare(other.off.at) < 0) MidiOutputLimitation.endpoint('overlapping-groups','MIDI source groups sharing a channel have ambiguous same-pitch note identities.', note, undefined, other);
    prior.push(note); owners.set(key, prior);
  }
  type ControlSend = {track:PlaybackTrack; point:PlaybackEvent; amount:string};
  type ControlSends = {values:string[]; sends:ControlSend[]};
  function conflict(left:ControlSend, right:ControlSend) {
    if (left.amount === right.amount) return false;
    return left.track !== right.track ||
      !sequencedAttackControl(left.point,right.point) && !sequencedAttackControl(right.point,left.point);
  }
  const controls = new Map<string,Map<string,ControlSends>>();
  for (const track of tracks) for (const value of orderedTrackSends(track)) {
    const key = playbackStateKey(value.event, value.port); if (!key || key.startsWith('map:')) continue;
    const slot = JSON.stringify([key, value.at.toFraction(), value.traversal, value.intervalIndex]);
    const sources = controls.get(slot) ?? new Map<string,ControlSends>(), owner = value.controlOwner ?? value.source;
    const source = sources.get(owner) ?? {values:[],sends:[]}, amount = payload(value.event);
    if (source.values.at(-1) !== amount) source.values.push(amount);
    source.sends.push({track,point:value,amount});
    sources.set(owner,source); controls.set(slot,sources);
  }
  for (const [slot,sources] of controls) {
    if (sources.size < 2) continue;
    const groups = [...sources.values()].map(({sends,values}) => ({sends,signature:JSON.stringify(values)}));
    if (groups.every(group=>group.signature===groups[0]!.signature)) continue;
    for (const [i,left] of groups.entries()) for (let j=i+1; j<groups.length; j++) {
      const right = groups[j]!;
      if (left.signature === right.signature || !left.sends.some(a=>right.sends.some(b=>conflict(a,b)))) continue;
      const point = left.sends[0]!.point;
      const signatures = [...sources].map(([owner,source]) => [owner,source.values]);
      MidiOutputLimitation.channel('recorded-control-state','MIDI source groups sharing a channel have independent control state.',
        channelAddress(point)!,[slot,signatures]);
    }
  }
}

export interface OwnerRecordingImpact extends RecordingRouteImpact {
  sourceId?: string;
}

export type RecordingAdmission = readonly OwnerRecordingImpact[] | (ControlImpact & { placedControls: PlacedControls });

function affectedOutputParts(owner: ScoreOwnerDocument, impacts: readonly OwnerRecordingImpact[], side: 'beforeParts' | 'afterParts') {
  const parts = new Set<string>();
  for (const impact of impacts) {
    if (owner.version !== 3) for (const id of impact[side]) parts.add(id);
    else for (const placement of owner.occurrences.filter(item => item.sourceId === impact.sourceId)) {
      const prefix = laneDisplayPrefix(placement.laneId ?? placement.id);
      for (const id of impact[side]) parts.add(prefix + id);
    }
  }
  return parts;
}

function* checkMixedOutput(previous: ScoreOwnerDocument, candidate: ScoreOwnerDocument, options: MixedPlaybackOptions, original: MixedPlaybackOptions) {
  try { return (yield* scoreMidiSteps(candidate,options)).grid; }
  catch (failure) {
    if (!(failure instanceof MidiOutputLimitation)) throw failure;
    try { yield* scoreMidiSteps(previous,original); }
    catch (prior) {
      if (prior instanceof MidiOutputLimitation && failure.matches(prior)) return failure;
      if (!(prior instanceof ScoreError) && !(prior instanceof MidiPerformanceError)) throw prior;
    }
    throw failure;
  }
}

/** An edited channel can serve several parts. Check each distinct layout, even if the track has no notes. */
export function* recordingAdmissionSteps(previous: ScoreOwnerDocument, candidate: ScoreOwnerDocument, admission: RecordingAdmission, signal?: AbortSignal) {
  const impacts = 'controlAddresses' in admission ? [] : admission;
  const controls = 'controlAddresses' in admission ? admission : undefined;
  const after = affectedOutputParts(candidate,impacts,'afterParts'), before = affectedOutputParts(previous,impacts,'beforeParts');
  const base: MixedPlaybackOptions = signal ? {signal} : {};
  if ('placedControls' in admission && admission.placedControls.size) base.placedControls = admission.placedControls;
  type Selection = Pick<ScoreLayout,'partIds'|'partSelections'>;
  const scope = ({partIds,partSelections}: Selection): MixedPlaybackOptions => ({
    ...base, ...(partIds && {parts:new Set(partIds)}), ...(partSelections && {partSelections}),
  });
  const scopeKey = ({partIds,partSelections}: Selection) => [partIds && [...partIds].sort(),partSelections];
  const files = new Map<string, {options: MixedPlaybackOptions; output: ReturnType<typeof midiTickGrid> | MidiOutputLimitation}>();
  function* output(current: Selection = {}, prior: Selection = current) {
    const key = JSON.stringify([scopeKey(current),scopeKey(prior)]);
    let file = files.get(key);
    if (!file) {
      const options = scope(current);
      file = {options,output:yield* checkMixedOutput(previous,candidate,options,scope(prior))};
      files.set(key,file);
    }
    return file.output;
  }
  yield* output();
  const original = new Map(previous.layouts?.map(layout => [layout.id,layout]));
  for (const layout of candidate.layouts ?? []) {
    const old = original.get(layout.id);
    if (old && (controls || !layout.partIds || !old.partIds || layout.partIds.some(id => after.has(id)) || old.partIds.some(id => before.has(id))))
      yield* output(layout, old);
  }
  function* inspect(owner: ScoreOwnerDocument, options: MixedPlaybackOptions) {
    if (owner.version === 3)
      return yield* projectPerformanceSteps(owner, options, false, projectConductor(owner, options, false, impacts), { controls });
    const { tracks, end } = yield* scorePerformanceSteps(owner, { ...options, omitTempo: true, projectMeter: 'omit' },
      'midi', impacts[0] ?? { sources: new Set() });
    const preferredDivision = (options.parts || options.partSelections) && owner.groups.length === 1 && owner.groups[0]?.kind === 'midi'
      ? owner.groups[0].performance.ticksPerQuarterNote : 1;
    return { tracks, end, preferredDivision, sections: [], samples: new Set<PlaybackEvent>() };
  }
  function controlGrid(played: Awaited<ReturnType<typeof projectProjectPerformance>>) {
    return encodedTrackGrid(played.tracks, played.end, played.preferredDivision, played.sections, played.samples).grid;
  }
  for (const file of [...files.values()]) {
    if (!(file.output instanceof MidiOutputLimitation)) continue;
    const options = file.options;
    const played = yield* inspect(candidate, options);
    // Exact controller ticks set the division for the entire file, even on otherwise unrelated channels.
    const grid = controls && controlGrid(played);
    if (grid) {
      let originalGrid: typeof grid | undefined;
      for (const track of played.tracks) for (const note of track.notes) {
        if (grid.tick(note.off.at) > grid.tick(note.on.at)) continue;
        originalGrid ??= controlGrid(yield* inspect(previous, options));
        if (originalGrid.tick(note.off.at) > originalGrid.tick(note.on.at)) collapsedNote(note, grid.division);
      }
    }
    const addresses = captureAddresses(played.tracks, controls);
    if (!addresses.size) continue;
    if (candidate.version !== 3 && file.output.address && addresses.has(file.output.address)) throw file.output;
    if (candidate.version !== 3 || controls) {
      retainCaptureTracks(played.tracks,addresses);
      allocateTrackLanes(played.tracks,undefined,signal);
    }
    yield* checkCaptureSends(played.tracks);
    validateRoutes(played.tracks);
    if (grid) {
      yield* mixedTrackState(played.tracks, grid, base);
      continue;
    }
    const affected = [...after].filter(id => !options.parts || options.parts.has(id));
    const grids = [...files.values()].filter(other => other.options.parts && affected.some(id => other.options.parts!.has(id)))
      .map(other => other.output).filter((grid): grid is ReturnType<typeof midiTickGrid> => !(grid instanceof MidiOutputLimitation));
    if (!grids.length && affected.length) {
      const local = yield* output({partIds:affected});
      if (!(local instanceof MidiOutputLimitation)) grids.push(local);
      else if (candidate.version !== 3 && local.address && addresses.has(local.address)) throw local;
    }
    if (!grids.length) grids.push(encodedTrackGrid(played.tracks,played.end,1,[],new Set()).grid);
    for (const grid of grids) yield* mixedTrackState(played.tracks,grid,base);
  }
}

// Edits and downloads must resolve identical channels and tick grids for each kind of score.
export function* scoreMidiSteps(document: ScoreOwnerDocument, options: MixedPlaybackOptions) {
  if (document.version === 3) return yield* projectMidiSteps(document, options);
  if (!document.groups.length) return yield* xmlScoreMidiSteps(document, options);
  const {tracks, end, score} = yield* scorePerformanceSteps(document, options);
  const original = score.groups.length === 1 && score.groups[0]?.kind === 'midi' && !score.groups[0].routing ? score.groups[0].performance : undefined;
  return yield* encodeTracks(tracks, end, options, original, options.parts || options.partSelections ? original?.ticksPerQuarterNote : undefined);
}

function isMapEvent(point: PlaybackEvent, type: number) { return point.event.kind === 'meta' && point.event.metaType === type; }

function projectMap(tracks: PlaybackTrack[], type: number): PlaybackEvent[] {
  const points = tracks.flatMap(track => track.events.filter(point => isMapEvent(point, type))).sort(comparePlaybackEvents);
  return points.filter((point, i) => !i || !points[i - 1]!.at.equals(point.at) || payload(points[i - 1]!.event) !== payload(point.event));
}

/** Compare the declared tempo over the occurrence's played range, including changes in the conductor between source events. */
function compareOccurrenceTempo(source: PlaybackEvent[], conductor: PlaybackEvent[], at: Fraction, end: Fraction) {
  if (!source.length) return;
  let local = 0, master = playbackMapIndex(conductor, source[0]!.at.add(at)), wanted: string | undefined;
  const prior = conductor[master - 1]?.event;
  let current = prior?.kind === 'meta' ? prior.dataBase64 : Buffer.from([0x07, 0xa1, 0x20]).toString('base64');
  while (local < source.length || master < conductor.length) {
    const nextSource = source[local]?.at.add(at), nextMaster = conductor[master]?.at;
    const next = nextSource && (!nextMaster || nextSource.compare(nextMaster) < 0) ? nextSource : nextMaster!;
    if (next.compare(end) >= 0) break;
    while (master < conductor.length && conductor[master]!.at.equals(next)) {
      const event = conductor[master++]!.event;
      if (event.kind === 'meta') current = event.dataBase64;
    }
    while (local < source.length && source[local]!.at.add(at).equals(next)) {
      const event = source[local++]!.event;
      if (event.kind === 'meta') wanted = event.dataBase64;
    }
    if (wanted !== undefined && wanted !== current) throw new ScoreError('unsupported-musicxml',
      uiMessage('The occurrence tempo differs from the project at beat {beat}. Align the source tempo or move the occurrence.', { beat: next.toFraction() }));
  }
}

function projectConductor(project: ScoreProjectV3, options: MixedPlaybackOptions, projection = false, impacts?: readonly OwnerRecordingImpact[]) {
  const sources = new Map(project.sources.map((source) => [source.id, source]));
  const cache = new Map<string, Awaited<ReturnType<typeof projectScorePerformance>>>();
  const reference = project.sources[0]!;
  let sourceEventCount = 0;
  const representativeLane = new Map(project.occurrences.map(occurrence => [occurrence.sourceId, occurrence.laneId ?? occurrence.id]));
  function* performanceFor(id: string, lane = representativeLane.get(id)!) {
    const prefix = options.parts || options.partSelections ? laneDisplayPrefix(lane) : '';
    const local = options.parts && [...options.parts].filter(part => part.startsWith(prefix)).map(part => part.slice(prefix.length));
    const partSelections = options.partSelections?.filter(part=>part.partId.startsWith(prefix))
      .map(part=>({...part,partId:part.partId.slice(prefix.length)}));
    const key = local || partSelections?.length ? JSON.stringify([id, local, partSelections]) : id;
    let result = cache.get(key);
    if (!result) {
      const backing = sources.get(id)!.document,
        notation = placedSourceNotation(backing);
      try { result = yield* scorePerformanceSteps(
        { ...backing, xml: notation.xml },
        {
          ...(options.placedControls && {placedControls:options.placedControls}),
          ...(options.readbackOrigins ? {readbackOrigins:true} : {}), ...(options.signal ? { signal: options.signal } : {}), ...(local ? { parts: new Set(local) } : {}),
          ...(partSelections?.length ? {partSelections} : {}),
          authoredRestTail: notation.authoredRestTail,
          projectMeter: !project.timing?.meter && id === reference.id ? 'primary' : 'omit',
          omitTempo: !!project.timing?.tempo,
        },
        projection ? 'notes' : 'project', impacts && (impacts.find(impact => impact.sourceId === id) ?? {sources:new Set<string>()})
      ); } catch (error) {
        if (error instanceof MidiOutputLimitation) throw error.inSource(id);
        throw error;
      }
      if (projection) {
        sourceEventCount += result.tracks.reduce((count, track) => count + track.events.length, 0);
        if (sourceEventCount > MAX_STANDARD_MIDI_EVENTS) fail('Expanded score exceeds the MIDI event processing budget.');
      }
      cache.set(key, result);
    }
    return result;
  }
  const activeSources = new Set(project.occurrences.map((item) => item.sourceId));
  const maps = new Map<string, PlaybackEvent[]>();
  function* mapFor(sourceId: string, type: 0x51 | 0x58) {
    const key = type + ':' + sourceId, cached = maps.get(key);
    if (cached) return cached;
    let tracks: PlaybackTrack[];
    if (activeSources.has(sourceId)) tracks = (yield* performanceFor(sourceId)).tracks;
    else {
      const retained = yield* retainedConductorTracks(sources.get(sourceId)!.document, type, options.signal);
      validateTrackMaps(retained.tracks, retained.end);
      tracks = retained.tracks;
    }
    const points = projectMap(tracks, type);
    maps.set(key, points);
    return points;
  }
  function* fallbackTempo() {
    for (const source of project.sources)
      if (sourceDeclaresTempo(source)) {
        const points = yield* mapFor(source.id, 0x51);
        if (points.length) return { points, sourceId: source.id };
      }
    return { points: [] as PlaybackEvent[], sourceId: undefined };
  }
  const sourceEnd = (id: string) => finishPlayback(performanceFor(id)).end;
  return { mapFor, reference, fallbackTempo, performanceFor, sourceEnd };
}

/** The portable score uses the conductor events retained on the actual project SMF grid. */
function writtenProjectConductor(project:ScoreProjectV3, conductor:ReturnType<typeof projectConductor>) {
  if (!project.timing?.tempo && !project.sources.some(sourceDeclaresTempo)) return;
  const performance = finishPlayback(projectPerformanceSteps(project,{},false,conductor));
  const { grid, tracks } = encodedTrackGrid(performance.tracks, performance.end, performance.preferredDivision, performance.sections, performance.samples);
  const positions = new Map<string,Fraction>(), effective = new Map<number,{at:Fraction; period:number}>();
  const tempos = tracks.flatMap(track=>track.events.filter(point=>isMapEvent(point,0x51))).sort(comparePlaybackEvents);
  for (const point of tempos) if (point.event.kind === 'meta') {
    const tick = grid.tick(point.at), at = new Fraction(tick,grid.division);
    positions.set(point.at.toFraction(),at);
    effective.set(tick,{at,period:Buffer.from(point.event.dataBase64,'base64').readUIntBE(0,3)});
  }
  return {positions,points:[...effective.values()], sourceEnd:conductor.sourceEnd};
}

export type WrittenInstrumentSetup = Pick<Instrument,'program'|'bank'|'volume'|'pan'>;
export interface RoutedWrittenPedal {at:Fraction; port:number; channel:number; controller:number; value:number; setup:WrittenInstrumentSetup}
export interface WrittenPedalEdges {
  entry:RoutedWrittenPedal[]; jumps:Map<number,RoutedWrittenPedal[]>; exit:RoutedWrittenPedal[];
  receivers:Map<number,Set<string>>;
}

/** Reuse the performed source and its physical boundaries when printing a window. */
export function writtenProjectPlayback(project:ScoreProjectV3) {
  const conductor = projectConductor(project,{});
  const pedals = new Map<string, Map<string,WrittenPedalEdges>>();
  return {
    sourceEnd:conductor.sourceEnd,
    conductor:()=>writtenProjectConductor(project,conductor),
    pedals(run: ProjectPlaybackRun, visitId: string) {
      const cached = pedals.get(visitId);
      if (cached) return cached;
      const { sourceId } = run.first;
      const {tracks,end} = finishPlayback(conductor.performanceFor(sourceId));
      const window = playbackRunWindow(run,end);
      const selected = window ? finishPlayback(playbackWindowSteps(false)(tracks,window,sourceId)) : tracks;
      for (const visit of run.visits) pedals.set(visit.id,new Map());
      const receiversByPart = new Map<string,WrittenPedalEdges['receivers']>();
      const setupByRoute=new Map<number,WrittenInstrumentSetup>();
      for (const {point:{writtenPedal:pedal,event,port,at:local}} of orderedPlaybackSends(selected)) {
        if (event.kind!=='channel' || ![0xb0,0xc0].includes(event.status & 0xf0)) continue;
        const channel=event.status & 15, route=port*16+channel;
        const setup=setupByRoute.get(route) ?? {program:0};
        const [field,value]=event.data;
        if ((event.status & 0xf0)===0xc0) setup.program=field!;
        else if (field===0) setup.bank=(value! << 7) + ((setup.bank??0) & 127);
        else if (field===32) setup.bank=((setup.bank??0) & ~127) + value!;
        else if (field===7) setup.volume=value!;
        else if (field===10) setup.pan=value!;
        setupByRoute.set(route,setup);
        if (!pedal || pedal.origin==='written') continue;
        const beat = run.at.add(local), visit = playbackRunVisit(run,beat);
        const parts = pedals.get(visit.id)!, at = beat.sub(visit.at);
        const receivers = receiversByPart.get(pedal.part) ?? new Map<number,Set<string>>();
        receiversByPart.set(pedal.part, receivers);
        const state:WrittenPedalEdges = parts.get(pedal.part) ?? {entry:[],jumps:new Map(),exit:[],receivers};
        parts.set(pedal.part,state);
        const levels = pedal.origin==='jump' ? state.jumps.get(pedal.traversal) ?? [] : state[pedal.origin];
        if (pedal.origin==='jump') state.jumps.set(pedal.traversal,levels);
        levels.push({at,port,channel,controller:field!,value:value!,setup:{...setup}});
      }
      for (const track of tracks) for (const {writtenPedal:pedal,event,port} of track.events) {
        const receivers=pedal && receiversByPart.get(pedal.part);
        if (!pedal || !receivers || event.kind!=='channel') continue;
        const route=port*16+(event.status & 15), instruments=receivers.get(route)??new Set<string>();
        instruments.add(pedal.instrument);
        receivers.set(route,instruments);
      }
      return pedals.get(visitId)!;
    },
  };
}

export async function adoptProjectTiming(
  project: ScoreProjectV3,
  kind: 'meter' | 'tempo',
  end: Fraction,
  signal?: AbortSignal
): Promise<ScoreProjectTiming> {
  const { mapFor, reference, fallbackTempo } = projectConductor(project, signal ? { signal } : {});
  const points = kind === 'meter' ? await yieldPlayback(mapFor(reference.id, 0x58),signal) : (await yieldPlayback(fallbackTempo(),signal)).points;
  const values = new Map<string, Buffer>();
  for (const point of points)
    if (point.at.compare(end) < 0 && point.at.compare(0) >= 0 && point.event.kind === 'meta')
      values.set(point.at.toFraction(), Buffer.from(point.event.dataBase64, 'base64'));
  if (kind === 'tempo') {
    const tempo = [...values].map(([at, data]) => ({
      id: createStorageId('timing'),
      at,
      bpm: performanceTempoBpm(data.readUIntBE(0, 3)),
    }));
    if (tempo[0]?.at !== '0') tempo.unshift({ id: createStorageId('timing'), at: '0', bpm: 120 });
    return { tempo };
  }
  const index = indexMusicXml(parseMusicXml(reference.document.xml)),
    clock = measureTimeline(index);
  const native = index.declarations.flatMap((d) =>
    d.view.kind === 'time-signature' &&
    d.view.partId === index.view.parts[0]?.id &&
    d.view.staff === null &&
    d.view.value
      ? [
          {
            at: clock
              .start(clock.measureMap.get(JSON.stringify([d.view.partId, d.view.measureIndex]))!)
              .add(d.view.offset)
              .toFraction(),
            value: d.view.value,
          },
        ]
      : []
  );
  const meter = [...values].map(([at, data]) => {
    const groups = [{ beats: data[0]!, beatType: 2 ** data[1]! }];
    const original = native.find(
      (d) =>
        d.at === at &&
        midiMeter(d.value.groups)?.numerator === groups[0]!.beats &&
        midiMeter(d.value.groups)?.denominator === groups[0]!.beatType
    );
    return {
      id: createStorageId('timing'),
      at,
      ...(original?.value ?? { groups }),
      ...(data[2] !== 24 || data[3] !== 8 ? { midi: { metronome: data[2]!, thirtyseconds: data[3]! } } : {}),
    };
  });
  if (meter[0]?.at !== '0')
    meter.unshift({ id: createStorageId('timing'), at: '0', groups: [{ beats: 4, beatType: 4 }] });
  return { meter };
}
function* projectPerformanceSteps(project: ScoreProjectV3, options: MixedPlaybackOptions, projection:boolean,
  conductor = projectConductor(project,options,projection), inspectRecording?: {controls: ControlImpact | undefined}) {
  const { mapFor, reference, fallbackTempo, performanceFor } = conductor;
  function point(id: string, at: Fraction, event: Parameters<typeof authorMidiEvent>[0], order: number): PlaybackEvent {
    return {
      at,
      event: authorMidiEvent(event, id),
      order,
      exact: true,
      port: 0,
      traversal: 0,
      intervalIndex: 0,
      source: 'project:timing',
    };
  }
  const meter = projection ? [] : project.timing?.meter
    ? effectiveMeters(project.timing.meter).map((e, i) =>
        point(
          e.id,
          rational(e.at),
          {
            type: 'timeSignature',
            deltaTime: 0,
            ...midiMeter(e.groups)!,
            metronome: e.midi?.metronome ?? 24,
            thirtyseconds: e.midi?.thirtyseconds ?? 8,
          },
          i
        )
      )
    : yield* mapFor(reference.id, 0x58);
  const fallback = project.timing?.tempo ? undefined : yield* fallbackTempo(),
    tempoSource = fallback?.sourceId;
  const samples = new Set<PlaybackEvent>();
  const tempo =
    fallback?.points ??
    tempoSamples(project.timing!.tempo!).map((e, i) => {
      const event = point(e.id, e.at, { type: 'setTempo', deltaTime: 0, microsecondsPerBeat: tempoPeriod(e.bpm) }, i);
      if (!e.visible && e.eventId) {
        event.exact = false;
        samples.add(event);
      }
      return event;
    });
  const events = [...meter, ...tempo].sort(comparePlaybackEvents);
  const tracks: PlaybackTrack[] = [], destinations = new Map<string, PlaybackTrack>();
  const projected = new Map<string, Awaited<ReturnType<typeof projectScorePerformance>>>();
  const placementKey = (sourceId: string, lane: string) => options.parts || options.partSelections ? JSON.stringify([sourceId,lane]) : sourceId;
  for (const occurrence of project.occurrences) {
    const lane = occurrence.laneId ?? occurrence.id, key = placementKey(occurrence.sourceId, lane);
    if (!projected.has(key)) projected.set(key, yield* performanceFor(occurrence.sourceId,lane));
  }
  const windowTracks = playbackWindowSteps(projection);
  const assign = projection ? undefined : projectChannelAssignments(new Set(projected.values()));
  const regions = new Map<string, RouteRegion[]>();
  const ends = new Map<string, Fraction>(), traversals = new Map<string, number>();
  let end = new Fraction(0), noteCount = 0, eventCount = events.length;
  let excerpt = !!(options.parts || options.partSelections);
  const runs = projectPlaybackRuns([...occurrenceVisits(project.occurrences)]);
  for (const run of runs) {
    yield;
    const { first: occurrence, at } = run;
    const lane = occurrence.laneId ?? occurrence.id, traversal = traversals.get(lane) ?? 0;
    const performance = projected.get(placementKey(occurrence.sourceId, lane))!;
    const window = playbackRunWindow(run, performance.end, projection);
    if (window) excerpt = true;
    const terminal = window?.terminal ?? at.add(performance.end);
    const previousEnd = ends.get(lane);
    if (previousEnd && previousEnd.compare(at) > 0) fail('These performances overlap on one MIDI staff. Choose another beat or a separate staff.');
    ends.set(lane, terminal); let nextTraversal = traversal + 1;
    if (terminal.compare(end) > 0) end = terminal;
    if (!project.timing?.tempo && occurrence.sourceId !== tempoSource) {
      const own = yield* mapFor(occurrence.sourceId,0x51);
      compareOccurrenceTempo(window ? windowPlaybackMap(own, window.start, window.end) : own, tempo, at, terminal);
    }
    const occurrenceRoutes = new Map<string, RouteRegion>();
    const sourceTracks = window ? yield* windowTracks(performance.tracks, window, occurrence.sourceId, performance.recordingIssueAt) : performance.tracks;
    for (const track of sourceTracks) {
      const points = track.events.filter(point => !isMapEvent(point, 0x51) && !isMapEvent(point, 0x58));
      if ((window || track.id === 'conductor') && !track.recordingLimits?.length && points.every(point => isEnd(point.event))) continue;
      noteCount += track.notes.length; eventCount += points.length;
      if (!projection && noteCount > 4096) fail('MIDI performance may contain at most 4096 notes.');
      if (eventCount > MAX_STANDARD_MIDI_EVENTS) fail('Mixed MIDI export exceeds track or event limits.');
      const shifted = new Map(points.map(point => {
        const route = point.event.kind === 'channel' ? assign?.(lane, performance, point.port, point.event.status & 15) : undefined;
        const event = route && point.event.kind === 'channel' ? { ...point.event, status: (point.event.status & 0xf0) | route.channel } : point.event;
        return [point, { ...point, event, port: route?.port ?? point.port, at: point.at.add(at), traversal: traversal + point.traversal,
          source: point.source + '@' + run.id,
          ...(point.recordingCheck ? {recordingCheck:{...point.recordingCheck,placement:run.id,sourceId:occurrence.sourceId}} : {}),
          ...(point.controlOwner ? { controlOwner: run.id + ':' + point.controlOwner } : {}) }];
      }));
      for (const [original,copy] of shifted) if (original.beforeAttack) copy.beforeAttack = shifted.get(original.beforeAttack);
      const placed: PlaybackTrack = { id: lane + ':' + track.id, events: [...shifted.values()],
        notes: track.notes.map(note => ({ ...note, groupId: run.id + ':' + note.groupId, placement: run.id, on: shifted.get(note.on)!, off: shifted.get(note.off)! })) };
      if (track.recordingLimits?.length) placed.recordingLimits = track.recordingLimits.map(limit => {
        const route = assign!(lane,performance,limit.port,limit.channel);
        return {...limit,...route,at:limit.at.add(at)};
      });
      for (const point of placed.events) nextTraversal = Math.max(nextTraversal, point.traversal + 1);
      const prior = destinations.get(placed.id);
      if (!prior) { destinations.set(placed.id, placed); tracks.push(placed); }
      else {
        for (const event of placed.events) prior.events.push(event);
        for (const note of placed.notes) prior.notes.push(note);
        if (placed.recordingLimits) (prior.recordingLimits ??= []).push(...placed.recordingLimits);
      }
      if (projection) continue;
      const output = prior ?? placed, lifetimes = new Map<PlaybackEvent, PlaybackNote>();
      for (const note of placed.notes) { lifetimes.set(note.on,note); lifetimes.set(note.off,note); }
      for (const point of placed.events) {
        if (point.event.kind !== 'channel' && point.event.kind !== 'sysex') continue;
        const route = point.port + ':' + (point.event.kind === 'channel' ? point.event.status & 15 : 'sysex');
        let region = occurrenceRoutes.get(route);
        if (!region) {
          region = { start: at, end: terminal, traversal, points: [] }; occurrenceRoutes.set(route, region);
          const sequence = regions.get(route) ?? []; sequence.push(region); regions.set(route, sequence);
        }
        const note = lifetimes.get(point); region.points.push({ point, output, ...(note ? { note } : {}) });
      }
    }
    traversals.set(lane, nextTraversal);
  }
  if (inspectRecording) {
    const selected = captureAddresses(tracks, inspectRecording.controls);
    for (const route of regions.keys()) if (!selected.has(route)) regions.delete(route);
    if (!inspectRecording.controls) retainCaptureTracks(tracks,selected);
  }
  if (!projection) {
    restoreProjectRouteEntries(regions);
    if (!inspectRecording?.controls) allocateTrackLanes(tracks, undefined, options.signal);
  }
  for (const track of tracks) track.events.sort(comparePlaybackEvents);
  const sections = project.sections ?? [];
  if (sections.some(section=>rational(section.at).compare(end)>=0)) fail('Choose a section beat within the project.');
  const global = events.filter(point => point.at.compare(end) <= 0);
  if (global.length || !tracks.length || sections.length || excerpt && !tracks.some(track => track.events.some(point => point.at.equals(end)))) {
    global.push({ at: end, exact: false, port: 0, order: Number.MAX_SAFE_INTEGER, traversal: 0, intervalIndex: 0, source: 'project:end',
      event: { kind: 'meta', id: 'end', tick: 0, metaType: 0x2f, dataBase64: '' } });
    tracks.unshift({ id: 'conductor', events: global, notes: [] });
  }
  if (!projection && !inspectRecording) validateRoutes(tracks);
  const divisions = [...projected.values()].flatMap(source => source.score.groups.flatMap(group => group.kind === 'midi' ? [group.performance.ticksPerQuarterNote] : []));
  const preferred = divisions.reduce((grid, division) => grid.compare(32767)>0 ? grid : grid.lcm(division), new Fraction(1));
  const useSourceGrid = excerpt && preferred.compare(32767) <= 0;
  return { tracks, end, preferredDivision:useSourceGrid ? preferred.valueOf() : 1, sections, samples,
    ...(projection && { placements: new Map(runs.map(run => [run.id, run.first])) }) };
}

export function projectProjectPerformance(project:ScoreProjectV3, options:ScorePlaybackOptions = {}, projection = false) {
  return yieldPlayback(projectPerformanceSteps(project,options,projection),options.signal);
}

export async function exportProjectMidi(project: ScoreProjectV3, options: ScorePlaybackOptions) {
  return (await yieldPlayback(projectMidiSteps(project,options),options.signal)).bytes;
}
function* projectMidiSteps(project: ScoreProjectV3, options: MixedPlaybackOptions) {
  const { tracks, end, preferredDivision, sections, samples } = yield* projectPerformanceSteps(project,options,false);
  return yield* encodeTracks(tracks,end,options,undefined,preferredDivision,sections,samples);
}

function encodedTrackGrid(tracks:PlaybackTrack[], end:Fraction, preferredDivision:number, sections:readonly ScoreSection[], samples:ReadonlySet<PlaybackEvent>) {
  const all = tracks.flatMap((track) => track.events);
  if (all.length + tracks.length + sections.length > MAX_STANDARD_MIDI_EVENTS || tracks.length > 32)
    fail('Mixed MIDI export exceeds track or event limits.');
  const musical = all.filter((event) => !samples.has(event)),
    positions = musical.map((point) => point.at);
  const musicGrid = midiTickGrid(
    positions,
    end,
    preferredMidiDivision(positions,preferredDivision),
    musical.filter((e) => e.exact).map((e) => e.at)
  );
  const fixedGrid = sections.length
    ? sectionTickGrid(
        musicGrid,
        [...positions, end],
        sections.map((s) => rational(s.at))
      )
    : musicGrid;
  const grid = samples.size
    ? sampledTempoGrid(
        fixedGrid,
        [...positions, end],
        [...samples].map((e) => e.at)
      )
    : fixedGrid;
  if (samples.size) {
    const marked = new Set(musical.filter((p) => isMapEvent(p, 0x51)).map((p) => grid.tick(p.at)));
    const selected = new Map<number, PlaybackEvent>();
    for (const sample of samples) {
      const tick = grid.tick(sample.at);
      if (marked.has(tick)) continue;
      const prior = selected.get(tick),
        at = new Fraction(tick, grid.division);
      if (!prior || sample.at.sub(at).abs().compare(prior.at.sub(at).abs()) < 0) selected.set(tick, sample);
    }
    const keep = new Set(selected.values());
    tracks = tracks.map((track) => ({ ...track, events: track.events.filter((e) => !samples.has(e) || keep.has(e)) }));
  }
  return {grid, tracks};
}

function* encodeTracks(tracks: PlaybackTrack[], end: Fraction, options: { signal?: AbortSignal }, original?: MidiPerformanceState, preferredDivision = 1, sections: readonly ScoreSection[] = [], samples:ReadonlySet<PlaybackEvent>=new Set()) {
  const selected = encodedTrackGrid(tracks,end,preferredDivision,sections,samples);
  const state = yield* mixedTrackState(selected.tracks, selected.grid, options, sections);
  const bytes = writeMidiPerformance(original && equivalentPerformance(state, original) ? original : state, options);
  return {bytes, grid:selected.grid};
}

function collapsedNote(note: PlaybackNote, division: number): never {
  return MidiOutputLimitation.endpoint('collapsed-duration','The MIDI tick grid collapses a positive note duration.', note, division);
}

function* mixedTrackState(tracks: PlaybackTrack[], grid: ReturnType<typeof midiTickGrid>, options: { signal?: AbortSignal },
  sections: readonly ScoreSection[] = []) {
  const mapTicks = new Map<string, PlaybackEvent>();
  for (const value of tracks.flatMap(track => track.events).sort(comparePlaybackEvents)) if (value.event.kind === 'meta' && [0x51, 0x58].includes(value.event.metaType)) {
    const key = `${value.event.metaType}:${grid.tick(value.at)}`, prior = mapTicks.get(key);
    if (prior && !prior.at.equals(value.at) && payload(prior.event) !== payload(value.event)) fail('The MIDI tick grid collapses distinct tempo or meter changes.');
    mapTicks.set(key, value);
  }
  const patches = tracks.length > 1 ? mixedPatchChecks() : undefined;
  const placed = new Set<string>();
  const expectedPairs: { on: string; off: string; note: PlaybackNote }[] = [];
  const output = [];
  for (const [trackIndex, track] of tracks.entries()) {
    yield;
    const ids = new Map(track.events.map((value, order) => [value, `mixed:${trackIndex}:${order}`]));
    for (const note of track.notes) {
      if (grid.tick(note.off.at) <= grid.tick(note.on.at)) collapsedNote(note, grid.division);
      expectedPairs.push({ on: ids.get(note.on)!, off: ids.get(note.off)!, note });
    }
    const routed: { event: MidiPerformanceEvent; port: number }[] = []; let ownEnd = 0;
    let prefix: number | null = null, prefixUsed = false;
    const unusedPrefixes: MidiPerformanceEvent[] = [], removedPrefixes = new Set<MidiPerformanceEvent>();
    for (const value of orderedTrackSends(track,(a,b) => grid.tick(a)-grid.tick(b))) {
      throwIfAborted(options.signal);
      const tick = grid.tick(value.at);
      patches?.observe(track,value,tick);
      if (value.exact && !value.at.mul(grid.division).equals(tick)) fail('Mixed MIDI export cannot preserve a source event on the available tick grid.');
      ownEnd = Math.max(ownEnd, tick);
      if (!isEnd(value.event)) {
        const event = value.event;
        if (event.kind === 'channel') {
          prefix = null; prefixUsed = false; unusedPrefixes.length = 0;
        } else if (event.kind === 'meta' && event.metaType === 0x20) {
          prefix = Buffer.from(event.dataBase64, 'base64')[0]!;
        } else if (value.association) {
          const expected = value.association.channel;
          if (expected !== prefix) {
            if (expected === null) {
              if (prefixUsed) throw new ScoreError('unsupported-musicxml', uiMessage('Track {track}, tick {tick}: this layout cannot preserve the channel prefix of a shared MIDI event.', {track:value.association.track,tick:value.association.tick}));
              // A removed channel event may have been the only reset for these unused prefixes.
              for (const unused of unusedPrefixes) removedPrefixes.add(unused);
              unusedPrefixes.length = 0;
            } else {
              routed.push({event:{kind:'meta',id:'prefix:'+ids.get(value),tick,metaType:0x20,dataBase64:Buffer.from([expected]).toString('base64')},port:value.port});
            }
            prefix = expected;
          }
          if (expected !== null) {
            prefixUsed = true;
            unusedPrefixes.length = 0;
          }
        }
        const encodedEvent = { ...event, id: ids.get(value)!, tick };
        if (value.placedControl) placed.add(encodedEvent.id);
        if (encodedEvent.kind === 'meta' && encodedEvent.metaType === 0x20) unusedPrefixes.push(encodedEvent);
        routed.push({ event: encodedEvent, port: value.port });
      }
    }
    if (trackIndex === 0 && sections.length) {
      for (const section of sections) routed.push({ port:0, event:{kind:'meta', id:'marker:'+section.id, metaType:0x06,
        tick:rational(section.at).mul(grid.division).valueOf(),dataBase64:Buffer.from(section.text,'utf8').toString('base64')} });
      routed.sort((a,b)=>a.event.tick-b.event.tick);
    }
    routed.push({ event: { id: `end:${trackIndex}`, tick: ownEnd, kind: 'meta', metaType: 0x2f, dataBase64: '' }, port: 0 });
    const events = materializeMidiPorts(removedPrefixes.size ? routed.filter(value => !removedPrefixes.has(value.event)) : routed);
    output.push({ id: `mixed:${trackIndex}`, events });
  }
  const state: MidiPerformanceState = { version: 2, format: 1, ticksPerQuarterNote: grid.division, nextNoteId: 1, tracks: output.length ? output : [{ id: 'empty', events: [{ id: 'empty-end', tick: 0, kind: 'meta', metaType: 0x2f, dataBase64: '' }] }] };
  checkSplitSysEx(state.tracks, placed);
  if (patches) yield* patches.validate();
  const actualPairs = new Map(performanceNotes(state).map(note => [note.onEventId, note.offEventId]));
  const mismatch = expectedPairs.find(pair => actualPairs.get(pair.on) !== pair.off);
  if (mismatch) MidiOutputLimitation.endpoint('changed-pairing','Mixed MIDI tick rounding changes source note pairing.', mismatch.note, grid.division,
    expectedPairs.find(pair => pair.off === actualPairs.get(mismatch.on))?.note);
  return state;
}
function equivalentPerformance(left: MidiPerformanceState, right: MidiPerformanceState): boolean {
  return left.tracks.length === right.tracks.length && left.tracks.every((track, index) => {
    const other = right.tracks[index]!;
    return track.events.length === other.events.length && track.events.every((event, i) => {
      const prior = other.events[i]!;
      return new Fraction(event.tick, left.ticksPerQuarterNote).equals(new Fraction(prior.tick, right.ticksPerQuarterNote)) && event.kind === prior.kind && payload(event) === payload(prior) && (event.kind === 'channel' ? prior.kind === 'channel' && event.status === prior.status : event.kind === 'meta' ? prior.kind === 'meta' && event.metaType === prior.metaType : prior.kind === 'sysex' && event.status === prior.status);
    });
  });
}

function validateMaps(maps: MapValue[], endTime: Fraction) {
  for (const kind of ['tempo', 'meter'] as const) {
    const values = maps.filter(map => map.kind === kind).sort((a, b) => a.at.compare(b.at));
    const active = new Map<string, string>();
    for (let i = 0; i < values.length;) {
      let end = i + 1; while (end < values.length && values[end]!.at.equals(values[i]!.at)) end++;
      const point = values.slice(i, end), streams = new Map<string, Map<string, string>>();
      for (const map of point) { const values = streams.get(map.source) ?? new Map<string, string>(); values.set(map.stream, map.value); streams.set(map.source, values); }
      for (const [source, streamValues] of streams) {
        const set = new Set(streamValues.values());
        if (set.size > 1) fail('Simultaneous MIDI tempo or meter changes are ambiguous.');
        active.set(source, [...set][0]!);
      }
      if (values[i]!.at.compare(endTime) < 0 && new Set(active.values()).size > 1) fail('Mixed sources have conflicting effective tempo or meter.');
      i = end;
    }
  }
}
