import { Buffer } from 'node:buffer';
import { UiMessageError, uiMessage, type UiMessage } from '../../i18n/ui-message.js';
import { TOOL_RPC_BYTES, toolOperationJson } from '../../tools/score-contract.js';
import { createInteractiveScores, type ToolScoreScope } from './interactive-scores.js';
import type { ToolScoreState } from '../../tools/score-contract.js';
import { InteractiveMidiError } from "./interactive-midi-error.js";
import { isSessionArtifactDeleted, readSessionArtifactDeletions } from "../../storage/artifact-deletions.js";
import { createHostAbortController } from "../../runtime/host.js";
import { ToolAlgorithmError, type ToolAlgorithmErrorCode } from "../../runtime/tool-algorithm-contract.js";
import { isStorageCommitOutcomeUnknownError } from "../../storage/persistence.js";
import { assertInteractiveToolAuthority, createInteractiveToolInstance, type InteractiveToolAuthority } from './interactive-instance.js';
import type { InteractiveAlgorithmRunner } from './interactive-runner.js';
import { deleteToolPreset, listToolArtifacts, listToolPresets, listToolRunReceipts, readToolPreset, readToolRunReceipt, saveToolPreset } from '../../storage/tool-artifacts.js';
import { listMidiArtifacts, readMidiArtifact } from '../../storage/midi-artifacts.js';
import { hasExactKeys, isToolSeed } from '../../tools/contracts.js';
import { parseToolParameters, snapshotToolParameters } from '../../tools/parameters.js';
import { isSafeStorageId } from '../../storage/id.js';
import { isArtifactLabel } from '../../agent/artifact-contracts.js';
import type { InteractiveToolState } from '../../tools/author-contract.js';
import { interactiveMidiInput, validateInteractiveMidi } from './interactive-midi.js';
import { interactiveStorage } from './interactive-storage.js';

export class InteractiveSaveUnknownError extends Error {
  constructor(readonly runId: string) { super("The save could not be confirmed. Choose Finish saving result to recover it."); }
}

const previewFailureMessages: Record<ToolAlgorithmErrorCode | 'missing_input', string> = {
  missing_input: 'Choose MIDI to run this tool.',
  cancelled: 'The tool run was cancelled. Run it again to restart.',
  timeout: 'The tool took too long. Try simpler settings or a shorter MIDI input.',
  memory_limit: 'The tool ran out of memory. Try simpler settings or a shorter MIDI input.',
  invalid_input: 'The tool could not process its input. Check the settings and MIDI input.',
  invalid_output: 'The tool returned an unsupported result. Revise the tool and try again.',
  algorithm_error: 'The tool algorithm failed. Revise the tool and try again.',
  process_error: 'The tool runner could not finish. Try again.',
  disposed: 'The tool runner is closed. Reopen the tool and try again.',
  busy: 'Other tools are running. Wait for them to finish and try again.',
};

export class InteractivePreviewError extends Error {
  constructor(code: ToolAlgorithmErrorCode | 'missing_input') { super(previewFailureMessages[code]); }
}

export type InteractiveWindowSnapshot = Omit<InteractiveToolState, 'error'> & { error?: UiMessage };

