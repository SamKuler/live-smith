import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import Fraction from 'fraction.js';
import { roundTick } from './rhythm-time.js';
import { writeMidi, type MidiEvent } from 'midi-file';
import { MAX_MIDI_ATTACHMENT_BYTES } from '../attachments/contracts.js';
import { MAX_STANDARD_MIDI_EVENTS, parseStandardMidiWithEvents, type RawStandardMidiEvent } from '../attachments/midi.js';
import { throwIfAborted } from '../runtime/host.js';
import { UiMessageError, uiMessage, type UiMessageDescriptor } from '../i18n/ui-message.js';

interface EventPosition { id: string; tick: number }
export type MidiPerformanceEvent = EventPosition & (
  | { kind: 'channel'; status: number; data: number[]; notePort?: number }
  | { kind: 'meta'; metaType: number; dataBase64: string }
  | { kind: 'sysex'; status: 0xf0 | 0xf7; dataBase64: string }
);
export interface MidiPerformanceTrack { id: string; events: MidiPerformanceEvent[] }
/** Event array order resolves equal ticks; IDs remain stable when events move. */
export interface MidiPerformanceState {
  version: 2;
  format: 0 | 1;
  ticksPerQuarterNote: number;
  nextNoteId: number;
  tracks: MidiPerformanceTrack[];
}
export interface MidiPerformanceNote {
  id: string;
  trackId: string;
  onEventId: string;
  offEventId: string;
  channel: number;
  port: number;
  pitch: number;
  startTick: number;
  endTick: number;
  velocity: number;
  /** Effective release velocity; a zero-velocity Note On retains its raw encoding in the event. */
  releaseVelocity: number;
}
export type MidiPerformanceEdit =
  | { type: 'update-note'; id: string; pitch?: number; startTick?: number; endTick?: number;
      velocity?: number; port?: number; releaseVelocity?: number; noteOffEncoding?: 'note-on-zero' | 'note-off'; channel?: number; trackId?: string }
  | { type: 'insert-note'; trackId: string; pitch: number; startTick: number; endTick: number;
      velocity: number; channel: number; port?: number; releaseVelocity?: number; noteOffEncoding?: 'note-off' | 'note-on-zero' }
  | { type: 'delete-note'; id: string };

export class MidiPerformanceError extends UiMessageError {
  constructor(message: string | UiMessageDescriptor) { super(typeof message === 'string' ? uiMessage(message) : message); this.name = 'MidiPerformanceError'; }
}
const MAX_NOTES = 4096;
const MAX_BEATS = 100_000;
const isEnd = (event: MidiPerformanceEvent) => event.kind === 'meta' && event.metaType === 0x2f;
export const isMidiNoteOn = (event: MidiPerformanceEvent): boolean =>
  event.kind === 'channel' && (event.status & 0xf0) === 0x90 && event.data[1]! > 0;
const isOff = (event: MidiPerformanceEvent): boolean =>
  event.kind === 'channel' && ((event.status & 0xf0) === 0x80 || (event.status & 0xf0) === 0x90 && event.data[1] === 0);

export function midiPortPrefix(event: MidiPerformanceEvent): number | undefined {
  if (event.kind === 'meta' && event.metaType === 0x21) return Buffer.from(event.dataBase64, 'base64')[0];
}

/** The target route follows original controls, including every prefix at the onset tick. */
export function midiTrackPortAt(events: readonly MidiPerformanceEvent[], tick: number): number {
  let port = 0;
  for (const event of events) {
    if (event.tick > tick) break;
    port = midiPortPrefix(event) ?? port;
  }
  return port;
}

export const isMidiKeyPressure = (event: MidiPerformanceEvent) => event.kind === 'channel' && (event.status & 0xf0) === 0xa0;

/** Endpoint overrides affect only that event; the original control timeline continues unchanged. */
export function eventPorts(events: readonly MidiPerformanceEvent[]): Map<string, number> {
  let port = 0;
  return new Map(events.map(event => {
    port = midiPortPrefix(event) ?? port;
    return [event.id, event.kind === 'channel' ? event.notePort ?? port : port];
  }));
}

