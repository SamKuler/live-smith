import { writeMidi, type MidiEvent } from 'midi-file';
import { MAX_MIDI_ATTACHMENT_BYTES } from '../attachments/contracts.js';
import { MAX_STANDARD_MIDI_EVENTS } from '../attachments/midi.js';
import { throwIfAborted, yieldToHost } from '../runtime/host.js';
import { clipNumberFraction, clipRational, clipExtent } from './clip-time.js';
import { midiTickGrid } from './midi-tick-grid.js';
import { ScoreError, type ClipScoreBacking, type ClipSourceNote } from './types.js';

function fail(message: string): never { throw new ScoreError('unsupported-musicxml', message); }
function velocity(value: number, attack: boolean): number {
  if (!Number.isFinite(value) || value < 0 || value > 127 || (attack && Math.round(value) < 1)) fail('Clip MIDI export requires velocities representable as 7-bit note values.');
  return Math.round(value);
}

export function clipNoteInterval(source: Pick<ClipSourceNote, 'startTime' | 'duration'>, origin: ReturnType<typeof clipRational>) {
  const start = clipNumberFraction(source.startTime).sub(origin);
  return {start, end:start.add(clipNumberFraction(source.duration))};
}

/** Rational source notes shared by score playback and the standalone Clip writer. */
export function orderedClipNotes(backing: Pick<ClipScoreBacking, 'sourceOrigin' | 'sources'>) {
  const origin = clipRational(backing.sourceOrigin);
  return backing.sources.filter(source => !source.muted).map((source, occurrence) => {
    return { source, occurrence, ...clipNoteInterval(source, origin) };
  }).sort((a, b) => a.start.compare(b.start) || a.end.compare(b.end) || a.occurrence - b.occurrence);
}

export function clipPlaybackNotes(backing: Pick<ClipScoreBacking, 'sourceOrigin' | 'sources'>) {
  return orderedClipNotes(backing).map(note => ({ ...note,
    velocity: velocity(note.source.velocity ?? 100, true), release: velocity(note.source.releaseVelocity ?? 64, false) }));
}

/** Export the saved performance with an explicit fixed origin and deterministic MIDI 1.0 conversion. */
export async function exportClipMidi(backing: ClipScoreBacking, signal?: AbortSignal): Promise<Uint8Array> {
  const notes = clipPlaybackNotes(backing);
  if (notes.length * 2 + 1 > MAX_STANDARD_MIDI_EVENTS) fail('MIDI performance may contain at most 200000 events.');
  let end = clipExtent(backing.sourceEnd ?? '0');
  for (const note of notes) if (note.end.compare(end) > 0) end = note.end;
  const { division, tick } = midiTickGrid(notes.flatMap(note => [note.start, note.end]), end);
  const events = notes.flatMap((note, order) => {
    const startTick = tick(note.start), endTick = tick(note.end);
    if (endTick <= startTick) fail('The MIDI tick grid collapses a positive note duration.');
    return [{ note, order, tick: startTick, at: note.start, attack: true }, { note, order, tick: endTick, at: note.end, attack: false }];
  }).sort((a, b) => a.tick - b.tick || Number(a.attack) - Number(b.attack) || a.at.compare(b.at) || a.order - b.order);
  const pending = new Map<number, typeof notes>(), track: MidiEvent[] = [];
  let previous = 0, work = 0;
  for (const value of events) {
    if (++work % 256 === 0) await yieldToHost(signal);
    const { source } = value.note, queue = pending.get(source.pitch) ?? [];
    if (value.attack) queue.push(value.note);
    else if (queue.shift() !== value.note) fail('MIDI cannot preserve the source identity of these overlapping same-pitch notes.');
    pending.set(source.pitch, queue);
    const deltaTime = value.tick - previous;
    if (deltaTime > 0x0fffffff) fail('MIDI export cannot represent this event delta.');
    track.push({ type: value.attack ? 'noteOn' : 'noteOff', deltaTime, channel: 0, noteNumber: source.pitch, velocity: value.attack ? value.note.velocity : value.note.release });
    previous = value.tick;
  }
  const tail = tick(end) - previous;
  if (tail > 0x0fffffff) fail('MIDI export cannot represent this event delta.');
  track.push({ type: 'endOfTrack', deltaTime: tail });
  throwIfAborted(signal);
  const bytes = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: division }, tracks: [track] }));
  if (bytes.byteLength > MAX_MIDI_ATTACHMENT_BYTES) fail('MIDI performance output exceeds 8 MiB.');
  return bytes;
}
