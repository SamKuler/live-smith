import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import type { indexMusicXml } from '../../../score/index.js';
import { isInstrumentChangeElement } from '../../../score/instrument-change-read.js';
import { measureKey } from '../../../score/measure-timeline.js';
import type { ScoreSpacingAnchor } from './spacing-anchors.js';

export function omitUnchangedInstrumentClefs(index: ReturnType<typeof indexMusicXml>) {
  // A switch carries a complete setup for re-entry. Engrave a new clef only if its shape actually changes.
  const lastClefs = new Map<string, { clef: string; octaveChange: number }>();
  for (const { element, view } of index.declarations) {
    if (view.kind !== 'clef' || view.additional) continue;
    const staff = JSON.stringify([view.partId, view.staff]), prior = lastClefs.get(staff);
    if (!view.value || element.getAttribute('print-object') === 'no') lastClefs.delete(staff);
    else if (prior && prior.clef === view.value.clef && prior.octaveChange === view.value.octaveChange && isInstrumentChangeElement(element))
      element.parentNode!.removeChild(element);
    else lastClefs.set(staff, view.value);
  }
}

export function clefSpacingAnchors(index: ReturnType<typeof indexMusicXml>): ScoreSpacingAnchor[] {
  const measures = new Map(index.measures.map(measure => [measureKey(measure.partId, measure.measureIndex), measure]));
  return index.declarations.flatMap(({ element, view }) => {
    if (view.kind !== 'clef' || view.additional) return [];
    const offset = new Fraction(view.offset);
    return [{ measure: measures.get(measureKey(view.partId, view.measureIndex))!, staff: view.staff!, offset,
      carrier: element.parentNode as Element, after: offset }];
  });
}
