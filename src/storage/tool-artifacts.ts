import { isMidiFileSettings, type MidiFileSettings } from "../attachments/midi-file-settings.js";
import { deletedArtifactVersions, isSessionArtifactDeleted, libraryArtifactCopyId, readSessionArtifactDeletions } from "./artifact-deletions.js";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { allocateArtifactVersion, isArtifactLabel, isArtifactVersion, type ArtifactVersion } from "../agent/artifact-contracts.js";
import { isMcpToolActor, type ToolActor } from "../agent/tool-actor.js";
import { throwIfAborted } from "../runtime/host.js";
import { TOOL_ALGORITHM_LIMITS } from "../runtime/tool-algorithm-contract.js";
import {
  hasExactKeys, isToolDescription, isToolInputKind, isToolMidiSnapshot, isToolSeed, isToolSource,
  parseToolDefinition, TOOL_DEFINITION_LIMITS, type JsonObject, type ToolDefinition, type ToolInputKind, type ToolMidiSnapshot,
} from "../tools/contracts.js";
import { isPlainJsonObject, parseToolParameters, snapshotToolJsonObject, snapshotToolParameters, TOOL_PARAMETER_LIMITS } from "../tools/parameters.js";
import { createStorageId, isSafeStorageId, requireSafeStorageId } from "./id.js";
import { isStorageCommitOutcomeUnknownError, requireActiveStorageTransaction, withStorageTransaction, type StorageTransactionContext } from "./persistence.js";
import { isLibraryImportSource, materialIdentity, publishMaterialOwner, retainMaterialReference, type LibraryImportSource } from "./material-reference.js";
import { listSessions, persistTransientSessionInTransaction } from "./sessions.js";
import {
  listStoredChildren, openStoredRangeReader, readStoredBytes, removeStoredEntry, removeStoredTree, storedEntry,
  storedTreeExists, writeStoredBytes, writeStoredJson,
} from "./sqlite.js";

export const TOOL_ARTIFACT_ROOT = "live-smith-tool-artifacts";
const maximumVersionsPerWork = 256;
const maximumMetadataBytes = 32 * 1024;
const maximumHeaderBytes = 4096;
const maximumRunBytes = TOOL_ALGORITHM_LIMITS.inputBytes + TOOL_ALGORITHM_LIMITS.outputBytes +
  TOOL_DEFINITION_LIMITS.sourceBytes * 6 + maximumHeaderBytes;
const maximumPresetBytes = TOOL_PARAMETER_LIMITS.valueBytes + maximumHeaderBytes + 64;
const digestPattern = /^[0-9a-f]{64}$/u;

export interface ToolArtifact {
  id: string;
  sessionId: string;
  label: string;
  description: string;
  inputKind: ToolInputKind;
  createdAt: string;
  version: ArtifactVersion;
  actor: ToolActor;
  librarySource?: LibraryImportSource;
  sha256: string;
  byteLength: number;
}

export interface SaveToolArtifactInput extends ToolMutation {
  definition: ToolDefinition;
  actor: ToolActor;
  revisionOf?: string;
}

