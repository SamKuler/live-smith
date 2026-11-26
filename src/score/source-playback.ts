import { Buffer } from 'node:buffer';
import Fraction from 'fraction.js';
import type { MidiEvent } from 'midi-file';
import { MAX_STANDARD_MIDI_EVENTS } from '../attachments/midi.js';
import { throwIfAborted, yieldToHost } from '../runtime/host.js';
import { uiMessage } from '../i18n/ui-message.js';
import { eventPorts, performanceNotes, type MidiPerformanceEvent, type MidiPerformanceState } from './midi-performance.js';
import type { deriveXmlPlayback } from './midi-export.js';
import type { PlayedNote } from './midi-export-grace.js';
import { playbackContext, playbackHasTail } from './playback-clock.js';
import { DEFAULT_PLAYBACK_TEMPO, playbackPasses } from './global-controls.js';
import { ScoreError, type ScoreDocumentV2 } from './types.js';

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
}
export interface PlaybackNote {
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
}
export interface PlaybackTrack { id: string; events: PlaybackEvent[]; notes: PlaybackNote[] }
const fail = (message: string): never => { throw new ScoreError('unsupported-musicxml', message); };
export const isEnd = (event: MidiPerformanceEvent) => event.kind === 'meta' && event.metaType === 0x2f;
export function playbackStateKey(event: MidiPerformanceEvent, port: number): string | undefined {
  if (event.kind === 'meta') return event.metaType === 0x51 || event.metaType === 0x58 ? `map:${event.metaType}` : undefined;
  if (event.kind !== 'channel') return undefined;
  const kind = event.status & 0xf0;
  return [0xb0, 0xc0, 0xd0, 0xe0].includes(kind) ? `${port}:${event.status}:${kind === 0xb0 ? event.data[0] : ''}` : undefined;
}
/** Convert already interpreted author events without a MIDI encode/parse round trip. */
export function authorMidiEvent(event: MidiEvent, id: string): MidiPerformanceEvent {
  const base = { id, tick: 0 };
  if (event.type === 'controller') return { ...base, kind: 'channel', status: 0xb0 | event.channel, data: [event.controllerType, event.value] };
  if (event.type === 'programChange') return { ...base, kind: 'channel', status: 0xc0 | event.channel, data: [event.programNumber] };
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
  const data = kind === 0xc0 || kind === 0xd0 ? [0] : kind === 0xe0 ? [0, 64] : kind === 0xb0 && [0, 32, 7, 10, 64, 66, 67].includes(event.data[0]!) ? [event.data[0]!, event.data[0] === 7 ? 100 : event.data[0] === 10 ? 64 : 0] : undefined;
  return data ? { ...value, event: { ...event, data } } : undefined;
}

