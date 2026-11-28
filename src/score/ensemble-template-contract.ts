import type { Schema } from '@cfworker/json-schema';
import type { ScoreMeter } from './types.js';

export interface ScoreTemplateReference { templateId: string; templateRevision: number }
export interface ScoreTemplateSummary { reference: ScoreTemplateReference; name: string; meter: ScoreMeter | null; partCount: number }
export interface ScoreTemplateDetails extends ScoreTemplateSummary { parts: string[] }
export interface ScoreTemplatePage { entries: ScoreTemplateSummary[]; total: number; offset: number }

export const SCORE_TEMPLATE_PAGE_SIZE = 20;
export const SCORE_METER_BEAT_TYPES: readonly number[] = [1,2,4,8,16,32];

export const scoreMeterSchema: Schema = {
  type:'object', additionalProperties:false, required:['beats','beatType'],
  properties:{beats:{type:'integer',minimum:1,maximum:32},beatType:{enum:[...SCORE_METER_BEAT_TYPES]}},
};
export const scoreTemplateIdSchema: Schema = {type:'string',pattern:'^score-template_[A-Za-z0-9_-]{1,100}$'};
export const scoreTemplateNameSchema: Schema = {type:'string',minLength:1,maxLength:120,pattern:'\\S'};
export const scoreTemplateReferenceSchema: Schema = {
  type:'object',additionalProperties:false,required:['templateId','templateRevision'],
  properties:{templateId:scoreTemplateIdSchema,templateRevision:{type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER}},
};
