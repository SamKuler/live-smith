import { selectedPlaybackSpans } from './layout-selection-playback.js';
import { authoredChannelControl, channelStateField, controllerCommand, initialControllerValue, isAuthoredChannelControl, MidiChannelState } from './midi-channel-state.js';
import { MidiOutputLimitation } from './midi-output-limitation.js';
import { Buffer } from 'node:buffer';
import Fraction from 'fraction.js';
import type { MidiEvent } from 'midi-file';
import { MAX_STANDARD_MIDI_EVENTS } from '../attachments/midi.js';
import { throwIfAborted } from '../runtime/host.js';
import { uiMessage } from '../i18n/ui-message.js';
import { carriesChannelAssociation, isMidiKeyPressure, eventPorts, performanceNotes, type MidiPerformanceEvent, type MidiPerformanceState } from './midi-performance.js';
import type { IndexedScoreNote } from './index.js';
import type { deriveXmlPlayback, TimedEvent } from './midi-export.js';
import { playbackBindingKey, type PlaybackBinding } from './playback-bindings.js';
import type { PlayedNote } from './midi-export-grace.js';
import { notePlaybackPasses, playbackContext, playbackHasTail } from './playback-clock.js';
import { DEFAULT_PLAYBACK_TEMPO } from './global-controls.js';
import { ScoreError } from './types.js';
import { clipPlaybackExpression, type ClipPlaybackExpression } from './clip-midi-export.js';
import { readNotePlayback } from './note-playback.js';
import { writtenNoteBeat } from './section-note-beats.js';

export type XmlPlayback = Awaited<ReturnType<typeof deriveXmlPlayback>>;
export interface PlaybackEvent {
  event: MidiPerformanceEvent;
  at: Fraction;
  exact: boolean;
  port: number;
  order: number;
  traversal: number;
  intervalIndex: number;
  source: string;
  controlOwner?: string;
  notationControl?: true;
  /** This projected control immediately precedes this recorded attack on its track. */
  beforeAttack?: PlaybackEvent | undefined;
  /** The allocated channel carries its notes and copies of the source receiver's controls in send order. */
  laneStream?: symbol | undefined;
  copiedControl?: {trackId:string; point:PlaybackEvent} | undefined;
  /** Newly inserted or moved control, including its copies on the projected MIDI timeline. */
  placedControl?: true;
  /** Private to recording admission; follows the event through window clipping and entry-state restoration. */
  recordingCheck?: {issue?: ScoreError | undefined; instrumentIssue?: ScoreError | undefined; authored?: Pick<TimedEvent,'part' | 'instrumentId' | 'phase'>; placement?: string; sourceId?: string};
  writtenPedal?: {part:string; instrument:string; traversal:number; origin:'written'|'jump'|'entry'|'exit'};
  /** Original FF20 association of a metadata or device event, before tracks are sliced and merged. */
  association?: { channel: number | null; track: string; tick: number };
}
interface PitchDependencies {
  percussion?: true;
  pressureKeys?: number[];
}
export interface PlaybackNoteOrigin extends PitchDependencies {
  /** The source run before any project placement. Recorded attacks can precede or follow their engraving. */
  clock: { mapTime: XmlPlayback['mapTime']; runOffset: Fraction; recorded?: {start:Fraction; end:Fraction} };
  groupId: string;
  members: readonly string[];
  ordinary: boolean;
  complete: boolean;
  repeated: boolean;
}
export interface PlaybackNote extends PitchDependencies, ClipPlaybackExpression {
  on: PlaybackEvent;
  off: PlaybackEvent;
  groupId: string;
  sourceId: string;
  partId: string;
  /** Effective release expression, independent of the retained MIDI endpoint encoding. */
  releaseVelocity: number;
  /** XML notes can use an independent channel; recorded endpoints retain their physical route. */
  xml?: PlayedNote;
  /** Visit number within this logical source, independent of other notes and timing edits. */
  occurrence?: number;
  placement?: string;
  /** Native ownership before an arrangement visit prefixes the playback group. */
  origin?: PlaybackNoteOrigin;
  clipped?: true;
  recordedSpan?: {start:Fraction; end:Fraction};
  reassignedRecording?: true;
}
interface RecordingLimit { at: Fraction; port: number; channel: number; issue: ScoreError }
export interface PlaybackTrack { id: string; events: PlaybackEvent[]; notes: PlaybackNote[]; recordingLimits?: RecordingLimit[] }
const fail = (message: string): never => { throw new ScoreError('unsupported-musicxml', message); };
export const isEnd = (event: MidiPerformanceEvent) => event.kind === 'meta' && event.metaType === 0x2f;
export function playbackStateKey(event: MidiPerformanceEvent, port: number): string | undefined {
  if (event.kind === 'meta') return event.metaType === 0x51 || event.metaType === 0x58 ? `map:${event.metaType}` : undefined;
  if (event.kind !== 'channel') return undefined;
  const kind = event.status & 0xf0;
  return channelStateField(event) !== undefined ? `${port}:${event.status}:${kind === 0xb0 ? event.data[0] : ''}` : undefined;
}
/** Convert already interpreted author events without a MIDI encode/parse round trip. */
export function authorMidiEvent(event: MidiEvent, id: string): MidiPerformanceEvent {
  const base = { id, tick: 0 };
  if (isAuthoredChannelControl(event)) return {...base,...authoredChannelControl(event)};
  if (event.type === 'noteOn' || event.type === 'noteOff') return { ...base, kind: 'channel', status: (event.type === 'noteOn' ? 0x90 : 0x80) | event.channel, data: [event.noteNumber, event.velocity] };
  let metaType: number, bytes: Buffer;
  if (event.type === 'setTempo') { metaType = 0x51; bytes = Buffer.alloc(3); bytes.writeUIntBE(event.microsecondsPerBeat, 0, 3); }
  else if (event.type === 'timeSignature') { metaType = 0x58; bytes = Buffer.from([event.numerator, Math.log2(event.denominator), event.metronome, event.thirtyseconds]); }
  else if (event.type === 'portPrefix') { metaType = 0x21; bytes = Buffer.from([event.port]); }
  else if (event.type === 'endOfTrack') { metaType = 0x2f; bytes = Buffer.alloc(0); }
  else return fail('Unsupported interpreted MIDI playback event.');
  return { ...base, kind: 'meta', metaType, dataBase64: bytes.toString('base64') };
}

