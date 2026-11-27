import { ScoreError, type WrittenPitch } from './types.js';
import Fraction from 'fraction.js';
import { Decimal } from 'decimal.js';
import { decimalText } from './rhythm-time.js';

/** MusicXML decimal simple content excludes scientific notation. */
export const pitchDecimalText = (value: number) => new Decimal(value).toFixed();

/** MusicXML pitches and intervals use decimal semitones. Preserve that representation while combining them. */
export function pitchFraction(value: number): Fraction {
  return new Fraction(Number.isSafeInteger(value) ? value : pitchDecimalText(value));
}

/** Convert the final decimal once, including fractions whose numerator exceeds safe integer precision. */
export function pitchNumber(value: Fraction): number {
  return value.d === 1n ? Number(value.s * value.n) : Number(decimalText(value));
}

export function shiftedPitch(value: number, interval: number): number {
  if (interval === 0 || Number.isSafeInteger(value) && Number.isSafeInteger(interval)) return value + interval;
  return pitchNumber(pitchFraction(value).add(pitchFraction(interval)));
}

const stepOffsets = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
function naturalPitch(pitch: WrittenPitch): number {
  if (!Object.hasOwn(stepOffsets, pitch.step) || !Number.isSafeInteger(pitch.octave) || pitch.octave < 0 || pitch.octave > 9 ||
      pitch.alter !== undefined && !Number.isFinite(pitch.alter)) throw new ScoreError('invalid-edit', 'Choose a valid written pitch.');
  return (pitch.octave + 1) * 12 + stepOffsets[pitch.step];
}

export function soundingPitchFraction(pitch: WrittenPitch, transpose = 0): Fraction {
  return pitchFraction(pitch.alter ?? 0).add(naturalPitch(pitch)).add(pitchFraction(transpose));
}

export function pitchToMidi(pitch: WrittenPitch, transpose = 0): number {
  if (!pitch.alter) return shiftedPitch(naturalPitch(pitch), transpose);
  return pitchNumber(soundingPitchFraction(pitch, transpose));
}

export function midiToPitch(value: number): WrittenPitch {
  if (!Number.isInteger(value) || value < 12 || value > 127) throw new ScoreError('invalid-edit', 'Choose a pitch supported by staff notation and MIDI.');
  const steps: WrittenPitch['step'][] = ['C', 'C', 'D', 'D', 'E', 'F', 'F', 'G', 'G', 'A', 'A', 'B'];
  const step = steps[value % 12]!, alter = value % 12 - stepOffsets[step];
  return { step, octave: Math.floor(value / 12) - 1, ...(alter ? { alter } : {}) };
}
