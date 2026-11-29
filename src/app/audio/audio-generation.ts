import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { setTimeout, clearTimeout } from "node:timers";
import { isDeepStrictEqual } from "node:util";
import { parseRetrievalClipIds } from "../../agent/music-tools.js";
import {
  AUDIO_OUTPUT_LABELS, audioJobRemoteSettled,
  AudioSubmissionNotStartedError,
  type AudioGenerationAdapter, type AudioGenerationRequest, type AudioJob,
  type GeneratedAudioOutput, type RemoteAudioStatus,
} from "../../audio-services/contracts.js";
import { isGeneratedAudioOutputRole } from "../../audio-services/audio-output.js";
import { exceedsAudioPromptLimit, musicPromptCharacterLimit } from "../../audio-services/prompt.js";
import { AttachmentProcessingError } from "../../attachments/contracts.js";
import { createHostAbortController, throwIfAborted, waitForPromiseWithSignal } from "../../runtime/host.js";
import { audioAssetId, listAudioJobs, loadAudioJob, updateAudioJob } from "../../storage/audio-jobs.js";
import { assertAudioOutputCapacity, saveAudioAsset } from "../../storage/audio-assets.js";
import { createSessionAudioJob, acquireAudioJob, boundedAudioMessage, deletedAudioOutputIds, reconcileLocalAudioJob, safeAudioFailure } from "./audio-job-runtime.js";
import {
  integrationConnectionFingerprint, integrationConnectionSecret, resolveIntegrationConnection,
  SUNOAPI_RESUME_CONNECTION_REQUIRED, type RuntimeIntegrationConnection,
} from "../plugins/integration-connections.js";
import type { AudioProcessingContext } from "./audio-processing.js";
import { audioMessage as m } from "./audio-messages.js";
import { builtInAudioPlugin } from "../../plugins/builtins/index.js";
import { audioPluginDefinition, pluginGenerationAdapter } from "../plugins/built-in-plugin-runtime.js";

export async function generateAudio(
  context: AudioProcessingContext, serviceId: string, request: AudioGenerationRequest,
): Promise<AudioJob> {
  throwIfAborted(context.signal);
  const settings = await resolveIntegrationConnection(context.storageDirectory, serviceId, request.operation, context.admittedConnections);
  const plugin = audioPluginDefinition(context, settings);
  const capability = plugin.audio;
  const musicOptions = "options" in request ? request.options : undefined;
  if (musicOptions &&
    !capability.customMusic) throw new Error("This service does not support custom music parameters.");
  if (musicOptions &&
    Object.keys(musicOptions).some((field) => field !== "mode" &&
      !capability.customMusicOptions?.includes(field as never))) {
    throw new Error("This service does not support one or more custom music parameters.");
  }
  if (musicOptions &&
    capability.requiredCustomMusicOptions?.some((field) => musicOptions[field] === undefined)) {
    throw new Error("This service requires another custom music parameter.");
  }
  if (request.operation === "generate_music" &&
    exceedsAudioPromptLimit(request.prompt, musicPromptCharacterLimit(capability, request.instrumental))) {
    throw new Error("The music prompt exceeds this service's supported limit.");
  }
  if (request.operation === "generate_music" && request.instrumental && settings.modelId &&
    capability.instrumentalUnsupportedModelIds?.includes(settings.modelId)) {
    throw new Error("The selected model does not support instrumental generation.");
  }
  if (request.operation === "generate_music" && !request.instrumental && settings.modelId &&
    capability.instrumentalOnlyModelIds?.includes(settings.modelId)) {
    throw new Error("The selected model supports instrumental generation only.");
  }
  if (request.operation === "generate_music" && request.durationSeconds !== undefined) {
    const range = capability.musicDuration;
    if (!range) throw new Error("This service does not support an explicit music duration.");
    if (request.durationSeconds < range.minimumSeconds ||
      request.durationSeconds > range.maximumSeconds) {
      throw new Error("The music duration is outside this service's supported range.");
    }
    const fixed = settings.modelId &&
      capability.fixedMusicDurationSecondsByModel?.[settings.modelId];
    if (fixed !== undefined && request.durationSeconds !== fixed) {
      throw new Error(`The selected model has a fixed ${fixed}-second music duration.`);
    }
  }
  plugin.validateGenerationRequest?.(settings, request);
  const adapter = pluginGenerationAdapter(context, settings);
  if (capability.outputCollection !== "explicit") await assertAudioOutputCapacity(context.storageDirectory, context.sessionId,
    request.operation === "get_whole_song" || request.operation === "finish_music_replacement" ? 1 : capability.generationOutputCount);
  const modelId = plugin.generationModelId ? plugin.generationModelId(settings, request)
    : request.operation !== "generate_sound_effect" ? settings.modelId : undefined;
  const job = await createSessionAudioJob(context.storageDirectory, context.sessionId, {
    provider: settings.provider, serviceId: settings.id, operation: request.operation,
    ...(modelId ? { modelId } : {}),
    ...(musicOptions?.title?.trim()
      ? { title: musicOptions.title } : {}),
    connectionFingerprint: integrationConnectionFingerprint(settings), stems: [],
    ...(context.artifactSource ? { artifactSource: context.artifactSource } : {}),
  });
  const release = acquireAudioJob(context.storageDirectory, job.id);
  try { return await runGeneration(context, job, settings, adapter, request); }
  finally { release(); }
}

