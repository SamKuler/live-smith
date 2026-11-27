import { respellScorePitch } from './event-transform-pitch.js';
import { pitchFraction, shiftedPitch } from './pitch-arithmetic.js';
import { midiToPitch, pitchToMidi, type IndexedScoreNote } from './index.js';
import { ScoreError, type ScoreNoteInput } from './types.js';

type PitchedOrTabInput = Exclude<ScoreNoteInput,{kind:'unpitched'}>;

/** An integer fret is the exact interval between two decimal pitches, including microtonal tunings. */
export function fretForPitch(open: number | undefined, sounding: number): number | undefined {
  if (open === undefined || !Number.isFinite(sounding - open)) return;
  const interval = pitchFraction(sounding).sub(pitchFraction(open));
  const fret = interval.valueOf();
  return interval.d === 1n && Number.isSafeInteger(fret) && fret >= 0 ? fret : undefined;
}

export function tabInputSoundingPitch(note: Pick<IndexedScoreNote, 'tuning'>, string: number, fret: number): number {
  if (!Number.isSafeInteger(string) || string < 1 || !Number.isSafeInteger(fret) || fret < 0) {
    throw new ScoreError('invalid-edit', 'Choose a valid string and fret.');
  }
  if (note.tuning?.[string - 1] === undefined) throw new ScoreError('invalid-edit', 'Set the string tuning before changing this TAB position.');
  return shiftedPitch(note.tuning[string - 1]!, fret);
}

export function noteInputSoundingPitch(note: Pick<IndexedScoreNote, 'transpose' | 'tuning'>, input: PitchedOrTabInput): number {
  return input.kind === 'pitched' ? pitchToMidi(input.pitch, note.transpose) : tabInputSoundingPitch(note, input.string, input.fret);
}

const lowestNatural = {step:'C',octave:0} as const;
const lowestNaturalMidi = pitchToMidi(lowestNatural);

/** A playable string below C0 still has a written spelling in MusicXML octave zero. */
export function tabWrittenPitch(sounding:number, transpose:number) {
  const written = shiftedPitch(sounding,-transpose);
  if (Number.isInteger(written) && written >= 0 && written < lowestNaturalMidi)
    return respellScorePitch(pitchFraction(written),lowestNatural);
  return midiToPitch(written);
}

/** The pitch and spelling written by a new event at its attack. */
export function entryNotePitch(context: Pick<IndexedScoreNote, 'transpose' | 'tuning'>, input: PitchedOrTabInput) {
  const sounding = noteInputSoundingPitch(context,input);
  const pitch = input.kind === 'pitched' ? input.pitch : tabWrittenPitch(sounding,context.transpose);
  return {sounding,pitch};
}
