import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import type { indexMusicXml } from '../../../score/index.js';
import type { ScoreSpacingAnchor } from './spacing-anchors.js';

/** Harmony offsets are independent of the XML cursor after their carrier. */
export function harmonySpacingAnchors(index: ReturnType<typeof indexMusicXml>): ScoreSpacingAnchor[] {
  const measures = new Map(index.measures.map(measure => [measure.element, measure]));
  return index.annotations.annotations.flatMap(({ element, view }) => {
    if (view.kind !== 'harmony' || view.visible === false) return [];
    const measure = measures.get(element.parentNode as Element)!;
    const entry = measure.entries.find(entry => entry.node === element)!;
    return [{ measure, staff: view.position.staff ?? 1, offset: new Fraction(view.position.offset), carrier: element, after: entry.after }];
  });
}