export async function retrieveMusic(
  context: AudioProcessingContext, serviceId: string, clipIds: readonly string[],
): Promise<AudioJob> {
  const ids = parseRetrievalClipIds(clipIds).sort();
  throwIfAborted(context.signal);
  const settings = await resolveIntegrationConnection(context.storageDirectory, serviceId, "retrieve_music", context.admittedConnections);
  const fingerprint = integrationConnectionFingerprint(settings);
  const expectedOutputs: NonNullable<AudioJob["expectedOutputs"]> = ids.map((key, index) =>
    Object.freeze({ key, role: index === 0 ? "music" : "music_alternative" }));
  Object.freeze(expectedOutputs);
  // Exclude duplicate selections before a job ID exists, using the same owner
  // mechanism as Resume. The real job lock also excludes concurrent recovery.
  const releaseSelection = acquireAudioJob(context.storageDirectory, `retrieve:${context.sessionId}:${serviceId}:${ids.join(",")}`);
  try {
    const matching = (await listAudioJobs(context.storageDirectory, context.sessionId)).filter((job) =>
      job.provider === settings.provider && job.serviceId === serviceId && job.remoteTaskId === ids[0] &&
      isDeepStrictEqual(job.expectedOutputs, expectedOutputs));
    let job = matching.find((entry) => entry.connectionFingerprint === fingerprint);
    if (!job && matching.length) throw new Error("This audio job belongs to a different service connection. Restore that connection to retrieve it.");
    if (!job) {
      throwIfAborted(context.signal);
      job = await createSessionAudioJob(context.storageDirectory, context.sessionId, {
        provider: settings.provider, serviceId, operation: "retrieve_music", connectionFingerprint: fingerprint, stems: [],
      }, { remoteTaskId: ids[0]!, expectedOutputs });
    }
    const release = acquireAudioJob(context.storageDirectory, job.id);
    try {
      job = await loadAudioJob(context.storageDirectory, context.sessionId, job.id);
      if (job.status === "completed" || job.status === "cancelled") return job;
      job = await reconcileLocalAudioJob(context.storageDirectory, context.sessionId, job, context.signal);
      if (job.status === "completed" || audioJobRemoteSettled(job)) return job;
      await resolveIntegrationConnection(context.storageDirectory, serviceId, "retrieve_music", [settings]);
      return await runGeneration(context, job, settings, pluginGenerationAdapter(context, settings));
    } finally { release(); }
  } finally { releaseSelection(); }
}

