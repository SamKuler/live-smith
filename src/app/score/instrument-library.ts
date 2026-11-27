import { uiCatalogs } from '../../ui/i18n/messages.js';
import { DEFAULT_UI_LOCALE, UI_LANGUAGES, type UiLocale } from '../../i18n/languages.js';
import {Validator, type Schema} from '@cfworker/json-schema';
import { instrumentReferenceSchema, instrumentDefinitionSchema, type InstrumentChoice, type InstrumentDefinition } from '../../score/instrument-definition.js';
import { SCORE_INSTRUMENT_PRESET_IDS } from '../../score/instrument-presets.js';
import { ScoreError, type ScoreOwnerEdit } from '../../score/types.js';
import { changeInstrument, listInstruments, readInstrument, resolveInstrumentReferences } from '../../storage/score-instruments.js';
import { MAX_SEARCH_QUERY_LENGTH } from '../session/search-contracts.js';

const action = (name:string,properties:Record<string,Schema>,required:string[] = Object.keys(properties)):Schema => ({
  type:'object',additionalProperties:false,properties:{action:{const:name},...properties},required:['action',...required]
});
const reads = [
  action('list',{locale:{enum:UI_LANGUAGES.map(value=>value.id)},query:{type:'string',maxLength:MAX_SEARCH_QUERY_LENGTH},offset:{type:'integer',minimum:0,maximum:Number.MAX_SAFE_INTEGER}},[]),
  action('read',{choice:{anyOf:[{enum:[...SCORE_INSTRUMENT_PRESET_IDS]},instrumentReferenceSchema]}}),
];
const target = {id:instrumentReferenceSchema.properties!.instrumentId as Schema,expectedRevision:{type:'integer',minimum:0,maximum:Number.MAX_SAFE_INTEGER}} satisfies Record<string,Schema>;
const windowValidator = new Validator({oneOf:[...reads,action('save',{...target,definition:instrumentDefinitionSchema}),action('delete',target)]});
export const instrumentTool = {type:'function' as const,function:{name:'list_score_notation_presets',
  description:'List notation presets by query and offset, or read one by its exact choice. Use that choice in create.parts. For add-part, use presetId for a preset or both instrumentId and instrumentRevision for a private instrument. Inspect the created part to obtain its document-local drum IDs.',
  parameters:{oneOf:reads,type:'object'} satisfies Schema}};
export async function operateInstrumentLibrary(directory:string,input:unknown,assertCurrent:()=>void) {
  if (!windowValidator.validate(input).valid) throw new ScoreError('invalid-edit','Choose a valid instrument definition.');
  const args = input as {action:string;query?:string;offset?:number;locale?:UiLocale;choice:InstrumentChoice;id:string;expectedRevision:number;definition:InstrumentDefinition};
  assertCurrent();
  switch (args.action) {
    case 'list': return {instrumentPage:await listInstruments(directory,args.query ?? '',args.offset ?? 0,uiCatalogs[args.locale ?? DEFAULT_UI_LOCALE])};
    case 'read': return {instrumentDefinition:await readInstrument(directory,args.choice)};
    default: return {instrumentReference:await changeInstrument(directory,args.id,args.expectedRevision,args.action === 'save' ? args.definition : null,assertCurrent)};
  }
}
export function resolveEditInstruments(directory:string,edits:readonly ScoreOwnerEdit[],allowPrivate:boolean) {
  return resolveInstrumentReferences(directory,edits.flatMap(edit => edit.type === 'add-part' && 'instrumentId' in edit ? [edit] : []),allowPrivate);
}