export interface ToolPresetSummary {
  id: string;
  toolArtifactId: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

export interface ToolPreset extends ToolPresetSummary {
  parameters: JsonObject;
  seed: number;
}

interface ToolMutation {
  /** Recheck the operation and Live Set immediately before the SQLite mutation. */
  assertCurrent?(): void;
  projectKey?: string;
  signal?: AbortSignal;
}

export interface SaveToolPresetInput extends ToolMutation {
  id?: string;
  name: string;
  parameters: JsonObject;
  seed: number;
}

/** Historical identity; the receipt owns the note snapshot independently. */
export type ToolRunInputSource = { kind: "artifact"; id: string };
type LegacyToolRunInputSource = ToolRunInputSource | { kind: "attachment"; id: string };

export interface ToolRunReceiptSummary {
  id: string;
  toolArtifactId: string;
  outputMidiId: string;
  outputLabel: string;
  status: "pending" | "completed";
  createdAt: string;
}

export interface ToolRunReceipt extends ToolRunReceiptSummary {
  toolVersion: ArtifactVersion;
  definitionSha256: string;
  protocolVersion: 1;
  source: string;
  parameters: JsonObject;
  seed: number;
  inputSource?: LegacyToolRunInputSource;
  input: ToolMidiSnapshot | null;
  output: ToolMidiSnapshot;
  /** Absent on V1 legacy receipts: encode at 960 PPQN with the original writer rules. */
  midiFile?: MidiFileSettings;
}

export interface SaveToolRunReceiptInput extends ToolMutation {
  id: string;
  toolArtifactId: string;
  parameters: JsonObject;
  seed: number;
  inputSource?: ToolRunInputSource;
  input: ToolMidiSnapshot | null;
  output: ToolMidiSnapshot;
  /** Absent on V1 legacy receipts: encode at 960 PPQN with the original writer rules. */
  midiFile?: MidiFileSettings;
  outputMidiId: string;
  outputLabel: string;
}

export class ToolArtifactStorageError extends Error {
  constructor(message = "Saved interactive tool data is unavailable or invalid.") {
    super(message);
    this.name = "ToolArtifactStorageError";
  }
}

export async function saveToolArtifact(
  directory: string | undefined,
  sessionId: string,
  input: SaveToolArtifactInput,
): Promise<ToolArtifact> {
  requireDirectory(directory);
  const root = sessionRoot(sessionId);
  const { revisionOf, signal } = input;
  throwIfAborted(signal);
  if (revisionOf !== undefined) requireSafeStorageId(revisionOf, "Tool artifact ID");
  const definition = parseToolDefinition(input.definition);
  const actor = snapshotToolJsonObject(input.actor, maximumMetadataBytes, "Interactive tool actor is invalid.");
  if (!isToolActor(actor)) throw new ToolArtifactStorageError("Interactive tool actor is invalid.");
  const bytes = Buffer.from(JSON.stringify(definition));
  const sha256 = hash(bytes);
  return withStorageTransaction(directory, async transaction => {
    throwIfAborted(signal);
    await requireSession(directory, sessionId, true, input.projectKey);
    const records = await readArtifactCatalog(directory, sessionId);
    const id = createStorageId("tool");
    if (revisionOf !== undefined && !records.some(record => record.id === revisionOf)) {
      throw new ToolArtifactStorageError("Choose an existing tool version in this Session.");
    }
    const version = allocateArtifactVersion(id, [...records, ...await deletedArtifactVersions(directory, sessionId, "tool")], revisionOf === undefined ? {} : { revisionOf });
    if (version.number > maximumVersionsPerWork) {
      throw new ToolArtifactStorageError("This interactive tool has reached its version limit.");
    }
    const artifact: ToolArtifact = {
      id, sessionId, label: definition.name, description: definition.description, inputKind: definition.inputKind,
      createdAt: new Date().toISOString(), version, actor, sha256, byteLength: bytes.length,
    };
    throwIfAborted(signal);
    await persistTransientSessionInTransaction(transaction, directory, sessionId);
    const contentKey = definitionKey(root, id);
    throwIfAborted(signal);
    await writeStoredBytes(directory, contentKey, bytes, { createOnly: true, storage: "file" });
    try {
      throwIfAborted(signal);
      await writeStoredJson(directory, artifactKey(root, id), artifact, { createOnly: true, assertCurrent: () => {
        throwIfAborted(signal);
        input.assertCurrent?.();
      } });
    } catch (error) {
      if (!isStorageCommitOutcomeUnknownError(error)) await removeStoredEntry(directory, contentKey).catch(() => {});
      throw error;
    }
    return artifact;
  });
}

export async function listToolArtifacts(directory: string | undefined, sessionId: string): Promise<ToolArtifact[]> {
  if (!directory) return [];
  requireDirectory(directory);
  return withStorageTransaction(directory, async () => {
    await requireSession(directory, sessionId);
    return readArtifactCatalog(directory, sessionId);
  });
}

export async function readToolArtifact(
  directory: string | undefined,
  sessionId: string,
  toolArtifactId: string,
): Promise<{ artifact: ToolArtifact; definition: ToolDefinition }> {
  requireDirectory(directory);
  return withStorageTransaction(directory, async () => {
    await requireSession(directory, sessionId);
    return readToolArtifactRecord(directory, sessionId, toolArtifactId);
  });
}

export async function listToolPresets(directory: string, sessionId: string, toolArtifactId: string): Promise<ToolPresetSummary[]> {
  return withStorageTransaction(directory, async () => {
    await requireSession(directory, sessionId);
    await readArtifactMetadata(directory, sessionId, toolArtifactId);
    const root = presetRoot(sessionId, toolArtifactId);
    const ids = await childRecordIds(directory, root, ".jsonl");
    const results: ToolPresetSummary[] = [];
    for (const id of ids) {
      const header = await readRecordHeader(directory, `${root}/${id}.jsonl`);
      if (!isPresetSummary(header, toolArtifactId, id)) throw new ToolArtifactStorageError();
      results.push(header);
    }
    return results.sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
  });
}

export async function readToolPreset(directory: string, sessionId: string, toolArtifactId: string, presetId: string): Promise<ToolPreset> {
  return withStorageTransaction(directory, async () => {
    await requireSession(directory, sessionId);
    await readArtifactMetadata(directory, sessionId, toolArtifactId);
    return readPresetRecord(directory, sessionId, toolArtifactId, presetId);
  });
}

export async function saveToolPreset(
  directory: string,
  sessionId: string,
  toolArtifactId: string,
  input: SaveToolPresetInput,
): Promise<ToolPreset> {
  const { name, seed, id, signal } = input;
  const presetId = id ?? createStorageId("preset");
  const key = presetKey(sessionId, toolArtifactId, presetId);
  throwIfAborted(signal);
  if (!isArtifactLabel(name) || !isToolSeed(seed)) throw new ToolArtifactStorageError("Interactive tool preset is invalid.");
  const parameters = snapshotToolParameters(input.parameters);
  return withStorageTransaction(directory, async () => {
    throwIfAborted(signal);
    await requireSession(directory, sessionId, true, input.projectKey);
    const { definition } = await readToolArtifactRecord(directory, sessionId, toolArtifactId);
    const previous = id === undefined ? undefined : await readPresetRecord(directory, sessionId, toolArtifactId, id);
    const now = new Date().toISOString();
    const header: ToolPresetSummary = {
      id: presetId, toolArtifactId, name,
      createdAt: previous?.createdAt ?? now, updatedAt: now,
    };
    const snapshot = { parameters: parseToolParameters(definition.parametersSchema, parameters), seed };
    await writeRecord(directory, key, header, snapshot, previous === undefined, () => {
      throwIfAborted(signal);
      input.assertCurrent?.();
    });
    return { ...header, ...snapshot };
  });
}

export async function deleteToolPreset(
  directory: string,
  sessionId: string,
  toolArtifactId: string,
  presetId: string,
  options: ToolMutation = {},
): Promise<boolean> {
  const key = presetKey(sessionId, toolArtifactId, presetId);
  return withStorageTransaction(directory, async () => {
    throwIfAborted(options.signal);
    await requireSession(directory, sessionId, true, options.projectKey);
    await readArtifactMetadata(directory, sessionId, toolArtifactId);
    return removeStoredEntry(directory, key, () => {
      throwIfAborted(options.signal);
      options.assertCurrent?.();
    });
  });
}

export async function listToolRunReceipts(directory: string, sessionId: string): Promise<ToolRunReceiptSummary[]> {
  return withStorageTransaction(directory, async () => {
    await requireSession(directory, sessionId);
    const root = `${sessionRoot(sessionId)}/runs`;
    const ids = await childRecordIds(directory, root, ".jsonl");
    const results: ToolRunReceiptSummary[] = [];
    for (const id of ids) {
      const header = await readRecordHeader(directory, `${root}/${id}.jsonl`);
      if (!isRunSummary(header, id)) throw new ToolArtifactStorageError();
      results.push(header);
    }
    return results.sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id));
  });
}

