import { Validator, type Schema } from '@cfworker/json-schema';
import { MAX_SEARCH_QUERY_LENGTH } from '../session/search-contracts.js';
import { scoreTemplateIdSchema, scoreTemplateNameSchema, scoreTemplateReferenceSchema, type ScoreTemplateReference } from '../../score/ensemble-template-contract.js';
import { ScoreError } from '../../score/types.js';
import { listScoreTemplates, resolveScoreTemplate } from '../../storage/score-templates.js';

function action(name:string,properties:Record<string,Schema>,required=Object.keys(properties)): Schema {
  return {type:'object',additionalProperties:false,properties:{action:{const:name},...properties},required:['action',...required]};
}
const revision: Schema = {type:'integer',minimum:0,maximum:Number.MAX_SAFE_INTEGER};
const reads = [
  action('list',{query:{type:'string',maxLength:MAX_SEARCH_QUERY_LENGTH},offset:revision},[]),
  action('read',{reference:scoreTemplateReferenceSchema}),
];
const target = {draftId:{type:'string'},expectedRevision:revision} satisfies Record<string,Schema>;
const windowValidator = new Validator({oneOf:[
  ...reads,
  action('capture-parts',target),
  action('save',{...target,id:scoreTemplateIdSchema,name:scoreTemplateNameSchema}),
  action('rename',{reference:scoreTemplateReferenceSchema,name:scoreTemplateNameSchema}),
  action('delete',{reference:scoreTemplateReferenceSchema}),
]});
export const scoreTemplateTool = {type:'function' as const,function:{name:'list_score_templates',
  description:'Search local blank score templates by name and offset, or read an exact template summary by reference. Pass the returned reference as create.template in save_score_artifact. Templates carry the ensemble and page layouts. Supply create.meter when a template has no suggested time signature.',
  parameters:{type:'object',oneOf:reads} satisfies Schema}};

export type ScoreTemplateRead = {action:'list';query?:string;offset?:number} | {action:'read';reference:ScoreTemplateReference};
type ScoreTemplateOperation = ScoreTemplateRead
  | {action:'capture-parts';draftId:string;expectedRevision:number}
  | {action:'save';id:string;name:string;draftId:string;expectedRevision:number}
  | {action:'rename';reference:ScoreTemplateReference;name:string}
  | {action:'delete';reference:ScoreTemplateReference};
export function parseScoreTemplateOperation(value:unknown): ScoreTemplateOperation {
  if (!windowValidator.validate(value).valid) throw new ScoreError('invalid-edit','Choose a valid score template.');
  return value as ScoreTemplateOperation;
}

export async function readScoreTemplateLibrary(directory:string, input:ScoreTemplateRead) {
  return input.action === 'list' ? {templatePage:await listScoreTemplates(directory,input.query ?? '',input.offset ?? 0)}
    : {templateDetails:(await resolveScoreTemplate(directory,input.reference)).details};
}
