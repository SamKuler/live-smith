import { Buffer } from 'node:buffer';
import { extname, basename } from 'node:path';
import { Validator } from '@cfworker/json-schema';
import { uiMessage, UiMessageError, type UiMessage } from '../../i18n/ui-message.js';
import type { UiLanguage } from '../../i18n/languages.js';
import { cloneJsonValue } from '../../model/json-clone.js';
import { combineHostAbortSignals, createHostAbortController, throwIfAborted, waitForPromiseWithSignal } from '../../runtime/host.js';
import { createScoreDocument, inspectScoreDocument } from '../../score/document.js';
import { parseScoreEdits } from '../../score/commands.js';
import { createScoreEditor } from '../../score/editor.js';
import { importScoreFile, MAX_SCORE_FILE_BYTES } from '../../score/files.js';
import { importMidiScore } from '../../score/midi.js';
import { exportScoreMidi } from '../../score/midi-export.js';
import { scoreWorkspaceState } from '../../score/workspace-state.js';
import { ScoreError, type ScoreDocument } from '../../score/types.js';
import { createStorageId, isSafeStorageId } from '../../storage/id.js';
import { AttachmentProcessingError } from '../../attachments/contracts.js';
import { StaffScoreError } from '../../score/projection/score.js';
import { createScoreDraft, listScoreDrafts, readScoreDraft, saveScoreDraft, ScoreDraftRevisionError, type CreateScoreDraftInput, type ScoreDraftSummary } from '../../storage/score-drafts.js';
import { listSessions } from '../../storage/sessions.js';
import type { NewScoreOptions, ScoreWindowCommandResult, ScoreWindowSnapshot } from '../../ui/score-state.js';

const newScoreValidator = new Validator({ type: 'object', additionalProperties: false, required: ['title', 'kind', 'measures', 'meter'], properties: {
  title: { type: 'string', maxLength: 256 }, kind: { enum: ['piano', 'guitar', 'bass'] }, measures: { type: 'integer', minimum: 1, maximum: 1024 },
  meter: { type: 'object', additionalProperties: false, required: ['beats', 'beatType'], properties: { beats: { type: 'integer', minimum: 1, maximum: 32 }, beatType: { enum: [1, 2, 4, 8, 16, 32] } } },
} });
const invalid = () => new UiMessageError(uiMessage('Choose a valid score operation.'));
function record(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) throw invalid();
  return value as Record<string, unknown>;
}
function createDocument(input: NewScoreOptions, language: UiLanguage): ScoreDocument {
  const names = language === 'zh-CN' ? { piano: '钢琴', guitar: '吉他', bass: '贝斯' } : { piano: 'Piano', guitar: 'Guitar', bass: 'Bass' };
  return createScoreDocument({ title: input.title, parts: [{ id: 'P1', name: names[input.kind], clef: input.kind === 'piano' ? 'grand' : input.kind === 'guitar' ? 'tab' : 'bass' }], measures: input.measures, meter: input.meter });
}