export async function createInteractiveWindowState(options: InteractiveToolAuthority & {
  toolArtifactId: string; runner: InteractiveAlgorithmRunner; uiLanguage?: 'system' | 'en' | 'zh-CN'; locale: 'en' | 'zh-CN';
  changed(artifactsChanged?: boolean): void; scoreChanged?(state: ToolScoreState): void;
}) {
  let instance = await createInteractiveToolInstance(options);
  const groupId = instance.artifact.version.groupId;
  let generation = 0, closed = false;
  let transitioning: 'stop' | 'input' | 'version' | undefined;
  const lifetime = createHostAbortController();
  let uiLanguage = options.uiLanguage ?? options.locale;
  let unresolvedRunId: string | undefined;
  let state: InteractiveWindowSnapshot = initial();
  function initial(): InteractiveToolState {
    return { locale: options.locale, tool: { id: instance.artifact.id, name: instance.artifact.label, version: instance.artifact.version },
      parameters: instance.definition.defaults, seed: 0, input: null, status: 'idle' };
  }
  async function check() {
    if (closed) throw new Error('Tool window closed.');
    await assertInteractiveToolAuthority(options);
    if (await isSessionArtifactDeleted(options.storageDirectory, options.sessionId, { kind: 'tool', id: instance.artifact.id })) {
      throw new Error('This tool was deleted.');
    }
  }
  const notify = (artifactsChanged = false) => { if (!closed) options.changed(artifactsChanged); };
  async function readInput(id: unknown, admitted = generation) {
    if (id === null) return null;
    if (instance.definition.inputKind !== 'midi' || !isSafeStorageId(id)) throw new Error('Choose a saved MIDI.');
    const source = await readMidiArtifact(options.storageDirectory, options.sessionId, id);
    await check(); if (admitted !== generation) throw new Error("Input replaced.");
    const { snapshot, midiFile } = interactiveMidiInput(source.parsed, source.bytes);
    return { ref: { kind: 'artifact' as const, id }, label: source.artifact.label, midi: snapshot, midiFile };
  }
  async function catalog() {
    const [tools, midi, presets, receipts, deletions] = await interactiveStorage(() => Promise.all([
      listToolArtifacts(options.storageDirectory, options.sessionId), listMidiArtifacts(options.storageDirectory, options.sessionId),
      listToolPresets(options.storageDirectory, options.sessionId, instance.artifact.id), listToolRunReceipts(options.storageDirectory, options.sessionId),
      readSessionArtifactDeletions(options.storageDirectory, options.sessionId),
    ]));
    await check();
    const deletedMidiIds = new Set(deletions.filter(entry => entry.artifact.kind === 'midi').map(entry => entry.artifact.id));
    return { versions: tools.filter(tool => tool.version.groupId === groupId).map(tool => ({ id: tool.id, name: tool.label, version: tool.version.number })),
      inputs: midi.map(item => ({ id: item.id, label: item.label })), presets,
      runs: receipts.filter(run => run.toolArtifactId === instance.artifact.id && !deletedMidiIds.has(run.outputMidiId)).map(run => ({ id: run.id, createdAt: run.createdAt, saved: midi.some(item => item.id === run.outputMidiId) })) };
  }
  // Restore controls from the latest admitted run; recovery remains an explicit user operation.
  const previous = (await listToolRunReceipts(options.storageDirectory, options.sessionId)).filter(run => run.toolArtifactId === instance.artifact.id).sort((a,b) => b.createdAt.localeCompare(a.createdAt))[0];
  if (previous) {
    const run = await readToolRunReceipt(options.storageDirectory, options.sessionId, previous.id);
    state.parameters = run.parameters; state.seed = run.seed;
    if (run.inputSource?.kind === 'artifact') state.input = await readInput(run.inputSource.id).catch(() => null);
  }
  const snapshot = () => JSON.parse(JSON.stringify(state)) as InteractiveWindowSnapshot;
  const scores = createInteractiveScores({ ...options, state: snapshot, language: () => uiLanguage, authorize: check,
    changed: value => options.scoreChanged?.(value) });
  let closeWork: Promise<void> | undefined;
  let cachedPage: Awaited<ReturnType<typeof catalog>> | undefined;
  const scoreScope = (value: unknown): ToolScoreScope => {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !hasExactKeys(value as Record<string, unknown>, ['generation', 'toolArtifactId'])) throw new Error('Invalid score frame.');
    return value as ToolScoreScope;
  };
  return {
    snapshot,
    scores,
    async reconcileArtifacts(): Promise<boolean> {
      if (closed) return false;
      const deletions = await readSessionArtifactDeletions(options.storageDirectory, options.sessionId);
      if (closed) return false;
      const unresolved = unresolvedRunId;
      const run = unresolved ? await readToolRunReceipt(options.storageDirectory, options.sessionId, unresolved) : undefined;
      if (closed) return false;
      const deleted = (kind: 'tool' | 'midi', id: string | undefined) => id !== undefined && deletions.some(entry => entry.artifact.kind === kind && entry.artifact.id === id);
      if (deleted('tool', instance.artifact.id)) return false;
      const inputDeleted = deleted('midi', state.input?.ref.id);
      const outputDeleted = deleted('midi', state.result?.saved?.artifactRef);
      let stopped: Promise<void> | undefined;
      if (inputDeleted || outputDeleted || unresolved === unresolvedRunId && deleted('midi', run?.outputMidiId)) {
        ++generation;
        if (inputDeleted) state.input = null;
        delete state.result; delete state.error; unresolvedRunId = undefined; state.status = 'idle';
        // Clear the current references before cancellation yields to another Run or source change.
        stopped = instance.stop();
      }
      notify(true);
      await stopped;
      return !closed;
    },
    language() { return uiLanguage; },
    updateLanguage(language: 'system' | 'en' | 'zh-CN') { if (uiLanguage !== language) { uiLanguage = language; scores.updateLanguage(language); notify(); } },
    async page() {
      let toolAvailable = true;
      try { await check(); } catch (error) { if (!scores.hasOwners || closed) throw error; toolAvailable = false; }
      const admitted = generation;
      const listing = toolAvailable ? await catalog() : cachedPage!;
      if (admitted !== generation) throw new Error('Source changed.');
      if (listing) cachedPage = listing;
      return { ...(unresolvedRunId ? { unresolvedRunId } : {}), uiLanguage, state: snapshot(), html: instance.definition.html,
        inputKind: instance.definition.inputKind, ...(listing ?? { versions: [], inputs: [], presets: [], runs: [] }), toolAvailable };
    },
    async operate(method: string, params: unknown, signal?: AbortSignal): Promise<unknown> {
      if (method !== 'score' && Buffer.byteLength(toolOperationJson(method, params)) > TOOL_RPC_BYTES) throw new UiMessageError(uiMessage('The tool operation exceeds the 1 MiB request limit.'));
      if (method === 'scoreFrame') return scores.activate(scoreScope(params));
      if (method === 'score') {
        if (!params || typeof params !== 'object' || Array.isArray(params) || !hasExactKeys(params as Record<string, unknown>, ['scope', 'method', 'params'])) throw new Error('Invalid score request.');
        const envelope = params as { scope: unknown; method: string; params: unknown };
        return scores.operation(scoreScope(envelope.scope), envelope.method, envelope.params);
      }
      if (method === 'scoreClipboard') {
        if (!params || typeof params !== 'object' || Array.isArray(params) || !hasExactKeys(params as Record<string, unknown>, ['scope', 'method', 'params'])) throw new Error('Invalid score request.');
        const envelope = params as { scope: unknown; method: string; params: unknown };
        return scores.clipboardOperation(scoreScope(envelope.scope), envelope.method, envelope.params);
      }
      if (method === 'scoreExportState') {
        if (!params || typeof params !== 'object' || Array.isArray(params) || !hasExactKeys(params as Record<string, unknown>, ['scope', 'params'])) throw new Error('Invalid score request.');
        const envelope = params as { scope: unknown; params: unknown };
        return scores.exportState(scoreScope(envelope.scope), envelope.params, signal);
      }
      if (method === 'prepareClose') { if (!params || typeof params !== 'object' || Array.isArray(params) || Object.keys(params).length) throw new Error('Invalid close.'); await scores.close(); return null; }
      if (method === 'state') { if (!params || typeof params !== 'object' || Array.isArray(params) || Object.keys(params).length) throw new Error('Invalid operation.'); return this.page(); }
      const source = instance;
      await check();
      if (!params || typeof params !== 'object' || Array.isArray(params)) throw new Error('Invalid operation.');
      const p = params as Record<string, unknown>;
      const exact = (keys: string[]) => { if (!hasExactKeys(p, keys)) throw new Error('Invalid operation arguments.'); };
      if (transitioning) throw new Error('Wait for the source to finish changing.');
      if (method === 'parameters') {
        exact(['parameters', 'seed']);
        const parameters = parseToolParameters(instance.definition.parametersSchema, snapshotToolParameters(p.parameters));
        if (!isToolSeed(p.seed)) throw new Error('Invalid seed.');
        state.parameters = parameters; state.seed = p.seed; notify(); return snapshot();
      }
      if (method === 'stop' || method === 'input' || method === 'version') {
        exact(method === 'stop' ? [] : ['id']);
        transitioning = method;
        try {
        const candidate = method === 'input' ? await readInput(p.id) : undefined;
        const admitted = ++generation; await instance.stop(); await check(); if (admitted !== generation) throw new Error('Operation replaced.'); delete state.result; delete state.error; state.status = 'idle';
        if (method === 'input') state.input = candidate!;
        if (method === 'version') {
          if (!isSafeStorageId(p.id)) throw new Error('Invalid version.');
          const available = await catalog();
          if (!available.versions.some(version => version.id === p.id)) throw new Error('Invalid version.');
          const next = await createInteractiveToolInstance({ ...options, toolArtifactId: p.id });
          if (admitted !== generation || closed) { await next.close(); throw new Error('Version replaced.'); }
          await instance.close(); if (admitted !== generation || closed) { await next.close(); throw new Error('Version replaced.'); } scores.retire(); instance = next; state = initial(); unresolvedRunId = undefined;
        }
        notify(); return method === 'version' ? await this.page() : snapshot();
        } finally { transitioning = undefined; notify(); }
      }
      if (method === 'run') {
        exact([]);
        if (instance.definition.inputKind === 'midi' && !state.input) throw new InteractivePreviewError('missing_input');
        const current = ++generation; state.status = 'running'; delete state.result; delete state.error; notify();
        try {
          const result = await instance.preview({ parameters: state.parameters, seed: state.seed, ...(state.input ? { inputArtifactId: state.input.ref.id } : {}) });
          await check(); if (current !== generation) throw new Error('Preview replaced.');
          state.result = result; state.status = 'ready'; notify(); return result;
        } catch (error) {
          const failure = error instanceof ToolAlgorithmError ? new InteractivePreviewError(error.code) : error;
          if (current === generation && !closed) {
            state.status = 'error';
            state.error = failure instanceof InteractiveMidiError ? failure.displayMessage
              : failure instanceof InteractivePreviewError ? failure.message : 'The preview could not finish. Review the parameters and try again.';
            notify();
          }
          throw failure;
        }
      }
      if (method === 'save' || method === 'recover') {
        exact(method === 'save' ? ['resultId'] : ['runId']);
        const id = method === 'save' ? p.resultId : p.runId;
        if (!isSafeStorageId(id)) throw new Error('Invalid result.');
        const current = generation; state.status = 'saving'; notify();
        try {
          const saved = await (method === 'save' ? instance.save(id) : instance.recover(id));
          const result = { artifactRef: saved.artifact.id, runId: saved.runId };
          const receipt = method === 'recover' ? await interactiveStorage(() => readToolRunReceipt(options.storageDirectory, options.sessionId, id)) : undefined;
          if (!closed && current === generation) { unresolvedRunId = undefined; if (receipt) state.result = { resultId: id, input: receipt.input, output: validateInteractiveMidi(receipt.output, receipt.midiFile, true).snapshot, midiFile: receipt.midiFile, parameters: receipt.parameters, seed: receipt.seed, saved: result }; else if (state.result?.resultId === id) state.result.saved = result; state.status = 'saved'; notify(true); }
          return { ...result, receiptStatus: saved.receiptStatus };
        } catch (error) { if (!closed && current === generation) { state.status = 'error'; if (isStorageCommitOutcomeUnknownError(error)) unresolvedRunId = id; notify(); } if (isStorageCommitOutcomeUnknownError(error)) throw new InteractiveSaveUnknownError(id); throw error; }
      }
      if (method === 'presets') {
        exact([]);
        const presets = await interactiveStorage(() => listToolPresets(options.storageDirectory, options.sessionId, source.artifact.id));
        await check(); if (source !== instance || transitioning === 'version') throw new Error('Tool source changed.');
        return presets;
      }
      if (method === 'savePreset' || method === 'removePreset') {
        const { toolArtifactId, id, name } = p;
        exact(method === 'removePreset' ? ['toolArtifactId', 'id'] : id === undefined ? ['toolArtifactId', 'name'] : ['toolArtifactId', 'name', 'id']);
        if (toolArtifactId !== instance.artifact.id || source !== instance) throw new Error('Tool source changed.');
        const authority = {
          projectKey: options.projectKey,
          signal: lifetime.signal,
          assertCurrent() {
            if (closed || source !== instance || transitioning === 'version') throw new Error('Tool source changed.');
            options.assertLiveSetCurrent();
          },
        };
        if (method === 'removePreset') {
          if (!isSafeStorageId(id)) throw new Error('Invalid preset.');
          return interactiveStorage(() => deleteToolPreset(options.storageDirectory, options.sessionId, toolArtifactId, id, authority), lifetime.signal);
        }
        if (!isArtifactLabel(name)) throw new Error('Enter a preset name.');
        if (id !== undefined && !isSafeStorageId(id)) throw new Error('Invalid preset.');
        return interactiveStorage(() => saveToolPreset(options.storageDirectory, options.sessionId, toolArtifactId, {
          ...authority, name, parameters: state.parameters, seed: state.seed, ...(id === undefined ? {} : { id }),
        }), lifetime.signal);
      }
      if (method === 'applyPreset') {
        exact(['id']); if (!isSafeStorageId(p.id)) throw new Error('Invalid preset.');
        const admitted = generation;
        const preset = await interactiveStorage(() => readToolPreset(options.storageDirectory, options.sessionId, instance.artifact.id, p.id as string));
        await check(); if (admitted !== generation) throw new Error("Tool source changed."); state.parameters = preset.parameters; state.seed = preset.seed; notify(); return snapshot();
      }
      throw new Error('Unknown tool operation.');
    },
    async authorizeMidi(id: string) {
      await check(); const artifact = (await readMidiArtifact(options.storageDirectory, options.sessionId, id)).artifact;
      if (artifact.source?.kind !== 'tool' || artifact.source.toolArtifactId !== instance.artifact.id) throw new Error('Choose saved output from this tool.');
      await check(); return artifact;
    },
    close(): Promise<void> {
      return closeWork ??= (async () => { await scores.close(); closed = true; lifetime.abort(); ++generation; await instance.close(); })()
        .catch(error => { closeWork = undefined; throw error; });
    },
  };
}
export type InteractiveWindowState = Awaited<ReturnType<typeof createInteractiveWindowState>>;
