import { cloneJsonValue } from '../model/json-clone.js';
import { applyRhythmEdit, type RhythmEffect } from './rhythm-edit.js';
import { applyScoreEdit } from './operations.js';
import { createMidiScoreTransaction } from './midi-sync.js';
import { snapshotScoreDocument } from './snapshot.js';
import { indexMusicXml } from './index.js';
import { parseMusicXml, serializeMusicXml } from './xml.js';
import { ScoreError, type ScoreDocument, type ScoreEdit, type ScoreEditResult } from './types.js';

/** Each accepted command batch is one reversible edit with a monotonic revision. */
export function createScoreEditor(initial: ScoreDocument) {
  let score = snapshotScoreDocument(initial);
  const history: ScoreDocument[] = [], future: ScoreDocument[] = [];
  const snapshot = (): ScoreDocument => cloneJsonValue(score);
  function current(revision: number) {
    if (!Number.isSafeInteger(revision) || revision !== score.revision) throw new ScoreError('revision-conflict', 'The score revision changed. Reload before editing.');
  }
  function nextRevision(): number {
    if (score.revision === Number.MAX_SAFE_INTEGER) throw new ScoreError('revision-conflict', 'The score revision limit has been reached.');
    return score.revision + 1;
  }
  function restore(from: ScoreDocument[], into: ScoreDocument[], revision: number): ScoreDocument {
    current(revision);
    const restored = from.at(-1);
    if (restored !== undefined) {
      const revision = nextRevision();
      from.pop(); into.push(score); score = { ...restored, revision };
    }
    return snapshot();
  }
  return {
    snapshot,
    documentView: (): Pick<ScoreDocument, 'format' | 'version' | 'revision' | 'xml'> => ({
      format: score.format, version: score.version, revision: score.revision, xml: score.xml,
    }),
    get canUndo() { return history.length > 0; },
    get canRedo() { return future.length > 0; },
    apply(edits: readonly ScoreEdit[], expectedRevision: number): ScoreEditResult {
      current(expectedRevision);
      if (!edits.length) return { document: snapshot(), selection: [] };
      const next = parseMusicXml(score.xml);
      const midiTransaction = score.midi ? createMidiScoreTransaction(score.midi, next) : undefined;
      const removedNoteIds = new Set<string>();
      let effect: RhythmEffect = { removedNoteIds: [], sustains: [], selection: [] };
      for (const edit of edits) {
        if (edit.type === 'delete-note' && removedNoteIds.has(edit.noteId) && !next.getElementById(edit.noteId)) continue;
        if (midiTransaction) effect = midiTransaction.apply(next, edit);
        else if (edit.type === 'set-duration' || edit.type === 'insert-event' || edit.type === 'split-event') effect = applyRhythmEdit(next, edit);
        else {
          const result = applyScoreEdit(next, edit);
          effect = { removedNoteIds: result?.removedNoteIds ?? [], sustains: [], selection: result?.insertedNoteIds.length ? result.insertedNoteIds : next.getElementById(edit.noteId) ? [edit.noteId] : [] };
        }
        for (const id of effect.removedNoteIds) removedNoteIds.add(id);
      }
      indexMusicXml(next);
      const midi = midiTransaction?.finish();
      const xml = serializeMusicXml(next);
      // Replacing a source note can change its performance while retaining identical notation.
      if (xml !== score.xml || (midi?.performance !== score.midi?.performance && JSON.stringify(midi) !== JSON.stringify(score.midi))) {
        const revision = nextRevision();
        history.push(score); future.length = 0;
        score = { ...score, xml, ...(midi ? { midi } : {}), revision };
      }
      return { document: snapshot(), selection: effect.selection, ...(effect.cursor ? { cursor: effect.cursor } : {}) };
    },
    undo: (expectedRevision: number) => restore(history, future, expectedRevision),
    redo: (expectedRevision: number) => restore(future, history, expectedRevision),
  };
}
