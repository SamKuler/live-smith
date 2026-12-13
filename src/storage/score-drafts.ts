import type { ToolMidiScoreSource } from '../tools/score-contract.js';
import { scoreSummaryTitle, serializeScoreDocument } from './score-content.js';
import { isArtifactLabel, isArtifactVersion, type ArtifactVersion } from '../agent/artifact-contracts.js';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isUint8Array } from 'node:util/types';
import { throwIfAborted } from '../runtime/host.js';
import { snapshotScoreOwner, scoreOwnerStructure, type ScoreOwnerDocument } from '../score/project.js';
import { hasExactKeys } from '../tools/contracts.js';
import { isPlainJsonObject } from '../tools/parameters.js';
import { isSafeStorageId, requireSafeStorageId } from './id.js';
import { verifyStoredFile } from './file-export.js';
import { matchesMaterialContent, retainMaterialReference } from './material-reference.js';
import { isStorageCommitOutcomeUnknownError, requireActiveStorageTransaction, withStorageTransaction, type StorageTransactionContext } from './persistence.js';
import { listSessions, persistTransientSessionInTransaction } from './sessions.js';
import {
  listStoredChildren, openStoredRangeReader, readInlineTexts, readStoredBytes, removeStoredEntry, removeStoredTree,
  storedEntry, storedTreeExists, writeStoredBytes,
} from './sqlite.js';

export const SCORE_DRAFT_ROOT = 'live-smith-score-drafts';
const maximumHeaderBytes = 8 * 1024;

export interface ScoreOriginalMetadata {
  name: string;
  mediaType: string;
  sha256: string;
  byteLength: number;
}

export interface ScoreOriginalFile { id: string; metadata: ScoreOriginalMetadata }
export interface ScoreOriginalManifestRef { version: 1; byteLength: number; sha256: string; count: number }
export interface ScoreOriginalManifest { original?: ScoreOriginalMetadata; originalManifest?: ScoreOriginalManifestRef }
export function scoreOriginalFileKey(primaryKey: string, id: string): string {
  return id === 'original' ? primaryKey : `${primaryKey}.files/${requireSafeStorageId(id, 'Original score file ID')}`;
}
export function scoreOriginalManifestKey(base: string, pointer: ScoreOriginalManifestRef) {
  return `${base}.files/manifests/${pointer.sha256}`;
}
export function isScoreOriginalManifestRef(value: unknown): value is ScoreOriginalManifestRef {
  return isPlainJsonObject(value) && hasExactKeys(value, ['version', 'byteLength', 'sha256', 'count']) &&
    value.version === 1 && Number.isSafeInteger(value.count) && Number(value.count) > 0 && Number.isSafeInteger(value.byteLength) &&
    Number(value.byteLength) > 0 && typeof value.sha256 === 'string' && /^[0-9a-f]{64}$/.test(value.sha256);
}
export async function scoreOriginalFiles(directory: string, base: string, owner: ScoreOriginalManifest): Promise<ScoreOriginalFile[]> {
  if (!owner.originalManifest) return owner.original ? [{ id: 'original', metadata: owner.original }] : [];
  const pointer = owner.originalManifest, key = scoreOriginalManifestKey(base, pointer);
  if (!matchesMaterialContent(await storedEntry(directory, key), pointer)) throw new ScoreDraftStorageError();
  const bytes = await readStoredBytes(directory, key);
  if (hash(bytes) !== pointer.sha256 || bytes.length !== pointer.byteLength) throw new ScoreDraftStorageError();
  const files = parseJson(bytes);
  if (!Array.isArray(files) || files.length !== pointer.count) throw new ScoreDraftStorageError();
  const ids = new Set<string>();
  for (const item of files) {
    if (!isPlainJsonObject(item) || !isSafeStorageId(item.id) || ids.has(item.id) || !isScoreOriginalMetadata(item.metadata)) throw new ScoreDraftStorageError();
    ids.add(item.id);
  }
  if (!isDeepStrictEqual(files.find(item => item.id === 'original')?.metadata, owner.original)) throw new ScoreDraftStorageError();
  return files;
}
export async function scoreOriginalReferences(directory: string, base: string, owner: ScoreOriginalManifest) {
  const files = await scoreOriginalFiles(directory, base, owner);
  return files.map(file => ({ ...file, key: scoreOriginalFileKey(base, file.id) }));
}
export interface RetainedScoreManifest { base: string; owner: ScoreOriginalManifest }
export async function scoreManifestTransfers(directory: string, origin: RetainedScoreManifest, target: string) {
  const files = await scoreOriginalFiles(directory, origin.base, origin.owner);
  const refs = files.filter(file => file.id !== 'original').map(file => ({
    sourceKey: scoreOriginalFileKey(origin.base, file.id), targetKey: scoreOriginalFileKey(target, file.id), identity: { byteLength: file.metadata.byteLength, sha256: file.metadata.sha256 }
  }));
  const pointer = origin.owner.originalManifest;
  if (pointer) refs.push({ sourceKey: scoreOriginalManifestKey(origin.base, pointer), targetKey: scoreOriginalManifestKey(target, pointer), identity: pointer });
  return refs;
}
export function draftOriginalOrigin(summary: ScoreDraftSummary): RetainedScoreManifest {
  return { base: originalKey(summary.sessionId, summary.id), owner: summary };
}
export function draftOriginalFiles(directory: string, summary: ScoreDraftSummary) {
  return scoreOriginalFiles(directory, originalKey(summary.sessionId, summary.id), summary);
}