/** A trusted window keeps one edit history; accepted storage writes drain before its lifetime ends. */
export async function createScoreWindowState(options: {
  storageDirectory: string; sessionId: string; projectKey: string; draftId?: string;
  uiLanguage?: UiLanguage; changed?(): void; assertCurrent?(): void;
}) {
  const { storageDirectory, sessionId, projectKey } = options;
  let language = options.uiLanguage ?? 'system', closing = false, sequence = 0, tail = Promise.resolve();
  let preparation = createHostAbortController(), closeWork: Promise<void> | undefined;
  await ensureOwner();
  let drafts = await listScoreDrafts(storageDirectory, sessionId);
  let id = options.draftId ?? drafts[0]?.id;
  const initial = id ? await readScoreDraft(storageDirectory, sessionId, id) : undefined;
  let editor = createScoreEditor(initial?.document ?? createDocument({ title: '', kind: 'piano', measures: 4, meter: { beats: 4, beatType: 4 } }, language));
  id ??= createStorageId('score');
  let summary: ScoreDraftSummary = initial?.summary ?? provisionalSummary(id);
  let savedRevision = initial?.document.revision;
  let pendingCreation: Pick<CreateScoreDraftInput, 'document' | 'original'> | undefined = initial ? undefined : { document: editor.snapshot() };
  let pendingSave: { document: ScoreDocument; expectedRevision: number } | undefined;

  function provisionalSummary(id: string): ScoreDraftSummary {
    return { id, sessionId, title: inspectScoreDocument(editor.documentView()).title, revision: editor.documentView().revision, updatedAt: new Date().toISOString() };
  }
  async function ensureOwner() {
    const session = (await listSessions(storageDirectory, projectKey)).find(session => session.id === sessionId && !session.archivedAt);
    if (!session) throw new UiMessageError(uiMessage('The owning Session is unavailable for this score.'));
    options.assertCurrent?.();
  }
  function snapshot(): ScoreWindowSnapshot {
    const workspace = scoreWorkspaceState(editor);
    return { sequence, sessionId, draft: { ...cloneJsonValue(summary), revision: workspace.document.revision }, drafts: cloneJsonValue(drafts), workspace,
      saveState: savedRevision === workspace.document.revision ? 'saved' : 'unsaved', uiLanguage: language };
  }
  function remember(value: ScoreDraftSummary) {
    summary = value; savedRevision = value.revision;
    drafts = [value, ...drafts.filter(draft => draft.id !== value.id)].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  }
  async function save() {
    await ensureOwner();
    if (pendingCreation) {
      remember(await createScoreDraft(storageDirectory, sessionId, { id: summary.id, ...pendingCreation, projectKey, ...(options.assertCurrent ? { assertCurrent: options.assertCurrent } : {}) }));
      pendingCreation = undefined;
    }
    if (pendingSave) {
      remember(await saveScoreDraft(storageDirectory, sessionId, summary.id, { ...pendingSave, projectKey,
        ...(options.assertCurrent ? { assertCurrent: options.assertCurrent } : {}) }));
      pendingSave = undefined;
    }
    if (savedRevision !== editor.documentView().revision) {
      pendingSave = { document: editor.snapshot(), expectedRevision: savedRevision! };
      remember(await saveScoreDraft(storageDirectory, sessionId, summary.id, { ...pendingSave, projectKey,
        ...(options.assertCurrent ? { assertCurrent: options.assertCurrent } : {}) }));
      pendingSave = undefined;
    }
  }
  function selected(params: Record<string, unknown>, revision = true) {
    if (params.draftId !== summary.id || revision && params.expectedRevision !== editor.documentView().revision) {
      throw new ScoreError('revision-conflict', 'The score revision changed. Reload before editing.');
    }
  }
  function run(operation: () => Promise<void>): Promise<ScoreWindowSnapshot> {
    if (closing) return Promise.reject(new UiMessageError(uiMessage('This score window has closed. Reopen it to continue.')));
    const task = tail.then(async () => {
      if (closing) throw new UiMessageError(uiMessage('This score window has closed. Reopen it to continue.'));
      try { await operation(); }
      finally { sequence++; options.changed?.(); }
    });
    tail = task.then(() => {}, () => {});
    return task.then(() => snapshot());
  }
  async function replace(document: ScoreDocument, original?: CreateScoreDraftInput['original']) {
    editor = createScoreEditor(document); summary = provisionalSummary(createStorageId('score')); savedRevision = undefined; pendingSave = undefined;
    pendingCreation = { document: editor.snapshot(), ...(original ? { original } : {}) };
    await save();
  }
  await save();
  return {
    snapshot,
    updateLanguage(value: UiLanguage) { language = value; sequence++; options.changed?.(); },
    async exportMidi(value: unknown, callerSignal?: AbortSignal): Promise<Uint8Array> {
      let input: Record<string, unknown>;
      try { input = record(cloneJsonValue(value), ['draftId', 'expectedRevision']); }
      catch { throw invalid(); }
      const signal = callerSignal ? combineHostAbortSignals([preparation.signal, callerSignal]) : preparation.signal;
      await waitForPromiseWithSignal(tail, signal);
      throwIfAborted(signal);
      if (closing) throw new UiMessageError(uiMessage('This score window has closed. Reopen it to continue.'));
      selected(input);
      // The admitted in-memory document remains exportable when its storage needs recovery.
      return exportScoreMidi(editor.snapshot(), { signal });
    },
    operate(method: string, value: unknown): Promise<ScoreWindowCommandResult> {
      let params: unknown;
      let edit: ScoreWindowCommandResult['edit'];
      try { params = cloneJsonValue(value); } catch { return Promise.reject(invalid()); }
      return run(async () => {
        await ensureOwner();
        switch (method) {
          case 'state': record(params, []); drafts = await listScoreDrafts(storageDirectory, sessionId); return;
          case 'edit': {
            const input = record(params, ['draftId', 'expectedRevision', 'edits']); selected(input);
            const result = editor.apply(parseScoreEdits(input.edits), input.expectedRevision as number);
            edit = { selection: result.selection, ...(result.cursor ? { cursor: result.cursor } : {}) };
            await save(); return;
          }
          case 'history': {
            const input = record(params, ['draftId', 'expectedRevision', 'direction']); selected(input);
            if (input.direction !== 'undo' && input.direction !== 'redo') throw invalid();
            editor[input.direction](input.expectedRevision as number); await save(); return;
          }
          case 'save': { const input = record(params, ['draftId', 'expectedRevision']); selected(input); await save(); return; }
          case 'open': {
            const input = record(params, ['draftId']); if (!isSafeStorageId(input.draftId)) throw invalid();
            await save(); if (input.draftId === summary.id) return;
            const loaded = await readScoreDraft(storageDirectory, sessionId, input.draftId);
            editor = createScoreEditor(loaded.document); pendingCreation = undefined; pendingSave = undefined; remember(loaded.summary); return;
          }
          case 'reload': {
            const input = record(params, ['draftId']); selected(input, false);
            const loaded = await readScoreDraft(storageDirectory, sessionId, summary.id);
            editor = createScoreEditor(loaded.document); pendingCreation = undefined; pendingSave = undefined; remember(loaded.summary); return;
          }
          case 'create': {
            if (!newScoreValidator.validate(params).valid) throw invalid();
            await save(); await replace(createDocument(params as NewScoreOptions, language)); return;
          }
          default: throw invalid();
        }
      }).then(state => edit ? { ...state, edit } : state);
    },
    importFile(name: string, input: Uint8Array): Promise<ScoreWindowSnapshot> {
      if (typeof name !== 'string' || !name || !(input instanceof Uint8Array) || !input.byteLength || input.byteLength > MAX_SCORE_FILE_BYTES) return Promise.reject(invalid());
      const bytes = Buffer.from(input);
      return run(async () => {
        await ensureOwner(); await save();
        const extension = extname(name).toLowerCase(), midi = extension === '.mid' || extension === '.midi';
        const document = midi ? (await importMidiScore(bytes, { title: basename(name, extension), signal: preparation.signal })).document : importScoreFile(bytes, name);
        await replace(document, { name, bytes, mediaType: midi ? 'audio/midi' : extension === '.mxl' ? 'application/vnd.recordare.musicxml' : 'application/vnd.recordare.musicxml+xml' });
      });
    },
    async abandonDeletedSession(): Promise<void> {
      if (closeWork) await closeWork.catch(() => {});
      if ((await listSessions(storageDirectory)).some(session => session.id === sessionId)) throw new UiMessageError(uiMessage('The owning Session still exists. Save this score before closing.'));
      closing = true; preparation.abort(); await tail;
      pendingCreation = undefined; pendingSave = undefined; savedRevision = editor.documentView().revision;
    },
    close(): Promise<void> {
      if (closeWork) return closeWork;
      if (closing) return Promise.resolve();
      closing = true; preparation.abort();
      closeWork = (async () => {
        await tail;
        if (savedRevision !== editor.documentView().revision) await save();
      })().catch(error => {
        closing = false; preparation = createHostAbortController(); sequence++; options.changed?.(); throw error;
      }).finally(() => { closeWork = undefined; });
      return closeWork;
    },
  };
}

export function scoreWindowError(error: unknown): UiMessage {
  if (error instanceof UiMessageError) return error.displayMessage;
  if (error instanceof ScoreDraftRevisionError) return uiMessage('Another window changed this score. Reload the saved version or export your changes.');
  if (error instanceof AttachmentProcessingError || error instanceof StaffScoreError) return uiMessage(error.message);
  return uiMessage('The score operation could not finish. Try again.');
}
export type ScoreWindowState = Awaited<ReturnType<typeof createScoreWindowState>>;
