import { matchesLegacyLeafTitle, scoreSummaryTitle, serializeScoreDocument } from './score-content.js';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { allocateArtifactVersion, isArtifactLabel, isArtifactVersion, type ArtifactVersion } from '../agent/artifact-contracts.js';
import { isMcpToolActor, type ToolActor } from '../agent/tool-actor.js';
import { cloneJsonValue } from '../model/json-clone.js';
import { throwIfAborted } from '../runtime/host.js';
import { snapshotScoreOwner, scoreOwnerStructure, type ScoreOwnerDocument } from '../score/project.js';
import { hasExactKeys } from '../tools/contracts.js';
import { isPlainJsonObject } from '../tools/parameters.js';
import { deletedArtifactVersions, isSessionArtifactDeleted, libraryArtifactCopyId } from './artifact-deletions.js';
import { verifyStoredFile } from './file-export.js';
import { createStorageId, isSafeStorageId, requireSafeStorageId } from './id.js';
import { isLibraryImportSource, materialIdentity, matchesMaterialContent, publishMaterialOwner, retainMaterialReference, type LibraryImportSource } from './material-reference.js';
import { isStorageCommitOutcomeUnknownError, requireActiveStorageTransaction, withStorageTransaction, type StorageTransactionContext } from './persistence.js';
import {
  createScoreDraftInTransaction, isScoreOriginalMetadata, listScoreDraftsInTransaction, readScoreDraftInTransaction,
  draftOriginalOrigin, scoreManifestTransfers, isScoreOriginalManifestRef, scoreOriginalFiles, scoreOriginalReferences, type RetainedScoreManifest, type ScoreOriginalManifestRef, prepareScoreOriginal, scoreDraftOriginalReference, ScoreDraftRevisionError, snapshotScoreOriginal, updateScoreDraftPublication, verifyScoreDraftOriginal,
  type CreateScoreDraftInput, type ScoreDraftMutation, type ScoreDraftPendingPublication, type ScoreDraftPublishedVersion,
  type ScoreDraftSummary, type ScoreOriginalMetadata, type ScoreOriginalSource,
} from './score-drafts.js';
import { listSessions, persistTransientSessionInTransaction } from './sessions.js';
import { listStoredChildren, readStoredBytes, removeStoredEntry, removeStoredTree, storedEntry, storedTreeExists, writeStoredBytes } from './sqlite.js';

