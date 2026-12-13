import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Validator, type Schema } from '@cfworker/json-schema';
import { LIVE_OBJECT_ID_PATTERN } from '../live/object-id.js';
import type { ScoreClipSnapshot } from '../live/score-binding.js';
import type { ScoreOwnerDocument } from '../score/project.js';
import { type LiveScoreSource, type ClipScoreSource, type ScoreDocument } from '../score/types.js';
import { captureClipNote } from '../score/clip-validation.js';
import { projectLinkedClip } from '../score/linked-clip-projection.js';
import { requireSafeStorageId } from './id.js';
import { readScoreDraftInTransaction, SCORE_DRAFT_ROOT, ScoreDraftRevisionError, type ScoreDraftMutation } from './score-drafts.js';
import { requireActiveStorageTransaction, withStorageTransaction, type StorageTransactionContext } from './persistence.js';
import { readStoredText, storedEntry, writeStoredBytes } from './sqlite.js';

/** Saved identity is comparison evidence. A fresh explicit capture supplies runtime authority. */
export interface ScoreLiveIdentity { song: string; track: string; parent: string; clip: string }
export interface ScoreLiveBaseline {
  projectKey: string;
  identity: ScoreLiveIdentity;
  sourceRevision: number;
  documentRevision: number;
  snapshot: ScoreClipSnapshot;
  sources: LiveScoreSource[];
}
export interface ScoreLiveIntent {
  operationId: string;
  digest: string;
  documentRevision: number;
  baseline: ScoreLiveBaseline;
  sources: ClipScoreSource[];
  observed?: ScoreClipSnapshot;
}
export interface ScoreLiveReceipt {
  operationId: string;
  digest: string;
  documentRevision: number;
  status: 'applied' | 'cancelled';
  eventRecorded: boolean;
}
export interface ScoreLiveRecord {
  version: 1;
  targetGroupId: string;
  targetPartId: string;
  baseline: ScoreLiveBaseline;
  pending?: ScoreLiveIntent;
  receipts: ScoreLiveReceipt[];
}
interface ScoreLiveDraftMutation extends ScoreDraftMutation {
  /** A window-owned snapshot captured after save, with evidence for later saves by the same owner. */
  acceptedDraft?: { document: ScoreDocument; ownsHead(document: ScoreDocument, tx: StorageTransactionContext): Promise<boolean> | boolean };
}
const integer: Schema = { type: 'integer', minimum: 0 };
const identitySchema: Schema = { type: 'object', additionalProperties: false, required: ['song', 'track', 'parent', 'clip'],
  properties: Object.fromEntries(['song', 'track', 'parent', 'clip'].map(key => [key, { type: 'string' as const, pattern: LIVE_OBJECT_ID_PATTERN.source }])) };