export function carriesChannelAssociation(event: MidiPerformanceEvent): boolean {
  return event.kind === 'sysex' || event.kind === 'meta' && ![0x20,0x21,0x2f,0x51,0x54,0x58].includes(event.metaType);
}

/** Materialize one ordered output stream; temporary routes end with the event that consumes them. */
export function materializeMidiPorts(values: readonly { event: MidiPerformanceEvent; port: number }[]): MidiPerformanceEvent[] {
  const events: MidiPerformanceEvent[] = [];
  let originalPort = 0, sentPort = 0;
  const route = (port: number, tick: number) => {
    if (sentPort === port) return;
    events.push({ id: `port-${randomUUID()}`, tick, kind: 'meta', metaType: 0x21, dataBase64: Buffer.from([port]).toString('base64') });
    sentPort = port;
  };
  for (const { event, port } of values) {
    if (event.kind === 'meta' && event.metaType === 0x21) {
      originalPort = Buffer.from(event.dataBase64, 'base64')[0]!;
      sentPort = originalPort;
    } else route(event.kind === 'channel' || carriesChannelAssociation(event) || event.kind === 'meta' && event.metaType === 0x20 ? port : originalPort, event.tick);
    if (event.kind === 'channel') {
      const { notePort: _notePort, ...raw } = event;
      events.push(raw);
    } else events.push(event);
    route(originalPort, event.tick);
  }
  return events;
}

function sourceEvent(trackIndex: number, event: RawStandardMidiEvent): MidiPerformanceEvent {
  const position = { id: `track-${trackIndex}-event-${event.index}`, tick: event.tick };
  if (event.kind === 'channel') return { ...position, kind: 'channel', status: event.status, data: [...event.data] };
  const dataBase64 = Buffer.from(event.data).toString('base64');
  return event.kind === 'meta' ? { ...position, kind: 'meta', metaType: event.metaType, dataBase64 }
    : { ...position, kind: 'sysex', status: event.status, dataBase64 };
}

export function parseMidiPerformance(bytes: Uint8Array, options: { signal?: AbortSignal } = {}): MidiPerformanceState {
  const parsed = parseStandardMidiWithEvents(bytes, { purpose: 'artifact', ...options });
  const state: MidiPerformanceState = {
    version: 2, format: parsed.midi.format as 0 | 1, ticksPerQuarterNote: parsed.midi.ticksPerQuarterNote, nextNoteId: 1,
    tracks: parsed.tracks.map((events, index) => ({ id: `track-${index}`, events: events.map(event => sourceEvent(index, event)) })),
  };
  if (parsed.midi.durationBeats > MAX_BEATS) throw new MidiPerformanceError('MIDI performance duration exceeds 100000 beats.');
  performanceNotes(state);
  throwIfAborted(options.signal);
  return state;
}

/** MIDI note-off messages pair FIFO within their source track, active MIDI port, channel and pitch. */
export function performanceNotes(state: MidiPerformanceState): MidiPerformanceNote[] {
  const notes: MidiPerformanceNote[] = [];
  for (const track of state.tracks) {
    const active = new Map<number, { events: (MidiPerformanceEvent & { kind: 'channel' })[]; head: number }>();
    const ports = eventPorts(track.events);
    for (const event of track.events) {
      if (event.kind !== 'channel' || !isMidiNoteOn(event) && !isOff(event)) continue;
      const port = ports.get(event.id)!;
      const channel = (event.status & 15) + 1, pitch = event.data[0]!;
      const key = port * 2048 + (channel - 1) * 128 + pitch;
      if (isMidiNoteOn(event)) {
        const queue = active.get(key) ?? { events: [], head: 0 };
        queue.events.push(event); active.set(key, queue);
      } else {
        const queue = active.get(key), on = queue?.events[queue.head++];
        // Unmatched source note-offs remain original events without creating notes.
        if (!on) continue;
        if (event.tick <= on.tick) throw new MidiPerformanceError('MIDI notes must have a positive duration.');
        notes.push({ id: on.id, trackId: track.id, onEventId: on.id, offEventId: event.id,
          channel, port, pitch, startTick: on.tick, endTick: event.tick, velocity: on.data[1]!,
          releaseVelocity: (event.status & 0xf0) === 0x90 ? 64 : event.data[1]! });
        if (queue!.head === queue!.events.length) active.delete(key);
      }
    }
    if (active.size) throw new MidiPerformanceError('MIDI performance contains notes without a matching note-off.');
  }
  return notes;
}

