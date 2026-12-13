import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import type { indexMusicXml, IndexedScoreNote } from './index.js';
import type { AnnotationEndpoint } from './annotation-types.js';
import { childElements } from './xml.js';
import { isNoteSpanMark } from './symbol-span-index.js';
import { figuredBassLines } from './figured-bass.js';
import { lyricExtensions } from './lyric-relations.js';

export interface Endpoint { element: Element; note: IndexedScoreNote; type: string; order: number }
export interface Span { kind: string; endpoints: Endpoint[]; fixed?: { element: Element; at: Fraction; partId: string; measureIndex: number; rightBoundary: boolean }[] }
const walk = (element: Element): Element[] => [element, ...childElements(element).flatMap(walk)];
export function spanKey(endpoint: Endpoint) {
  const e = endpoint.element, n = endpoint.note.view;
  const scope = ['tremolo', 'hammer-on', 'pull-off'].includes(e.localName!) ? [n.voice, e.getAttribute('number') ?? '1'] : [e.getAttribute('number') ?? '1'];
  return JSON.stringify([n.partId, e.localName, ...scope]);
}
export function spansIn(index: ReturnType<typeof indexMusicXml>): { spans: Span[]; unresolved: Endpoint[] } {
  const native=index.annotations.endpoints.filter(e=>e.note && ((e.view as AnnotationEndpoint).spanKind==='slur' || isNoteSpanMark(e.element)));
  const owned=new Set(native.map(e=>e.element)), byId=new Map(native.map(e=>[e.view.id,e]));
  const indexedEndpoint=(id:string):Endpoint=>{const entry=byId.get(id)!;return {element:entry.element,note:entry.note!,type:(entry.view as AnnotationEndpoint).type,order:entry.order};};
  const endpoints: Endpoint[] = [];
  for (const note of index.notes.values()) for (const element of walk(note.element)) if (element.namespaceURI === note.element.namespaceURI && element.localName !== 'extend' && !owned.has(element) && isNoteSpanMark(element)) {
    const type = element.getAttribute('type') ?? '';
    if (['start', 'stop', 'continue'].includes(type)) endpoints.push({ element, note, type, order: endpoints.length });
  }
  const groups = new Map<string, Endpoint[]>();
  for (const endpoint of endpoints) { const key = spanKey(endpoint), group = groups.get(key) ?? []; group.push(endpoint); groups.set(key, group); }
  const spans:Span[]=index.annotations.annotations.flatMap(entry=>{
    const view=entry.view;
    if(!('startEndpointId'in view) || !byId.has(view.startEndpointId))return [];
    const endpoints=[view.startEndpointId,...view.continueEndpointIds,view.endEndpointId].map(indexedEndpoint);
    return [{kind:endpoints[0]!.element.localName!,endpoints}];
  });
  const unresolved:Endpoint[]=native.filter(e=>!(e.view as AnnotationEndpoint).spanId).map(e=>indexedEndpoint(e.view.id));
  for (const line of figuredBassLines(index.measures)) {
    const endpoints = line.map(({ note, element }, order) => ({
      element, order, type: element.getAttribute('type')!, note: index.notes.get(note.getAttribute('id')!)!,
    }));
    spans.push({ kind: 'figured-bass', endpoints });
  }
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
