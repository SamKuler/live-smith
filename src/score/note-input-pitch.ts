import { pitchToMidi, type IndexedScoreNote } from './index.js';
import { ScoreError, type ScoreNoteInput } from './types.js';

export function tabInputSoundingPitch(note: Pick<IndexedScoreNote, 'tuning'>, string: number, fret: number): number {
  if (!Number.isSafeInteger(string) || string < 1 || !Number.isSafeInteger(fret) || fret < 0) {
    throw new ScoreError('invalid-edit', 'Choose a valid string and fret.');
  }
  if (note.tuning?.[string - 1] === undefined) throw new ScoreError('invalid-edit', 'Set the string tuning before changing this TAB position.');
  return note.tuning[string - 1]! + fret;
}

export function noteInputSoundingPitch(note: Pick<IndexedScoreNote, 'transpose' | 'tuning'>, input: ScoreNoteInput): number {
  return input.kind === 'pitched' ? pitchToMidi(input.pitch) + note.transpose : tabInputSoundingPitch(note, input.string, input.fret);
}

