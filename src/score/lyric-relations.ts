import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import type { indexMusicXml, IndexedScoreNote } from './index.js';
import { childElements } from './xml.js';

export interface LyricEndpoint { element: Element; note: IndexedScoreNote; type: string; order: number }
export function lyricVerse(element: Element): string { return element.getAttribute('number') ?? '1'; }
export function lyricLane(note: IndexedScoreNote): string {
  return JSON.stringify([note.view.partId, note.view.staff, note.view.voice]);
}

/** An empty copied endpoint may be detached together with its otherwise unadorned lyric. */
export function plainLyricEndpoint(lyric: Element, extend: Element) {
  return Array.from(lyric.attributes).every(a => !a.namespaceURI && ['number','id'].includes(a.name)) &&
    Array.from(lyric.childNodes).every(n => n === extend || n.nodeType === 3 && !n.nodeValue?.trim()) &&
    Array.from(extend.attributes).every(a => !a.namespaceURI && a.name === 'type') &&
    Array.from(extend.childNodes).every(n => n.nodeType === 3 && !n.nodeValue?.trim());
}

/** Same-staff extends have first claim. A complete, single open chain can also document a historical staff change. */
export function lyricExtensions(index: ReturnType<typeof indexMusicXml>) {
  const groups = new Map<string, LyricEndpoint[]>(), spans: LyricEndpoint[][] = [], unresolved: LyricEndpoint[] = [];
  for (const note of index.notes.values()) for (const lyric of childElements(note.element, 'lyric')) for (const element of childElements(lyric, 'extend')) {
    const type = element.getAttribute('type');
    if (!type || !['start','continue','stop'].includes(type)) continue;
    const key = JSON.stringify([note.view.partId, note.view.voice, lyricVerse(lyric)]);
    const group = groups.get(key) ?? [];
    group.push({ element, note, type, order: group.length }); groups.set(key, group);
  }
  function split(events: LyricEndpoint[]) {
    const complete: LyricEndpoint[][] = [], loose: LyricEndpoint[] = [];
    let pending: LyricEndpoint[] = [], ambiguous = false;
    for (const event of events) {
      if (event.type === 'start' && !pending.length) { pending = [event]; ambiguous = false; continue; }
      if (!pending.length) { loose.push(event); continue; }
      if (event.type === 'start' || event.note.view.at === pending.at(-1)!.note.view.at) ambiguous = true;
      pending.push(event);
      if (event.type === 'stop') {
        if (ambiguous) loose.push(...pending); else complete.push(pending);
        pending = [];
      }
    }
    return { complete, loose: [...loose, ...pending] };
  }
  for (const group of groups.values()) {
    group.sort((a,b) => new Fraction(a.note.view.at).compare(b.note.view.at) || a.order - b.order);
    const staves = new Map<number, LyricEndpoint[]>();
    for (const event of group) { const events = staves.get(event.note.view.staff) ?? []; events.push(event); staves.set(event.note.view.staff, events); }
    const local = [...staves.values()].flatMap(events => split(events).complete);
    const ordered = split(group);
    if (!ordered.loose.length && local.reduce((n,span) => n+span.length,0) !== group.length) {
      spans.push(...ordered.complete); continue;
    }
    const owners = new Map(local.flatMap(span => span.map(e => [e,span] as const)));
    const claimed = new Set<LyricEndpoint>();
    function claim(span: LyricEndpoint[]) { spans.push(span); span.forEach(e => claimed.add(e)); }
    // A unique historical chain can leave a staff and return through a continuation.
    if (staves.size > 1) for (const span of ordered.complete) {
      if (span.every(e => e.note.view.staff === span[0]!.note.view.staff)) continue;
      const members = new Set(span);
      if (span.every(e => owners.get(e)?.every(p => members.has(p)) ?? true)) claim(span);
    }
    for (const span of local) if (!span.some(e => claimed.has(e))) claim(span);
    unresolved.push(...group.filter(e => !claimed.has(e)));
  }
  return { spans, unresolved };
}
