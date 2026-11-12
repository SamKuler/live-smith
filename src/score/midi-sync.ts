import Fraction from 'fraction.js';
import type { Document } from '@xmldom/xmldom';
import { indexMusicXml } from './index.js';
import { applyScoreEdit } from './operations.js';
import { applyMidiPerformanceEditsWithResult, performanceNotes, type MidiPerformanceEdit, type MidiPerformanceNote } from './midi-performance.js';
import { ScoreError, type MidiScoreBacking, type ScoreEdit } from './types.js';

type NoteInput = Omit<Extract<MidiPerformanceEdit, { type: 'insert-note' }>, 'type'>;
interface SourceNote { original?: MidiPerformanceNote; current: NoteInput | undefined }

/** One gesture resolves exact source identities and validates MIDI pairing at its final state. */
export function createMidiScoreTransaction(backing: MidiScoreBacking) {
  const sources: SourceNote[] = performanceNotes(backing.performance).map(note => ({ original: note, current: note }));
  const originals = new Map(sources.map(source => [source.original!.id, source]));
  const bindings = new Map(backing.bindings.map(binding => [binding.noteId, binding.sourceIds.map(id => {
    const source = originals.get(id);
    if (!source) throw new ScoreError('invalid-edit', 'The bound source MIDI note is missing.');
    return source;
  })]));

  return {
    apply(document: Document, edit: ScoreEdit): readonly string[] {
      if (edit.type === 'set-lyric' || edit.type === 'set-articulation') return applyScoreEdit(document, edit) ?? [];
      const before = indexMusicXml(document), selected = before.notes.get(edit.noteId);
      if (!selected) throw new ScoreError('missing-note', 'The selected note is no longer in this score.');
      const selectedSources = bindings.get(edit.noteId) ?? [];
      if (selected.view.kind === 'pitched' && !selectedSources.length) {
        throw new ScoreError('invalid-edit', 'The selected score note has no source MIDI identity.');
      }
      const selectedSet = new Set(selectedSources);
      const peerIds = selectedSources.length
        ? [...bindings].filter(([, sources]) => sources.some(source => selectedSet.has(source))).map(([id]) => id) : undefined;
      const removedNoteIds = applyScoreEdit(document, edit, peerIds) ?? [];
      const after = indexMusicXml(document);
      for (const [noteId] of bindings) {
        const note = after.notes.get(noteId);
        if (!note) bindings.delete(noteId);
        else if (note.view.kind !== 'pitched') bindings.set(noteId, []);
      }

      if (edit.type === 'delete-note') {
        const surviving = new Set([...bindings.values()].flat());
        for (const source of selectedSources) if (!surviving.has(source)) source.current = undefined;
      } else if (edit.type === 'add-chord-note') {
        // Each created ID belongs to this command, including every new tied segment.
        const insertedSegments = [...after.notes.keys()].filter(id => !before.notes.has(id));
        const original = selectedSources[0]!.current!;
        const first = after.notes.get(insertedSegments[0]!)!.view;
        const source: SourceNote = { current: { trackId: original.trackId, channel: original.channel,
          pitch: first.midiPitch!, startTick: original.startTick, endTick: original.endTick,
          velocity: original.velocity, releaseVelocity: original.releaseVelocity ?? 64 } };
        sources.push(source);
        for (const noteId of insertedSegments) bindings.set(noteId, [source]);
      } else {
        const changed = after.notes.get(edit.noteId)!.view;
        if (selectedSources.length) {
          for (const source of selectedSources) source.current = { ...source.current!, pitch: changed.midiPitch! };
        } else if (changed.kind === 'pitched') {
          const part = backing.parts.find(part => part.partId === changed.partId);
          if (!part) throw new ScoreError('invalid-edit', 'The score part has no destination MIDI track and channel.');
          const ppq = backing.performance.ticksPerQuarterNote;
          const source: SourceNote = { current: { trackId: part.trackId, channel: part.channel, pitch: changed.midiPitch!,
            startTick: Math.round(new Fraction(changed.at).mul(ppq).valueOf()),
            endTick: Math.round(new Fraction(changed.at).add(changed.duration).mul(ppq).valueOf()), velocity: 80, releaseVelocity: 64 } };
          sources.push(source); bindings.set(changed.id, [source]);
        }
      }
      return removedNoteIds;
    },
    finish(): MidiScoreBacking {
      const edits: MidiPerformanceEdit[] = [], inserted: SourceNote[] = [];
      const identities = new Map<SourceNote, string>();
      for (const source of sources) {
        if (source.original) {
          identities.set(source, source.original.id);
          if (!source.current) edits.push({ type: 'delete-note', id: source.original.id });
          else if (source.current.pitch !== source.original.pitch) edits.push({ type: 'update-note', id: source.original.id, pitch: source.current.pitch });
        } else if (source.current) {
          edits.push({ type: 'insert-note', ...source.current }); inserted.push(source);
        }
      }
      const result = applyMidiPerformanceEditsWithResult(backing.performance, edits);
      inserted.forEach((source, index) => identities.set(source, result.insertedNoteIds[index]!));
      return { ...backing, performance: result.state,
        bindings: [...bindings].map(([noteId, sources]) => ({ noteId, sourceIds: sources.map(source => identities.get(source)!) })) };
    },
  };
}
