import Fraction from 'fraction.js';
import type { Document } from '@xmldom/xmldom';
import { indexMusicXml } from './index.js';
import { applyScoreEdit } from './operations.js';
import { applyRhythmEdit, type RhythmEffect } from './rhythm-edit.js';
import { endpointResiduals } from './midi-endpoints.js';
import { roundTick } from './rhythm-time.js';
import { applyMidiPerformanceEditsWithResult, performanceNotes, type MidiPerformanceEdit, type MidiPerformanceNote } from './midi-performance.js';
import { ScoreError, type MidiScoreBacking, type ScoreEdit } from './types.js';

type NoteInput = Omit<Extract<MidiPerformanceEdit, { type: 'insert-note' }>, 'type'>;
interface SourceNote { original?: MidiPerformanceNote; current: NoteInput | undefined; startResidual: Fraction; endResidual: Fraction }

/** One gesture resolves exact source identities and validates MIDI pairing at its final state. */
export function createMidiScoreTransaction(backing: MidiScoreBacking, document: Document) {
  const residuals = new Map(endpointResiduals(backing, indexMusicXml(document)).map(value => [value.sourceId, value]));
  const sources: SourceNote[] = performanceNotes(backing.performance).map(note => ({ original: note, current: note,
    startResidual: new Fraction(residuals.get(note.id)!.startTicks), endResidual: new Fraction(residuals.get(note.id)!.endTicks) }));
  const originals = new Map(sources.map(source => [source.original!.id, source]));
  const bindings = new Map(backing.bindings.map(binding => [binding.noteId, binding.sourceIds.map(id => {
    const source = originals.get(id); if (!source) throw new ScoreError('invalid-edit', 'The bound source MIDI note is missing.'); return source;
  })]));
  const peersFor = (id: string): string[] | undefined => {
    const selected = new Set(bindings.get(id) ?? []);
    return selected.size ? [...bindings].filter(([, values]) => values.some(value => selected.has(value))).map(([id]) => id) : undefined;
  };
  function newSource(note: { partId: string; midiPitch?: number; at: string; duration: string }, inherit?: SourceNote): SourceNote {
    const part = backing.parts.find(part => part.partId === note.partId);
    if (!part) throw new ScoreError('invalid-edit', 'The score part has no destination MIDI track and channel.');
    const ppq = backing.performance.ticksPerQuarterNote;
    const source: SourceNote = { current: { trackId: part.trackId, channel: part.channel, pitch: note.midiPitch!,
      startTick: inherit?.current?.startTick ?? roundTick(new Fraction(note.at).mul(ppq)),
      endTick: inherit?.current?.endTick ?? roundTick(new Fraction(note.at).add(note.duration).mul(ppq)),
      velocity: inherit?.current?.velocity ?? 80, releaseVelocity: inherit?.current?.releaseVelocity ?? 64 },
      startResidual: inherit?.startResidual ?? new Fraction(0), endResidual: inherit?.endResidual ?? new Fraction(0) };
    sources.push(source); return source;
  }
  function reconcile(document: Document) {
    const after = indexMusicXml(document);
    for (const [id] of bindings) if (!after.notes.has(id)) bindings.delete(id);
    for (const [id, note] of after.notes) if (note.view.kind !== 'pitched') bindings.set(id, []);
    return after;
  }
  return {
    apply(document: Document, edit: ScoreEdit): RhythmEffect {
      if (edit.type === 'set-duration' || edit.type === 'insert-event' || edit.type === 'split-event') {
        const effect = applyRhythmEdit(document, edit, peersFor), after = indexMusicXml(document), ppq = backing.performance.ticksPerQuarterNote;
        for (const sustain of effect.sustains) {
          const identities = new Set(sustain.previousSegmentIds.flatMap(id => bindings.get(id) ?? []));
          if (sustain.previousSegmentIds.length && identities.size !== 1) throw new ScoreError('invalid-edit', 'The sustained event needs one exact MIDI source identity.');
          const first = after.notes.get(sustain.segmentIds[0]!)!.view;
          const source = [...identities][0] ?? newSource({ ...first, at: sustain.after.start, duration: new Fraction(sustain.after.end).sub(sustain.after.start).toFraction() });
          source.current = { ...source.current!, pitch: first.midiPitch!,
            startTick: roundTick(new Fraction(sustain.after.start).mul(ppq).add(source.startResidual)),
            endTick: roundTick(new Fraction(sustain.after.end).mul(ppq).add(source.endResidual)) };
          for (const id of sustain.previousSegmentIds) bindings.delete(id);
          for (const id of sustain.segmentIds) bindings.set(id, [source]);
        }
        reconcile(document); return effect;
      }
      const before = indexMusicXml(document), selected = before.notes.get(edit.noteId);
      if (!selected) throw new ScoreError('missing-note', 'The selected note is no longer in this score.');
      const selectedSources = bindings.get(edit.noteId) ?? [];
      if (selected.view.kind === 'pitched' && !selectedSources.length) throw new ScoreError('invalid-edit', 'The selected score note has no source MIDI identity.');
      const result = applyScoreEdit(document, edit, peersFor(edit.noteId));
      const after = reconcile(document);
      const effect: RhythmEffect = { removedNoteIds: result?.removedNoteIds ?? [], sustains: [], selection: result?.insertedNoteIds.length ? result.insertedNoteIds : after.notes.has(edit.noteId) ? [edit.noteId] : [] };
      if (edit.type === 'set-lyric' || edit.type === 'set-articulation') return effect;
      if (edit.type === 'delete-note') {
        const surviving = new Set([...bindings.values()].flat());
        for (const source of selectedSources) if (!surviving.has(source)) source.current = undefined;
      } else if (edit.type === 'add-chord-note') {
        const insertedSegments = result!.insertedNoteIds, first = after.notes.get(insertedSegments[0]!)!.view;
        const source = newSource(first, selectedSources[0]!);
        for (const noteId of insertedSegments) bindings.set(noteId, [source]);
      } else {
        const changed = after.notes.get(edit.noteId)!.view;
        if (selectedSources.length) for (const source of selectedSources) source.current = { ...source.current!, pitch: changed.midiPitch! };
        else if (changed.kind === 'pitched') bindings.set(changed.id, [newSource(changed)]);
      }
      return effect;
    },
    finish(): MidiScoreBacking {
      const edits: MidiPerformanceEdit[] = [], inserted: SourceNote[] = [];
      const identities = new Map<SourceNote, string>();
      for (const source of sources) {
        if (source.original) {
          identities.set(source, source.original.id);
          if (!source.current) edits.push({ type: 'delete-note', id: source.original.id });
          else if (source.current.pitch !== source.original.pitch || source.current.startTick !== source.original.startTick || source.current.endTick !== source.original.endTick) edits.push({ type: 'update-note', id: source.original.id, pitch: source.current.pitch, startTick: source.current.startTick, endTick: source.current.endTick });
        } else if (source.current) { edits.push({ type: 'insert-note', ...source.current }); inserted.push(source); }
      }
      const result = applyMidiPerformanceEditsWithResult(backing.performance, edits);
      inserted.forEach((source, index) => identities.set(source, result.insertedNoteIds[index]!));
      return { ...backing, performance: result.state,
        endpointResiduals: sources.filter(source => source.current).map(source => ({ sourceId: identities.get(source)!, startTicks: source.startResidual.toFraction(), endTicks: source.endResidual.toFraction() })),
        bindings: [...bindings].map(([noteId, sources]) => ({ noteId, sourceIds: sources.map(source => identities.get(source)!) })) };
    },
  };
}
