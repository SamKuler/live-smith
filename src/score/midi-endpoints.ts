import { sourceSpans } from './source-spans.js';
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
  const spans = sourceSpans(backing.bindings, index);
  const notes = performanceNotes(backing.performance);
  const result = notes.map(source => {
    const span = spans.get(source.id);
    if (!span) throw new ScoreError('invalid-edit', 'A MIDI source needs its complete score segments.');
    const start = new Fraction(span.start).mul(ppq), end = new Fraction(span.end).mul(ppq);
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