export async function readToolRunReceipt(directory: string, sessionId: string, id: string): Promise<ToolRunReceipt> {
  return withStorageTransaction(directory, async () => {
    await requireSession(directory, sessionId);
    const receipt = await readRunRecord(directory, sessionId, id);
    if (!receipt) throw new ToolArtifactStorageError();
    return receipt;
  });
}

export async function saveToolRunReceipt(directory: string, sessionId: string, request: SaveToolRunReceiptInput): Promise<ToolRunReceipt> {
  const { id, toolArtifactId, outputMidiId, outputLabel, signal } = request;
  const key = runKey(sessionId, id);
  throwIfAborted(signal);
  if (!isSafeStorageId(toolArtifactId) || !isSafeStorageId(outputMidiId) || !isArtifactLabel(outputLabel)) {
    throw new ToolArtifactStorageError("Interactive tool run data is invalid.");
  }
  const values = snapshotToolJsonObject({
    parameters: request.parameters, seed: request.seed, input: request.input, output: request.output,
    ...(request.inputSource === undefined ? {} : { inputSource: request.inputSource }),
    ...(request.midiFile === undefined ? {} : { midiFile: request.midiFile }),
  }, TOOL_ALGORITHM_LIMITS.inputBytes + TOOL_ALGORITHM_LIMITS.outputBytes, "Interactive tool run data is invalid or too large.");
  if (!isRunValues(values) || values.inputSource?.kind === "attachment") throw new ToolArtifactStorageError("Interactive tool run data is invalid.");
  const runValues = {
    parameters: snapshotToolParameters(values.parameters), seed: values.seed, input: values.input, output: values.output,
    ...(values.inputSource === undefined ? {} : { inputSource: values.inputSource }),
    ...(values.midiFile === undefined ? {} : { midiFile: values.midiFile }),
  };
  return withStorageTransaction(directory, async () => {
    throwIfAborted(signal);
    await requireSession(directory, sessionId, true, request.projectKey);
    const existing = await readRunRecord(directory, sessionId, id);
    if (existing) {
      if (existing.toolArtifactId !== toolArtifactId || existing.outputMidiId !== outputMidiId ||
          existing.outputLabel !== outputLabel || !isDeepStrictEqual(runValues, pickRunValues(existing))) {
        throw new ToolArtifactStorageError("This interactive tool run ID already has a different saved snapshot.");
      }
      return existing;
    }
    const { artifact, definition } = await readToolArtifactRecord(directory, sessionId, toolArtifactId);
    if ((definition.inputKind === "none") !== (runValues.input === null)) {
      throw new ToolArtifactStorageError("Interactive tool run input does not match this version.");
    }
    const header: ToolRunReceiptSummary = { id, toolArtifactId, outputMidiId, outputLabel, status: "pending", createdAt: new Date().toISOString() };
    const snapshot = {
      ...runValues, parameters: parseToolParameters(definition.parametersSchema, runValues.parameters), toolVersion: artifact.version,
      definitionSha256: artifact.sha256, protocolVersion: 1 as const, source: definition.source,
    };
    await writeRecord(directory, key, header, snapshot, true, () => {
      throwIfAborted(signal);
      request.assertCurrent?.();
    });
    return { ...header, ...snapshot };
  });
}

