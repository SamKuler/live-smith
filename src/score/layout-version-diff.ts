import { isDeepStrictEqual } from 'node:util';
import { uiMessage } from '../i18n/ui-message.js';
import { partLabelMessage } from './position-label.js';
import Fraction from 'fraction.js';
import { layoutTargetKey } from './layout-position.js';
import { yieldToHost } from '../runtime/host.js';
import { indexMusicXml } from './index.js';
import { FULL_SCORE_LAYOUT_ID, layoutTargetCollections, namedScoreLayout } from './layouts.js';
import { layoutWordLookup, wordKey } from './layout-words.js';
import type { ScoreLayoutDiffPosition, ScoreLayoutDiffMeasure, ScoreLayoutDiffPart, ScoreLayoutDiffSide, ScoreLayoutDiffValue, ScoreNotationDiffRow } from './notation-version-diff.js';
import { projectNotation } from './project-notation.js';
import { scoreLayoutResolver, initialSourceOccurrenceId, type ScoreOwnerDocument } from './project.js';
import { type StoredScoreLayout, type ScoreLayoutTarget, type ScoreLayoutMeasureRef, type ScoreLayoutWord, type ScorePageSettings } from './types.js';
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
  const projection = owner.version === 3 ? projectNotation(owner, 'native-pitch') : undefined;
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
  const resolver=scoreLayoutResolver(owner,projection);
  function nativeBoundary({target}:AuthorRow):string|undefined {
    if (target.kind==='native') return layoutTargetKey(target);
    if (target.kind==='occurrence' && target.occurrenceId===firstOccurrence?.id && !target.visit && !target.writtenPass) {
      const {occurrenceId:_,kind:_kind,...point}=target;
      return layoutTargetKey({...point,kind:'native'});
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
    nativeBoundary, resolver,partLabel:(id:string)=>partLabelMessage(score.parts,id),
  };
}

type AuthorRow={target:ScoreLayoutTarget};
const boundaryKey=(row:AuthorRow)=>layoutTargetKey(row.target);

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
const breakMode = (layout: StoredScoreLayout) => layout.breaks === undefined ? 'inherited' : 'custom';

