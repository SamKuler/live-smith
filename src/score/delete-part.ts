import Fraction from 'fraction.js';
import { uiMessage, type UiMessageDescriptor } from '../i18n/ui-message.js';
import type { Document, Element } from '@xmldom/xmldom';
import { contextAt, indexMusicXml } from './index.js';
import { measureTimeline } from './measure-timeline.js';
import { assertRetainedGraceTime } from './delete-part-grace.js';
import { globalControlsAt } from './global-controls.js';
import { decimalText } from './rhythm-time.js';
import { measureDivisions, movement, normalizeMeasureDivisions, restoreInheritedDivisions, setInitialDivisions } from './rhythm-xml.js';
import { groups } from './structure.js';
import { appendElement, child, childElements, definesXmlId } from './xml.js';
import { ScoreError } from './types.js';

const fail = (message: string | UiMessageDescriptor): never => { throw new ScoreError('invalid-edit', message); };

/** Remove one part after migrating the score-wide structure that it owns. */
export function deleteScorePart(document: Document, partId: string, excluded: ReadonlySet<string>, playedParts: ReadonlySet<string> | undefined, projectedMeter: boolean): void {
  const index = indexMusicXml(document), root = document.documentElement!, list = child(root, 'part-list')!;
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
  const timeline = measureTimeline(index);
  const candidates = index.view.parts.filter(part => part.id !== partId);
  const targetPart = candidates.find(part => {
    const last = index.measures.filter(value => value.partId === part.id).at(-1);
    return !last?.meterGroups?.length || timeline.spans.slice(part.measures.length).every(span => !span.equals(0));
  });
  if (!targetPart) {
    const firstMissing = timeline.spans.findIndex((span, i) => span.equals(0) && candidates.every(part => part.measures.length <= i));
    fail(uiMessage('The zero-length measure {measure} cannot retain the inherited meter.', { measure: firstMissing + 1 }));
  }
  const targetId = targetPart!.id;
  const target = childElements(root, 'part').find(part => part.getAttribute('id') === targetId)!;
  assertRetainedGraceTime(index, partId, excluded, playedParts);
  const removedMeasures = index.measures.filter(measure => measure.partId === partId);
  for (let i = childElements(target, 'measure').length; i < timeline.spans.length; i++) {
    const source = index.measures.find(measure => measure.measureIndex === i)!;
    const span = timeline.spans[i]!;
    const lastTarget = index.measures.filter(value => value.partId === targetId).at(-1);
    if (span.equals(0) && lastTarget?.meterGroups?.length) fail(uiMessage('The zero-length measure {measure} cannot retain the inherited meter.', { measure: i + 1 }));
    const measure = appendElement(target, 'measure');
    for (const attr of ['number', 'implicit', 'non-controlling']) if (source.element.hasAttribute(attr)) measure.setAttribute(attr, source.element.getAttribute(attr)!);
    if (span.compare(0) > 0) {
      const divisions = measureDivisions(source, [span]);
      setInitialDivisions(measure, divisions);
      movement(measure, null, new Fraction(0), span, divisions);
    }
  }
  const normalize = (measure: ReturnType<typeof indexMusicXml>['measures'][number], divisions: Fraction) => {
    const next = indexMusicXml(document).measures.find(value => value.partId === measure.partId && value.measureIndex === measure.measureIndex + 1);
    if (next && !next.divisions.equals(divisions)) restoreInheritedDivisions(next);
    normalizeMeasureDivisions(measure, divisions);
  };
  for (let i = 0; i < timeline.spans.length; i++) {
    const present = indexMusicXml(document).measures.filter(measure => measure.partId !== partId && measure.measureIndex === i);
    if (present.some(measure => measure.span.compare(timeline.spans[i]!) >= 0)) continue;
    const measure = present.find(value => value.partId === targetId)!;
    const divisions = measureDivisions(measure, [timeline.spans[i]!]); normalize(measure, divisions);
    const entries = measure.entries, end = entries.at(-1)?.after ?? new Fraction(0);
    const boundary = childElements(measure.element).find(value => value.localName === 'barline' && (value.getAttribute('location') ?? 'right') === 'right') ?? null;
    movement(measure.element, boundary, end, timeline.spans[i]!, divisions);
  }
  const place = (destination: string, measureIndex: number, at: Fraction, divisionsFrom: Fraction, copy: Element) => {
    const current = indexMusicXml(document).measures.find(value => value.partId === destination && value.measureIndex === measureIndex)!;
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
    const targetMeasure = index.measures.find(value => value.partId === candidate && value.measureIndex === measureIndex);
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
    return JSON.stringify([value.measure, value.at.sub(ownerMeasure.start).toFraction(), value.key, value.event, value.pass ?? null]);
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
      const equivalent = index.measures.filter(value => value.partId !== partId && value.measureIndex === measure.measureIndex).some(other => other.entries.some(anchor => anchor.node.nodeType === 1 && anchor.before.equals(entry.before) && childElements(anchor.node as Element, 'time').some(existing => existing.getAttribute('number') === time.getAttribute('number') && meterSignature(existing) === meterSignature(time))));
      if (equivalent && !needed(time)) continue;
      const destination = index.view.parts.filter(value => value.id !== partId).find(value => acceptsMeter(value.id, measure.measureIndex, entry.before, time));
      if (!destination) fail(uiMessage('The meter in part {part}, measure {measure} needs a compatible destination.', { part: partId, measure: measure.measureIndex + 1 }));
      const attributes = document.createElement('attributes'); attributes.appendChild(time.cloneNode(true));
      place(destination!.id, measure.measureIndex, entry.before, entry.divisions, attributes);
    }
    const tempos = controls.filter(value => value.key === 'tempo');
    const originalSound = element.localName === 'sound' ? element : child(element, 'sound');
    const globalSoundAttributes = ['dacapo', 'segno', 'dalsegno', 'coda', 'tocoda', 'forward-repeat', 'fine'];
    const jump = !!originalSound && globalSoundAttributes.some(name => originalSound.hasAttribute(name));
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
        for (const attribute of Array.from(sound.attributes)) if (!['tempo', 'time-only', 'id', 'divisions', ...globalSoundAttributes].includes(attribute.name)) sound.removeAttribute(attribute.name);
        for (const item of childElements(sound)) if (item.localName !== 'offset') sound.removeChild(item);
        const metronomeTiming = copy.localName === 'direction' && childElements(copy, 'direction-type').some(type => child(type, 'metronome')) && (child(sound, 'offset') || sound.hasAttribute('time-only'));
        if (!sound.hasAttribute('tempo') && !globalSoundAttributes.some(name => sound.hasAttribute(name)) && !metronomeTiming) sound.parentNode!.removeChild(sound);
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
      const marks = childElements(element).filter(value => ['segno', 'coda', 'repeat', 'ending'].includes(value.localName!));
      if (!marks.length && !element.hasAttribute('segno') && !element.hasAttribute('coda')) continue;
      const destination = childElements(target, 'measure')[measure.measureIndex]!;
      const location = element.getAttribute('location') ?? 'right';
      const destinationIndex = indexMusicXml(document).measures.find(value => value.partId === targetId && value.measureIndex === measure.measureIndex)!;
      let barline = destinationIndex.entries.find(value => value.node.nodeType === 1 && (value.node as Element).localName === 'barline' && ((value.node as Element).getAttribute('location') ?? 'right') === location && (location !== 'middle' || value.before.equals(entry.before)))?.node as Element | undefined;
      if (!barline) {
        barline = element.cloneNode(false) as Element;
        if (location === 'left') destination.insertBefore(barline, destination.firstChild);
        else if (location === 'middle') place(targetId, measure.measureIndex, entry.before, entry.divisions, barline);
        else destination.appendChild(barline);
      } else {
        for (const name of ['segno', 'coda', 'divisions']) if (element.hasAttribute(name)) {
          if (barline.hasAttribute(name) && barline.getAttribute(name) !== element.getAttribute(name)) fail(uiMessage('The repeat in part {part}, measure {measure} conflicts with the destination.', { part: partId, measure: measure.measureIndex + 1 }));
          barline.setAttribute(name, element.getAttribute(name)!);
        }
        const id = element.getAttribute('id');
        if (id && incoming.has(id)) {
          if (barline.hasAttribute('id') && barline.getAttribute('id') !== id) fail(uiMessage('The repeat in part {part}, measure {measure} conflicts with the destination.', { part: partId, measure: measure.measureIndex + 1 }));
          barline.setAttribute('id', id);
        }
      }
      const sameMark = (left: Element, right: Element) => {
        if (left.localName === 'repeat') return left.getAttribute('direction') === right.getAttribute('direction') && (left.getAttribute('times') ?? '2') === (right.getAttribute('times') ?? '2') && left.getAttribute('after-jump') === right.getAttribute('after-jump');
        if (left.localName === 'ending') return left.getAttribute('type') === right.getAttribute('type') && (left.getAttribute('number') ?? '').split(',').map(value => value.trim()).join(',') === (right.getAttribute('number') ?? '').split(',').map(value => value.trim()).join(',');
        return left.toString() === right.toString();
      };
      const order = ['bar-style', 'footnote', 'level', 'wavy-line', 'segno', 'coda', 'fermata', 'ending', 'repeat'];
      for (const mark of marks) {
        const existing = child(barline, mark.localName!);
        if (existing && sameMark(existing, mark) && !needed(mark)) continue;
        if (existing) fail(uiMessage('The repeat in part {part}, measure {measure} conflicts with the destination.', { part: partId, measure: measure.measureIndex + 1 }));
        const before = childElements(barline).find(value => order.indexOf(value.localName!) > order.indexOf(mark.localName!));
        barline.insertBefore(mark.cloneNode(true), before ?? null);
      }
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
}