function integer(value: number, minimum: number, maximum: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new MidiPerformanceError(uiMessage('{label} must be an integer from {minimum} through {maximum}.', { label: uiMessage(label), minimum, maximum }));
  }
  return value;
}

/** The recording and its projected playback share the same positive integer tick interval. */
export function checkedNoteTicks(startTick:number,endTick:number,ppq:number) {
  const maxTick=MAX_BEATS*ppq;
  integer(startTick,0,maxTick-1,'Note start tick');
  integer(endTick,startTick+1,maxTick,'Note end tick');
  return {startTick,endTick};
}

/** Validate deserialized state before event identities enter an editing transaction. */
export function validateMidiPerformanceState(value: unknown): asserts value is MidiPerformanceState {
  function record(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new MidiPerformanceError('MIDI performance state requires an object.');
    return value as Record<string, unknown>;
  }
  function identity(value: unknown, known: Set<string>): void {
    if (typeof value !== 'string' || !value || known.has(value)) throw new MidiPerformanceError('MIDI track and event identities must be unique nonempty strings.');
    known.add(value);
  }
  const state = record(value);
  if (state.version !== 2 || state.format !== 0 && state.format !== 1) throw new MidiPerformanceError('Unsupported MIDI performance state version or format.');
  const ppq = integer(state.ticksPerQuarterNote as number, 1, 0x7fff, 'MIDI ticks per quarter note');
  integer(state.nextNoteId as number, 1, Number.MAX_SAFE_INTEGER, 'MIDI note identity counter');
  if (!Array.isArray(state.tracks) || state.tracks.length < 1 || state.tracks.length > 32 || state.format === 0 && state.tracks.length !== 1) {
    throw new MidiPerformanceError('MIDI performance requires supported tracks for its format.');
  }
  const trackIds = new Set<string>(), eventIds = new Set<string>();
  let eventCount = 0;
  for (const rawTrack of state.tracks) {
    const track = record(rawTrack); identity(track.id, trackIds);
    if (!Array.isArray(track.events)) throw new MidiPerformanceError('MIDI track events must be an array.');
    eventCount += track.events.length;
    if (eventCount > MAX_STANDARD_MIDI_EVENTS) throw new MidiPerformanceError('MIDI performance may contain at most 200000 events.');
    let previousTick = 0;
    for (const rawEvent of track.events) {
      const event = record(rawEvent); identity(event.id, eventIds);
      previousTick = integer(event.tick as number, previousTick, MAX_BEATS * ppq, 'MIDI event tick');
      if ('notePort' in event) {
        if (event.kind !== 'channel' || ![0x80, 0x90].includes((event.status as number) & 0xf0)) {
          throw new MidiPerformanceError('MIDI endpoint routing requires note events.');
        }
        integer(event.notePort as number, 0, 255, 'MIDI port');
      }
      if (event.kind === 'channel') {
        const status = integer(event.status as number, 0x80, 0xef, 'MIDI channel status');
        const length = (status & 0xf0) === 0xc0 || (status & 0xf0) === 0xd0 ? 1 : 2;
        if (!Array.isArray(event.data) || event.data.length !== length) throw new MidiPerformanceError('MIDI channel data has an invalid length.');
        for (const byte of event.data) integer(byte as number, 0, 127, 'MIDI data byte');
      } else {
        if (event.kind === 'meta') integer(event.metaType as number, 0, 127, 'MIDI meta type');
        else if (event.kind !== 'sysex' || event.status !== 0xf0 && event.status !== 0xf7) throw new MidiPerformanceError('Unsupported MIDI event kind or SysEx status.');
        if (typeof event.dataBase64 !== 'string' || Buffer.from(event.dataBase64, 'base64').toString('base64') !== event.dataBase64) {
          throw new MidiPerformanceError('MIDI event payload must be canonical base64.');
        }
      }
    }
  }
  // The file adapter owns meta payload rules, terminal events, note pairing and file limits.
  parseMidiPerformance(writeMidiPerformance(value as MidiPerformanceState));
  const pairs = new Set(performanceNotes(value as MidiPerformanceState).flatMap(note => [note.onEventId, note.offEventId]));
  if ((value as MidiPerformanceState).tracks.some(track => track.events.some(event => event.kind === 'channel' && event.notePort !== undefined && !pairs.has(event.id)))) {
    throw new MidiPerformanceError('MIDI endpoint routing requires paired note events.');
  }
}
function copyEvent(event: MidiPerformanceEvent): MidiPerformanceEvent {
  return event.kind === 'channel' ? { ...event, data: [...event.data] } : { ...event };
}
function insertEvent(events: MidiPerformanceEvent[], event: MidiPerformanceEvent, ports: ReadonlyMap<string, number>): void {
  let index = events.findIndex(peer => peer.tick > event.tick || peer.tick === event.tick && isEnd(peer));
  if (index < 0) index = events.length;
  if (event.kind === 'channel' && isOff(event)) {
    const retrigger = events.findIndex(peer => peer.kind === 'channel' && peer.tick === event.tick && isMidiNoteOn(peer)
      && (peer.status & 15) === (event.status & 15) && peer.data[0] === event.data[0] && ports.get(peer.id) === ports.get(event.id));
    if (retrigger >= 0) index = Math.min(index, retrigger);
  }
  events.splice(index, 0, event);
}
function orderTrack(track: MidiPerformanceTrack, relocated: ReadonlySet<string>, ports: ReadonlyMap<string, number>): void {
  const moved = track.events.filter(event => relocated.has(event.id));
  const original = track.events.filter(event => !relocated.has(event.id));
  original.sort((a, b) => a.tick - b.tick);
  moved.sort((a, b) => a.tick - b.tick);
  for (const event of moved) insertEvent(original, event, ports);
  const end = original.find(isEnd)!;
  end.tick = original.reduce((maximum, event) => Math.max(maximum, event.tick), end.tick);
  track.events = [...original.filter(event => event !== end), end];
}