export async function completeToolRunReceipt(directory: string, sessionId: string, id: string, options: ToolMutation = {}): Promise<ToolRunReceipt> {
  const key = runKey(sessionId, id);
  return withStorageTransaction(directory, async () => {
    await requireSession(directory, sessionId, true, options.projectKey);
    const existing = await readRunRecord(directory, sessionId, id);
    if (!existing) throw new ToolArtifactStorageError();
    if (existing.status === "completed") return existing;
    const { id: runId, toolArtifactId, outputMidiId, outputLabel, createdAt, status: _status, ...snapshot } = existing;
    const header: ToolRunReceiptSummary = { id: runId, toolArtifactId, outputMidiId, outputLabel, status: "completed", createdAt };
    await writeRecord(directory, key, header, snapshot, false, () => {
      throwIfAborted(options.signal);
      options.assertCurrent?.();
    });
    return { ...header, ...snapshot };
  });
}

export async function retainToolMaterial(
  transaction: StorageTransactionContext, directory: string, sessionId: string, toolId: string,
  keys: { definition: string; presets: string }, signal: AbortSignal,
): Promise<{ artifact: ToolArtifact; presetCount: number }> {
  requireActiveStorageTransaction(transaction, directory);
  await requireSession(directory, sessionId);
  const { artifact, definition } = await readToolArtifactRecord(directory, sessionId, toolId);
  await retainMaterialReference(directory, definitionKey(sessionRoot(sessionId), toolId), keys.definition, artifact, signal, async () => {
    if (!isDeepStrictEqual(await readArtifactMetadata(directory, sessionId, toolId), artifact)) throw new ToolArtifactStorageError();
  });
  const ids = await childRecordIds(directory, presetRoot(sessionId, toolId), ".jsonl");
  for (const id of ids) {
    throwIfAborted(signal);
    const { parameters, seed, ...header } = await readPresetRecord(directory, sessionId, toolId, id);
    await writeRecord(directory, `${keys.presets}/${id}.jsonl`, header,
      { parameters: parseToolParameters(definition.parametersSchema, parameters), seed }, true);
  }
  return { artifact, presetCount: ids.length };
}

