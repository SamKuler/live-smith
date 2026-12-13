import { MAX_METER_BEATS, MAX_METER_GROUPS, METER_BEAT_UNITS } from './meter-scope.js';
import { instrumentRangeSchema, normalizeInstrumentRange, validateInstrumentRange, writtenPitchSchema as pitch } from './instrument-range.js';
import { instrumentReferenceSchema } from './instrument-definition.js';
import { INSTRUMENT_CHANGE_PRESETS } from './instrument-change-read.js';
import { SCORE_INSTRUMENT_PRESET_IDS } from './instrument-presets.js';
import { SCORE_DOCUMENT_INFO_CHANGES_SCHEMA } from './document-info.js';
import { SCORE_LAYOUT_SCHEMA, validateLayoutSelectionKeys } from './layouts.js';
import { MIDI_CONTROL_EDIT_SCHEMAS } from './midi-control-schema.js';
import { isMidiControlEdit, type ScoreMidiControlEdit } from './midi-control-types.js';
import { ANNOTATION_EDIT_SCHEMAS } from './annotation-schema.js';
import { validateHarmonyFrame } from './harmony-frame.js';
import { parseHarmonySymbol } from './harmony-symbol.js';
import type { AnnotationEdit } from './annotation-types.js';
import { Validator, type Schema } from '@cfworker/json-schema';
import { cloneJsonValue } from '../model/json-clone.js';
import { NOTE_PLAYBACK_FIELDS } from './note-playback.js';
import { scoreClefSettingProperties } from './clefs.js';
import { MAX_SCORE_EDIT_COMMANDS, REVIEW_RESOLUTIONS, NOTE_VALUES, SCORE_NOTEHEADS, SCORE_ARTICULATIONS, WRITTEN_PITCH_STEPS, ScoreError, isReviewCommentEdit, isLayoutEdit, isArrangementEdit, type ScoreDistribution, type ScoreEdit, type ScoreOwnerEdit } from './types.js';

export { MAX_SCORE_EDIT_COMMANDS } from './types.js';
const noteId: Schema = { type: 'string', minLength: 1 };
const string: Schema = { type: 'integer', minimum: 1 }, fret: Schema = { type: 'integer', minimum: 0 };
const unpitched: Schema = {type:'object', additionalProperties:false, required:['kind','instrumentId','displayStep','displayOctave','notehead'],
  properties:{kind:{const:'unpitched'}, instrumentId:{...noteId,description:'ID of a mapped percussion instrument declared in the selected part.'},
    displayStep:{enum:[...WRITTEN_PITCH_STEPS]}, displayOctave:{type:'integer',minimum:0,maximum:9}, notehead:{enum:[...SCORE_NOTEHEADS]}}};
const pitchedInstrumentId: Schema = { ...noteId, description: 'Use a pitchedInstruments ID from the destination part in the same view. Set it when there is more than one possible instrument and no note to inherit from.' };
const restInstrumentId: Schema = { ...noteId, description: 'Choose an ID from the part’s pitchedInstruments only when converting a rest.' };
const input: Schema = { oneOf: [unpitched,
  { type: 'object', additionalProperties: false, required: ['kind', 'pitch'], properties: { kind: { const: 'pitched' }, pitch, string: { ...string, description: 'Use this tablature string for the written pitch.' }, instrumentId: pitchedInstrumentId } },
  { type: 'object', additionalProperties: false, required: ['kind', 'string', 'fret'], properties: { kind: { const: 'tab' }, string, fret, instrumentId: pitchedInstrumentId } },
] };
const rational: Schema = { type: 'string', minLength: 1, maxLength: 128, pattern: '^[+-]?(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)(?:/[0-9]+)?$' };
const duration: Schema = { type: 'object', additionalProperties: false, required: ['value', 'dots'], properties: { value: { enum: [...NOTE_VALUES] }, dots: { type: 'integer', minimum: 0, maximum: 3 } } };
const position: Schema = { type: 'object', additionalProperties: false, required: ['partId', 'measureIndex', 'offset', 'voice', 'staff'], properties: {
  partId: noteId, measureIndex: { type: 'integer', minimum: 0 }, offset: rational, voice: noteId, staff: { type: 'integer', minimum: 1 },
} };
const timeScope: Schema = { enum: ['voice','part','score'] };
const insertion: Schema = { type:'object', additionalProperties:false, required:['scope'], properties:{scope:timeScope} };
export const SCORE_PASTE_TARGET_SCHEMA: Schema = { type: 'object', additionalProperties: false,
  required: ['partId','voice','staff'], oneOf: [{required:['measureIndex','offset'], not:{required:['sharedAt']}},
    {required:['sharedAt'], not:{anyOf:[{required:['measureIndex']},{required:['offset']}]}}],
  properties: {...position.properties, sharedAt:rational, insertion} };
