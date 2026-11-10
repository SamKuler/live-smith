import { deletedArtifactVersions, isSessionArtifactDeleted, readSessionArtifactDeletions } from "./artifact-deletions.js";
import { retainMaterialReference } from "./material-reference.js";
import { createHash } from "node:crypto";
import { audioArtifactFileName, readStoredWaveform, openVerifiedStoredStream, type SessionFileExport } from "./file-export.js";
import * as path from "node:path";
import { isDeepStrictEqual, types } from "node:util";

import { inspectAudioAttachment } from "../attachments/audio.js";
import {
  AUDIO_OUTPUT_LABELS, MAX_AUDIO_ASSET_BYTES, MAX_AUDIO_SESSION_BYTES, MAX_AUDIO_JOB_OUTPUTS, type AudioAsset, type AudioJob, type AudioOrigin,
} from "../audio-services/contracts.js";
import { allocateArtifactVersion, artifactVersion } from "../agent/artifact-contracts.js";
import { audioOutputDescriptor, audioArtifactOutputDescriptor, audioOutputsCanShareWork } from "../audio-services/audio-output.js";
import { listSavedAudioArtifactRecords } from "./audio-artifacts.js";
import { storedSessionAudioBytes } from "./audio-storage-budget.js";
import { cloneJsonValue } from "../model/json-clone.js";
import { throwIfAborted } from "../runtime/host.js";
import { isSafeStorageId, requireSafeStorageId } from "./id.js";
import { requireActiveStorageTransaction, withStorageTransaction, type StorageTransactionContext } from "./persistence.js";
import { listStoredChildren, storedEntry, removeStoredEntry, removeStoredTree, writeStoredBytes, writeStoredJson } from "./sqlite.js";
import {
  AudioStorageError, MAX_AUDIO_ASSET_METADATA_BYTES,
  assertAudioJsonSize, audioAssetId, audioAssetInspectionLimits,
  audioDirectoryEntries, audioJobOwnsAssetRole, audioRecordHasOnly, bindAudioDirectory, isAudioAsset,
  listAudioJobs, loadAudioJob, readAudioAssetRecord, readBoundedAudioFile,
  requireAudioSession, requireAudioStorage, type AudioDirectoryBinding,
} from "./audio-jobs.js";

