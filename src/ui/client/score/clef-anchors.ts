import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import type { indexMusicXml } from '../../../score/index.js';
import { isInstrumentChangeElement } from '../../../score/instrument-change-read.js';
import { placeDeclaration } from '../../../score/measure-declarations.js';
import { measureKey } from '../../../score/measure-timeline.js';
import { ensureInitialAttributes } from '../../../score/rhythm-xml.js';
import { appendElement } from '../../../score/xml.js';
import type { ScoreSpacingAnchor } from './spacing-anchors.js';

/** OSMD moves a staff's first barline key to bar one unless it already knows the opening key. */
export function addOpeningKeyDefaults(index: ReturnType<typeof indexMusicXml>) {
  for (const [i, measure] of index.measures.entries()) {
    const inherited = measure.contexts[0]!.keys;
    if (measure.measureIndex === 0 || inherited.has(0)) continue;
    const keys = measure.contexts.findLast(context => context.at.equals(0))!.keys;
    if (keys === inherited || !keys.size) continue;
    const opening = index.measures[i - measure.measureIndex]!;
    function addDefault(staff: number) {
      const attributes = ensureInitialAttributes(opening.element);
      const key = appendElement(attributes, 'key');
      if (staff) key.setAttribute('number', String(staff));
      appendElement(key, 'fifths', '0');
      placeDeclaration(attributes, key);
    }
    if (keys.has(0) && inherited.size) {
      const count = opening.contexts.findLast(context => context.at.equals(0))!.staffCount;
      for (let staff = 1; staff <= count; staff++) if (!inherited.has(staff)) addDefault(staff);
    } else if (keys.has(0)) addDefault(0);
    else for (const staff of keys.keys()) if (!inherited.has(staff)) addDefault(staff);
  }
}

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
