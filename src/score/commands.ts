import { Validator, type Schema } from '@cfworker/json-schema';
import { cloneJsonValue } from '../model/json-clone.js';
import { SCORE_ARTICULATIONS, WRITTEN_PITCH_STEPS, ScoreError, type ScoreEdit } from './types.js';

export const MAX_SCORE_EDIT_COMMANDS = 4096;
const noteId: Schema = { type: 'string', minLength: 1 };
const pitch: Schema = { type: 'object', additionalProperties: false, required: ['step', 'octave'], properties: {
  step: { enum: [...WRITTEN_PITCH_STEPS] }, octave: { type: 'integer', minimum: 0, maximum: 9 }, alter: { type: 'number' },
} };
const string: Schema = { type: 'integer', minimum: 1 }, fret: Schema = { type: 'integer', minimum: 0 };
const input: Schema = { oneOf: [
  { type: 'object', additionalProperties: false, required: ['kind', 'pitch'], properties: { kind: { const: 'pitched' }, pitch } },
  { type: 'object', additionalProperties: false, required: ['kind', 'string', 'fret'], properties: { kind: { const: 'tab' }, string, fret } },
] };
const fields: Record<ScoreEdit['type'], Record<string, Schema>> = {
  'set-pitch': { noteId, pitch },
  'add-chord-note': { noteId, input },
  'delete-note': { noteId },
  'set-tab': { noteId, string, fret },
  'set-lyric': { noteId, verse: { type: 'string', minLength: 1 }, text: { type: 'string' } },
  'set-articulation': { noteId, articulation: { enum: [...SCORE_ARTICULATIONS] }, enabled: { type: 'boolean' } },
};

/** One schema is consumed by trusted-window admission and model tool declarations. */
export const SCORE_EDITS_SCHEMA: Schema = {
  type: 'array', minItems: 1, maxItems: MAX_SCORE_EDIT_COMMANDS,
  items: { oneOf: Object.entries(fields).map(([type, properties]) => ({
    type: 'object', additionalProperties: false, required: ['type', ...Object.keys(properties)],
    properties: { type: { const: type }, ...properties },
  })) },
};
const validator = new Validator(SCORE_EDITS_SCHEMA);

export function parseScoreEdits(value: unknown): ScoreEdit[] {
  let captured: unknown;
  try { captured = cloneJsonValue(value); }
  catch { throw new ScoreError('invalid-edit', 'Choose a valid score edit.'); }
  if (!validator.validate(captured).valid) throw new ScoreError('invalid-edit', 'Choose a valid score edit.');
  return captured as ScoreEdit[];
}
