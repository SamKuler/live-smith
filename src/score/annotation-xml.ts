import { Decimal } from 'decimal.js';
import { randomUUID } from 'node:crypto';
import Fraction from 'fraction.js';
import type { Document, Element } from '@xmldom/xmldom';
import { child, childElements, childText, appendElement, replaceText, orderedChild, XML_NAMESPACE } from './xml.js';
import { indexMusicXml, contextAt, type IndexedScoreMeasure } from './index.js';
import { measureDivisions, normalizeMeasureDivisions, restoreInheritedDivisions } from './rhythm-xml.js';
import { decimalText, rational } from './rhythm-time.js';
import { performancePosition, sameDirectionPosition } from './annotation-time.js';
import { ScoreError } from './types.js';
import type { DirectionPosition, Placement } from './annotation-types.js';
export function numberText(value:number):string {
  return decimalText(new Fraction(new Decimal(value.toString()).toFixed()));
}
export function failAnnotation(message = 'Choose a valid annotation edit.'): never { throw new ScoreError('invalid-edit', message); }
export function annotationIds(document: Document): Set<string> {
  const ids = new Set<string>(), pending = [document.documentElement!];
  while (pending.length) {
    const node = pending.pop()!;
    const id = node.getAttribute('id');
    if (id)
      ids.add(id);
    const xmlId = node.getAttributeNS(XML_NAMESPACE, 'id');
    if (xmlId) ids.add(xmlId);
    pending.push(...childElements(node));
  }
  return ids;
}
export function newAnnotationId(document: Document, ids = annotationIds(document)): string {
  let id: string;
  do {
    id = `ls-annotation-${randomUUID()}`;
  } while (ids.has(id));
  ids.add(id); return id;
}
export function identify(element: Element, ids?: Set<string>): Element { element.setAttribute('id', newAnnotationId(element.ownerDocument!, ids)); return element; }
export { replaceText, orderedChild } from './xml.js';
export const directionOrder = ['direction-type', 'offset', 'footnote', 'level', 'voice', 'staff', 'sound', 'listening'];
export const harmonyOrder = ['root', 'numeral', 'function', 'kind', 'inversion', 'bass', 'degree', 'frame', 'offset', 'footnote', 'level', 'staff'];
export function setPlacement(element: Element, value: Placement | null): void { if (value === null)
  element.removeAttribute('placement');
else
  element.setAttribute('placement', value); }