export const SCORE_ARTIFACT_ROOT = 'live-smith-score-artifacts';
export interface ScoreArtifactSummary {
  title: string;
  partCount: number;
  measureCount: number;
  noteCount: number;
  documentRevision: number;
  original?: ScoreOriginalMetadata;
  originalManifest?: ScoreOriginalManifestRef;
}
export type ScoreArtifactSource = ToolActor | LibraryImportSource | { kind: 'editor' };
export interface ScoreArtifact extends ScoreArtifactSummary {
  id: string;
  sessionId: string;
  label: string;
  createdAt: string;
  version: ArtifactVersion;
  byteLength: number;
  sha256: string;
  source: ScoreArtifactSource;
}
export interface SaveScoreArtifactInput extends ScoreDraftMutation {
  id?: string;
  document: ScoreOwnerDocument;
  label: string;
  source: ScoreArtifactSource;
  revisionOf?: string;
  original?: CreateScoreDraftInput['original'];
}
type SaveScoreArtifactRevisionInput = Omit<SaveScoreArtifactInput, 'original' | 'revisionOf'> & {
  revisionOf: ScoreArtifact;
  original?: never;
};
export class ScoreArtifactStorageError extends Error {
  constructor(message = 'Saved score artifact data is unavailable or invalid.') { super(message); this.name = 'ScoreArtifactStorageError'; }
}
export function scoreArtifactSummary(artifact: ScoreArtifact): ScoreArtifactSummary {
  const { title, partCount, measureCount, noteCount, documentRevision, original, originalManifest } = artifact;
  return { title, partCount, measureCount, noteCount, documentRevision, ...(original ? { original: { ...original } } : {}), ...(originalManifest ? { originalManifest: { ...originalManifest } } : {}) };
}
function summary(document: ScoreOwnerDocument): ScoreArtifactSummary {
  const { title, parts, noteCount } = scoreOwnerStructure(document);
  return { title: scoreSummaryTitle(title),
    partCount: parts.length, measureCount: Math.max(0, ...parts.map(part => part.measures.length)), noteCount, documentRevision: document.revision };
}
function digest(bytes: Uint8Array): string { return createHash('sha256').update(bytes).digest('hex'); }
function guard(options: ScoreDraftMutation): () => void { return () => { throwIfAborted(options.signal); options.assertCurrent?.(); }; }
function requireDirectory(directory: string | undefined): asserts directory is string {
  if (!directory || !isAbsolute(directory)) throw new ScoreArtifactStorageError('Score artifact storage is unavailable.');
}
async function requireSession(directory: string, sessionId: string, writable = false, projectKey?: string) {
  requireSafeStorageId(sessionId, 'Session ID');
  if (!(await listSessions(directory, projectKey)).some(session => session.id === sessionId && (!writable || !session.archivedAt))) {
    throw new ScoreArtifactStorageError('The owning Session is unavailable for score artifacts.');
  }
}
function root(sessionId: string) { return `${SCORE_ARTIFACT_ROOT}/${requireSafeStorageId(sessionId, 'Session ID')}`; }
function keys(sessionId: string, id: string) {
  requireSafeStorageId(id, 'Score artifact ID'); const base = root(sessionId);
  return { metadata: `${base}/versions/${id}.json`, document: `${base}/documents/${id}.json`, original: `${base}/originals/${id}.bin` };
}
function validSource(value: unknown): value is ScoreArtifactSource {
  return isLibraryImportSource(value) || isMcpToolActor(value) || isPlainJsonObject(value) &&
    (hasExactKeys(value, ['kind']) && value.kind === 'editor' || hasExactKeys(value, ['kind', 'profileId', 'model']) && value.kind === 'model' &&
      isSafeStorageId(value.profileId) && typeof value.model === 'string' && value.model.trim().length > 0 && Buffer.byteLength(value.model) <= 1024 && !/[\u0000-\u001f\u007f]/u.test(value.model));
}
export function isScoreArtifact(value: unknown): value is ScoreArtifact {
  if (!isPlainJsonObject(value) || !hasExactKeys(value, ['id', 'sessionId', 'label', 'createdAt', 'version', 'byteLength', 'sha256', 'source',
    'title', 'partCount', 'measureCount', 'noteCount', 'documentRevision', ...(Object.hasOwn(value, 'original') ? ['original'] : []), ...(Object.hasOwn(value, 'originalManifest') ? ['originalManifest'] : [])])) return false;
  return isSafeStorageId(value.id) && isSafeStorageId(value.sessionId) && isArtifactLabel(value.label) &&
    typeof value.createdAt === 'string' && Number.isFinite(Date.parse(value.createdAt)) && isArtifactVersion(value.version, value.id) &&
    typeof value.byteLength === 'number' && Number.isSafeInteger(value.byteLength) && value.byteLength > 0 &&
    typeof value.sha256 === 'string' && /^[0-9a-f]{64}$/u.test(value.sha256) && validSource(value.source) &&
    typeof value.title === 'string' && Buffer.byteLength(value.title) <= 1024 && !/[\u0000-\u001f\u007f]/u.test(value.title) &&
    ['partCount', 'measureCount', 'noteCount', 'documentRevision'].every(key => Number.isSafeInteger(value[key]) && Number(value[key]) >= 0) &&
    (value.original === undefined || isScoreOriginalMetadata(value.original)) && (value.originalManifest === undefined || isScoreOriginalManifestRef(value.originalManifest));
}
async function metadata(directory: string, sessionId: string, id: string): Promise<ScoreArtifact | undefined> {
  if (await isSessionArtifactDeleted(directory, sessionId, { kind: 'score', id })) return undefined;
  const key = keys(sessionId, id).metadata, entry = await storedEntry(directory, key);
  if (!entry) return undefined;
  if (entry.byteLength > 8 * 1024) throw new ScoreArtifactStorageError();
  let value: unknown;
  try { value = JSON.parse((await readStoredBytes(directory, key)).toString('utf8')); } catch { throw new ScoreArtifactStorageError(); }
  if (!isScoreArtifact(value) || value.id !== id || value.sessionId !== sessionId) throw new ScoreArtifactStorageError();
  return value;
}
async function requiredMetadata(directory: string, sessionId: string, id: string) {
  const artifact = await metadata(directory, sessionId, id);
  if (!artifact) throw new ScoreArtifactStorageError();
  return artifact;
}
async function requireScoreArtifactEntry(directory: string, key: string, identity: { byteLength: number; sha256: string }) {
  if (!matchesMaterialContent(await storedEntry(directory, key), identity)) throw new ScoreArtifactStorageError();
}
async function verifiedBytes(directory: string, key: string, identity: { byteLength: number; sha256: string }, signal?: AbortSignal) {
  throwIfAborted(signal);
  await requireScoreArtifactEntry(directory, key, identity);
  const bytes = await readStoredBytes(directory, key);
  if (bytes.length !== identity.byteLength || digest(bytes) !== identity.sha256) throw new ScoreArtifactStorageError();
  throwIfAborted(signal); return bytes;
}
export async function listScoreArtifactRecords(directory: string | undefined, sessionId: string): Promise<ScoreArtifact[]> {
  if (!directory) return [];
  requireDirectory(directory); await requireSession(directory, sessionId);
  const artifacts: ScoreArtifact[] = [];
  for (const name of await listStoredChildren(directory, `${root(sessionId)}/versions`)) {
    const id = name.endsWith('.json') ? name.slice(0, -5) : '';
    const artifact = await metadata(directory, sessionId, id);
    if (artifact) artifacts.push(artifact);
  }
  return artifacts.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}
