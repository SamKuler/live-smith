import { UiMessageError, uiMessage } from '../../i18n/ui-message.js';
import { Buffer } from 'node:buffer';
import { createScoreWindowState, type ScoreWindowState } from '../score/window-state.js';
import { listScoreDrafts, openToolMidiScoreDraft, type CreateScoreDraftInput } from '../../storage/score-drafts.js';
import { openScoreArtifactDraft } from '../../storage/score-artifacts.js';
import { readMidiArtifact } from '../../storage/midi-artifacts.js';
import { createStorageId, isSafeStorageId } from '../../storage/id.js';
import { listSessions } from '../../storage/sessions.js';
import { importMidiScore } from '../../score/midi.js';
import { scoreLayoutPitchView } from '../../score/project.js';
import { cloneJsonValue } from '../../model/json-clone.js';
import { createHostAbortController, waitForPromiseWithSignal } from '../../runtime/host.js';
import { validateInteractiveMidi } from './interactive-midi.js';
import { hasExactKeys } from '../../tools/contracts.js';
import type { InteractiveToolState } from '../../tools/author-contract.js';
import type { ToolScoreState, ToolScoreUpdate, ToolScoreSource, ToolScoreDraftSummary } from '../../tools/score-contract.js';
import { TOOL_RPC_BYTES, toolOperationJson } from '../../tools/score-contract.js';
import type { ScoreWindowSnapshot, ScoreWindowCommandResult } from '../../ui/score-state.js';
import type { UiLanguage } from '../../i18n/languages.js';

const invalid = () => new Error('Choose a valid score operation.');
function record(value: unknown, keys: string[], optional: string[] = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      !hasExactKeys(value as Record<string, unknown>, [...keys, ...optional.filter(key => Object.hasOwn(value, key))])) throw invalid();
  return value as Record<string, unknown>;
}
function source(value: unknown): ToolScoreSource {
  if (!value || typeof value !== 'object') throw invalid();
  const kind = (value as Record<string, unknown>).kind;
  const field = kind === 'score-draft' ? 'draftId' : kind === 'midi-result' ? 'resultId' : 'artifactRef';
  const p = record(value, ['kind', field]);
  if (!['score-artifact', 'score-draft', 'midi-input', 'midi-result'].includes(String(kind)) || !isSafeStorageId(p[field])) throw invalid();
  if (kind === 'score-draft') return { kind, draftId: p.draftId as string };
  if (kind === 'midi-result') return { kind, resultId: p.resultId as string };
  return { kind: kind as 'score-artifact' | 'midi-input', artifactRef: p.artifactRef as string };
}
type Owner = { id: string; state: ScoreWindowState };
export interface ToolScoreScope { generation: number; toolArtifactId: string }
export class ToolScoreOperationError extends Error {
  constructor(readonly reason: unknown, readonly scoreState?: ToolScoreState) { super('The score operation could not finish. Try again.'); }
}