export interface ScoreDraftPublishedVersion {
  id: string;
  version: ArtifactVersion;
  documentRevision: number;
  sha256: string;
}
export interface ScoreDraftPendingPublication {
  id: string;
  documentRevision: number;
  sha256: string;
  label: string;
  createdAt: string;
  base?: { id: string; version: ArtifactVersion };
}

export interface ScoreDraftToolSource {
  version: 1; toolGroupId: string; toolArtifactId: string; source: ToolMidiScoreSource; copyNumber: number;
}
export interface ScoreDraftSummary {
  toolSource?: ScoreDraftToolSource;
  id: string;
  sessionId: string;
  title: string;
  revision: number;
  updatedAt: string;
  original?: ScoreOriginalMetadata;
  originalManifest?: ScoreOriginalManifestRef;
  lastPublished?: ScoreDraftPublishedVersion;
  pendingPublication?: ScoreDraftPendingPublication;
}

export interface ScoreDraftMutation {
  projectKey?: string;
  signal?: AbortSignal;
  /** Recheck operation ownership immediately before the SQLite mutation. */
  assertCurrent?(): void;
}

export interface CreateScoreDraftInput extends ScoreDraftMutation {
  /** Reserved by the caller so an unknown commit can be retried under the same identity. */
  id: string;
  document: ScoreOwnerDocument;
  sourceRevisions?: readonly { draftId: string; expectedRevision: number }[];
  toolSource?: ScoreDraftToolSource;
  original?: { name: string; bytes: Uint8Array; mediaType: string };
}

export type ScoreOriginalSource = { metadata: ScoreOriginalMetadata } & ({ bytes: Buffer } | { key: string });

type Companion = { key: string; bytes: Uint8Array };

export interface SaveScoreDraftInput extends ScoreDraftMutation {
  /** The captured source ledger and its new source document share the draft's SQLite commit. */
  liveCapture?(transaction: StorageTransactionContext, previous: ScoreOwnerDocument): Promise<Companion | Companion[] | undefined>;
  addedOriginal?: { id: string; file: NonNullable<CreateScoreDraftInput['original']> };
  document: ScoreOwnerDocument;
  expectedRevision: number;
}

export class ScoreDraftStorageError extends Error {
  constructor(message = 'Saved score draft data is unavailable or invalid.') {
    super(message); this.name = 'ScoreDraftStorageError';
  }
}

export class ScoreDraftPublicationPendingError extends ScoreDraftStorageError {
  constructor() { super('Reconcile the pending score publication before saving changes.'); this.name = 'ScoreDraftPublicationPendingError'; }
}

export class ScoreDraftRevisionError extends ScoreDraftStorageError {
  constructor() { super('The score draft revision changed. Reload before saving.'); this.name = 'ScoreDraftRevisionError'; }
}

export async function createScoreDraft(directory: string | undefined, sessionId: string, input: CreateScoreDraftInput): Promise<ScoreDraftSummary> {
  requireDirectory(directory);
  const { original: source, ...fields } = input;
  const original = snapshotScoreOriginal(source);
  if (fields.toolSource !== undefined && !isScoreDraftToolSource(fields.toolSource)) throw new ScoreDraftStorageError();
  const snapshot = { ...fields, document: snapshotScoreOwner(fields.document), ...(original ? { original } : {}) };
  return withStorageTransaction(directory, transaction => createScoreDraftInTransaction(transaction, directory, sessionId, snapshot));
}

