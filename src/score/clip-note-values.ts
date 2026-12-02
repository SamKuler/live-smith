import type { ClipSourceNote, LiveScoreSource } from './types.js';

const expressionDefaults = { velocity: 100, muted: false, probability: 1, velocityDeviation: 0, releaseVelocity: 64 } as const;
export const clipExpressionFields = Object.keys(expressionDefaults) as (keyof typeof expressionDefaults)[];
export const clipMusicFields = ['pitch', 'startTime', 'duration', ...clipExpressionFields] as const;

/** Resolve omitted expression for musical comparisons while preserving the recorded note. */
export function clipMusicValue<K extends typeof clipMusicFields[number]>(note: ClipSourceNote, field: K): NonNullable<ClipSourceNote[K]>;
export function clipMusicValue(note: ClipSourceNote, field: typeof clipMusicFields[number]): number | boolean {
  if (field === 'pitch' || field === 'startTime' || field === 'duration') return note[field];
  return note[field] ?? expressionDefaults[field];
}

export function clipMusicKey(note: ClipSourceNote): string {
  return JSON.stringify(clipMusicFields.map(field => clipMusicValue(note, field)));
}

export function clipMusicKeys(notes: readonly ClipSourceNote[]): string[] {
  return notes.map(clipMusicKey).sort();
}

export function clipMusicMatches(left: readonly ClipSourceNote[], right: readonly ClipSourceNote[]): boolean {
  if (left.length !== right.length) return false;
  const expected = clipMusicKeys(right);
  return clipMusicKeys(left).every((key, index) => key === expected[index]);
}

/** Copy the local ownership evidence independently of raw SDK values. */
export function snapshotLiveScoreEvidence({originHash,originMembers,pressureKeys}:LiveScoreSource) {
  return {...(originHash===undefined ? {} : {originHash}),
    ...(originMembers===undefined ? {} : {originMembers:[...originMembers]}),
    ...(pressureKeys===undefined ? {} : {pressureKeys:[...pressureKeys]})};
}
