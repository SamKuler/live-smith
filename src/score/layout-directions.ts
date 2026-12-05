import Fraction from 'fraction.js';
import type { Document, Element, Node } from '@xmldom/xmldom';
import { notationPosition, performancePosition } from './annotation-time.js';
import { layoutDirectionInventory, navigationFacts } from './layout-direction-equivalence.js';
import { readNavigation } from './symbol-read.js';
import { carryLayoutBarlines, navigationSoundAttributes } from './part-navigation.js';
import { decimalText } from './rhythm-time.js';
import { indexMusicXml, type IndexedScoreMeasure } from './index.js';
import { measureKey, measureTimeline } from './measure-timeline.js';
import { ensureInitialAttributes, measureDivisions, movement, normalizeMeasureDivisions, restoreInheritedDivisions } from './rhythm-xml.js';
import { child, childElements, orderedChild, replaceText } from './xml.js';

/** A numeric Fine belongs to its final event. Its destination still owns the global stop. */
export function retainFineStop(sound:Element) {
  if (/^\+?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(sound.getAttribute('fine')?.trim()??'')) sound.setAttribute('fine','yes');
}

/** Retain score-wide playback while leaving part controls on their original instrument. */
function globalSound(element: Element): Element | undefined {
  if (!element.hasAttribute('tempo') && !navigationSoundAttributes.some(attribute=>element.hasAttribute(attribute))) return;
  const copy = element.cloneNode(false) as Element;
  for (const attr of Array.from(copy.attributes)) {
    if (!['tempo', 'time-only', 'id', ...navigationSoundAttributes].includes(attr.name)) copy.removeAttribute(attr.name);
  }
  retainFineStop(copy);
  const offset = child(element, 'offset');
  if (offset) copy.appendChild(offset.cloneNode(true));
  return copy;
}

export function globalDirectionMark(mark:Element, direction:Element) {
  return mark.namespaceURI === direction.namespaceURI &&
    (['metronome','rehearsal','segno','coda'].includes(mark.localName!) || !!readNavigation(mark,direction));
}