export async function resumeAudioGeneration(context: AudioProcessingContext, job: AudioJob): Promise<AudioJob> {
  if (audioJobRemoteSettled(job)) return job;
  const settings = await resolveIntegrationConnection(context.storageDirectory, job.serviceId, job.operation, undefined, job);
  if (settings.provider !== job.provider || integrationConnectionFingerprint(settings) !== job.connectionFingerprint) {
    if (job.provider === "sunoapi") throw new Error(SUNOAPI_RESUME_CONNECTION_REQUIRED);
    throw new Error("This audio job belongs to a different service connection. Restore that connection to retrieve it.");
  }
  const { modelId: _currentModel, ...connection } = settings;
  const adapter = pluginGenerationAdapter(context, { ...connection, ...(job.modelId ? { modelId: job.modelId } : {}) });
  return runGeneration(context, job, settings, adapter);
}

/** An explicit confirmation authorizes collection of exactly one observed output. */
export async function downloadAudioOutput(
  context: AudioProcessingContext, jobId: string, outputKey: string,
): Promise<AudioJob> {
  throwIfAborted(context.signal);
  const release = acquireAudioJob(context.storageDirectory, jobId);
  try {
    let job = await loadAudioJob(context.storageDirectory, context.sessionId, jobId);
    const selected = job.expectedOutputs?.find((output) => output.key === outputKey);
    if (builtInAudioPlugin(job.provider).audio.outputCollection !== "explicit" || !selected) throw new Error("This output is not part of the original audio job.");
    const deleted = await deletedAudioOutputIds(context.storageDirectory, context.sessionId);
    if (deleted.has(audioAssetId(job.id, selected.role))) throw new Error("This audio output was deleted.");
    job = await reconcileLocalAudioJob(context.storageDirectory, context.sessionId, job, context.signal);
    if (job.outputAssets.some((asset) => asset.role === selected.role)) return job;
    if (job.status === "cancelled" || !job.remoteOutputs?.some((output) => output.key === selected.key && output.role === selected.role)) {
      throw new Error("This output has not been observed complete. Resume its existing job before downloading.");
    }
    const settings = await resolveIntegrationConnection(context.storageDirectory, job.serviceId, job.operation, context.admittedConnections);
    if (settings.provider !== job.provider || integrationConnectionFingerprint(settings) !== job.connectionFingerprint) {
      throw new Error("This audio job belongs to a different service connection. Restore that connection to retrieve it.");
    }
    const update = async (patch: Parameters<typeof updateAudioJob>[3]) => {
      job = await updateAudioJob(context.storageDirectory, context.sessionId, job.id, patch);
    };
    try {
      await assertAudioOutputCapacity(context.storageDirectory, context.sessionId, 1);
      await context.onProgress?.(m("Downloading the selected audio output"));
      const currentSettings = await resolveIntegrationConnection(context.storageDirectory, settings.id, job.operation, [settings]);
      throwIfAborted(context.signal);
      const adapter = pluginGenerationAdapter(context, currentSettings, true);
      if (!adapter.downloadSelected) throw new Error("This service cannot download the selected output.");
      await update({ status: "collecting", message: m("Downloading the selected audio output") });
      throwIfAborted(context.signal);
      const bytes = await adapter.downloadSelected(selected, context.signal, (signal, authorize) => {
        if (!context.withDownloadAuthorization) throw new Error("Download authorization requires the connection lifecycle fence.");
        return context.withDownloadAuthorization(signal, async () => {
          await resolveIntegrationConnection(context.storageDirectory, currentSettings.id, job.operation, [currentSettings]);
          throwIfAborted(signal);
          // The provider calls this only at the actual allowance boundary. Keep
          // token minting and the complete POST inside the same settings lease.
          return authorize();
        });
      });
      throwIfAborted(context.signal);
      const asset = await saveAudioAsset(context.storageDirectory, context.sessionId, {
        jobId: job.id, role: selected.role, label: AUDIO_OUTPUT_LABELS[selected.role],
        bytes, origin: { kind: "generated" }, signal: context.signal,
      });
      const outputAssets = [...job.outputAssets, asset];
      const complete = job.expectedOutputs!.every((entry) => deleted.has(audioAssetId(job.id, entry.role)) || outputAssets.some((saved) => saved.role === entry.role));
      await retryLocalCommit(() => update({ outputAssets, status: complete ? "completed" : "partial",
        message: m(job.failedOutputKeys?.length
          ? "Audio is saved in this Session. Some confirmed outputs failed to generate. Importing into Live is a separate scoped operation."
          : "Audio is saved in this Session. Importing into Live is a separate scoped operation.") }));
    } catch (error) {
      await update({ status: job.outputAssets.length ? "partial" : "ready",
        message: context.signal.aborted
          ? m("Local download stopped. Download authorization may have consumed an allowance. No automatic retry will occur.")
          : safeAudioFailure(error, integrationConnectionSecret(settings)) });
      throwIfAborted(context.signal);
    }
    return job;
  } finally { release(); }
}

