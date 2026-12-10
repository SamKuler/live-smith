import type { ScoreNote, ScorePart } from './types.js';

/** An explicit lane override must work for every sounding member of the lane. */
export function compatibleInstrumentIds(part: ScorePart, declared: readonly string[], kinds: Iterable<ScoreNote['kind']>): readonly string[] {
  const sounds = new Set(kinds);
  sounds.delete('rest');
  if (!sounds.size || !part.percussion && !part.pitchedInstruments) return declared;
  if (sounds.size > 1) return [];
  const candidates = sounds.has('pitched') ? part.pitchedInstruments : part.percussion;
  return candidates?.map(item => item.id) ?? [];
}
