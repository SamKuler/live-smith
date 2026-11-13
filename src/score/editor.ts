import { parseScoreEdits } from './commands.js';
import { applyAnnotationEdit, isAnnotationEdit } from './annotations.js';
import { captureSlurs, reconcileRemovedSlurs } from './annotation-spans.js';
import { createClipScoreTransaction } from './clip-sync.js';
import { cloneJsonValue } from '../model/json-clone.js';
import { applyRhythmEdit, type RhythmEffect } from './rhythm-edit.js';
import { applyScoreEdit } from './operations.js';
import { createMidiScoreTransaction } from './midi-sync.js';
import { snapshotScoreDocument } from './snapshot.js';
import { scoreDocumentView } from './document.js';
import { assertUnambiguousTie, indexScoreTies } from './ties.js';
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
    documentView: () => scoreDocumentView(score),
    get canUndo() { return history.length > 0; },
    get canRedo() { return future.length > 0; },
    apply(edits: readonly ScoreEdit[], expectedRevision: number): ScoreEditResult {
      current(expectedRevision);
      if (!edits.length) return { document: snapshot(), selection: [] };
      const next = parseMusicXml(score.xml);
      let midiTransaction: ReturnType<typeof createMidiScoreTransaction> | undefined;
      let clipTransaction: ReturnType<typeof createClipScoreTransaction> | undefined;
      let annotationSelection: string | undefined;
      const removedNoteIds = new Set<string>();
      let pitchIdentity: { groups: Map<string, readonly string[]>; ambiguous: ReadonlySet<string> } | undefined;
      let effect: RhythmEffect = { removedNoteIds: [], sustains: [], selection: [] };
      for (const edit of parseScoreEdits(edits)) {
        annotationSelection = undefined;
        if (isAnnotationEdit(edit)) {
          const feedback = applyAnnotationEdit(next, edit); annotationSelection = feedback.annotationSelection;
          effect = { removedNoteIds: [], sustains: [], selection: feedback.selection }; continue;
        }
        if (score.midi && !midiTransaction) midiTransaction = createMidiScoreTransaction(score.midi, next);
        if (score.clipSource && !clipTransaction) clipTransaction = createClipScoreTransaction(score.clipSource, next);
        const sourceTransaction = midiTransaction ?? clipTransaction;
        const slurs = edit.type === 'delete-note' ? captureSlurs(next) : [];
        if (edit.type === 'delete-note' && removedNoteIds.has(edit.noteId) && !next.getElementById(edit.noteId)) continue;
        if (edit.type === 'transform-events') pitchIdentity = undefined;
        if (sourceTransaction) effect = sourceTransaction.apply(next, edit);
        else if (edit.type === 'set-duration' || edit.type === 'insert-event' || edit.type === 'split-event' || edit.type === 'transform-events') {
          pitchIdentity = undefined;
          effect = applyRhythmEdit(next, edit);
        } else {
          let peers: readonly string[] | undefined;
          if (edit.type === 'set-pitch' || edit.type === 'set-tab') {
            if (!pitchIdentity) {
              const ties = indexScoreTies(indexMusicXml(next).notes.values());
              const identities = new Map([...new Set(ties.groups.values())].map(group => [group, group.map(note => note.view.id)]));
              pitchIdentity = { groups: new Map([...ties.groups].map(([id, group]) => [id, identities.get(group)!])), ambiguous: ties.ambiguous };
            }
            // Pitch gestures retain their segment identities through temporary unisons.
            assertUnambiguousTie(pitchIdentity, edit.noteId);
            peers = pitchIdentity.groups.get(edit.noteId);
          } else if (edit.type === 'add-chord-note' || edit.type === 'delete-note') pitchIdentity = undefined;
          const result = applyScoreEdit(next, edit, peers);
          effect = { removedNoteIds: result?.removedNoteIds ?? [], sustains: [], selection: result?.insertedNoteIds.length ? result.insertedNoteIds : next.getElementById(edit.noteId) ? [edit.noteId] : [] };
        }
        if (slurs.length) reconcileRemovedSlurs(next, slurs);
        for (const id of effect.removedNoteIds) removedNoteIds.add(id);
      }
      indexMusicXml(next);
      const midi = midiTransaction?.finish() ?? score.midi;
      const clipSource = clipTransaction?.finish() ?? score.clipSource;
      const xml = serializeMusicXml(next);
      // Replacing a source note can change its performance while retaining identical notation.
      if (xml !== score.xml || (midi?.performance !== score.midi?.performance && JSON.stringify(midi) !== JSON.stringify(score.midi)) || JSON.stringify(clipSource) !== JSON.stringify(score.clipSource)) {
        const revision = nextRevision();
        history.push(score); future.length = 0;
        score = { ...score, xml, ...(midi ? { midi } : {}), ...(clipSource ? { clipSource } : {}), revision };
      }
      return { document: snapshot(), selection: effect.selection, ...(annotationSelection ? { annotationSelection } : {}), ...(effect.cursor ? { cursor: effect.cursor } : {}) };
    },
    undo: (expectedRevision: number) => restore(history, future, expectedRevision),
    redo: (expectedRevision: number) => restore(future, history, expectedRevision),
  };
}