export async function createScoreDraftInTransaction(transaction: StorageTransactionContext, directory: string, sessionId: string,
  input: Omit<CreateScoreDraftInput, 'original'> & { original?: ScoreOriginalSource; manifestSource?: RetainedScoreManifest }, lastPublished?: ScoreDraftPublishedVersion): Promise<ScoreDraftSummary> {
  requireActiveStorageTransaction(transaction, directory);
  const { id, projectKey, original } = input;
  if (input.toolSource !== undefined && !isScoreDraftToolSource(input.toolSource)) throw new ScoreDraftStorageError();
  const key = draftKey(sessionId, id);
  const document = snapshotScoreOwner(input.document);
  const current = publicationGuard(input);
  current();
  await requireSession(directory, sessionId, true, projectKey);
  current();
  if (await storedEntry(directory, key)) {
    const existing = await readDraftRecord(directory, sessionId, id);
    if (!isDeepStrictEqual(document, existing.document) || !isDeepStrictEqual(original?.metadata, existing.summary.original) || !isDeepStrictEqual(input.manifestSource?.owner.originalManifest, existing.summary.originalManifest) || !isDeepStrictEqual(input.toolSource, existing.summary.toolSource)) {
      throw new ScoreDraftStorageError('This score draft ID already has a different saved snapshot.');
    }
    if (existing.summary.original) await verifyScoreDraftOriginal(directory, existing.summary, input);
    current();
    return existing.summary;
  }
  for (const source of input.sourceRevisions ?? []) {
    const saved = await readDraftSummary(directory, sessionId, source.draftId);
    if (saved.revision !== source.expectedRevision) throw new ScoreDraftRevisionError();
  }
  const summary = { ...summarize(sessionId, id, document, original?.metadata), ...(input.manifestSource?.owner.originalManifest ? { originalManifest: input.manifestSource.owner.originalManifest } : {}), ...(input.toolSource ? { toolSource: input.toolSource } : {}), ...(lastPublished ? { lastPublished } : {}) };
  const bytes = recordBytes(summary, document);
  await persistTransientSessionInTransaction(transaction, directory, sessionId);
  const sourceKey = originalKey(sessionId, id);
  if (input.manifestSource || original && 'key' in original) {
    const refs = input.manifestSource ? await scoreManifestTransfers(directory, input.manifestSource, sourceKey) : [];
    if (original && 'key' in original) refs.push({ sourceKey: original.key, targetKey: sourceKey, identity: original.metadata });
    const retain = [];
    for (const ref of refs) {
      const source = await verifyStoredFile({ storageDirectory: directory, key: ref.sourceKey, ...ref.identity,
        ...(input.signal ? { signal: input.signal } : {}), assertCurrent: current });
      retain.push({ source, targetKey: ref.targetKey });
    }
    await writeStoredBytes(directory, key, bytes, { storage: 'file', createOnly: true, assertCurrent: current, retain });
    return summary;
  }
  let createdOriginal = false;
  try {
    if (original) createdOriginal = await prepareScoreOriginal(directory, sourceKey, original, input.signal, current);
    else if (await storedEntry(directory, sourceKey)) throw new ScoreDraftStorageError('This score draft ID already owns an original file.');
    await writeStoredBytes(directory, key, bytes, { storage: 'file', createOnly: true, assertCurrent: current });
    return summary;
  } catch (error) {
    // A confirmed local original can be compensated only when draft publication
    // is known to have failed. Unknown outcomes retain every possible owner.
    if (createdOriginal && !isStorageCommitOutcomeUnknownError(error)) {
      try {
        if (!await storedEntry(directory, key)) await removeStoredEntry(directory, sourceKey);
      } catch { /* Preserve the original when the owning record cannot be checked. */ }
    }
    throw error;
  }
}

export async function listScoreDrafts(directory: string | undefined, sessionId: string): Promise<ScoreDraftSummary[]> {
  if (!directory) return [];
  requireDirectory(directory);
  return withStorageTransaction(directory, transaction => listScoreDraftsInTransaction(transaction, directory, sessionId));
}
export async function listScoreDraftsInTransaction(transaction: StorageTransactionContext, directory: string, sessionId: string): Promise<ScoreDraftSummary[]> {
  requireActiveStorageTransaction(transaction, directory);
  await requireSession(directory, sessionId);
  const names = await listStoredChildren(directory, `${sessionRoot(sessionId)}/drafts`);
  const summaries: ScoreDraftSummary[] = [];
  for (const name of names) {
    const id = name.endsWith('.jsonl') ? name.slice(0, -6) : '';
    requireSafeStorageId(id, 'Score draft ID');
    summaries.push(await readDraftSummary(directory, sessionId, id));
  }
  return summaries.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id));
}

function lastViewedKey(sessionId: string) { return `${sessionRoot(sessionId)}/last-viewed`; }
async function lastViewedId(directory: string, sessionId: string) {
  const [entry] = await readInlineTexts(directory, { keys: [lastViewedKey(sessionId)] }, maximumHeaderBytes);
  return entry?.text;
}

