import { lyricExtensions, plainLyricEndpoint } from './lyric-relations.js';
import Fraction from 'fraction.js';
import { randomUUID } from 'node:crypto';
import type { Attr, Document, Element } from '@xmldom/xmldom';
import { indexMusicXml, type IndexedScoreNote } from './index.js';
import { measureKey, measureTimeline } from './measure-timeline.js';
import { childElements, definesStandardXmlId, directText, localReferenceId, xmlAddressOwners, XML_NAMESPACE } from './xml.js';
import { isNoteSpanMark } from './symbol-span-index.js';
import { assignSpanNumber } from './annotation-spans.js';
import { transformError } from './event-transform.js';
import type { AnnotationEndpoint, SpanAnnotation } from './annotation-types.js';

interface Endpoint { element: Element; note: IndexedScoreNote; type: string; order: number }
interface Span { kind: string; endpoints: Endpoint[]; fixed?: { element: Element; at: Fraction; partId: string; measureIndex: number; rightBoundary: boolean }[] }
const walk = (element: Element): Element[] => [element, ...childElements(element).flatMap(walk)];
const uid = () => `ls-copy-${randomUUID()}`;
function spanKey(endpoint: Endpoint) {
  const e = endpoint.element, n = endpoint.note.view;
  const scope = ['tremolo', 'hammer-on', 'pull-off'].includes(e.localName!) ? [n.voice, e.getAttribute('number') ?? '1'] : [e.getAttribute('number') ?? '1'];
  return JSON.stringify([n.partId, e.localName, ...scope]);
}
function spansIn(index: ReturnType<typeof indexMusicXml>): { spans: Span[]; unresolved: Endpoint[] } {
  const endpoints: Endpoint[] = [];
  for (const note of index.notes.values()) for (const element of walk(note.element)) if (element.namespaceURI === note.element.namespaceURI && element.localName !== 'extend' && isNoteSpanMark(element)) {
    const type = element.getAttribute('type') ?? '';
    if (['start', 'stop', 'continue'].includes(type)) endpoints.push({ element, note, type, order: endpoints.length });
  }
  const groups = new Map<string, Endpoint[]>();
  for (const endpoint of endpoints) { const key = spanKey(endpoint), group = groups.get(key) ?? []; group.push(endpoint); groups.set(key, group); }
  const slurs = index.annotations.endpoints.filter(e => (e.view as AnnotationEndpoint).spanKind === 'slur');
  const indexedEndpoint = (id: string): Endpoint => { const entry = slurs.find(e => e.view.id === id)!; return { element: entry.element, note: entry.note!, type: (entry.view as AnnotationEndpoint).type, order: entry.order }; };
  const spans: Span[] = index.annotations.annotations.filter(e => e.view.kind === 'slur').map(e => { const view = e.view as SpanAnnotation; return { kind: 'slur', endpoints: [view.startEndpointId, ...view.continueEndpointIds, view.endEndpointId].map(indexedEndpoint) }; });
  const unresolved: Endpoint[] = slurs.filter(e => !(e.view as AnnotationEndpoint).spanId).map(e => indexedEndpoint(e.view.id));
  const lyrics = lyricExtensions(index);
  spans.push(...lyrics.spans.map(endpoints => ({kind:'extend',endpoints}))); unresolved.push(...lyrics.unresolved);
  for (const group of groups.values()) {
    group.sort((a, b) => new Fraction(a.note.view.at).compare(b.note.view.at) || a.order - b.order);
    let open: Endpoint[] = [];
    for (const endpoint of group) {
      if (endpoint.type === 'start') {
        if (open.length) unresolved.push(...open);
        open = [endpoint];
      } else if (open.length) {
        open.push(endpoint);
        if (endpoint.type === 'stop') { spans.push({ kind: endpoint.element.localName!, endpoints: open }); open = []; }
      } else unresolved.push(endpoint);
    }
    unresolved.push(...open);
  }
  for (const span of spans.filter(s => s.kind === 'wavy-line')) {
    const first = span.endpoints[0]!, last = span.endpoints.at(-1)!;
    span.fixed = index.measures.filter(m => m.partId === first.note.view.partId).flatMap(measure => measure.entries.flatMap(entry => {
      if (entry.node.nodeType !== 1 || (entry.node as Element).localName !== 'barline') return [];
      const barline = entry.node as Element, at = measure.start.add(barline.getAttribute('location') === 'left' ? 0 : barline.getAttribute('location') === 'middle' ? entry.before : measure.span);
      return childElements(barline, 'wavy-line').filter(e => (e.getAttribute('number') ?? '1') === (first.element.getAttribute('number') ?? '1') && at.compare(first.note.view.at) >= 0 && at.compare(last.note.view.at) <= 0).map(element => ({ element, at, partId: measure.partId, measureIndex: measure.measureIndex, rightBoundary: !['left','middle'].includes(barline.getAttribute('location')??'right') }));
    }));
  }
  return { spans, unresolved };
}