/** Complete source notes and raw controls follow the same continuous runs as XML. */
export async function projectSourceTrack(track: PlaybackTrack, score: ScoreDocumentV2, xml: Pick<XmlPlayback, 'index' | 'clock' | 'runs' | 'itinerary' | 'expressions' | 'mapTime'>, signal?: AbortSignal, notesOnly = false): Promise<PlaybackTrack> {
  throwIfAborted(signal);
  const result: PlaybackTrack = { id: track.id, events: [], notes: [] };
  const paired = new Set(track.notes.flatMap(note => [note.on, note.off]));
  const controls = track.events.filter(value => !paired.has(value) && (!notesOnly || isEnd(value.event) || value.event.kind==='meta' && value.event.metaType===0x51));
  const expressions = new Map(xml.expressions.map(value => [JSON.stringify([value.note.view.id, value.traversal]), value]));
  const bindingNotes = new Map<string, typeof xml.expressions[number]['note'][]>();
  for (const binding of score.bindings) {
    const key = JSON.stringify([binding.source.groupId, binding.source.sourceId]), notes = bindingNotes.get(key) ?? [];
    notes.push(xml.index.notes.get(binding.noteId)!); bindingNotes.set(key, notes);
  }
  const chronological = controls.filter(value => !isEnd(value.event)).sort(comparePlaybackEvents);
  const state = new Map<string, PlaybackEvent>();
  const identity = xml.runs.length === 1 && xml.runs[0]!.start.equals(0) && xml.runs[0]!.end.equals(xml.clock.scoreEnd) && xml.itinerary.terminal.reason === 'end';
  let count = 0;
  const checkpoint = async () => { if (++count > 400000) fail('Playback state resolution exceeds the 400000-step MIDI processing budget.'); if (count % 256 === 0) await yieldToHost(signal); };
  for (const [traversal, run] of xml.runs.entries()) {
    await yieldToHost(signal);
    const final = playbackHasTail(xml.itinerary, run);
    const contains = (value: PlaybackEvent) => value.at.compare(run.start) >= 0 && (value.at.compare(run.end) < 0 || final && value.at.compare(run.end) >= 0 || run.start.equals(run.end) && value.at.equals(run.start));
    const copy = (value: PlaybackEvent, at = value.at, order = value.order): PlaybackEvent => ({ ...value, event: { ...value.event, id: `${value.event.id}@${traversal}` }, at: xml.mapTime(run.cursor.add(at.sub(run.start)), true), traversal, intervalIndex: run.firstInterval, order });
    if (traversal) {
      const wanted = new Map<string, PlaybackEvent>();
      for (const value of chronological) {
        await checkpoint();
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
      await checkpoint();
      const bindings = bindingNotes.get(JSON.stringify([note.groupId, note.sourceId])) ?? [];
      const active = bindings.filter(binding => { const measure = xml.clock.measureMap.get(JSON.stringify([binding.view.partId, binding.view.measureIndex]))!, point = xml.itinerary.point(measure, xml.clock.at(measure, new Fraction(binding.view.at)), binding.element); return xml.itinerary.applies(playbackPasses(binding.element.getAttribute('time-only')), point, playbackContext(run, point)); });
      if (bindings.length && !active.length) continue;
      if (note.off.at.compare(run.start) <= 0 || !final && note.on.at.compare(run.end) >= 0) continue;
      if (final && note.on.at.compare(run.end) >= 0 && !identity) continue;
      const start = note.on.at.compare(run.start) < 0 ? run.start : note.on.at;
      const end = !final && note.off.at.compare(run.end) > 0 ? run.end : note.off.at;
      if (end.compare(start) <= 0) continue;
      const applicable = active.map(binding => expressions.get(JSON.stringify([binding.view.id, traversal]))).filter(value => value !== undefined).sort((a, b) => {
        const position = (value: typeof a) => xml.clock.at(xml.clock.measureMap.get(JSON.stringify([value.note.view.partId, value.note.view.measureIndex]))!, new Fraction(value.note.view.at));
        return position(a).compare(position(b));
      });
      const at = (value: typeof applicable[number]) => xml.clock.at(xml.clock.measureMap.get(JSON.stringify([value.note.view.partId, value.note.view.measureIndex]))!, new Fraction(value.note.view.at));
      const expression = applicable.filter(value => at(value).compare(start) <= 0).at(-1) ?? applicable[0];
      const terminal = applicable.filter(value => at(value).compare(end) < 0).at(-1), release = terminal?.release;
      const on = copy(note.on, start), off = copy(note.off, end);
      on.at = xml.mapTime(run.cursor.add(start.sub(run.start)));
      if (expression?.startOffset) on.at = on.at.add(expression.startOffset);
      if (terminal?.endOffset) off.at = off.at.add(terminal.endOffset);
      if (on.at.compare(0) < 0 || off.at.compare(on.at) <= 0) fail('MIDI note attack, release or grace timing produces an invalid endpoint.');
      if (expression?.channel !== undefined) {
        if (on.event.kind === 'channel') on.event = { ...on.event, status: (on.event.status & 0xf0) | expression.channel };
        if (off.event.kind === 'channel') off.event = { ...off.event, status: (off.event.status & 0xf0) | expression.channel };
      }
      if (on.event.kind === 'channel' && expression?.velocity !== undefined) on.event = { ...on.event, data: [on.event.data[0]!, expression.velocity] };
      if (off.event.kind === 'channel' && release !== undefined) off.event = { ...off.event, status: 0x80 | (off.event.status & 15), data: [off.event.data[0]!, release] };
      if (on.event.kind === 'channel' && on.event.data[1] === 0) continue;
      result.events.push(on, off); result.notes.push({ ...note, on, off, releaseVelocity:release ?? note.releaseVelocity });
    }
    for (const value of controls) {
      await checkpoint();
      if (!contains(value) && !(isEnd(value.event) && final && value.at.compare(run.start) >= 0)) continue;
      if (isEnd(value.event) && !final) continue;
      const emitted = copy(value); result.events.push(emitted);
      const key = playbackStateKey(value.event, value.port); if (key) state.set(key, value);
    }
    if (result.events.length > MAX_STANDARD_MIDI_EVENTS) fail('Expanded score exceeds the MIDI event processing budget.');
  }
  result.events.sort(comparePlaybackEvents);
  return result;
}
export function comparePlaybackEvents(a: PlaybackEvent, b: PlaybackEvent): number {
  return a.at.compare(b.at) || a.traversal - b.traversal || a.intervalIndex - b.intervalIndex || a.order - b.order;
}
export function rawPlaybackTracks(groupId: string, state: MidiPerformanceState): PlaybackTrack[] {
  const notes = performanceNotes(state);
  return state.tracks.map(track => {
    const ports = eventPorts(track.events);
    const events = track.events.map((event, order): PlaybackEvent => ({ event, at: new Fraction(event.tick, state.ticksPerQuarterNote), exact: true, port: ports.get(event.id)!, order, traversal: 0, intervalIndex: 0, source: groupId }));
    const byId = new Map(events.map(value => [value.event.id, value]));
    return { id: `${groupId}:${track.id}`, events, notes: notes.filter(note => note.trackId === track.id).map(note => ({ on: byId.get(note.onEventId)!, off: byId.get(note.offEventId)!, groupId, sourceId: note.id, partId: '', releaseVelocity:note.releaseVelocity })) };
  });
}
