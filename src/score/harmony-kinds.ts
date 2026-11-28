import type { HarmonyDegree, HarmonyKind } from './annotation-types.js';

// MusicXML kind-value defines these diatonic intervals. Alterations here are relative to major/perfect intervals.
export const HARMONY_INTERVALS: Partial<Record<HarmonyKind, readonly string[]>> = {
  major: ['1', '3', '5'], minor: ['1', 'b3', '5'], augmented: ['1', '3', '#5'], diminished: ['1', 'b3', 'b5'],
  dominant: ['1', '3', '5', 'b7'], 'major-seventh': ['1', '3', '5', '7'], 'minor-seventh': ['1', 'b3', '5', 'b7'],
  'diminished-seventh': ['1', 'b3', 'b5', 'bb7'], 'augmented-seventh': ['1', '3', '#5', 'b7'],
  'half-diminished': ['1', 'b3', 'b5', 'b7'], 'major-minor': ['1', 'b3', '5', '7'],
  'major-sixth': ['1', '3', '5', '6'], 'minor-sixth': ['1', 'b3', '5', '6'],
  'dominant-ninth': ['1', '3', '5', 'b7', '9'], 'major-ninth': ['1', '3', '5', '7', '9'], 'minor-ninth': ['1', 'b3', '5', 'b7', '9'],
  'dominant-11th': ['1', '3', '5', 'b7', '9', '11'], 'major-11th': ['1', '3', '5', '7', '9', '11'], 'minor-11th': ['1', 'b3', '5', 'b7', '9', '11'],
  'dominant-13th': ['1', '3', '5', 'b7', '9', '11', '13'], 'major-13th': ['1', '3', '5', '7', '9', '11', '13'], 'minor-13th': ['1', 'b3', '5', 'b7', '9', '11', '13'],
  'suspended-second': ['1', '2', '5'], 'suspended-fourth': ['1', '4', '5'], power: ['1', '5'], pedal: ['1'], other: [], none: [],
};

/** Return the printed accidental relative to the major/perfect degree. */
export function harmonyDegreeAlteration(kind: string, degree: HarmonyDegree): number {
  if (degree.type === 'add') return degree.alter - (degree.value % 7 === 0 ? 1 : 0);
  const base = HARMONY_INTERVALS[kind as HarmonyKind]?.find(value => Number(value.replace(/[b#]/gu, '')) === degree.value);
  const original = base ? [...base].reduce((sum, c) => sum + (c === 'b' ? -1 : c === '#' ? 1 : 0), 0) : 0;
  return original + degree.alter;
}
