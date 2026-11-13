import Fraction from 'fraction.js';
import type { indexMusicXml } from './index.js';
import { performanceNotes } from './midi-performance.js';
import { rational, roundTick } from './rhythm-time.js';
import { ScoreError, type MidiScoreBacking } from './types.js';

/** Persistent residuals retain the performance offset through repeated integer-tick rounding. */
export function endpointResiduals(backing: MidiScoreBacking, index: ReturnType<typeof indexMusicXml>): NonNullable<MidiScoreBacking['endpointResiduals']> {
  const ppq = backing.performance.ticksPerQuarterNote;
  const supplied = new Map<string, { sourceId: string; startTicks: string; endTicks: string }>();
  if (backing.endpointResiduals !== undefined) {
    if (!Array.isArray(backing.endpointResiduals)) throw new ScoreError('invalid-edit', 'MIDI endpoint residuals must be an array.');
    for (const value of backing.endpointResiduals) {
      if (!value || typeof value.sourceId !== 'string' || supplied.has(value.sourceId)) throw new ScoreError('invalid-edit', 'MIDI endpoint residuals require distinct source identities.');
      supplied.set(value.sourceId, value);
    }
  }
  const bySource = new Map<string, ReturnType<typeof indexMusicXml>['view']['notes']>();
  for (const binding of backing.bindings) for (const sourceId of binding.sourceIds) {
    const notes = bySource.get(sourceId) ?? []; notes.push(index.notes.get(binding.noteId)!.view); bySource.set(sourceId, notes);
  }
  const notes = performanceNotes(backing.performance);
  const result = notes.map(source => {
    const segments = (bySource.get(source.id) ?? []).sort((a, b) => new Fraction(a.at).compare(b.at));
    const first = segments[0], last = segments.at(-1);
    if (!first || !last) throw new ScoreError('invalid-edit', 'A MIDI source needs its complete score segments.');
    for (let i = 1; i < segments.length; i++) {
      const previous = segments[i - 1]!, next = segments[i]!;
      if (next.partId !== first.partId || next.voice !== first.voice || !new Fraction(previous.at).add(previous.duration).equals(next.at)) throw new ScoreError('invalid-edit', 'A MIDI source must form one continuous score event.');
    }
    const start = new Fraction(first.at).mul(ppq), end = new Fraction(last.at).add(last.duration).mul(ppq);
    const saved = supplied.get(source.id);
    if (backing.endpointResiduals !== undefined && !saved) throw new ScoreError('invalid-edit', 'MIDI endpoint residuals must cover every source exactly once.');
    const startTicks = saved ? rational(saved.startTicks) : new Fraction(source.startTick).sub(start);
    const endTicks = saved ? rational(saved.endTicks) : new Fraction(source.endTick).sub(end);
    if (roundTick(start.add(startTicks)) !== source.startTick || roundTick(end.add(endTicks)) !== source.endTick) throw new ScoreError('invalid-edit', 'MIDI endpoint residuals disagree with the saved performance.');
    return { sourceId: source.id, startTicks: startTicks.toFraction(), endTicks: endTicks.toFraction() };
  });
  if (backing.endpointResiduals && supplied.size !== notes.length) throw new ScoreError('invalid-edit', 'MIDI endpoint residuals must cover every source exactly once.');
  return result;
}
