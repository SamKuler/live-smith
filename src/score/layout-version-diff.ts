import { yieldToHost } from '../runtime/host.js';
import { indexMusicXml } from './index.js';
import { FULL_SCORE_LAYOUT_ID } from './layouts.js';
import { layoutWordLookup, wordKey } from './layout-words.js';
import type { ScoreLayoutDiffMeasure, ScoreLayoutDiffPart, ScoreLayoutDiffSide, ScoreLayoutDiffValue, ScoreNotationDiffRow } from './notation-version-diff.js';
import { projectNotation } from './project-notation.js';
import { initialSourceOccurrenceId, type ScoreOwnerDocument } from './project.js';
import { ScoreError, type ScoreLayout, type ScoreLayoutMeasureRef, type ScoreLayoutWord, type ScorePageSettings } from './types.js';
import { nativeDiffAddress, pairVersionDiffSources, type VersionDiffSourceIndex } from './version-diff-sources.js';
import { parseMusicXml } from './xml.js';

const SCORE_LAYOUT_PAGE_DIFF_FIELDS = ['paper', 'orientation', 'top', 'right', 'bottom', 'left', 'staffSize', 'systemDistance'] as const;

export interface LayoutDiffChange {
  group: 3;
  kind: 'added' | 'removed' | 'modified';
  layoutIndex: number;
  fieldIndex: number;
  present(): ScoreNotationDiffRow;
}

type SourceIndexes = ReadonlyMap<string | undefined, VersionDiffSourceIndex>;

function layoutScoreIndex(owner: ScoreOwnerDocument, sources: SourceIndexes) {
  const projection = owner.version === 3 ? projectNotation(owner, 'stable', 'native-pitch') : undefined;
  const score = projection ? indexMusicXml(parseMusicXml(projection.view.xml, true)).view : sources.get(undefined)!.view;
  const parts = new Map(score.parts.map((part, partIndex) => [part.id, { part, partIndex }]));
  const firstSource = owner.version === 3 ? owner.sources[0]!.id : undefined;
  const firstOccurrence = owner.version === 3
    ? owner.occurrences.find(occurrence => occurrence.sourceId === firstSource && occurrence.id === initialSourceOccurrenceId(firstSource!) && (occurrence.laneId === undefined || occurrence.laneId === occurrence.id))
    : undefined;
  // Only the original occurrence inherits a leaf layout's part IDs during promotion.
  const nativeParts = new Map<string, string>(), displayParts = new Map<string, string>();
  if (projection && firstOccurrence) for (const { id } of sources.get(firstSource)!.view.parts) {
    const display = projection.displayId(firstOccurrence.id, id);
    if (display && parts.has(display)) { nativeParts.set(display, id); displayParts.set(id, display); }
  }
  function nativeBoundary(mark: ScoreLayoutMeasureRef): string | undefined {
    if (!projection) return boundaryKey(mark);
    if (!firstOccurrence) return;
    const partId = nativeParts.get(mark.partId);
    if (!partId) return;
    try {
      const original = projection.measures.originalPosition({ ...mark, offset: '0' });
      const local = projection.measures.local(original.partId, original.measureIndex);
      const window = local.window;
      if (local.occurrence !== firstOccurrence.id || original.offset !== '0' ||
          window && (!window.offset.equals(0) || window.traversal !== 0)) return;
      const display = projection.measures.display(firstOccurrence.id, mark.partId, local.index, '0', window?.traversal, false);
      if (display?.measureIndex === mark.measureIndex && display.offset === '0')
        return boundaryKey({ partId, measureIndex: local.index });
    } catch (error) {
      if (!(error instanceof ScoreError) || error.code !== 'invalid-edit') throw error;
    }
  }
  function part(id: string): ScoreLayoutDiffPart | undefined {
    const entry = parts.get(id);
    if (entry) return { partId: id, partName: entry.part.name, partIndex: entry.partIndex };
  }
  return {
    partIndex(id: string) { return parts.get(id)!.partIndex; },
    part,
    partFromNative(id: string) {
      const display = projection ? displayParts.get(id) : id;
      if (display !== undefined) return part(display);
    },
    measure(ref: ScoreLayoutMeasureRef): ScoreLayoutDiffMeasure | undefined {
      const entry = parts.get(ref.partId), measureNumber = entry?.part.measures[ref.measureIndex]?.number;
      if (!entry || measureNumber === undefined) return;
      return { partId: ref.partId, measureIndex: ref.measureIndex, partName: entry.part.name, partIndex: entry.partIndex, measureNumber,
        repeatedMeasureNumber: entry.part.measures.some((measure, index) => index !== ref.measureIndex && measure.number === measureNumber) };
    },
    nativePart(id: string) { return projection ? nativeParts.get(id) : id; },
    nativeBoundary,
  };
}