export function assertRemovableGraceRelations(index:ReturnType<typeof indexMusicXml>,note:IndexedScoreNote):void {
  const relations=spansIn(index);
  if (relations.unresolved.some(e=>e.note===note) || relations.spans.some(s=>s.endpoints.some(e=>e.note===note) && !['slur','slide','hammer-on','pull-off','tremolo'].includes(s.kind))) {
    transformError('Resolve the grace note’s markings before changing its owner.');
  }
}

export interface OverwriteMarkPosition { partId: string; at: string }

function markOwners(index: ReturnType<typeof indexMusicXml>) {
  let clock: ReturnType<typeof measureTimeline> | undefined;
  const owners = new Map<Element, { noteId: string; position: OverwriteMarkPosition; value: string }>();
  for (const { view, element } of index.notes.values()) {
    const marks = childElements(element).flatMap(child => {
      if (child.namespaceURI !== element.namespaceURI) return [];
      if (child.localName === 'notations') return Array.from(child.getElementsByTagName('*'));
      return ['lyric', 'grace', 'tie', 'beam'].includes(child.localName!) ? walk(child) : [];
    });
    if (!marks.length) continue;
    clock ??= measureTimeline(index);
    const measure = clock.measureMap.get(measureKey(view.partId, view.measureIndex))!;
    const position = { partId: view.partId, at: clock.at(measure, new Fraction(view.at)).toFraction() };
    for (const mark of marks) {
      const attributes = Array.from(mark.attributes, attr => [attr.name, attr.value]);
      owners.set(mark, { noteId: view.id, position, value: JSON.stringify([attributes, directText(mark)]) });
    }
  }
  return owners;
}

/** Check paired markup against its surviving XML owners and expose their locations for cropped edits. */
export function captureOverwriteMarks(before: ReturnType<typeof indexMusicXml>) {
  const owners = markOwners(before);
  if (!owners.size) return;
  const original = spansIn(before);
  return (after: ReturnType<typeof indexMusicXml>): OverwriteMarkPosition[] => {
    const next = markOwners(after), changed = new Set<Element>(), locations = new Map<string, OverwriteMarkPosition>();
    const include = (position: OverwriteMarkPosition) => locations.set(JSON.stringify(position), position);
    for (const [mark, old] of owners) {
      const target = next.get(mark);
      if (target?.noteId === old.noteId && target.value === old.value &&
          target.position.at === old.position.at && target.position.partId === old.position.partId) continue;
      changed.add(mark);
      include(old.position);
      if (target) include(target.position);
    }
    const fail = () => transformError('Resolve the note’s marking endpoints before overwriting its attack.');
    if (original.unresolved.some(endpoint => changed.has(endpoint.element))) fail();
    const surviving = original.spans.filter(span => span.endpoints.some(endpoint => changed.has(endpoint.element)) &&
      span.endpoints.some(endpoint => next.has(endpoint.element)));
    if (surviving.length) {
      const actual = new Map(spansIn(after).spans.map(span => [span.endpoints[0]!.element, span]));
      for (const span of surviving) {
        const current = actual.get(span.endpoints[0]!.element);
        if (!current || current.endpoints.length !== span.endpoints.length ||
            !span.endpoints.every((endpoint, i) => current.endpoints[i]!.element === endpoint.element) ||
            span.fixed?.some(fixed => !current.fixed?.some(item => item.element === fixed.element))) fail();
      }
    }
    return [...locations.values()];
  };
}