const validateInsertion = new Validator(insertion);
export function parseScoreInsertion(value:unknown):import('./types.js').ScoreInsertion {
  if(!validateInsertion.validate(value).valid)throw new ScoreError('invalid-edit','Choose a valid insertion scope.');
  return {scope:(value as import('./types.js').ScoreInsertion).scope};
}
const noteIds: Schema = { type:'array', minItems:1, maxItems:MAX_SCORE_EDIT_COMMANDS, uniqueItems:true, items:noteId };
const declarationPosition = { partId: noteId, measureIndex: { type: 'integer', minimum: 0 }, offset: rational, staff: { type: ['integer', 'null'], minimum: 1 } } satisfies Record<string, Schema>;
export const SCORE_STAFF_TUNING_POSITION_SCHEMA: Schema = {type:'object', additionalProperties:false,
  required:['partId','measureIndex','offset','staff'], properties:{...declarationPosition,staff:string}};
export const SCORE_STAFF_ROLE_POSITION_SCHEMA = SCORE_STAFF_TUNING_POSITION_SCHEMA;
const reviewText: Schema = {type:'string',minLength:1,maxLength:2048};
const reviewTarget: Schema = {type:'array',minItems:1,maxItems:4096,items:{oneOf:[
  {type:'object',additionalProperties:false,required:['kind','noteId'],properties:{kind:{const:'note'},noteId}},
  {type:'object',additionalProperties:false,required:['kind','position'],properties:{kind:{const:'point'},position:SCORE_STAFF_TUNING_POSITION_SCHEMA}},
  {type:'object',additionalProperties:false,required:['kind','start','end'],properties:{kind:{const:'range'},start:SCORE_STAFF_TUNING_POSITION_SCHEMA,end:SCORE_STAFF_TUNING_POSITION_SCHEMA}},
]}};
const voiceLabel: Schema = { type: 'string', minLength: 1, pattern: '^\\S(?:.*\\S)?$' };
const staffRoleEdit: Schema = {
  type: 'object', additionalProperties: false, required: ['type', 'position', 'role'],
  properties: {
    type: { const: 'set-staff-role' }, position: SCORE_STAFF_ROLE_POSITION_SCHEMA,
    role: { enum: ['regular', 'alternate', 'ossia', null], description: 'An alternate staff follows its main staff. Ossia is a smaller silent alternative. Use null to clear the local declaration. In a project, use sourceId.' },
    size: { type: 'integer', minimum: 50, maximum: 100, description: 'Ossia staff scale in percent, default 75.' },
  },
  if: { required: ['size'] }, then: { properties: { role: { const: 'ossia' } } },
};
const instrumentChange: Schema = {
  type: 'object', additionalProperties: false, required: ['type', 'position', 'presetId'],
  properties: {
    type: { const: 'set-instrument-change' }, position: SCORE_STAFF_ROLE_POSITION_SCHEMA,
    presetId: { enum: [...INSTRUMENT_CHANGE_PRESETS.map(preset => preset.id), null] },
    label: { type: 'string', minLength: 1, maxLength: 120, pattern: '^\\S(?:.*\\S)?$' },
  },
  if: { required: ['label'] }, then: { properties: { presetId: { type: 'string' } } },
};
const distributionEdits: Schema[] = [
  { type: 'object', additionalProperties: false, required: ['type', 'noteIds'],
    properties: { type: { const: 'split-voices' }, noteIds, voices: { type: 'array', minItems: 2, maxItems: 128, uniqueItems: true, items: voiceLabel } } },
  { type: 'object', additionalProperties: false, required: ['type', 'noteIds'],
    properties: { type: { const: 'merge-voices' }, noteIds, voice: voiceLabel } },
  { type: 'object', additionalProperties: false, required: ['type', 'noteIds', 'upperStaff', 'lowerStaff', 'splitPitch'],
    properties: { type: { const: 'split-staves' }, noteIds, upperStaff: string, lowerStaff: string, upperVoice: voiceLabel, lowerVoice: voiceLabel,
      splitPitch: { type: 'integer', minimum: 1, maximum: 127, description: 'Sounding MIDI pitch at and above which notes go to the upper staff.' } } },
  { type: 'object', additionalProperties: false, required: ['type', 'noteIds', 'staff'],
    properties: { type: { const: 'merge-staves' }, noteIds, staff: string, voice: voiceLabel } },
];
const staffTuningEdit: Schema = {
  type:'object', additionalProperties:false, required:['type','position'], anyOf:[{required:['strings']},{required:['capo']}],
  properties:{type:{const:'set-staff-tuning'},position:SCORE_STAFF_TUNING_POSITION_SCHEMA,
    strings:{type:'array',minItems:1,description:'Each string number occurs once. A null pitch clears the local declaration.',items:{type:'object',additionalProperties:false,required:['string','pitch'],
      properties:{string,pitch:{anyOf:[pitch,{type:'null'}]}}}},
    capo:{type:['integer','null'],minimum:0,maximum:Number.MAX_SAFE_INTEGER}},
};
const notePlaybackEdit: Schema = {
  type: 'object', additionalProperties: false, required: ['type', 'noteId'],
  anyOf: NOTE_PLAYBACK_FIELDS.map(field => ({ required: [field] })),
  properties: {
    type: { const: 'set-note-playback' },
    noteId,
    muted: { type: ['boolean', 'null'], description: 'Mute the whole sounding note. Use null to inherit.' },
    probability: { type: ['number', 'null'], minimum: 0, maximum: 1, description: 'Playback probability. Use null to inherit.' },
    velocityDeviation: { type: ['number', 'null'], minimum: -127, maximum: 127, description: 'Playback velocity deviation. Use null to inherit.' },
  },
};
const actual: Schema={type:'integer',minimum:2,maximum:32}, normal: Schema={type:'integer',minimum:1,maximum:32};
const meterGroups: Schema = {type:'array',minItems:1,maxItems:MAX_METER_GROUPS,items:{
  type:'object',additionalProperties:false,required:['beats','beatType'],
  properties:{beats:{type:'integer',minimum:1,maximum:MAX_METER_BEATS},beatType:{enum:METER_BEAT_UNITS}},
}};
const bpm: Schema = { type:'number',exclusiveMinimum:0 };
const fields: Record<Exclude<ScoreOwnerEdit['type'], AnnotationEdit['type'] | ScoreMidiControlEdit['type'] | 'set-staff-role' | 'set-instrument-change' | ScoreDistribution['type'] | 'set-staff-tuning' | 'add-part' | 'set-note-playback'>, Record<string, Schema>> = {
  'add-review-comment': {text:reviewText,target:reviewTarget},
  'delete-review-comment': {commentId:noteId},
  'update-review-comment': {commentId:noteId,text:reviewText,target:reviewTarget,resolution:{enum:[...REVIEW_RESOLUTIONS]}},
  'set-layout': {layout:SCORE_LAYOUT_SCHEMA},
  'set-document-info': { changes: SCORE_DOCUMENT_INFO_CHANGES_SCHEMA },
  'remove-layout': {layoutId:noteId},
  'set-project-meter': {eventId:noteId,at:rational,groups:meterGroups,symbol:{enum:['normal','common','cut']},pickup:{anyOf:[rational,{type:'null'}]},firstBarLength:{anyOf:[rational,{type:'null'}]}},
  'set-project-tempo': {eventId:noteId,at:rational,bpm,ramp:{type:'object',additionalProperties:false,required:['endAt','endBpm'],properties:{endAt:rational,endBpm:bpm}}},
  'remove-project-timing': {eventId:noteId},
  'add-section': { at:rational, text:{type:'string',minLength:1,maxLength:256} },
  'update-section': { sectionId:noteId, at:rational, text:{type:'string',minLength:1,maxLength:256} },
  'remove-section': { sectionId:noteId },
  'place-occurrence': { repeatOf: noteId, playLength: rational, repeatFrom: rational, sourceId: noteId, at: rational, laneId: noteId, sourceStart: rational, sourceEnd: rational },
  'set-occurrence-window': { occurrenceId: noteId, sourceStart: { anyOf: [rational, { type: 'null' }] }, sourceEnd: { anyOf: [rational, { type: 'null' }] } },
  'copy-project-range': { start: rational, end: rational, at: rational },
  'split-occurrence': { occurrenceId: noteId, at: rational },
  'join-occurrences': { firstId: noteId, secondId: noteId },
  'move-occurrence': { occurrenceId: noteId, at: rational },
  'remove-occurrence': { occurrenceId: noteId },
  'insert-measures': { partId: noteId, staff: { type: 'integer', minimum: 1 }, voice: noteId, beforeMeasureIndex: { type: 'integer', minimum: 0, description: 'Reference-part boundary; omit to append at the complete score end.' }, count: { type: 'integer', minimum: 1, maximum: 4096 }, durationBeats: rational },
  'add-staff': { partId: noteId, referenceStaff: { type: 'integer', minimum: 1 }, side: { enum: ['above','below'] },
    clef: { type: 'object', additionalProperties: false, required: ['clef'], properties: scoreClefSettingProperties } },
  'delete-staff': { partId: noteId, staff: { type: 'integer', minimum: 1 } },
  'delete-part': { partId: noteId },
  'set-part-range': { partId: noteId, range: { anyOf: [instrumentRangeSchema, { type: 'null' }] } },
  'set-part-name': { partId: noteId, name: { type: 'string' }, resetDisplay: { const: true } },
  'set-part-abbreviation': { partId: noteId, abbreviation: { type: ['string', 'null'] }, resetDisplay: { const: true } },
  'set-clef': { ...declarationPosition, staff: string, ...scoreClefSettingProperties, declarationId: noteId },
  'set-time-signature': { partId:noteId, measureIndex:declarationPosition.measureIndex, offset:rational, scope:{enum:['part','score','staff']},
    staff:{...string, description:'One-based staff for a local written meter. Playback stays with the part.'},
    independentBarlines:{type:'boolean',description:'Staff scope only. Repeat barlines from this position at the written meter. Omit to retain the current setting.'},
    groups:meterGroups,
    symbol:{enum:['normal','common','cut']},pickup:{anyOf:[rational,{type:'null'}]},declarationId:noteId },
  'set-key-signature': { ...declarationPosition, fifths: { type: 'integer', minimum: -7, maximum: 7 }, mode: { enum: ['major','minor'] }, declarationId: noteId },
  'delete-declaration': { declarationId: noteId },
  'move-declaration': { declarationId: noteId, position: { type: 'object', additionalProperties: false, required: Object.keys(declarationPosition), properties: declarationPosition } },
  'reorder-parts': { partIds: { type: 'array', minItems: 1, maxItems: MAX_SCORE_EDIT_COMMANDS, uniqueItems: true, items: noteId } },
  'transform-events': {
    mode: { enum: ['move', 'copy'] }, noteIds: { type: 'array', minItems: 1, maxItems: MAX_SCORE_EDIT_COMMANDS, uniqueItems: true, items: noteId }, anchorNoteId: noteId,
    target: { oneOf: [{ type: 'object', additionalProperties: false, required: ['partId', 'measureIndex', 'offset'], properties: { partId: noteId, measureIndex: { type: 'integer', minimum: 0 }, offset: rational } }, { type: 'object', additionalProperties: false, required: ['partId', 'sharedAt'], properties: { partId: noteId, sharedAt: rational } }] },
    lanes: { type: 'array', minItems: 1, maxItems: MAX_SCORE_EDIT_COMMANDS, items: { type: 'object', additionalProperties: false, required: ['from', 'to'], properties: Object.fromEntries(['from', 'to'].map(side => [side, {
      type: 'object', additionalProperties: false, required: ['partId', 'voice', 'staff'], properties: { partId: noteId, voice: noteId, staff: { type: 'integer', minimum: 1 }, ...(side === 'to' ? { instrumentId: noteId } : {}) },
    }])) } },
    pitch: { type: 'object', additionalProperties: false, required: ['basis', 'chromatic', 'diatonic'], properties: { basis: { enum: ['sounding', 'written'] }, chromatic: { type: 'number' }, diatonic: { type: 'integer' } } },
  },
  'set-beaming': { noteIds: { ...noteIds, minItems: 2, description: 'Select consecutive measured, beamable chord events in one part and written voice. A group may span staves and adjacent measures. Include complete existing beam groups.' }, change: { oneOf: [
    { type: 'object', additionalProperties: false, required: ['kind'], properties: { kind: { enum: ['group', 'auto'] } } },
    { type: 'object', additionalProperties: false, required: ['kind','beforeNoteId'], properties: { kind: { enum: ['split-primary','split-secondary'] }, beforeNoteId: noteId } },
  ] } },
  'create-tuplet': { position, actual, normal, unit:duration },
  'edit-tuplet': { tupletId:noteId, change:{oneOf:[
    {type:'object',additionalProperties:false,required:['kind','visible'],properties:{kind:{const:'bracket'},visible:{type:'boolean'}}},
    {type:'object',additionalProperties:false,required:['kind','actual','normal'],properties:{kind:{const:'ratio'},actual,normal}},
    {type:'object',additionalProperties:false,required:['kind'],properties:{kind:{const:'dissolve'}}},
  ]} },
  'insert-time': { position, durationBeats:rational, scope:timeScope },
  'remove-time': { position, durationBeats:rational, scope:timeScope },
  'delete-events': { noteIds, insertion },
  'swap-voices': {
    range: { type:'object', additionalProperties:false, required:['start','end','staves'], properties:{
      ...Object.fromEntries(['start','end'].map(side=>[side,{type:'object',additionalProperties:false,required:['partId','measureIndex','offset'],properties:{partId:noteId,measureIndex:declarationPosition.measureIndex,offset:rational}}])),
      staves:{type:'array',minItems:1,maxItems:MAX_SCORE_EDIT_COMMANDS,uniqueItems:true,items:{type:'object',additionalProperties:false,required:['partId','staff'],properties:{partId:noteId,staff:string}}},
    } },
    voices:{type:'array',minItems:2,maxItems:2,uniqueItems:true,items:voiceLabel,description:'Two distinct native voice labels. Exchange every matching object in the exact half-open range on each listed staff. Repeated or cropped project appearances require sourceId.'},
  },
  'retrograde-events': { noteIds },
  'scale-rhythm': { noteIds, factor: { enum: ['double', 'half'] } },
  'set-duration': { noteIds, duration, insertion },
  'split-event': { noteId, offset: rational },
  'insert-event': { position, duration, insertion, placement: { enum: ['empty', 'overwrite'] }, content: { oneOf: [
    { type: 'object', additionalProperties: false, required: ['kind'], properties: { kind: { const: 'rest' } } },
    { type: 'object', additionalProperties: false, required: ['kind', 'notes'], properties: { kind: { const: 'chord' }, notes: { type: 'array', minItems: 1, maxItems: 128, items: input } } },
  ] } },
  'set-unpitched': {noteId,input:{...unpitched,required:['kind'],minProperties:2}},
  'set-pitch': { noteId, pitch, instrumentId: restInstrumentId },
  'set-note-velocity': { noteId, velocity: { type: ['integer', 'null'], minimum: 1, maximum: 127, description: 'Attack velocity of the whole sounding note. Use null to inherit score dynamics or recorded velocity.' } },
  'set-note-release-velocity': { noteId, releaseVelocity: { type: ['integer', 'null'], minimum: 0, maximum: 127, description: 'Note Off velocity at the sounding release. Use null to inherit the recorded or default release.' } },
  'set-cue': { noteId, enabled: { type: 'boolean', description: 'Set the complete sustained note to a silent MusicXML cue.' } },
  'add-chord-note': { noteId, input },
  'delete-note': { noteId },
  'set-tab': { noteId, string, fret, instrumentId: restInstrumentId },
  'flow-lyrics': {
    target: { oneOf: [
      { type: 'object', additionalProperties: false, required: ['kind','position'], properties: { kind: { const: 'voice' }, position } },
      { type: 'object', additionalProperties: false, required: ['kind','noteIds'], properties: { kind: { const: 'selection' }, noteIds } },
    ] },
    verses: { type: 'array', minItems: 1, maxItems: MAX_SCORE_EDIT_COMMANDS, items: { type: 'object', additionalProperties: false,
      required: ['verse','text'], properties: { verse: { ...noteId, pattern: '^\\S+$' }, text: { ...noteId, description: 'Space separates words, hyphen separates syllables, and a standalone underscore extends the last syllable by one attack. Each verse starts at the same attack. Example: Ma-ry sang _ _. Use sourceId in a project.' } } } },
    conflicts: { enum: ['preserve','replace'] },
  },
  'set-lyric': { noteId, verse: { type: 'string', minLength: 1 }, text: { type: 'string' } },
  'set-articulation': { noteId, articulation: { enum: [...SCORE_ARTICULATIONS] }, enabled: { type: 'boolean' } },
};