function globalDirection(element: Element): Element | undefined {
  if (element.localName === 'sound') return globalSound(element);
  if (element.localName !== 'direction') return;
  const system = element.getAttribute('system');
  const systemWide = system === 'only-top' || system === 'also-top';
  const types = childElements(element, 'direction-type');
  const localSound = child(element, 'sound');
  const tempo = localSound && globalSound(localSound);
  const sharedMark = (mark:Element) => globalDirectionMark(mark,element);
  if (!tempo && !systemWide && !types.some(type => childElements(type).some(sharedMark))) return;
  const copy = element.cloneNode(false) as Element;
  for (const type of types) {
    const scoped = type.cloneNode(true) as Element;
    if (!systemWide) for (const mark of childElements(scoped)) {
      if (!sharedMark(mark)) scoped.removeChild(mark);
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
const hasMetronome = (direction: Element) => childElements(direction, 'direction-type').some(type => child(type, 'metronome'));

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
  const index = indexMusicXml(document), clock = measureTimeline(index);
  if (!transfers.size) { carryLayoutBarlines(index,clock,visible); return; }
  const destinations = index.view.parts.map(part => part.id).filter(id => visible.has(id));
  type InsertAt = {measure:IndexedScoreMeasure; before:Node|null; cursor:Fraction};
  type Transfer = { element:Element; written:Fraction; played:Fraction; anchor?: InsertAt };
  const navigationOwners=new Map<string,{before:InsertAt; after:InsertAt}>();
  const relativeTo=new Map<Element,InsertAt>();
  const phaseAt=(measure:IndexedScoreMeasure,at:Fraction)=>clock.controlPhase(at,clock.intervalAt(measure,at)??0);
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
    const interval = clock.intervalAt(source, played);
    const phase = clock.controlPhase(played, interval ?? 0);
    inventory.include(element,written,played,phase,interval);
    for(const {key} of navigationFacts(element,played,phase)) if (!navigationOwners.has(key)) navigationOwners.set(key,{
      before:{measure:source,before:element,cursor:entry.before},
      after:{measure:source,before:element.nextSibling,cursor:entry.after},
    });
  }
  // Keep authored same-beat jump order around marks already carried by a visible part.
  if (navigationOwners.size) for (const source of index.measures.filter(bar=>!visible.has(bar.partId))) {
    const positions=new Map<string,{element:Element; owner:ReturnType<typeof navigationOwners.get>}[]>();
    for (const entry of source.entries) {
      const element=entry.node as Element;
      if (!transfers.has(element)) continue;
      const {played}=times(element,clock.start(source).add(entry.before),entry.divisions), phase=phaseAt(source,played);
      const facts=navigationFacts(element,played,phase);
      if (!facts.length) continue;
      const key=JSON.stringify([played.toFraction(),phase]), entries=positions.get(key)??[];
      entries.push({element,owner:facts.map(f=>navigationOwners.get(f.key)).find(value=>!!value)});
      positions.set(key,entries);
    }
    for (const entries of positions.values()) {
      let anchor:InsertAt|undefined;
      for (const {element,owner} of entries) {
        if (owner) anchor=owner.after;
        else if (anchor) relativeTo.set(element,anchor);
      }
      anchor=undefined;
      for (const {element,owner} of entries.reverse()) {
        if (owner) anchor=owner.before;
        else if (anchor && !relativeTo.has(element)) relativeTo.set(element,anchor);
      }
    }
  }
  for (const source of index.measures) for (const entry of source.entries) {
    const original = entry.node as Element, candidate = transfers.get(original);
    if (!candidate) continue;
    const origin = clock.start(source).add(entry.before);
    const {written,played} = times(original,origin,entry.divisions);
    const interval = clock.intervalAt(source, played);
    const phase = clock.controlPhase(played, interval ?? 0);
    const relative = relativeTo.get(original);
    for (const copy of inventory.missing(candidate,written,played,phase,interval)) {
      const standalone = copy.localName === 'sound';
      const sound = standalone ? copy : child(copy, 'sound');
      const metronome = hasMetronome(copy);
      const tempo = metronome || sound?.hasAttribute('tempo');
      const beat = standalone ? played : written;
      // The same beat and phase can fall on opposite sides of a repeat.
      const preservesPlayback = (measure: IndexedScoreMeasure) => !tempo || clock.intervalAt(measure, played) === interval;
      function locate(at: Fraction) {
        const atPlayback = tempo && at.equals(played);
        const atEnd = atPlayback
          ? interval !== undefined && clock.intervals[interval]!.end.equals(at)
          : at.equals(clock.scoreEnd) || at.equals(clock.rightBoundary(source)) && !at.equals(clock.start(source));
        const positionPhase = atPlayback ? phase : phaseAt(source, at);
        for (const id of destinations) {
          const match = clock.locate(id, at, atEnd ? 'end' : 'start', positionPhase);
          if (match.kind === 'measure' && preservesPlayback(match.measure)) return match.measure;
        }
      }
      const jumps = navigationFacts(copy, played, phase);
      // A retained compound sound follows its shared navigation order as one event.
      const anchor = relative && (jumps.length || preservesPlayback(relative.measure)) ? relative : undefined;
      const measure = anchor?.measure ?? locate(beat) ??
        (tempo && !beat.equals(played) ? locate(played) : undefined) ??
        (tempo ? locate(origin) : undefined);
      if (!measure) continue;
      const start = clock.start(measure);
      // A sound offset preserves displaced playback without moving the cursor outside the written measure.
      if (metronome && !sound && !played.equals(written) && (played.compare(start) < 0 || played.compare(start.add(measure.span)) > 0))
        orderedChild(copy, 'sound', directionOrder);
      inventory.include(copy,written,played,phase,clock.intervalAt(measure,played));
      const marks = byMeasure.get(measure) ?? [];
      // Carried navigation follows local controls at its beat; shared marks retain their authored order.
      const localControl = !anchor && jumps.length ? measure.entries.findLast(entry => {
        const element = entry.node as Element;
        return entry.before.equals(beat.sub(start)) && entry.after.equals(entry.before) &&
          (element.localName==='direction' || element.localName==='sound') && !globalDirection(element);
      }) : undefined;
      const placement = anchor ?? (localControl ? {measure,before:localControl.node.nextSibling,cursor:localControl.after} : undefined);
      marks.push({element:copy, written:written.sub(start), played:played.sub(start), ...(placement ? {anchor:placement} : {})});
      byMeasure.set(measure, marks);
    }
  }
  for (const measure of index.measures) {
    const marks = byMeasure.get(measure);
    if (!marks) continue;
    const divisions = measureDivisions(measure,marks.flatMap(mark => [mark.written,mark.played]));
    const next = clock.measureMap.get(measureKey(measure.partId,measure.measureIndex+1));
    if (next) restoreInheritedDivisions(next);
    normalizeMeasureDivisions(measure,divisions);
    const head = ensureInitialAttributes(measure.element).nextSibling;
    for (const {element,written,played,anchor:placement} of marks) {
      const before = placement ? placement.before : head, cursor=placement?.cursor??new Fraction(0);
      const sound = child(element, 'sound');
      // A printed metronome without a sound element can use a different playback anchor.
      const implicitTempo = !sound && hasMetronome(element);
      const anchor = implicitTempo && !played.equals(written) ? played : cursor;
      if (element.localName === 'sound') writeOffset(element,played.sub(anchor),divisions);
      else {
        writeOffset(element,written.sub(anchor),divisions,played.equals(written));
        if (sound && (!played.equals(written) || child(sound,'offset'))) writeOffset(sound,played.sub(anchor),divisions);
      }
      movement(measure.element,before,cursor,anchor,divisions);
      measure.element.insertBefore(element,before);
      movement(measure.element,before,anchor,cursor,divisions);
    }
  }
  const withDirections=indexMusicXml(document);
  carryLayoutBarlines(withDirections,measureTimeline(withDirections),visible);
}