function confirmedGenerationOutputs(
  job: AudioJob, remote: Extract<RemoteAudioStatus, { status: "completed" }>,
): NonNullable<AudioJob["expectedOutputs"]> {
  const roles = (job.expectedOutputs ?? remote.outputs).map((output) => output.role);
  if (roles.some((role) => !isGeneratedAudioOutputRole(role))) throw new Error("Unexpected generated audio role.");
  if (!job.expectedOutputs && job.outputAssets.length) {
    throw new Error("This historical partial result has no saved remote output identities. Existing audio is retained, but missing files cannot be safely matched.");
  }
  const expectedOutputs = job.expectedOutputs ?? remote.outputs.map(({ key, role }) => ({ key, role: role as GeneratedAudioOutput["role"] }));
  const returned = new Set(remote.outputs.map((output) => output.key));
  const failed = remote.failedOutputKeys ?? [];
  if (returned.size !== remote.outputs.length || new Set(failed).size !== failed.length ||
    failed.some((key) => returned.has(key) || !expectedOutputs.some((output) => output.key === key)) ||
    remote.outputs.some((output) => !expectedOutputs.some((expected) => expected.key === output.key && expected.role === output.role)) ||
    expectedOutputs.some((output) => !returned.has(output.key) && !failed.includes(output.key))) {
    throw new Error("The confirmed audio output identities changed.");
  }
  return expectedOutputs;
}