export function initialPlaybackState(value: PlaybackEvent): PlaybackEvent | undefined {
  const event = value.event;
  if (event.kind === 'meta' && event.metaType === 0x51) return { ...value, event: authorMidiEvent({ type: 'setTempo', deltaTime: 0, microsecondsPerBeat: DEFAULT_PLAYBACK_TEMPO }, event.id) };
  if (event.kind !== 'channel') return undefined;
  const kind = event.status & 0xf0;
  const controller = event.data[0]!;
  const reset = kind === 0xb0 && (value.notationControl ? !controllerCommand(controller,true) : [0,32,7,10,64,66,67].includes(controller));
  const data = kind === 0xc0 || kind === 0xd0 ? [0] : kind === 0xe0 ? [0,64]
    : reset ? [controller,initialControllerValue(controller)] : undefined;
  return data ? { ...value, event: { ...event, data } } : undefined;
}

export function playbackPatchField(point: PlaybackEvent) {
  if (point.event.kind !== 'channel') return;
  const field = channelStateField(point.event);
  if (field === 0 || field === 32 || field === 0xc0) return field;
}

/** Select the bank that was active at the destination Program, then reinstate pending Bank Select writes. */
export function restorePlaybackPatch(previous: MidiChannelState<PlaybackEvent>, destination: MidiChannelState<PlaybackEvent>,
  immediate?: ReadonlySet<number>) {
  const amount = (point?: PlaybackEvent) => point?.event.kind === 'channel' ? point.event.data.at(-1)! : 0;
  const prior = previous.bankAtProgram(), next = destination.bankAtProgram();
  const program = !immediate?.has(0xc0) && previous.activePatch !== destination.activePatch;
  const writes: PlaybackEvent[] = [];
  const pending = prior.map(bank => bank.pending);
  function select(i: number, target: PlaybackEvent | undefined) {
    if (amount(pending[i]) === amount(target)) return;
    writes.push(target ?? initialPlaybackState(pending[i]!)!);
    pending[i] = target;
  }
  if (program) {
    next.forEach((bank,i) => select(i,bank.active));
    writes.push(destination.program ?? initialPlaybackState(previous.program!)!);
  }
  next.forEach((bank,i) => { if (!immediate?.has(bank.field)) select(i,bank.pending); });
  return writes;
}