export function resumeScoreDraft(directory: string, sessionId: string) {
  requireDirectory(directory);
  return withStorageTransaction(directory, async transaction => {
    const drafts = await listScoreDraftsInTransaction(transaction, directory, sessionId);
    const id = await lastViewedId(directory, sessionId);
    const viewed = drafts.find(draft => draft.id === id);
    const selected = viewed ?? drafts[0];
    return { drafts, draft: selected && await readDraftRecord(directory, sessionId, selected.id), resumed: !!viewed };
  });
}

export function rememberScoreDraftView(directory: string, sessionId: string, id: string, options: ScoreDraftMutation) {
  requireDirectory(directory);
  return withStorageTransaction(directory, async () => {
    await requireSession(directory, sessionId, true, options.projectKey);
    if (!await storedEntry(directory, draftKey(sessionId, id))) return;
    await writeStoredBytes(directory, lastViewedKey(sessionId), Buffer.from(id), { assertCurrent: publicationGuard(options) });
  });
}

export async function readScoreDraft(directory: string | undefined, sessionId: string, id: string): Promise<{ summary: ScoreDraftSummary; document: ScoreOwnerDocument }> {
  requireDirectory(directory);
  return withStorageTransaction(directory, async () => {
    await requireSession(directory, sessionId);
    return readDraftRecord(directory, sessionId, id);
  });
}

export function saveScoreDraftLiveBaseline(directory:string, sessionId:string, id:string, expected:ScoreOwnerDocument,
  options:ScoreDraftMutation, prepare:(tx:StorageTransactionContext)=>Promise<Companion>) {
  return withStorageTransaction(directory,async tx=>{
    const head = await readScoreDraftInTransaction(tx,directory,sessionId,id,options);
    if (!isDeepStrictEqual(head.document,expected)) throw new ScoreDraftRevisionError();
    if (head.summary.pendingPublication) throw new ScoreDraftPublicationPendingError();
    const {key,bytes} = await prepare(tx);
    await writeStoredBytes(directory,key,bytes,{assertCurrent:publicationGuard(options)});
    return head.summary;
  });
}

export async function saveScoreDraft(directory: string | undefined, sessionId: string, id: string, input: SaveScoreDraftInput): Promise<ScoreDraftSummary> {
  requireDirectory(directory);
  const key = draftKey(sessionId, id);
  const { expectedRevision, projectKey } = input;
  const document = snapshotScoreOwner(input.document);
  const added = input.addedOriginal && { id: requireSafeStorageId(input.addedOriginal.id, 'Original score file ID'), ...snapshotScoreOriginal(input.addedOriginal.file)! };
  if (added?.id === 'original') throw new ScoreDraftStorageError();
  if (!isRevision(expectedRevision)) throw new ScoreDraftStorageError('The expected score revision is invalid.');
  const current = publicationGuard(input);
  current();
  return withStorageTransaction(directory, async transaction => {
    await requireSession(directory, sessionId, true, projectKey);
    const previous = await readDraftRecord(directory, sessionId, id);
    current();
    // A matching document alone cannot prove that a separately proposed Live baseline was saved.
    if (!input.liveCapture && document.revision === previous.summary.revision && isDeepStrictEqual(document, previous.document) && expectedRevision <= document.revision) {
      if (added && !(await draftOriginalFiles(directory, previous.summary)).some(file => file.id === added.id && isDeepStrictEqual(file.metadata, added.metadata))) throw new ScoreDraftRevisionError();
      return previous.summary;
    }
    if (previous.summary.pendingPublication) throw new ScoreDraftPublicationPendingError();
    if (expectedRevision !== previous.summary.revision || document.revision <= previous.summary.revision) {
      throw new ScoreDraftRevisionError();
    }
    const base = originalKey(sessionId, id);
    let pointer = previous.summary.originalManifest;
    let manifestBytes: Buffer | undefined;
    if (added) {
      const files = await scoreOriginalFiles(directory, base, previous.summary);
      if (files.some(file => file.id === added.id)) throw new ScoreDraftRevisionError();
      files.push({ id: added.id, metadata: added.metadata });
      manifestBytes = Buffer.from(JSON.stringify(files));
      pointer = { version: 1, count: files.length, byteLength: manifestBytes.length, sha256: hash(manifestBytes) };
    }
    const summary = { ...summarize(sessionId, id, document, previous.summary.original), ...(pointer ? { originalManifest: pointer } : {}),
      ...(previous.summary.toolSource ? { toolSource: previous.summary.toolSource } : {}),
      ...(previous.summary.lastPublished ? { lastPublished: previous.summary.lastPublished } : {}) };
    await persistTransientSessionInTransaction(transaction, directory, sessionId);
    const bytes = recordBytes(summary, document);
    const target = added && scoreOriginalFileKey(originalKey(sessionId, id), added.id);
    let created = false, createdManifest = false;
    const manifestKey = pointer && scoreOriginalManifestKey(base, pointer);
    try {
      if (added && target) created = await prepareScoreOriginal(directory, target, added, input.signal, current);
      if (manifestBytes && manifestKey && pointer) {
        if (await storedEntry(directory, manifestKey)) await verifyStoredFile({ storageDirectory: directory, key: manifestKey, ...pointer, assertCurrent: current });
        else { await writeStoredBytes(directory, manifestKey, manifestBytes, { storage: 'file', createOnly: true, assertCurrent: current }); createdManifest = true; }
      }
      const companion = await input.liveCapture?.(transaction, previous.document);
      await writeStoredBytes(directory, key, bytes, { storage: 'file', assertCurrent: current, companions: Array.isArray(companion) ? companion : companion ? [companion] : [] });
    } catch (error) {
      if (!isStorageCommitOutcomeUnknownError(error)) {
        if (created && target) await removeStoredEntry(directory, target);
        if (createdManifest && manifestKey) await removeStoredEntry(directory, manifestKey);
      }
      throw error;
    }
    return summary;
  });
}

