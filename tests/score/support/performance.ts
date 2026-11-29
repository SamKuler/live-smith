import type { ScoreDocument } from '../../../src/score/types.js';

export function midiGroup(score: ScoreDocument) {
  const group = score.groups.find(item => item.kind === 'midi');
  if (!group) throw new Error('Expected a MIDI group.');
  return group;
}

export function clipGroup(score: ScoreDocument) {
  const group = score.groups.find(item => item.kind === 'clip');
  if (!group) throw new Error('Expected a Clip group.');
  return group;
}
