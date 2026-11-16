import { createHash } from "node:crypto";
import { isSafeStorageId } from "./id.js";
import { isStorageCommitOutcomeUnknownError } from "./persistence.js";
import { verifyStoredFile } from "./file-export.js";
import { copyStoredReference, removeStoredEntry, storedEntry, writeStoredJson } from "./sqlite.js";

export interface MaterialOrigin {
  sessionId: string;
  artifactId: string;
  version: number;
  createdAt: string;
  sourceLabel: string;
  toolRun?: { toolArtifactId: string; runId: string };
  audioJobId?: string;
}

export interface LibraryImportSource {
  kind: "library";
  entryId: string;
  origin: MaterialOrigin;
}

export interface MaterialContentIdentity { byteLength: number; sha256: string }

export function materialIdentity(parts: readonly string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export function isMaterialOrigin(value: unknown): value is MaterialOrigin {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const origin = value as Record<string, unknown>;
  if (Object.keys(origin).some(key => !["sessionId", "artifactId", "version", "createdAt", "sourceLabel", "toolRun", "audioJobId"].includes(key)) ||
      !isSafeStorageId(origin.sessionId) || !isSafeStorageId(origin.artifactId) ||
      !Number.isSafeInteger(origin.version) || Number(origin.version) < 1 ||
      typeof origin.createdAt !== "string" || !Number.isFinite(Date.parse(origin.createdAt)) ||
      typeof origin.sourceLabel !== "string" || !origin.sourceLabel || origin.sourceLabel.length > 1024 ||
      origin.audioJobId !== undefined && !isSafeStorageId(origin.audioJobId)) return false;
  if (origin.toolRun === undefined) return true;
  if (!origin.toolRun || typeof origin.toolRun !== "object" || Array.isArray(origin.toolRun)) return false;
  const run = origin.toolRun as Record<string, unknown>;
  return Object.keys(run).length === 2 && isSafeStorageId(run.toolArtifactId) && isSafeStorageId(run.runId);
}

export function isLibraryImportSource(value: unknown): value is LibraryImportSource {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const source = value as Record<string, unknown>;
  return Object.keys(source).length === 3 && source.kind === "library" &&
    isSafeStorageId(source.entryId) && isMaterialOrigin(source.origin);
}

export function matchesMaterialContent(actual: MaterialContentIdentity | undefined, expected: MaterialContentIdentity): boolean {
  return actual?.byteLength === expected.byteLength && actual.sha256 === expected.sha256;
}

/** A caller owns the destination and serializes this copy with publication and deletion. */
export async function retainMaterialReference(
  directory: string, sourceKey: string, targetKey: string, expected: MaterialContentIdentity, signal: AbortSignal | undefined,
  assertCurrent: () => void | Promise<void>, assertPublicationCurrent?: () => void,
): Promise<boolean> {
  const verification = { storageDirectory: directory, ...expected, ...(signal ? { signal } : {}), assertCurrent };
  await verifyStoredFile({ ...verification, key: sourceKey });
  if (sourceKey === targetKey) return false;
  const previous = await storedEntry(directory, targetKey);
  if (previous) {
    if (!matchesMaterialContent(previous, expected)) throw new Error("The reserved material has different content.");
    await verifyStoredFile({ ...verification, key: targetKey });
    return false;
  }
  const copied = await copyStoredReference(directory, sourceKey, targetKey, {
    createOnly: true, ...(assertPublicationCurrent ? { assertCurrent: assertPublicationCurrent } : {}),
  });
  if (!matchesMaterialContent(copied, expected)) {
    await removeStoredEntry(directory, targetKey).catch(() => {});
    throw new Error("Saved material changed while retaining it.");
  }
  return true;
}


/** Publish one owner after its references; an uncertain commit is reconciled by the next exact retry. */
export async function publishMaterialOwner(
  directory: string, metadataKey: string, metadata: unknown, prepare: () => Promise<void>, rollback: () => Promise<unknown>, assertCurrent: () => void,
): Promise<void> {
  try {
    await prepare();
    await writeStoredJson(directory, metadataKey, metadata, { createOnly: true, assertCurrent });
  } catch (error) {
    if (!isStorageCommitOutcomeUnknownError(error)) {
      try {
        if (!await storedEntry(directory, metadataKey)) await rollback();
      } catch { /* An interrupted cleanup remains recoverable by an exact retry. */ }
    }
    throw error;
  }
}
