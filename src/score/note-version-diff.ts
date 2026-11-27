import Fraction from 'fraction.js';
import TinyQueue from 'tinyqueue';
import { throwIfAborted, yieldToHost } from '../runtime/host.js';
import { compareScoreDocumentInfo, readNativeScoreInfo, type NativeScoreInfo, type ScoreDocumentInfoChangeGroup } from './document-info-version-diff.js';
import { indexMusicXml, type IndexedScoreMeasure, type IndexedScoreNote } from './index.js';
import { mapViewPitch, nativePitchView, unison, viewInterval, type PitchViewInterval } from './layout-pitch-interval.js';
import { child, childText, parseMusicXml } from './xml.js';
import type { ScoreOwnerDocument } from './project.js';
import { ScoreError, type ScoreDocument, type ScoreNote, type ScorePitchView, type WrittenPitch } from './types.js';

export type ScoreDiffPitch =
  | ({ kind: 'pitched' } & WrittenPitch)
  | { kind: 'unpitched'; displayStep?: string; displayOctave?: string };

export interface ScoreDiffNote {
  sourceId?: string;
  sourceName: string;
  sourceIndex: number;
  partId: string;
  partName: string;
  partIndex: number;
  noteId: string;
  measureIndex: number;
  measureNumber: string;
  offset: string;
  at: string;
  staff: number;
  voice: string;
  duration: string;
  grace: boolean;
  pitch: ScoreDiffPitch;
  pitchView: ScorePitchView;
}

export type ScoreNoteDiffField = 'pitch' | 'duration' | 'position';
export type ScoreNoteDiffRow =
  | { kind: 'added'; after: ScoreDiffNote }
  | { kind: 'removed'; before: ScoreDiffNote }
  | { kind: 'modified' | 'incomparable'; before: ScoreDiffNote; after: ScoreDiffNote;
      changed: ScoreNoteDiffField[]; pitchComparable: boolean };

export interface ScoreVersionDiff {
  scope: 'notated-notes';
  counts: Record<ScoreNoteDiffRow['kind'] | 'unchanged', number>;
  offset: number;
  limit: number;
  total: number;
  nextOffset?: number;
  rows: ScoreNoteDiffRow[];
  documentInfoChanges?: ScoreDocumentInfoChangeGroup[];
}

export interface ScoreVersionDiffOptions { offset?: number; limit?: number; signal?: AbortSignal }

interface Source { id?: string; index: number; document: ScoreDocument }
function sources(owner: ScoreOwnerDocument): Source[] {
  return owner.version === 3 ? owner.sources.map(({ id, document }, index) => ({ id, index, document })) : [{ index: 0, document: owner }];
}

function pairSources(before: ScoreOwnerDocument, after: ScoreOwnerDocument) {
  const base = sources(before);
  const remaining = new Map(base.map(source => [source.id, source]));
  const pairs = sources(after).map(source => {
    const match = remaining.get(source.id);
    remaining.delete(source.id);
    return { before: match, after: source };
  });
  // Promotion retains the original leaf in slot zero, including after an undo and a fresh promotion.
  if (!pairs[0]!.before && remaining.delete(base[0]!.id)) pairs[0]!.before = base[0]!;
  return [...pairs, ...Array.from(remaining.values(), source => ({ before: source, after: undefined }))];
}

type MeasureAddress = Pick<ScoreDiffNote, 'sourceId' | 'sourceName' | 'sourceIndex' | 'partName' | 'partIndex' | 'measureNumber'>;
interface SourceIndex {
  mode: ScorePitchView;
  notes: Map<string, IndexedScoreNote>;
  parts: Map<string, { measures: { measure: IndexedScoreMeasure; address: MeasureAddress }[] }>;
}
function indexSource(source: Source, documentInfo?: NativeScoreInfo): SourceIndex {
  const xml = parseMusicXml(source.document.xml);
  documentInfo?.set(source.id, readNativeScoreInfo(source.index, xml.documentElement!));
  const { view, notes, measures } = indexMusicXml(xml);
  const parts: SourceIndex['parts'] = new Map();
  let cursor = 0;
  for (const [partIndex, part] of view.parts.entries()) {
    const entries = part.measures.map(({ number }) => ({
      measure: measures[cursor++]!,
      address: { ...(source.id === undefined ? {} : { sourceId: source.id }), sourceName: view.title,
        sourceIndex: source.index, partName: part.name, partIndex, measureNumber: number },
    }));
    parts.set(part.id, { measures: entries });
  }
  return { mode: nativePitchView(xml.documentElement!), notes, parts };
}