export async function saveAudioAsset(
  storageDirectory: string | undefined,
  sessionId: string,
  input: { jobId: string; label: string; role: AudioAsset["role"]; bytes: Uint8Array; origin: AudioOrigin; signal: AbortSignal },
): Promise<AudioAsset> {
  requireAudioStorage(storageDirectory, sessionId);
  requireSafeStorageId(input.jobId, "Audio job ID");
  throwIfAborted(input.signal);
  if (!audioRecordHasOnly(input, ["jobId", "label", "role", "bytes", "origin", "signal"]) ||
    !types.isUint8Array(input.bytes) || input.bytes.byteLength > MAX_AUDIO_ASSET_BYTES) {
    throw new AudioStorageError("Audio assets must be valid audio of at most 128 MiB.");
  }
  const bytes = new Uint8Array(input.bytes);
  const origin = cloneJsonValue(input.origin);
  const { jobId, role, label, signal } = input;
  const inspection = await inspectAudioAttachment({ bytes, signal, limits: audioAssetInspectionLimits });
  const asset: AudioAsset = {
    id: audioAssetId(jobId, role), sessionId, jobId, role, label, origin,
    byteLength: bytes.byteLength, sha256: hashBytes(bytes), ...inspection,
  };
  if (!isAudioAsset(asset)) throw new AudioStorageError("Audio asset metadata is invalid.");
  assertAudioJsonSize(asset, MAX_AUDIO_ASSET_METADATA_BYTES);
  return withStorageTransaction(storageDirectory, async (transaction) => {
    throwIfAborted(signal);
    await requireAudioSession(storageDirectory, sessionId, transaction);
    if (await isSessionArtifactDeleted(storageDirectory, sessionId, { kind: "audio", id: asset.id })) throw new AudioStorageError("This audio artifact was deleted.");
    const job = await loadAudioJob(storageDirectory, sessionId, jobId);
    if (!audioJobOwnsAssetRole(job, role)) throw new AudioStorageError("The audio output is not part of this job.");
    const directory = (await bindAudioDirectory(storageDirectory, sessionId))!;
    const [audioRecords, pluginRecords] = await Promise.all([
      listAudioAssetRecords(storageDirectory, sessionId), listSavedAudioArtifactRecords(storageDirectory, sessionId),
    ]);
    const records = [...audioRecords, ...pluginRecords];
    const selected = job.artifactSource?.kind === "audio" ? records.find((entry) => entry.id === job.artifactSource!.id) : undefined;
    if (job.artifactSource?.kind === "audio" && !selected) throw new AudioStorageError("The selected audio source is unavailable in this Session.");
    if (role !== "source" && origin.kind === "generated" && selected) asset.origin = { ...origin, sourceAssetId: selected.id };
    if (asset.origin.sourceAssetId !== undefined && !records.some((entry) => entry.id === asset.origin.sourceAssetId)) throw new AudioStorageError();
    const existing = audioRecords.find((entry) => entry.id === asset.id);
    if (existing) {
      // Exact retries retain the original allocation, including unversioned history.
      if (existing.version) asset.version = { ...existing.version };
    } else if (role !== "source") {
      const descriptor = audioOutputDescriptor(role)!;
      const isWork = descriptor.kind === "music" || descriptor.kind === "sound_effect";
      const sourceGroup = selected && artifactVersion(selected).groupId;
      const revisionOf = isWork && selected && records.filter((entry) => artifactVersion(entry).groupId === sourceGroup)
        .every((entry) => audioOutputsCanShareWork(descriptor, audioArtifactOutputDescriptor(entry))) ? selected.id : undefined;
      const sibling = isWork ? records.find((entry) => "jobId" in entry && entry.jobId === job.id &&
        audioOutputDescriptor(entry.role)?.kind === descriptor.kind) : undefined;
      asset.version = allocateArtifactVersion(asset.id, [...records, ...await deletedArtifactVersions(storageDirectory, sessionId, "audio")], {
        ...(revisionOf ? { revisionOf } : {}), ...(sibling ? { groupWith: sibling.id } : {}),
      });
    }
    if (!isAudioAsset(asset)) throw new AudioStorageError("Audio asset metadata is invalid.");
    assertAudioJsonSize(asset, MAX_AUDIO_ASSET_METADATA_BYTES);
    if (existing && !isDeepStrictEqual(existing, asset)) throw new AudioStorageError("The saved audio asset differs from this retry.");
    const blobExists = await hasAudioBlob(directory, asset);
    if (blobExists) await readVerifiedBytes(directory, asset, signal);
    if (existing && blobExists) return existing;
    const usedBytes = await storedSessionAudioBytes(storageDirectory, sessionId);
    if (usedBytes + (blobExists ? 0 : asset.byteLength) > MAX_AUDIO_SESSION_BYTES) {
      throw new AudioStorageError("This Session has reached its 1 GiB audio storage limit.");
    }
    throwIfAborted(signal);
    // Commit the immutable recovery receipt first. A crash after the blob commit
    // can then recover without a provider response or another paid request.
    // A receipt without its complete blob is never listed as an available asset.
    if (!existing) await writeStoredJson(storageDirectory, path.join(directory.directory, `${asset.id}.asset.json`), asset, { createOnly: true });
    if (!blobExists) await writeStoredBytes(storageDirectory, path.join(directory.directory, `${asset.id}.audio`), bytes, { createOnly: true, storage: "file" });
    return asset;
  });
}

/**
 * Called while the app owns the complete same-Session send/command fence. The
 * checked budget therefore cannot be consumed by another supported Session
 * operation before this request saves its results. Asset writes recheck quota.
 */