export async function readScoreOriginal(directory: string | undefined, sessionId: string, id: string, fileId = 'original'): Promise<{ metadata: ScoreOriginalMetadata; bytes: Buffer } | undefined> {
  requireDirectory(directory);
  return withStorageTransaction(directory, async () => {
    await requireSession(directory, sessionId);
    const summary = await readDraftSummary(directory, sessionId, id);
    const file = (await draftOriginalFiles(directory, summary)).find(item => item.id === fileId);
    return file ? readOriginalRecord(directory, scoreOriginalFileKey(originalKey(sessionId, id), file.id), file.metadata) : undefined;
  });
}

export async function deleteScoreDraft(directory: string | undefined, sessionId: string, id: string, options: ScoreDraftMutation = {}): Promise<boolean> {
  requireDirectory(directory);
  const key = draftKey(sessionId, id), sourceKey = originalKey(sessionId, id);
  const { projectKey } = options;
  const current = publicationGuard(options);
  return withStorageTransaction(directory, async () => {
    await requireSession(directory, sessionId, true, projectKey);
    current();
    const removed = await removeStoredEntry(directory, key, current);
    const viewRemoved = await lastViewedId(directory, sessionId) === id && await removeStoredEntry(directory, lastViewedKey(sessionId), current);
    await removeStoredTree(directory, sourceKey + '.files', current);
    const originalRemoved = await removeStoredEntry(directory, sourceKey, current);
    const liveRemoved = await removeStoredEntry(directory, `${sessionRoot(sessionId)}/live/${id}.json`, current);
    const projectRemoved = await removeStoredEntry(directory, `${sessionRoot(sessionId)}/live-project/${id}.json`, current);
    return removed || viewRemoved || originalRemoved || liveRemoved || projectRemoved;
  });
}

/** Includes retained originals from interrupted creation under the Session owner. */
export async function hasSessionScoreContent(directory: string | undefined, sessionId: string): Promise<boolean> {
  return directory !== undefined && storedTreeExists(directory, sessionRoot(sessionId));
}

export async function deleteSessionScoreDrafts(directory: string | undefined, sessionId: string): Promise<void> {
  if (!directory) return;
  const root = sessionRoot(sessionId);
  await withStorageTransaction(directory, async () => { await removeStoredTree(directory, root); });
}

export async function listSessionScoreDraftDirectoryIds(directory: string | undefined): Promise<string[]> {
  if (!directory) return [];
  const ids = await listStoredChildren(directory, SCORE_DRAFT_ROOT);
  if (ids.some(id => !isSafeStorageId(id))) throw new ScoreDraftStorageError();
  return ids;
}

