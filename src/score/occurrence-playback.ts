import { clipNumberFraction } from './clip-time.js';
import { rational } from './rhythm-time.js';
import type { ScoreClipSnapshot } from '../live/score-binding.js';
import type { ScoreProjectOccurrence } from './project.js';
import { ScoreError, type ScoreDocument, type ScoreOccurrenceWindow } from './types.js';

export interface OccurrencePlayback extends Partial<ScoreOccurrenceWindow> {
  /** Total time occupied in the project, including a repeated or silent tail. */
  playLength?: string;
  /** Where an older source's notated zero falls after a captured silent pickup. */
  sourcePadding?: string;
  /** Source-local entry for each visit after the first source window ends. */
  repeatFrom?: string;
}
function unsupported(): never {
  throw new ScoreError('invalid-edit', 'The Clip playback markers do not describe a supported forward source window.');
}
export function occurrencePlayback(start: unknown, end: unknown, length?: unknown, repeat?: unknown, padding?: unknown): OccurrencePlayback {
  if (start === undefined && end === undefined && length === undefined && repeat === undefined && padding === undefined) return {};
  if (typeof start !== 'string' || typeof end !== 'string') throw new ScoreError('invalid-edit', 'Enter both source window endpoints, or clear both.');
  const left = rational(start), right = rational(end);
  if (left.compare(0) < 0 || right.compare(left) <= 0) throw new ScoreError('invalid-edit', 'Choose a nonnegative source start and a later source end.');
  if (padding !== undefined && typeof padding !== 'string') unsupported();
  const inset = typeof padding === 'string' ? rational(padding) : undefined;
  if (inset && inset.compare(0) < 0) unsupported();
  const bounds = { sourceStart: left.toFraction(), sourceEnd: right.toFraction(), ...(inset && !inset.equals(0) ? {sourcePadding:inset.toFraction()} : {}) };
  if (length === undefined && repeat === undefined) return bounds;
  if (typeof length !== 'string') unsupported();
  const duration = rational(length), first = right.sub(left);
  if (duration.compare(first) < 0) unsupported();
  if (duration.equals(first) && repeat === undefined) return bounds;
  if (repeat === undefined) return { ...bounds, playLength: duration.toFraction() };
  if (typeof repeat !== 'string' || duration.compare(first) <= 0) unsupported();
  const restart = rational(repeat);
  if (restart.compare(0) < 0 || restart.compare(right) >= 0) unsupported();
  const repeats = duration.sub(first).div(right.sub(restart)).ceil();
  if (repeats.compare(1023) > 0) throw new ScoreError('invalid-edit', 'A score occurrence supports up to 1024 playback visits.');
  return { ...bounds, playLength: duration.toFraction(), repeatFrom: restart.toFraction() };
}

export function capturedOccurrencePlayback(snapshot: ScoreClipSnapshot, document: ScoreDocument, groupId: string): OccurrencePlayback {
  const group = document.version === 1 ? undefined : document.groups.find(group => group.id === groupId);
  const origin = document.version === 1 ? document.clipSource?.sourceOrigin : group?.kind === 'clip' ? group.sourceOrigin : undefined;
  if (!origin) unsupported();
  const offset = rational(origin), start = clipNumberFraction(snapshot.startMarker).sub(offset);
  const end = clipNumberFraction(snapshot.looping ? snapshot.loopEnd : snapshot.endMarker).sub(offset);
  const first = end.sub(start);
  if (first.compare(0) <= 0) unsupported();
  const length = snapshot.location.kind === 'session' ? first : clipNumberFraction(snapshot.endTime).sub(clipNumberFraction(snapshot.startTime));
  if (length.compare(0) <= 0) unsupported();
  const repeats = snapshot.looping && length.compare(first) > 0;
  const restart = repeats ? clipNumberFraction(snapshot.loopStart).sub(offset) : undefined;
  const earliest = restart && restart.compare(start) < 0 ? restart : start;
  const padding = earliest.compare(0) < 0 ? earliest.neg() : rational('0');
  const stop = length.compare(first) < 0 ? start.add(length) : end;
  return occurrencePlayback(start.add(padding).toFraction(), stop.add(padding).toFraction(), length.toFraction(),
    restart?.add(padding).toFraction(), padding.toFraction());
}

/** Visit keys are internal. Stored occurrence IDs contain no colon; all visits keep the owner's staff. */
export function* occurrenceVisits(occurrences: readonly ScoreProjectOccurrence[]): Generator<ScoreProjectOccurrence & { persistentId:string }> {
  for (const occurrence of occurrences) {
    if (occurrence.repeatFrom === undefined) { yield {...occurrence, persistentId:occurrence.id}; continue; }
    const { playLength, repeatFrom, ...first } = occurrence;
    const start = rational(first.sourceStart!), end = rational(first.sourceEnd!);
    const restart = rational(repeatFrom), period = end.sub(restart), duration = rational(playLength!);
    const at = rational(first.at ?? '0'), laneId = first.laneId ?? first.id;
    // Direct editor construction and portable snapshot admission share the same expansion bound.
    occurrencePlayback(first.sourceStart, first.sourceEnd, playLength, repeatFrom, first.sourcePadding);
    yield {...first, persistentId:first.id};
    let elapsed = end.sub(start), visit = 1;
    while (elapsed.compare(duration) < 0) {
      const remaining = duration.sub(elapsed), span = remaining.compare(period) < 0 ? remaining : period;
      yield { persistentId:first.id, id: first.id + ':' + visit++, laneId, sourceId: first.sourceId, at: at.add(elapsed).toFraction(),
        sourceStart: restart.toFraction(), sourceEnd: restart.add(span).toFraction(), ...(first.sourcePadding ? {sourcePadding:first.sourcePadding} : {}) };
      elapsed = elapsed.add(span);
    }
  }
}

export function visitSourceWindow(occurrence: ScoreProjectOccurrence) {
  if (occurrence.sourceStart === undefined) return;
  const padding = rational(occurrence.sourcePadding ?? '0');
  return { start:rational(occurrence.sourceStart).sub(padding), end:rational(occurrence.sourceEnd!).sub(padding) };
}