/** A batch either preserves every surviving event pair's identity or throws without changing its input. */
export function applyMidiPerformanceEdits(state: MidiPerformanceState, edits: readonly MidiPerformanceEdit[]): MidiPerformanceState {
  return applyMidiPerformanceEditsWithResult(state, edits).state;
}

/** Inserted identities follow insert-command order and are available only after the whole batch validates. */
export function applyMidiPerformanceEditsWithResult(state: MidiPerformanceState, edits: readonly MidiPerformanceEdit[], timing?: {
  /** Entry pairs with structurally shifted endpoints; controls move ahead of the final note batch. */
  originalNotes: readonly MidiPerformanceNote[];
}): {
  state: MidiPerformanceState; insertedNoteIds: string[];
} {
  const insertedNoteIds: string[] = [];
  if (!edits.length && !timing) return { state, insertedNoteIds };
  const next: MidiPerformanceState = { ...state, tracks: state.tracks.map(track => ({ ...track, events: track.events.map(copyEvent) })) };
  const tracks = new Map(next.tracks.map(track => [track.id, track]));
  const eventIndex = new Map(next.tracks.flatMap(track => track.events.map(event => [event.id, event] as const)));
  const originalNotes = new Map((timing?.originalNotes ?? performanceNotes(state)).map(note => [note.id, note]));
  const pairs = new Map([...originalNotes.values()].map(note => {
    const on = eventIndex.get(note.onEventId)!, off = eventIndex.get(note.offEventId)!;
    return [note.id, { note: { ...note, startTick: on.tick, endTick: off.tick }, on, off }];
  }));
  const relocated = new Set<string>(), requestedPorts = new Map<string,number>();
  let changed = false;
  function trackFor(id: string): MidiPerformanceTrack {
    const track = tracks.get(id);
    if (!track) throw new MidiPerformanceError('The destination MIDI track is missing.');
    return track;
  }
  for (const edit of edits) {
    if (edit.type === 'insert-note') {
      const track = trackFor(edit.trackId);
      const {startTick,endTick}=checkedNoteTicks(edit.startTick,edit.endTick,state.ticksPerQuarterNote);
      const channel = integer(edit.channel, 1, 16, 'MIDI channel') - 1;
      const pitch = integer(edit.pitch, 0, 127, 'MIDI pitch');
      const velocity = integer(edit.velocity, 1, 127, 'MIDI velocity');
      const release = integer(edit.releaseVelocity ?? 64, 0, 127, 'MIDI release velocity');
      let id: string;
      do {
        integer(next.nextNoteId, 1, Number.MAX_SAFE_INTEGER - 1, 'MIDI note identity counter');
        id = `inserted-${next.nextNoteId++}`;
      } while (eventIndex.has(`${id}-on`) || eventIndex.has(`${id}-off`));
      const on: MidiPerformanceEvent = { id: `${id}-on`, tick: startTick, kind: 'channel', status: 0x90 | channel, data: [pitch, velocity] };
      const off: MidiPerformanceEvent = { id: `${id}-off`, tick: endTick, kind: 'channel', status: (edit.noteOffEncoding === 'note-on-zero' ? 0x90 : 0x80) | channel, data: [pitch, edit.noteOffEncoding === 'note-on-zero' ? 0 : release] };
      track.events.push(on, off); relocated.add(on.id); relocated.add(off.id);
      insertedNoteIds.push(on.id);
      if(edit.port!==undefined) requestedPorts.set(on.id,integer(edit.port,0,255,'MIDI port'));
      pairs.set(on.id, { note: { id: on.id, onEventId: on.id, offEventId: off.id, trackId: track.id,
        pitch, channel: channel + 1, port: 0, startTick, endTick, velocity, releaseVelocity: release }, on, off });
      changed = true; continue;
    }
    const pair = pairs.get(edit.id);
    if (!pair) throw new MidiPerformanceError('The selected MIDI note is missing.');
    const track = trackFor(pair.note.trackId);
    if (edit.type === 'delete-note') {
      track.events = track.events.filter(event => event.id !== pair.on.id && event.id !== pair.off.id);
      pairs.delete(edit.id); changed = true; continue;
    }
    const destination = trackFor(edit.trackId ?? track.id);
    if(edit.port!==undefined) {
      requestedPorts.set(edit.id,integer(edit.port,0,255,'MIDI port'));
      if(edit.port!==pair.note.port) changed=true;
    }
    const pitch = integer(edit.pitch ?? pair.note.pitch, 0, 127, 'MIDI pitch');
    const channel = integer(edit.channel ?? pair.note.channel, 1, 16, 'MIDI channel');
    const {startTick,endTick}=checkedNoteTicks(edit.startTick??pair.on.tick,edit.endTick??pair.off.tick,state.ticksPerQuarterNote);
    const velocity = integer(edit.velocity ?? pair.note.velocity, 1, 127, 'MIDI velocity');
    if (destination !== track) {
      track.events = track.events.filter(event => event.id !== pair.on.id && event.id !== pair.off.id);
      destination.events.push(pair.on, pair.off); relocated.add(pair.on.id); relocated.add(pair.off.id);
      pair.note = { ...pair.note, trackId: destination.id }; changed = true;
    }
    for (const [event, tick] of [[pair.on, startTick], [pair.off, endTick]] as const) {
      if (event.tick !== tick) { event.tick = tick; relocated.add(event.id); changed = true; }
      if (event.kind === 'channel') {
        if (event.data[0] !== pitch || (event.status & 15) !== channel - 1) changed = true;
        event.data[0] = pitch; event.status = (event.status & 0xf0) | channel - 1;
      }
    }
    if (pair.off.kind === 'channel' && (edit.releaseVelocity !== undefined || edit.noteOffEncoding !== undefined)) {
      const zero = edit.noteOffEncoding ? edit.noteOffEncoding === 'note-on-zero' : pair.off.status >> 4 === 9;
      const release = zero ? 0 : integer(edit.releaseVelocity ?? pair.note.releaseVelocity,0,127,'MIDI release velocity');
      const status = (zero ? 0x90 : 0x80) | (channel - 1);
      if (pair.off.status !== status || pair.off.data[1] !== release) changed = true;
      pair.off.status=status; pair.off.data[1]=release;
    }
    if (pair.on.kind === 'channel' && pair.on.data[1] !== velocity) { pair.on.data[1] = velocity; changed = true; }
    pair.note = { ...pair.note, pitch, channel, startTick, endTick, velocity };
  }
  if (!changed && !timing) return { state, insertedNoteIds };
  if (pairs.size > MAX_NOTES) throw new MidiPerformanceError('MIDI performance may contain at most 4096 notes.');
  if (next.tracks.reduce((count, track) => count + track.events.length, 0) > MAX_STANDARD_MIDI_EVENTS) {
    throw new MidiPerformanceError('MIDI performance may contain at most 200000 events.');
  }
  const ports = new Map(state.tracks.flatMap(track => [...eventPorts(track.events)]));
  const prefixes = new Map(next.tracks.map(track => [track.id, track.events.filter(event => event.kind === 'meta' && event.metaType === 0x21)]));
  if (timing) relocated.clear();
  for (const { note, on, off } of pairs.values()) {
    const original = originalNotes.get(note.id);
    const port = requestedPorts.get(note.id) ?? (!original || original.trackId !== note.trackId || original.startTick !== note.startTick
      ? midiTrackPortAt(prefixes.get(note.trackId)!, note.startTick) : original.port);
    ports.set(on.id, port); ports.set(off.id, port);
    if (timing) {
      if (!original || original.trackId !== note.trackId || original.startTick !== note.startTick) relocated.add(on.id);
      if (!original || original.trackId !== note.trackId || original.endTick !== note.endTick) relocated.add(off.id);
    }
  }
  for (const track of next.tracks) {
    orderTrack(track, relocated, ports);
    let originalPort = 0;
    for (const event of track.events) {
      if (event.kind === 'meta' && event.metaType === 0x21) originalPort = Buffer.from(event.dataBase64, 'base64')[0]!;
      if (event.kind !== 'channel' || !isMidiNoteOn(event) && !isOff(event)) continue;
      const port = ports.get(event.id)!;
      if (port === originalPort) delete event.notePort;
      else event.notePort = port;
    }
  }
  const actual = performanceNotes(next);
  if (actual.length !== pairs.size || actual.some(note => pairs.get(note.id)?.off.id !== note.offEventId)) {
    throw new MidiPerformanceError('This edit changes FIFO note-off pairing for overlapping notes. Separate their pitches, channels or tracks.');
  }
  return { state: next, insertedNoteIds };
}