interface LocatedNote {
  note: ScoreNote;
  address: MeasureAddress;
  offset: Fraction;
  pitch: ScoreDiffPitch;
  pitchView: ScorePitchView;
}

function nativeNote(index: SourceIndex, entry: IndexedScoreNote): LocatedNote {
  const note = entry.view;
  const { measure, address } = index.parts.get(note.partId)!.measures[note.measureIndex]!;
  let pitch: ScoreDiffPitch;
  if (note.pitch) pitch = { kind: 'pitched', ...note.pitch };
  else {
    const element = child(entry.element, 'unpitched')!;
    const displayStep = childText(element, 'display-step'), displayOctave = childText(element, 'display-octave');
    pitch = { kind: 'unpitched', ...(displayStep === undefined ? {} : { displayStep }), ...(displayOctave === undefined ? {} : { displayOctave }) };
  }
  return { note, address, offset: new Fraction(note.at).sub(measure.start), pitch, pitchView: index.mode };
}

function present({ note, address, offset, pitch, pitchView }: LocatedNote): ScoreDiffNote {
  return { ...address, noteId: note.id, partId: note.partId, measureIndex: note.measureIndex,
    at: note.at, offset: offset.toFraction(), staff: note.staff, voice: note.voice, duration: note.duration,
    grace: note.grace, pitch, pitchView };
}

/** Resolve an exact native note for the preview of one immutable side. */
export function readNativeScoreDiffNote(owner: ScoreOwnerDocument, sourceId: string | undefined, noteId: string): ScoreDiffNote | undefined {
  const source = sources(owner).find(candidate => candidate.id === sourceId);
  if (!source) return;
  const index = indexSource(source), entry = index.notes.get(noteId);
  if (entry && entry.view.kind !== 'rest') return present(nativeNote(index, entry));
}

function writtenPitch(located: LocatedNote, index: SourceIndex): { interval: PitchViewInterval; pitch?: ScoreDiffPitch } {
  if (located.pitch.kind === 'unpitched' || index.mode === 'written') return { interval: unison, pitch: located.pitch };
  const { note, offset } = located;
  const { measure } = index.parts.get(note.partId)!.measures[note.measureIndex]!;
  const interval = viewInterval(measure, offset, note.staff, index.mode, 'written');
  try {
    return { interval, pitch: { kind: 'pitched', ...mapViewPitch(located.pitch, interval) } };
  } catch (error) {
    if (!(error instanceof ScoreError)) throw error;
    return { interval };
  }
}

function alignPitches(before: LocatedNote, after: LocatedNote, base: SourceIndex, target: SourceIndex): boolean {
  const old = writtenPitch(before, base), next = writtenPitch(after, target);
  if (old.pitch && next.pitch) {
    before.pitch = old.pitch;
    after.pitch = next.pitch;
    before.pitchView = after.pitchView = 'written';
    return true;
  }
  // Applying the same spelled interval preserves equality even past MusicXML's octave range.
  return before.pitch.kind !== after.pitch.kind || (base.mode === target.mode &&
    old.interval.diatonic === next.interval.diatonic && old.interval.chromatic === next.interval.chromatic);
}

function samePitch(a: ScoreDiffPitch, b: ScoreDiffPitch) {
  if (a.kind === 'pitched' && b.kind === 'pitched') return a.step === b.step && (a.alter ?? 0) === (b.alter ?? 0) && a.octave === b.octave;
  return a.kind === 'unpitched' && b.kind === 'unpitched' && a.displayStep === b.displayStep && a.displayOctave === b.displayOctave;
}

type Change =
  | { kind: 'added'; anchor: LocatedNote }
  | { kind: 'removed'; anchor: LocatedNote }
  | { kind: 'modified' | 'incomparable'; anchor: LocatedNote; before: LocatedNote; changed: ScoreNoteDiffField[]; pitchComparable: boolean };