export async function listRetainedToolPresets(directory: string, root: string, toolId: string, limit: number): Promise<ToolPresetSummary[]> {
  const ids = await childRecordIds(directory, root, ".jsonl");
  const results: ToolPresetSummary[] = [];
  for (const id of ids.slice(0, limit)) {
    const header = await readRecordHeader(directory, `${root}/${id}.jsonl`);
    if (!isPresetSummary(header, toolId, id)) throw new ToolArtifactStorageError();
    results.push(header);
  }
  return results.sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
}

export async function cloneToolMaterial(
  transaction: StorageTransactionContext, directory: string, sessionId: string,
  input: { artifact: ToolArtifact; presetCount: number; source: LibraryImportSource; keys: { definition: string; presets: string };
    signal: AbortSignal; assertCurrent(): Promise<void>; assertPublicationCurrent(): void },
): Promise<ToolArtifact> {
  requireActiveStorageTransaction(transaction, directory);
  await requireSession(directory, sessionId, true);
  const root = sessionRoot(sessionId);
  const id = await libraryArtifactCopyId(directory, sessionId, { kind: "tool", id: `tool_${materialIdentity([sessionId, input.source.entryId])}` });
  const metadataKey = artifactKey(root, id);
  if (await storedEntry(directory, metadataKey)) {
    const { artifact } = await readToolArtifactRecord(directory, sessionId, id);
    if (!isDeepStrictEqual(artifact.librarySource, input.source) || artifact.sha256 !== input.artifact.sha256 ||
        artifact.version.number !== 1) throw new ToolArtifactStorageError();
    await input.assertCurrent();
    return artifact;
  }
  const original = input.artifact;
  if (!isArtifact(original, original.sessionId, original.id)) throw new ToolArtifactStorageError();
  const definition = await readToolDefinitionRecord(directory, input.keys.definition, original);
  const artifact: ToolArtifact = { id, sessionId, label: original.label, description: original.description, inputKind: original.inputKind,
    actor: original.actor, librarySource: input.source, sha256: original.sha256, byteLength: original.byteLength,
    createdAt: new Date().toISOString(), version: allocateArtifactVersion(id, [], {}) };
  await persistTransientSessionInTransaction(transaction, directory, sessionId);
  const targetKey = definitionKey(root, id);
  await publishMaterialOwner(directory, metadataKey, artifact, async () => {
    await retainMaterialReference(directory, input.keys.definition, targetKey, artifact, input.signal, input.assertCurrent);
    const ids = await childRecordIds(directory, input.keys.presets, ".jsonl");
    if (ids.length !== input.presetCount) throw new ToolArtifactStorageError();
    for (const sourceId of ids) {
      throwIfAborted(input.signal);
      const preset = await readPresetRecordAt(directory, `${input.keys.presets}/${sourceId}.jsonl`, original.id, sourceId);
      const presetId = `preset_${materialIdentity([id, sourceId])}`;
      const header = { id: presetId, toolArtifactId: id, name: preset.name, createdAt: preset.createdAt, updatedAt: preset.updatedAt };
      const snapshot = { parameters: parseToolParameters(definition.parametersSchema, preset.parameters), seed: preset.seed };
      const key = presetKey(sessionId, id, presetId);
      if (await storedEntry(directory, key)) {
        if (!isDeepStrictEqual(await readPresetRecord(directory, sessionId, id, presetId), { ...header, ...snapshot })) throw new ToolArtifactStorageError();
      } else await writeRecord(directory, key, header, snapshot, true);
    }
    await input.assertCurrent();
  }, async () => {
    await removeStoredTree(directory, presetRoot(sessionId, id));
    await removeStoredEntry(directory, targetKey);
  }, input.assertPublicationCurrent);
  return artifact;
}

/** Usable from an existing Session storage snapshot transaction. */
export async function hasSessionToolContent(directory: string | undefined, sessionId: string): Promise<boolean> {
  return directory !== undefined && storedTreeExists(directory, sessionRoot(sessionId));
}

/** Metadata snapshot for deletion under the owning storage queue. */
export async function listToolArtifactRecords(directory: string, sessionId: string): Promise<ToolArtifact[]> {
  await requireSession(directory, sessionId);
  return readArtifactCatalog(directory, sessionId);
}

