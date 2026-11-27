import { isDeepStrictEqual } from 'node:util';
import { validateInstrumentDefinition, presetDefinition, type InstrumentDefinition, type InstrumentChoice, type InstrumentDefinitions, type InstrumentPage, type InstrumentReference } from '../score/instrument-definition.js';
import { SCORE_INSTRUMENT_PRESETS } from '../score/instrument-presets.js';
import { ScoreError } from '../score/types.js';
import { isStorageCommitOutcomeUnknownError } from './persistence.js';
import { readInlineTexts, readStoredText, writeStoredJson, StoredRevisionConflict } from './sqlite.js';

const prefix = 'live-smith-score-instruments';
const conflict = () => new ScoreError('revision-conflict','The instrument changed. Select its current revision.');
const invalid = () => new ScoreError('invalid-edit','Choose a valid instrument definition.');
function key(id:string) {
  if (!/^score-instrument_[A-Za-z0-9_-]{1,100}$/.test(id)) throw invalid();
  return prefix + '/' + id + '.json';
}
interface RecordValue {
  schemaVersion:1; id:string; revision:number; createdAt:string; updatedAt:string; definition?:InstrumentDefinition;
}
const maxRecordBytes = 256*1024;
function parseEntry(entry:{key:string;text:string}):RecordValue {
  const value = JSON.parse(entry.text);
  if (value?.schemaVersion !== 1 || typeof value.id !== 'string' || key(value.id) !== entry.key ||
      !Number.isSafeInteger(value.revision) || value.revision < 1 || typeof value.createdAt !== 'string' || typeof value.updatedAt !== 'string') throw invalid();
  if (value.definition !== undefined) validateInstrumentDefinition(value.definition);
  return value;
}
export async function readInstrument(directory:string,choice:InstrumentChoice):Promise<InstrumentDefinition> {
  if (typeof choice === 'string') return presetDefinition(choice);
  const [entry] = await readInlineTexts(directory,{keys:[key(choice.instrumentId)]},maxRecordBytes);
  if (!entry) throw conflict();
  const record = parseEntry(entry);
  if (!record.definition || record.revision !== choice.instrumentRevision) throw conflict();
  return record.definition;
}
export async function listInstruments(directory:string,query:string,offset:number,messages:Readonly<Record<string,string>> = {}):Promise<InstrumentPage> {
  const entries:InstrumentPage['entries'] = SCORE_INSTRUMENT_PRESETS.map(p => ({choice:p.id,name:p.name,kind:presetDefinition(p.id).kind}));
  for (const entry of await readInlineTexts(directory,{prefix},maxRecordBytes)) {
    const record = parseEntry(entry);
    if (record.definition) entries.push({choice:{instrumentId:record.id,instrumentRevision:record.revision},name:record.definition.name,kind:record.definition.kind});
  }
  const needle = query.trim().toLocaleLowerCase();
  const matches = entries.filter(entry => entry.name.toLocaleLowerCase().includes(needle) || typeof entry.choice === 'object' && entry.choice.instrumentId === query || typeof entry.choice === 'string' && messages[entry.name]?.toLocaleLowerCase().includes(needle));
  return {entries:matches.slice(offset,offset+40),offset,total:matches.length};
}

/** The envelope keeps a deleted ID reserved while discarding the deleted instrument's fields. */
export async function changeInstrument(directory:string,id:string,expectedRevision:number,definition:InstrumentDefinition | null,assertCurrent:()=>void):Promise<InstrumentReference> {
  if (definition !== null) validateInstrumentDefinition(definition);
  const path = key(id), [entry] = await readInlineTexts(directory,{keys:[path]},maxRecordBytes);
  const previous = entry && parseEntry(entry);
  if ((previous?.revision ?? 0) !== expectedRevision || previous && !previous.definition || !previous && !definition) throw conflict();
  const now = new Date().toISOString(), revision = expectedRevision + 1;
  const value:RecordValue = {schemaVersion:1,id,revision,createdAt:previous?.createdAt ?? now,updatedAt:now,...(definition ? {definition} : {})};
  try {
    await writeStoredJson(directory,path,value,{...(entry ? {expectedEntryRevision:entry.revision} : {createOnly:true}),assertCurrent});
  } catch (error) {
    if (error instanceof StoredRevisionConflict || (error as NodeJS.ErrnoException).code === 'EEXIST') throw conflict();
    if (!isStorageCommitOutcomeUnknownError(error) || !isDeepStrictEqual(JSON.parse(await readStoredText(directory,path)),value)) throw error;
  }
  return {instrumentId:id,instrumentRevision:revision};
}

export async function resolveInstrumentReferences(directory:string,choices:readonly InstrumentChoice[],allowPrivate:boolean):Promise<InstrumentDefinitions> {
  const references = choices.filter((choice):choice is InstrumentReference => typeof choice !== 'string');
  const records = new Map<string,{revision:number;definition:InstrumentDefinition}>();
  if (!references.length) return records;
  if (!allowPrivate) throw new ScoreError('invalid-edit','Choose an instrument available to this session.');
  const keys = [...new Set(references.map(ref => key(ref.instrumentId)))];
  for (const entry of await readInlineTexts(directory,{keys},maxRecordBytes)) {
    const record = parseEntry(entry);
    if (record.definition) records.set(record.id,{revision:record.revision,definition:record.definition});
  }
  for (const ref of references) if (records.get(ref.instrumentId)?.revision !== ref.instrumentRevision) throw conflict();
  return records;
}
