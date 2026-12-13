import type { UiMessage } from '../i18n/ui-message.js';
import Fraction from 'fraction.js';
import { throwIfAborted, yieldToHost } from '../runtime/host.js';
import { ANNOTATION_OFFSETS, hasAnnotationContent, isPositionableAnnotation,
  type AnnotationOffsets, type DirectionPosition, type Placement, type PositionableAnnotation } from './annotation-types.js';
import { compareScoreDocumentInfo, type NativeScoreInfo, type ScoreDocumentInfoChangeGroup } from './document-info-version-diff.js';
import { compareScoreLayouts, type LayoutDiffChange } from './layout-version-diff.js';
import { wordKey } from './layout-words.js';
import { completeMeterDuration } from './measure-declarations.js';
import { independentMeterPhase } from './meter-scope.js';
import type { ScoreNotationDiffAnnotationTarget, ScoreNotationDiffTarget } from './version-diff-target.js';
import type { ScoreOwnerDocument } from './project.js';
import type { ProjectTempoEvent, ScoreLayoutBreak, ScoreMeter, ScorePageOverride, ScorePageSettings, ScorePosition, WrittenDuration } from './types.js';
import { comparisonCanvasPosition, indexVersionDiffSource, nativeDiffAddress, normalizeDiffMarkPosition, pairVersionDiffSources, versionDiffPage, versionDiffSources,
  type ScoreNotationDiffNativeAddress, type ScoreVersionDiffOptions, type VersionDiffSourceIndex } from './version-diff-sources.js';

type Lyric = Pick<Extract<PositionableAnnotation, { kind: 'lyric' }>, 'verse' | 'name' | 'contentKind' | 'runs' | 'syllabics' | 'elisions' | 'extend'>;

type MarkContent = AnnotationOffsets & (
  | { kind: 'words'; text: string }
  | { kind: 'rehearsal'; text: string }
  | Pick<Extract<PositionableAnnotation, { kind: 'dynamics' }>, 'kind' | 'marks'>
  | { kind: 'harmony'; symbols: string[] }
  | ({ kind: 'lyric' } & Lyric)
  | Pick<Extract<PositionableAnnotation, { kind: 'figured-bass' }>, 'kind' | 'figures' | 'duration' | 'parentheses' | 'visible'>
  | { kind: 'tempo'; beat: WrittenDuration; perMinute: string }
  | { kind: 'tempo'; beat: null; perMinute: null }
);

export type ScoreNotationDiffContent = MarkContent
  | { kind: 'time-signature'; groups: ScoreMeter[]; symbol?: 'common' | 'cut'; pickup?: string; independentBarlines?: true; phase?: string };

export type { ScoreNotationDiffNativeAddress } from './version-diff-sources.js';
export type ScoreNotationDiffAttachment = { kind: 'direction' } | { kind: 'note'; noteId: string } | { kind: 'staff' };
export interface ScoreNotationDiffAnnotation extends ScoreNotationDiffNativeAddress {
  target: ScoreNotationDiffAnnotationTarget;
  content: ScoreNotationDiffContent;
  placement: Placement | null;
  attachment: ScoreNotationDiffAttachment;
}

export type ScoreNotationDiffAnnotationField = 'content' | 'position' | 'attachment' | 'placement';
export type ScoreLayoutDiffPart = { partId: string; partIndex: number; partName: string };
export type ScoreLayoutDiffMeasure = ScoreLayoutDiffPart & { measureIndex: number; measureNumber: string; repeatedMeasureNumber: boolean };
export type ScoreLayoutDiffPosition = { measure: ScoreLayoutDiffMeasure } | { positionLabel: UiMessage };
export interface ScoreLayoutDiffValue {
  layout: null;
  name: string;
  'member-mode': 'all' | 'selected';
  'part-selection': {part:ScoreLayoutDiffPart;staves:import('./types.js').ScoreLayoutPartSelection['staves']|null};
  member: { part: ScoreLayoutDiffPart; included: boolean | null };
  page: boolean;
  paper: ScorePageSettings['paper'] | null;
  orientation: ScorePageSettings['orientation'] | null;
  top: number | null;
  right: number | null;
  bottom: number | null;
  left: number | null;
  staffSize: number | null;
  systemDistance: number | null;
  'page-override': ScorePageOverride | null;
  cover: boolean;
  blankPages: number;
  'break-mode': 'inherited' | 'custom';
  break: ScoreLayoutDiffPosition & { kind: ScoreLayoutBreak['kind'] | null };
  'multi-measure-rests': boolean;
  'rest-split': ScoreLayoutDiffPosition & { split: boolean };
  'measure-spacing': ScoreLayoutDiffPosition & { percent: number | null };
  'hidden-word': { address: ScoreNotationDiffNativeAddress; text: string; hidden: boolean } | null;
}

