import { sourceSpans } from './source-spans.js';
import Fraction from 'fraction.js';
import type { indexMusicXml } from './index.js';
import { performanceNotes } from './midi-performance.js';
import { rational, roundTick } from './rhythm-time.js';
import { ScoreError, type MidiPerformanceGroup, type ScoreSourceBinding } from './types.js';

/** Persistent residuals retain the performance offset through repeated integer-tick rounding. */
export function endpointResiduals(performance: MidiPerformanceGroup['performance'], bindings: readonly ScoreSourceBinding[], index: ReturnType<typeof indexMusicXml>, savedResiduals?: MidiPerformanceGroup['endpointResiduals']): MidiPerformanceGroup['endpointResiduals'] {
  const ppq = performance.ticksPerQuarterNote;
  const supplied = new Map<string, { sourceId: string; startTicks: string; endTicks: string }>();
  if (savedResiduals !== undefined) {
    if (!Array.isArray(savedResiduals)) throw new ScoreError('invalid-edit', 'MIDI endpoint residuals must be an array.');
    for (const value of savedResiduals) {
      if (!value || typeof value.sourceId !== 'string' || supplied.has(value.sourceId)) throw new ScoreError('invalid-edit', 'MIDI endpoint residuals require distinct source identities.');
      supplied.set(value.sourceId, value);
    }
  }
  const spans = sourceSpans(bindings, index);
  const notes = performanceNotes(performance);
  const result = notes.map(source => {
    const span = spans.get(source.id);
    if (!span) throw new ScoreError('invalid-edit', 'A MIDI source needs its complete score segments.');
    const start = new Fraction(span.start).mul(ppq), end = new Fraction(span.end).mul(ppq);
    const saved = supplied.get(source.id);
    if (savedResiduals !== undefined && !saved) throw new ScoreError('invalid-edit', 'MIDI endpoint residuals must cover every source exactly once.');
    const startTicks = saved ? rational(saved.startTicks) : new Fraction(source.startTick).sub(start);
    const endTicks = saved ? rational(saved.endTicks) : new Fraction(source.endTick).sub(end);
    if (roundTick(start.add(startTicks)) !== source.startTick || roundTick(end.add(endTicks)) !== source.endTick) throw new ScoreError('invalid-edit', 'MIDI endpoint residuals disagree with the saved performance.');
    return { sourceId: source.id, startTicks: startTicks.toFraction(), endTicks: endTicks.toFraction() };
  });
  if (savedResiduals && supplied.size !== notes.length) throw new ScoreError('invalid-edit', 'MIDI endpoint residuals must cover every source exactly once.');
  return result;
}