const noteProperties: Record<string, Schema> = {
  pitch: { type: 'integer', minimum: 0, maximum: 127 },
  startTime: { type: 'number' }, duration: { type: 'number', exclusiveMinimum: 0 },
  velocity: { type: 'number' }, probability: { type: 'number' },
  velocityDeviation: { type: 'number' }, releaseVelocity: { type: 'number' },
  muted: { type: 'boolean' }, selected: { type: 'boolean' },
};
const requiredNote = ['pitch', 'startTime', 'duration'];
const sourcesSchema: Schema = { type: 'array', items: {
  type: 'object', additionalProperties: false, required: ['id', ...requiredNote],
  properties: { ...noteProperties, id: { type: 'string', minLength: 1 },
    originHash: {}, originMembers: {}, pressureKeys: {} },
} };
const snapshotSchema: Schema = { type: 'object', additionalProperties: false,
  required: ['clipName', 'trackName', 'location', 'notes', 'startTime', 'endTime', 'duration', 'startMarker', 'endMarker', 'loopStart', 'loopEnd', 'looping'],
  properties: { setTempo: { type: 'number' }, sceneTempo: { type: 'number' },
    sceneMeter: { type: 'object', additionalProperties: false, required: ['beats','beatType'], properties: { beats: integer, beatType: integer } },
    scale: { type: 'object', additionalProperties: false, required: ['rootNote','name','intervals','enabled'], properties: { rootNote: integer, name: { type: 'string' }, intervals: { type:'array', items:{ type:'integer' } }, enabled: { type:'boolean' } } },
    clipName: { type: 'string' }, trackName: { type: 'string' }, location: { oneOf: [
    { type: 'object', additionalProperties: false, required: ['kind', 'trackIndex', 'clipIndex'], properties: { kind: { const: 'arrangement' }, trackIndex: integer, clipIndex: integer } },
    { type: 'object', additionalProperties: false, required: ['kind', 'trackIndex', 'slotIndex'], properties: { kind: { const: 'session' }, trackIndex: integer, slotIndex: integer } },
    { type: 'object', additionalProperties: false, required: ['kind', 'trackIndex', 'laneIndex', 'laneName', 'clipIndex'], properties: { kind: { const: 'take-lane' }, trackIndex: integer, laneIndex: integer, laneName: { type: 'string' }, clipIndex: integer } },
  ] }, notes: { type: 'array', items: { type: 'object', additionalProperties: false, required: requiredNote, properties: noteProperties } }, looping: { type: 'boolean' },
  ...Object.fromEntries(['startTime', 'endTime', 'duration', 'startMarker', 'endMarker', 'loopStart', 'loopEnd'].map(key => [key, { type: 'number' as const }])) } };