export interface ScoreLayoutDiffSide {
  target: Extract<ScoreNotationDiffTarget, { kind: 'layout' }>;
  layoutIndex: number;
  repeatedName: boolean;
  name: string;
}
type BothSides<T> = { kind: 'added'; after: T } | { kind: 'removed'; before: T } | { kind: 'modified'; before: T; after: T };
type LayoutSettingsField = Exclude<keyof ScoreLayoutDiffValue, 'layout'>;
type LayoutRow =
  | ({ category: 'layout'; field: 'layout' } & Exclude<BothSides<ScoreLayoutDiffSide & { value: null }>, { kind: 'modified' }>)
  | { [Field in LayoutSettingsField]: { category: 'layout'; field: Field } &
    Extract<BothSides<ScoreLayoutDiffSide & { value: ScoreLayoutDiffValue[Field] }>, { kind: 'modified' }> }[LayoutSettingsField];

export type ScoreNotationDiffRow =
  | ({ category: 'annotation' } & (Exclude<BothSides<ScoreNotationDiffAnnotation>, { kind: 'modified' }>
    | { kind: 'modified'; before: ScoreNotationDiffAnnotation; after: ScoreNotationDiffAnnotation; changed: ScoreNotationDiffAnnotationField[] }))
  | ({ category: 'project-tempo' } & BothSides<ProjectTempoEvent>)
  | LayoutRow;

export interface ScoreNotationVersionDiff {
  scope: 'markings-tempo-layouts';
  counts: Record<ScoreNotationDiffRow['kind'], number>;
  offset: number;
  limit: number;
  total: number;
  nextOffset?: number;
  rows: ScoreNotationDiffRow[];
  documentInfoChanges?: ScoreDocumentInfoChangeGroup[];
}

function content(mark: PositionableAnnotation): MarkContent | undefined {
  switch (mark.kind) {
    case 'words':
    case 'rehearsal': return hasAnnotationContent(mark) ? { kind: mark.kind, text: mark.text } : undefined;
    case 'dynamics': return { kind: mark.kind, marks: mark.marks };
    case 'harmony': return { kind: mark.kind, symbols: mark.chords.map(chord => chord.symbol) };
    case 'figured-bass': return mark.figures.length ? { kind: mark.kind, figures: mark.figures,
      ...(mark.duration !== undefined && { duration: mark.duration }),
      ...(mark.parentheses && { parentheses: true }),
      ...(mark.visible === false && { visible: false }) } : undefined;
    case 'tempo': return { kind: mark.kind, ...(mark.value ?? { beat: null, perMinute: null }) };
    case 'lyric': {
      const { kind, verse, name, contentKind, runs, syllabics, elisions, extend } = mark;
      return { kind, verse, name, contentKind, runs, syllabics, elisions, extend };
    }
  }
}

interface AnnotationEntry {
  index: VersionDiffSourceIndex;
  id: string;
  ordinal: number;
  content: ScoreNotationDiffContent;
  contentKey: string;
  position: DirectionPosition;
  offset: Fraction;
  positionKey: string;
  at: string;
  placement: Placement | null;
  attachment: ScoreNotationDiffAttachment;
  attachmentKey: string;
  unique: boolean;
}

function annotationEntry(mark: Omit<AnnotationEntry, 'contentKey' | 'offset' | 'positionKey' | 'attachmentKey'>): AnnotationEntry {
  const { content: value, position, at, attachment } = mark;
  return { ...mark,
    contentKey: JSON.stringify(value.kind === 'tempo' && value.perMinute !== null
      ? { ...value, perMinute: new Fraction(value.perMinute.trim()).toFraction() } : value),
    offset: new Fraction(position.offset), positionKey: JSON.stringify([position.partId, position.measureIndex, position.offset, at, position.staff, position.voice]),
    attachmentKey: JSON.stringify(attachment) };
}