/** One schema is consumed by trusted-window admission and model tool declarations. */
const customPart:Schema = {
    type:'object', additionalProperties:false, required:['type','partId','instrumentId','instrumentRevision','referencePartId','referenceStaff'],
    properties:{type:{const:'add-part'},partId:noteId,...instrumentReferenceSchema.properties,name:{type:'string'},referencePartId:noteId,referenceStaff:{type:'integer',minimum:1}},
  };
function scoreEditsSchema(includePrivatePresets:boolean): Schema {
  return {
  type: 'array', minItems: 1, maxItems: MAX_SCORE_EDIT_COMMANDS,
  description: 'Submit layout edits together in their own owner-level batch. Submit a document information edit separately. Submit native MIDI controls, notation and arrangement in separate batches.',
  items: { oneOf: [...ANNOTATION_EDIT_SCHEMAS, ...MIDI_CONTROL_EDIT_SCHEMAS, ...distributionEdits, instrumentChange, staffRoleEdit, staffTuningEdit, notePlaybackEdit, ...(includePrivatePresets ? [customPart] : []), {
    type: 'object', additionalProperties: false, required: ['type', 'partId', 'presetId', 'referencePartId', 'referenceStaff'],
    properties: { type: { const: 'add-part' }, partId: noteId, presetId: { enum: [...SCORE_INSTRUMENT_PRESET_IDS] },
      name: { type: 'string' }, referencePartId: noteId, referenceStaff: { type: 'integer', minimum: 1 } },
  }, ...Object.entries(fields).map(([type, properties]) => ({
    type: 'object' as const, additionalProperties: false, required: ['type', ...Object.keys(properties).filter(name => name !== 'insertion' && !((type === 'set-pitch' || type === 'set-tab') && name === 'instrumentId') && !(type === 'add-staff' && name === 'clef') && !(type==='update-review-comment' && name!=='commentId') && !(type === 'flow-lyrics' && name === 'conflicts') && !(['set-project-tempo','set-project-meter'].includes(type) && (['eventId','ramp','pickup','firstBarLength','symbol'].includes(name))) && !(type === 'insert-event' && name === 'placement') && !(type === 'set-time-signature' && ['declarationId','pickup','symbol','staff','independentBarlines'].includes(name)) && !(type === 'set-clef' && ['octaveChange','declarationId'].includes(name)) && !(type === 'set-key-signature' && name === 'declarationId') && !(type === 'place-occurrence' && ['laneId', 'repeatOf', 'sourceStart', 'sourceEnd', 'repeatFrom', 'playLength'].includes(name)) && !(type === 'insert-measures' && ['count', 'durationBeats', 'voice', 'beforeMeasureIndex'].includes(name)) && !(['transform-events', 'set-part-name', 'set-part-abbreviation'].includes(type) && ['lanes', 'pitch', 'resetDisplay'].includes(name)))],
    properties: { type: { const: type }, ...properties },
    ...(type === 'update-review-comment' ? {anyOf:[{required:['text']},{required:['target']},{required:['resolution']}]} : {}),
    ...(type === 'set-time-signature' ? {
      if: {properties:{scope:{const:'staff'}}}, then: {required:['staff'],not:{required:['pickup']}}, else: {not:{anyOf:[{required:['staff']},{required:['independentBarlines']}]}},
    } : {}),
    ...(type === 'set-project-meter' ? { not: {required:['pickup','firstBarLength']} } : {}),
    ...(type === 'place-occurrence' ? {
      dependentRequired: { sourceStart: ['sourceEnd'], sourceEnd: ['sourceStart'] },
      if: { required: ['repeatOf'] },
      then: { not: { anyOf: ['sourceStart','sourceEnd','repeatFrom','playLength'].map(name => ({ required: [name] })) } },
    } : {}),
  }))] },
};
}
export const SCORE_EDITS_SCHEMA = scoreEditsSchema(true);
export const SCORE_PUBLIC_EDITS_SCHEMA = scoreEditsSchema(false);
const validator = new Validator(SCORE_EDITS_SCHEMA);