export async function assertAudioOutputCapacity(
  storageDirectory: string | undefined, sessionId: string, outputCount: number,
): Promise<void> {
  requireAudioStorage(storageDirectory, sessionId);
  if (!Number.isInteger(outputCount) || outputCount < 1 || outputCount > MAX_AUDIO_JOB_OUTPUTS) throw new AudioStorageError("Invalid audio output capacity request.");
  await withStorageTransaction(storageDirectory, async () => {
    await requireAudioSession(storageDirectory, sessionId);
    const used = await storedSessionAudioBytes(storageDirectory, sessionId);
    if (used + outputCount * MAX_AUDIO_ASSET_BYTES > MAX_AUDIO_SESSION_BYTES) {
      throw new AudioStorageError("Insufficient audio output capacity within this Session's 1 GiB storage limit. No paid request was submitted.");
    }
  });
}

export async function readAudioAsset(
  storageDirectory: string | undefined,
  sessionId: string,
  assetId: string,
  signal?: AbortSignal,
): Promise<{ asset: AudioAsset; bytes: Uint8Array }> {
  requireAudioStorage(storageDirectory, sessionId);
  requireSafeStorageId(assetId, "Audio asset ID");
  throwIfAborted(signal);
  await requireAudioSession(storageDirectory, sessionId);
  const directory = await bindAudioDirectory(storageDirectory, sessionId);
  const asset = directory && await readAudioAssetRecord(directory, sessionId, assetId);
  if (!asset || !directory) throw new AudioStorageError("The audio asset does not exist in this Session.");
  const job = await loadAudioJob(storageDirectory, sessionId, asset.jobId);
  if (!audioJobOwnsAssetRole(job, asset.role)) throw new AudioStorageError();
  const bytes = await readVerifiedBytes(directory, asset, signal);
  const afterRead = await readAudioAssetRecord(directory, sessionId, assetId);
  if (!isDeepStrictEqual(afterRead, asset)) throw new AudioStorageError();
  return { asset, bytes };
}

export async function readExpectedAudioAsset(
  storageDirectory: string | undefined,
  sessionId: string,
  expectedAsset: AudioAsset,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (!isAudioAsset(expectedAsset) || expectedAsset.sessionId !== sessionId) throw new AudioStorageError();
  const expected = cloneJsonValue(expectedAsset);
  const result = await readAudioAsset(storageDirectory, sessionId, expected.id, signal);
  if (!isDeepStrictEqual(result.asset, expected)) throw new AudioStorageError("The audio source changed since it was selected.");
  return result.bytes;
}

async function audioAssetReference(storageDirectory: string, sessionId: string, expected: AudioAsset) {
  requireAudioStorage(storageDirectory, sessionId); requireSafeStorageId(expected.id, "Audio asset ID");
  await requireAudioSession(storageDirectory, sessionId);
  const directory = await bindAudioDirectory(storageDirectory, sessionId);
  if (!directory || !isDeepStrictEqual(await readAudioAssetRecord(directory, sessionId, expected.id), expected)) throw new AudioStorageError();
  return { key: path.join(directory.directory, `${expected.id}.audio`), assertCurrent: async () => {
    if (!audioJobOwnsAssetRole(await loadAudioJob(storageDirectory, sessionId, expected.jobId), expected.role) ||
      !isDeepStrictEqual(await readAudioAssetRecord(directory, sessionId, expected.id), expected)) throw new AudioStorageError();
  } };
}

export async function audioAssetExport(storageDirectory: string, sessionId: string, expected: AudioAsset): Promise<SessionFileExport> {
  const reference = await audioAssetReference(storageDirectory, sessionId, expected);
  return { fileName: audioArtifactFileName(expected), mediaType: expected.mediaType, byteLength: expected.byteLength,
    open: (signal, range) => openVerifiedStoredStream({ storageDirectory, ...reference, ...(range ? { range } : {}), byteLength: expected.byteLength, sha256: expected.sha256, signal }),
  };
}

export async function retainAudioJobOutput(
  storageDirectory: string, sessionId: string, expected: AudioAsset, targetKey: string, signal: AbortSignal,
): Promise<void> {
  const { key, assertCurrent } = await audioAssetReference(storageDirectory, sessionId, expected);
  await retainMaterialReference(storageDirectory, key, targetKey, expected, signal, async () => {
    await assertCurrent();
    const job = await loadAudioJob(storageDirectory, sessionId, expected.jobId);
    if (expected.role === "source" || !job.outputAssets.some(asset => isDeepStrictEqual(asset, expected))) throw new AudioStorageError();
  });
}

