import Fraction from 'fraction.js';
import type { IndexedScoreNote, indexMusicXml } from './index.js';
import type { ScoreEventLane } from './types.js';

export interface OverwriteSpan { start: Fraction; end: Fraction }
export type OverwriteInterval = ScoreEventLane & OverwriteSpan;

/** Subtract spans sorted by onset, retaining exact uncovered intervals. */
export function survivingSpans(original: OverwriteSpan, cuts: readonly OverwriteSpan[]): OverwriteSpan[] {
  const kept: OverwriteSpan[] = [];
  let cursor = original.start;
  for (const cut of cuts) {
    if (cut.start.compare(original.end) >= 0) break;
    if (cut.end.compare(cursor) <= 0) continue;
    if (cut.start.compare(cursor) > 0) kept.push({ start: cursor, end: cut.start });
    cursor = cut.end;
    if (cursor.compare(original.end) >= 0) break;
  }
  if (cursor.compare(original.end) < 0) kept.push({ start: cursor, end: original.end });
  return kept;
}

function cutsByLane(cuts: readonly OverwriteInterval[]) {
  const laneKey = ({ partId, staff, voice }: ScoreEventLane) => JSON.stringify([partId, staff, voice]);
  const lanes = new Map<string, OverwriteSpan[]>();
  for (const cut of cuts) {
    const key = laneKey(cut), lane = lanes.get(key) ?? [];
    lane.push(cut);
    lanes.set(key, lane);
  }
  for (const lane of lanes.values()) lane.sort((a, b) => a.start.compare(b.start));

  return (lane: ScoreEventLane) => lanes.get(laneKey(lane));
}

export function coversOverwriteIntervals(cuts: readonly OverwriteInterval[], intervals: readonly OverwriteInterval[]) {
  const lookup = cutsByLane(cuts);
  return intervals.every(interval => {
    const lane = lookup(interval);
    return lane && !survivingSpans(interval, lane).length;
  });
}

export function inspectOverwriteIntervals(index: ReturnType<typeof indexMusicXml>, cuts: readonly OverwriteInterval[]) {
  const lookup = cutsByLane(cuts), clipped = new Map<IndexedScoreNote, OverwriteSpan[]>();
  for (const note of index.notes.values()) {
    const lane = lookup(note.view);
    if (!lane || note.view.grace) continue;
    const start = new Fraction(note.view.at), original = { start, end: start.add(note.view.duration) };
    const kept = survivingSpans(original, lane);
    if (kept.length !== 1 || !kept[0]!.start.equals(original.start) || !kept[0]!.end.equals(original.end))
      clipped.set(note, kept);
  }

  return clipped;
}