function timeSignatureAt(index: VersionDiffSourceIndex, ordinal: number): AnnotationEntry | undefined {
  const declaration = index.declarations[ordinal];
  if (declaration?.view.kind !== 'time-signature' || !declaration.view.value) return;
  const { id, partId, measureIndex, staff, offset, value: { groups, symbol, pickup, independentBarlines } } = declaration.view;
  const measure = index.parts.get(partId)!.measures[measureIndex]!;
  const position = normalizeDiffMarkPosition({ partId, measureIndex, staff, offset, voice: null }, measure);
  if (position.staff !== staff) return;
  const phase = independentBarlines && independentMeterPhase(declaration.element)!.mod(completeMeterDuration(declaration.element)!);
  return annotationEntry({ index, ordinal, id, position, at: measure.start.add(offset).toFraction(),
    placement: null, attachment: { kind: 'staff' }, unique: true,
    content: { kind: 'time-signature', groups,
      ...(symbol && symbol !== 'normal' && { symbol }), ...(pickup && { pickup }), ...(independentBarlines && { independentBarlines }),
      ...(phase && !phase.equals(0) && { phase: phase.toFraction() }) } });
}

function annotationAt(index: VersionDiffSourceIndex, ordinal: number): AnnotationEntry | undefined {
  const entry = index.annotations.annotations[ordinal]?.view;
  if (!entry || !isPositionableAnnotation(entry)) return;
  const value = content(entry);
  if (!value) return;
  for (const [field] of ANNOTATION_OFFSETS) if (entry[field] !== undefined) value[field] = entry[field];
  const attachment: ScoreNotationDiffAttachment = 'noteId' in entry
    ? { kind: 'note', noteId: entry.noteId }
    : entry.kind === 'harmony' ? { kind: 'staff' }
    : entry.kind === 'dynamics' && entry.owner.kind === 'note' ? entry.owner : { kind: 'direction' };
  const measure = index.parts.get(entry.position.partId)!.measures[entry.position.measureIndex]!;
  const position = normalizeDiffMarkPosition(entry.position, measure);
  const at = new Fraction(entry.at).toFraction();
  return annotationEntry({ index, ordinal, id: entry.id, content: value, position, at, placement: entry.placement,
    attachment, unique: !index.annotations.ambiguousIds.has(entry.id) });
}

function presentAnnotation(entry: AnnotationEntry): ScoreNotationDiffAnnotation {
  const address = nativeDiffAddress(entry.index, entry.position, entry.at);
  const { sourceId } = address;
  return { ...address, content: entry.content, attachment: entry.attachment, placement: entry.placement,
    target: { kind: 'annotation', annotationKind: entry.content.kind, ordinal: entry.ordinal, ...(sourceId === undefined ? {} : { sourceId }) } };
}

export function readNativeScoreDiffAnnotation(owner: ScoreOwnerDocument, target: ScoreNotationDiffAnnotationTarget): ScorePosition | undefined {
  const source = versionDiffSources(owner).find(candidate => candidate.id === target.sourceId);
  if (!source) return;
  const index = indexVersionDiffSource(source);
  const entry = target.annotationKind === 'time-signature' ? timeSignatureAt(index, target.ordinal) : annotationAt(index, target.ordinal);
  if (!entry || entry.content.kind !== target.annotationKind) return;
  return comparisonCanvasPosition(index.parts.get(entry.position.partId)!.measures[entry.position.measureIndex]!, entry.position);
}

type AnnotationChange = { group: 0 | 1; anchor: AnnotationEntry } & (
  { kind: 'added' | 'removed' } | { kind: 'modified'; before: AnnotationEntry; changed: ScoreNotationDiffAnnotationField[] });
type TempoChange = { group: 2; anchor: ProjectTempoEvent } & (
  { kind: 'added' | 'removed' } | { kind: 'modified'; before: ProjectTempoEvent });
type Change = AnnotationChange | TempoChange | LayoutDiffChange;