type SourcePlaybackContext = Pick<XmlPlayback, 'bindings' | 'clock' | 'runs' | 'itinerary' | 'expressions' | 'mapTime' | 'inspectRecording'>;
type SourceAttack = { note: IndexedScoreNote; at: Fraction };
function attackAt<T extends SourceAttack>(positions: T[], start: Fraction) {
  const ordered = positions.sort((a, b) => a.at.compare(b.at));
  const index = Math.max(0, ordered.findLastIndex(entry => entry.at.compare(start) <= 0));
  const value = ordered[index];
  const shared = value && (ordered[index - 1]?.at.equals(value.at) || ordered[index + 1]?.at.equals(value.at));
  return { value, id: shared ? undefined : value?.note.view.id };
}

function sourcePosition(xml: Pick<XmlPlayback, 'clock' | 'itinerary'>, note: IndexedScoreNote) {
  const measure = xml.clock.measureMap.get(JSON.stringify([note.view.partId, note.view.measureIndex]))!;
  return xml.itinerary.point(measure, xml.clock.at(measure, new Fraction(note.view.at)), note.element);
}

/** A direct linked Clip retains source-clock geometry, including rows outside a playing traversal. */
export function linkedSourceAttack(clock: XmlPlayback['clock'], binding: PlaybackBinding, start: Fraction) {
  return attackAt(binding.notes.map(note => ({ note, at: writtenNoteBeat(clock, note) })), start).value?.note;
}

export function recordedNotePlayback(note: IndexedScoreNote | undefined, recorded: ClipPlaybackExpression = {}): ClipPlaybackExpression {
  return { ...clipPlaybackExpression(recorded), ...(note ? readNotePlayback(note.element) : {}) };
}

export function recordedVisitPlays(visit: ReturnType<ReturnType<typeof sourceNoteProjector>>, recorded: ClipPlaybackExpression, includeMuted = false): boolean {
  return !!visit && visit.velocity !== 0 && (includeMuted || !recordedNotePlayback(visit.attackNote, recorded).muted);
}

