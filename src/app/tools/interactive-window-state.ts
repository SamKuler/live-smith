import { createHostAbortController } from "../../runtime/host.js";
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
import { interactiveMidiInput } from './interactive-midi.js';
import { interactiveStorage } from './interactive-storage.js';

export class InteractiveSaveUnknownError extends Error {
  constructor(readonly runId: string) { super("The save could not be confirmed. Choose Finish saving result to recover it."); }
}

export async function createInteractiveWindowState(options: InteractiveToolAuthority & {
  toolArtifactId: string; runner: InteractiveAlgorithmRunner; uiLanguage?: 'system' | 'en' | 'zh-CN'; locale: 'en' | 'zh-CN';
  changed(): void;
}) {
  let instance = await createInteractiveToolInstance(options);
  const groupId = instance.artifact.version.groupId;
  let generation = 0, closed = false;
  let transitioning: 'stop' | 'input' | 'version' | undefined;
  const lifetime = createHostAbortController();
  let uiLanguage = options.uiLanguage ?? options.locale;
  let unresolvedRunId: string | undefined;
  let state: InteractiveToolState = initial();
  function initial(): InteractiveToolState {
    return { locale: options.locale, tool: { id: instance.artifact.id, name: instance.artifact.label, version: instance.artifact.version },
      parameters: instance.definition.defaults, seed: 0, input: null, status: 'idle' };
  }
  async function check() { if (closed) throw new Error('Tool window closed.'); await assertInteractiveToolAuthority(options); }
  const notify = () => { if (!closed) options.changed(); };
  async function input(id: unknown, admitted = generation) {
    if (id === null) { state.input = null; return; }
    if (instance.definition.inputKind !== 'midi' || !isSafeStorageId(id)) throw new Error('Choose a saved MIDI.');
    const source = await readMidiArtifact(options.storageDirectory, options.sessionId, id);
    await check(); if (admitted !== generation) throw new Error("Input replaced.");
    state.input = { ref: { kind: 'artifact', id }, label: source.artifact.label, midi: interactiveMidiInput(source.parsed) };
  }
  async function catalog() {
    const [tools, midi, presets, receipts] = await interactiveStorage(() => Promise.all([
      listToolArtifacts(options.storageDirectory, options.sessionId), listMidiArtifacts(options.storageDirectory, options.sessionId),
      listToolPresets(options.storageDirectory, options.sessionId, instance.artifact.id), listToolRunReceipts(options.storageDirectory, options.sessionId),
    ]));
    await check();
    return { versions: tools.filter(tool => tool.version.groupId === groupId).map(tool => ({ id: tool.id, name: tool.label, version: tool.version.number })),
      inputs: midi.map(item => ({ id: item.id, label: item.label })), presets,
      runs: receipts.filter(run => run.toolArtifactId === instance.artifact.id).map(run => ({ ...run, saved: midi.some(item => item.id === run.outputMidiId) })) };
  }
  // Restore controls from the latest admitted run; recovery remains an explicit user operation.
  const previous = (await listToolRunReceipts(options.storageDirectory, options.sessionId)).filter(run => run.toolArtifactId === instance.artifact.id).sort((a,b) => b.createdAt.localeCompare(a.createdAt))[0];
  if (previous) {
    const run = await readToolRunReceipt(options.storageDirectory, options.sessionId, previous.id);
    state.parameters = run.parameters; state.seed = run.seed;
    if (run.inputSource?.kind === 'artifact') await input(run.inputSource.id).catch(() => {});
  }
  const snapshot = () => JSON.parse(JSON.stringify(state)) as InteractiveToolState;
  return {
    snapshot,
    language() { return uiLanguage; },
    updateLanguage(language: 'system' | 'en' | 'zh-CN') { if (uiLanguage !== language) { uiLanguage = language; notify(); } },
    async page() { await check(); const admitted = generation; const listing = await catalog(); if (admitted !== generation) throw new Error("Source changed."); return { ...(unresolvedRunId ? { unresolvedRunId } : {}), uiLanguage, state: snapshot(), html: instance.definition.html, inputKind: instance.definition.inputKind, ...listing }; },
    async operate(method: string, params: unknown): Promise<unknown> {
      const source = instance;
      await check();
      if (!params || typeof params !== 'object' || Array.isArray(params)) throw new Error('Invalid operation.');
      const p = params as Record<string, unknown>;
      const exact = (keys: string[]) => { if (!hasExactKeys(p, keys)) throw new Error('Invalid operation arguments.'); };
      if (method === 'state') { exact([]); return this.page(); }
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
        const admitted = ++generation; await instance.stop(); await check(); if (admitted !== generation) throw new Error('Operation replaced.'); delete state.result; delete state.error; state.status = 'idle';
        if (method === 'input') await input(p.id, admitted);
        if (method === 'version') {
          if (!isSafeStorageId(p.id)) throw new Error('Invalid version.');
          const available = await catalog();
          if (!available.versions.some(version => version.id === p.id)) throw new Error('Invalid version.');
          const next = await createInteractiveToolInstance({ ...options, toolArtifactId: p.id });
          if (admitted !== generation || closed) { await next.close(); throw new Error('Version replaced.'); }
          await instance.close(); if (admitted !== generation || closed) { await next.close(); throw new Error('Version replaced.'); } instance = next; state = initial(); unresolvedRunId = undefined;
        }
        notify(); return method === 'version' ? await this.page() : snapshot();
        } finally { transitioning = undefined; notify(); }
      }
      if (method === 'run') {
        exact([]); const current = ++generation; state.status = 'running'; delete state.result; delete state.error; notify();
        try {
          const result = await instance.preview({ parameters: state.parameters, seed: state.seed, ...(state.input ? { inputArtifactId: state.input.ref.id } : {}) });
          await check(); if (current !== generation) throw new Error('Preview replaced.');
          state.result = result; state.status = 'ready'; notify(); return result;
        } catch (error) { if (current === generation && !closed) { state.status = 'error'; state.error = 'The preview could not finish. Review the parameters and try again.'; notify(); } throw error; }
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
          if (!closed && current === generation) { unresolvedRunId = undefined; if (receipt) state.result = { resultId: id, output: receipt.output, parameters: receipt.parameters, seed: receipt.seed, saved: result }; else if (state.result?.resultId === id) state.result.saved = result; state.status = 'saved'; notify(); }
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
    async close() { closed = true; lifetime.abort(); ++generation; await instance.close(); },
  };
}
export type InteractiveWindowState = Awaited<ReturnType<typeof createInteractiveWindowState>>;
