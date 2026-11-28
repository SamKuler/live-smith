import { Validator, type Schema } from '@cfworker/json-schema';
import { Buffer } from 'node:buffer';
import { isDeepStrictEqual } from 'node:util';
import { readInlineTexts, readStoredText, writeStoredJson, listStoredEntries, StoredRevisionConflict } from './sqlite.js';
import { isStorageCommitOutcomeUnknownError, requireActiveStorageTransaction, type StorageTransactionContext } from './persistence.js';
import { scoreEnsembleParts, type ScoreEnsembleTemplate } from '../score/ensemble-template.js';
import { SCORE_TEMPLATE_PAGE_SIZE, scoreMeterSchema, scoreTemplateIdSchema, scoreTemplateNameSchema,
  type ScoreTemplateDetails, type ScoreTemplatePage, type ScoreTemplateReference } from '../score/ensemble-template-contract.js';
import { SCORE_LAYOUT_SCHEMA } from '../score/layouts.js';
import { ScoreError } from '../score/types.js';

const prefix = 'live-smith-score-templates';
const maxRecordBytes = 512 * 1024;
const maxCatalogBytes = 32 * 1024 * 1024;
const conflict = () => new ScoreError('revision-conflict','The score template changed. Select its current revision.');
const invalid = () => new ScoreError('invalid-edit','Choose a valid score template.');
interface TemplateContent { name:string; parts:string[]; ensemble:ScoreEnsembleTemplate }
interface TemplateRecord { schemaVersion:1; id:string; revision:number; content?:TemplateContent }

function object(properties:Record<string,Schema>, required=Object.keys(properties)): Schema {
  return {type:'object',additionalProperties:false,properties,required};
}
const recordValidator = new Validator(object({
  schemaVersion:{const:1}, id:scoreTemplateIdSchema, revision:{type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER},
  content:object({
    name:scoreTemplateNameSchema, parts:{type:'array',minItems:1,items:{type:'string'}},
    ensemble:object({xml:{type:'string',minLength:1},layouts:{type:'array',items:SCORE_LAYOUT_SCHEMA},meter:{anyOf:[scoreMeterSchema,{type:'null'}]}}),
  }),
}, ['schemaVersion','id','revision']));
const idValidator = new Validator(scoreTemplateIdSchema);
const nameValidator = new Validator(scoreTemplateNameSchema);
function key(id:string) {
  if (!idValidator.validate(id).valid) throw invalid();
  return prefix + '/' + id + '.json';
}
function parseEntry(entry:{key:string;text:string}): TemplateRecord {
  let value:unknown;
  try { value = JSON.parse(entry.text); } catch { throw invalid(); }
  if (!recordValidator.validate(value).valid || key((value as TemplateRecord).id) !== entry.key) throw invalid();
  return value as TemplateRecord;
}
function reference(record:TemplateRecord): ScoreTemplateReference {
  return {templateId:record.id,templateRevision:record.revision};
}
function details(record:TemplateRecord, content:TemplateContent): ScoreTemplateDetails {
  return {reference:reference(record),name:content.name,meter:content.ensemble.meter,partCount:content.parts.length,parts:content.parts};
}

async function readRecord(directory:string,id:string) {
  const [entry] = await readInlineTexts(directory,{keys:[key(id)]},maxRecordBytes);
  return entry && {entry,record:parseEntry(entry)};
}

export async function resolveScoreTemplate(directory:string, wanted:ScoreTemplateReference) {
  const row = await readRecord(directory,wanted.templateId);
  if (!row?.record.content || row.record.revision !== wanted.templateRevision) throw conflict();
  return {ensemble:row.record.content.ensemble, details:details(row.record,row.record.content)};
}

export async function listScoreTemplates(directory:string, query:string, offset:number): Promise<ScoreTemplatePage> {
  const needle = query.trim().toLocaleLowerCase();
  const entries = (await readInlineTexts(directory,{prefix},maxRecordBytes)).flatMap(entry => {
    const record = parseEntry(entry);
    const value = record.content;
    if (!value || !value.name.toLocaleLowerCase().includes(needle) && record.id !== query) return [];
    const {parts:_,...summary} = details(record,value);
    return [summary];
  }).sort((a,b) => a.name.localeCompare(b.name) || a.reference.templateId.localeCompare(b.reference.templateId));
  return {entries:entries.slice(offset,offset+SCORE_TEMPLATE_PAGE_SIZE), total:entries.length, offset};
}

type TemplateChange = {action:'save'; id:string; name:string; ensemble:ScoreEnsembleTemplate}
  | {action:'rename'; reference:ScoreTemplateReference; name:string}
  | {action:'delete'; reference:ScoreTemplateReference};

export async function changeScoreTemplateInTransaction(transaction:StorageTransactionContext, directory:string, change:TemplateChange, assertCurrent:()=>void): Promise<ScoreTemplateReference> {
  requireActiveStorageTransaction(transaction,directory);
  assertCurrent();
  const creating = change.action === 'save';
  const id = creating ? change.id : change.reference.templateId;
  const row = await readRecord(directory,id);
  if (creating ? !!row : !row?.record.content || row.record.revision !== change.reference.templateRevision) throw conflict();
  const name = change.action === 'delete' ? undefined : change.name.trim();
  if (name !== undefined && !nameValidator.validate(name).valid) throw invalid();
  const revision = (row?.record.revision ?? 0) + 1;
  const envelope:TemplateRecord = {schemaVersion:1,id,revision};
  if (creating) envelope.content = {name:name!,parts:scoreEnsembleParts(change.ensemble),ensemble:change.ensemble};
  else if (change.action === 'rename') envelope.content = {...row!.record.content!,name:name!};
  const size = Buffer.byteLength(JSON.stringify(envelope,null,2));
  if (size > maxRecordBytes) throw new ScoreError('invalid-edit','This score template exceeds the storage limit.');
  const growth = size - (row?.entry.byteLength ?? 0);
  if (growth > 0 && (await listStoredEntries(directory,prefix)).reduce((sum, entry) => sum + entry.byteLength, growth) > maxCatalogBytes)
    throw new ScoreError('invalid-edit','The score template collection is full. Remove a template to save another.');
  if (!recordValidator.validate(envelope).valid) throw invalid();
  try {
    await writeStoredJson(directory,key(id),envelope,{...(row ? {expectedEntryRevision:row.entry.revision} : {createOnly:true}),assertCurrent});
  } catch (error) {
    if (error instanceof StoredRevisionConflict || (error as NodeJS.ErrnoException).code === 'EEXIST') throw conflict();
    if (!isStorageCommitOutcomeUnknownError(error) || !isDeepStrictEqual(JSON.parse(await readStoredText(directory,key(id))),envelope)) throw error;
  }
  return reference(envelope);
}
