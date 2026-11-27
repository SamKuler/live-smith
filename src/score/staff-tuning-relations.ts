import Fraction from 'fraction.js';
import { tieNumber } from './ties.js';
import type { IndexedScoreNote } from './index.js';
import type { TuningIndex } from './staff-tuning-slot.js';

export type StringTechnique = 'hammer-on' | 'pull-off' | 'slide';
type Technique = { kind: StringTechnique; ids: string[] };
const stringTechnique = (kind: string): kind is StringTechnique => kind === 'hammer-on' || kind === 'pull-off' || kind === 'slide';

/** Recover physical dependencies from recorded sustains and the indexed notation endpoints. */
export function tuningRelations(index: TuningIndex, keys: ReadonlyMap<string, string>, staffNotes: ReadonlyMap<string, IndexedScoreNote>) {
  const links = new Map<string, string[]>(), techniques: Technique[] = [], uncertainTie = new Set<string>(), fixedTechnique = new Set<string>();
  function link(a: string, b: string) {
    const peers = links.get(a) ?? [];
    peers.push(b); links.set(a, peers);
  }
  const join = (a: string, b: string) => { link(a, b); link(b, a); };
  const ties = new Map<string, { start: string[]; stop: string[] }>();
  const partId = staffNotes.values().next().value?.view.partId;
  for (const [id, note] of index.notes) {
    if (note.view.partId !== partId) continue;
    for (const edge of ['start', 'stop'] as const) {
      if (tieNumber(note, edge) === undefined) continue;
      const at = edge === 'start' ? new Fraction(note.view.at).add(note.view.duration).toFraction() : note.view.at;
      const key = JSON.stringify([keys.get(id), at]);
      const boundary = ties.get(key) ?? { start: [], stop: [] };
      boundary[edge].push(id);
      ties.set(key, boundary);
    }
  }
  const separate: [string, string][] = [];
  for (const boundary of ties.values()) {
    const start = boundary.start.filter(id => staffNotes.has(id)), stop = boundary.stop.filter(id => staffNotes.has(id));
    if (start.length === 1 && stop.length === 1) {
      const a = start[0]!, b = stop[0]!;
      if (staffNotes.get(a)!.declaredString === staffNotes.get(b)!.declaredString) join(a, b);
      else separate.push([a, b]);
    } else if (!boundary.start.length || !boundary.stop.length || start.length > 1 || stop.length > 1) {
      for (const id of [...start, ...stop]) uncertainTie.add(id);
    }
  }
  for (const { view } of index.annotations.annotations) {
    if (view.kind === 'endpoint' && stringTechnique(view.spanKind) && view.noteId) fixedTechnique.add(view.noteId);
    if (!('endpoints' in view) || !stringTechnique(view.kind)) continue;
    const endpoints = [...view.endpoints].sort((a, b) => new Fraction(a.at).compare(b.at) || a.xmlOrder - b.xmlOrder);
    const ids = endpoints.flatMap(e => e.noteId ? [e.noteId] : []);
    const tabs = ids.map(id => staffNotes.get(id)?.view.tab);
    const complete = tabs.every(tab => tab && tab.string === tabs[0]?.string);
    const playable = complete && ids.every((_, i) => !i || playableStep(view.kind as StringTechnique, tabs[i - 1]!.fret, tabs[i]!.fret));
    if (!playable || ids.length !== endpoints.length) {
      for (const id of ids) fixedTechnique.add(id);
      continue;
    }
    for (const id of ids.slice(1)) join(ids[0]!, id);
    techniques.push({ kind: view.kind, ids });
  }
  return { links, separate, uncertainTie, fixedTechnique, techniques };
}

export function playableStep(kind: StringTechnique, from: number, to: number): boolean {
  if (kind === 'slide') return from > 0 && to > 0 && from !== to;
  return kind === 'hammer-on' ? to > from : from > to;
}