/** Resolve a bound source note against the same traversal and expression as its emitted endpoints. */
export function sourceNoteProjector(xml: Omit<SourcePlaybackContext,'bindings'> & {hiddenByLayout?:ReadonlySet<string>}, selectedParts?: ReadonlySet<string>) {
  const expressions = new Map(xml.expressions.map(value => [JSON.stringify([value.note.view.id, value.traversal]), value]));
  const identity = xml.runs.length === 1 && xml.runs[0]!.start.equals(0) && xml.runs[0]!.end.equals(xml.clock.scoreEnd) && xml.itinerary.terminal.reason === 'end';
  return (binding: PlaybackBinding | undefined, sourceStart: Fraction, sourceEnd: Fraction, traversal: number) => {
    const run = xml.runs[traversal]!, final = playbackHasTail(xml.itinerary, run);
    if (sourceEnd.compare(run.start) <= 0 || sourceStart.compare(run.end) >= 0 && (!final || !identity)) return;
    const start = sourceStart.compare(run.start) < 0 ? run.start : sourceStart;
    const end = !final && sourceEnd.compare(run.end) > 0 ? run.end : sourceEnd;
    if (end.compare(start) <= 0) return;
    if (binding?.alternate || binding?.cue) return;
    const members = (binding?.notes ?? []).map(note => {
      const point = sourcePosition(xml, note);
      return {note, at:point.at, plays:xml.itinerary.applies(notePlaybackPasses(note, selectedParts),point,playbackContext(run,point)),
        expression:expressions.get(JSON.stringify([note.view.id,traversal]))};
    });
    const active = members.filter(member=>member.plays);
    if (binding?.notes.length && !active.length) return;
    const attack = attackAt(active, start);
    const applicable = active.filter(entry => entry.expression !== undefined).sort((a,b) => a.at.compare(b.at));
    const expression = (applicable.findLast(entry => entry.at.compare(start)<=0) ?? applicable[0])?.expression;
    const last = applicable.findLastIndex(entry => entry.at.compare(end)<0);
    const terminal = applicable[last]?.expression;
    const releaseNoteId = last >= 0 && !applicable[last - 1]?.at.equals(applicable[last]!.at) ? terminal?.note.view.id : undefined;
    const startBeat = xml.mapTime(run.cursor.add(start.sub(run.start)));
    const endBeat = xml.mapTime(run.cursor.add(end.sub(run.start)),true);
    const adjustedOn = startBeat.add(expression?.startOffset ?? 0), adjustedOff = endBeat.add(terminal?.endOffset ?? 0);
    const invalidTiming = adjustedOn.compare(0) < 0 || adjustedOff.compare(adjustedOn) <= 0
      ? {on:adjustedOn,off:adjustedOff} : undefined;
    // A failed endpoint keeps its source span for window and receiver selection during admission.
    const on = xml.inspectRecording && invalidTiming ? startBeat : adjustedOn;
    const off = xml.inspectRecording && invalidTiming ? endBeat : adjustedOff;
    const hidden = xml.hiddenByLayout;
    const clippedSpans = hidden?.size && members.some(({note})=>hidden.has(note.view.id))
      ? selectedPlaybackSpans({start:on,end:off},members.sort((a,b)=>a.at.compare(b.at)).map(({note,at,plays})=>({
          at:xml.mapTime(run.cursor.add(at.sub(run.start))), visible:plays && !hidden.has(note.view.id),
        }))) : undefined;
    return {start, end, on, off, clippedSpans, complete: start.equals(sourceStart) && end.equals(sourceEnd) && active.length === (binding?.notes.length ?? 0), attackNote:attack.value?.note, attackNoteId:attack.id, velocity:expression?.velocity, channel:expression?.channel, release:terminal?.release, releaseNoteId,
      recordingCheck:expression?.recordingCheck, terminalCheck:terminal?.recordingCheck, invalidTiming};
  };
}

/** A recording retains its authored release addresses independently of the Clip's mute switch. */
export function recordedReleaseReader(xml: SourcePlaybackContext, projectNote = sourceNoteProjector(xml)) {
  return (key: string, start: Fraction, end: Fraction, velocity: number) => {
    const binding = xml.bindings.get(key);
    if (!binding) return;
    const ends = new Set<string>();
    for (let i = 0; i < xml.runs.length; i++) {
      const visit = projectNote(binding, start, end, i);
      if (!visit || (visit.velocity ?? velocity) <= 0) continue;
      if (visit.releaseNoteId === undefined || visit.on.compare(0) < 0 || visit.off.compare(visit.on) <= 0) return;
      ends.add(visit.releaseNoteId);
    }
    return ends.size ? ends : undefined;
  };
}

