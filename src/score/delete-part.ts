import { randomUUID } from 'node:crypto';
import Fraction from 'fraction.js';
import { uiMessage, type UiMessageDescriptor } from '../i18n/ui-message.js';
import type { Document, Element } from '@xmldom/xmldom';
import { contextAt, indexMusicXml } from './index.js';
import { alignScoreBoundary, type MeasureSegment } from './measure-structure.js';
import { measureTimeline } from './measure-timeline.js';
import { barlineLocation, mergeNavigationBarline, navigationMarks, navigationSoundAttributes } from './part-navigation.js';
import { assertRetainedGraceTime } from './delete-part-grace.js';
import { globalControlsAt } from './global-controls.js';
import { decimalText } from './rhythm-time.js';
import { measureDivisions, movement, normalizeMeasureDivisions, restoreInheritedDivisions } from './rhythm-xml.js';
import { groups } from './part-groups.js';
import { declarationCopy, measureDeclarations } from './measure-declarations.js';
import { readMeterGroups } from './declaration-index.js';
import { carriesMeterClock, isClockMeter, isLocalMeter, markClockMeter, measureTimes } from './meter-scope.js';
import { child, childElements, xmlReferenceTokens, xmlAddressOwners, XML_NAMESPACE } from './xml.js';
import { ScoreError } from './types.js';

const newId = () => `ls-note-${randomUUID()}`;

const fail = (message: string | UiMessageDescriptor): never => { throw new ScoreError('invalid-edit', message); };

function* elements(root: Element, excluded?: ReadonlySet<Element>): Iterable<Element> {
  const pending = [root];
  while (pending.length) {
    const node = pending.pop()!;
    if (excluded?.has(node)) continue;
    yield node;
    for (const element of childElements(node)) pending.push(element);
  }
}

function references(node: Element): string[] {
  return Array.from(node.attributes).flatMap(attribute => xmlReferenceTokens(node, attribute).map(token => token.id));
}

