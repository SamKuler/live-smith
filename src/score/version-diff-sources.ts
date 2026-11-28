import Fraction from 'fraction.js';
import TinyQueue from 'tinyqueue';
import { throwIfAborted } from '../runtime/host.js';
import { readNativeScoreInfo, type NativeScoreInfo } from './document-info-version-diff.js';
import type { DirectionPosition } from './annotation-types.js';
import { contextAt, indexMusicXml, type IndexedScoreMeasure } from './index.js';
import type { ScoreOwnerDocument } from './project.js';
import { ScoreError, type ScoreDocument, type ScorePart, type ScorePosition } from './types.js';
import { parseMusicXml } from './xml.js';

export interface ScoreVersionDiffOptions { offset?: number; limit?: number; signal?: AbortSignal }
export interface VersionDiffSource { id?: string; index: number; document: ScoreDocument }

export function versionDiffSources(owner: ScoreOwnerDocument): VersionDiffSource[] {
  return owner.version === 3 ? owner.sources.map(({ id, document }, index) => ({ id, index, document })) : [{ index: 0, document: owner }];
}

export function pairVersionDiffSources(before: ScoreOwnerDocument, after: ScoreOwnerDocument) {
  const base = versionDiffSources(before);
  const remaining = new Map(base.map(source => [source.id, source]));
  const pairs = versionDiffSources(after).map(source => {
    const match = remaining.get(source.id);
    remaining.delete(source.id);
    return { before: match, after: source };
  });
  // Promotion retains the original leaf in slot zero, including after an undo and a fresh promotion.
  if (!pairs[0]!.before && remaining.delete(base[0]!.id)) pairs[0]!.before = base[0]!;
  return [...pairs, ...Array.from(remaining.values(), source => ({ before: source, after: undefined }))];
}

export function indexVersionDiffSource(source: VersionDiffSource, documentInfo?: NativeScoreInfo) {
  const xml = parseMusicXml(source.document.xml);
  documentInfo?.set(source.id, readNativeScoreInfo(source.index, xml.documentElement!));
  const index = indexMusicXml(xml);
  const parts = new Map<string, { part: ScorePart; partIndex: number; measures: typeof index.measures }>();
  let cursor = 0;
  for (const [partIndex, part] of index.view.parts.entries()) {
    parts.set(part.id, { part, partIndex, measures: index.measures.slice(cursor, cursor + part.measures.length) });
    cursor += part.measures.length;
  }
  return { ...index, root: xml.documentElement!, source, parts };
}

export type VersionDiffSourceIndex = ReturnType<typeof indexVersionDiffSource>;

export function sourcePartAddress(index: VersionDiffSourceIndex, partId: string) {
  const { part, partIndex } = index.parts.get(partId)!;
  const { id, index: sourceIndex } = index.source;
  return { ...(id === undefined ? {} : { sourceId: id }), sourceName: index.view.title,
    sourceIndex, partName: part.name, partIndex };
}

export interface ScoreNotationDiffNativeAddress extends DirectionPosition, ReturnType<typeof sourcePartAddress> {
  at: string;
  measureNumber: string;
  repeatedMeasureNumber: boolean;
}

export function normalizeDiffMarkPosition(position: DirectionPosition, measure: IndexedScoreMeasure): DirectionPosition {
  const { staff, offset } = position;
  const point = new Fraction(offset);
  const count = contextAt(measure, point.compare(0) < 0 ? new Fraction(0) : point, 1).staffCount;
  return { ...position, offset: point.toFraction(),
    staff: staff !== null && Number.isSafeInteger(staff) && staff > 0 && staff <= count ? staff : null };
}

export function comparisonCanvasPosition(measure: IndexedScoreMeasure, position: DirectionPosition): ScorePosition {
  const normalized = normalizeDiffMarkPosition(position, measure);
  const offset = new Fraction(normalized.offset);
  return { ...normalized, offset: offset.compare(0) < 0 ? '0' : normalized.offset, staff: normalized.staff ?? 1, voice: normalized.voice ?? '1' };
}

export function nativeDiffAddress(index: VersionDiffSourceIndex, position: DirectionPosition, at: string): ScoreNotationDiffNativeAddress {
  const part = index.parts.get(position.partId)!;
  const measureNumber = part.part.measures[position.measureIndex]!.number;
  return { ...sourcePartAddress(index, position.partId), ...normalizeDiffMarkPosition(position, part.measures[position.measureIndex]!), at, measureNumber,
    repeatedMeasureNumber: part.part.measures.some((measure, index) => index !== position.measureIndex && measure.number === measureNumber) };
}

export function versionDiffPage<T>(options: ScoreVersionDiffOptions, order: (a: T, b: T) => number) {
  const { offset = 0, limit = 64, signal } = options;
  throwIfAborted(signal);
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 256)
    throw new ScoreError('invalid-edit', 'Choose a nonnegative score offset and a page size from 1 to 256.');
  // Keep the sorted prefix through the end of the requested page.
  const prefix = new TinyQueue<T>([], (a, b) => order(b, a));
  let total = 0;
  return {
    offset,
    add(change: T) {
      total++;
      if (prefix.length === offset + limit) {
        if (order(change, prefix.peek()!) >= 0) return;
        prefix.pop();
      }
      prefix.push(change);
    },
    result<Row>(present: (change: T) => Row) {
      const rows: Row[] = [];
      while (prefix.length > offset) rows.push(present(prefix.pop()!));
      return { offset, limit, total, ...(offset + limit < total ? { nextOffset: offset + limit } : {}), rows: rows.reverse() };
    },
  };
}
