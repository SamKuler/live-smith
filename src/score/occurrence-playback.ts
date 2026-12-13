import type Fraction from 'fraction.js';
import { clipNumberFraction } from './clip-time.js';
import { rational } from './rhythm-time.js';
import type { ScoreClipSnapshot } from '../live/score-binding.js';
import type { ScoreProjectOccurrence } from './project.js';
import { ScoreError, type ScoreDocument, type ScoreOccurrenceWindow } from './types.js';

export interface OccurrencePlayback extends Partial<ScoreOccurrenceWindow> {
  /** Total time occupied in the project, including a repeated or silent tail. */
  playLength?: string;
  /** Source-local entry for each visit after the first source window ends. */
  repeatFrom?: string;
  /** Occurrence-relative endpoints of visits that retain the source's terminal controls. */
  naturalEnds?: string[];
}

export function projectBeat(value: string) {
  const beat = rational(value);
  if (beat.compare(0) < 0) throw new ScoreError('invalid-edit', 'Choose a project beat at or after zero.');
  return beat;
}

function unsupported(): never {
  throw new ScoreError('invalid-edit', 'The Clip playback markers do not describe a supported forward source window.');
}
export function occurrencePlayback(start: unknown, end: unknown, length?: unknown, repeat?: unknown, naturalEnds?: unknown): OccurrencePlayback {
  if (start === undefined && end === undefined && length === undefined && repeat === undefined && naturalEnds === undefined) return {};
  if (typeof start !== 'string' || typeof end !== 'string') throw new ScoreError('invalid-edit', 'Enter both source window endpoints, or clear both.');
  const left = rational(start), right = rational(end);
  if (left.compare(0) < 0 || right.compare(left) <= 0) throw new ScoreError('invalid-edit', 'Choose a nonnegative source start and a later source end.');
  const bounds: OccurrencePlayback = { sourceStart: left.toFraction(), sourceEnd: right.toFraction() };
  if (length === undefined && repeat === undefined && naturalEnds === undefined) return bounds;
  if (length !== undefined && typeof length !== 'string') unsupported();
  const first = right.sub(left), duration = length === undefined ? first : rational(length);
  if (duration.compare(first) < 0) unsupported();
  if (!duration.equals(first)) bounds.playLength = duration.toFraction();
  let period: Fraction | undefined;
  if (repeat !== undefined) {
    if (typeof repeat !== 'string' || !bounds.playLength) unsupported();
    const restart = rational(repeat);
    if (restart.compare(0) < 0 || restart.compare(right) >= 0) unsupported();
    period = right.sub(restart);
    const repeats = duration.sub(first).div(period).ceil();
    if (repeats.compare(1023) > 0) throw new ScoreError('invalid-edit', 'A score occurrence supports up to 1024 playback visits.');
    bounds.repeatFrom = restart.toFraction();
  }
  if (naturalEnds !== undefined) {
    if (!Array.isArray(naturalEnds) || !naturalEnds.length || naturalEnds.length > 1024 || (!period && bounds.playLength)) unsupported();
    let previous: Fraction | undefined;
    bounds.naturalEnds = [];
    for (const value of naturalEnds) {
      const at = rational(value);
      if (at.compare(first) < 0 || at.compare(duration) > 0 || (previous && at.compare(previous) <= 0)) unsupported();
      // The final visit may stop partway through a loop.
      if (period && !at.equals(duration) && !at.sub(first).divisible(period)) unsupported();
      bounds.naturalEnds.push(at.toFraction());
      previous = at;
    }
  }
  return bounds;
}

export function fullPlayback(duration: Fraction): OccurrencePlayback {
  const end = duration.toFraction();
  return { sourceStart: '0', sourceEnd: end, naturalEnds: [end] };
}

/** Project duration of an occurrence with explicit source bounds. */
export function span(window: OccurrencePlayback): Fraction {
  return window.playLength === undefined
    ? rational(window.sourceEnd!).sub(window.sourceStart!)
    : rational(window.playLength);
}

