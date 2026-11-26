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
import { child, childElements, definesXmlId } from './xml.js';
import { ScoreError } from './types.js';

const newId = () => `ls-note-${randomUUID()}`;

const fail = (message: string | UiMessageDescriptor): never => { throw new ScoreError('invalid-edit', message); };

/** Remove one part after migrating the score-wide structure that it owns. */
export function deleteScorePart(document: Document, partId: string, excluded: ReadonlySet<string>, playedParts: ReadonlySet<string> | undefined, projectedMeter: boolean): MeasureSegment[] {
  let index = indexMusicXml(document);
  const root = document.documentElement!, list = child(root, 'part-list')!;
  const removed = index.view.parts.find(part => part.id === partId);
  if (!removed) fail('Choose an existing score part.');
  if (index.view.parts.length === 1) fail('A score must retain at least one part.');
  const groupBoundaries = groups(list, true);
  const defined = (root: Element) => {
    const result = new Set<string>(), pending = [root];
    while (pending.length) { const node = pending.pop()!; const id = node.getAttribute('id'); if (id && definesXmlId(node)) result.add(id); pending.push(...childElements(node)); }
    return result;
  };
  const originalIds = defined(root);
  const declaration = childElements(list, 'score-part').find(part => part.getAttribute('id') === partId)!;
  const body = childElements(root, 'part').find(part => part.getAttribute('id') === partId)!;
  const references = (node: Element) => {
    const result: string[] = [];
    const idReferenceElements = new Set(['part', 'instrument', 'midi-device', 'midi-instrument', 'play', 'instrument-change', 'instrument-link']);
    for (const attribute of Array.from(node.attributes)) {
      const name = attribute.localName ?? attribute.name;
      const knownId = !node.namespaceURI && name === 'id' && idReferenceElements.has(node.localName!);
      const player = !node.namespaceURI && name === 'player' && ['assess', 'wait', 'other-listen'].includes(node.localName!);
      const reference = (node.namespaceURI || attribute.namespaceURI) && /(?:ref|refs|href)$/iu.test(name) || name === 'href';
      if (knownId || player || reference) result.push(...attribute.value.split(/\s+/u).map(value => value.startsWith('#') ? value.slice(1) : value));
    }
    return result;
  };
  const incoming = new Set<string>(), outer = [root];
  while (outer.length) {
    const node = outer.pop()!; if (node === body || node === declaration) continue;
    references(node).forEach(value => incoming.add(value)); outer.push(...childElements(node));
  }
  const needed = (element: Element) => [...defined(element)].some(id => incoming.has(id));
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
    movement(current.element, boundary, at, end, divisions);
  };
  const meterSignature = (time: Element) => {
    const copy = time.cloneNode(true) as Element;
    copy.removeAttribute('id'); copy.removeAttribute('number');
    return copy.toString();
  };
  const acceptsMeter = (candidate: string, measureIndex: number, at: Fraction, time: Element) => {
    const location=destinationAt(candidate,measureIndex,at);measureIndex=location.measure.measureIndex;at=location.offset;
    const targetMeasure=location.measure;
    if (!targetMeasure) return false;
    const count = contextAt(targetMeasure, at, 1).staffCount;
    const number = time.getAttribute('number'), staff = number === null ? undefined : Number(number);
    if (staff !== undefined && (!Number.isSafeInteger(staff) || staff < 1 || staff > count)) return false;
    let common: string | undefined; const specific = new Map<number, string>();
    for (const measure of index.measures.filter(value => value.partId === candidate && value.measureIndex <= measureIndex)) {
      for (const entry of measure.entries) {
        if (measure.measureIndex === measureIndex && entry.before.compare(at) > 0 || entry.node.nodeType !== 1) continue;
        const owner = entry.node as Element; if (owner.namespaceURI !== measure.element.namespaceURI || owner.localName !== 'attributes') continue;
        for (const existing of childElements(owner, 'time')) {
          const selected = existing.getAttribute('number'), signature = meterSignature(existing);
          if (selected === null) { common = signature; specific.clear(); } else specific.set(Number(selected), signature);
        }
      }
    }
    const signature = meterSignature(time), affected = staff === undefined ? Array.from({ length: count }, (_, n) => n + 1) : [staff];
    return affected.every(value => (specific.get(value) ?? common) === signature);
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
      if (projectedMeter && !needed(time)) continue;
      const equivalent = index.measures.filter(value => value.partId !== partId).some(other => other.entries.some(anchor => anchor.node.nodeType === 1 && timeline.start(other).add(anchor.before).equals(timeline.start(measure).add(entry.before)) && childElements(anchor.node as Element, 'time').some(existing => existing.getAttribute('number') === time.getAttribute('number') && meterSignature(existing) === meterSignature(time))));
      if (equivalent && !needed(time)) continue;
      const destination = index.view.parts.filter(value => value.id !== partId).find(value => acceptsMeter(value.id, measure.measureIndex, entry.before, time));
      if (!destination) fail(uiMessage('The meter in part {part}, measure {measure} needs a compatible destination.', { part: partId, measure: measure.measureIndex + 1 }));
      const attributes = document.createElement('attributes'); attributes.appendChild(time.cloneNode(true));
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
        for (const attribute of Array.from(sound.attributes)) if (!['tempo', 'time-only', 'id', 'divisions', ...navigationSoundAttributes].includes(attribute.name)) sound.removeAttribute(attribute.name);
        for (const item of childElements(sound)) if (item.localName !== 'offset') sound.removeChild(item);
        const metronomeTiming = copy.localName === 'direction' && childElements(copy, 'direction-type').some(type => child(type, 'metronome')) && (child(sound, 'offset') || sound.hasAttribute('time-only'));
        if (!sound.hasAttribute('tempo') && !navigationSoundAttributes.some(name => sound.hasAttribute(name)) && !metronomeTiming) sound.parentNode!.removeChild(sound);
      }
      if (copy.localName === 'direction' && !childElements(copy, 'direction-type').length) {
        const soundOnly = child(copy, 'sound') ?? fail(uiMessage('The tempo in part {part}, measure {measure} cannot be migrated.', { part: partId, measure: measure.measureIndex + 1 }));
        const directionId = copy.getAttribute('id'), soundId = soundOnly.getAttribute('id');
        if (directionId && incoming.has(directionId)) {
          if (soundId && soundId !== directionId && incoming.has(soundId)) fail(uiMessage('The tempo in part {part}, measure {measure} cannot be migrated.', { part: partId, measure: measure.measureIndex + 1 }));
          soundOnly.setAttribute('id', directionId);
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
  for (const group of groupBoundaries) if (group.members.length === 1 && group.members[0] === partId) { list.removeChild(group.start); list.removeChild(group.stop); }
  list.removeChild(declaration); root.removeChild(body);
  const survivingIds = defined(root), deletedIds = new Set([...originalIds].filter(id => !survivingIds.has(id)));
  const pending = [root];
  while (pending.length) {
    const node = pending.pop()!;
    const missing = references(node).find(value => deletedIds.has(value));
    if (missing) fail(uiMessage('The deleted part is still referenced by {element} ({id}).', { element: node.localName!, id: missing }));
    pending.push(...childElements(node));
  }
  return segments;
}