function generated(entry: AnnotationEntry) {
  return entry.content.kind === 'time-signature' ? /^ls-declaration-\d+$/u.test(entry.id) : /^ls-annotation-\d+$/u.test(entry.id);
}
function markKey(entry: AnnotationEntry) { return JSON.stringify([entry.content.kind, entry.id]); }
function nativeWordKey(entry: AnnotationEntry) {
  const { id } = entry.index.source;
  return wordKey({ ...(id === undefined ? {} : { sourceId: id }), annotationId: entry.id });
}
function annotationOrder(a: AnnotationEntry, b: AnnotationEntry) {
  return a.index.source.index - b.index.source.index ||
    a.index.parts.get(a.position.partId)!.partIndex - b.index.parts.get(b.position.partId)!.partIndex ||
    a.position.measureIndex - b.position.measureIndex || a.offset.compare(b.offset) || a.ordinal - b.ordinal || a.content.kind.localeCompare(b.content.kind);
}
function changeOrder(a: Change, b: Change) {
  if (a.group !== b.group) return a.group - b.group;
  if (a.group === 3 && b.group === 3) return a.layoutIndex - b.layoutIndex || a.fieldIndex - b.fieldIndex;
  if (a.group === 2 && b.group === 2) return new Fraction(a.anchor.at).compare(b.anchor.at) || a.anchor.id.localeCompare(b.anchor.id);
  if ((a.group === 0 || a.group === 1) && (b.group === 0 || b.group === 1))
    return annotationOrder(a.anchor, b.anchor) || a.kind.localeCompare(b.kind);
  return 0;
}

function presentChange(change: Change): ScoreNotationDiffRow {
  if (change.group === 3) return change.present();
  if (change.group === 2) {
    if (change.kind === 'modified') return { category: 'project-tempo', kind: change.kind, before: change.before, after: change.anchor };
    return change.kind === 'added' ? { category: 'project-tempo', kind: 'added', after: change.anchor }
      : { category: 'project-tempo', kind: 'removed', before: change.anchor };
  }
  const anchor = presentAnnotation(change.anchor);
  if (change.kind === 'modified') return { category: 'annotation', kind: change.kind, before: presentAnnotation(change.before), after: anchor, changed: change.changed };
  return change.kind === 'added' ? { category: 'annotation', kind: 'added', after: anchor }
    : { category: 'annotation', kind: 'removed', before: anchor };
}

async function annotations(index: VersionDiffSourceIndex | undefined, signal?: AbortSignal) {
  const entries = new Set<AnnotationEntry>();
  if (!index) return entries;
  for (const ordinal of index.annotations.annotations.keys()) {
    if (ordinal % 256 === 0) await yieldToHost(signal);
    const entry = annotationAt(index, ordinal);
    if (entry) entries.add(entry);
  }
  for (const ordinal of index.declarations.keys()) {
    if (ordinal % 256 === 0) await yieldToHost(signal);
    const entry = timeSignatureAt(index, ordinal);
    if (entry) entries.add(entry);
  }
  return entries;
}

async function compareAnnotations(before: VersionDiffSourceIndex | undefined, after: VersionDiffSourceIndex | undefined,
  count: (change: Change) => void, wordPairs: Map<string, string> | undefined, signal?: AbortSignal) {
  const old = await annotations(before, signal), next = await annotations(after, signal);
  function pair(a: AnnotationEntry, b: AnnotationEntry) {
    old.delete(a); next.delete(b);
    if (a.content.kind === 'words' && a.unique && b.unique) wordPairs?.set(nativeWordKey(a), nativeWordKey(b));
    const changed: ScoreNotationDiffAnnotationField[] = [];
    if (a.contentKey !== b.contentKey) changed.push('content');
    if (a.positionKey !== b.positionKey) changed.push('position');
    if (a.attachmentKey !== b.attachmentKey) changed.push('attachment');
    if (a.placement !== b.placement) changed.push('placement');
    if (changed.length) count({ group: b.content.kind === 'tempo' ? 1 : 0, kind: 'modified', before: a, anchor: b, changed });
  }
  let work = 0;
  const pause = () => ++work % 256 === 0;
  const ids = new Map<string, AnnotationEntry>();
  for (const entry of next) {
    if (pause()) await yieldToHost(signal);
    if (entry.unique) ids.set(markKey(entry), entry);
  }
  const semantics = (entry: AnnotationEntry) => JSON.stringify([entry.contentKey, entry.positionKey, entry.attachmentKey, entry.placement]);
  for (const entry of old) {
    if (pause()) await yieldToHost(signal);
    if (!entry.unique) continue;
    const match = ids.get(markKey(entry));
    // An equal copy with the same generated address keeps its identity before multiset matching.
    if (match && (!generated(entry) || semantics(entry) === semantics(match))) pair(entry, match);
  }
  const equal = new Map<string, AnnotationEntry[]>();
  for (const entry of next) {
    if (pause()) await yieldToHost(signal);
    const key = semantics(entry);
    const matches = equal.get(key);
    if (matches) matches.push(entry);
    else equal.set(key, [entry]);
  }
  for (const matches of equal.values()) matches.reverse();
  for (const entry of old) {
    if (pause()) await yieldToHost(signal);
    const match = equal.get(semantics(entry))?.pop();
    if (match) pair(entry, match);
  }
  for (const entry of old) {
    if (pause()) await yieldToHost(signal);
    if (!entry.unique || !generated(entry)) continue;
    const match = ids.get(markKey(entry));
    if (match && next.has(match) && (entry.positionKey === match.positionKey ||
        entry.attachment.kind === 'note' && entry.attachmentKey === match.attachmentKey)) pair(entry, match);
  }
  for (const entries of [old, next]) for (const entry of entries) {
    if (pause()) await yieldToHost(signal);
    count({ group: entry.content.kind === 'tempo' ? 1 : 0, kind: entries === old ? 'removed' : 'added', anchor: entry });
  }
}

