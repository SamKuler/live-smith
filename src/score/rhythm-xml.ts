import Fraction from 'fraction.js';
import type { Element, Node } from '@xmldom/xmldom';
import type { IndexedScoreMeasure } from './index.js';
import { referenceMarkerPrefix } from './xml-bookmarks.js';
import { appendElement, child, childElements, directText, replaceText } from './xml.js';
import { decimalText } from './rhythm-time.js';
import { ScoreError } from './types.js';

interface TimeField { value: Fraction; write(value: string): void }
function timeFields(element: Element, units: Fraction): TimeField[] {
  const fields: TimeField[] = [];
  function walk(node: Element) {
    if (node.namespaceURI !== element.namespaceURI) return;
    const name = node.localName!, parent = node.parentNode?.localName;
    if (name === 'duration' && ['note', 'backup', 'forward', 'figured-bass'].includes(parent ?? '') || name === 'offset' && ['direction', 'harmony', 'sound', 'listening'].includes(parent ?? '')) {
      fields.push({ value: new Fraction(directText(node).trim()).div(units), write: value => replaceText(node,value) });
    }
    const fine = name === 'sound' ? node.getAttribute('fine')?.trim() : undefined;
    if (fine && /^\+?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(fine)) {
      fields.push({ value: new Fraction(fine).div(units), write: value => node.setAttribute('fine',value) });
    }
    const attributes = name === 'note' ? ['attack', 'release'] : name === 'grace' ? ['make-time']
      : name === 'slur' || name === 'tied' ? ['bezier-offset', 'bezier-offset2'] : name === 'release' && parent === 'bend' ? ['offset'] : [];
    for (const attribute of attributes) if (node.hasAttribute(attribute)) fields.push({ value: new Fraction(node.getAttribute(attribute)!).div(units), write: value => node.setAttribute(attribute, value) });
    for (const nested of childElements(node)) walk(nested);
  }
  walk(element); return fields;
}
export function rescaleTimedElement(element:Element,from:Fraction,to:Fraction):void {
  if(from.equals(to))return;
  for(const field of timeFields(element,from))field.write(decimalText(field.value.mul(to)));
}
function gcd(a: bigint, b: bigint): bigint { while (b) { const next = a % b; a = b; b = next; } return a; }
export function measureDivisions(measure: IndexedScoreMeasure, extra: readonly Fraction[]): Fraction {
  const fields = measure.entries.flatMap(entry => entry.node.nodeType === 1 && entry.node.namespaceURI === measure.element.namespaceURI ? timeFields(entry.node as Element, entry.divisions) : []);
  let common = 1n;
  for (const value of [...extra, measure.span, ...measure.entries.flatMap(entry => [entry.before, entry.after, new Fraction(1).div(entry.divisions)]), ...fields.map(field => field.value)]) {
    common = common / gcd(common, value.d) * value.d;
    if (common.toString().length > 128) throw new ScoreError('invalid-edit', 'The edit exceeds the exact rhythm arithmetic budget.');
  }
  return new Fraction(common);
}
export function normalizeMeasureDivisions(measure: IndexedScoreMeasure, divisions: Fraction): void {
  const fields = measure.entries.flatMap(entry => entry.node.nodeType === 1 && entry.node.namespaceURI === measure.element.namespaceURI ? timeFields(entry.node as Element, entry.divisions) : []);
  for (const field of fields) field.write(decimalText(field.value.mul(divisions)));
  for (const entry of measure.entries) if (entry.node.nodeType === 1) {
    const element = entry.node as Element;
    if (element.namespaceURI !== measure.element.namespaceURI) continue;
    if (element.localName === 'attributes') { const value = child(element, 'divisions'); if (value) replaceText(value,divisions.toFraction()); }
    const pending = [element];
    while (pending.length) {
      const node = pending.pop()!;
      if (node.namespaceURI !== element.namespaceURI) continue;
      if (['sound', 'barline'].includes(node.localName!) && node.hasAttribute('divisions')) node.setAttribute('divisions', divisions.toFraction());
      pending.push(...childElements(node));
    }
  }
  setInitialDivisions(measure.element, divisions);
}
/** A declaration after a cursor rewind cannot decode earlier elements in the XML stream. */
export function restoreInheritedDivisions(measure: IndexedScoreMeasure): void {
  for (const entry of measure.entries) {
    if (entry.node.nodeType !== 1) continue;
    const element = entry.node as Element;
    if (element.namespaceURI !== measure.element.namespaceURI) continue;
    if (element.localName === 'attributes' && child(element, 'divisions')) return;
    if (timeFields(element, entry.divisions).length) break;
  }
  setInitialDivisions(measure.element, measure.divisions);
}
export function ensureInitialAttributes(measure: Element): Element {
  const first = childElements(measure).find(element => element.namespaceURI === measure.namespaceURI && !['print', 'bookmark', 'link'].includes(element.localName!) && !(element.localName === 'barline' && element.getAttribute('location') === 'left'));
  if (first?.localName === 'attributes') return first;
  const attributes = appendElement(measure, 'attributes');
  if (first) measure.insertBefore(attributes, referenceMarkerPrefix(first, measure.namespaceURI)[0] ?? first);
  return attributes;
}
export function setInitialDivisions(measure: Element, divisions: Fraction): void {
  const attributes = ensureInitialAttributes(measure);
  let value = child(attributes, 'divisions');
  if (!value) { value = appendElement(attributes, 'divisions'); const before = childElements(attributes).find(node => !['footnote', 'level', 'divisions'].includes(node.localName!)); if (before) attributes.insertBefore(value, before); }
  replaceText(value,decimalText(divisions));
}
export function movement(parent: Element, before: Node | null, from: Fraction, to: Fraction, divisions: Fraction): void {
  if (from.equals(to)) return;
  const value = appendElement(parent, from.compare(to) < 0 ? 'forward' : 'backup');
  appendElement(value, 'duration', decimalText(to.sub(from).abs().mul(divisions))); parent.insertBefore(value, before);
}