function boundaryKey(measure: ScoreLayoutMeasureRef) { return JSON.stringify([measure.partId, measure.measureIndex]); }

function layoutWordReader(sources: SourceIndexes) {
  const readers = new Map<string | undefined, ReturnType<typeof layoutWordLookup>>();
  return (ref: ScoreLayoutWord) => {
    const index = sources.get(ref.sourceId)!;
    let reader = readers.get(ref.sourceId);
    if (!reader) {
      reader = layoutWordLookup(() => index);
      readers.set(ref.sourceId, reader);
    }
    const word = reader({ annotationId: ref.annotationId })!.mark;
    return { address: nativeDiffAddress(index, word.position, word.at), text: word.text };
  };
}

/** Exact keys are comparable within the same address domain. Promotion can establish a unique native match. */
async function pairAddresses<T>(
  before: readonly T[], after: readonly T[], key: (value: T) => string, signal?: AbortSignal,
  alignment?: { sharedAddressDomain: boolean; nativeKey: ((value: T, baseline: boolean) => string | undefined) | undefined },
) {
  const remaining = new Map<string, T>(), unmatched = new Map<string, T>();
  let work = 0;
  const pause = () => ++work % 256 === 0;
  for (const value of before) {
    if (pause()) await yieldToHost(signal);
    remaining.set(key(value), value);
  }
  const pairs: { before?: T; after: T }[] = [];
  for (const value of after) {
    if (pause()) await yieldToHost(signal);
    const address = key(value);
    const prior = alignment?.sharedAddressDomain === false ? undefined : remaining.get(address);
    if (prior === undefined) {
      unmatched.set(address, value);
      pairs.push({ after: value });
    } else {
      remaining.delete(address);
      pairs.push({ before: prior, after: value });
    }
  }
  const nativeKey = alignment?.nativeKey;
  if (nativeKey) {
    const native = new Map<string, T | null>(), counts = new Map<string, number>();
    for (const value of remaining.values()) {
      if (pause()) await yieldToHost(signal);
      const address = nativeKey(value, true);
      if (address !== undefined) native.set(address, native.has(address) ? null : value);
    }
    for (const value of unmatched.values()) {
      if (pause()) await yieldToHost(signal);
      const address = nativeKey(value, false);
      if (address !== undefined) counts.set(address, (counts.get(address) ?? 0) + 1);
    }
    for (const pair of pairs) {
      if (pause()) await yieldToHost(signal);
      if (pair.before !== undefined) continue;
      const address = nativeKey(pair.after, false);
      const value = address !== undefined && counts.get(address) === 1 ? native.get(address) : undefined;
      if (value !== undefined && value !== null) {
        pair.before = value;
        remaining.delete(key(value));
      }
    }
  }
  return [...pairs, ...Array.from(remaining.values(), value => ({ before: value, after: undefined }))];
}

function pageField<Field extends typeof SCORE_LAYOUT_PAGE_DIFF_FIELDS[number]>(
  page: ScorePageSettings | undefined, field: Field,
): ScoreLayoutDiffValue[Field] {
  if (!page) return null;
  return (field in page.margins ? page.margins[field as keyof ScorePageSettings['margins']]
    : page[field as Exclude<Field, keyof ScorePageSettings['margins']>]) as ScoreLayoutDiffValue[Field];
}

type LayoutRow = Extract<ScoreNotationDiffRow, { category: 'layout' }>;
type Boundary = NonNullable<ScoreLayoutDiffSide['target']['boundary']>;
const breakMode = (layout: ScoreLayout) => layout.breaks === undefined ? 'inherited' : 'custom';

