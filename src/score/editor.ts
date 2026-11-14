import { mixedXmlParts } from './mixed-parts.js';
import Fraction from 'fraction.js';
import { projectedMeterMaps } from './meter-projection.js';
import { deleteScorePart } from './delete-part.js';
import { applyStructureEdit, isStructureEdit } from './structure.js';
import { parseScoreEdits } from './commands.js';
import { prepareScoreClipboard, selectScoreClipboard } from './clipboard-fragment.js';
import { pasteScoreFragment, type ClipboardLaneMapping } from './clipboard-paste.js';
import { applyAnnotationEdit, isAnnotationEdit } from './annotations.js';
import { captureSlurs, reconcileRemovedSlurs } from './annotation-spans.js';
import { createClipScoreTransaction } from './clip-sync.js';
import { cloneJsonValue } from '../model/json-clone.js';
import type { RhythmEffect } from './rhythm-edit.js';
import { createSourceScoreTransaction } from './source-sync.js';
import { scorePerformanceView } from './performance-groups.js';
import { createMidiScoreTransaction } from './midi-sync.js';
import { snapshotScoreDocument } from './snapshot.js';
import { scoreDocumentView } from './document.js';
import { indexMusicXml } from './index.js';
import { parseMusicXml, serializeMusicXml } from './xml.js';
import { ScoreError, type ScoreDocument, type ScoreEdit, type ScoreEditResult, type ScoreEditResultWithFeedback, type ScorePasteTarget, type ScoreStructureEdit } from './types.js';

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
  function applyEdits(edits: readonly ScoreEdit[]): ScoreEditResult {
      if (!edits.length) return { document: snapshot(), selection: [] };
      const next = parseMusicXml(score.xml);
      const working = scorePerformanceView(score);
      const backends = working.groups.map(group => {
        const bindings = working.bindings.filter(binding => binding.source.groupId === group.id)
          .map(binding => ({ noteId: binding.noteId, sourceIds: [binding.source.sourceId] }));
        return group.kind === 'midi'
          ? createMidiScoreTransaction(group.id, { performance: group.performance, parts: group.parts, endpointResiduals: group.endpointResiduals, bindings }, next, group.routing === 'part')
          : createClipScoreTransaction(group.id, { sources: group.sources, sourceOrigin: group.sourceOrigin, endpointResiduals: group.endpointResiduals, partId: '', bindings }, next);
      });
      const defaults = new Map(working.defaults.map(value => [value.partId, value.groupId]));
      const sourceTransaction = createSourceScoreTransaction<import('./types.js').MidiScoreBacking | import('./types.js').ClipScoreBacking>(backends, defaults);
      let hasFeedback = false;
      let annotationSelection: string | undefined;
      const removedNoteIds = new Set<string>();
      let effect: RhythmEffect = { removedNoteIds: [], sustains: [], selection: [] };
      for (const edit of parseScoreEdits(edits)) {
        if (isStructureEdit(edit)) {
          if (edit.type === 'insert-measures') {
            const meters = working.meterProjections?.length ? projectedMeterMaps(serializeMusicXml(next)) : undefined;
            const inserted = sourceTransaction.insertMeasures(next,edit);
            if (working.meterProjections) working.meterProjections = working.meterProjections.map(value => {
              const present = new Set(meters?.get(value.partId)?.map(change=>JSON.stringify(change)));
              const changes = value.changes.filter(change=>present.has(JSON.stringify(change))).map(change=>({
                ...change, at: new Fraction(change.at).compare(inserted.boundaryBeat)>=0 ? new Fraction(change.at).add(inserted.durationBeats).toFraction() : change.at,
              }));
              return {...value,changes};
            });
            hasFeedback = true; annotationSelection = undefined;
            effect = {removedNoteIds:[],sustains:[],selection:[],cursor:inserted.cursor}; continue;
          }
          if (edit.type === 'delete-part') {
            const baseline = working.meterProjections?.find(value => value.partId === edit.partId);
            const currentMeters = baseline ? projectedMeterMaps(serializeMusicXml(next)) : undefined;
            const projectedMeter = !!baseline && !!currentMeters && JSON.stringify(currentMeters.get(edit.partId)) === JSON.stringify(baseline.changes);
            sourceTransaction.structure(next, bindings => {
              const bound = working.groups.length ? new Set(bindings.keys()) : new Set<string>();
              const parts = working.groups.length ? mixedXmlParts(indexMusicXml(next), bindings, working.groups, defaults).parts : undefined;
              return deleteScorePart(next, edit.partId, bound, parts, projectedMeter);
            });
            defaults.delete(edit.partId);
            working.defaults = working.defaults.filter(value => value.partId !== edit.partId);
            if (working.meterProjections) working.meterProjections = working.meterProjections.filter(value => value.partId !== edit.partId);
            for (const group of working.groups) if (group.kind === 'midi') {
              const position = group.parts.findIndex(value => value.partId === edit.partId);
              if (position >= 0) group.parts.splice(position, 1);
            }
            if (effect.cursor?.partId === edit.partId) { const { cursor: _cursor, ...rest } = effect; effect = rest; }
            const remaining = indexMusicXml(next);
            effect = { ...effect, selection: effect.selection.filter(id => remaining.notes.has(id)) };
            if (annotationSelection && !remaining.annotations.annotations.some(value => value.view.id === annotationSelection) && !remaining.annotations.directions.some(value => value.view.id === annotationSelection)) annotationSelection = undefined;
            continue;
          }
          const cursor = applyStructureEdit(next, edit);
          if (cursor) { hasFeedback = true; annotationSelection = undefined; effect = { removedNoteIds: [], sustains: [], selection: [], cursor }; }
          continue;
        }
        hasFeedback = true;
        annotationSelection = undefined;
        if (isAnnotationEdit(edit)) {
          const feedback = applyAnnotationEdit(next, edit); annotationSelection = feedback.annotationSelection;
          effect = { removedNoteIds: [], sustains: [], selection: feedback.selection }; continue;
        }
        const slurs = edit.type === 'delete-note' ? captureSlurs(next) : [];
        if (edit.type === 'delete-note' && removedNoteIds.has(edit.noteId) && !next.getElementById(edit.noteId)) continue;
        effect = sourceTransaction.apply(next, edit);
        if (slurs.length) reconcileRemovedSlurs(next, slurs);
        for (const id of effect.removedNoteIds) removedNoteIds.add(id);
      }
      indexMusicXml(next);
      const results = sourceTransaction.finish();
      const groups = working.groups.map((group, i) => {
        const result = results[i]!;
        if (group.kind === 'midi') {
          const midi = result as import('./types.js').MidiScoreBacking;
          return { id: group.id, kind: 'midi' as const, ...(group.routing ? { routing: group.routing } : {}), performance: midi.performance, parts: midi.parts, endpointResiduals: midi.endpointResiduals! };
        }
        const clip = result as import('./types.js').ClipScoreBacking;
        return { id: group.id, kind: 'clip' as const, ...(group.routing ? { routing: group.routing } : {}), sources: clip.sources, sourceOrigin: clip.sourceOrigin, endpointResiduals: clip.endpointResiduals };
      });
      const bindings = results.flatMap((result, i) => result.bindings.flatMap(binding => binding.sourceIds.map(sourceId => ({ noteId: binding.noteId, source: { groupId: groups[i]!.id, sourceId } }))));
      const candidate = snapshotScoreDocument({ ...working, xml: serializeMusicXml(next), groups, bindings });
      const comparable = (value: ScoreDocument) => { const { revision: _revision, ...content } = scorePerformanceView(value); return JSON.stringify(content); };
      if (comparable(candidate) !== comparable(score)) {
        const revision = nextRevision();
        history.push(score); future.length = 0;
        score = { ...candidate, revision };
      }
      return { document: snapshot(), ...(hasFeedback ? { selection: effect.selection, ...(annotationSelection ? { annotationSelection } : {}), ...(effect.cursor ? { cursor: effect.cursor } : {}) } : {}) };
  }
  function apply(edits: readonly Exclude<ScoreEdit, ScoreStructureEdit>[], expectedRevision: number): ScoreEditResultWithFeedback;
  function apply(edits: readonly ScoreEdit[], expectedRevision: number): ScoreEditResult;
  function apply(edits: readonly ScoreEdit[], expectedRevision: number): ScoreEditResult {
    current(expectedRevision);
    return applyEdits(edits);
  }
  return {
    snapshot,
    documentView: () => scoreDocumentView(score),
    get canUndo() { return history.length > 0; },
    get canRedo() { return future.length > 0; },
    prepareClipboard(noteIds: readonly string[], anchorNoteId: string, expectedRevision: number) {
      current(expectedRevision);
      return prepareScoreClipboard(score, noteIds, anchorNoteId);
    },
    pasteClipboard(text: string, target: ScorePasteTarget, lanes: readonly ClipboardLaneMapping[] | undefined, expectedRevision: number): ScoreEditResultWithFeedback {
      current(expectedRevision);
      const next = parseMusicXml(score.xml), working = scorePerformanceView(score);
      const feedback = pasteScoreFragment(next, working, text, target, lanes);
      const candidate = snapshotScoreDocument({ ...working, xml: serializeMusicXml(next) });
      const revision = nextRevision();
      history.push(score); future.length = 0; score = { ...candidate, revision };
      return { document: snapshot(), ...feedback };
    },
    cutClipboard(noteIds: readonly string[], anchorNoteId: string, expectedRevision: number): ScoreEditResultWithFeedback {
      current(expectedRevision);
      const { selection } = selectScoreClipboard(score, noteIds, anchorNoteId);
      const edits: ScoreEdit[] = selection.events.filter(event => event[0]!.view.kind !== 'rest' || noteIds.includes(event[0]!.view.id)).map(event => ({ type: 'delete-note', noteId: event[0]!.view.id }));
      const result = applyEdits(edits);
      return { ...result, selection: [] };
    },
    apply,
    undo: (expectedRevision: number) => restore(history, future, expectedRevision),
    redo: (expectedRevision: number) => restore(future, history, expectedRevision),
  };
}
