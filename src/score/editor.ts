import { cloneJsonValue } from '../model/json-clone.js';
import { throwIfAborted } from '../runtime/host.js';
import { prepareScoreClipboard } from './clipboard-fragment.js';
import type { ClipboardLaneMapping } from './clipboard-paste.js';
import { scoreDocumentView } from './document.js';
import { applyLeafScoreEdits, cutLeafScoreClipboard, pasteLeafScoreClipboard } from './leaf-transaction.js';
import { scorePerformanceView } from './performance-groups.js';
import { snapshotScoreDocument } from './snapshot.js';
import { ScoreError, type ScoreDocument, type ScoreDocumentView, type ScoreEdit, type ScoreEditResult, type ScoreEditResultWithFeedback, type ScorePasteTarget, type ScoreStructureEdit } from './types.js';

export type ScoreEditorWork = { signal?: AbortSignal; assertCurrent?: () => void };

function assertWorkCurrent(work: ScoreEditorWork) {
  work.assertCurrent?.();
  throwIfAborted(work.signal);
}

/** Leaf display uses its canonical XML independently of playback export capabilities. */
async function prepareDocumentView(document: ScoreDocument): Promise<ScoreDocumentView> {
  return scoreDocumentView(document);
}

function comparable(document: ScoreDocument): string {
  const { revision: _revision, ...content } = scorePerformanceView(document);
  return JSON.stringify(content);
}

/** Each ready command batch publishes content, display and history in one synchronous commit. */
export async function createScoreEditor(initial: ScoreDocument, work: ScoreEditorWork = {}) {
  assertWorkCurrent(work);
  let score = snapshotScoreDocument(initial);
  let view = await prepareDocumentView(score);
  assertWorkCurrent(work);
  const history: ScoreDocument[] = [], future: ScoreDocument[] = [];
  const snapshot = (): ScoreDocument => cloneJsonValue(score);
  function current(revision: number) {
    if (!Number.isSafeInteger(revision) || revision !== score.revision) throw new ScoreError('revision-conflict', 'The score revision changed. Reload before editing.');
  }
  function nextRevision(): number {
    if (score.revision === Number.MAX_SAFE_INTEGER) throw new ScoreError('revision-conflict', 'The score revision limit has been reached.');
    return score.revision + 1;
  }
  async function commit<Result extends ScoreEditResult>(result: Result, expectedRevision: number, work: ScoreEditorWork, alwaysChanged = false): Promise<Result> {
    const changed = alwaysChanged || comparable(result.document) !== comparable(score);
    const candidate = changed ? { ...result.document, revision: nextRevision() } : score;
    const candidateView = await prepareDocumentView(candidate);
    assertWorkCurrent(work);
    current(expectedRevision);
    if (changed) {
      history.push(score); future.length = 0;
      score = candidate; view = candidateView;
    }
    return { ...result, document: snapshot() };
  }
  async function restore(from: ScoreDocument[], into: ScoreDocument[], expectedRevision: number, work: ScoreEditorWork): Promise<ScoreDocument> {
    assertWorkCurrent(work);
    current(expectedRevision);
    const restored = from.at(-1);
    if (restored === undefined) return snapshot();
    const candidate = { ...restored, revision: nextRevision() };
    const candidateView = await prepareDocumentView(candidate);
    assertWorkCurrent(work);
    current(expectedRevision);
    from.pop(); into.push(score); score = candidate; view = candidateView;
    return snapshot();
  }
  function apply(edits: readonly Exclude<ScoreEdit, ScoreStructureEdit>[], expectedRevision: number, work?: ScoreEditorWork): Promise<ScoreEditResultWithFeedback>;
  function apply(edits: readonly ScoreEdit[], expectedRevision: number, work?: ScoreEditorWork): Promise<ScoreEditResult>;
  async function apply(edits: readonly ScoreEdit[], expectedRevision: number, work: ScoreEditorWork = {}): Promise<ScoreEditResult> {
    assertWorkCurrent(work);
    current(expectedRevision);
    return commit(applyLeafScoreEdits(score, edits), expectedRevision, work);
  }
  return {
    snapshot,
    documentView: () => ({ ...view }),
    get canUndo() { return history.length > 0; },
    get canRedo() { return future.length > 0; },
    prepareClipboard(noteIds: readonly string[], anchorNoteId: string, expectedRevision: number) {
      current(expectedRevision);
      return prepareScoreClipboard(score, noteIds, anchorNoteId);
    },
    async pasteClipboard(text: string, target: ScorePasteTarget, lanes: readonly ClipboardLaneMapping[] | undefined, expectedRevision: number, work: ScoreEditorWork = {}): Promise<ScoreEditResultWithFeedback> {
      assertWorkCurrent(work);
      current(expectedRevision);
      return commit(pasteLeafScoreClipboard(score, text, target, lanes), expectedRevision, work, true);
    },
    async cutClipboard(noteIds: readonly string[], anchorNoteId: string, expectedRevision: number, work: ScoreEditorWork = {}): Promise<ScoreEditResultWithFeedback> {
      assertWorkCurrent(work);
      current(expectedRevision);
      return commit(cutLeafScoreClipboard(score, noteIds, anchorNoteId), expectedRevision, work);
    },
    apply,
    undo: (expectedRevision: number, work: ScoreEditorWork = {}) => restore(history, future, expectedRevision, work),
    redo: (expectedRevision: number, work: ScoreEditorWork = {}) => restore(future, history, expectedRevision, work),
  };
}

export type ScoreEditor = Awaited<ReturnType<typeof createScoreEditor>>;
