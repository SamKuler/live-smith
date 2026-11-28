import { Validator, type Schema } from '@cfworker/json-schema';
import type Fraction from 'fraction.js';
import { soundingPitchFraction } from './pitch-arithmetic.js';
import { ScoreError, WRITTEN_PITCH_STEPS, type WrittenPitch } from './types.js';

interface PitchBounds { low: WrittenPitch; high: WrittenPitch }
export interface InstrumentRange { playable: PitchBounds; comfortable?: PitchBounds }
export type InstrumentRangeStatus = 'within-range' | 'outside-comfortable' | 'outside-playable';

export const writtenPitchSchema: Schema = { type: 'object', additionalProperties: false, required: ['step', 'octave'], properties: {
  step: { enum: [...WRITTEN_PITCH_STEPS] }, octave: { type: 'integer', minimum: 0, maximum: 9 }, alter: { type: 'number' },
} };
const bounds: Schema = { type: 'object', additionalProperties: false, required: ['low', 'high'],
  properties: {low: writtenPitchSchema, high: writtenPitchSchema} };
export const instrumentRangeSchema: Schema = { type: 'object', additionalProperties: false, required: ['playable'],
  description: 'Inclusive bounds in sounding pitch. The optional comfortable range lies inside playable.',
  properties: {playable: bounds, comfortable: bounds} };
const validator = new Validator(instrumentRangeSchema);

function interval(bounds: PitchBounds) {
  return {low: soundingPitchFraction(bounds.low), high: soundingPitchFraction(bounds.high)};
}
export function instrumentRangeClassifier(range: InstrumentRange) {
  const playable = interval(range.playable), comfortable = range.comfortable && interval(range.comfortable);
  if (playable.low.compare(playable.high) > 0 || comfortable && comfortable.low.compare(comfortable.high) > 0)
    throw new ScoreError('invalid-edit', 'The low pitch must be at or below the high pitch.');
  if (comfortable && (comfortable.low.compare(playable.low) < 0 || comfortable.high.compare(playable.high) > 0))
    throw new ScoreError('invalid-edit', 'Keep the comfortable range inside the reference range.');
  return (pitch: Fraction): InstrumentRangeStatus => {
    if (pitch.compare(playable.low) < 0 || pitch.compare(playable.high) > 0) return 'outside-playable';
    if (comfortable && (pitch.compare(comfortable.low) < 0 || pitch.compare(comfortable.high) > 0)) return 'outside-comfortable';
    return 'within-range';
  };
}

/** Preserve the author's spelling while storing natural alterations in one form. */
export function normalizeInstrumentRange(range: InstrumentRange): InstrumentRange {
  const pitch = ({step, octave, alter}: WrittenPitch): WrittenPitch => ({step, octave, ...(alter ? {alter} : {})});
  const bounds = ({low, high}: PitchBounds) => ({low: pitch(low), high: pitch(high)});
  return {playable: bounds(range.playable), ...(range.comfortable ? {comfortable: bounds(range.comfortable)} : {})};
}

export function validateInstrumentRange(value: unknown): asserts value is InstrumentRange {
  if (!validator.validate(value).valid) throw new ScoreError('invalid-edit', 'Choose a valid sounding pitch range.');
  instrumentRangeClassifier(value as InstrumentRange);
}