async function runGeneration(
  context: AudioProcessingContext, initial: AudioJob, settings: RuntimeIntegrationConnection,
  adapter: AudioGenerationAdapter, request?: AudioGenerationRequest,
): Promise<AudioJob> {
  let job = initial;
  const deleted = await deletedAudioOutputIds(context.storageDirectory, context.sessionId);
  const explicitCollection = audioPluginDefinition(context, settings).audio.outputCollection === "explicit";
  let acceptedTaskId = initial.remoteTaskId;
  let acceptedOutputs = initial.expectedOutputs;
  let hasCompleteAudio = false;
  let submissionStarted = false;
  const update = async (patch: Parameters<typeof updateAudioJob>[3]) => {
    job = await updateAudioJob(context.storageDirectory, context.sessionId, job.id, patch);
  };
  const save = async (output: GeneratedAudioOutput, preserveCompleted = false) => {
    if (deleted.has(audioAssetId(job.id, output.role)) || job.outputAssets.some((asset) => asset.role === output.role)) return;
    const persist = () => saveAudioAsset(context.storageDirectory, context.sessionId, {
      jobId: job.id, role: output.role,
      label: AUDIO_OUTPUT_LABELS[output.role],
      bytes: output.bytes, origin: { kind: "generated" },
      // A complete paid result may race Stop. Persist that result, without
      // authorizing another remote request or a Live mutation.
      signal: preserveCompleted ? createHostAbortController().signal : context.signal,
    });
    const asset = preserveCompleted ? await retryLocalCommit(persist) : await persist();
    await retryLocalCommit(() => update({ outputAssets: [...job.outputAssets, asset] }));
  };
  try {
    if (request) {
      await context.onProgress?.(m(request.operation === "generate_sound_effect" ? "Generating a sound effect" : "Preparing music generation"));
      throwIfAborted(context.signal);
      await adapter.prepare?.(request, context.signal);
      const markSubmitting = async () => {
        await update({ status: "submitting", message: m("Waiting for the audio service. Do not submit duplicates.") });
        throwIfAborted(context.signal);
        submissionStarted = true;
      };
      const submit = async () => {
        await resolveIntegrationConnection(context.storageDirectory, settings.id, request.operation, [settings]);
        throwIfAborted(context.signal);
        if (adapter.submissionAuthorization !== "adapter") await markSubmitting();
        return adapter.submit(request, context.signal, markSubmitting);
      };
      const authorize = adapter.submissionAuthorization === "adapter" ? undefined : context.withGenerationAuthorization;
      const result = authorize ? await authorize(context.signal, submit) : await submit();
      if (result.kind === "audio") {
        hasCompleteAudio = true;
        for (const output of result.outputs) await save(output, true);
        if (!job.outputAssets.length) throw new Error("The audio service returned no usable output.");
        await retryLocalCommit(() => update({ status: "completed", message: m("Audio is saved in this Session. Importing into Live is a separate scoped operation.") }));
        return job;
      }
      acceptedTaskId = result.taskId;
      acceptedOutputs = result.expectedOutputs;
      await retryLocalCommit(() => update({ remoteTaskId: result.taskId,
        ...(acceptedOutputs ? { expectedOutputs: acceptedOutputs } : {}), status: "running" }));
    }
    throwIfAborted(context.signal);
    if (!acceptedTaskId || !adapter.inspect || !explicitCollection && !adapter.download) {
      throw new Error("This generation has no resumable remote task. It will not be submitted again automatically.");
    }
    const deadline = performance.now() + 30 * 60_000;
    for (;;) {
      throwIfAborted(context.signal);
      const remote = await adapter.inspect(acceptedTaskId, context.signal, acceptedOutputs);
      if (remote.status === "failed" || remote.status === "cancelled") {
        await update({ remoteTaskTerminal: remote.status,
          status: job.remoteOutputs?.length ? job.outputAssets.length ? "partial" : "ready"
          : remote.status === "cancelled" ? "cancelled" : job.outputAssets.length ? "partial" : "failed",
          message: remote.status === "failed" ? remote.message : m("The audio service confirmed cancellation.") });
        return job;
      }
      if (remote.status === "completed") {
        const expectedOutputs = confirmedGenerationOutputs(job, remote);
        const roles = expectedOutputs.map((output) => output.role);
        const failed = remote.failedOutputKeys ?? [];
        acceptedOutputs = expectedOutputs;
        if (explicitCollection) {
          const successful = new Set([...job.remoteOutputs ?? [], ...remote.outputs].map((output) => output.key));
          const remoteOutputs = expectedOutputs.filter((output) => successful.has(output.key));
          await retryLocalCommit(() => update({ expectedOutputs, remoteOutputs,
            ...(failed.length ? { failedOutputKeys: failed } : {}),
            status: job.outputAssets.length ? "partial" : remoteOutputs.length ? "ready" : "failed",
            message: remoteOutputs.length
              ? m(failed.length
                ? "Audio is ready online, but some confirmed outputs failed to generate. Preview or download an available version."
                : "Audio is ready online. Preview a version or save it to this Session before a separate scoped Live import.")
              : m("The service failed to generate the confirmed outputs.") }));
          throwIfAborted(context.signal);
          return job;
        }
        await retryLocalCommit(() => update({ status: "collecting", expectedOutputs,
          ...(failed.length ? { failedOutputKeys: failed } : {}) }));
        const failures: string[] = failed.length ? ["The service failed to generate one or more confirmed outputs."] : [];
        for (const output of remote.outputs) {
          if (deleted.has(audioAssetId(job.id, output.role)) || job.outputAssets.some((asset) => asset.role === output.role)) continue;
          throwIfAborted(context.signal);
          let bytes: Uint8Array;
          try { bytes = await adapter.download!(output, context.signal); }
          catch (error) {
            throwIfAborted(context.signal);
            failures.push(`${output.role}: ${safeAudioFailure(error, integrationConnectionSecret(settings))}`);
            continue;
          }
          try { await save({ role: output.role as GeneratedAudioOutput["role"], bytes }); }
          catch (error) {
            throwIfAborted(context.signal);
            if (!(error instanceof AttachmentProcessingError)) throw error;
            failures.push(`${output.role}: ${safeAudioFailure(error, integrationConnectionSecret(settings))}`);
          }
        }
        const missing = roles.filter((role) => !deleted.has(audioAssetId(job.id, role)) && !job.outputAssets.some((asset) => asset.role === role));
        await retryLocalCommit(() => update({ status: missing.length ? job.outputAssets.length ? "partial" : "interrupted" : "completed",
          message: missing.length
            ? m("Generated audio is not fully downloaded. Resume to retrieve missing files without another generation. {details}", { details: boundedAudioMessage(failures.join("; ")) })
            : m("Audio is saved in this Session. Importing into Live is a separate scoped operation.") }));
        return job;
      }
      await context.onProgress?.(m("Waiting for generated audio"));
      if (performance.now() >= deadline) {
        await update({ status: "interrupted", message: m("Stopped waiting. Resume this job to check its existing remote task.") });
        return job;
      }
      if (context.wait) await context.wait(context.signal);
      else await delay(3_000, undefined, { signal: context.signal });
    }
  } catch (error) {
    let recordingFailure: unknown;
    try {
      await update({
        ...(acceptedTaskId ? { remoteTaskId: acceptedTaskId } : {}),
        ...(acceptedOutputs ? { expectedOutputs: acceptedOutputs } : {}),
        status: job.outputAssets.length ? "partial" : job.remoteOutputs?.length ? "ready" : acceptedTaskId || hasCompleteAudio ? "interrupted"
          : !(error instanceof AudioSubmissionNotStartedError) && (submissionStarted || initial.status === "submitting" || initial.status === "unknown") ? "unknown"
          : context.signal.aborted ? "interrupted" : "failed",
        message: context.signal.aborted
          ? m("Local audio generation stopped. This does not confirm service-side cancellation or a credit refund. No automatic resubmission will occur.")
          : safeAudioFailure(error, integrationConnectionSecret(settings)),
      });
    } catch (failure) { recordingFailure = failure; }
    finally {
      if ((context.signal.aborted || recordingFailure) && acceptedTaskId && adapter.cancel) {
        const controller = createHostAbortController();
        const timer = setTimeout(() => controller.abort(), 3_000);
        try { await waitForPromiseWithSignal(adapter.cancel(acceptedTaskId, controller.signal), controller.signal); }
        catch { /* A later status read is required to confirm remote cancellation. */ }
        finally { clearTimeout(timer); }
      }
    }
    if (recordingFailure) throw recordingFailure;
    throwIfAborted(context.signal);
    return job;
  }
}

async function retryLocalCommit<T>(commit: () => Promise<T>): Promise<T> {
  try { return await commit(); }
  catch {
    // Reconcile a one-time or unknown local commit using exactly the same
    // immutable receipt. This helper never wraps a provider request.
    return commit();
  }
}
