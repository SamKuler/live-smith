import { Buffer } from "node:buffer";
import type { AudioJob } from "../../audio-services/contracts.js";
import { readSessionArtifactDeletions } from "../../storage/artifact-deletions.js";
import { builtInAudioPlugin } from "../../plugins/builtins/index.js";
import { listAudioAssets, readExpectedAudioAsset } from "../../storage/audio-assets.js";
import { audioAssetId, createAudioJob, listAudioJobs, updateAudioJob } from "../../storage/audio-jobs.js";
import { isStorageCommitOutcomeUnknownError } from "../../storage/persistence.js";
import { storageScopeKey } from "../../storage/scope.js";
import { sessionErrorMessage } from "../chat/error-routing.js";
import { audioMessage as m } from "./audio-messages.js";
import { invalidateSessionState } from "../session/session-state-events.js";

const activeJobs = new Map<string | symbol, Set<string>>();
const jobSource = Symbol("audio-jobs");

/** A first saved job keeps recovery tools available even if its connection was removed during admission. */
export async function createSessionAudioJob(...args: Parameters<typeof createAudioJob>): Promise<AudioJob> {
  const [storageDirectory, sessionId] = args;
  const firstJob = (await listAudioJobs(storageDirectory, sessionId)).length === 0;
  const notify = () => {
    if (firstJob) invalidateSessionState(storageDirectory, { sessionId, source: jobSource, target: "tools" });
  };
  try {
    const job = await createAudioJob(...args);
    notify();
    return job;
  } catch (error) {
    if (isStorageCommitOutcomeUnknownError(error)) notify();
    throw error;
  }
}

export function audioJobIsActive(storageDirectory: string | undefined, jobId: string): boolean {
  return activeJobs.get(storageScopeKey(storageDirectory))?.has(jobId) ?? false;
}

export function acquireAudioJob(storageDirectory: string | undefined, jobId: string): () => void {
  const key = storageScopeKey(storageDirectory);
  const owned = activeJobs.get(key) ?? new Set<string>();
  if (owned.has(jobId)) throw new Error("This audio job is already running.");
  owned.add(jobId);
  activeJobs.set(key, owned);
  return () => {
    owned.delete(jobId);
    if (!owned.size) activeJobs.delete(key);
  };
}

export async function deletedAudioOutputIds(storageDirectory: string | undefined, sessionId: string): Promise<Set<string>> {
  if (!storageDirectory) return new Set();
  return new Set((await readSessionArtifactDeletions(storageDirectory, sessionId))
    .filter(entry => entry.artifact.kind === "audio").map(entry => entry.artifact.id));
}

export function audioJobOutputRoles(job: AudioJob) {
  return job.operation === "separate_stems" ? [...job.stems, "residual" as const]
    : job.expectedOutputs?.map(output => output.role) ?? job.expectedOutputRoles ??
      (builtInAudioPlugin(job.provider).audio.inlineGeneration
        ? [job.operation === "generate_sound_effect" ? "sound_effect" as const : "music" as const]
        : undefined);
}

/** The caller owns the job for the complete local-recovery/remote-resume attempt. */
export async function reconcileLocalAudioJob(
  storageDirectory: string | undefined, sessionId: string, job: AudioJob, signal: AbortSignal,
): Promise<AudioJob> {
  const deleted = await deletedAudioOutputIds(storageDirectory, sessionId);
  const assets = (await listAudioAssets(storageDirectory, sessionId, job.id)).filter((asset) => asset.role !== "source");
  // Verify against committed expectations as well as newly recovered receipts.
  // Do not silently drop an output whose file has disappeared or changed.
  const expected = new Map(assets.map((asset) => [asset.id, asset]));
  for (const asset of job.outputAssets) if (!deleted.has(asset.id)) expected.set(asset.id, asset);
  for (const asset of expected.values()) await readExpectedAudioAsset(storageDirectory, sessionId, asset, signal);
  const roles = audioJobOutputRoles(job);
  const complete = roles?.every(role => deleted.has(audioAssetId(job.id, role)) || assets.some(asset => asset.role === role));
  const remoteStatus = job.remoteOutputs?.length && job.status !== "cancelled" ? expected.size ? "partial" : "ready" : undefined;
  if (!complete && (!remoteStatus || remoteStatus === job.status) &&
    assets.every((asset) => job.outputAssets.some((existing) => existing.id === asset.id))) return job;
  return updateAudioJob(storageDirectory, sessionId, job.id, {
    outputAssets: [...expected.values()],
    ...(complete ? { status: "completed", message: m("Audio is saved in this Session. Importing into Live is a separate scoped operation.") }
      : remoteStatus ? { status: remoteStatus, message: m("Audio is ready online. Preview a version or save it to this Session before a separate scoped Live import.") } : {}),
  });
}

export function safeAudioFailure(error: unknown, key: string): string {
  return boundedAudioMessage(sessionErrorMessage(error, [key]));
}

export function boundedAudioMessage(message: string): string {
  let value = "";
  let bytes = 0;
  for (const character of message.replace(/[\u0000-\u001f\u007f]/g, " ")) {
    bytes += Buffer.byteLength(character, "utf8");
    if (bytes > 900) break;
    value += character;
  }
  return value;
}