function comparePair(before: LocatedNote, after: LocatedNote, base: SourceIndex, target: SourceIndex): Change | undefined {
  const pitchComparable = alignPitches(before, after, base, target);
  const changed: ScoreNoteDiffField[] = [];
  if (pitchComparable && !samePitch(before.pitch, after.pitch)) changed.push('pitch');
  const a = before.note, b = after.note;
  // The index serializes duration and at with Fraction.toFraction().
  if (a.duration !== b.duration || a.grace !== b.grace) changed.push('duration');
  if (a.partId !== b.partId || a.measureIndex !== b.measureIndex || a.staff !== b.staff ||
      a.voice !== b.voice || a.at !== b.at || !before.offset.equals(after.offset)) changed.push('position');
  if (!changed.length && pitchComparable) return;
  return { kind: changed.length ? 'modified' : 'incomparable', anchor: after, before, changed, pitchComparable };
}

function compareText(a: string, b: string) { return a < b ? -1 : a > b ? 1 : 0; }
function order(a: Change, b: Change) {
  const left = a.anchor, right = b.anchor;
  return left.address.sourceIndex - right.address.sourceIndex || left.address.partIndex - right.address.partIndex ||
    left.note.measureIndex - right.note.measureIndex || left.offset.compare(right.offset) ||
    left.note.staff - right.note.staff || compareText(left.note.voice, right.note.voice) ||
    compareText(left.note.id, right.note.id) || compareText(a.kind, b.kind);
}

function presentChange(change: Change): ScoreNoteDiffRow {
  if (change.kind === 'added') return { kind: 'added', after: present(change.anchor) };
  if (change.kind === 'removed') return { kind: 'removed', before: present(change.anchor) };
  return { kind: change.kind, before: present(change.before), after: present(change.anchor),
    changed: change.changed, pitchComparable: change.pitchComparable };
}

/** Compare two validated endpoints in the same score artifact group. */
export async function compareScoreVersions(
  beforeOwner: ScoreOwnerDocument, afterOwner: ScoreOwnerDocument, options: ScoreVersionDiffOptions = {},
): Promise<ScoreVersionDiff> {
  const { offset = 0, limit = 64, signal } = options;
  throwIfAborted(signal);
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 256)
    throw new ScoreError('invalid-edit', 'Choose a nonnegative score offset and a page size from 1 to 256.');
  const counts: ScoreVersionDiff['counts'] = { added: 0, removed: 0, modified: 0, incomparable: 0, unchanged: 0 };
  // Keep only the prefix ending at the requested page. The greatest retained key is the first to be displaced.
  const prefix = new TinyQueue<Change>([], (a, b) => order(b, a));
  function count(change: Change | undefined) {
    if (!change) { counts.unchanged++; return; }
    counts[change.kind]++;
    if (prefix.length === offset + limit) {
      if (order(change, prefix.peek()!) >= 0) return;
      prefix.pop();
    }
    prefix.push(change);
  }
  const information: { before: NativeScoreInfo; after: NativeScoreInfo } | undefined =
    offset === 0 ? { before: new Map(), after: new Map() } : undefined;
  let work = 0;
  for (const pair of pairSources(beforeOwner, afterOwner)) {
    await yieldToHost(signal);
    const base = pair.before && indexSource(pair.before, information?.before);
    await yieldToHost(signal);
    const target = pair.after && indexSource(pair.after, information?.after);
    if (base) for (const old of base.notes.values()) {
      if (++work % 256 === 0) await yieldToHost(signal);
      if (old.view.kind === 'rest') continue;
      const before = nativeNote(base, old), match = target?.notes.get(old.view.id);
      if (target && match && match.view.kind !== 'rest') count(comparePair(before, nativeNote(target, match), base, target));
      else count({ kind: 'removed', anchor: before });
    }
    if (target) for (const next of target.notes.values()) {
      if (++work % 256 === 0) await yieldToHost(signal);
      if (next.view.kind === 'rest') continue;
      const prior = base?.notes.get(next.view.id);
      if (!prior || prior.view.kind === 'rest') count({ kind: 'added', anchor: nativeNote(target, next) });
    }
  }
  const total = counts.added + counts.removed + counts.modified + counts.incomparable;
  const rows: ScoreNoteDiffRow[] = [];
  while (prefix.length > offset) rows.push(presentChange(prefix.pop()!));
  const documentInfoChanges = information
    ? await compareScoreDocumentInfo(beforeOwner, afterOwner, information.before, information.after, signal)
    : undefined;
  throwIfAborted(signal);
  return { scope: 'notated-notes', counts, offset, limit, total, ...(offset + limit < total ? { nextOffset: offset + limit } : {}), rows: rows.reverse(),
    ...(documentInfoChanges === undefined ? {} : { documentInfoChanges }) };
}