/** Move non-note events once; the source transaction supplies the note endpoints before final validation. */
export function insertMidiPerformanceTime(state: MidiPerformanceState,effect: { boundaryBeat: string; durationBeats: string; endBeat?: string }, notes: readonly MidiPerformanceNote[]): MidiPerformanceState {
  const ppq=state.ticksPerQuarterNote,boundary=new Fraction(effect.boundaryBeat).mul(ppq),delta=roundTick(new Fraction(effect.durationBeats).mul(ppq));
  const paired=new Set(notes.flatMap(note=>[note.onEventId,note.offEventId]));
  const tracks=state.tracks.map(track=>{
    const initial: MidiPerformanceEvent[]=[];
    const events=track.events.map(original=>{
      const event=copyEvent(original);
      if(!paired.has(event.id)&&new Fraction(event.tick).compare(boundary)>=0)event.tick=Math.max(Number(boundary.ceil().valueOf()),event.tick+delta);
      if(isEnd(event)&&effect.endBeat!==undefined)event.tick=Math.max(event.tick,roundTick(new Fraction(effect.endBeat).mul(ppq)));
      if(delta>0&&boundary.equals(0)&&original.tick===0&&(original.kind==='meta'&&[0x51,0x58].includes(original.metaType)||original.kind==='channel'&&[0xb0,0xc0].includes(original.status&0xf0))) initial.push({...copyEvent(original),id:`initial-${randomUUID()}`});
      return event;
    });
    return {...track,events:[...initial,...events]};
  });
  return {...state,tracks};
}