/** Complete source notes and raw controls follow the same continuous runs as XML. */
export function* sourceTrackSteps(track: PlaybackTrack, xml: SourcePlaybackContext, signal?: AbortSignal, projectNote = sourceNoteProjector(xml), projection?: 'notes' | 'linked', readbackOrigins = false): Generator<void,PlaybackTrack> {
  throwIfAborted(signal);
  const result: PlaybackTrack = { id: track.id, events: [], notes: [] };
  const paired = new Set(track.notes.flatMap(note => [note.on, note.off]));
  const controls = track.events.filter(value => !paired.has(value) && (!projection || readbackOrigins && isMidiKeyPressure(value.event) || isEnd(value.event) || value.event.kind==='meta' && value.event.metaType===0x51));
  // Physical channel state is restored after the visible tracks have been combined.
  const chronological = controls.filter(value => !isEnd(value.event) && value.event.kind !== 'channel').sort(comparePlaybackEvents);
  const state = new Map<string, PlaybackEvent>();
  let count = 0;
  const checkpoint = () => { if (++count > 400000) fail('Playback state resolution exceeds the 400000-step MIDI processing budget.'); return count % 256 === 0; };
  for (const [traversal, run] of xml.runs.entries()) {
    yield;
    const final = playbackHasTail(xml.itinerary, run);
    const contains = (value: PlaybackEvent) => value.at.compare(run.start) >= 0 && (value.at.compare(run.end) < 0 || final && value.at.compare(run.end) >= 0 || run.start.equals(run.end) && value.at.equals(run.start));
    const copy = (value: PlaybackEvent, at = value.at, order = value.order): PlaybackEvent => ({ ...value, event: { ...value.event, id: `${value.event.id}@${traversal}` }, at: xml.mapTime(run.cursor.add(at.sub(run.start)), true), traversal, intervalIndex: run.firstInterval, order });
    if (traversal) {
      const wanted = new Map<string, PlaybackEvent>();
      for (const value of chronological) {
        if (checkpoint()) yield;
        if (value.at.compare(run.start) >= 0) break;
        const key = playbackStateKey(value.event, value.port); if (key) wanted.set(key, value);
      }
      // Opaque device messages have no portable inverse or default state.
      const lastRun = xml.runs[traversal - 1]!;
      const lower = lastRun.end.compare(run.start) < 0 ? lastRun.end : run.start, upper = lastRun.end.compare(run.start) > 0 ? lastRun.end : run.start;
      if (!lastRun.end.equals(run.start) && chronological.some(value => value.event.kind === 'sysex' && value.at.compare(lower) >= 0 && value.at.compare(upper) < 0)) {
        throw new ScoreError('unsupported-musicxml', uiMessage('Source {source}, beat {beat}: a playback jump cannot restore opaque MIDI device state.', { source: track.id, beat: run.start.toFraction() }));
      }
      const immediate = new Set(chronological.filter(value => value.at.equals(run.start)).map(value => playbackStateKey(value.event, value.port)));
      for (const [key, prior] of state) {
        if (immediate.has(key)) continue;
        const target = wanted.get(key) ?? initialPlaybackState(prior);
        if (!target) {
          if (!wanted.has(key)) throw new ScoreError('unsupported-musicxml', uiMessage('Source {source}, beat {beat}: a playback jump cannot restore MIDI state {field}.', { source: track.id, beat: run.start.toFraction(), field: key }));
        } else if (JSON.stringify(target.event.kind === 'channel' ? target.event.data : target.event.dataBase64) !== JSON.stringify(prior.event.kind === 'channel' ? prior.event.data : prior.event.dataBase64)) {
          const restored = copy(target, run.start, -2); result.events.push(restored); state.set(key, target);
        }
      }
      for (const [key, target] of wanted) if (!state.has(key) && !immediate.has(key)) { result.events.push(copy(target, run.start, -2)); state.set(key, target); }
    }
    for (const note of track.notes) {
      if (checkpoint()) yield;
      const visit = projectNote(xml.bindings.get(playbackBindingKey(note.groupId,note.sourceId)), note.on.at, note.off.at, traversal);
      if (!visit) continue;
      const playback = recordedNotePlayback(visit.attackNote, note);
      if (projection !== 'notes' && playback.muted) continue;
      const {channel, velocity, release} = visit, on = copy(note.on), off = copy(note.off);
      on.at = visit.on; off.at = visit.off;
      if (visit.recordingCheck) on.recordingCheck = visit.recordingCheck;
      if (visit.terminalCheck) off.recordingCheck = visit.terminalCheck;
      if (channel !== undefined) {
        if (on.event.kind === 'channel') on.event = { ...on.event, status: (on.event.status & 0xf0) | channel };
        if (off.event.kind === 'channel') off.event = { ...off.event, status: (off.event.status & 0xf0) | channel };
      }
      if (on.event.kind === 'channel' && velocity !== undefined) on.event = { ...on.event, data: [on.event.data[0]!, velocity] };
      if (off.event.kind === 'channel' && release !== undefined) off.event = { ...off.event, status: 0x80 | (off.event.status & 15), data: [off.event.data[0]!, release] };
      if (visit.invalidTiming) {
        const issue = MidiOutputLimitation.endpointError('invalid-timing','MIDI note attack, release or grace timing produces an invalid endpoint.',
          {...note,on:{...on,at:visit.invalidTiming.on},off:{...off,at:visit.invalidTiming.off}},undefined);
        if (!xml.inspectRecording) throw issue;
        on.recordingCheck = off.recordingCheck = {issue};
      }
      if (on.event.kind === 'channel' && on.event.data[1] === 0) continue;
      for (const span of visit.clippedSpans ?? [{start:on.at,end:off.at}]) {
        const attack = span.start.equals(on.at) ? on : {...on,at:span.start,exact:false};
        const releaseEvent = span.end.equals(off.at) ? off : {...off,at:span.end,exact:false};
        result.events.push(attack, releaseEvent);
        result.notes.push({ ...note, ...playback, on:attack, off:releaseEvent,
          ...(readbackOrigins ? {recordedSpan:{start:note.on.at,end:note.off.at}} : {}),
          ...(!visit.complete || attack!==on || releaseEvent!==off ? {clipped:true as const} : {}),
          releaseVelocity:release ?? note.releaseVelocity });
      }
    }
    for (const value of controls) {
      if (checkpoint()) yield;
      if (!contains(value) && !(isEnd(value.event) && final && value.at.compare(run.start) >= 0)) continue;
      if (isEnd(value.event) && !final) continue;
      const emitted = copy(value); result.events.push(emitted);
      if (xml.runs.length > 1 && value.event.kind !== 'channel') {
        const key = playbackStateKey(value.event,value.port); if (key) state.set(key,value);
      }
    }
    if (result.events.length > MAX_STANDARD_MIDI_EVENTS) fail('Expanded score exceeds the MIDI event processing budget.');
  }
  result.events.sort(comparePlaybackEvents);
  return result;
}
export function comparePlaybackEvents(a: PlaybackEvent, b: PlaybackEvent): number {
  return a.at.compare(b.at) || a.traversal - b.traversal || a.intervalIndex - b.intervalIndex || a.order - b.order;
}
export function rawPlaybackTracks(groupId: string, state: MidiPerformanceState, notes = performanceNotes(state)): PlaybackTrack[] {
  return state.tracks.map(track => {
    const ports = eventPorts(track.events);
    let channel: number | null = null;
    const id = groupId + ':' + track.id;
    const events = track.events.map((event, order): PlaybackEvent => {
      const point = { event, at:new Fraction(event.tick,state.ticksPerQuarterNote), exact:true, port:ports.get(event.id)!, order, traversal:0, intervalIndex:0, source:groupId };
      if (event.kind === 'channel') channel = null;
      else if (event.kind === 'meta' && event.metaType === 0x20) channel = Buffer.from(event.dataBase64, 'base64')[0]!;
      else if (carriesChannelAssociation(event)) return {...point, association:{track:id,tick:event.tick,channel}};
      return point;
    });
    const byId = new Map(events.map(value => [value.event.id, value]));
    return { id: `${groupId}:${track.id}`, events, notes: notes.filter(note => note.trackId === track.id).map(note => ({ on: byId.get(note.onEventId)!, off: byId.get(note.offEventId)!, groupId, sourceId: note.id, partId: '', releaseVelocity:note.releaseVelocity })) };
  });
}

/** Preserve the original FF20 channel association after selecting or relocating MIDI events. */
export function playbackTrackRouting() {
  const routed: { event: MidiPerformanceEvent; port: number }[] = [];
  let prefix: number | null = null, prefixUsed = false;
  const unusedPrefixes: MidiPerformanceEvent[] = [], removedPrefixes = new Set<MidiPerformanceEvent>();
  function append(value: PlaybackEvent, event: MidiPerformanceEvent) {
    const tick = event.tick;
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
          routed.push({event:{kind:'meta',id:'prefix:'+event.id,tick,metaType:0x20,dataBase64:Buffer.from([expected]).toString('base64')},port:value.port});
        }
        prefix = expected;
      }
      if (expected !== null) {
        prefixUsed = true;
        unusedPrefixes.length = 0;
      }
    }
    if (event.kind === 'meta' && event.metaType === 0x20) unusedPrefixes.push(event);
    routed.push({ event, port: value.port });
  }
  function finish() {
    return removedPrefixes.size ? routed.filter(value => !removedPrefixes.has(value.event)) : routed;
  }
  return { append, finish };
}
