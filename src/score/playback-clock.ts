import Fraction from 'fraction.js';

/** Resolve each repeat occurrence onto the score-wide measure clock. */
export function* playbackClock(itinerary: readonly { index: number; pass: number }[], spans: readonly Fraction[]) {
  let cursor = new Fraction(0), previous = -1;
  for (const occurrence of itinerary) {
    yield { ...occurrence, cursor, previous };
    cursor = cursor.add(spans[occurrence.index]!); previous = occurrence.index;
  }
}

/** State before a nonsequential occurrence uses the last applicable map for each key. */
export function restoredPlaybackMaps<T extends { at: Fraction; key: string; pass?: number[] | undefined }>(maps: readonly T[], start: Fraction, pass: number): Map<string, T> {
  const restored = new Map<string, T>();
  for (const map of maps) if (map.at.compare(start) < 0 && (!map.pass || map.pass.includes(pass))) restored.set(map.key, map);
  return restored;
}
