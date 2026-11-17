import { isDeepStrictEqual } from 'node:util';
import { cloneJsonValue } from '../model/json-clone.js';
import { throwIfAborted } from '../runtime/host.js';
import { parseScoreOwnerEdits } from './commands.js';
import { projectNotation } from './project-notation.js';
import { routeProjectEdits, projectedFeedback } from './project-edits.js';
import { prepareScoreClipboard } from './clipboard-fragment.js';
import type { ClipboardLaneMapping } from './clipboard-paste.js';
import { applyLeafScoreEdits, cutLeafScoreClipboard, pasteLeafScoreClipboard } from './leaf-transaction.js';
import { scorePerformanceView } from './performance-groups.js';
import { arrangeScore, appendScoreSource, type AppendScoreSourceOptions, projectSource, scoreOwnerView, snapshotScoreOwner, type ScoreOwnerDocument, type ScoreProjectV3 } from './project.js';
import { isArrangementEdit, ScoreError, type ScoreDocument, type ScoreDocumentView, type ScoreEdit, type ScoreOwnerEdit, type ScoreEditFeedback, type ScoreEditResult, type ScorePasteTarget, type ScoreStructureEdit } from './types.js';

export type ScoreEditorWork = { signal?: AbortSignal; assertCurrent?: () => void; sourceId?: string };

function assertWorkCurrent(work: ScoreEditorWork) {
  work.assertCurrent?.();
  throwIfAborted(work.signal);
}

function comparable(document: ScoreDocument): string {
  const { revision: _revision, ...content } = scorePerformanceView(document);
  return JSON.stringify(content);
}

interface Editor<D extends ScoreOwnerDocument> {
  snapshot(): D;
  documentView(sourceId?: string): ScoreDocumentView;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  apply(edits: readonly Exclude<ScoreEdit, ScoreStructureEdit>[], revision: number, work?: ScoreEditorWork): Promise<{ document: D } & ScoreEditFeedback>;
  apply(edits: readonly ScoreOwnerEdit[], revision: number, work?: ScoreEditorWork): Promise<{ document: D } & Partial<ScoreEditFeedback>>;
  undo(revision: number, work?: ScoreEditorWork): Promise<D>;
  redo(revision: number, work?: ScoreEditorWork): Promise<D>;
  prepareClipboard(noteIds: readonly string[], anchorNoteId: string, revision: number, sourceId?: string): ReturnType<typeof prepareScoreClipboard>;
  cutClipboard(noteIds: readonly string[], anchorNoteId: string, revision: number, work?: ScoreEditorWork): Promise<{ document: D } & ScoreEditFeedback>;
  pasteClipboard(text: string, target: ScorePasteTarget, lanes: readonly ClipboardLaneMapping[] | undefined, revision: number, work?: ScoreEditorWork): Promise<{ document: D } & ScoreEditFeedback>;
}

export type ScoreEditor = Editor<ScoreDocument>;
/** A leaf editor exposes only transactions that keep its document a V1/V2 score. */
export async function createScoreEditor(initial: ScoreDocument, work: ScoreEditorWork = {}): Promise<ScoreEditor> {
  const editor: Editor<ScoreOwnerDocument> = await createScoreOwnerEditor(initial, work);
  return editor as ScoreEditor;
}