/** The first retained visit may start mid-loop. Later visits keep the original restart point. */
export function slicePlayback(window: OccurrencePlayback, offset: Fraction, duration: Fraction): OccurrencePlayback | undefined {
  const end = rational(window.sourceEnd!);
  let start = rational(window.sourceStart!).add(offset);
  if (start.compare(end) >= 0) {
    if (window.repeatFrom === undefined) return;
    const restart = rational(window.repeatFrom);
    start = restart.add(start.sub(end).mod(end.sub(restart)));
  }
  const naturalEnds = window.naturalEnds?.flatMap(value => {
    const local = rational(value).sub(offset);
    return local.compare(0) > 0 && local.compare(duration) <= 0 ? [local.toFraction()] : [];
  });
  const stop = start.add(duration), markers = naturalEnds?.length ? naturalEnds : undefined;
  return stop.compare(end) <= 0
    ? occurrencePlayback(start.toFraction(), stop.toFraction(), undefined, undefined, markers)
    : occurrencePlayback(start.toFraction(), window.sourceEnd, duration.toFraction(), window.repeatFrom, markers);
}

/** Join only when a single window can replay both source paths, including any final silence. */
export function joinPlayback(before: ScoreProjectOccurrence, after: ScoreProjectOccurrence, sourceEnd?: Fraction): OccurrencePlayback | undefined {
  if (before.sourceId !== after.sourceId || (before.laneId ?? before.id) !== (after.laneId ?? after.id) ||
      (before.playLength !== undefined && before.repeatFrom === undefined)) return;
  const full = sourceEnd && sourceEnd.compare(0) > 0 ? fullPlayback(sourceEnd) : undefined;
  const left = before.sourceStart === undefined ? full : before;
  const right = after.sourceStart === undefined ? full : after;
  if (left?.sourceEnd === undefined || right?.sourceStart === undefined) return;
  try {
    const first = span(left);
    if (!rational(before.at ?? '0').add(first).equals(after.at ?? '0')) return;
    const seam = rational(left.sourceEnd).compare(right.sourceStart);
    if (seam < 0) return;
    const second = span(right), length = first.add(second).toFraction();
    const ends = [...left.naturalEnds ?? [], ...right.naturalEnds?.map(value => first.add(value).toFraction()) ?? []];
    const markers = ends.length ? ends : undefined;
    if (left.repeatFrom === undefined && seam === 0)
      return occurrencePlayback(left.sourceStart, right.sourceEnd, length, right.repeatFrom, markers);
    // Once the first visit wraps, every subsequent visit must follow that same loop.
    const joined = occurrencePlayback(left.sourceStart, left.sourceEnd, length, left.repeatFrom ?? right.sourceStart, markers);
    const suffix = slicePlayback(joined, first, second);
    if (suffix?.sourceStart === right.sourceStart && suffix.sourceEnd === right.sourceEnd &&
        suffix.repeatFrom === right.repeatFrom && suffix.playLength === right.playLength) return joined;
  } catch (error) {
    if (!(error instanceof ScoreError) || error.code !== 'invalid-edit') throw error;
  }
}

export function capturedOccurrencePlayback(snapshot: ScoreClipSnapshot, document: ScoreDocument, groupId: string): OccurrencePlayback {
  const group = document.groups.find(group => group.id === groupId);
  if (group?.kind !== 'clip') unsupported();
  const offset = rational(group.sourceOrigin), start = clipNumberFraction(snapshot.startMarker).sub(offset);
  const end = clipNumberFraction(snapshot.looping ? snapshot.loopEnd : snapshot.endMarker).sub(offset);
  const first = end.sub(start);
  if (first.compare(0) <= 0) unsupported();
  const length = snapshot.location.kind === 'session' ? first : clipNumberFraction(snapshot.endTime).sub(clipNumberFraction(snapshot.startTime));
  if (length.compare(0) <= 0) unsupported();
  const repeats = snapshot.looping && length.compare(first) > 0;
  const restart = repeats ? clipNumberFraction(snapshot.loopStart).sub(offset) : undefined;
  const stop = length.compare(first) < 0 ? start.add(length) : end;
  return occurrencePlayback(start.toFraction(), stop.toFraction(), length.toFraction(), restart?.toFraction());
}