/** A tool window owns local draft sessions; frame bindings only subscribe to those sessions. */
export function createInteractiveScores(options: {
  storageDirectory: string; sessionId: string; projectKey: string;
  state(): Pick<InteractiveToolState, 'tool' | 'input' | 'result'>; language(): UiLanguage;
  authorize(): Promise<void>; assertLiveSetCurrent(): void;
  changed(state: ToolScoreState): void;
}) {
  const owners = new Map<string, Owner>(), aliases = new Map<string, Owner>(), bindings = new Map<string, Owner>();
  const captures = new Map<string, Pick<CreateScoreDraftInput, 'id' | 'document' | 'original'>>();
  const pending = new Set<Promise<unknown>>();
  let frame: ToolScoreScope | undefined, epoch = 0, closing = false, abandoned = false, closeWork: Promise<void> | undefined;
  let opening = Promise.resolve();
  const preparation = createHostAbortController();
  const track = <T>(work: Promise<T>) => { pending.add(work); void work.then(() => pending.delete(work), () => pending.delete(work)); return work; };
  function view(owner: Owner, snapshot: ScoreWindowSnapshot = owner.state.snapshot()): ToolScoreState {
    const published = snapshot.draft.published;
    return { editorId: owner.id, sequence: snapshot.sequence, draftId: snapshot.draft.id, workspace: snapshot.workspace, saveState: snapshot.saveState,
      ...(published ? { published: { artifactRef: published.id, documentRevision: published.documentRevision, version: published.version } } : {}) };
  }
  const notify = (owner: Owner) => { if (bindings.has(owner.id)) options.changed(view(owner)); };
  async function session() {
    const owningSession = (await listSessions(options.storageDirectory, options.projectKey)).find(item => item.id === options.sessionId);
    if (!owningSession) throw new Error('The owning Session is unavailable for this score.');
    return owningSession;
  }
  async function ensureExportSession(signal?: AbortSignal) {
    const owningSession = await waitForPromiseWithSignal(session(), signal);
    if (owningSession.archivedAt) throw new UiMessageError(uiMessage('The owning Session is unavailable for this score.'));
  }
  function current(scope: ToolScoreScope, incarnation: ToolScoreScope | undefined) {
    record(scope, ['generation', 'toolArtifactId']);
    if (closing || !frame || frame !== incarnation || scope.generation !== frame.generation || scope.toolArtifactId !== frame.toolArtifactId || scope.toolArtifactId !== options.state().tool.id) throw new Error('The score editor has disconnected. Reopen it to continue.');
  }
  function bound(scope: ToolScoreScope, id: unknown, incarnation: ToolScoreScope | undefined) {
    current(scope, incarnation); if (typeof id !== 'string') throw invalid();
    const owner = bindings.get(id); if (!owner) throw invalid(); return owner;
  }
  async function admit(scope: ToolScoreScope, incarnation: ToolScoreScope | undefined) { current(scope, incarnation); await options.authorize(); current(scope, incarnation); options.assertLiveSetCurrent(); }
  async function own(draftId: string) {
    let owner = owners.get(draftId);
    if (!owner) {
      const id = createStorageId('editor');
      const state = await createScoreWindowState({ storageDirectory: options.storageDirectory, sessionId: options.sessionId, projectKey: options.projectKey,
        source: { kind: 'draft', id: draftId }, uiLanguage: options.language(), changed: () => { const item = owners.get(draftId); if (item) notify(item); } });
      owner = { id, state };
    }
    return owner;
  }
  async function open(value: unknown, scope: ToolScoreScope, incarnation: ToolScoreScope | undefined) {
    const p = record(value, ['source', ...(Object.hasOwn(value as object, 'fresh') ? ['fresh'] : [])]);
    const selected = source(p.source), fresh = p.fresh === true;
    if (p.fresh !== undefined && (typeof p.fresh !== 'boolean' || !selected.kind.startsWith('midi-'))) throw invalid();
    const key = JSON.stringify([options.state().tool.version.groupId, selected]);
    const task = opening.then(async () => {
      current(scope, incarnation);
      // Reattaching an already admitted draft remains available after a Set change.
      let owner = !fresh ? aliases.get(key) ?? (selected.kind === 'score-draft' ? owners.get(selected.draftId) : undefined) : undefined;
      if (!owner) {
        await admit(scope, incarnation);
        const tool = options.state().tool;
        const assertCapture = () => { current(scope, incarnation); options.assertLiveSetCurrent(); };
        if (selected.kind === 'score-draft') owner = await own(selected.draftId);
        else if (selected.kind === 'score-artifact') {
          owner = [...owners.values()].find(item => item.state.snapshot().draft.published?.id === selected.artifactRef);
          if (!owner) owner = await own((await openScoreArtifactDraft(options.storageDirectory, options.sessionId, selected.artifactRef,
            { projectKey: options.projectKey, assertCurrent: assertCapture, validateDocument: scoreLayoutPitchView })).summary.id);
        } else {
          const identity = { toolGroupId: tool.version.groupId, toolArtifactId: tool.id, source: selected,
            projectKey: options.projectKey, assertCurrent: assertCapture, fresh };
          let loaded = !fresh ? await openToolMidiScoreDraft(options.storageDirectory, options.sessionId, identity) : undefined;
          if (!loaded) {
            const captureKey = JSON.stringify([key, fresh]);
            let capture = captures.get(captureKey);
            if (!capture) {
              let bytes: Uint8Array, title: string;
              const state = options.state();
              if (selected.kind === 'midi-input') {
                if (state.input?.ref.id !== selected.artifactRef) throw invalid();
                const input = await readMidiArtifact(options.storageDirectory, options.sessionId, selected.artifactRef);
                assertCapture(); if (options.state().input?.ref.id !== selected.artifactRef) throw new Error('The MIDI input changed.');
                bytes = input.bytes; title = input.artifact.label;
              } else {
                if (state.result?.resultId !== selected.resultId) throw invalid();
                bytes = validateInteractiveMidi(state.result.output, state.result.midiFile).bytes; title = state.tool.name;
              }
              const document = (await importMidiScore(bytes, { title, signal: preparation.signal })).document;
              assertCapture();
              if (selected.kind === 'midi-input' ? options.state().input?.ref.id !== selected.artifactRef : options.state().result?.resultId !== selected.resultId) throw new Error('The MIDI source changed.');
              capture = { id: createStorageId('score'), document, original: { name: `${title.replace(/[\\/]/gu, '_').slice(0, 120)}.mid`, bytes, mediaType: 'audio/midi' } };
              captures.set(captureKey, capture);
            }
            loaded = await openToolMidiScoreDraft(options.storageDirectory, options.sessionId, { ...identity, capture });
            owner = await own(loaded!.summary.id); captures.delete(captureKey);
          } else owner = await own(loaded.summary.id);
        }
        try { await admit(scope, incarnation); }
        catch (error) {
          if (!owners.has(owner.state.snapshot().draft.id)) await owner.state.close();
          throw error;
        }
        owners.set(owner.state.snapshot().draft.id, owner);
        aliases.set(key, owner);
      }
      current(scope, incarnation); bindings.set(owner.id, owner); return view(owner);
    });
    opening = task.then(() => {}, () => {}); return task;
  }
  async function draftList(): Promise<ToolScoreDraftSummary[]> {
    const toolGroupId = options.state().tool.version.groupId;
    return (await listScoreDrafts(options.storageDirectory, options.sessionId)).flatMap(draft => draft.toolSource?.toolGroupId === toolGroupId
      ? [{ draftId: draft.id, title: draft.title, revision: draft.revision, updatedAt: draft.updatedAt, source: draft.toolSource.source,
        toolArtifactId: draft.toolSource.toolArtifactId, copyNumber: draft.toolSource.copyNumber }] : []);
  }
  return {
    get hasOwners() { return owners.size > 0; },
    retire() { epoch++; frame = undefined; bindings.clear(); },
    async activate(scope: ToolScoreScope) {
      const admitted = epoch;
      if (!Number.isSafeInteger(scope.generation) || scope.generation < 1 || scope.toolArtifactId !== options.state().tool.id || closing || frame && scope.generation <= frame.generation) throw invalid();
      if (owners.size) await session(); else await options.authorize();
      if (admitted !== epoch || closing || scope.toolArtifactId !== options.state().tool.id || frame && scope.generation <= frame.generation) throw invalid();
      frame = { ...scope }; bindings.clear();
    },
    operation(scope: ToolScoreScope, method: string, value: unknown): Promise<unknown> {
      // Browser generation numbers restart on reload; this host-owned object identifies one activation.
      const incarnation = frame;
      return track((async () => {
        if (Buffer.byteLength(toolOperationJson(method, value)) > TOOL_RPC_BYTES) throw new UiMessageError(uiMessage('The tool operation exceeds the 1 MiB request limit.'));
        const params = cloneJsonValue(value);
        current(scope, incarnation);
        if (method === 'scoreOpen') return open(params, scope, incarnation);
        if (method === 'scoreDrafts') {
          record(params, []); let offline = false;
          try { await admit(scope, incarnation); } catch (error) { current(scope, incarnation); if (!owners.size) throw error; await session(); offline = true; }
          const result = await draftList(); current(scope, incarnation); return offline ? result.filter(item => owners.has(item.draftId)) : result;
        }
        const inspection = method === 'scoreStaffRole' ? 'staff_role' : method === 'scoreStaffTuning' ? 'staff_tuning'
          : method === 'scoreMidiControls' ? 'midi_controls' : undefined;
        const readView = inspection !== undefined || method === 'scoreSourceView';
        const fields = inspection ? [inspection === 'midi_controls' ? 'query' : 'position']
          : method === 'scoreEdit' ? ['edits'] : method === 'scoreHistory' ? ['direction'] : [];
        const keys = method === 'scoreState' || method === 'scoreDetach' ? ['editorId'] : method === 'scoreReload' ? ['editorId', 'draftId']
          : ['editorId', 'draftId', 'expectedRevision', ...fields];
        const optional = inspection === 'midi_controls' ? ['sourceId', 'layoutId']
          : readView || method === 'scoreEdit' ? ['sourceId', 'pitchView', 'layoutId'] : method === 'scoreHistory' ? ['sourceId'] : [];
        const p = record(params, keys, optional), owner = bound(scope, p.editorId, incarnation);
        const assertBound = () => { if (bound(scope, p.editorId, incarnation) !== owner) throw invalid(); };
        if (method === 'scoreDetach') { bindings.delete(owner.id); return null; }
        try {
          await session(); current(scope, incarnation);
          if (readView) {
            const { editorId: _editor, ...target } = p;
            const result = await owner.state.operate(inspection ?? 'source_view', target, assertBound);
            assertBound();
            if ('midiControls' in result) return result.midiControls;
            return inspection ? result.staffRole ?? result.staffTuning : view(owner, result);
          }
          if (method === 'scoreState') return view(owner, await owner.state.operate('state', {}));
          const operation = { scoreEdit: 'edit', scoreHistory: 'history', scoreSave: 'save', scoreReload: 'reload', scoreSaveVersion: 'publish' }[method];
          if (!operation) throw invalid();
          if (['edit', 'history', 'publish'].includes(operation)) await admit(scope, incarnation);
          const { editorId: _id, ...input } = p;
          const result: ScoreWindowCommandResult = await owner.state.operate(operation, input, assertBound);
          const update: ToolScoreUpdate = { ...view(owner, result), ...(result.edit ? { edit: result.edit } : {}) };
          return update;
        } catch (reason) { throw new ToolScoreOperationError(reason, inspection ? undefined : view(owner)); }
      })());
    },
    clipboardOperation(scope: ToolScoreScope, method: string, value: unknown): Promise<unknown> {
      const incarnation = frame;
      return track((async () => {
        if (!['clipboard_prepare', 'clipboard_inspect', 'clipboard_paste', 'clipboard_cut'].includes(method)) throw invalid();
        if (Buffer.byteLength(toolOperationJson(method, value)) > TOOL_RPC_BYTES) throw new UiMessageError(uiMessage('The tool operation exceeds the 1 MiB request limit.'));
        const params = cloneJsonValue(value) as Record<string, unknown>;
        if (!params || typeof params !== 'object' || Array.isArray(params)) throw invalid();
        const owner = bound(scope, params.editorId, incarnation);
        const assertBound = () => { if (bound(scope, params.editorId, incarnation) !== owner) throw invalid(); };
        await session(); assertBound();
        if (method === 'clipboard_paste' || method === 'clipboard_cut') { await admit(scope, incarnation); assertBound(); }
        const { editorId: _id, ...input } = params;
        try {
          const result = await owner.state.clipboardOperate(method, input, assertBound);
          assertBound();
          if (method === 'clipboard_prepare' || method === 'clipboard_inspect') return result.clipboard;
          return { ...view(owner, result), ...(result.edit ? { edit: result.edit } : {}) };
        } catch (reason) { throw new ToolScoreOperationError(reason, view(owner)); }
      })());
    },
    async exportState(scope: ToolScoreScope, value: unknown, signal?: AbortSignal) {
      const incarnation = frame;
      const p = record(value, ['editorId', 'draftId', 'expectedRevision'], ['portable', 'layoutId', 'pitchView','excerpt','sourceId']);
      if (Object.hasOwn(p, 'portable') && p.portable !== true) throw invalid();
      const owner = bound(scope, p.editorId, incarnation);
      const assertBound = () => { if (bound(scope, p.editorId, incarnation) !== owner) throw invalid(); };
      const { editorId: _editor, portable, ...target } = p;
      await ensureExportSession(signal); assertBound();
      const snapshot = await owner.state.exportNotationView(target, portable === true, assertBound, signal);
      await ensureExportSession(signal); assertBound();
      return view(owner, snapshot);
    },
    async exportMidi(scope: ToolScoreScope, value: unknown, signal: AbortSignal) {
      const incarnation = frame;
      const { editorId, ...target } = record(value, ['editorId', 'draftId', 'expectedRevision'], ['layoutId']);
      const owner = bound(scope, editorId, incarnation);
      await session(); current(scope, incarnation);
      return owner.state.exportMidi(target, signal);
    },
    updateLanguage(language: UiLanguage) { for (const owner of owners.values()) owner.state.updateLanguage(language); },
    async refresh() { for (const owner of owners.values()) await owner.state.operate('state', {}); },
    async abandonDeletedSession() { for (const owner of owners.values()) await owner.state.abandonDeletedSession(); abandoned = true; },
    close(): Promise<void> {
      return closeWork ??= (async () => {
        closing = true; await Promise.allSettled([...pending]); await opening;
        for (const owner of abandoned ? [] : owners.values()) { const state = owner.state.snapshot(); await owner.state.operate('save', { draftId: state.draft.id, expectedRevision: state.workspace.document.revision }); }
        for (const owner of owners.values()) await owner.state.close();
        preparation.abort(); bindings.clear();
      })().catch(error => { closing = false; closeWork = undefined; throw error; });
    },
  };
}
