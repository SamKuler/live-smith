import type { MidiFileSettings } from '../../attachments/midi-file-settings.js';
import type { ToolMidiSnapshot } from '../../tools/contracts.js';

export interface AuditionNote { pitch: number; channel: number; velocity: number; start: number; end: number }
export interface AuditionScore {
  notes: readonly AuditionNote[];
  duration: number;
  durationBeats: number;
  secondsAtBeat(beat: number): number;
  beatAtSeconds(seconds: number): number;
}
export const AUDITION_VOICE_LIMIT = 64;
export const AUDITION_RELEASE = .025;
export const AUDITION_DENSITY_ERROR = 'This MIDI is too dense to audition. Save or export it to play in Live.';

/** The host has already validated and quantized this snapshot against its SMF timing. */
export function createAuditionScore(output: ToolMidiSnapshot, timing?: MidiFileSettings): AuditionScore {
  const segments = [{ beat: 0, seconds: 0, secondsPerBeat: .5 }];
  for (const event of timing?.globalEvents ?? []) {
    if (event.type !== 'tempo') continue;
    const previous = segments[segments.length - 1]!;
    const beat = event.tick / timing!.ticksPerQuarterNote;
    const segment = { beat, seconds: previous.seconds + (beat - previous.beat) * previous.secondsPerBeat,
      secondsPerBeat: event.microsecondsPerQuarterNote / 1_000_000 };
    if (beat === previous.beat) segments[segments.length - 1] = segment;
    else segments.push(segment);
  }
  function segmentAt(value: number, field: 'beat' | 'seconds') {
    let low = 0, high = segments.length;
    while (low + 1 < high) { const middle = (low + high) >>> 1; if (segments[middle]![field] <= value) low = middle; else high = middle; }
    return segments[low]!;
  }
  const secondsAtBeat = (beat: number) => { const part = segmentAt(beat, 'beat'); return part.seconds + (beat - part.beat) * part.secondsPerBeat; };
  const beatAtSeconds = (seconds: number) => { const part = segmentAt(seconds, 'seconds'); return part.beat + (seconds - part.seconds) / part.secondsPerBeat; };
  const notes = output.tracks.flatMap(track => track.notes.filter(note => note.velocity > 0).map(note => ({
    channel: track.channel, pitch: note.pitch, velocity: note.velocity / 127,
    start: secondsAtBeat(note.startTime), end: secondsAtBeat(note.startTime + note.duration),
  }))).sort((a, b) => a.start - b.start);
  return { notes, duration: secondsAtBeat(output.durationBeats), durationBeats: output.durationBeats, secondsAtBeat, beatAtSeconds };
}

export function auditionNoteDuration(note: AuditionNote, speed: number): number {
  const duration = (note.end - note.start) / speed;
  return note.channel === 10 ? Math.min(duration, note.pitch === 46 || note.pitch >= 49 ? .25 : .12) : duration;
}

/** Include release tails and loop wrap in the actual simultaneous voice budget. */
export function assertAuditionCapacity(score: AuditionScore, speed: number, loop: boolean): void {
  if (!score.notes.length) return;
  const duration = score.duration / speed;
  const edges: { time: number; delta: number }[] = [];
  let baseline = 0;
  for (const note of score.notes) {
    const start = note.start / speed;
    const length = auditionNoteDuration(note, speed) + AUDITION_RELEASE;
    if (loop) {
      baseline += Math.floor(length / duration);
      const remaining = length % duration;
      edges.push({ time: start, delta: 1 }, { time: start + remaining, delta: -1 });
      if (start + remaining > duration) {
        baseline++;
        edges.push({ time: start + remaining - duration, delta: -1 });
      }
    } else edges.push({ time: start, delta: 1 }, { time: start + length, delta: -1 });
  }
  let active = baseline;
  if (active > AUDITION_VOICE_LIMIT) throw new Error(AUDITION_DENSITY_ERROR);
  edges.sort((a, b) => a.time - b.time || a.delta - b.delta);
  for (const edge of edges) {
    if (loop && edge.time >= duration) break;
    active += edge.delta;
    if (active > AUDITION_VOICE_LIMIT) throw new Error(AUDITION_DENSITY_ERROR);
  }
}