/** Content and history move together only after the complete view has been prepared. */
export async function createScoreOwnerEditor(initial: ScoreOwnerDocument, work: ScoreEditorWork = {}) {
  assertWorkCurrent(work);
  let score = snapshotScoreOwner(initial);
  const prepare = (owner: ScoreOwnerDocument) => owner.version === 3 ? projectNotation(owner) : { view: scoreOwnerView(owner) };
  let prepared = await Promise.resolve(prepare(score));
  assertWorkCurrent(work);
  const history: ScoreOwnerDocument[] = [], future: ScoreOwnerDocument[] = [];
  const snapshot = () => cloneJsonValue(score);
  let publishing = false;
  function current(revision: number) {
    if (publishing || !Number.isSafeInteger(revision) || revision !== score.revision) throw new ScoreError('revision-conflict', 'The score revision changed. Reload before editing.');
  }
  function nextRevision(): number {
    if (score.revision === Number.MAX_SAFE_INTEGER) throw new ScoreError('revision-conflict', 'The score revision limit has been reached.');
    return score.revision + 1;
  }
  function leaf(sourceId?: string): ScoreDocument {
    if (score.version !== 3 && sourceId === undefined) return score;
    if (score.version === 3 && sourceId !== undefined) return projectSource(score, sourceId).document;
    throw new ScoreError('invalid-edit', 'Choose a score source to edit.');
  }
  async function commit<D extends ScoreOwnerDocument>(candidate: D, expectedRevision: number, work: ScoreEditorWork, save?: (document: D) => Promise<void>) {
    candidate = { ...candidate, revision: nextRevision() };
    const candidateView = await Promise.resolve(prepare(candidate));
    assertWorkCurrent(work); current(expectedRevision);
    if (save) {
      publishing = true;
      try { await save(candidate); } finally { publishing = false; }
    }
    history.push(score); future.length = 0; score = candidate; prepared = candidateView;
  }
  async function edit<Result extends ScoreEditResult>(old: ScoreDocument, result: Result, revision: number, work: ScoreEditorWork, alwaysChanged = false) {
    if (alwaysChanged || comparable(old) !== comparable(result.document)) {
      const candidate = score.version === 3 ? { ...score, sources: score.sources.map(source =>
        source.id === work.sourceId ? { ...source, document: scorePerformanceView(result.document) } : source) } : result.document;
      await commit(candidate, revision, work);
    } else { await Promise.resolve(); assertWorkCurrent(work); current(revision); }
    const { document: _leaf, ...feedback } = result;
    return { ...feedback, document: snapshot() };
  }
  async function restore(from: ScoreOwnerDocument[], into: ScoreOwnerDocument[], revision: number, work: ScoreEditorWork) {
    assertWorkCurrent(work); current(revision);
    const restored = from.at(-1);
    if (restored === undefined) return snapshot();
    const candidate = { ...restored, revision: nextRevision() };
    const candidateView = await Promise.resolve(prepare(candidate));
    assertWorkCurrent(work); current(revision);
    from.pop(); into.push(score); score = candidate; prepared = candidateView;
    return snapshot();
  }
  function apply(edits: readonly Exclude<ScoreEdit, ScoreStructureEdit>[], revision: number, work?: ScoreEditorWork): Promise<{ document: ScoreOwnerDocument } & ScoreEditFeedback>;
  function apply(edits: readonly ScoreOwnerEdit[], revision: number, work?: ScoreEditorWork): Promise<{ document: ScoreOwnerDocument } & Partial<ScoreEditFeedback>>;
  async function apply(edits: readonly ScoreOwnerEdit[], revision: number, work: ScoreEditorWork = {}) {
    assertWorkCurrent(work); current(revision);
    const commands = Array.isArray(edits) && edits.length === 0 ? [] : parseScoreOwnerEdits(edits);
    const arrangement = commands.filter(isArrangementEdit);
    if (arrangement.length) {
      if (score.version !== 3 || work.sourceId !== undefined || commands.length !== arrangement.length) throw new ScoreError('invalid-edit', 'Arrange occurrences in a separate full-score edit.');
      const candidate = arrangeScore(score, arrangement);
      if (!isDeepStrictEqual(score.occurrences, candidate.occurrences)) await commit(candidate, revision, work);
      return { document: snapshot(), selection: [] };
    }
    const notation = commands.filter(edit => !isArrangementEdit(edit));
    if (score.version === 3 && work.sourceId === undefined && 'resolve' in prepared) {
      if (!commands.length) return { document: snapshot(), selection: [] };
      const routed = routeProjectEdits(prepared, notation);
      let changed = false;
      const sources = score.sources.map(source => {
        const operations = routed.get(source.id);
        if (!operations) return source;
        const result = applyLeafScoreEdits(source.document, operations.map(op => op.edit), (i, feedback) => { operations[i]!.feedback = feedback; });
        if (isDeepStrictEqual(source.document, result.document)) return source;
        changed = true;
        return { ...source, document: result.document };
      });
      if (changed) await commit({ ...score, sources }, revision, work);
      else { await Promise.resolve(); assertWorkCurrent(work); current(revision); }
      return { ...projectedFeedback(prepared, routed), document: snapshot() };
    }
    const document = leaf(work.sourceId);
    return edit(document, applyLeafScoreEdits(document, notation), revision, work);
  }
  return {
    snapshot, apply, leaf,
    get projectSources() {
      return 'sources' in prepared ? prepared.sources.map(source => ({ ...source })) : undefined;
    },
    get occurrences() { return score.version === 3 ? score.occurrences.map(item => ({ ...item, at: item.at ?? '0' })) : undefined; },
    get isProject() { return score.version === 3; },
    documentView: (sourceId?: string) => sourceId === undefined ? { ...prepared.view } : scoreOwnerView(score, sourceId),
    async append(document: ScoreDocument, revision: number, save: (candidate: ScoreProjectV3) => Promise<void>, work: ScoreEditorWork = {}, options?: AppendScoreSourceOptions) {
      assertWorkCurrent(work); current(revision);
      await commit(appendScoreSource(score, document, options), revision, work, save);
    },
    get canUndo() { return history.length > 0; },
    get canRedo() { return future.length > 0; },
    prepareClipboard(noteIds: readonly string[], anchorNoteId: string, revision: number, sourceId?: string) {
      current(revision); return prepareScoreClipboard(leaf(sourceId), noteIds, anchorNoteId);
    },
    async pasteClipboard(text: string, target: ScorePasteTarget, lanes: readonly ClipboardLaneMapping[] | undefined, revision: number, work: ScoreEditorWork = {}) {
      assertWorkCurrent(work); current(revision);
      const document = leaf(work.sourceId);
      return edit(document, pasteLeafScoreClipboard(document, text, target, lanes), revision, work, true);
    },
    async cutClipboard(noteIds: readonly string[], anchorNoteId: string, revision: number, work: ScoreEditorWork = {}) {
      assertWorkCurrent(work); current(revision);
      const document = leaf(work.sourceId);
      return edit(document, cutLeafScoreClipboard(document, noteIds, anchorNoteId), revision, work);
    },
    undo: (revision: number, work: ScoreEditorWork = {}) => restore(history, future, revision, work),
    redo: (revision: number, work: ScoreEditorWork = {}) => restore(future, history, revision, work),
  };
}