function encodedEvent(event: MidiPerformanceEvent, deltaTime: number): MidiEvent {
  if (event.kind === 'meta') return { type: 'unknownMeta', meta: true, deltaTime,
    metatypeByte: event.metaType, data: Buffer.from(event.dataBase64, 'base64') };
  if (event.kind === 'sysex') return { type: event.status === 0xf0 ? 'sysEx' : 'endSysEx', deltaTime,
    data: Buffer.from(event.dataBase64, 'base64') };
  const channel = event.status & 15, first = event.data[0]!, second = event.data[1]!;
  switch (event.status & 0xf0) {
    case 0x80: return { type: 'noteOff', deltaTime, channel, noteNumber: first, velocity: second };
    case 0x90: return second === 0 ? { type: 'noteOff', deltaTime, channel, noteNumber: first, velocity: 0, byte9: true }
      : { type: 'noteOn', deltaTime, channel, noteNumber: first, velocity: second };
    case 0xa0: return { type: 'noteAftertouch', deltaTime, channel, noteNumber: first, amount: second };
    case 0xb0: return { type: 'controller', deltaTime, channel, controllerType: first, value: second };
    case 0xc0: return { type: 'programChange', deltaTime, channel, programNumber: first };
    case 0xd0: return { type: 'channelAftertouch', deltaTime, channel, amount: first };
    case 0xe0: return { type: 'pitchBend', deltaTime, channel, value: first + second * 128 - 8192 };
    default: throw new MidiPerformanceError('Unsupported MIDI channel event.');
  }
}

