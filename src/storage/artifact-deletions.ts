import { createHash } from "node:crypto";
import { artifactKey, isArtifactRef, isArtifactVersion, type ArtifactRef, type ArtifactVersion } from "../agent/artifact-contracts.js";
import { isSafeStorageId, requireSafeStorageId } from "./id.js";
import { requireActiveStorageTransaction, withStorageTransaction, type StorageTransactionContext } from "./persistence.js";
import { listStoredChildren, readStoredText, removeStoredTree, storedEntry, writeStoredJson } from "./sqlite.js";

export const ARTIFACT_DELETION_ROOT = "live-smith-artifact-deletions";
export interface SessionArtifactDeletion { artifact: ArtifactRef; version: ArtifactVersion; deletedAt: string }
const root = (sessionId: string) => `${ARTIFACT_DELETION_ROOT}/${requireSafeStorageId(sessionId, "Session ID")}`;
const key = (sessionId: string) => `${root(sessionId)}/deletions.json`;

export async function readSessionArtifactDeletions(directory: string | undefined, sessionId: string): Promise<SessionArtifactDeletion[]> {
  if (!directory || !await storedEntry(directory, key(sessionId))) return [];
  const value: unknown = JSON.parse(await readStoredText(directory, key(sessionId)));
  if (!Array.isArray(value) || !value.every(entry => entry && typeof entry === "object" &&
      Object.keys(entry).length === 3 && isArtifactRef(entry.artifact) && isArtifactVersion(entry.version, entry.artifact.id) &&
      typeof entry.deletedAt === "string" && Number.isFinite(Date.parse(entry.deletedAt))) ||
      new Set(value.map(entry => artifactKey(entry.artifact))).size !== value.length) {
    throw new Error("Saved artifact deletion history is invalid.");
  }
  return value;
}

export async function isSessionArtifactDeleted(directory: string | undefined, sessionId: string, artifact: ArtifactRef): Promise<boolean> {
  return (await readSessionArtifactDeletions(directory, sessionId)).some(entry => artifactKey(entry.artifact) === artifactKey(artifact));
}

export async function deletedArtifactVersions(directory: string, sessionId: string, kind: ArtifactRef["kind"]) {
  return (await readSessionArtifactDeletions(directory, sessionId)).filter(entry => entry.artifact.kind === kind)
    .map(entry => ({ id: entry.artifact.id, version: entry.version }));
}

/** One durable publication hides the entire selection before its file references are released. */
export async function recordSessionArtifactDeletions(transaction: StorageTransactionContext, directory: string, sessionId: string,
  entries: Array<{ artifact: ArtifactRef; version: ArtifactVersion }>, assertCurrent: () => void): Promise<void> {
  requireActiveStorageTransaction(transaction, directory);
  const saved = await readSessionArtifactDeletions(directory, sessionId);
  const existing = new Set(saved.map(entry => artifactKey(entry.artifact)));
  const deletedAt = new Date().toISOString();
  const additions = entries.filter(entry => !existing.has(artifactKey(entry.artifact))).map(entry => ({ ...entry, deletedAt }));
  assertCurrent();
  if (additions.length) await writeStoredJson(directory, key(sessionId), [...saved, ...additions], { assertCurrent });
}

/** Reusing a Library favorite selects its live copy; a deleted copy gets a fresh identity. */
export async function libraryArtifactCopyId(directory: string, sessionId: string, artifact: ArtifactRef): Promise<string> {
  const deleted = new Map((await readSessionArtifactDeletions(directory, sessionId))
    .filter(entry => entry.artifact.kind === artifact.kind).map(entry => [entry.artifact.id, entry.deletedAt]));
  let id = artifact.id;
  while (deleted.has(id)) {
    const prefix = artifact.kind === "audio" ? "audio_artifact" : artifact.kind;
    id = `${prefix}_${createHash("sha256").update(`${id}\0${deleted.get(id)}`).digest("hex")}`;
  }
  return id;
}

export async function deleteSessionArtifactDeletions(directory: string | undefined, sessionId: string): Promise<void> {
  if (directory) await withStorageTransaction(directory, () => removeStoredTree(directory, root(sessionId)));
}

export async function listSessionArtifactDeletionDirectoryIds(directory: string | undefined): Promise<string[]> {
  if (!directory) return [];
  const ids = await listStoredChildren(directory, ARTIFACT_DELETION_ROOT);
  if (ids.some(id => !isSafeStorageId(id))) throw new Error("Saved artifact deletion history is invalid.");
  return ids;
}