/** Remove one part after migrating the score-wide structure that it owns. */
export function deleteScorePart(document: Document, partId: string, excluded: ReadonlySet<string>, playedParts: ReadonlySet<string> | undefined, projectedMeter: boolean): MeasureSegment[] {
  let index = indexMusicXml(document);
  const root = document.documentElement!, list = child(root, 'part-list')!;
  const removed = index.view.parts.find(part => part.id === partId);
  if (!removed) fail('Choose an existing score part.');
  if (index.view.parts.length === 1) fail('A score must retain at least one part.');
  const declaration = childElements(list, 'score-part').find(part => part.getAttribute('id') === partId)!;
  const body = childElements(root, 'part').find(part => part.getAttribute('id') === partId)!;
  const removedElements = new Set([declaration, body]);
  for (const group of groups(list, true)) if (group.members.length === 1 && group.members[0] === partId) {
    removedElements.add(group.start);
    removedElements.add(group.stop);
  }
  const originalAddresses = xmlAddressOwners(elements(root));
  const incoming = new Set<string>();
  for (const node of elements(root, removedElements))
    for (const id of references(node)) if (originalAddresses.get(id)) incoming.add(id);
  const needed = (element: Element) => [...xmlAddressOwners(elements(element)).keys()].some(id => incoming.has(id));
  let timeline = measureTimeline(index);
  const candidates = index.view.parts.filter(part => part.id !== partId);
  const targetPart = candidates.find(part => {
    const last = index.measures.filter(value => value.partId === part.id).at(-1);
    return !last?.meterGroups?.length || timeline.groups.slice(index.measures.filter(value=>value.partId===part.id&&value.element.getAttribute('non-controlling')!=='yes').length).map(group=>group.end.sub(group.start)).every(span => !span.equals(0));
  });
  if (!targetPart) {
    const firstMissing = timeline.groups.findIndex((group, i) => group.end.equals(group.start) && candidates.every(part => part.measures.length <= i));
    fail(uiMessage('The zero-length measure {measure} cannot retain the inherited meter.', { measure: firstMissing + 1 }));
  }
  const targetId = targetPart!.id;
  assertRetainedGraceTime(index, partId, excluded, playedParts);
  const segments:MeasureSegment[]=[];
  const boundaries=new Map(timeline.groups.map(group=>[group.end.toFraction(),group.end]));
  for(const measure of index.measures.filter(value=>value.partId===partId))for(const barline of childElements(measure.element,'barline'))if(child(barline,'repeat')||child(barline,'ending')) {
    const at=(barline.getAttribute('location')??'right')==='right'?timeline.rightBoundary(measure):timeline.start(measure);boundaries.set(at.toFraction(),at);
  }
  for(const boundary of [...boundaries.values()].sort((a,b)=>a.compare(b)))segments.push(...alignScoreBoundary(newId,document,boundary,boundary.equals(timeline.scoreEnd)).segments);
  index=indexMusicXml(document);timeline=measureTimeline(index);
  const removedMeasures=index.measures.filter(measure=>measure.partId===partId);
  const destinationAt=(destination:string,measureIndex:number,at:Fraction,side:'start'|'end'='start')=>{
    const source=index.measures.find(value=>value.partId===partId&&value.measureIndex===measureIndex)!;
    const shared=timeline.start(source).add(at);
    let location=timeline.locate(destination,shared,side);
    if(location.kind==='gap')location=timeline.locate(destination,shared,side==='start'?'end':'start');
    if(location.kind==='gap')throw new ScoreError('invalid-edit',uiMessage('Part {part} has no measure at shared beat {beat}.',{part:destination,beat:shared.toFraction()}));
    return location;
  };
  const normalize = (measure: ReturnType<typeof indexMusicXml>['measures'][number], divisions: Fraction) => {
    const next = indexMusicXml(document).measures.find(value => value.partId === measure.partId && value.measureIndex === measure.measureIndex + 1);
    if (next && !next.divisions.equals(divisions)) restoreInheritedDivisions(next);
    normalizeMeasureDivisions(measure, divisions);
  };
  const place = (destination: string, measureIndex: number, at: Fraction, divisionsFrom: Fraction, copy: Element) => {
    const location=destinationAt(destination,measureIndex,at);at=location.offset;
    const current = indexMusicXml(document).measures.find(value => value.element===location.measure.element)!;
    const divisions = measureDivisions(current, [at, new Fraction(1).div(divisionsFrom)]);
    normalize(current, divisions);
    for (const owner of [copy, ...(child(copy, 'sound') ? [child(copy, 'sound')!] : [])]) {
      const offset = child(owner, 'offset'); if (offset) offset.textContent = decimalText(new Fraction(offset.textContent ?? '0').div(divisionsFrom).mul(divisions));
      if (owner.hasAttribute('divisions')) owner.setAttribute('divisions', decimalText(divisions));
    }
    const boundary = childElements(current.element).find(value => value.localName === 'barline' && (value.getAttribute('location') ?? 'right') === 'right') ?? null;
    const end = current.entries.at(-1)?.after ?? new Fraction(0);
    movement(current.element, boundary, end, at, divisions);
    current.element.insertBefore(copy, boundary);
    // The first cursor advance replaces an empty measure's inherited length.
    if (!at.equals(0) && current.entries.every(entry => entry.after.equals(0))) {
      movement(current.element, boundary, at, current.span, divisions);
      at = current.span;
    }
    movement(current.element, boundary, at, end, divisions);
  };
  const meterSignature = (time: Element) => {
    const copy = declarationCopy(time);
    copy.removeAttribute('number');
    return copy.toString();
  };
  const sameClock = (a: Element, b: Element) => JSON.stringify(readMeterGroups(a)) === JSON.stringify(readMeterGroups(b));
  const survivingMeters = index.measures.filter(m => m.partId !== partId).flatMap(m =>
    measureTimes(m).map(({element, offset, primary}) => ({element, primary, at: timeline.start(m).add(offset)})));
  const meterDestination = (candidate: string, measureIndex: number, at: Fraction, time: Element) => {
    const {measure, offset} = destinationAt(candidate, measureIndex, at);
    const count = contextAt(measure, offset, 1).staffCount;
    const number = time.getAttribute('number'), staff = number === null ? undefined : Number(number);
    if (staff !== undefined && (!Number.isSafeInteger(staff) || staff < 1 || staff > count)) return;
    const bars = index.measures.filter(m => m.partId === candidate && m.measureIndex < measure.measureIndex);
    bars.push({...measure, entries: measure.entries.filter(entry => entry.before.compare(offset) <= 0)});
    const active = measureDeclarations(bars, measure.measureIndex + 1);
    const affected = staff === undefined ? Array.from({length: count}, (_, i) => active.time(i + 1)) : [active.time(staff)];
    // A printed part-wide restatement would cancel a surviving local signature.
    const clockOnly = carriesMeterClock(time) && (isClockMeter(time) || (active.clockTime && isClockMeter(active.clockTime)) ||
      affected.some(value => value && isLocalMeter(value)));
    if (clockOnly && (!active.clockTime || !sameClock(time, active.clockTime))) return;
    if (!isClockMeter(time)) {
      const signature = meterSignature(time);
      for (const value of affected) {
        if (clockOnly && (!value || isLocalMeter(value))) continue;
        if (!value || meterSignature(value) !== signature) return;
      }
    }
    return {id: candidate, clockOnly};
  };
  // Move unique global controls before removing their owning part.
  const allControls = index.measures.flatMap(measure => measure.entries.flatMap(entry => {
    if (entry.node.nodeType !== 1 || !['direction', 'sound'].includes((entry.node as Element).localName!)) return [];
    try { return globalControlsAt(measure, entry); }
    catch (error) { if (measure.partId === partId) throw error; return []; }
  }));
  const controlsByOwner = new Map<Element, typeof allControls>();
  const providers = new Map<string, Set<string>>();
  const controlKey = (value: typeof allControls[number]) => {
    const ownerMeasure = timeline.measureMap.get(JSON.stringify([value.part, value.measure]))!;
    return JSON.stringify([timeline.at(ownerMeasure,value.at).toFraction(), value.key, value.event, value.pass ?? null]);
  };
  for (const value of allControls) {
    const owned = controlsByOwner.get(value.owner) ?? []; owned.push(value); controlsByOwner.set(value.owner, owned);
    const key = controlKey(value), parts = providers.get(key) ?? new Set<string>(); parts.add(value.part); providers.set(key, parts);
  }
  const migrated = new Set<Element>();
  for (const measure of removedMeasures) for (const entry of measure.entries) {
    if (entry.node.nodeType !== 1) continue;
    const element = entry.node as Element;
    if (element.namespaceURI !== measure.element.namespaceURI) continue;
    const controls = controlsByOwner.get(element) ?? [];
    if (element.localName === 'attributes') for (const time of childElements(element, 'time')) {
      if (isLocalMeter(time)) continue;
      const retainAddress = needed(time);
      if (projectedMeter && !retainAddress) continue;
      const beat = timeline.start(measure).add(entry.before);
      const equivalent = survivingMeters.some(({element: existing, primary, at}) => {
        if (!at.equals(beat) || isLocalMeter(existing)) return false;
        if (isClockMeter(existing) || isClockMeter(time)) return primary && carriesMeterClock(time) && sameClock(time, existing);
        return existing.getAttribute('number') === time.getAttribute('number') && meterSignature(existing) === meterSignature(time);
      });
      if (equivalent && !retainAddress) continue;
      let destination;
      for (const part of candidates) {
        destination = meterDestination(part.id, measure.measureIndex, entry.before, time);
        if (destination) break;
      }
      if (!destination) fail(uiMessage('The meter in part {part}, measure {measure} needs a compatible destination.', { part: partId, measure: measure.measureIndex + 1 }));
      const attributes = document.createElement('attributes'), copy = time.cloneNode(true) as Element;
      if (destination!.clockOnly) markClockMeter(copy);
      attributes.appendChild(copy);
      place(destination!.id, measure.measureIndex, entry.before, entry.divisions, attributes);
    }
    const tempos = controls.filter(value => value.key === 'tempo');
    const originalSound = element.localName === 'sound' ? element : child(element, 'sound');
    const jump = !!originalSound && navigationSoundAttributes.some(name => originalSound.hasAttribute(name));
    const symbols = element.localName === 'direction' && childElements(element, 'direction-type').some(value => child(value, 'segno') || child(value, 'coda'));
    const unique = jump || symbols || (tempos.length > 0 && needed(element)) || tempos.some(value => ![...providers.get(controlKey(value))!].some(part => part !== partId));
    if (unique && !migrated.has(element)) {
      migrated.add(element);
      let copy = element.cloneNode(true) as Element;
      const originalDirectionOffset = copy.localName === 'direction' ? child(copy, 'offset') : undefined;
      if (copy.localName === 'direction') {
        for (const item of childElements(copy)) {
          if (item.localName === 'direction-type') {
            for (const value of childElements(item)) if (!['metronome', 'segno', 'coda'].includes(value.localName!)) item.removeChild(value);
            if (!childElements(item).length) copy.removeChild(item);
          } else if (!['sound', 'offset'].includes(item.localName!)) copy.removeChild(item);
        }
      }
      const sound = copy.localName === 'sound' ? copy : child(copy, 'sound');
      if (sound) {
        for (const attribute of Array.from(sound.attributes)) {
          if (attribute.namespaceURI === XML_NAMESPACE && attribute.localName === 'id') continue;
          if (!['tempo', 'time-only', 'id', 'divisions', ...navigationSoundAttributes].includes(attribute.name)) sound.removeAttribute(attribute.name);
        }
        for (const item of childElements(sound)) if (item.localName !== 'offset') sound.removeChild(item);
        const metronomeTiming = copy.localName === 'direction' && childElements(copy, 'direction-type').some(type => child(type, 'metronome')) && (child(sound, 'offset') || sound.hasAttribute('time-only'));
        if (!sound.hasAttribute('tempo') && !navigationSoundAttributes.some(name => sound.hasAttribute(name)) && !metronomeTiming) sound.parentNode!.removeChild(sound);
      }
      if (copy.localName === 'direction' && !childElements(copy, 'direction-type').length) {
        const soundOnly = child(copy, 'sound') ?? fail(uiMessage('The tempo in part {part}, measure {measure} cannot be migrated.', { part: partId, measure: measure.measureIndex + 1 }));
        for (const id of xmlAddressOwners([copy]).keys()) {
          if (!incoming.has(id)) continue;
          const namespace = [null, XML_NAMESPACE].find(namespace => {
            if (copy.getAttributeNS(namespace, 'id') !== id) return false;
            const existing = soundOnly.getAttributeNS(namespace, 'id');
            return !existing || !incoming.has(existing) ||
              existing === soundOnly.getAttributeNS(namespace ? null : XML_NAMESPACE, 'id');
          });
          if (namespace !== undefined)
            soundOnly.setAttributeNS(namespace, namespace ? 'xml:id' : 'id', id);
        }
        if (!child(soundOnly, 'offset') && originalDirectionOffset?.getAttribute('sound') === 'yes') soundOnly.appendChild(originalDirectionOffset.cloneNode(true));
        copy = soundOnly;
      }
      place(targetId, measure.measureIndex, entry.before, entry.divisions, copy);
    }
    if (element.localName === 'barline') {
      if (!navigationMarks(element).length && !element.hasAttribute('segno') && !element.hasAttribute('coda')) continue;
      const location = barlineLocation(element);
      const dest = destinationAt(targetId,measure.measureIndex,location === 'right' ? measure.span : entry.before,location === 'right' ? 'end' : 'start');
      const existing = dest.measure.entries.filter(value => value.node.nodeType === 1 && (value.node as Element).localName === 'barline' &&
        barlineLocation(value.node as Element) === location && (location !== 'middle' || value.before.equals(dest.offset))).map(value => value.node as Element);
      mergeNavigationBarline(element,existing,bar => {
        if (location === 'left') dest.measure.element.insertBefore(bar,dest.measure.element.firstChild);
        else if (location === 'middle') place(targetId,measure.measureIndex,entry.before,entry.divisions,bar);
        else dest.measure.element.appendChild(bar);
      },measure,incoming);
    }
  }
  for (const node of removedElements) node.parentNode!.removeChild(node);
  const survivingAddresses = xmlAddressOwners(elements(root));
  for (const node of elements(root)) {
    const missing = references(node).find(id => originalAddresses.has(id) && !survivingAddresses.has(id));
    if (missing) fail(uiMessage('The deleted part is still referenced by {element} ({id}).', { element: node.localName!, id: missing }));
  }
  return segments;
}