export async function audioAssetWaveform(storageDirectory: string, sessionId: string, expected: AudioAsset, signal?: AbortSignal) {
  const file = await audioAssetExport(storageDirectory, sessionId, expected);
  if (file.mediaType !== "audio/wav") return undefined;
  return readStoredWaveform({ storageDirectory,
    key: path.resolve(storageDirectory, "live-smith-audio", sessionId, `${expected.id}.audio`),
    byteLength: expected.byteLength, sha256: expected.sha256, ...(signal ? { signal } : {}),
    assertCurrent: async () => { await audioAssetExport(storageDirectory, sessionId, expected); },
  });
}

export async function listAudioAssets(
  storageDirectory: string | undefined,
  sessionId: string,
  jobId?: string,
): Promise<AudioAsset[]> {
  requireAudioStorage(storageDirectory, sessionId);
  if (jobId !== undefined) requireSafeStorageId(jobId, "Audio job ID");
  const jobs = jobId === undefined ? await listAudioJobs(storageDirectory, sessionId)
    : [await loadAudioJob(storageDirectory, sessionId, jobId)];
  return listAssetsForJobs(storageDirectory, sessionId, jobs, jobId !== undefined);
}

/** One verified snapshot for callers that need both jobs and recoverable assets. */
export async function readAudioSessionState(
  storageDirectory: string, sessionId: string,
): Promise<{ jobs: AudioJob[]; assets: AudioAsset[] }> {
  const jobs = await listAudioJobs(storageDirectory, sessionId);
  return { jobs, assets: await listAssetsForJobs(storageDirectory, sessionId, jobs) };
}

async function listAssetsForJobs(
  storageDirectory: string, sessionId: string, jobs: readonly AudioJob[], oneJob = false,
): Promise<AudioAsset[]> {
  const directory = await bindAudioDirectory(storageDirectory, sessionId);
  if (!directory) return [];
  const byJobId = new Map(jobs.map((job) => [job.id, job]));
  const committed = new Map(jobs.flatMap((job) => job.outputAssets).map((asset) => [asset.id, asset]));
  const target = oneJob ? jobs[0]! : undefined;
  const wanted = target ? new Set(["source", ...Object.keys(AUDIO_OUTPUT_LABELS)]
    .map((role) => audioAssetId(target.id, role as AudioAsset["role"]))) : undefined;
  const assets: AudioAsset[] = [];
  const deleted = new Set((await readSessionArtifactDeletions(storageDirectory, sessionId)).filter(entry => entry.artifact.kind === "audio").map(entry => entry.artifact.id));
  for (const name of await audioDirectoryEntries(directory)) {
    if (!name.endsWith(".asset.json")) continue;
    const id = name.slice(0, -11);
    if (deleted.has(id) || wanted && !wanted.has(id)) continue;
    // Job loading already verified committed metadata against the job snapshot.
    const asset = committed.get(id) ?? await readAudioAssetRecord(directory, sessionId, id, deleted);
    const job = asset && byJobId.get(asset.jobId);
    if (!asset || !job || !audioJobOwnsAssetRole(job, asset.role)) throw new AudioStorageError();
    if (await hasAudioBlob(directory, asset)) assets.push(asset);
  }
  return assets.sort((a, b) => a.id.localeCompare(b.id));
}

async function hasAudioBlob(directory: AudioDirectoryBinding, asset: AudioAsset): Promise<boolean> {
  const info = await storedEntry(directory.storageDirectory, path.join(directory.directory, `${asset.id}.audio`));
  if (!info) return false;
  if (info.byteLength !== asset.byteLength) throw new AudioStorageError();
  return true;
}

export async function removeAudioAssetFiles(transaction: StorageTransactionContext, storageDirectory: string, sessionId: string, id: string): Promise<void> {
  requireActiveStorageTransaction(transaction, storageDirectory);
  requireSafeStorageId(id, "Audio artifact ID");
  const directory = await bindAudioDirectory(storageDirectory, sessionId);
  if (!directory) return;
  await removeStoredEntry(storageDirectory, path.join(directory.directory, `${id}.audio`));
  await removeStoredEntry(storageDirectory, path.join(directory.directory, `${id}.asset.json`));
}

