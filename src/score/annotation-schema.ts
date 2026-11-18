import type { Schema } from '@cfworker/json-schema';
import { DYNAMIC_SYMBOLS, HARMONY_KINDS } from './annotation-types.js';
import { NOTE_VALUES, WRITTEN_PITCH_STEPS } from './types.js';
const id: Schema = { type: 'string', minLength: 1 };
const integer: Schema = { type: 'integer', minimum: 0 };
const placement: Schema = { enum: ['above', 'below'] }, nullablePlacement: Schema = { enum: ['above', 'below', null] };
const object = (properties: Record<string, Schema>, required = Object.keys(properties)): Schema => ({ type: 'object', additionalProperties: false, properties, required });
const rational: Schema = { type: 'string', minLength: 1, maxLength: 128, pattern: '^[+-]?(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)(?:/[0-9]+)?$' };
const positionFields = { partId: id, measureIndex: integer, offset: rational, staff: { type: ['integer', 'null'], minimum: 1 } as Schema };
const position = object({ ...positionFields, voice: { type: ['string', 'null'], minLength: 1 } }), harmonyPosition = object(positionFields);
const pitch = object({ step: { enum: [...WRITTEN_PITCH_STEPS] }, alter: { type: 'number' } });
const degree = object({ value: { type: 'integer', minimum: 1 }, alter: { type: 'number' }, type: { enum: ['add', 'alter', 'subtract'] } });
const degrees: Schema = { type: 'array', items: degree };
const marks: Schema = { type: 'array', items: { oneOf: [object({ symbol: { enum: [...DYNAMIC_SYMBOLS] } }), object({ text: { type: 'string' } })] } };
const beat = object({ value: { enum: [...NOTE_VALUES] }, dots: { type: 'integer', minimum: 0, maximum: 3 } });
const rate: Schema = { type: 'string', pattern: '^(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)$' };
const text = { type: 'string' } as const;
const textDirection = { position, placement, text };
const insertFields: Record<string, Record<string, Schema>> = {
  words: textDirection, rehearsal: textDirection, dynamics: { position, placement, marks }, tempo: { position, placement, beat, perMinute: rate },
  harmony: { position: harmonyPosition, placement, root: pitch, kindValue: { enum: [...HARMONY_KINDS] }, bass: { anyOf: [pitch, { type: 'null' }] }, degrees },
  slur: { startNoteId: id, endNoteId: id, placement: nullablePlacement }, wedge: { start: position, end: position, shape: { enum: ['crescendo', 'diminuendo'] }, placement, niente: { type: 'boolean' } },
};
const patches: Record<string, Record<string, Schema>> = {
  words: { text }, rehearsal: { text }, dynamics: { marks }, tempo: { beat, perMinute: rate },
  harmony: { root: pitch, kindValue: { enum: [...HARMONY_KINDS] }, bass: { anyOf: [pitch, { type: 'null' }] }, degrees },
  slur: { startNoteId: id, endNoteId: id, placement: nullablePlacement }, wedge: { start: position, end: position, shape: { enum: ['crescendo', 'diminuendo'] }, placement, niente: { type: 'boolean' } },
  lyric: { verse: id, runs: { type: 'array', minItems: 1, items: object({ index: integer, text: { type: 'string' } }) }, syllabics: { type: 'array', minItems: 1, items: object({ syllableIndex: integer, value: { enum: ['single', 'begin', 'middle', 'end', null] } }) }, extend: { enum: ['untyped', 'start', 'continue', 'stop', null] } },
};
const patch = (properties: Record<string, Schema>, required: Record<string, Schema>): Schema => ({ ...object({ ...required, ...properties }, Object.keys(required)), anyOf: Object.keys(properties).map(name => ({ required: [name] })) });
export const ANNOTATION_EDIT_SCHEMAS: Schema[] = [
  object({ type: { const: 'insert-annotation' }, annotation: { oneOf: Object.entries(insertFields).map(([kind, fields]) => object({ kind: { const: kind }, ...fields })) } }),
  object({ type: { const: 'update-annotation' }, annotationId: id, change: { oneOf: Object.entries(patches).map(([kind, fields]) => patch(fields, { kind: { const: kind }, ...(kind === 'harmony' ? { chordIndex: integer } : {}) })) } }),
  object({ type: { const: 'delete-annotation' }, annotationId: id }),
  patch({ position, placement: nullablePlacement }, { type: { const: 'update-direction' }, directionId: id }),
  object({ type: { const: 'move-harmony' }, harmonyId: id, position: harmonyPosition }),
  object({ type: { const: 'delete-direction' }, directionId: id }),
  object({ type: { const: 'resolve-annotation-span' }, kind: { enum: ['slur', 'wedge'] }, startEndpointId: id, endEndpointId: id, continueEndpointIds: { type: 'array', uniqueItems: true, items: id } }),
  object({ type: { const: 'delete-annotation-endpoint' }, endpointId: id }),
];
