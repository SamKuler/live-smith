import { invalidateSessionState } from "../session/session-state-events.js";
import type { MidiFileSettings } from "../../attachments/midi-file-settings.js";
import { isSessionArtifactDeleted } from "../../storage/artifact-deletions.js";
import { interactiveStorage } from "./interactive-storage.js";
import { combineHostAbortSignals, createHostAbortController, throwIfAborted } from "../../runtime/host.js";
import { createStorageId } from "../../storage/id.js";
import { assertToolMidiPublicationCapacity, publishToolMidiArtifact, readMidiArtifact, type MidiPublication } from "../../storage/midi-artifacts.js";
import { listSessions } from "../../storage/sessions.js";
import { completeToolRunReceipt, readToolArtifact, readToolRunReceipt, saveToolRunReceipt, type ToolRunReceipt } from "../../storage/tool-artifacts.js";
import { isToolSeed, type JsonObject, type ToolMidiSnapshot } from "../../tools/contracts.js";
import { generatedMidiFile } from "../../tools/midi-timing.js";
import { parseToolParameters, snapshotToolParameters } from "../../tools/parameters.js";
import { sessionMutationFence } from "../session/session-fences.js";
import { sessionMutationFenceKey } from "../session/session-mutation-fence.js";
import { finalizeInteractiveMidi, interactiveMidiInput, validateInteractiveMidi } from "./interactive-midi.js";
import type { InteractiveAlgorithmRunner } from "./interactive-runner.js";
import type { InteractiveToolResult } from "../../tools/author-contract.js";

export interface InteractivePreviewRequest { parameters: JsonObject; seed: number; inputArtifactId?: string }
export type InteractivePreviewResult = Omit<InteractiveToolResult, "saved">;
export interface InteractiveSavedResult extends MidiPublication { runId: string; receiptStatus: "pending" | "completed" }
type RunResult = InteractivePreviewResult & { inputArtifactId?: string; outputMidiId: string; label: string };
export interface InteractiveToolAuthority {
  storageDirectory: string; sessionId: string; projectKey: string;
  assertLiveSetCurrent(): void; signal?: AbortSignal;
}

export async function assertInteractiveToolAuthority(authority: InteractiveToolAuthority): Promise<void> {
  throwIfAborted(authority.signal);
  authority.assertLiveSetCurrent();
  if (!(await interactiveStorage(() => listSessions(authority.storageDirectory, authority.projectKey), authority.signal)).some(session => session.id === authority.sessionId && !session.archivedAt)) {
    throw new Error("That Session is not available in this Live Set.");
  }
  authority.assertLiveSetCurrent();
  throwIfAborted(authority.signal);
}

