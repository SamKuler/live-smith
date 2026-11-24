import type { ClipSourceNote } from './types.js';

const expressionDefaults = { velocity: 100, muted: false, probability: 1, velocityDeviation: 0, releaseVelocity: 64 } as const;
export const clipExpressionFields = Object.keys(expressionDefaults) as (keyof typeof expressionDefaults)[];
export const clipMusicFields = ['pitch', 'startTime', 'duration', ...clipExpressionFields] as const;

/** Resolve omitted expression for musical comparisons while preserving the recorded note. */
export function clipMusicValue(note: ClipSourceNote, field: typeof clipMusicFields[number]): number | boolean {
  if (field === 'pitch' || field === 'startTime' || field === 'duration') return note[field];
  return note[field] ?? expressionDefaults[field];
}

export function clipMusicKey(note: ClipSourceNote): string {
  return JSON.stringify(clipMusicFields.map(field => clipMusicValue(note, field)));
}