function publicationGuard(options: ScoreDraftMutation): () => void {
  const { signal, assertCurrent } = options;
  return () => { throwIfAborted(signal); assertCurrent?.(); };
}
function requireDirectory(directory: string | undefined): asserts directory is string {
  if (!directory || !isAbsolute(directory)) throw new ScoreDraftStorageError('Score draft storage is unavailable.');
}
async function requireSession(directory: string, sessionId: string, writable = false, projectKey?: string): Promise<void> {
  requireSafeStorageId(sessionId, 'Session ID');
  const session = (await listSessions(directory, projectKey)).find(entry => entry.id === sessionId);
  if (!session || writable && session.archivedAt) throw new ScoreDraftStorageError('The owning Session is unavailable for score drafts.');
}
function sessionRoot(sessionId: string): string { return `${SCORE_DRAFT_ROOT}/${requireSafeStorageId(sessionId, 'Session ID')}`; }
function draftKey(sessionId: string, id: string): string { return `${sessionRoot(sessionId)}/drafts/${requireSafeStorageId(id, 'Score draft ID')}.jsonl`; }
function originalKey(sessionId: string, id: string): string { return `${sessionRoot(sessionId)}/originals/${requireSafeStorageId(id, 'Score draft ID')}.bin`; }
function hash(bytes: Uint8Array): string { return createHash('sha256').update(bytes).digest('hex'); }
function isRevision(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0; }
function isText(value: unknown, maximumBytes: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && Buffer.byteLength(value) <= maximumBytes && !/[\u0000-\u001f\u007f]/u.test(value);
}
export function isScoreOriginalMetadata(value: unknown): value is ScoreOriginalMetadata {
  return isPlainJsonObject(value) && hasExactKeys(value, ['name', 'mediaType', 'sha256', 'byteLength']) &&
    isText(value.name, 1024) && isText(value.mediaType, 256) && typeof value.sha256 === 'string' && /^[0-9a-f]{64}$/u.test(value.sha256) &&
    typeof value.byteLength === 'number' && Number.isSafeInteger(value.byteLength) && value.byteLength > 0;
}
export function snapshotScoreOriginal(value: CreateScoreDraftInput['original']): { metadata: ScoreOriginalMetadata; bytes: Buffer } | undefined {
  if (value === undefined) return undefined;
  if (!isUint8Array(value.bytes)) throw new ScoreDraftStorageError('The original score file is invalid.');
  const bytes = Buffer.from(value.bytes);
  const metadata = { name: value.name, mediaType: value.mediaType, sha256: hash(bytes), byteLength: bytes.length };
  if (!isScoreOriginalMetadata(metadata)) throw new ScoreDraftStorageError('The original score file is invalid.');
  return { metadata, bytes };
}
// Linked writeback re-reads the same immutable score for each receipt. Reuse only the fully validated body.
let lastVerifiedProject: { digest: string; title: string } | undefined;
function draftTitle(document: ScoreOwnerDocument, body?: Buffer): string {
  const digest = document.version === 3 ? hash(body ?? Buffer.from(JSON.stringify(document))) : undefined;
  if (digest && lastVerifiedProject?.digest === digest) return lastVerifiedProject.title;
  const title = scoreSummaryTitle(scoreOwnerStructure(document).title);
  if (digest) lastVerifiedProject = { digest, title };
  return title;
}
function summarize(sessionId: string, id: string, document: ScoreOwnerDocument, original?: ScoreOriginalMetadata): ScoreDraftSummary {
  return { id, sessionId, title: draftTitle(document), revision: document.revision, updatedAt: new Date().toISOString(), ...(original ? { original } : {}) };
}
function parseSummary(value: unknown, sessionId: string, id: string): ScoreDraftSummary {
  if (!isPlainJsonObject(value) || !hasExactKeys(value, ['id', 'sessionId', 'title', 'revision', 'updatedAt', ...['original', 'originalManifest', 'lastPublished', 'pendingPublication', 'toolSource'].filter(key => Object.hasOwn(value, key))]) ||
      value.id !== id || value.sessionId !== sessionId || typeof value.title !== 'string' || Buffer.byteLength(value.title) > 1024 || /[\u0000-\u001f\u007f]/u.test(value.title) || !isRevision(value.revision) ||
      typeof value.updatedAt !== 'string' || !Number.isFinite(Date.parse(value.updatedAt)) || value.original !== undefined && !isScoreOriginalMetadata(value.original) ||
      value.originalManifest !== undefined && !isScoreOriginalManifestRef(value.originalManifest) ||
      value.toolSource !== undefined && !isScoreDraftToolSource(value.toolSource) ||
      value.lastPublished !== undefined && !isPublished(value.lastPublished) ||
      value.pendingPublication !== undefined && (!isPending(value.pendingPublication) || value.pendingPublication.documentRevision !== value.revision)) {
    throw new ScoreDraftStorageError();
  }
  return value as unknown as ScoreDraftSummary;
}
function parseJson(bytes: Buffer): unknown {
  try { return JSON.parse(bytes.toString('utf8')); } catch { throw new ScoreDraftStorageError(); }
}
function splitRecord(bytes: Buffer): number {
  const split = bytes.indexOf(10);
  if (split < 1 || split >= maximumHeaderBytes) throw new ScoreDraftStorageError();
  return split;
}
function recordBytes(summary: ScoreDraftSummary, document: ScoreOwnerDocument): Buffer {
  const prefix = Buffer.from(JSON.stringify(summary) + '\n');
  if (prefix.length > maximumHeaderBytes) throw new ScoreDraftStorageError();
  return Buffer.concat([prefix, Buffer.from(JSON.stringify(document))]);
}
async function readDraftRecord(directory: string, sessionId: string, id: string): Promise<{ summary: ScoreDraftSummary; document: ScoreOwnerDocument }> {
  const key = draftKey(sessionId, id);
  if (!await storedEntry(directory, key)) throw new ScoreDraftStorageError();
  const bytes = await readStoredBytes(directory, key);
  const split = splitRecord(bytes);
  const summary = parseSummary(parseJson(bytes.subarray(0, split)), sessionId, id);
  const body = bytes.subarray(split + 1);
  const document = snapshotScoreOwner(parseJson(body));
  if (summary.revision !== document.revision ||
      summary.title !== draftTitle(document, body)) throw new ScoreDraftStorageError();
  if (summary.pendingPublication && (summary.pendingPublication.sha256 !== hash(body) || !body.equals(Buffer.from(JSON.stringify(document))))) throw new ScoreDraftStorageError();
  return { summary, document };
}
async function readDraftSummary(directory: string, sessionId: string, id: string): Promise<ScoreDraftSummary> {
  const reader = await openStoredRangeReader(directory, draftKey(sessionId, id));
  try {
    const bytes = await reader.readRange(0, maximumHeaderBytes);
    const split = splitRecord(bytes);
    if (split + 1 >= reader.entry.byteLength) throw new ScoreDraftStorageError();
    return parseSummary(parseJson(bytes.subarray(0, split)), sessionId, id);
  } finally { await reader.close(); }
}
async function readOriginalRecord(directory: string, key: string, metadata: ScoreOriginalMetadata): Promise<{ metadata: ScoreOriginalMetadata; bytes: Buffer }> {
  await requireScoreDraftOriginalEntry(directory, key, metadata);
  return { metadata: { ...metadata }, bytes: await readStoredBytes(directory, key) };
}
async function requireScoreDraftOriginalEntry(directory: string, key: string, metadata: ScoreOriginalMetadata) {
  if (!matchesMaterialContent(await storedEntry(directory, key), metadata)) {
    throw new ScoreDraftStorageError('The original score file is unavailable or has different content.');
  }
}