export async function listScoreArtifacts(directory: string | undefined, sessionId: string): Promise<{ artifacts: ScoreArtifact[]; unavailableCount: number }> {
  const records = await listScoreArtifactRecords(directory, sessionId), artifacts: ScoreArtifact[] = [];
  for (const artifact of records) {
    const path = keys(sessionId, artifact.id);
    if (matchesMaterialContent(await storedEntry(directory!, path.document), artifact) &&
        (!artifact.original || matchesMaterialContent(await storedEntry(directory!, path.original), artifact.original))) artifacts.push(artifact);
  }
  return { artifacts, unavailableCount: records.length - artifacts.length };
}
async function readRetainedScoreDocument(directory: string, key: string, artifact: ScoreArtifact, signal?: AbortSignal) {
  if (!isScoreArtifact(artifact)) throw new ScoreArtifactStorageError();
  const bytes = await verifiedBytes(directory, key, artifact, signal);
  let parsed: unknown;
  try { parsed = JSON.parse(bytes.toString('utf8')); } catch { throw new ScoreArtifactStorageError(); }
  const document = snapshotScoreOwner(parsed);
  const { original: _original, originalManifest: _manifest, ...expected } = scoreArtifactSummary(artifact);
  const actual = summary(document);
  if (actual.title !== expected.title && matchesLegacyLeafTitle(document, expected.title)) actual.title = expected.title;
  if (!isDeepStrictEqual(actual, expected)) throw new ScoreArtifactStorageError();
  return document;
}
export async function readRetainedScoreMaterial(directory: string, paths: { document: string; original: string }, artifact: ScoreArtifact, signal?: AbortSignal) {
  const document = await readRetainedScoreDocument(directory, paths.document, artifact, signal);
  const files = await scoreOriginalReferences(directory, paths.original, artifact);
  for (const file of files) {
    await requireScoreArtifactEntry(directory, file.key, file.metadata);
    await verifyStoredFile({ storageDirectory: directory, key: file.key, ...file.metadata, ...(signal ? { signal } : {}) });
  }
  return { artifact, document, ...(artifact.originalManifest ? { originals: files.map(({ id, metadata }) => ({ id, metadata })) } : {}) };
}
export async function readScoreArtifact(directory: string | undefined, sessionId: string, id: string, signal?: AbortSignal) {
  requireDirectory(directory); await requireSession(directory, sessionId);
  return readRetainedScoreMaterial(directory, keys(sessionId, id), await requiredMetadata(directory, sessionId, id), signal);
}
export async function listScoreArtifactOriginalFiles(directory: string, sessionId: string, id: string) {
  await requireSession(directory, sessionId);
  return scoreOriginalFiles(directory, keys(sessionId, id).original, await requiredMetadata(directory, sessionId, id));
}
export async function readScoreArtifactOriginal(directory: string | undefined, sessionId: string, id: string, signal?: AbortSignal, fileId = 'original') {
  requireDirectory(directory); await requireSession(directory, sessionId);
  const artifact = await requiredMetadata(directory, sessionId, id);
  const file = (await scoreOriginalReferences(directory, keys(sessionId, id).original, artifact)).find(ref => ref.id === fileId);
  return file ? { metadata: file.metadata, bytes: await verifiedBytes(directory, file.key, file.metadata, signal) } : undefined;
}
export async function saveScoreArtifact(directory: string | undefined, sessionId: string,
  input: SaveScoreArtifactInput | SaveScoreArtifactRevisionInput): Promise<ScoreArtifact> {
  requireDirectory(directory);
  const { original: source, revisionOf, ...fields } = input;
  if (revisionOf !== undefined && typeof revisionOf !== 'string' &&
      (!isScoreArtifact(revisionOf) || revisionOf.sessionId !== sessionId || source !== undefined)) throw new ScoreArtifactStorageError();
  const snapshot = serializeScoreDocument(fields.document), original = snapshotScoreOriginal(source);
  const savedInput = { ...fields, document: snapshot.document, source: structuredSource(fields.source),
    ...(revisionOf !== undefined ? { revisionOf: cloneJsonValue(revisionOf) } : {}), ...(original ? { original } : {}) };
  return withStorageTransaction(directory, transaction => publishInTransaction(transaction, directory, sessionId, savedInput));
}
function structuredSource(source: ScoreArtifactSource): ScoreArtifactSource {
  if (!validSource(source)) throw new ScoreArtifactStorageError();
  return JSON.parse(JSON.stringify(source)) as ScoreArtifactSource;
}
async function publishInTransaction(transaction: StorageTransactionContext, directory: string, sessionId: string,
  input: Omit<SaveScoreArtifactInput, 'original' | 'revisionOf'> & { original?: ScoreOriginalSource; manifestSource?: RetainedScoreManifest; revisionOf?: string | ScoreArtifact },
  reservation?: { createdAt: string; base?: ScoreDraftPendingPublication['base'] }): Promise<ScoreArtifact> {
  requireActiveStorageTransaction(transaction, directory);
  await requireSession(directory, sessionId, true, input.projectKey);
  const current = guard(input); current();
  if (!isArtifactLabel(input.label) || !validSource(input.source)) throw new ScoreArtifactStorageError();
  const id = input.id ?? createStorageId('score'), snapshot = serializeScoreDocument(input.document);
  const inheritedBase = typeof input.revisionOf === 'object' ? input.revisionOf : undefined;
  const revisionOf = typeof input.revisionOf === 'string' ? input.revisionOf : inheritedBase?.id;
  let original = input.original, manifestSource = input.manifestSource;
  const path = keys(sessionId, id);
  if (await isSessionArtifactDeleted(directory, sessionId, { kind: 'score', id })) throw new ScoreArtifactStorageError('This score version was deleted.');
  const previous = await metadata(directory, sessionId, id);
  if (previous) {
    if (previous.sha256 !== snapshot.sha256 || previous.byteLength !== snapshot.byteLength || previous.label !== input.label ||
        !isDeepStrictEqual(previous.originalManifest, manifestSource?.owner.originalManifest ?? inheritedBase?.originalManifest) || !isDeepStrictEqual(previous.source, input.source) || !isDeepStrictEqual(previous.original, original?.metadata ?? inheritedBase?.original) ||
        previous.version.derivedFromId !== revisionOf || reservation && (previous.createdAt !== reservation.createdAt || !compatibleBase(previous.version, reservation.base, id))) {
      throw new ScoreArtifactStorageError('This score artifact ID already has a different saved snapshot.');
    }
    await readRetainedScoreMaterial(directory, path, previous, input.signal); current(); return previous;
  }
  if (reservation?.base) await validateBase(directory, sessionId, reservation.base);
  else if (inheritedBase) {
    const base = await requiredMetadata(directory, sessionId, inheritedBase.id);
    if (!isDeepStrictEqual(base, inheritedBase)) throw new ScoreArtifactStorageError('The source score version changed before publication.');
    const source = keys(sessionId, base.id);
    await readRetainedScoreDocument(directory, source.document, base, input.signal);
    if (base.originalManifest) manifestSource = { base: source.original, owner: base };
    if (base.original) {
      await requireScoreArtifactEntry(directory, source.original, base.original);
      original = { key: source.original, metadata: base.original };
    }
  } else if (revisionOf) await readScoreArtifact(directory, sessionId, revisionOf, input.signal);
  const records = [...await listScoreArtifactRecords(directory, sessionId), ...await deletedArtifactVersions(directory, sessionId, 'score')];
  const artifact: ScoreArtifact = { id, sessionId, label: input.label, source: structuredSource(input.source),
    createdAt: reservation?.createdAt ?? new Date().toISOString(), version: allocateArtifactVersion(id, records, { ...(revisionOf ? { revisionOf } : {}) }),
    ...summary(snapshot.document), ...(manifestSource?.owner.originalManifest ? { originalManifest: manifestSource.owner.originalManifest } : {}), byteLength: snapshot.byteLength, sha256: snapshot.sha256, ...(original ? { original: original.metadata } : {}) };
  await persistTransientSessionInTransaction(transaction, directory, sessionId);
  await publishMaterialOwner(directory, path.metadata, artifact, async () => {
    if (await storedEntry(directory, path.document)) {
      await verifyStoredFile({ storageDirectory: directory, key: path.document, byteLength: snapshot.byteLength, sha256: snapshot.sha256,
        ...(input.signal ? { signal: input.signal } : {}), assertCurrent: current });
    } else await writeStoredBytes(directory, path.document, snapshot.bytes, { storage: 'file', createOnly: true, assertCurrent: current });
    if (manifestSource) await retainScoreManifest(directory, manifestSource, path.original, input.signal, current);
    if (original) await prepareScoreOriginal(directory, path.original, original, input.signal, current);
    else if (await storedEntry(directory, path.original)) throw new ScoreArtifactStorageError('The reserved score owns a different original file.');
    current();
  }, () => removeScoreArtifactFiles(transaction, directory, sessionId, id), current);
  return artifact;
}
function lineage(artifact: ScoreArtifact): ScoreDraftPublishedVersion {
  return { id: artifact.id, version: artifact.version, documentRevision: artifact.documentRevision, sha256: artifact.sha256 };
}
function compatibleBase(version: ArtifactVersion, base: ScoreDraftPendingPublication['base'], id: string) {
  return base ? version.groupId === base.version.groupId && version.derivedFromId === base.id && version.number > base.version.number :
    version.groupId === id && version.number === 1 && version.derivedFromId === undefined;
}
async function validateBase(directory: string, sessionId: string, base: { id: string; version: ArtifactVersion }) {
  const saved = await metadata(directory, sessionId, base.id) ?? (await deletedArtifactVersions(directory, sessionId, 'score')).find(entry => entry.id === base.id);
  if (!saved || !isDeepStrictEqual(saved.version, base.version)) throw new ScoreArtifactStorageError('The saved score publication lineage is unavailable.');
}
export type ScoreDraftPublicationResult = { status: 'published' | 'deleted' | 'not-published'; summary: ScoreDraftSummary; artifact?: ScoreArtifact };
export async function reconcileScoreDraftPublication(directory: string | undefined, sessionId: string, draftId: string,
  options: ScoreDraftMutation = {}): Promise<ScoreDraftPublicationResult> {
  requireDirectory(directory);
  return withStorageTransaction(directory, transaction => reconcileInTransaction(transaction, directory, sessionId, draftId, options));
}
async function reconcileInTransaction(transaction: StorageTransactionContext, directory: string, sessionId: string, draftId: string,
  options: ScoreDraftMutation): Promise<ScoreDraftPublicationResult> {
  const draft = await readScoreDraftInTransaction(transaction, directory, sessionId, draftId, options);
  const pending = draft.summary.pendingPublication;
  if (!pending) {
    const last = draft.summary.lastPublished;
    if (!last) return { status: 'not-published', summary: draft.summary };
    await validateBase(directory, sessionId, last);
    const artifact = await metadata(directory, sessionId, last.id);
    if (!artifact) return { status: 'deleted', summary: draft.summary };
    if (artifact.sha256 !== last.sha256 || artifact.documentRevision !== last.documentRevision) throw new ScoreArtifactStorageError();
    await readRetainedScoreMaterial(directory, keys(sessionId, last.id), artifact, options.signal);
    return { status: 'published', summary: draft.summary, artifact };
  }
  if (pending.base) await validateBase(directory, sessionId, pending.base);
  const artifact = await metadata(directory, sessionId, pending.id);
  let published: ScoreDraftPublishedVersion | undefined, status: ScoreDraftPublicationResult['status'];
  if (artifact) {
    if (artifact.sha256 !== pending.sha256 || artifact.documentRevision !== pending.documentRevision || artifact.label !== pending.label ||
        artifact.createdAt !== pending.createdAt || !isDeepStrictEqual(artifact.source, { kind: 'editor' }) ||
        !isDeepStrictEqual(artifact.originalManifest, draft.summary.originalManifest) || !isDeepStrictEqual(artifact.original, draft.summary.original) || !compatibleBase(artifact.version, pending.base, pending.id)) throw new ScoreArtifactStorageError();
    await readRetainedScoreMaterial(directory, keys(sessionId, pending.id), artifact, options.signal);
    published = lineage(artifact); status = 'published';
  } else {
    const deleted = (await deletedArtifactVersions(directory, sessionId, 'score')).find(entry => entry.id === pending.id);
    if (deleted) {
      if (!compatibleBase(deleted.version, pending.base, pending.id)) throw new ScoreArtifactStorageError();
      published = { id: pending.id, version: deleted.version, documentRevision: pending.documentRevision, sha256: pending.sha256 }; status = 'deleted';
    } else status = 'not-published';
    guard(options)(); await removeScoreArtifactFiles(transaction, directory, sessionId, pending.id);
  }
  const lastPublished = published ?? draft.summary.lastPublished;
  const updated = await updateScoreDraftPublication(transaction, directory, draft, { ...(lastPublished ? { lastPublished } : {}) }, options);
  return { status, summary: updated.summary, ...(artifact ? { artifact } : {}) };
}
export async function publishScoreDraftVersion(directory: string | undefined, sessionId: string, draftId: string,
  options: ScoreDraftMutation & { expectedRevision: number; label: string }): Promise<ScoreArtifact> {
  requireDirectory(directory);
  if (!isArtifactLabel(options.label)) throw new ScoreArtifactStorageError();
  return withStorageTransaction(directory, async transaction => {
    await reconcileInTransaction(transaction, directory, sessionId, draftId, options);
    let draft = await readScoreDraftInTransaction(transaction, directory, sessionId, draftId, options);
    if (draft.summary.revision !== options.expectedRevision) throw new ScoreDraftRevisionError();
    const snapshot = serializeScoreDocument(draft.document), last = draft.summary.lastPublished;
    if (last) {
      await validateBase(directory, sessionId, last);
      const existing = await metadata(directory, sessionId, last.id);
      if (existing && last.documentRevision === snapshot.document.revision) {
        const retained = await readRetainedScoreMaterial(directory, keys(sessionId, last.id), existing, options.signal);
        // Compare admitted documents while immutable bytes retain their original content identity.
        if (isDeepStrictEqual(retained.document, snapshot.document) && isDeepStrictEqual(draft.summary.original, existing.original) && isDeepStrictEqual(draft.summary.originalManifest, existing.originalManifest)) {
          await verifyScoreDraftOriginal(directory, draft.summary, options);
          guard(options)(); return existing;
        }
      }
    }
    const pending: ScoreDraftPendingPublication = { id: createStorageId('score'), label: options.label, createdAt: new Date().toISOString(),
      documentRevision: snapshot.document.revision, sha256: snapshot.sha256, ...(last ? { base: { id: last.id, version: last.version } } : {}) };
    draft = await updateScoreDraftPublication(transaction, directory, draft, { ...(last ? { lastPublished: last } : {}), pendingPublication: pending }, options);
    try {
      const original = await scoreDraftOriginalReference(directory, draft.summary);
      const artifact = await publishInTransaction(transaction, directory, sessionId, { ...options, id: pending.id, document: draft.document,
        label: pending.label, source: { kind: 'editor' }, ...(draft.summary.originalManifest ? { manifestSource: draftOriginalOrigin(draft.summary) } : {}), ...(pending.base ? { revisionOf: pending.base.id } : {}),
        ...(original ? { original } : {}) }, pending);
      await updateScoreDraftPublication(transaction, directory, draft, { lastPublished: lineage(artifact) }, options);
      return artifact;
    } catch (error) {
      if (!isStorageCommitOutcomeUnknownError(error)) {
        // An owner that committed before draft finishing remains recoverable by its reserved ID.
        if (!await metadata(directory, sessionId, pending.id)) {
          guard(options)(); await removeScoreArtifactFiles(transaction, directory, sessionId, pending.id);
          await updateScoreDraftPublication(transaction, directory, draft, { ...(last ? { lastPublished: last } : {}) }, options);
        }
      }
      throw error;
    }
  });
}
export async function openScoreArtifactDraft(directory: string | undefined, sessionId: string, artifactId: string,
  { validateDocument, ...options }: ScoreDraftMutation & { validateDocument?(document: ScoreOwnerDocument): void } = {}) {
  requireDirectory(directory);
  return withStorageTransaction(directory, async transaction => {
    const current = guard(options);
    await requireSession(directory, sessionId, true, options.projectKey); current();
    const path = keys(sessionId, artifactId), artifact = await requiredMetadata(directory, sessionId, artifactId);
    const document = await readRetainedScoreDocument(directory, path.document, artifact, options.signal);
    validateDocument?.(document);
    const original = artifact.original ? { key: path.original, metadata: artifact.original } : undefined;
    if (original) await requireScoreArtifactEntry(directory, original.key, original.metadata);
    for (const candidate of await listScoreDraftsInTransaction(transaction, directory, sessionId)) {
      if (candidate.lastPublished?.id !== artifactId || candidate.revision !== candidate.lastPublished.documentRevision ||
          candidate.lastPublished.sha256 !== artifact.sha256 || candidate.pendingPublication) continue;
      const draft = await readScoreDraftInTransaction(transaction, directory, sessionId, candidate.id, options);
      if (isDeepStrictEqual(draft.document, document) && isDeepStrictEqual(draft.summary.original, artifact.original) && isDeepStrictEqual(draft.summary.originalManifest, artifact.originalManifest)) {
        if (artifact.originalManifest) await readRetainedScoreMaterial(directory, path, artifact, options.signal);
        if (original) await verifyStoredFile({ storageDirectory: directory, key: original.key, ...original.metadata,
          ...(options.signal ? { signal: options.signal } : {}), assertCurrent: current });
        await verifyScoreDraftOriginal(directory, draft.summary, options);
        current();
        return draft;
      }
    }
    const saved = await createScoreDraftInTransaction(transaction, directory, sessionId, { ...options, id: createStorageId('score-draft'), document,
      ...(original ? { original } : {}), ...(artifact.originalManifest ? { manifestSource: { base: path.original, owner: artifact } } : {}) }, lineage(artifact));
    return { summary: saved, document };
  });
}
async function retainScoreManifest(directory: string, origin: RetainedScoreManifest, target: string, signal: AbortSignal | undefined, current: () => void | Promise<void>) {
  for (const ref of await scoreManifestTransfers(directory, origin, target)) await retainMaterialReference(directory, ref.sourceKey, ref.targetKey, ref.identity, signal, current);
}
export async function retainScoreMaterial(transaction: StorageTransactionContext, directory: string, sessionId: string, id: string,
  target: { document: string; original: string }, signal: AbortSignal): Promise<ScoreArtifact> {
  requireActiveStorageTransaction(transaction, directory);
  const { artifact } = await readScoreArtifact(directory, sessionId, id, signal), source = keys(sessionId, id);
  const current = async () => { if (!isDeepStrictEqual(await metadata(directory, sessionId, id), artifact)) throw new ScoreArtifactStorageError(); };
  await retainMaterialReference(directory, source.document, target.document, artifact, signal, current);
  if (artifact.originalManifest) await retainScoreManifest(directory, { base: source.original, owner: artifact }, target.original, signal, current);
  if (artifact.original) await retainMaterialReference(directory, source.original, target.original, artifact.original, signal, current);
  return artifact;
}
export async function cloneScoreMaterial(transaction: StorageTransactionContext, directory: string, sessionId: string,
  input: { artifact: ScoreArtifact; source: LibraryImportSource; label: string; keys: { document: string; original: string }; signal: AbortSignal; assertCurrent(): Promise<void>; assertPublicationCurrent(): void }) {
  requireActiveStorageTransaction(transaction, directory);
  await input.assertCurrent();
  const { artifact: source } = await readRetainedScoreMaterial(directory, input.keys, input.artifact, input.signal);
  const id = await libraryArtifactCopyId(directory, sessionId, { kind: 'score', id: `score_${materialIdentity([sessionId, input.source.entryId])}` });
  const existing = await metadata(directory, sessionId, id);
  if (existing) {
    if (existing.sha256 !== source.sha256 || existing.label !== input.label || !isDeepStrictEqual(existing.source, input.source) ||
        !isDeepStrictEqual(existing.originalManifest, source.originalManifest) || !isDeepStrictEqual(existing.original, source.original) || existing.version.number !== 1) throw new ScoreArtifactStorageError();
    await readRetainedScoreMaterial(directory, keys(sessionId, id), existing, input.signal); await input.assertCurrent(); return existing;
  }
  const artifact: ScoreArtifact = { ...source, id, sessionId, label: input.label, source: input.source,
    createdAt: new Date().toISOString(), version: { groupId: id, number: 1 } };
  await persistTransientSessionInTransaction(transaction, directory, sessionId);
  const path = keys(sessionId, id);
  await publishMaterialOwner(directory, path.metadata, artifact, async () => {
    await retainMaterialReference(directory, input.keys.document, path.document, artifact, input.signal, input.assertCurrent);
    if (artifact.originalManifest) await retainScoreManifest(directory, { base: input.keys.original, owner: artifact }, path.original, input.signal, input.assertCurrent);
    if (artifact.original) await retainMaterialReference(directory, input.keys.original, path.original, artifact.original, input.signal, input.assertCurrent);
    await input.assertCurrent();
  }, () => removeScoreArtifactFiles(transaction, directory, sessionId, id), input.assertPublicationCurrent);
  return artifact;
}
export async function removeScoreArtifactFiles(transaction: StorageTransactionContext, directory: string, sessionId: string, id: string) {
  requireActiveStorageTransaction(transaction, directory);
  await removeStoredTree(directory, keys(sessionId, id).original + '.files');
  for (const key of Object.values(keys(sessionId, id))) await removeStoredEntry(directory, key);
}
export async function deleteSessionScoreArtifacts(directory: string | undefined, sessionId: string) {
  if (directory) await withStorageTransaction(directory, () => removeStoredTree(directory, root(sessionId)));
}
export async function listSessionScoreArtifactDirectoryIds(directory: string | undefined): Promise<string[]> {
  if (!directory) return [];
  const ids = await listStoredChildren(directory, SCORE_ARTIFACT_ROOT);
  if (ids.some(id => !isSafeStorageId(id))) throw new ScoreArtifactStorageError(); return ids;
}
export async function hasSessionScoreArtifactContent(directory: string | undefined, sessionId: string): Promise<boolean> {
  return directory !== undefined && storedTreeExists(directory, root(sessionId));
}
