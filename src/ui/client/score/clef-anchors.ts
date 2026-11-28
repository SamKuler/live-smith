import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import type { indexMusicXml } from '../../../score/index.js';
import { measureKey } from '../../../score/measure-timeline.js';
import type { ScoreSpacingAnchor } from './spacing-anchors.js';

export function clefSpacingAnchors(index: ReturnType<typeof indexMusicXml>): ScoreSpacingAnchor[] {
  const measures = new Map(index.measures.map(measure => [measureKey(measure.partId, measure.measureIndex), measure]));
  return index.declarations.flatMap(({ element, view }) => {
    if (view.kind !== 'clef' || view.additional) return [];
    const offset = new Fraction(view.offset);
    return [{ measure: measures.get(measureKey(view.partId, view.measureIndex))!, staff: view.staff!, offset,
      carrier: element.parentNode as Element, after: offset }];
  });
}
