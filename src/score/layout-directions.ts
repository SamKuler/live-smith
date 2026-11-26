import Fraction from 'fraction.js';
import type { Document, Element } from '@xmldom/xmldom';
import { notationPosition, performancePosition } from './annotation-time.js';
import { layoutDirectionInventory } from './layout-direction-equivalence.js';
import { decimalText } from './rhythm-time.js';
import { indexMusicXml, type IndexedScoreMeasure } from './index.js';
import { measureKey, measureTimeline } from './measure-timeline.js';
import { ensureInitialAttributes, measureDivisions, movement, normalizeMeasureDivisions, restoreInheritedDivisions } from './rhythm-xml.js';
import { child, childElements, orderedChild, replaceText } from './xml.js';

/** One sound element can supply the score tempo and independent instrument controls. */
function tempoSound(element: Element): Element | undefined {
  if (!element.hasAttribute('tempo')) return;
  const copy = element.cloneNode(false) as Element;
  for (const attr of Array.from(copy.attributes)) {
    if (!['tempo', 'time-only', 'id'].includes(attr.name)) copy.removeAttribute(attr.name);
  }
  const offset = child(element, 'offset');
  if (offset) copy.appendChild(offset.cloneNode(true));
  return copy;
}

function globalDirection(element: Element): Element | undefined {
  if (element.localName === 'sound') return tempoSound(element);
  if (element.localName !== 'direction') return;
  const system = element.getAttribute('system');
  const systemWide = system === 'only-top' || system === 'also-top';
  const types = childElements(element, 'direction-type');
  const localSound = child(element, 'sound');
  const tempo = localSound && tempoSound(localSound);
  if (!systemWide && !tempo && !types.some(type => child(type, 'metronome') || child(type, 'rehearsal'))) return;

  const copy = element.cloneNode(false) as Element;
  for (const type of types) {
    const scoped = type.cloneNode(true) as Element;
    if (!systemWide) for (const mark of childElements(scoped)) {
      if (mark.namespaceURI !== element.namespaceURI || !['metronome','rehearsal'].includes(mark.localName!)) scoped.removeChild(mark);
    }
    if (childElements(scoped).length) copy.appendChild(scoped);
  }
  const offset = child(element, 'offset');
  if (!child(copy, 'direction-type')) {
    // A part-local marking can carry a global playback tempo at a separate offset.
    return tempo;
  }
  if (offset) copy.appendChild(offset.cloneNode(true));
  if (tempo) copy.appendChild(tempo);
  return copy;
}

const directionOrder = ['direction-type','offset','footnote','level','voice','staff','sound','listening'];

function writeOffset(node: Element, offset: Fraction, divisions: Fraction, sounding?: boolean) {
  if (offset.equals(0) && !child(node,'offset')) return;
  const field = orderedChild(node, 'offset', node.localName === 'direction' ? directionOrder : ['offset']);
  replaceText(field, decimalText(offset.mul(divisions)));
  if (sounding !== undefined) field.setAttribute('sound', sounding ? 'yes' : 'no');
}

/** Place hidden score-wide directions on one visible staff using the shared written clock. */
export function carryLayoutDirections(document: Document, visible: ReadonlySet<string>) {
  const root = document.documentElement!;
  const hidden = childElements(root,'part').filter(part => !visible.has(part.getAttribute('id')!));
  const transfers = new Map<Element, Element>();
  for (const part of hidden) for (const measure of childElements(part,'measure')) {
    for (const element of childElements(measure)) {
      if (element.namespaceURI !== root.namespaceURI) continue;
      const copy = globalDirection(element);
      if (copy) transfers.set(element,copy);
    }
  }
  if (!transfers.size) return;
  const index = indexMusicXml(document), clock = measureTimeline(index);
  const destinations = index.view.parts.map(part => part.id).filter(id => visible.has(id));
  type Transfer = { element:Element; written:Fraction; played:Fraction };
  const byMeasure = new Map<IndexedScoreMeasure, Transfer[]>();
  const inventory = layoutDirectionInventory();
  function times(original: Element, stream: Fraction, divisions: Fraction) {
    const direction = original.localName === 'direction' ? original : undefined;
    const sound = direction ? child(direction, 'sound') : original;
    return {
      played: performancePosition(sound ?? original, stream, divisions, direction),
      written: notationPosition(original, stream, divisions),
    };
  }
  for (const source of index.measures.filter(measure => visible.has(measure.partId))) for (const entry of source.entries) {
    const element = entry.node as Element;
    if (element.namespaceURI !== root.namespaceURI || element.localName !== 'direction' && element.localName !== 'sound') continue;
    const {written,played} = times(element,clock.start(source).add(entry.before),entry.divisions);
    inventory.include(element,written,played);
  }
  for (const source of index.measures) for (const entry of source.entries) {
    const original = entry.node as Element, candidate = transfers.get(original);
    if (!candidate) continue;
    const {written,played} = times(original,clock.start(source).add(entry.before),entry.divisions);
    for (const copy of inventory.missing(candidate,written,played)) {
      const metronome = !child(copy,'sound') && copy.getElementsByTagName('metronome').length > 0;
      const beat = copy.localName === 'sound' || metronome ? played : written;
      const location = destinations.map(id => clock.locate(id,beat,beat.equals(clock.scoreEnd) ? 'end' : 'start')).find(point => point.kind === 'measure');
      if (location?.kind !== 'measure') continue;
      inventory.include(copy,written,played);
      const marks = byMeasure.get(location.measure) ?? [], start = clock.start(location.measure);
      marks.push({element:copy, written:written.sub(start), played:played.sub(start)});
      byMeasure.set(location.measure, marks);
    }
  }
  for (const measure of index.measures) {
    const marks = byMeasure.get(measure);
    if (!marks) continue;
    const divisions = measureDivisions(measure,marks.flatMap(mark => [mark.written,mark.played]));
    const next = clock.measureMap.get(measureKey(measure.partId,measure.measureIndex+1));
    if (next) restoreInheritedDivisions(next);
    normalizeMeasureDivisions(measure,divisions);
    const before = ensureInitialAttributes(measure.element).nextSibling;
    for (const {element,written,played} of marks) {
      const zero = new Fraction(0);
      const sound = child(element, 'sound');
      // A printed metronome without a sound element can use a different playback anchor.
      const implicitTempo = !sound && element.getElementsByTagName('metronome').length > 0;
      const anchor = implicitTempo && !played.equals(written) ? played : zero;
      if (element.localName === 'sound') writeOffset(element,played,divisions);
      else {
        writeOffset(element,written.sub(anchor),divisions,played.equals(written));
        if (sound && (!played.equals(written) || child(sound,'offset'))) writeOffset(sound,played,divisions);
      }
      movement(measure.element,before,zero,anchor,divisions);
      measure.element.insertBefore(element,before);
      movement(measure.element,before,anchor,zero,divisions);
    }
  }
}
