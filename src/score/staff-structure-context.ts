import type { IndexedScoreMeasure, indexMusicXml } from './index.js';
import { ScoreError } from './types.js';

/** Successive patches at the same musical position describe one effective setup. */
export function staffContexts(measure: IndexedScoreMeasure) {
  return measure.contexts.filter((context, i, contexts) => !contexts[i + 1]?.at.equals(context.at));
}

export function readScoreStaffStructure(index: ReturnType<typeof indexMusicXml>, partId: string) {
  const measures = index.measures.filter(measure => measure.partId === partId);
  if (!measures.length) throw new ScoreError('invalid-edit', 'Choose a score part with a measure.');
  const openingStaffCount = staffContexts(measures[0]!)[0]!.staffCount;
  let minimumStaffCount = openingStaffCount;
  for (const measure of measures) for (const context of staffContexts(measure))
    minimumStaffCount = Math.min(minimumStaffCount, context.staffCount);
  const staves = Array.from({ length: openingStaffCount }, (_, i) => ({ staff: i + 1, noteCount: 0 }));
  for (const { view } of index.notes.values()) {
    const row = staves[view.staff - 1];
    if (view.partId === partId && view.kind !== 'rest' && row) row.noteCount++;
  }
  return { partId, openingStaffCount, minimumStaffCount, staves };
}
