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