function isPublished(value: unknown): value is ScoreDraftPublishedVersion {
  return isPlainJsonObject(value) && hasExactKeys(value, ['id', 'version', 'documentRevision', 'sha256']) &&
    isSafeStorageId(value.id) && isArtifactVersion(value.version, value.id) && isRevision(value.documentRevision) &&
    typeof value.sha256 === 'string' && /^[0-9a-f]{64}$/u.test(value.sha256);
}
function isPending(value: unknown): value is ScoreDraftPendingPublication {
  return isPlainJsonObject(value) && hasExactKeys(value, ['id', 'documentRevision', 'sha256', 'label', 'createdAt', ...(Object.hasOwn(value, 'base') ? ['base'] : [])]) &&
    isSafeStorageId(value.id) && isRevision(value.documentRevision) && typeof value.sha256 === 'string' && /^[0-9a-f]{64}$/u.test(value.sha256) &&
    isArtifactLabel(value.label) && typeof value.createdAt === 'string' && Number.isFinite(Date.parse(value.createdAt)) &&
    (value.base === undefined || isPlainJsonObject(value.base) && hasExactKeys(value.base, ['id', 'version']) &&
      isSafeStorageId(value.base.id) && isArtifactVersion(value.base.version, value.base.id));
}

/** Publication owns lineage changes while this module owns the saved draft record. */
export async function readScoreDraftInTransaction(transaction: StorageTransactionContext, directory: string, sessionId: string,
  id: string, options: ScoreDraftMutation = {}) {
  requireActiveStorageTransaction(transaction, directory);
  await requireSession(directory, sessionId, true, options.projectKey);
  publicationGuard(options)();
  return readDraftRecord(directory, sessionId, id);
}
export async function updateScoreDraftPublication(transaction: StorageTransactionContext, directory: string,
  previous: { summary: ScoreDraftSummary; document: ScoreOwnerDocument },
  lineage: { lastPublished?: ScoreDraftPublishedVersion; pendingPublication?: ScoreDraftPendingPublication }, options: ScoreDraftMutation) {
  requireActiveStorageTransaction(transaction, directory);
  const { sessionId, id } = previous.summary;
  const actual = await readScoreDraftInTransaction(transaction, directory, sessionId, id, options);
  if (!isDeepStrictEqual(actual.summary, previous.summary)) throw new ScoreDraftRevisionError();
  const { lastPublished: _last, pendingPublication: _pending, ...base } = actual.summary;
  const summary = parseSummary({ ...base, ...lineage }, sessionId, id);
  if (summary.pendingPublication && summary.pendingPublication.sha256 !== serializeScoreDocument(actual.document).sha256) throw new ScoreDraftStorageError();
  await writeStoredBytes(directory, draftKey(sessionId, id), recordBytes(summary, actual.document), { storage: 'file', assertCurrent: publicationGuard(options) });
  return { summary, document: actual.document };
}
/** Derive a content reference from the owner read by the draft storage path. */
export async function scoreDraftOriginalReference(directory: string, summary: ScoreDraftSummary) {
  if (!summary.original) return undefined;
  const key = originalKey(summary.sessionId, summary.id);
  await requireScoreDraftOriginalEntry(directory, key, summary.original);
  return { key, metadata: summary.original };
}

