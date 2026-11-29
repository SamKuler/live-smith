import { BAR_STYLES, BREATH_SHAPES, CAESURA_SHAPES, FERMATA_SHAPES, NAVIGATION_SYMBOLS, NOTE_SPANS, ORNAMENT_SYMBOLS, TECHNICAL_SYMBOLS } from './symbol-types.js';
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
const degree = object({ value: { type: 'integer', minimum: 1 }, alter: { type: 'number' }, type: { enum: ['add', 'alter', 'subtract'] }, printObject: { type: 'boolean' } }, ['value', 'alter', 'type']);
const positive: Schema = { type: 'integer', minimum: 1 };
const frameNote = object({ string: positive, fret: integer, fingering: { type: 'string' }, barre: { enum: ['start', 'stop'] } }, ['string', 'fret']);
const frameFields = {
  frame: { anyOf: [object({ strings: { type: 'integer', minimum: 2 }, frets: positive, firstFret: object({ value: positive, text: { type: 'string' }, location: { enum: ['left', 'right'] } }, ['value']),
    unplayed: { type: 'string' }, notes: { type: 'array', minItems: 1, items: frameNote } }, ['strings', 'frets', 'notes']), { type: 'null' }] } as Schema,
  printFrame: { type: 'boolean' } as Schema,
};
const degrees: Schema = { type: 'array', items: degree };
const marks: Schema = { type: 'array', items: { oneOf: [object({ symbol: { enum: [...DYNAMIC_SYMBOLS] } }), object({ text: { type: 'string' } })] } };
const beat = object({ value: { enum: [...NOTE_VALUES] }, dots: { type: 'integer', minimum: 0, maximum: 3 } });
const rate: Schema = { type: 'string', pattern: '^(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)$' };
const text = { type: 'string' } as const;
const textDirection = { position, placement, text };
const strokes: Schema = { type: 'integer', minimum: 0, maximum: 8 };
const mark: Schema = { oneOf: [
  object({type:{const:'fermata'},shape:{enum:[...FERMATA_SHAPES]}}),
  object({type:{const:'breath-mark'},shape:{enum:[...BREATH_SHAPES]}}),
  object({type:{const:'caesura'},shape:{enum:[...CAESURA_SHAPES]}}),
  object({type:{const:'ornament'},symbol:{enum:[...ORNAMENT_SYMBOLS]}}),
  object({type:{const:'tremolo'},strokes}),
  object({type:{enum:['fingering','pluck']},text:id}),
  object({type:{const:'harmonic'},harmonic:{enum:['natural','artificial']},pitch:{enum:['base-pitch','touching-pitch','sounding-pitch']}},['type','harmonic']),
  object({type:{const:'bend'},semitones:{type:'number'}}),
  object({type:{enum:[...TECHNICAL_SYMBOLS]}}),
] };
const bar = object({ partId:id, measureIndex:integer, location:{enum:['left','right']} });
const noteEnds = { startNoteId:id, endNoteId:id };
const symbolFields: Record<string, Record<string, Schema>> = {
  'note-mark': {noteId:id, mark},
  grace: {noteId:id, pitch:object({ step:{enum:[...WRITTEN_PITCH_STEPS]}, octave:{type:'integer',minimum:0,maximum:9}, alter:{type:'number'} }, ['step','octave']), style:{enum:['acciaccatura','appoggiatura']}},
  ...Object.fromEntries(NOTE_SPANS.map(kind => [kind, kind === 'paired-tremolo' ? {...noteEnds, strokes} : noteEnds])),
  'octave-shift': {start:position,end:position,placement,shift:{enum:['up','down']},size:{enum:[8,15,22]}},
  pedal: {start:position,end:position,placement,line:{type:'boolean'}},
  barline: {position:bar,style:{enum:[...BAR_STYLES]}},
  repeat: {position:bar,direction:{enum:['forward','backward']},times:{type:'integer',minimum:1,maximum:100000}},
  ending: {start:bar,end:bar,numbers:{type:'array',minItems:1,uniqueItems:true,items:{type:'integer',minimum:1,maximum:100000}},endType:{enum:['stop','discontinue']}},
  navigation: {position,placement,symbol:{enum:[...NAVIGATION_SYMBOLS]},target:id},
};
const insertFields: Record<string, Record<string, Schema>> = {
  ...symbolFields,
  words: textDirection, rehearsal: textDirection, dynamics: { position, placement, marks }, tempo: { position, placement, beat, perMinute: rate },
  harmony: { ...frameFields, position: harmonyPosition, placement, root: pitch, kindValue: { enum: [...HARMONY_KINDS] }, bass: { anyOf: [pitch, { type: 'null' }] }, degrees, kindText: { type: ['string', 'null'], maxLength: 256 } },
  slur: { startNoteId: id, endNoteId: id, placement: nullablePlacement }, wedge: { start: position, end: position, shape: { enum: ['crescendo', 'diminuendo'] }, placement, niente: { type: 'boolean' } },
};
const patches: Record<string, Record<string, Schema>> = {
  ...symbolFields,
  words: { text }, rehearsal: { text }, dynamics: { marks }, tempo: { beat, perMinute: rate },
  harmony: { ...frameFields, root: pitch, kindValue: { enum: [...HARMONY_KINDS] }, bass: { anyOf: [pitch, { type: 'null' }] }, degrees, kindText: { type: ['string', 'null'], maxLength: 256 } },
  slur: { startNoteId: id, endNoteId: id, placement: nullablePlacement }, wedge: { start: position, end: position, shape: { enum: ['crescendo', 'diminuendo'] }, placement, niente: { type: 'boolean' } },
  lyric: { verse: id, runs: { type: 'array', minItems: 1, items: object({ index: integer, text: { type: 'string' } }) }, syllabics: { type: 'array', minItems: 1, items: object({ syllableIndex: integer, value: { enum: ['single', 'begin', 'middle', 'end', null] } }) }, extend: { enum: ['untyped', 'start', 'continue', 'stop', null] } },
};
const patch = (properties: Record<string, Schema>, required: Record<string, Schema>): Schema => ({ ...object({ ...required, ...properties }, Object.keys(required)), anyOf: Object.keys(properties).map(name => ({ required: [name] })) });
const symbol: Schema = { type: 'string', minLength: 1, maxLength: 256, description: 'Chord symbol in the selected pitch view, e.g. Cm7, F#7(b9)/A#, Cadd9, C/E, N.C. Use either symbol or structural fields.' };
export const ANNOTATION_EDIT_SCHEMAS: Schema[] = [
  object({ type: { const: 'insert-annotation' }, annotation: { oneOf: [...Object.entries(insertFields).map(([kind, fields]) => object({ kind: { const: kind }, ...fields }, ['kind', ...Object.keys(fields).filter(key => !['kindText', 'frame', 'printFrame'].includes(key))])), object({ kind: { const: 'harmony' }, position: harmonyPosition, placement, symbol, ...frameFields }, ['kind', 'position', 'placement', 'symbol'])] } }),
  object({ type: { const: 'update-annotation' }, annotationId: id, change: { oneOf: [...Object.entries(patches).map(([kind, fields]) => patch(fields, { kind: { const: kind }, ...(kind === 'harmony' ? { chordIndex: integer } : {}) })), object({ kind: { const: 'harmony' }, chordIndex: integer, symbol, ...frameFields }, ['kind', 'chordIndex', 'symbol'])] } }),
  object({ type: { const: 'delete-annotation' }, annotationId: id }),
  patch({ position, placement: nullablePlacement }, { type: { const: 'update-direction' }, directionId: id }),
  object({ type: { const: 'move-harmony' }, harmonyId: id, position: harmonyPosition }),
  object({ type: { const: 'delete-direction' }, directionId: id }),
  object({ type: { const: 'resolve-annotation-span' }, kind: { enum: ['slur', 'wedge', ...NOTE_SPANS, 'octave-shift', 'pedal', 'ending'] }, startEndpointId: id, endEndpointId: id, continueEndpointIds: { type: 'array', uniqueItems: true, items: id } }),
  object({ type: { const: 'delete-annotation-endpoint' }, endpointId: id }),
];