export function disposable(element: Element): boolean {
  for (let i = 0; i < element.attributes.length; i++)
    if (element.attributes.item(i)!.name !== 'id')
      return false;
  for (let node = element.firstChild; node; node = node.nextSibling)
    if (node.nodeType !== 3 || node.nodeValue?.trim())
      return false;
  return true;
}
export function removeAnnotationElement(element: Element): void {
  const parent = element.parentNode as Element | null;
  if (!parent)
    return;
  parent.removeChild(element);
  if (parent.localName === 'direction-type') {
    const direction = parent.parentNode as Element;
    const standard = childElements(parent).filter(node => node.namespaceURI === parent.namespaceURI);
    if (!standard.length) {
      if (disposable(parent))
        direction.removeChild(parent);
      else
        identify(appendElement(parent, 'words', ''));
    }
    if (!childElements(direction, 'direction-type').length) {
      const scopeOnly = Array.from(direction.attributes).every(a=>['id','placement'].includes(a.name)) && Array.from(direction.childNodes).every(n=>{
        if(n.nodeType===3) return !n.nodeValue?.trim();
        if(n.nodeType!==1 || n.namespaceURI!==direction.namespaceURI) return false;
        const e=n as Element;
        return ['voice','staff','offset'].includes(e.localName!) && Array.from(e.attributes).every(a=>e.localName==='offset' && a.name==='sound') && Array.from(e.childNodes).every(text=>text.nodeType===3);
      });
      if (scopeOnly)
        direction.parentNode?.removeChild(direction);
      else
        identify(appendElement(orderedChild(direction, 'direction-type', directionOrder), 'words', ''));
    }
  }
  else if (parent.parentNode && ['notations', 'articulations', 'ornaments', 'technical'].includes(parent.localName!) && disposable(parent)) {
    const container = parent.parentNode as Element;
    container.removeChild(parent);
    if (container.localName === 'notations' && disposable(container))
      container.parentNode!.removeChild(container);
  }
}
export function targetPosition(document: Document, position: DirectionPosition): {
  measure: IndexedScoreMeasure;
  offset: Fraction;
} {
  const index = indexMusicXml(document), measure = index.measures.find(value => value.partId === position.partId && value.measureIndex === position.measureIndex);
  if (!measure)
    failAnnotation('Choose an existing measure for the annotation.');
  const offset = rational(position.offset);
  if (offset.compare(0) < 0 || offset.compare(measure.span) > 0)
    failAnnotation('Choose an annotation position within the measure.');
  if (position.staff !== null && (!Number.isSafeInteger(position.staff) || position.staff < 1 || position.staff > contextAt(measure, offset, position.staff).staffCount))
    failAnnotation('Choose an existing staff for the annotation.');
  if (position.voice !== null && !position.voice.trim())
    failAnnotation();
  return { measure, offset };
}
function normalize(document: Document, position: DirectionPosition, times: Fraction[]): IndexedScoreMeasure {
  let { measure } = targetPosition(document, position);
  const divisions = measureDivisions(measure, times);
  if (measure.entries.some(entry => !entry.divisions.equals(divisions)) || !measure.divisions.equals(divisions)) {
    const next = indexMusicXml(document).measures.find(value => value.partId === measure.partId && value.measureIndex === measure.measureIndex + 1);
    normalizeMeasureDivisions(measure, divisions);
    if (next)
      restoreInheritedDivisions(next);
    measure = targetPosition(document, position).measure;
  }
  return measure;
}
function writeScope(element: Element, position: DirectionPosition): void {
  for (const name of ['voice', 'staff'] as const) {
    if (element.localName === 'harmony' && name === 'voice')
      continue;
    const value = position[name], existing = child(element, name);
    if (value === null) {
      if (existing)
        element.removeChild(existing);
    }
    else
      replaceText(orderedChild(element, name, element.localName === 'direction' ? directionOrder : harmonyOrder), String(value));
  }
}
/** Position changes preserve the XML anchor whenever the owning measure remains the same. */
export function moveTimedElement(document: Document, element: Element, position: DirectionPosition): void {
  const priorSound = child(element, 'offset')?.getAttribute('sound');
  const initial = indexMusicXml(document), old = initial.measures.find(value => value.element === element.parentNode);
  const anchor = old?.entries.find(value => value.node === element);
  const existingView = element.localName === 'direction' ? initial.annotations.directions.find(value => value.element === element)?.view : initial.annotations.annotations.find(value => value.element === element)?.view;
  if (existingView && sameDirectionPosition(existingView.position,position))
    return;
  const timed = element.localName === 'direction' ? ['sound', 'listening'].flatMap(name => {
    const node = child(element, name);
    return node && anchor && old ? [{ node, at: performancePosition(node, old.start.add(anchor.before), anchor.divisions, element) }] : [];
  }) : [];
  if (timed.length && old && (position.partId !== old.partId || position.measureIndex !== old.measureIndex))
    failAnnotation('Playback and listening directions retain their owning measure.');
  const oldStaff = childText(element, 'staff') ?? null;
  if (child(element, 'sound')?.hasAttribute('dynamics') && String(position.staff) !== String(oldStaff))
    failAnnotation('A sounding dynamic retains its staff scope.');
  const offset = rational(position.offset), measure = normalize(document, position, [offset, ...timed.map(value => value.at.sub(old!.start))]);
  let before: Fraction, divisions: Fraction;
  const current = measure.entries.find(value => value.node === element);
  if (current) {
    before = current.before;
    divisions = current.divisions;
  }
  else {
    // Insert beside the nearest existing stream anchor; no note cursor movement is introduced.
    const candidates = measure.entries.filter(value => value.node !== element && value.node.nodeType === 1 && (value.node as Element).localName !== 'attributes');
    const selected = candidates.reduce<typeof candidates[number] | undefined>((best, value) => !best || value.before.sub(offset).abs().compare(best.before.sub(offset).abs()) < 0 ? value : best, undefined);
    before = selected?.before ?? measure.entries.at(-1)?.after ?? new Fraction(0);
    divisions = selected?.divisions ?? measure.entries.at(-1)?.divisions ?? measure.divisions;
    measure.element.insertBefore(element, selected?.node ?? null);
  }
  const visual = orderedChild(element, 'offset', element.localName === 'direction' ? directionOrder : harmonyOrder);
  replaceText(visual, decimalText(offset.sub(before).mul(divisions)));
  if (element.localName === 'direction')
    visual.setAttribute('sound', priorSound === 'yes' ? 'yes' : 'no');
  for (const value of timed) {
    const soundOffset = child(value.node, 'offset') ?? appendElement(value.node, 'offset');
    replaceText(soundOffset, decimalText(value.at.sub(measure.start).sub(before).mul(divisions)));
  }
  writeScope(element, position);
}
export function createDirection(document: Document, position: DirectionPosition, place: Placement | null): Element {
  const element = document.createElement('direction');
  identify(element);
  setPlacement(element, place);
  // A direction-type is required while the shared index determines its timing.
  appendElement(appendElement(element, 'direction-type'), 'words', '');
  moveTimedElement(document, element, position);
  const type = child(element, 'direction-type')!;
  type.removeChild(type.firstChild!);
  return element;
}