export async function verifyScoreDraftOriginal(directory: string, summary: ScoreDraftSummary, options: ScoreDraftMutation) {
  const origin = draftOriginalOrigin(summary);
  for (const original of await scoreOriginalReferences(directory, origin.base, summary)) {
    await requireScoreDraftOriginalEntry(directory, original.key, original.metadata);
    await verifyStoredFile({ storageDirectory: directory, key: original.key, ...original.metadata,
      ...(options.signal ? { signal: options.signal } : {}), assertCurrent: publicationGuard(options) });
  }
}

export async function prepareScoreOriginal(directory: string, key: string, original: ScoreOriginalSource, signal: AbortSignal | undefined,
  current: () => void): Promise<boolean> {
  const { metadata } = original;
  if ('key' in original) return retainMaterialReference(directory, original.key, key, metadata, signal, current, current);
  if (await storedEntry(directory, key)) {
    await verifyStoredFile({ storageDirectory: directory, key, ...metadata, ...(signal ? { signal } : {}), assertCurrent: current });
    return false;
  }
  await writeStoredBytes(directory, key, original.bytes, { storage: 'file', createOnly: true, assertCurrent: current });
  return true;
}

function isScoreDraftToolSource(value: unknown): value is ScoreDraftToolSource {
  if (!isPlainJsonObject(value) || !hasExactKeys(value, ['version', 'toolGroupId', 'toolArtifactId', 'source', 'copyNumber']) ||
      value.version !== 1 || !isSafeStorageId(value.toolGroupId) || !isSafeStorageId(value.toolArtifactId) ||
      !Number.isSafeInteger(value.copyNumber) || (value.copyNumber as number) < 1 || !isPlainJsonObject(value.source)) return false;
  return value.source.kind === 'midi-input' ? hasExactKeys(value.source, ['kind', 'artifactRef']) && isSafeStorageId(value.source.artifactRef)
    : value.source.kind === 'midi-result' && hasExactKeys(value.source, ['kind', 'resultId']) && isSafeStorageId(value.source.resultId);
}

/** Resolve and allocate capture copies under the existing storage serialization boundary. */
export async function openToolMidiScoreDraft(directory: string, sessionId: string, input: ScoreDraftMutation & {
  toolGroupId: string; toolArtifactId: string; source: ToolMidiScoreSource;
  capture?: Pick<CreateScoreDraftInput, 'id' | 'document' | 'original'>; fresh?: boolean;
}) {
  return withStorageTransaction(directory, async transaction => {
    await requireSession(directory, sessionId, true, input.projectKey); publicationGuard(input)();
    const drafts = await listScoreDraftsInTransaction(transaction, directory, sessionId);
    const matches = drafts.filter(draft => draft.toolSource?.toolGroupId === input.toolGroupId && isDeepStrictEqual(draft.toolSource.source, input.source));
    const reserved = input.capture && drafts.find(draft => draft.id === input.capture!.id);
    if (reserved) {
      if (!matches.includes(reserved) || reserved.toolSource!.toolArtifactId !== input.toolArtifactId ||
          !isDeepStrictEqual(reserved.original, snapshotScoreOriginal(input.capture!.original)?.metadata)) throw new ScoreDraftStorageError();
      return readScoreDraftInTransaction(transaction, directory, sessionId, reserved.id, input);
    }
    const latest = matches.sort((a, b) => b.toolSource!.copyNumber - a.toolSource!.copyNumber)[0];
    if (!input.fresh && latest) return readScoreDraftInTransaction(transaction, directory, sessionId, latest.id, input);
    if (!input.capture) return undefined;
    const toolSource: ScoreDraftToolSource = { version: 1, toolGroupId: input.toolGroupId, toolArtifactId: input.toolArtifactId,
      source: input.source, copyNumber: (latest?.toolSource!.copyNumber ?? 0) + 1 };
    const { original: source, ...capture } = input.capture;
    const original = snapshotScoreOriginal(source);
    const summary = await createScoreDraftInTransaction(transaction, directory, sessionId, { ...capture, toolSource, ...(original ? { original } : {}),
      ...(input.projectKey ? { projectKey: input.projectKey } : {}), ...(input.signal ? { signal: input.signal } : {}),
      ...(input.assertCurrent ? { assertCurrent: input.assertCurrent } : {}) });
    return { summary, document: snapshotScoreOwner(input.capture.document) };
  });
}