/** Original meta payloads use the writer's generic branch, including known meta event types. */
export function writeMidiPerformance(state: MidiPerformanceState, options: { signal?: AbortSignal } = {}): Uint8Array {
  throwIfAborted(options.signal);
  let eventCount = 0;
  const tracks = state.tracks.map(track => {
    const ports = eventPorts(track.events);
    const events = materializeMidiPorts(track.events.map(event => ({ event, port: ports.get(event.id)! })));
    eventCount += events.length;
    if (eventCount > MAX_STANDARD_MIDI_EVENTS) throw new MidiPerformanceError('MIDI performance may contain at most 200000 events.');
    let previous = 0;
    return events.map(event => {
      throwIfAborted(options.signal);
      const delta = integer(event.tick - previous, 0, 0x0fffffff, 'MIDI event delta');
      previous = event.tick;
      return encodedEvent(event, delta);
    });
  });
  const bytes = Uint8Array.from(writeMidi({ header: { format: state.format, numTracks: tracks.length,
    ticksPerBeat: state.ticksPerQuarterNote }, tracks }));
  if (bytes.byteLength > MAX_MIDI_ATTACHMENT_BYTES) throw new MidiPerformanceError('MIDI performance output exceeds 8 MiB.');
  throwIfAborted(options.signal);
  return bytes;
}
