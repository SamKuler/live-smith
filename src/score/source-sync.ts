import Fraction from 'fraction.js';
import type { Document } from '@xmldom/xmldom';
import { indexMusicXml } from './index.js';
import { applyScoreEdit } from './operations.js';
import { applyRhythmEdit, type RhythmEffect } from './rhythm-edit.js';
import type { SourceSpan } from './source-spans.js';
import { ScoreError, type ScoreSourceEdit, type ScoreNote } from './types.js';

/** Shared segment ownership; each source backend owns timing, identity allocation and final validation. */
export function createSourceScoreTransaction<Source>(bindings: Map<string, Source[]>, operations: {
  create(note: ScoreNote, inherit?: Source): Source;
  setPitch(source: Source, pitch: number): void;
  reshape(source: Source, before: SourceSpan | undefined, after: SourceSpan): void;
  remove(source: Source): void;
}) {
  const active = new Set([...bindings.values()].flat());
  const peersFor = (id: string): string[] | undefined => {
    const selected = new Set(bindings.get(id) ?? []);
    return selected.size ? [...bindings].filter(([, values]) => values.some(value => selected.has(value))).map(([id]) => id) : undefined;
  };
  function create(note: ScoreNote, inherit?: Source): Source {
    const source = operations.create(note, inherit); active.add(source); return source;
  }
  function reconcile(document: Document) {
    const after = indexMusicXml(document);
    for (const [id] of bindings) if (!after.notes.has(id)) bindings.delete(id);
    for (const [id, note] of after.notes) if (note.view.kind !== 'pitched') bindings.set(id, []);
    return after;
  }
  function prune() {
    const surviving = new Set([...bindings.values()].flat());
    for (const source of active) if (!surviving.has(source)) { operations.remove(source); active.delete(source); }
  }
  return {
    bindings: () => bindings,
    apply(document: Document, edit: ScoreSourceEdit): RhythmEffect {
      if (edit.type === 'set-duration' || edit.type === 'insert-event' || edit.type === 'split-event') {
        const effect = applyRhythmEdit(document, edit, peersFor), after = indexMusicXml(document);
        for (const sustain of effect.sustains) {
          const identities = new Set(sustain.previousSegmentIds.flatMap(id => bindings.get(id) ?? []));
          if (sustain.previousSegmentIds.length && identities.size !== 1) throw new ScoreError('invalid-edit', 'The sustained event needs one exact source identity.');
          const first = after.notes.get(sustain.segmentIds[0]!)!.view;
          const source = [...identities][0] ?? create({ ...first, at: sustain.after.start, duration: new Fraction(sustain.after.end).sub(sustain.after.start).toFraction() });
          operations.setPitch(source, first.midiPitch!);
          if (!sustain.before || !new Fraction(sustain.before.start).equals(sustain.after.start) || !new Fraction(sustain.before.end).equals(sustain.after.end)) {
            operations.reshape(source, sustain.before, sustain.after);
          }
          for (const id of sustain.previousSegmentIds) bindings.delete(id);
          for (const id of sustain.segmentIds) bindings.set(id, [source]);
        }
        reconcile(document); prune(); return effect;
      }
      const before = indexMusicXml(document), selected = before.notes.get(edit.noteId);
      if (!selected) throw new ScoreError('missing-note', 'The selected note is no longer in this score.');
      const selectedSources = bindings.get(edit.noteId) ?? [];
      if (selected.view.kind === 'pitched' && !selectedSources.length) throw new ScoreError('invalid-edit', 'The selected score note has no source identity.');
      const result = applyScoreEdit(document, edit, peersFor(edit.noteId)), after = reconcile(document);
      const effect: RhythmEffect = { removedNoteIds: result?.removedNoteIds ?? [], sustains: [], selection: result?.insertedNoteIds.length ? result.insertedNoteIds : after.notes.has(edit.noteId) ? [edit.noteId] : [] };
      if (edit.type === 'add-chord-note') {
        const insertedSegments = result!.insertedNoteIds, first = after.notes.get(insertedSegments[0]!)!.view;
        const source = create(first, selectedSources[0]!);
        for (const noteId of insertedSegments) bindings.set(noteId, [source]);
      } else if (edit.type === 'set-pitch' || edit.type === 'set-tab') {
        const changed = after.notes.get(edit.noteId)!.view;
        if (selectedSources.length) for (const source of selectedSources) operations.setPitch(source, changed.midiPitch!);
        else if (changed.kind === 'pitched') bindings.set(changed.id, [create(changed)]);
      }
      prune(); return effect;
    },
  };
}