export async function removeToolArtifactFiles(transaction: StorageTransactionContext, directory: string, sessionId: string, id: string): Promise<void> {
  requireActiveStorageTransaction(transaction, directory);
  requireSafeStorageId(id, "Tool artifact ID");
  await removeStoredTree(directory, presetRoot(sessionId, id));
  await removeStoredEntry(directory, definitionKey(sessionRoot(sessionId), id));
  await removeStoredEntry(directory, artifactKey(sessionRoot(sessionId), id));
}

export async function deleteSessionToolArtifacts(directory: string | undefined, sessionId: string): Promise<void> {
  if (!directory) return;
  const root = sessionRoot(sessionId);
  await withStorageTransaction(directory, async () => { await removeStoredTree(directory, root); });
}

export async function listSessionToolArtifactDirectoryIds(directory: string | undefined): Promise<string[]> {
  if (!directory) return [];
  const ids = await listStoredChildren(directory, TOOL_ARTIFACT_ROOT);
  if (ids.some(id => !isSafeStorageId(id))) throw new ToolArtifactStorageError();
  return ids;
}

function requireDirectory(directory: string | undefined): asserts directory is string {
  if (!directory || !isAbsolute(directory)) throw new ToolArtifactStorageError("Interactive tool storage is unavailable.");
}

async function requireSession(directory: string, sessionId: string, writable = false, projectKey?: string): Promise<void> {
  requireDirectory(directory);
  requireSafeStorageId(sessionId, "Session ID");
  const session = (await listSessions(directory, projectKey)).find(entry => entry.id === sessionId);
  if (!session || writable && session.archivedAt) {
    throw new ToolArtifactStorageError("The owning Session is unavailable for interactive tools.");
  }
}

function sessionRoot(sessionId: string): string {
  return `${TOOL_ARTIFACT_ROOT}/${requireSafeStorageId(sessionId, "Session ID")}`;
}

function artifactKey(root: string, id: string): string {
  return `${root}/versions/${requireSafeStorageId(id, "Tool artifact ID")}.json`;
}

function definitionKey(root: string, id: string): string {
  return `${root}/definitions/${id}.json`;
}

function presetRoot(sessionId: string, toolArtifactId: string): string {
  return `${sessionRoot(sessionId)}/presets/${requireSafeStorageId(toolArtifactId, "Tool artifact ID")}`;
}

function presetKey(sessionId: string, toolArtifactId: string, id: string): string {
  return `${presetRoot(sessionId, toolArtifactId)}/${requireSafeStorageId(id, "Preset ID")}.jsonl`;
}

function runKey(sessionId: string, id: string): string {
  return `${sessionRoot(sessionId)}/runs/${requireSafeStorageId(id, "Run ID")}.jsonl`;
}

async function childRecordIds(directory: string, root: string, suffix: string): Promise<string[]> {
  const names = await listStoredChildren(directory, root);
  const ids = names.map(name => name.endsWith(suffix) ? name.slice(0, -suffix.length) : "");
  if (ids.some(id => !isSafeStorageId(id))) throw new ToolArtifactStorageError();
  return ids;
}

async function readArtifactCatalog(directory: string, sessionId: string): Promise<ToolArtifact[]> {
  const ids = await childRecordIds(directory, `${sessionRoot(sessionId)}/versions`, ".json");
  const artifacts: ToolArtifact[] = [];
  const deleted = new Set((await readSessionArtifactDeletions(directory, sessionId)).filter(entry => entry.artifact.kind === "tool").map(entry => entry.artifact.id));
  for (const id of ids) if (!deleted.has(id)) artifacts.push(await readArtifactMetadata(directory, sessionId, id, deleted));
  return artifacts;
}

async function readArtifactMetadata(directory: string, sessionId: string, id: string, deleted?: ReadonlySet<string>): Promise<ToolArtifact> {
  if (deleted ? deleted.has(id) : await isSessionArtifactDeleted(directory, sessionId, { kind: "tool", id })) throw new ToolArtifactStorageError("This interactive tool was deleted.");
  const key = artifactKey(sessionRoot(sessionId), id);
  const bytes = await readRecordBytes(directory, key, maximumMetadataBytes);
  if (!bytes) throw new ToolArtifactStorageError();
  const artifact = parseStoredJson(bytes);
  if (!isArtifact(artifact, sessionId, id)) throw new ToolArtifactStorageError();
  return artifact;
}

async function readToolArtifactRecord(
  directory: string,
  sessionId: string,
  toolArtifactId: string,
): Promise<{ artifact: ToolArtifact; definition: ToolDefinition }> {
  const artifact = await readArtifactMetadata(directory, sessionId, toolArtifactId);
  const definition = await readToolDefinitionRecord(directory, definitionKey(sessionRoot(sessionId), toolArtifactId), artifact);
  return { artifact, definition };
}

