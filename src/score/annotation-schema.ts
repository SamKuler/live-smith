import { BAR_STYLES, BREATH_SHAPES, CAESURA_SHAPES, FERMATA_SHAPES, NAVIGATION_SYMBOLS, NOTE_SPANS, ORNAMENT_SYMBOLS, TECHNICAL_SYMBOLS } from './symbol-types.js';
import type { Schema } from '@cfworker/json-schema';
import { DYNAMIC_SYMBOLS, HARMONY_KINDS, NUMERAL_MODES, isPositionableAnnotation } from './annotation-types.js';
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
const relative: Schema = { type: 'number', description: 'MusicXML tenths. Positive X moves right and positive Y moves up.' };
const relativePatch: Schema = { type: ['number', 'null'], description: 'MusicXML tenths. Positive X moves right and positive Y moves up. Use null to clear this axis.' };
const offsets = { relativeX: relative, relativeY: relative };
const offsetPatch = { relativeX: relativePatch, relativeY: relativePatch };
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
const printText: Schema = { type: ['string', 'null'], maxLength: 256 };
const numeralFields = {
  value: { type: 'integer', minimum: 1, maximum: 7 },
  alter: { type: ['number', 'null'] },
  text: printText,
  key: { anyOf: [object({ fifths: { type: 'integer', minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER }, mode: { enum: [...NUMERAL_MODES] } }), { type: 'null' }] },
} satisfies Record<string, Schema>;
const inversionFields = {
  inversion: { anyOf: [{ ...integer, maximum: Number.MAX_SAFE_INTEGER }, { type: 'null' }] }, inversionText: printText,
} satisfies Record<string, Schema>;
const harmonyFields = {
  ...frameFields, kindValue: { enum: [...HARMONY_KINDS] }, kindText: printText,
  bass: { anyOf: [pitch, { type: 'null' }] }, degrees, ...inversionFields,
} satisfies Record<string, Schema>;
const figureText: Schema = { type: 'string', pattern: '\\S' };
const figuredBassFields = {
  figures: { type: 'array', minItems: 1, contains: { minProperties: 1 },
    items: object({ prefix: figureText, number: figureText, suffix: figureText,
      extend: { enum: ['start', 'continue', 'stop', true] } }, []),
  },
  placement, parentheses: { type: 'boolean' }, visible: { type: 'boolean' },
} satisfies Record<string, Schema>;
const insertFields: Record<string, Record<string, Schema>> = {
  ...symbolFields,
  words: textDirection, rehearsal: textDirection, dynamics: { position, placement, marks }, tempo: { position, placement, beat, perMinute: rate },
  slur: { startNoteId: id, endNoteId: id, placement: nullablePlacement }, wedge: { start: position, end: position, shape: { enum: ['crescendo', 'diminuendo'] }, placement, niente: { type: 'boolean' } },
};
const patches: Record<string, Record<string, Schema>> = {
  ...symbolFields,
  words: { text }, rehearsal: { text }, dynamics: { marks }, tempo: { beat, perMinute: rate },
  slur: { startNoteId: id, endNoteId: id, placement: nullablePlacement }, wedge: { start: position, end: position, shape: { enum: ['crescendo', 'diminuendo'] }, placement, niente: { type: 'boolean' } },
  'figured-bass': { ...figuredBassFields, duration: { anyOf: [rational, { type: 'null' }] } },
  lyric: { verse: id, runs: { type: 'array', minItems: 1, items: object({ index: integer, text: { type: 'string' } }) }, syllabics: { type: 'array', minItems: 1, items: object({ syllableIndex: integer, value: { enum: ['single', 'begin', 'middle', 'end', null] } }) }, extend: { enum: ['untyped', 'start', 'continue', 'stop', null] } },
};
const patch = (properties: Record<string, Schema>, required: Record<string, Schema>): Schema => ({ ...object({ ...required, ...properties }, Object.keys(required)), anyOf: Object.keys(properties).map(name => ({ required: [name] })) });
const symbol: Schema = { type: 'string', minLength: 1, maxLength: 256, description: 'Chord symbol in the selected pitch view, e.g. Cm7, F#7(b9)/A#, Cadd9, C/E, N.C. Use either symbol or structural fields.' };
const harmonyType = { kind: { const: 'harmony' } } satisfies Record<string, Schema>;
const insertHarmony = { ...harmonyType, position: harmonyPosition, placement };
const changeHarmony = { ...harmonyType, chordIndex: integer };
const harmonyInsertSchemas = Object.entries({ root: pitch, numeral: object(numeralFields, ['value']) })
  .map(([field, schema]) => object({ ...insertHarmony, ...offsets, ...harmonyFields, [field]: schema },
    ['kind', 'position', 'placement', field, 'kindValue', 'bass', 'degrees']));
const harmonyChangeSchema: Schema = {
  ...patch({ ...offsetPatch, ...harmonyFields, root: pitch, numeral: { ...object(numeralFields, []), minProperties: 1 } }, changeHarmony),
  not: { required: ['root', 'numeral'] },
};
export const ANNOTATION_EDIT_SCHEMAS: Schema[] = [
  object({ type: { const: 'insert-annotation' }, annotation: { oneOf: [
    ...Object.entries(insertFields).map(([kind, fields]) => object({ kind: { const: kind }, ...fields,
      ...(isPositionableAnnotation({ kind }) && offsets) }, ['kind', ...Object.keys(fields)])),
    object({ kind: { const: 'figured-bass' }, noteId: id, ...figuredBassFields, duration: rational, ...offsets }, ['kind', 'noteId', 'figures']),
    ...harmonyInsertSchemas,
    object({ ...insertHarmony, symbol, ...frameFields, ...inversionFields, ...offsets }, [...Object.keys(insertHarmony), 'symbol']),
  ] } }),
  object({ type: { const: 'update-annotation' }, annotationId: id, change: { oneOf: [
    ...Object.entries(patches).map(([kind, fields]) => patch({ ...fields, ...(isPositionableAnnotation({ kind }) && offsetPatch) }, { kind: { const: kind } })),
    harmonyChangeSchema,
    object({ ...changeHarmony, symbol, ...frameFields, ...inversionFields, ...offsetPatch }, [...Object.keys(changeHarmony), 'symbol']),
  ] } }),
  object({ type: { const: 'delete-annotation' }, annotationId: id }),
  patch({ position, placement: nullablePlacement }, { type: { const: 'update-direction' }, directionId: id }),
  object({ type: { const: 'move-harmony' }, harmonyId: id, position: harmonyPosition }),
  object({ type: { const: 'delete-direction' }, directionId: id }),
  object({ type: { const: 'resolve-annotation-span' }, kind: { enum: ['slur', 'wedge', ...NOTE_SPANS, 'octave-shift', 'pedal', 'ending'] }, startEndpointId: id, endEndpointId: id, continueEndpointIds: { type: 'array', uniqueItems: true, items: id } }),
  object({ type: { const: 'delete-annotation-endpoint' }, endpointId: id }),
];
