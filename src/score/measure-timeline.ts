import Fraction from 'fraction.js';
import type { indexMusicXml } from './index.js';

/** The score-wide measure clock is the maximum span at each measure index. */
export function measureTimeline(index: ReturnType<typeof indexMusicXml>) {
  const count = Math.max(...index.view.parts.map(part => part.measures.length));
  const spans = Array.from({ length: count }, () => new Fraction(0));
  for (const measure of index.measures) if (measure.span.compare(spans[measure.measureIndex]!) > 0) spans[measure.measureIndex] = measure.span;
  const sourceStarts: Fraction[] = []; let cursor = new Fraction(0);
  for (const span of spans) { sourceStarts.push(cursor); cursor = cursor.add(span); }
  const measureMap = new Map(index.measures.map(measure => [JSON.stringify([measure.partId, measure.measureIndex]), measure]));
  return { spans, sourceStarts, measureMap };
}