/** Copy only standard identities; foreign id/ref pairs remain opaque, intact payloads. */
export function prepareTransformXml(document: Document, index: ReturnType<typeof indexMusicXml>, selected: ReadonlySet<string>, mode: 'move' | 'copy', destination: Document = document) {
  if (destination !== document && mode !== 'copy') transformError('Cross-document transforms must copy their source.');
  const relations = spansIn(index), destinationRelations = destination === document ? relations : spansIn(indexMusicXml(destination)), copies = new Map<Element, Element>(), noteCopies = new Map<string, Element>();
  const selectedEndpoint = (endpoint: Endpoint) => selected.has(endpoint.note.view.id);
  const unresolved = relations.unresolved.filter(selectedEndpoint);
  if (unresolved.length) transformError('Select notes with complete, paired marking endpoints.');
  if (mode === 'copy') for (const id of selected) {
    const source = index.notes.get(id)!.element, clone = source.cloneNode(true) as Element;
    const sourceElements = walk(source), cloneElements = walk(clone);
    sourceElements.forEach((e, i) => copies.set(e, cloneElements[i]!)); noteCopies.set(id, clone);
  }
  const complete: Span[] = [];
  for (const span of relations.spans) {
    const involved = span.endpoints.filter(selectedEndpoint);
    if (!involved.length) continue;
    if (mode === 'copy' && involved.length !== span.endpoints.length) {
      for (const endpoint of involved) {
        const copy = copies.get(endpoint.element)!, parent = copy.parentNode as Element;
        if (span.kind === 'extend' && !childElements(parent,'text').length) {
          if (!plainLyricEndpoint(parent,copy)) transformError('Copy the complete lyric extension to retain its engraving and annotation data.');
          parent.parentNode!.removeChild(parent);
        } else parent.removeChild(copy);
      }
    } else {
      complete.push(span);
      if (mode === 'copy') for (const fixed of span.fixed ?? []) {
        const clone = fixed.element.cloneNode(true) as Element;
        walk(fixed.element).forEach((element, i) => copies.set(element, walk(clone)[i]!));
      }
    }
  }
  const cloneRoots = [...noteCopies.values(), ...complete.flatMap(span => (span.fixed ?? []).map(fixed => copies.get(fixed.element)!))];
  const references: { origin: Element; attr: Attr; id: string; target: Element | null | undefined }[] = [];
  if (mode === 'copy') {
    const originalDefinitions = xmlAddressOwners(walk(document.documentElement!)), newIds = new Map<string, string>();
    for (const origin of copies.keys()) for (const attr of Array.from(origin.attributes)) {
      const id = localReferenceId(attr);
      if (id) references.push({ origin, attr, id, target: originalDefinitions.get(id) });
    }
    const copiedId = (id: string) => {
      if (!originalDefinitions.get(id)) transformError('This score contains duplicate notation identifiers. Correct them in the source MusicXML before copying.');
      if (!newIds.has(id)) newIds.set(id, uid()); return newIds.get(id)!;
    };
    for (const clone of cloneRoots) for (const e of walk(clone)) {
      if (definesStandardXmlId(e) && e.hasAttribute('id')) e.setAttribute('id', copiedId(e.getAttribute('id')!));
      if (e.hasAttributeNS(XML_NAMESPACE, 'id')) e.setAttributeNS(XML_NAMESPACE, 'xml:id', copiedId(e.getAttributeNS(XML_NAMESPACE, 'id')!));
    }
  }
  function writeCopyReferences(present: ReadonlySet<Element> | ReadonlyMap<Element, number>, includeOriginals: boolean, fixedAddresses?: ReadonlyMap<string, Element | null>) {
    if (!references.length && !fixedAddresses?.size) return;
    const addresses = xmlAddressOwners(present.keys());
    for (const [id, owner] of fixedAddresses ?? []) {
      if (!owner || addresses.get(id) !== owner)
        transformError('Each copied tuplet endpoint needs a unique MusicXML reference address.');
    }
    for (const { origin, attr, id, target } of references) {
      const writer = copies.get(origin)!;
      if (!present.has(writer)) continue;
      const expected = target && (copies.get(target) ?? (includeOriginals ? target : undefined));
      const address = expected && (target!.getAttributeNS(XML_NAMESPACE, 'id') === id
        ? expected.getAttributeNS(XML_NAMESPACE, 'id') : expected.getAttribute('id'));
      if (target === undefined && !addresses.has(id)) continue;
      if (!address || addresses.get(address) !== expected)
        transformError('This MusicXML reference needs a unique destination in the copied material.');
      if (address !== id) writer.setAttributeNS(attr.namespaceURI, attr.name,
        attr.localName === 'href' ? '#' + encodeURIComponent(address) : address);
    }
  }
  return {
    noteCopies, elementCopies: copies,
    writeFragmentReferences() { if (references.length) writeCopyReferences(new Set(cloneRoots.flatMap(walk)), false); },
    fixedRelations: mode === 'copy' ? complete.filter(span => span.fixed?.length).map(span => ({
      endpoints: span.endpoints.map(endpoint => endpoint.note.view.id),
      fixed: span.fixed!.map(item => ({ at: item.at, partId: item.partId, measureIndex: item.measureIndex, rightBoundary:item.rightBoundary, element: copies.get(item.element)! })),
    })) : [],
    finish(fixedAddresses?: ReadonlyMap<string, Element | null>) {
      const after = indexMusicXml(destination), owning = new Map<Element, IndexedScoreNote>();
      for (const note of after.notes.values()) for (const element of walk(note.element)) owning.set(element, note);
      const lyricEnds = complete.some(span => span.kind === 'extend') ? new Map(lyricExtensions(after).spans.map(span => [span[0]!.element,span])) : undefined;
      const copiedFixed = new Map<Span, Element[]>();
      if (mode === 'copy') for (const span of complete) if (span.fixed?.length) {
        const first = span.endpoints[0]!, target = owning.get(copies.get(first.element)!);
        if (!target) transformError('Keep each marking endpoint on a selected note.');
        const delta = new Fraction(target!.view.at).sub(first.note.view.at);
        const elements = span.fixed.map(fixed => {
          const at = fixed.at.add(delta);
          const candidates = after.measures.filter(m => m.partId === target!.view.partId).flatMap(measure => measure.entries.flatMap(entry => {
            if (entry.node.nodeType !== 1 || (entry.node as Element).localName !== 'barline') return [];
            const barline = entry.node as Element;
            const position = measure.start.add(barline.getAttribute('location') === 'left' ? 0 : barline.getAttribute('location') === 'middle' ? entry.before : measure.span);
            return position.equals(at) ? [barline] : [];
          }));
          if (candidates.length !== 1) transformError('The copied continuation needs a matching destination barline.');
          const copy = copies.get(fixed.element)!;
          candidates[0]!.appendChild(copy);
          return copy;
        });
        copiedFixed.set(span, elements);
      }
      const originalSpans = destinationRelations.spans.filter(s => !complete.includes(s));
      const occupied = new Map<string, { first: number; last: number; number: number }[]>();
      const xmlOrder = new Map(walk(destination.documentElement!).map((e, i) => [e, i]));
      const register = (kind: string, endpoints: Element[], number: number) => {
        const first = Math.min(...endpoints.map(e => xmlOrder.get(e)!)), last = Math.max(...endpoints.map(e => xmlOrder.get(e)!));
        const key = `${owning.get(endpoints[0]!)!.view.partId}:${kind}`, values = occupied.get(key) ?? []; values.push({ first, last, number }); occupied.set(key, values);
      };
      for (const span of mode === 'copy' ? destinationRelations.spans : originalSpans) {
        const elements = span.endpoints.map(endpoint => endpoint.element).filter(element => owning.has(element));
        if (elements.length) register(span.kind, elements, Number(elements[0]!.getAttribute('number') ?? 1));
      }
      for (const span of complete) {
        const elements = span.endpoints.map(e => mode === 'copy' ? copies.get(e.element)! : e.element);
        const owners = elements.map(e => owning.get(e));
        if (owners.some(n => !n)) transformError('Keep each marking endpoint on a selected note.');
        const first = owners[0]!, end = owners.at(-1)!;
        if (owners.some(n => n!.view.partId !== first.view.partId) || new Fraction(first.view.at).compare(end.view.at) > 0 || owners.some(n => new Fraction(n!.view.at).compare(first.view.at) < 0 || new Fraction(n!.view.at).compare(end.view.at) > 0)) transformError('Keep paired marking endpoints in time order within one part.');
        const orders = elements.map(e => xmlOrder.get(e)!);
        if (span.kind === 'extend') {
          const paired = lyricEnds!.get(elements[0]!);
          if (paired?.length !== elements.length || paired.some((p,i) => p.element !== elements[i]))
            transformError('Keep the lyric extension on its original voice and verse with unambiguous endpoints.');
        } else if (new Set(elements.map((element, i) => spanKey({ element, note: owners[i]!, type: span.endpoints[i]!.type, order: 0 }))).size !== 1) transformError('Keep paired note markings in the same voice and lyric verse.');
        if (mode === 'move' && span.fixed?.some(e => e.partId !== first.view.partId || e.at.compare(first.view.at) < 0 || e.at.compare(end.view.at) > 0 || xmlOrder.get(e.element)! < Math.min(...orders) || xmlOrder.get(e.element)! > Math.max(...orders))) transformError('Keep continuation markings between their starting and ending notes.');
        if (span.endpoints.slice(1, -1).some((_, i) => orders[i + 1]! < Math.min(orders[0]!, orders.at(-1)!) || orders[i + 1]! > Math.max(orders[0]!, orders.at(-1)!))) transformError('Keep paired marking endpoints in their original note order.');
        if (span.kind === 'slur') assignSpanNumber(destination, 'slur', elements[0]!.getAttribute('id')!, elements.at(-1)!.getAttribute('id')!, elements.slice(1, -1).map(e => e.getAttribute('id')!), Number(elements[0]!.getAttribute('number') ?? 1));
        else if (!['extend', 'tremolo'].includes(span.kind)) {
          const low = Math.min(...orders), high = Math.max(...orders), used = new Set((occupied.get(`${first.view.partId}:${span.kind}`) ?? []).filter(v => v.first <= high && v.last >= low).map(v => v.number));
          const preferred = Number(elements[0]!.getAttribute('number') ?? 1), number = !used.has(preferred) ? preferred : Array.from({ length: 16 }, (_, i) => i + 1).find(n => !used.has(n));
          if (!number) transformError('This interval has too many overlapping markings. Choose another destination.');
          for (const e of [...elements, ...(copiedFixed.get(span) ?? [])]) e.setAttribute('number', String(number)); register(span.kind, elements, number);
        }
      }
      for (const clone of mode === 'copy' ? noteCopies.values() : [...selected].map(id => after.notes.get(id)?.element).filter((e): e is Element => !!e)) for (const e of walk(clone)) {
        if (!e.namespaceURI && ['assess', 'wait', 'other-listen'].includes(e.localName!) && e.hasAttribute('player')) {
          const player = e.getAttribute('player')!, owner = owning.get(e)!, declaration = childElements(destination.documentElement!, 'part-list').flatMap(p => childElements(p, 'score-part')).find(p => p.getAttribute('id') === owner.view.partId);
          if (!declaration || !walk(declaration).some(n => n.localName === 'player' && !n.namespaceURI && n.getAttribute('id') === player)) transformError('Choose a destination part that supports the assigned player.');
        }
      }
      writeCopyReferences(xmlOrder, destination === document, fixedAddresses);
    },
  };
}