export async function compareScoreLayouts(
  before: ScoreOwnerDocument, after: ScoreOwnerDocument, beforeSources: SourceIndexes, afterSources: SourceIndexes,
  wordPairs: ReadonlyMap<string, string>, count: (change: LayoutDiffChange) => void, signal?: AbortSignal,
) {
  const entries = (owner: ScoreOwnerDocument) => (owner.layouts ?? []).filter(layout => layout.id !== FULL_SCORE_LAYOUT_ID);
  const old = entries(before), next = entries(after);
  const oldOrder = new Map(old.map((layout, index) => [layout.id, index]));
  const nextOrder = new Map(next.map((layout, index) => [layout.id, index]));
  const names = (layouts: ScoreLayout[]) => {
    const counts = new Map<string, number>();
    for (const layout of layouts) counts.set(layout.name, (counts.get(layout.name) ?? 0) + 1);
    return counts;
  };
  const oldNames = names(old), nextNames = names(next);
  const indexed = (layout: ScoreLayout) => !!(layout.partIds?.length || layout.breaks?.length || layout.multiMeasureRests?.splitBefore.length);
  const needScoreIndex = old.some(layout => nextOrder.has(layout.id) && indexed(layout)) || next.some(layout => oldOrder.has(layout.id) && indexed(layout));
  await yieldToHost(signal);
  const aScore = needScoreIndex ? layoutScoreIndex(before, beforeSources) : undefined;
  await yieldToHost(signal);
  const bScore = needScoreIndex ? layoutScoreIndex(after, afterSources) : undefined;
  const sharedAddressDomain = (before.version === 3) === (after.version === 3);
  const aFirst = before.version === 3 ? before.sources[0]!.id : undefined, bFirst = after.version === 3 ? after.sources[0]!.id : undefined;
  const calibrate = aFirst !== bFirst && pairVersionDiffSources(before, after)
    .some(pair => pair.before?.index === 0 && pair.after?.index === 0);
  const aWord = layoutWordReader(beforeSources), bWord = layoutWordReader(afterSources);
  const pairedBefore = new Map([...wordPairs].map(([oldKey, newKey]) => [newKey, oldKey]));
  for (const [layoutIndex, pair] of (await pairAddresses(old, next, layout => layout.id, signal)).entries()) {
    await yieldToHost(signal);
    const a = pair.before, b = pair.after;
    let fieldIndex = 0;
    function emit(kind: LayoutDiffChange['kind'], present: () => LayoutRow) {
      count({ group: 3, kind, layoutIndex, fieldIndex: fieldIndex++, present });
    }
    function side(layout: ScoreLayout, baseline: boolean, boundary?: Boundary): ScoreLayoutDiffSide {
      return { target: { kind: 'layout', layoutId: layout.id, ...(boundary ? { boundary } : {}) },
        layoutIndex: (baseline ? oldOrder : nextOrder).get(layout.id)!, name: layout.name, repeatedName: (baseline ? oldNames : nextNames).get(layout.name)! > 1 };
    }
    if (!a || !b) {
      if (a) emit('removed', () => ({ category: 'layout', field: 'layout', kind: 'removed', before: { ...side(a, true), value: null } }));
      if (b) emit('added', () => ({ category: 'layout', field: 'layout', kind: 'added', after: { ...side(b, false), value: null } }));
      continue;
    }
    function modify<Field extends Exclude<keyof ScoreLayoutDiffValue, 'layout'>>(
      field: Field, oldValue: () => ScoreLayoutDiffValue[Field], newValue: () => ScoreLayoutDiffValue[Field],
      oldBoundary?: Boundary, newBoundary?: Boundary,
    ) {
      emit('modified', () => ({ category: 'layout', kind: 'modified', field, before: { ...side(a!, true, oldBoundary), value: oldValue() },
        after: { ...side(b!, false, newBoundary), value: newValue() } } as LayoutRow));
    }
    if (a.name !== b.name) modify('name', () => a.name, () => b.name);
    if (!!a.partIds !== !!b.partIds) modify('member-mode', () => a.partIds ? 'selected' : 'all', () => b.partIds ? 'selected' : 'all');
    const partPairs = await pairAddresses(a.partIds ?? [], b.partIds ?? [], id => id, signal, {
      sharedAddressDomain,
      nativeKey: calibrate ? (id, baseline) => (baseline ? aScore : bScore)!.nativePart(id) : undefined,
    });
    const partOrder = (pair: typeof partPairs[number]) => pair.after !== undefined
      ? bScore!.partIndex(pair.after) : aScore!.partIndex(pair.before!);
    for (const [index, member] of partPairs.sort((a, b) => partOrder(a) - partOrder(b) || (a.after ?? a.before!).localeCompare(b.after ?? b.before!)).entries()) {
      if (index % 256 === 0) await yieldToHost(signal);
      if (member.before !== undefined && member.after !== undefined) continue;
      const part = (baseline: boolean) => {
        const target = (baseline ? aScore : bScore)!;
        const chosen = baseline ? member.before : member.after;
        if (chosen !== undefined) return target.part(chosen)!;
        const id = (member.before ?? member.after)!;
        const other = (baseline ? bScore : aScore)!;
        const native = calibrate ? other.nativePart(id) : undefined;
        return (sharedAddressDomain ? target.part(id) : undefined) ??
          (native === undefined ? undefined : target.partFromNative(native)) ?? other.part(id)!;
      };
      modify('member', () => ({ part: part(true), included: a.partIds ? member.before !== undefined : null }),
        () => ({ part: part(false), included: b.partIds ? member.after !== undefined : null }));
    }
    if (!!a.page !== !!b.page) modify('page', () => !!a.page, () => !!b.page);
    for (const field of SCORE_LAYOUT_PAGE_DIFF_FIELDS) {
      const oldValue = pageField(a.page, field), newValue = pageField(b.page, field);
      if (oldValue !== newValue) modify(field, () => oldValue, () => newValue);
    }
    if (breakMode(a) !== breakMode(b)) modify('break-mode', () => breakMode(a), () => breakMode(b));
    const boundaryAlignment = {
      sharedAddressDomain,
      nativeKey: calibrate ? (ref: ScoreLayoutMeasureRef, baseline: boolean) => (baseline ? aScore : bScore)!.nativeBoundary(ref) : undefined,
    };
    function orderedBoundaries<T extends ScoreLayoutMeasureRef>(pairs: { before?: T | undefined; after?: T | undefined }[]) {
      const partOrder = (pair: typeof pairs[number]) => pair.after ? bScore!.partIndex(pair.after.partId) : aScore!.partIndex(pair.before!.partId);
      return pairs.sort((a, b) => {
        const left = a.after ?? a.before!, right = b.after ?? b.before!;
        return partOrder(a) - partOrder(b) || left.measureIndex - right.measureIndex || left.partId.localeCompare(right.partId);
      });
    }
    const boundary = (kind: Boundary['kind'], mark: ScoreLayoutMeasureRef | undefined): Boundary | undefined =>
      mark ? { kind, partId: mark.partId, measureIndex: mark.measureIndex } : undefined;
    for (const [index, record] of orderedBoundaries(await pairAddresses(a.breaks ?? [], b.breaks ?? [], boundaryKey, signal, boundaryAlignment)).entries()) {
      if (index % 256 === 0) await yieldToHost(signal);
      const { before, after } = record;
      if (before?.kind === after?.kind) continue;
      modify('break', () => ({ measure: before ? aScore!.measure(before)! : bScore!.measure(after!)!, kind: before?.kind ?? null }),
        () => ({ measure: after ? bScore!.measure(after)! : aScore!.measure(before!)!, kind: after?.kind ?? null }),
        boundary('break', before), boundary('break', after));
    }
    if (!!a.multiMeasureRests !== !!b.multiMeasureRests) modify('multi-measure-rests', () => !!a.multiMeasureRests, () => !!b.multiMeasureRests);
    const splits = await pairAddresses(a.multiMeasureRests?.splitBefore ?? [], b.multiMeasureRests?.splitBefore ?? [], boundaryKey, signal, boundaryAlignment);
    for (const [index, record] of orderedBoundaries(splits).entries()) {
      if (index % 256 === 0) await yieldToHost(signal);
      const { before, after } = record;
      if (before && after) continue;
      modify('rest-split', () => ({ measure: before ? aScore!.measure(before)! : bScore!.measure(after!)!, split: !!before }),
        () => ({ measure: after ? bScore!.measure(after)! : aScore!.measure(before!)!, split: !!after }),
        boundary('rest-split', before), boundary('rest-split', after));
    }
    const afterHidden = new Map((b.hiddenWords ?? []).map(word => [wordKey(word), word]));
    const sourceWord = (indexes: SourceIndexes, key: string | undefined) => {
      if (!key) return;
      const [sourceId, annotationId] = JSON.parse(key) as [string | null, string];
      if (indexes.has(sourceId ?? undefined)) return { ...(sourceId === null ? {} : { sourceId }), annotationId };
    };
    for (const [index, word] of (a.hiddenWords ?? []).entries()) {
      if (index % 256 === 0) await yieldToHost(signal);
      const paired = wordPairs.get(wordKey(word));
      if (paired && afterHidden.delete(paired)) continue;
      const visible = sourceWord(afterSources, paired);
      modify('hidden-word', () => ({ ...aWord(word), hidden: true }), () => visible ? { ...bWord(visible), hidden: false } : null);
    }
    for (const [index, [key, word]] of [...afterHidden].entries()) {
      if (index % 256 === 0) await yieldToHost(signal);
      const visible = sourceWord(beforeSources, pairedBefore.get(key));
      modify('hidden-word', () => visible ? { ...aWord(visible), hidden: false } : null, () => ({ ...bWord(word), hidden: true }));
    }
  }
}
