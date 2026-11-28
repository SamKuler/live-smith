import { Validator, type Schema } from '@cfworker/json-schema';
import { scoreClefSettingProperties, type ScoreClef, type ScoreClefSetting } from './clefs.js';
import { SCORE_INSTRUMENT_PRESETS, type ScoreInstrumentPresetId } from './instrument-presets.js';
import { midiToPitch, pitchToMidi } from './pitch-arithmetic.js';
import { instrumentRangeSchema, validateInstrumentRange, type InstrumentRange } from './instrument-range.js';
import { GUITAR_OPEN_PITCHES } from './guitar.js';
import { ScoreError, SCORE_NOTEHEADS, WRITTEN_PITCH_STEPS, type ScorePercussionInput, type WrittenPitch } from './types.js';

export type DrumAppearance = Pick<ScorePercussionInput, 'displayStep' | 'displayOctave' | 'notehead'>;
export type InstrumentReference = { instrumentId: string; instrumentRevision: number };
export type InstrumentChoice = ScoreInstrumentPresetId | InstrumentReference;
type PitchedInstrumentProperties = { range?: InstrumentRange; midiProgram?: number; midiBank?: number; sound?: string };
export type InstrumentDefinition = { name: string; abbreviation?: string } & (
  | ({ kind: 'pitched'; clefs: readonly (ScoreClef | ScoreClefSetting)[]; transpose?: { diatonic: number; chromatic: number } } & PitchedInstrumentProperties)
  | ({ kind: 'tab'; tuning: readonly WrittenPitch[]; capo?: number } & PitchedInstrumentProperties)
  | { kind: 'percussion'; drums: readonly ({ name: string; key: number } & DrumAppearance)[] }
);
export type InstrumentDefinitions = ReadonlyMap<string, { revision: number; definition: InstrumentDefinition }>;
export interface InstrumentSummary { choice: InstrumentChoice; name: string; kind: InstrumentDefinition['kind'] }
export interface InstrumentPage { entries: InstrumentSummary[]; total: number; offset: number }

const integer = (minimum: number, maximum: number): Schema => ({ type: 'integer', minimum, maximum });
const string = {type:'string',minLength:1,maxLength:128,pattern:'\\S',not:{pattern:'[\\u0000-\\u001F\\u007F\\uD800-\\uDFFF\\uFFFE\\uFFFF]'}} satisfies Schema;
const object = (properties: Record<string,Schema>, required: string[] = Object.keys(properties)): Schema => ({
  type:'object', additionalProperties:false, properties, required
});
export const instrumentReferenceSchema = object({instrumentId:{type:'string',pattern:'^score-instrument_[A-Za-z0-9_-]{1,100}$'},instrumentRevision:integer(1,Number.MAX_SAFE_INTEGER)});
export const drumAppearanceProperties = { displayStep:{enum:[...WRITTEN_PITCH_STEPS]},displayOctave:integer(0,9),notehead:{enum:[...SCORE_NOTEHEADS]} } satisfies Record<string, Schema>;
const common = {name:string,abbreviation:string};
const playback = {range:instrumentRangeSchema, midiProgram:integer(0,127), midiBank:integer(0,16383), sound:string};
export const instrumentDefinitionSchema: Schema = {oneOf:[
  object({...common,...playback,kind:{const:'pitched'},clefs:{type:'array',minItems:1,maxItems:2,items:{oneOf:[scoreClefSettingProperties.clef,object(scoreClefSettingProperties,['clef'])]}},
    transpose:object({diatonic:integer(-70,70),chromatic:integer(-120,120)})},['kind','name','clefs']),
  object({...common,...playback,kind:{const:'tab'},capo:integer(0,24),tuning:{type:'array',minItems:4,maxItems:8,
    items:object({step:{enum:[...WRITTEN_PITCH_STEPS]},alter:integer(-2,2),octave:integer(0,9)},['step','octave'])}},['kind','name','tuning']),
  object({...common,kind:{const:'percussion'},drums:{type:'array',minItems:1,maxItems:128,
    items:object({name:string,key:integer(0,127),...drumAppearanceProperties})}},['kind','name','drums'])
]};

const validator = new Validator(instrumentDefinitionSchema);
export function validateInstrumentDefinition(value:unknown): asserts value is InstrumentDefinition {
  const invalid = () => new ScoreError('invalid-edit','Choose a valid instrument definition.');
  if (!validator.validate(value).valid) throw invalid();
  const def = value as InstrumentDefinition;
  if (def.kind !== 'percussion' && def.range) validateInstrumentRange(def.range);
  if (def.kind === 'tab' && def.tuning.some(pitch => {
    const midi = pitchToMidi(pitch);
    return midi < 0 || midi + (def.capo ?? 0) > 127;
  })) throw invalid();
}
export const standardGuitarStrings: readonly WrittenPitch[] = GUITAR_OPEN_PITCHES.map(midiToPitch);

export function presetDefinition(id: ScoreInstrumentPresetId): InstrumentDefinition {
  const preset = SCORE_INSTRUMENT_PRESETS.find(value => value.id === id);
  if (!preset) throw new ScoreError('invalid-edit','Choose a valid score instrument.');
  const common = {name:preset.name,abbreviation:preset.abbreviation};
  if ('drums' in preset) return {...common,kind:'percussion',drums:preset.drums};
  const playback = 'sound' in preset ? {sound:preset.sound,midiProgram:preset.midiProgram} : {};
  if (preset.id === 'guitar-tab') return {...common,...playback,kind:'tab',tuning:standardGuitarStrings};
  return {...common,...playback,kind:'pitched',clefs:preset.clefs,...('transpose' in preset ? {transpose:preset.transpose} : {})};
}

/** Historical preset strings carry the same zero-octave staff setting as an omitted octave. */
export function readInstrumentClef(value: ScoreClef | ScoreClefSetting): Required<ScoreClefSetting> {
  return typeof value === 'string' ? { clef: value, octaveChange: 0 } : { clef: value.clef, octaveChange: value.octaveChange ?? 0 };
}
