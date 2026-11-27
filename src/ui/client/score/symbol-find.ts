import Fraction from 'fraction.js';
import type { indexScoreView } from '../../../score/index.js';
import { tremoloOperations } from '../../../score/note-span-rhythm.js';
import type { DirectionPosition } from '../../../score/annotation-types.js';
import type { ScoreOwnerEdit, ScorePosition } from '../../../score/types.js';

export interface SymbolFindEntry {
  id: string;
  kind: 'single' | 'paired';
  position: ScorePosition;
  end: DirectionPosition;
  strokes: number | undefined;
  removable: boolean;
}
export function indexScoreSymbolFind(index: ReturnType<typeof indexScoreView>) {
  const parts = new Map(index.view.parts.map((part, i) => [part.id, i]));
  const entries: SymbolFindEntry[] = [];
  for (const a of index.view.annotations) {
    const position = a.position;
    if (!a.id || index.annotations.ambiguousIds.has(a.id) || position.staff === null || position.voice === null) continue;
    const start = { ...position, staff: position.staff, voice: position.voice };
    if (a.kind === 'note-mark' && a.mark?.type === 'tremolo') {
      entries.push({ id: a.id, kind: 'single', position: start, end: start,
        strokes: a.mark.strokes, removable: true });
    } else if (a.kind === 'paired-tremolo') {
      const end = a.endpoints.find(e => e.id === a.endEndpointId)!.position;
      const operations = tremoloOperations(index, a);
      entries.push({ id: a.id, kind: 'paired', position: start, end,
        strokes: operations.strokes ? a.strokes : undefined, removable: operations.remove });
    }
  }
  entries.sort((a, b) => parts.get(a.position.partId)! - parts.get(b.position.partId)!
    || a.position.staff - b.position.staff || a.position.measureIndex - b.position.measureIndex
    || new Fraction(a.position.offset).compare(b.position.offset));
  return { entries, byId: new Map(entries.map(entry => [entry.id, entry])), measures: Math.max(0, ...index.view.parts.map(part => part.measures.length)) };
}
export interface SymbolCriteria { kind: string; part: string; staff: string; voice?: string; from: string; to: string }
export function matchScoreSymbols(entries: readonly SymbolFindEntry[], criteria: SymbolCriteria) {
  return entries.filter(e => (!criteria.kind || e.kind === criteria.kind)
    && [e.position, e.end].every(p => (!criteria.part || p.partId === criteria.part)
      && (!criteria.staff || p.staff === Number(criteria.staff)) && (criteria.voice === undefined || p.voice === criteria.voice)
      && (!criteria.from || p.measureIndex + 1 >= Number(criteria.from))
      && (!criteria.to || p.measureIndex + 1 <= Number(criteria.to))));
}
export function strokeEdits(entries: readonly SymbolFindEntry[], strokes: number): ScoreOwnerEdit[] {
  return entries.filter(entry => entry.strokes !== strokes).map(entry => ({
    type: 'update-annotation', annotationId: entry.id, change: entry.kind === 'paired'
      ? { kind: 'paired-tremolo', strokes } : { kind: 'note-mark', mark: { type: 'tremolo', strokes } },
  }));
}