const baselineSchema: Schema = { type: 'object', additionalProperties: false, required: ['projectKey', 'identity', 'sourceRevision', 'documentRevision', 'snapshot', 'sources'], properties: {
  projectKey: { type: 'string', minLength: 1 }, identity: identitySchema, sourceRevision: integer, documentRevision: integer, snapshot: snapshotSchema, sources: sourcesSchema,
} };
const snapshotValidator = new Validator(snapshotSchema);
export function validateScoreClipSnapshot(snapshot: ScoreClipSnapshot) {
  if (!snapshotValidator.validate(snapshot).valid) throw new Error('Saved Live score state is invalid.');
  snapshot.notes.forEach(captureClipNote);
}
const baselineValidator = new Validator(baselineSchema);
function validateBaselineNotes(baseline: ScoreLiveBaseline) {
  baseline.snapshot.notes.forEach(captureClipNote);
  validateLiveScoreSources(baseline.sources);
}
export function validateScoreLiveBaseline(value: unknown): asserts value is ScoreLiveBaseline {
  if (!baselineValidator.validate(value).valid) throw new Error('Saved Live score state is invalid.');
  validateBaselineNotes(value as ScoreLiveBaseline);
}
const intentProperties: Record<string, Schema> = { operationId: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$' }, digest: { type: 'string', pattern: '^[a-f0-9]{64}$' }, documentRevision: integer };
const validator = new Validator({ type: 'object', additionalProperties: false, required: ['version', 'targetGroupId', 'targetPartId', 'baseline', 'receipts'], properties: {
  version: { const: 1 }, targetGroupId: { type: 'string', minLength: 1 }, targetPartId: { type: 'string', minLength: 1 }, baseline: baselineSchema,
  pending: { type: 'object', additionalProperties: false, required: [...Object.keys(intentProperties), 'baseline', 'sources'], properties: { ...intentProperties, baseline: baselineSchema, sources: sourcesSchema, observed: snapshotSchema } },
  receipts: { type: 'array', items: { type: 'object', additionalProperties: false, required: [...Object.keys(intentProperties), 'status', 'eventRecorded'], properties: { ...intentProperties, status: { enum: ['applied', 'cancelled'] }, eventRecorded: { type: 'boolean' } } } },
} });
function validateScoreLiveRecord(value: unknown): ScoreLiveRecord {
  if (!validator.validate(value).valid) throw new Error('Saved Live score state is invalid.');
  const record = value as ScoreLiveRecord;
  validateBaselineNotes(record.baseline);
  if (record.pending) {
    validateBaselineNotes(record.pending.baseline);
    validateLiveScoreSources(record.pending.sources);
    record.pending.observed?.notes.forEach(captureClipNote);
    if (intentDigest(record.pending) !== record.pending.digest) throw new Error('Saved Live score intent changed.');
  }
  if (new Set(record.receipts.map(receipt => receipt.operationId)).size !== record.receipts.length) throw new Error('Duplicate Live score receipts.');
  return record;
}
export function validateLiveScoreSources(sources: LiveScoreSource[]) {
  for (const {originHash, originMembers, pressureKeys} of sources) {
    if (originHash !== undefined && originHash !== null &&
        (typeof originHash !== 'string' || originHash.length !== 64 || /[^0-9a-f]/u.test(originHash))) {
      throw new Error('Saved Live score origin evidence is invalid.');
    }
    if (typeof originHash==='string'
      ? !Array.isArray(originMembers) || originMembers.some((id,i)=>typeof id!=='string' || !id.length || i>0 && id<=originMembers[i-1]!)
      : originMembers!==undefined) throw new Error('Saved Live score origin members are invalid.');
    if (pressureKeys !== undefined && (typeof originHash !== 'string' || !Array.isArray(pressureKeys) ||
        pressureKeys.length > 128 || pressureKeys.some((key,i) => !Number.isInteger(key) || key < 0 || key > 127 ||
          i > 0 && key <= pressureKeys[i-1]!))) throw new Error('Saved Live score pressure keys are invalid.');
  }
  sources.forEach(captureClipNote);
  if (new Set(sources.map(source => source.id)).size !== sources.length) throw new Error('Duplicate score source identity.');
}
export function intentDigest(intent: Omit<ScoreLiveIntent, 'digest'>): string {
  return createHash('sha256').update(JSON.stringify([intent.operationId, intent.documentRevision, intent.baseline, intent.sources])).digest('hex');
}
function key(sessionId: string, draftId: string) {
  requireSafeStorageId(sessionId, 'Session ID'); requireSafeStorageId(draftId, 'Score draft ID');
  return `${SCORE_DRAFT_ROOT}/${sessionId}/live/${draftId}.json`;
}
async function read(directory: string, sessionId: string, draftId: string) {
  return await storedEntry(directory, key(sessionId, draftId)) ? validateScoreLiveRecord(JSON.parse(await readStoredText(directory, key(sessionId, draftId)))) : undefined;
}
export function readScoreLiveRecordInDraft(transaction: StorageTransactionContext, directory: string, sessionId: string, draftId: string) {
  requireActiveStorageTransaction(transaction, directory);
  return read(directory, sessionId, draftId);
}
export async function prepareLeafClipRefresh(transaction: StorageTransactionContext, directory: string, sessionId: string, draftId: string, before: ScoreLiveBaseline, baseline: ScoreLiveBaseline) {
  const record = await readScoreLiveRecordInDraft(transaction,directory,sessionId,draftId);
  if (!record || record.pending || record.receipts.some(r=>!r.eventRecorded) || !isDeepStrictEqual(record.baseline,before)) throw new ScoreDraftRevisionError();
  return {key:key(sessionId,draftId),bytes:Buffer.from(JSON.stringify(validateScoreLiveRecord({...record,baseline})))};
}
async function write(directory: string, sessionId: string, draftId: string, record: ScoreLiveRecord, options: ScoreDraftMutation) {
  const bytes = Buffer.from(JSON.stringify(validateScoreLiveRecord(record)));
  await writeStoredBytes(directory, key(sessionId, draftId), bytes, { storage: 'file', ...(options.assertCurrent ? { assertCurrent: options.assertCurrent } : {}) });
  return validateScoreLiveRecord(JSON.parse(bytes.toString()));
}
async function assertAcceptedDraft(transaction: StorageTransactionContext, head: ScoreOwnerDocument, accepted?: ScoreLiveDraftMutation['acceptedDraft']) {
  if (!accepted) return;
  if (head.version === 3) throw new ScoreDraftRevisionError();
  const { document } = accepted;
  const owned = head.revision === document.revision ? isDeepStrictEqual(head, document)
    : head.revision > document.revision && await accepted.ownsHead(head, transaction);
  if (!owned) throw new ScoreDraftRevisionError();
}
/** Inspect the accepted draft and its Live record while storage writes are serialized. */
export function withScoreLiveRecord<T>(directory: string, sessionId: string, draftId: string, options: ScoreLiveDraftMutation,
  inspect: (record: ScoreLiveRecord | undefined, document: ScoreOwnerDocument, transaction: StorageTransactionContext) => T | Promise<T>): Promise<T> {
  return withStorageTransaction(directory, async transaction => {
    const draft = await readScoreDraftInTransaction(transaction, directory, sessionId, draftId, options);
    await assertAcceptedDraft(transaction, draft.document, options.acceptedDraft);
    const document = options.acceptedDraft?.document ?? draft.document;
    return inspect(await read(directory, sessionId, draftId), document, transaction);
  });
}
export function readScoreLiveRecord(directory: string, sessionId: string, draftId: string, options: ScoreLiveDraftMutation = {}) {
  return withScoreLiveRecord(directory, sessionId, draftId, options, record => record);
}
export function matchesCapturedScoreClip(saved: ScoreLiveBaseline, capture: Pick<ScoreLiveBaseline, 'identity'>, projectKey: string) {
  return saved.projectKey === projectKey && isDeepStrictEqual(saved.identity, capture.identity);
}
export async function captureScoreLiveBaseline(directory: string, sessionId: string, draftId: string, baseline: ScoreLiveBaseline, options: ScoreDraftMutation & { targetGroupId: string; targetPartId: string }) {
  return withStorageTransaction(directory, async transaction => {
    const draft = await readScoreDraftInTransaction(transaction, directory, sessionId, draftId, options);
    if (draft.document.version === 3) throw new ScoreDraftRevisionError();
    const existing = await read(directory, sessionId, draftId);
    const { targetGroupId, targetPartId } = options;
    if (existing) {
      if (existing.targetGroupId !== targetGroupId || existing.targetPartId !== targetPartId || !isDeepStrictEqual(existing.baseline, baseline)) throw new ScoreDraftRevisionError();
      return existing;
    }
    if (draft.document.revision !== baseline.documentRevision || !isDeepStrictEqual(await projectLinkedClip(draft.document, targetGroupId, targetPartId), baseline.sources)) throw new ScoreDraftRevisionError();
    options.assertCurrent?.();
    return write(directory, sessionId, draftId, { version: 1, targetGroupId, targetPartId, baseline, receipts: [] }, options);
  });
}
export async function beginScoreLiveIntent(directory: string, sessionId: string, draftId: string, intent: ScoreLiveIntent, options: ScoreLiveDraftMutation = {}) {
  return withStorageTransaction(directory, async transaction => {
    const draft = await readScoreDraftInTransaction(transaction, directory, sessionId, draftId, options);
    const record = await read(directory, sessionId, draftId);
    if (draft.document.version === 3 || !record || intentDigest(intent) !== intent.digest) throw new ScoreDraftRevisionError();
    const previous = record.receipts.find(receipt => receipt.operationId === intent.operationId) ?? record.pending;
    if (previous?.operationId === intent.operationId) {
      if (previous.digest !== intent.digest) throw new ScoreDraftRevisionError();
      return record;
    }
    await assertAcceptedDraft(transaction, draft.document, options.acceptedDraft);
    const document = options.acceptedDraft?.document ?? draft.document;
    if (record.pending || record.receipts.some(receipt => !receipt.eventRecorded) || !isDeepStrictEqual(record.baseline, intent.baseline) ||
      intent.documentRevision < record.baseline.documentRevision || document.revision !== intent.documentRevision) throw new ScoreDraftRevisionError();
    if (!isDeepStrictEqual(await projectLinkedClip(document, record.targetGroupId, record.targetPartId, options.signal), intent.sources)) throw new ScoreDraftRevisionError();
    options.assertCurrent?.();
    return write(directory, sessionId, draftId, { ...record, pending: intent }, options);
  });
}

/** Serialize final draft validation and the Live setter/readback against other draft writes. */
export async function withPendingScoreLiveIntent<T>(directory: string, sessionId: string, draftId: string, intent: ScoreLiveIntent,
  options: ScoreLiveDraftMutation, apply: (transaction: StorageTransactionContext) => Promise<T>): Promise<T> {
  return withScoreLiveRecord(directory, sessionId, draftId, options, (record, document, transaction) => {
    if (document.version === 3 || document.revision !== intent.documentRevision || record?.pending?.operationId !== intent.operationId ||
      record.pending.digest !== intent.digest || !isDeepStrictEqual(record.baseline, intent.baseline)) throw new ScoreDraftRevisionError();
    options.assertCurrent?.();
    return apply(transaction);
  });
}

export async function finishScoreLiveIntent(directory: string, sessionId: string, draftId: string, intent: ScoreLiveIntent,
  result: { snapshot: ScoreClipSnapshot; sources: ClipScoreSource[] } | undefined, options: ScoreDraftMutation = {}) {
  return withStorageTransaction(directory, async transaction => {
    await readScoreDraftInTransaction(transaction, directory, sessionId, draftId, options);
    const record = await read(directory, sessionId, draftId);
    const previous = record?.receipts.find(receipt => receipt.operationId === intent.operationId);
    if (previous) {
      if (previous.digest !== intent.digest || previous.status !== (result ? 'applied' : 'cancelled')) throw new ScoreDraftRevisionError();
      return record!;
    }
    if (!record?.pending || record.pending.operationId !== intent.operationId || record.pending.digest !== intent.digest) throw new ScoreDraftRevisionError();
    const { pending: _pending, ...settled } = record;
    if (result) settled.baseline = { ...intent.baseline, sourceRevision: intent.baseline.sourceRevision + 1,
      documentRevision: intent.documentRevision, snapshot: result.snapshot, sources: result.sources };
    settled.receipts.push({ operationId: intent.operationId, digest: intent.digest, documentRevision: intent.documentRevision,
      status: result ? 'applied' : 'cancelled', eventRecorded: false });
    return write(directory, sessionId, draftId, settled, options);
  });
}
export async function recordScoreLiveEvent(directory: string, sessionId: string, draftId: string, operationId: string, options: ScoreDraftMutation = {}) {
  return withStorageTransaction(directory, async transaction => {
    await readScoreDraftInTransaction(transaction, directory, sessionId, draftId, options);
    const record = await read(directory, sessionId, draftId);
    const receipt = record?.receipts.find(receipt => receipt.operationId === operationId);
    if (!receipt) throw new ScoreDraftRevisionError();
    receipt.eventRecorded = true;
    return write(directory, sessionId, draftId, record!, options);
  });
}

/** Preserve an available readback independently of the fixed candidate and its request identity. */
export async function observeScoreLiveIntent(directory: string, sessionId: string, draftId: string, intent: ScoreLiveIntent,
  observed: ScoreClipSnapshot, options: ScoreDraftMutation = {}) {
  return withStorageTransaction(directory, async transaction => {
    await readScoreDraftInTransaction(transaction, directory, sessionId, draftId, options);
    const record = await read(directory, sessionId, draftId);
    if (record?.pending?.operationId === intent.operationId && record.pending.digest === intent.digest) {
      record.pending.observed = observed;
      return write(directory, sessionId, draftId, record, options);
    }
    if (record?.receipts.some(receipt => receipt.operationId === intent.operationId && receipt.digest === intent.digest)) return record;
    throw new ScoreDraftRevisionError();
  });
}