/** Visit keys are internal. Stored occurrence IDs contain no colon; all visits keep the owner's staff. */
export type OccurrenceVisit = ScoreProjectOccurrence & {persistentId:string;visit:number;naturalEnd?:true;playbackId?:string};
export function* occurrenceVisits(occurrences: readonly ScoreProjectOccurrence[]): Generator<OccurrenceVisit> {
  for (const occurrence of occurrences) {
    const { naturalEnds, playbackIds, ...item } = occurrence;
    const firstId = playbackIds?.[0];
    if (item.repeatFrom === undefined) {
      yield {...item, persistentId:item.id, visit:0, ...(firstId && {playbackId:firstId}), ...(naturalEnds && {naturalEnd:true})};
      continue;
    }
    const { playLength, repeatFrom, ...first } = item;
    const start = rational(first.sourceStart!), end = rational(first.sourceEnd!);
    const restart = rational(repeatFrom), period = end.sub(restart), duration = rational(playLength!);
    const at = rational(first.at ?? '0'), laneId = first.laneId ?? first.id;
    // Direct editor construction and portable snapshot admission share the same expansion bound.
    const normalized = occurrencePlayback(first.sourceStart, first.sourceEnd, playLength, repeatFrom, naturalEnds);
    const ends = normalized.naturalEnds && new Set(normalized.naturalEnds);
    let elapsed = end.sub(start), visit = 1;
    yield {...first, persistentId:first.id, visit:0, ...(firstId && {playbackId:firstId}), ...(ends?.has(elapsed.toFraction()) && {naturalEnd:true})};
    while (elapsed.compare(duration) < 0) {
      const remaining = duration.sub(elapsed), span = remaining.compare(period) < 0 ? remaining : period;
      const next = elapsed.add(span), playbackId = playbackIds?.[visit];
      yield { ...first, persistentId:first.id, visit, id: first.id + ':' + visit, laneId, at: at.add(elapsed).toFraction(),
        sourceStart: restart.toFraction(), sourceEnd: restart.add(span).toFraction(),
        ...(playbackId && {playbackId}), ...(ends?.has(next.toFraction()) && {naturalEnd:true}) };
      elapsed = next; visit++;
    }
  }
}

/** A cut through a visit leaves its published attack on the left. The continuation shares that attack. */
export function splitPlaybackIds(item: ScoreProjectOccurrence, offset: Fraction): { left?: (string | null)[]; right?: (string | null)[] } {
  if (!item.playbackIds) return {};
  const cut = rational(item.at ?? '0').add(offset);
  let count = 0, onEntry = false;
  for (const visit of occurrenceVisits([item])) {
    const side = rational(visit.at ?? '0').compare(cut);
    if (side >= 0) { onEntry = side === 0; break; }
    count++;
  }
  const left = item.playbackIds.slice(0, count), right = item.playbackIds.slice(count);
  if (!onEntry) right.unshift(null);
  return { ...(left.some(Boolean) && { left }), ...(right.some(Boolean) && { right }) };
}

/** Match attacks on the project clock. A seam inside a continuous visit creates no new attack. */
export function joinedPlaybackIds(first: ScoreProjectOccurrence, second: ScoreProjectOccurrence, bounds: OccurrencePlayback): (string | null)[] | undefined {
  const siblings = first.continuityId !== undefined && first.continuityId === second.continuityId;
  if (!first.playbackIds && !second.playbackIds && (siblings || !bounds.repeatFrom)) return;
  const ids = new Map<string, string>();
  for (const visit of occurrenceVisits([first, second])) {
    const id = visit.playbackId ?? (!siblings && visit.persistentId === second.id ? visit.id : undefined);
    if (id) ids.set(visit.at ?? '0', id);
  }
  const joined = { ...bounds, id: first.id, sourceId: first.sourceId, at: first.at ?? '0' };
  const result = Array.from(occurrenceVisits([joined]), visit => ids.get(visit.at ?? '0') ?? null);
  return result.some(Boolean) ? result : undefined;
}

export function visitSourceWindow(occurrence: ScoreProjectOccurrence) {
  if (occurrence.sourceStart === undefined) return;
  return { start:rational(occurrence.sourceStart), end:rational(occurrence.sourceEnd!) };
}