async function readToolDefinitionRecord(directory: string, key: string, artifact: ToolArtifact): Promise<ToolDefinition> {
  const bytes = await readRecordBytes(directory, key, artifact.byteLength);
  if (!bytes || bytes.length !== artifact.byteLength || hash(bytes) !== artifact.sha256) throw new ToolArtifactStorageError();
  let definition: ToolDefinition;
  try { definition = parseToolDefinition(parseStoredJson(bytes)); }
  catch { throw new ToolArtifactStorageError(); }
  if (definition.name !== artifact.label || definition.description !== artifact.description || definition.inputKind !== artifact.inputKind) {
    throw new ToolArtifactStorageError();
  }
  return definition;
}

function isArtifact(value: unknown, sessionId: string, id: string): value is ToolArtifact {
  return isPlainJsonObject(value) &&
    hasExactKeys(value, ["id", "sessionId", "label", "description", "inputKind", "createdAt", "version", "actor", "sha256", "byteLength", ...(Object.hasOwn(value, "librarySource") ? ["librarySource"] : [])]) &&
    (value.librarySource === undefined || isLibraryImportSource(value.librarySource)) &&
    value.id === id && value.sessionId === sessionId && isArtifactLabel(value.label) && isToolDescription(value.description) &&
    isToolInputKind(value.inputKind) && isDate(value.createdAt) && isArtifactVersion(value.version, id) && isToolActor(value.actor) &&
    isDigest(value.sha256) && typeof value.byteLength === "number" && Number.isSafeInteger(value.byteLength) &&
    value.byteLength > 0 && value.byteLength <= TOOL_DEFINITION_LIMITS.bytes;
}

function isToolActor(value: unknown): value is ToolActor {
  return isMcpToolActor(value) || isPlainJsonObject(value) && hasExactKeys(value, ["kind", "profileId", "model"]) &&
    value.kind === "model" && isSafeStorageId(value.profileId) && typeof value.model === "string" &&
    value.model.trim().length > 0 && Buffer.byteLength(value.model) <= 1024 && !/[\u0000-\u001f\u007f]/u.test(value.model);
}

