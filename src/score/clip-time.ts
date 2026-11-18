import Fraction from 'fraction.js';
import { Decimal } from 'decimal.js';
import { rational } from './rhythm-time.js';
import { ScoreError } from './types.js';

const BeatDecimal = Decimal.clone({ precision: 512 });
const unsupported = (): never => { throw new ScoreError('invalid-edit', 'Clip source timing exceeds the supported numeric precision.'); };

/** Canonical bounds keep persisted source offsets readable by the same admission path. */
export function clipRational(value: Fraction | string): Fraction {
  const result = typeof value === 'string' ? rational(value) : value;
  if (result.toFraction().length > 128) unsupported();
  return result;
}
export function clipNumberFraction(value: number): Fraction {
  if (!Number.isFinite(value)) unsupported();
  return clipRational(new Fraction(new BeatDecimal(value.toString()).toFixed()));
}
/** Adding a source origin to an exact endpoint can double its persisted fraction width. */
export function clipExtent(value: string | Fraction): Fraction {
  if (typeof value === 'string' && (value.length > 512 || !/^-?\d+(?:\/\d+)?$/u.test(value))) unsupported();
  try {
    const extent = typeof value === 'string' ? new Fraction(value) : value;
    if (extent.toFraction().length <= 512) return extent;
  } catch { /* Malformed fractions are rejected through the score timing contract. */ }
  return unsupported();
}
export function clipExtentNumber(value: Fraction): number {
  return fractionNumber(clipExtent(value));
}
export function clipFractionNumber(value: Fraction): number {
  return fractionNumber(clipRational(value));
}
function fractionNumber(value: Fraction): number {
  const result = new BeatDecimal((value.s * value.n).toString()).div(value.d.toString()).toNumber();
  if (!Number.isFinite(result)) unsupported();
  return result;
}