const tempoEvents = (owner: ScoreOwnerDocument) => owner.version === 3 ? owner.timing?.tempo ?? [] : [];
function sameTempo(a: ProjectTempoEvent, b: ProjectTempoEvent) {
  return new Fraction(a.at).equals(b.at) && a.bpm === b.bpm &&
    (a.ramp && b.ramp ? new Fraction(a.ramp.endAt).equals(b.ramp.endAt) && a.ramp.endBpm === b.ramp.endBpm : a.ramp === b.ramp);
}

export async function compareScoreNotationVersions(
  beforeOwner: ScoreOwnerDocument, afterOwner: ScoreOwnerDocument, options: ScoreVersionDiffOptions = {},
): Promise<ScoreNotationVersionDiff> {
  const page = versionDiffPage(options, changeOrder);
  const { signal } = options;
  const counts: ScoreNotationVersionDiff['counts'] = { added: 0, removed: 0, modified: 0 };
  const count = (change: Change) => { counts[change.kind]++; page.add(change); };
  const information: { before: NativeScoreInfo; after: NativeScoreInfo } | undefined =
    page.offset === 0 ? { before: new Map(), after: new Map() } : undefined;
  const compareLayouts = !!(beforeOwner.layouts?.length || afterOwner.layouts?.length);
  const wordPairs = [beforeOwner, afterOwner].some(owner => owner.layouts?.some(layout => layout.hiddenWords?.length))
    ? new Map<string, string>() : undefined;
  const beforeIndexes = new Map<string | undefined, VersionDiffSourceIndex>(), afterIndexes = new Map<string | undefined, VersionDiffSourceIndex>();
  for (const pair of pairVersionDiffSources(beforeOwner, afterOwner)) {
    await yieldToHost(signal);
    const before = pair.before && indexVersionDiffSource(pair.before, information?.before);
    await yieldToHost(signal);
    const after = pair.after && indexVersionDiffSource(pair.after, information?.after);
    if (compareLayouts && before) beforeIndexes.set(before.source.id, before);
    if (compareLayouts && after) afterIndexes.set(after.source.id, after);
    await compareAnnotations(before, after, count, wordPairs, signal);
  }
  const priorEvents = new Map(tempoEvents(beforeOwner).map(event => [event.id, event]));
  let work = 0;
  for (const event of tempoEvents(afterOwner)) {
    if (++work % 256 === 0) await yieldToHost(signal);
    const prior = priorEvents.get(event.id);
    priorEvents.delete(event.id);
    if (!prior) count({ group: 2, kind: 'added', anchor: event });
    else if (!sameTempo(prior, event)) count({ group: 2, kind: 'modified', anchor: event, before: prior });
  }
  for (const event of priorEvents.values()) {
    if (++work % 256 === 0) await yieldToHost(signal);
    count({ group: 2, kind: 'removed', anchor: event });
  }
  if (compareLayouts) await compareScoreLayouts(beforeOwner, afterOwner, beforeIndexes, afterIndexes, wordPairs ?? new Map(), count, signal);
  const documentInfoChanges = information
    ? await compareScoreDocumentInfo(beforeOwner, afterOwner, information.before, information.after, signal)
    : undefined;
  throwIfAborted(signal);
  return { scope: 'markings-tempo-layouts', counts, ...page.result(presentChange),
    ...(documentInfoChanges === undefined ? {} : { documentInfoChanges }) };
}