export async function compareScoreLayouts(
  before: ScoreOwnerDocument, after: ScoreOwnerDocument, beforeSources: SourceIndexes, afterSources: SourceIndexes,
  wordPairs: ReadonlyMap<string, string>, count: (change: LayoutDiffChange) => void, signal?: AbortSignal,
) {
  const entries = (owner: ScoreOwnerDocument) => (owner.layouts ?? []).filter(layout => layout.id !== FULL_SCORE_LAYOUT_ID);
  const old = entries(before), next = entries(after);
  const oldOrder = new Map(old.map((layout, index) => [layout.id, index]));
  const nextOrder = new Map(next.map((layout, index) => [layout.id, index]));
  const names = (layouts: StoredScoreLayout[]) => {
    const counts = new Map<string, number>();
    for (const layout of layouts) counts.set(layout.name, (counts.get(layout.name) ?? 0) + 1);
    return counts;
  };
  const oldNames = names(old), nextNames = names(next);
  const pairs = await pairAddresses(old, next, layout => layout.id, signal);
  const priorFull = before.layouts?.find(layout => layout.id === FULL_SCORE_LAYOUT_ID);
  const currentFull = after.layouts?.find(layout => layout.id === FULL_SCORE_LAYOUT_ID);
  if (priorFull || currentFull) {
    // The built-in layout has a fixed label and exists before its first saved setting.
    const implicit: StoredScoreLayout = namedScoreLayout(undefined);
    const full = (layout = implicit) => ({ ...layout, name: implicit.name });
    pairs.unshift({ before: full(priorFull), after: full(currentFull) });
  }
  const indexed = (layout: StoredScoreLayout) => !!(layout.partIds?.length || layout.partSelections?.length ||
    layoutTargetCollections(layout).some(rows => rows?.length));
  const needScoreIndex = pairs.some(pair => pair.before && pair.after && (indexed(pair.before) || indexed(pair.after)));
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
  for (const [layoutIndex, pair] of pairs.entries()) {
    await yieldToHost(signal);
    const a = pair.before, b = pair.after;
    let fieldIndex = 0;
    function emit(kind: LayoutDiffChange['kind'], present: () => LayoutRow) {
      count({ group: 3, kind, layoutIndex, fieldIndex: fieldIndex++, present });
    }
    function side(layout: StoredScoreLayout, baseline: boolean, boundary?: Boundary): ScoreLayoutDiffSide {
      return { target: { kind: 'layout', layoutId: layout.id, ...(boundary ? { boundary } : {}) },
        layoutIndex: layout.id === FULL_SCORE_LAYOUT_ID ? 0 : (baseline ? oldOrder : nextOrder).get(layout.id)!, name: layout.name,
        repeatedName: layout.id !== FULL_SCORE_LAYOUT_ID && (baseline ? oldNames : nextNames).get(layout.name)! > 1 };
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
    function memberPart(member:{before?:string|undefined;after?:string|undefined},baseline:boolean) {
      const target = (baseline ? aScore : bScore)!;
      const chosen = baseline ? member.before : member.after;
      if (chosen !== undefined) return target.part(chosen)!;
      const id = (member.before ?? member.after)!;
      const other = (baseline ? bScore : aScore)!;
      const native = calibrate ? other.nativePart(id) : undefined;
      return (sharedAddressDomain ? target.part(id) : undefined) ??
        (native === undefined ? undefined : target.partFromNative(native)) ?? other.part(id)!;
    }
    const partPairs = await pairAddresses(a.partIds ?? [], b.partIds ?? [], id => id, signal, {
      sharedAddressDomain,
      nativeKey: calibrate ? (id, baseline) => (baseline ? aScore : bScore)!.nativePart(id) : undefined,
    });
    const partOrder = (pair: typeof partPairs[number]) => pair.after !== undefined
      ? bScore!.partIndex(pair.after) : aScore!.partIndex(pair.before!);
    for (const [index, member] of partPairs.sort((a, b) => partOrder(a) - partOrder(b) || (a.after ?? a.before!).localeCompare(b.after ?? b.before!)).entries()) {
      if (index % 256 === 0) await yieldToHost(signal);
      if (member.before !== undefined && member.after !== undefined) continue;
      modify('member', () => ({ part: memberPart(member,true), included: a.partIds ? member.before !== undefined : null }),
        () => ({ part: memberPart(member,false), included: b.partIds ? member.after !== undefined : null }));
    }
    const selections=await pairAddresses(a.partSelections??[],b.partSelections??[],part=>part.partId,signal,{
      sharedAddressDomain,nativeKey:calibrate?(part,baseline)=>(baseline?aScore:bScore)!.nativePart(part.partId):undefined,
    });
    for (const {before,after} of selections) {
      if (isDeepStrictEqual(before?.staves,after?.staves)) continue;
      const member={before:before?.partId,after:after?.partId};
      modify('part-selection',()=>({part:memberPart(member,true),staves:before?.staves??null}),
        ()=>({part:memberPart(member,false),staves:after?.staves??null}));
    }
    if (!!a.page !== !!b.page) modify('page', () => !!a.page, () => !!b.page);
    for (const field of SCORE_LAYOUT_PAGE_DIFF_FIELDS) {
      const oldValue = pageField(a.page, field), newValue = pageField(b.page, field);
      if (oldValue !== newValue) modify(field, () => oldValue, () => newValue);
    }
    const overrides = await pairAddresses(a.pageOverrides ?? [], b.pageOverrides ?? [], page => String(page.pageNumber), signal);
    const pageNumber = (pair: typeof overrides[number]) => (pair.after ?? pair.before!).pageNumber;
    for (const { before, after } of overrides.sort((a, b) => pageNumber(a) - pageNumber(b))) {
      if (!isDeepStrictEqual(before, after)) modify('page-override', () => before ?? null, () => after ?? null);
    }
    if (a.frontMatter?.cover !== b.frontMatter?.cover)
      modify('cover', () => !!a.frontMatter?.cover, () => !!b.frontMatter?.cover);
    if (a.frontMatter?.blankPages !== b.frontMatter?.blankPages)
      modify('blankPages', () => a.frontMatter?.blankPages ?? 0, () => b.frontMatter?.blankPages ?? 0);
    if (breakMode(a) !== breakMode(b)) modify('break-mode', () => breakMode(a), () => breakMode(b));
    const boundaryAlignment = {
      sharedAddressDomain,
      nativeKey: calibrate ? (ref: AuthorRow, baseline: boolean) => (baseline ? aScore : bScore)!.nativeBoundary(ref) : undefined,
    };
    function located(row:AuthorRow,baseline:boolean) {
      const score=(baseline?aScore:bScore)!, p=score.resolver.locate(row.target);
      const members=(baseline?a:b)!.partIds;
      const measure=p.measureIndex===undefined || members && !members.includes(p.partId) ? undefined : score.measure({partId:p.partId,measureIndex:p.measureIndex});
      return {partIndex:score.partIndex(p.partId),measure,positionLabel:uiMessage('{part} · {position}',{part:score.partLabel(p.partId),position:p.positionLabel})};
    }
    function orderedBoundaries<T extends AuthorRow>(pairs: { before?: T | undefined; after?: T | undefined }[]) {
      return pairs.map(pair=>{
        const row=pair.after??pair.before!, rank=located(row,!pair.after);
        return {pair,part:rank.partIndex,index:rank.measure?.measureIndex??Infinity,at:new Fraction(row.target.at)};
      }).sort((a,b)=>a.part-b.part || a.index-b.index || a.at.compare(b.at)).map(item=>item.pair);
    }
    function position(own:AuthorRow|undefined,other:AuthorRow|undefined,baseline:boolean):ScoreLayoutDiffPosition {
      const row=own??other!, index=(baseline?aScore:bScore)!;
      if (!own && !index.resolver.partFor(row.target)) return {positionLabel:located(row,!baseline).positionLabel};
      const p=located(row,baseline);
      return p.measure ? {measure:p.measure} : {positionLabel:p.positionLabel};
    }
    function boundary(kind:Boundary['kind'],row:AuthorRow|undefined,baseline:boolean):Boundary|undefined {
      const m=row && located(row,baseline).measure;
      return m && {kind,partId:m.partId,measureIndex:m.measureIndex};
    }
    for (const [index, record] of orderedBoundaries(await pairAddresses(a.breaks ?? [], b.breaks ?? [], boundaryKey, signal, boundaryAlignment)).entries()) {
      if (index % 256 === 0) await yieldToHost(signal);
      const { before, after } = record;
      if (before?.kind === after?.kind) continue;
      modify('break', () => ({ ...position(before,after,true), kind: before?.kind ?? null }),
        () => ({ ...position(after,before,false), kind: after?.kind ?? null }),
        boundary('break', before,true), boundary('break', after,false));
    }
    if (!!a.multiMeasureRests !== !!b.multiMeasureRests) modify('multi-measure-rests', () => !!a.multiMeasureRests, () => !!b.multiMeasureRests);
    const splits = await pairAddresses(a.multiMeasureRests?.splitBefore ?? [], b.multiMeasureRests?.splitBefore ?? [], boundaryKey, signal, boundaryAlignment);
    for (const [index, record] of orderedBoundaries(splits).entries()) {
      if (index % 256 === 0) await yieldToHost(signal);
      const { before, after } = record;
      if (before && after) continue;
      modify('rest-split', () => ({ ...position(before,after,true), split: !!before }),
        () => ({ ...position(after,before,false), split: !!after }),
        boundary('rest-split', before,true), boundary('rest-split', after,false));
    }
    const spacing = await pairAddresses(a.measureSpacing ?? [], b.measureSpacing ?? [], boundaryKey, signal, boundaryAlignment);
    for (const [index, { before, after }] of orderedBoundaries(spacing).entries()) {
      if (index % 256 === 0) await yieldToHost(signal);
      if (before?.percent === after?.percent) continue;
      modify('measure-spacing', () => ({ ...position(before,after,true), percent: before?.percent ?? null }),
        () => ({ ...position(after,before,false), percent: after?.percent ?? null }),
        boundary('measure-spacing', before,true), boundary('measure-spacing', after,false));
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
