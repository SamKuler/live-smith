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
export function clipFractionNumber(value: Fraction): number {
  clipRational(value);
  const result = new BeatDecimal((value.s * value.n).toString()).div(value.d.toString()).toNumber();
  if (!Number.isFinite(result)) unsupported();
  return result;
}