function isDate(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function hash(bytes: Uint8Array): string { return createHash("sha256").update(bytes).digest("hex"); }
function isDigest(value: unknown): value is string { return typeof value === "string" && digestPattern.test(value); }

async function readRecordBytes(directory: string, key: string, maximumBytes: number): Promise<Buffer | undefined> {
  const entry = await storedEntry(directory, key);
  if (!entry) return undefined;
  if (entry.byteLength < 1 || entry.byteLength > maximumBytes) throw new ToolArtifactStorageError();
  return readStoredBytes(directory, key);
}

function parseStoredJson(bytes: Buffer): unknown {
  try { return JSON.parse(bytes.toString("utf8")); }
  catch { throw new ToolArtifactStorageError(); }
}

// The small first line is the listing header. Header and snapshot are
// published together in one SQLite record, including the initial pending state.
function writeRecord(directory: string, key: string, header: object, snapshot: object, createOnly: boolean, assertCurrent?: () => void): Promise<void> {
  const prefix = Buffer.from(JSON.stringify(header) + "\n");
  if (prefix.length > maximumHeaderBytes) throw new ToolArtifactStorageError();
  return writeStoredBytes(directory, key, Buffer.concat([prefix, Buffer.from(JSON.stringify(snapshot))]), { createOnly, ...(assertCurrent ? { assertCurrent } : {}) });
}

function splitRecord(bytes: Buffer): number {
  const newline = bytes.indexOf(10);
  if (newline < 1 || newline >= maximumHeaderBytes) throw new ToolArtifactStorageError();
  return newline;
}

async function readRecordHeader(directory: string, key: string): Promise<unknown> {
  const reader = await openStoredRangeReader(directory, key);
  try {
    const prefix = await reader.readRange(0, maximumHeaderBytes);
    const split = splitRecord(prefix);
    if (split + 1 >= reader.entry.byteLength) throw new ToolArtifactStorageError();
    return parseStoredJson(prefix.subarray(0, split));
  } finally { await reader.close(); }
}

function isPresetSummary(value: unknown, toolArtifactId: string, id: string): value is ToolPresetSummary {
  return isPlainJsonObject(value) && hasExactKeys(value, ["id", "toolArtifactId", "name", "createdAt", "updatedAt"]) &&
    value.id === id && value.toolArtifactId === toolArtifactId && isArtifactLabel(value.name) &&
    isDate(value.createdAt) && isDate(value.updatedAt);
}

async function readPresetRecord(directory: string, sessionId: string, toolArtifactId: string, id: string): Promise<ToolPreset> {
  return readPresetRecordAt(directory, presetKey(sessionId, toolArtifactId, id), toolArtifactId, id);
}

async function readPresetRecordAt(directory: string, key: string, toolArtifactId: string, id: string): Promise<ToolPreset> {
  const bytes = await readRecordBytes(directory, key, maximumPresetBytes);
  if (!bytes) throw new ToolArtifactStorageError("That preset is unavailable for this tool version.");
  const split = splitRecord(bytes);
  const header = parseStoredJson(bytes.subarray(0, split));
  const snapshot = parseStoredJson(bytes.subarray(split + 1));
  if (!isPresetSummary(header, toolArtifactId, id) || !isPlainJsonObject(snapshot) ||
      !hasExactKeys(snapshot, ["parameters", "seed"]) || !isToolSeed(snapshot.seed)) throw new ToolArtifactStorageError();
  return { ...header, parameters: snapshotToolParameters(snapshot.parameters), seed: snapshot.seed };
}

function isRunSummary(value: unknown, id: string): value is ToolRunReceiptSummary {
  return isPlainJsonObject(value) && hasExactKeys(value, ["id", "toolArtifactId", "outputMidiId", "outputLabel", "status", "createdAt"]) &&
    value.id === id && isSafeStorageId(value.toolArtifactId) && isSafeStorageId(value.outputMidiId) && isArtifactLabel(value.outputLabel) &&
    (value.status === "pending" || value.status === "completed") && isDate(value.createdAt);
}

type RunValues = Pick<ToolRunReceipt, "parameters" | "seed" | "inputSource" | "input" | "output" | "midiFile">;
function pickRunValues({ parameters, seed, inputSource, input, output, midiFile }: RunValues): RunValues {
  return { parameters, seed, ...(inputSource === undefined ? {} : { inputSource }), input, output, ...(midiFile === undefined ? {} : { midiFile }) };
}

function isRunValues(value: Record<string, unknown>): value is RunValues {
  const { parameters, seed, inputSource, input, output, midiFile } = value;
  return (midiFile === undefined || isMidiFileSettings(midiFile)) && isPlainJsonObject(parameters) && isToolSeed(seed) && isToolMidiSnapshot(output) &&
    (input === null ? inputSource === undefined : isToolMidiSnapshot(input) && isPlainJsonObject(inputSource) &&
      hasExactKeys(inputSource, ["kind", "id"]) && (inputSource.kind === "artifact" || inputSource.kind === "attachment") &&
      isSafeStorageId(inputSource.id));
}

async function readRunRecord(directory: string, sessionId: string, id: string): Promise<ToolRunReceipt | undefined> {
  const bytes = await readRecordBytes(directory, runKey(sessionId, id), maximumRunBytes);
  if (!bytes) return undefined;
  const split = splitRecord(bytes);
  const header = parseStoredJson(bytes.subarray(0, split));
  const snapshot = parseStoredJson(bytes.subarray(split + 1));
  if (!isRunSummary(header, id) || !isPlainJsonObject(snapshot) ||
      !hasExactKeys(snapshot, [
        "parameters", "seed", "input", "output", "toolVersion", "definitionSha256", "protocolVersion", "source",
        ...(Object.hasOwn(snapshot, "inputSource") ? ["inputSource"] : []),
        ...(Object.hasOwn(snapshot, "midiFile") ? ["midiFile"] : []),
      ]) || !isArtifactVersion(snapshot.toolVersion, header.toolArtifactId) || !isDigest(snapshot.definitionSha256) ||
      snapshot.protocolVersion !== 1 || !isToolSource(snapshot.source) || !isRunValues(snapshot)) throw new ToolArtifactStorageError();
  return {
    ...header, ...pickRunValues(snapshot), parameters: snapshotToolParameters(snapshot.parameters), toolVersion: snapshot.toolVersion,
    definitionSha256: snapshot.definitionSha256, protocolVersion: snapshot.protocolVersion, source: snapshot.source,
  };
}