export async function deleteSessionAudio(storageDirectory: string | undefined, sessionId: string): Promise<void> {
  requireSafeStorageId(sessionId, "Session ID");
  if (storageDirectory === undefined) return;
  requireAudioStorage(storageDirectory, sessionId);
  await withStorageTransaction(storageDirectory, async () => {
    const directory = await bindAudioDirectory(storageDirectory, sessionId);
    if (!directory) return;
    await removeStoredTree(storageDirectory, directory.directory);
  });
}

export async function listSessionAudioDirectoryIds(storageDirectory: string | undefined): Promise<string[]> {
  if (storageDirectory === undefined) return [];
  requireAudioStorage(storageDirectory, "startup");
  const ids = await listStoredChildren(storageDirectory, "live-smith-audio");
  if (ids.some(id => !isSafeStorageId(id))) throw new AudioStorageError();
  return ids;
}

async function readVerifiedBytes(directory: AudioDirectoryBinding, asset: AudioAsset, signal?: AbortSignal): Promise<Uint8Array> {
  const bytes = await readBoundedAudioFile(directory, `${asset.id}.audio`, asset.byteLength, signal);
  if (bytes.byteLength !== asset.byteLength || hashBytes(bytes) !== asset.sha256) throw new AudioStorageError();
  const inspection = await inspectAudioAttachment({ bytes, limits: audioAssetInspectionLimits, ...(signal ? { signal } : {}) });
  if (inspection.mediaType !== asset.mediaType || inspection.durationSeconds !== asset.durationSeconds ||
    inspection.sampleRate !== asset.sampleRate || inspection.channels !== asset.channels) throw new AudioStorageError();
  return bytes;
}

/** Immutable metadata receipts also reserve versions when their blob commit was interrupted. */
export async function listAudioAssetRecords(storageDirectory: string, sessionId: string): Promise<AudioAsset[]> {
  const directory = await bindAudioDirectory(storageDirectory, sessionId);
  if (!directory) return [];
  const records: AudioAsset[] = [];
  const deleted = new Set((await readSessionArtifactDeletions(storageDirectory, sessionId)).filter(entry => entry.artifact.kind === "audio").map(entry => entry.artifact.id));
  for (const name of await audioDirectoryEntries(directory)) {
    if (!name.endsWith(".asset.json")) continue;
    const asset = await readAudioAssetRecord(directory, sessionId, name.slice(0, -11), deleted);
    if (asset) records.push(asset);
  }
  return records;
}

export async function storedAudioAssetBytes(storageDirectory: string, sessionId: string): Promise<number> {
  const directory = await bindAudioDirectory(storageDirectory, sessionId);
  return directory ? storedAudioBytes(directory) : 0;
}

async function storedAudioBytes(directory: AudioDirectoryBinding): Promise<number> {
  let bytes = 0;
  for (const name of await audioDirectoryEntries(directory)) {
    // Include interrupted atomic blob writes, as well as metadata-less blobs.
    const temporaryId = /^\.asset_[a-f0-9]{64}\.audio\.(tmp_.*)$/s.exec(name)?.[1];
    const isTemporary = temporaryId !== undefined;
    if (!name.endsWith(".audio") && !isTemporary) continue;
    if (isTemporary
      ? !isSafeStorageId(temporaryId) || temporaryId.length <= 4
      : !isSafeStorageId(name.slice(0, -6))) throw new AudioStorageError();
    const info = await storedEntry(directory.storageDirectory, path.join(directory.directory, name));
    // A crash after opening the atomic temporary file can leave it empty.
    // Committed blobs must still contain audio, including metadata-less blobs.
    if (!info || info.byteLength < (isTemporary ? 0 : 1) || info.byteLength > MAX_AUDIO_ASSET_BYTES) throw new AudioStorageError();
    bytes += info.byteLength;
  }
  return bytes;
}

function hashBytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