export function parseScoreOwnerEdits(value: unknown): ScoreOwnerEdit[] {
  let captured: unknown;
  try { captured = cloneJsonValue(value); }
  catch { throw new ScoreError('invalid-edit', 'Choose a valid score edit.'); }
  if (!validator.validate(captured).valid) throw new ScoreError('invalid-edit', 'Choose a valid score edit.');
  const commands = captured as ScoreOwnerEdit[];
  for (const edit of commands) if (edit.type === 'set-staff-tuning' && edit.strings &&
      new Set(edit.strings.map(value => value.string)).size !== edit.strings.length)
    throw new ScoreError('invalid-edit','Choose each tuning string once.');
  for (const edit of commands) if (edit.type === 'set-part-range' && edit.range) {
    validateInstrumentRange(edit.range);
    edit.range = normalizeInstrumentRange(edit.range);
  }
  for (const edit of commands) {
    if (edit.type==='set-layout') validateLayoutSelectionKeys(edit.layout);
    const annotation = edit.type === 'insert-annotation' ? edit.annotation : edit.type === 'update-annotation' ? edit.change : undefined;
    if (annotation?.kind !== 'harmony') continue;
    if ('symbol' in annotation && annotation.symbol !== undefined) parseHarmonySymbol(annotation.symbol);
    if (annotation.frame) validateHarmonyFrame(annotation.frame);
  }
  return commands;
}

export function parseScoreEdits(value: unknown): ScoreEdit[] {
  return parseScoreOwnerEdits(value).map(edit => {
    if (isMidiControlEdit(edit)) throw new ScoreError('invalid-edit', 'Open the full score or its MIDI source to access MIDI events.');
    if (edit.type === 'set-document-info') throw new ScoreError('invalid-edit', 'Use the score owner to edit score information.');
    if (isReviewCommentEdit(edit)) throw new ScoreError('invalid-edit','Use the score owner to edit review comments.');
    if (isLayoutEdit(edit)) throw new ScoreError('invalid-edit','Use the score owner to edit layouts.');
    if (isArrangementEdit(edit)) throw new ScoreError('invalid-edit', 'Choose a score project to arrange occurrences.');
    return edit;
  });
}
