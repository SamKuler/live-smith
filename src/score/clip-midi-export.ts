import { clipNumberFraction, clipRational } from './clip-time.js';
import { ScoreError, type ClipPerformanceGroup, type ClipSourceNote } from './types.js';

function fail(message: string): never { throw new ScoreError('unsupported-musicxml', message); }
function velocity(value: number, attack: boolean): number {
  if (!Number.isFinite(value) || value < 0 || value > 127 || (attack && Math.round(value) < 1)) fail('Clip MIDI export requires velocities representable as 7-bit note values.');
  return Math.round(value);
}

export function clipNoteInterval(source: Pick<ClipSourceNote, 'startTime' | 'duration'>, origin: ReturnType<typeof clipRational>) {
  const start = clipNumberFraction(source.startTime).sub(origin);
  return {start, end:start.add(clipNumberFraction(source.duration))};
}

/** Rational source notes in their recorded playback order. */
export function orderedClipNotes(backing: Pick<ClipPerformanceGroup, 'sourceOrigin' | 'sources'>) {
  const origin = clipRational(backing.sourceOrigin);
  return backing.sources.filter(source => !source.muted).map((source, occurrence) => {
    return { source, occurrence, ...clipNoteInterval(source, origin) };
  }).sort((a, b) => a.start.compare(b.start) || a.end.compare(b.end) || a.occurrence - b.occurrence);
}

export function clipPlaybackNotes(backing: Pick<ClipPerformanceGroup, 'sourceOrigin' | 'sources'>) {
  return orderedClipNotes(backing).map(note => ({ ...note,
    velocity: velocity(note.source.velocity ?? 100, true), release: velocity(note.source.releaseVelocity ?? 64, false) }));
}
