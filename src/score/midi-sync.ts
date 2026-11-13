import Fraction from 'fraction.js';
import type { Document } from '@xmldom/xmldom';
import { indexMusicXml } from './index.js';
import { createSourceScoreTransaction } from './source-sync.js';
import { endpointResiduals } from './midi-endpoints.js';
import { roundTick } from './rhythm-time.js';
import { applyMidiPerformanceEditsWithResult, performanceNotes, type MidiPerformanceEdit, type MidiPerformanceNote } from './midi-performance.js';
import { ScoreError, type MidiScoreBacking } from './types.js';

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
  const transaction = createSourceScoreTransaction(bindings, {
    create: newSource,
    setPitch(source, pitch) { source.current = { ...source.current!, pitch }; },
    reshape(source, _before, after) {
      const ppq = backing.performance.ticksPerQuarterNote;
      source.current = { ...source.current!,
        startTick: roundTick(new Fraction(after.start).mul(ppq).add(source.startResidual)),
        endTick: roundTick(new Fraction(after.end).mul(ppq).add(source.endResidual)) };
    },
    remove(source) { source.current = undefined; },
  });
  return {
    apply: transaction.apply,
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