/** One immutable source and Session owner; mutable controls are snapshotted at run admission. */
export async function createInteractiveToolInstance(options: InteractiveToolAuthority & {
  toolArtifactId: string; runner: InteractiveAlgorithmRunner;
  /** Only request executors already holding the Session fence may set this. */
  sessionFenceOwned?: boolean;
}) {
  const input = { ...options };
  const publicationSource = Symbol("interactive-tool-publication");
  await assertInteractiveToolAuthority(input);
  const saved = await interactiveStorage(() => readToolArtifact(input.storageDirectory, input.sessionId, input.toolArtifactId), input.signal);
  let closed = false, epoch = 0;
  let active: { controller: AbortController; done: Promise<InteractivePreviewResult> } | undefined;
  let result: RunResult | undefined;
  let saving: { resultId: string; controller: AbortController; done: Promise<InteractiveSavedResult> } | undefined;
  const assertSource = async () => {
    if (await interactiveStorage(() => isSessionArtifactDeleted(input.storageDirectory, input.sessionId, { kind: "tool", id: input.toolArtifactId }), input.signal)) {
      throw new Error("This tool was deleted.");
    }
  };
  const assertOpen = () => { if (closed) throw new Error("This tool instance is closed."); };
  const stop = async () => { ++epoch; result = undefined; active?.controller.abort(); saving?.controller.abort(); await active?.done.catch(() => {}); };
  const withFence = <T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> => input.sessionFenceOwned ? operation()
    : sessionMutationFence.run(sessionMutationFenceKey(input.storageDirectory, input.sessionId), signal, operation);
  const publish = async (receipt: ToolRunReceipt): Promise<InteractiveSavedResult> => {
    // A confirmed durable receipt accepts Save. Stop affects later previews; accepted publication
    // retains its Session fence and verifies the actual Set/Session independently of request cancellation.
    await assertInteractiveToolAuthority({ storageDirectory: input.storageDirectory, sessionId: input.sessionId,
      projectKey: input.projectKey, assertLiveSetCurrent: input.assertLiveSetCurrent });
    const { bytes } = validateInteractiveMidi(receipt.output, receipt.midiFile, true);
    const publication = await interactiveStorage(() => publishToolMidiArtifact(input.storageDirectory, input.sessionId, {
      id: receipt.outputMidiId, toolArtifactId: receipt.toolArtifactId, runId: receipt.id, label: receipt.outputLabel, bytes,
      signal: createHostAbortController().signal, assertCurrent: input.assertLiveSetCurrent, projectKey: input.projectKey,
    }));
    // A committed MIDI remains saved even if its request is stopped before receipt completion.
    let receiptStatus: "pending" | "completed" = "completed";
    try { await completeToolRunReceipt(input.storageDirectory, input.sessionId, receipt.id, { projectKey: input.projectKey, assertCurrent: input.assertLiveSetCurrent }); }
    catch { receiptStatus = "pending"; }
    invalidateSessionState(input.storageDirectory, { sessionId: input.sessionId, source: publicationSource });
    return { ...publication, runId: receipt.id, receiptStatus };
  };
  return {
    artifact: JSON.parse(JSON.stringify(saved.artifact)) as typeof saved.artifact,
    definition: JSON.parse(JSON.stringify(saved.definition)) as typeof saved.definition,
    preview(request: InteractivePreviewRequest): Promise<InteractivePreviewResult> {
      assertOpen();
      const ownEpoch = ++epoch;
      const previous = active, previousSave = saving;
      previous?.controller.abort(); previousSave?.controller.abort(); result = undefined;
      const parameters = parseToolParameters(saved.definition.parametersSchema, snapshotToolParameters(request.parameters));
      if (!isToolSeed(request.seed)) throw new Error("Choose an unsigned 32-bit seed.");
      const seed = request.seed, inputArtifactId = request.inputArtifactId;
      const controller = createHostAbortController();
      const signal = input.signal ? combineHostAbortSignals([controller.signal, input.signal]) : controller.signal;
      const done = (async () => {
        await previous?.done.catch(() => {});
        await previousSave?.done.catch(() => {});
        throwIfAborted(signal); assertOpen();
        await assertInteractiveToolAuthority({ ...input, signal });
        await assertSource();
        let snapshot: ToolMidiSnapshot | null = null;
        let midiFile: MidiFileSettings;
        if (saved.definition.inputKind === "midi") {
          if (!inputArtifactId) throw new Error("Choose a MIDI artifact from this Session.");
          const source = await interactiveStorage(() => readMidiArtifact(input.storageDirectory, input.sessionId, inputArtifactId, signal), signal);
          ({ snapshot, midiFile } = interactiveMidiInput(source.parsed, source.bytes));
        } else {
          if (inputArtifactId !== undefined) throw new Error("This tool does not accept MIDI input.");
          midiFile = generatedMidiFile(saved.definition);
        }
        const output = finalizeInteractiveMidi(await input.runner.run({ source: saved.definition.source,
          parameters, seed, timing: { ticksPerQuarterNote: midiFile.ticksPerQuarterNote }, input: snapshot ? JSON.parse(JSON.stringify(snapshot)) : null, signal }), midiFile, snapshot !== null).snapshot;
        throwIfAborted(signal); assertOpen();
        await assertInteractiveToolAuthority({ ...input, signal });
        await assertSource();
        if (ownEpoch !== epoch) throw new Error("This preview was replaced.");
        result = { resultId: createStorageId("run"), output, midiFile, parameters, seed, input: snapshot,
          ...(inputArtifactId ? { inputArtifactId } : {}), outputMidiId: createStorageId("midi"), label: saved.artifact.label };
        return { resultId: result.resultId, input: snapshot ? JSON.parse(JSON.stringify(snapshot)) : null,
          output: JSON.parse(JSON.stringify(output)), midiFile: JSON.parse(JSON.stringify(midiFile)), parameters: snapshotToolParameters(parameters), seed };
      })();
      active = { controller, done };
      void done.finally(() => { if (active?.done === done) active = undefined; }).catch(() => {});
      return done;
    },
    save(resultId: string): Promise<InteractiveSavedResult> {
      assertOpen();
      if (!result || result.resultId !== resultId) return Promise.reject(new Error("Choose this instance's current preview result."));
      if (saving) return saving.resultId === resultId ? saving.done : Promise.reject(new Error("Another result is being saved."));
      const captured = result;
      const { bytes } = validateInteractiveMidi(captured.output, captured.midiFile, true);
      const controller = createHostAbortController();
      const signal = input.signal ? combineHostAbortSignals([input.signal, controller.signal]) : controller.signal;
      const done = withFence(signal, async () => {
        assertOpen();
        await assertInteractiveToolAuthority({ ...input, signal });
        await interactiveStorage(() => assertToolMidiPublicationCapacity(input.storageDirectory, input.sessionId, captured.outputMidiId, bytes.byteLength), signal);
        const receipt = await interactiveStorage(() => saveToolRunReceipt(input.storageDirectory, input.sessionId, {
          id: captured.resultId, toolArtifactId: input.toolArtifactId, parameters: captured.parameters, seed: captured.seed,
          ...(captured.inputArtifactId ? { inputSource: { kind: "artifact", id: captured.inputArtifactId } as const } : {}),
          input: captured.input, output: captured.output, midiFile: captured.midiFile, outputMidiId: captured.outputMidiId, outputLabel: captured.label,
          signal, projectKey: input.projectKey, assertCurrent: input.assertLiveSetCurrent,
        }), signal);
        return publish(receipt);
      });
      saving = { resultId, controller, done };
      void done.finally(() => { if (saving?.done === done) saving = undefined; }).catch(() => {});
      return done;
    },
    recover(runId: string): Promise<InteractiveSavedResult> {
      assertOpen();
      if (saving) return saving.resultId === runId ? saving.done : Promise.reject(new Error("Another result is being saved."));
      const controller = createHostAbortController();
      const signal = input.signal ? combineHostAbortSignals([input.signal, controller.signal]) : controller.signal;
      const done = withFence(signal, async () => {
        assertOpen();
        await assertInteractiveToolAuthority({ ...input, signal });
        const receipt = await interactiveStorage(() => readToolRunReceipt(input.storageDirectory, input.sessionId, runId), signal);
        if (receipt.toolArtifactId !== input.toolArtifactId) throw new Error("Choose a run of this exact tool version.");
        return publish(receipt);
      });
      saving = { resultId: runId, controller, done };
      void done.finally(() => { if (saving?.done === done) saving = undefined; }).catch(() => {});
      return done;
    },
    stop,
    async close() { closed = true; await stop(); await saving?.done.catch(() => {}); },
  };
}
