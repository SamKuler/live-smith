import { readScoreShortcutPreferences, saveScoreShortcutPreferences, subscribeScoreShortcutPreferences } from '../../storage/score-shortcuts.js';
import { DEFAULT_SCORE_SHORTCUTS, type ScoreShortcutPreferences } from '../../score/shortcuts.js';
import { child, childElements, childText, parseMusicXml } from '../../score/xml.js';
import { FULL_SCORE_LAYOUT_ID, namedScoreLayout } from '../../score/layouts.js';
import { projectNotation } from '../../score/project-notation.js';
import { activeProjectClipTargets, sourcePartAddress, checkScorePartCreation, preparePartTrackCleanup, readProjectClipLedgerInTransaction } from '../../storage/score-live-project.js';
import { Validator } from '@cfworker/json-schema';
import { parseScoreInsertion, SCORE_STAFF_ROLE_POSITION_SCHEMA } from '../../score/commands.js';
import { capturedOccurrencePlayback } from '../../score/occurrence-playback.js';
import { createHash } from 'node:crypto';
import { isStorageCommitOutcomeUnknownError, withStorageTransaction, type StorageTransactionContext } from '../../storage/persistence.js';
import { materialIdentity } from '../../storage/material-reference.js';
import { isDeepStrictEqual } from 'node:util';
import { isUint8Array } from 'node:util/types';
import type { MidiClip } from '@ableton-extensions/sdk';
import { captureWindowScoreClip, createScoreLiveWindow, type ScoreClipCapture, type ScoreLiveDependencies, type ScoreLiveWindow } from './live-window.js';
import { withProjectClipLedger, prepareProjectClipRefresh, prepareProjectClipCapture, readProjectClipLedger } from '../../storage/score-live-project.js';
import { readBoundScoreClip } from '../../live/score-binding.js';
import { preparePublishedClipRefresh } from './published-clip-refresh.js';
import { refreshClipNotation } from '../../score/clip-refresh.js';
import { scoreClipGeometryMatches, scoreClipSnapshotMatches } from '../../live/score-edit.js';
import { matchesCapturedScoreClip, prepareLeafClipRefresh, captureScoreLiveBaseline, readScoreLiveRecord } from '../../storage/score-live.js';
import { linkedClipTargetAvailable } from '../../score/linked-clip-projection.js';
import { mutateMaterialLibrary, subscribeMaterialLibraryInvalidations } from '../session/material-library-events.js';
import { Buffer } from 'node:buffer';
import { extname, basename } from 'node:path';
import { uiMessage, UiMessageError, type UiMessage } from '../../i18n/ui-message.js';
import type { UiLanguage } from '../../i18n/languages.js';
import { cloneJsonValue } from '../../model/json-clone.js';
import { combineHostAbortSignals, createHostAbortController, throwIfAborted, waitForPromiseWithSignal } from '../../runtime/host.js';
import { inspectScoreDocument } from '../../score/document.js';
import { parsePasteCue } from '../../score/clipboard-cue.js';
import type { ClipboardLaneMapping } from '../../score/clipboard-paste.js';
import { exportScoreExcerptView, exportScoreOwnerXml, importPortableScoreWithView, scoreLayoutPitchView, scoreOwnerStructure, type ScoreProjectV3, type ScoreOwnerDocument } from '../../score/project.js';
import type { ScoreEditFeedback, ScorePasteTarget } from '../../score/types.js';
import type { ScoreMidiControlQuery } from '../../score/midi-control-types.js';
import type { ScoreStaffRolePosition } from '../../score/staff-role-types.js';
import { createScoreOwnerEditor, type ScoreEditorWork } from '../../score/editor.js';
import { importScoreFile, MAX_SCORE_FILE_BYTES } from '../../score/files.js';
import { importMidiScore } from '../../score/midi.js';
import { isMeasureExcerpt, type MeasureExcerpt } from '../../score/measure-excerpt.js';
import { exportScoreMidi } from '../../score/midi-export.js';
import { compressMusicXml } from '../../score/mxl-export.js';
import { originalScoreFile, type ScoreFile } from '../../score/export-contracts.js';
import { scoreWorkspaceState } from '../../score/workspace-state.js';
import { isProjectTimelineEdit, isScorePitchView, ScoreError, type ScorePitchView } from '../../score/types.js';
import { createStorageId, isSafeStorageId } from '../../storage/id.js';
import { AttachmentProcessingError } from '../../attachments/contracts.js';
import { StaffScoreError } from '../../score/projection/score.js';
import { draftOriginalFiles, createScoreDraft, listScoreDrafts, readScoreDraft, readScoreDraftInTransaction, readScoreOriginal, rememberScoreDraftView, resumeScoreDraft, saveScoreDraftLiveBaseline, saveScoreDraft, ScoreDraftPublicationPendingError, ScoreDraftRevisionError, type CreateScoreDraftInput, type ScoreDraftSummary } from '../../storage/score-drafts.js';
import { openScoreArtifactDraft, publishScoreDraftVersion, reconcileScoreDraftPublication } from '../../storage/score-artifacts.js';
import { listPassages, readPassagePreview } from './passage-library.js';
import { MAX_SEARCH_QUERY_LENGTH } from '../session/search-contracts.js';
import { MaterialLibraryError, readLibraryPassage, saveLibraryPassage, saveLibraryMaterial } from '../../storage/material-library.js';
import { listSessions } from '../../storage/sessions.js';
import { invalidateSessionState } from '../session/session-state-events.js';
import type { NewScoreOptions, ScoreMidiControlsReply, ScoreMovementRequest, ScoreMovementSourcesReply, ScoreOperationReply, ScorePassagePreviewReply, ScorePublicationInput, ScorePublicationTrackForm, ScorePublicationView, ScoreTrackFormMethod, ScoreTrackFormReply, ScoreLaneFormReply, ScoreMappedTrackReply, ScoreWindowCommandResult, ScoreWindowDraft, ScoreWindowSnapshot } from '../../ui/score-state.js';
import { operateInstrumentLibrary, resolveEditInstruments } from './instrument-library.js';
import { captureScoreEnsemble } from '../../score/ensemble-template.js';
import { changeScoreTemplateInTransaction } from '../../storage/score-templates.js';
import { parseScoreTemplateOperation, readScoreTemplateLibrary } from './template-library.js';
import { movementSources } from '../../score/movements.js';
import { parseMovementRequest, prepareMovement, readMovementDraft } from './movement-draft.js';
import { createWindowScoreDocument, parseNewScoreOptions, resolveNewScoreDocument } from './new-score.js';

const invalid = () => new UiMessageError(uiMessage('Choose a valid score operation.'));
const staffPositionValidator = new Validator(SCORE_STAFF_ROLE_POSITION_SCHEMA);
function record(value: unknown, keys: string[], optional: string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const allowed = [...keys, ...optional.filter(key => Object.hasOwn(value, key))];
  if (Object.keys(value).length !== allowed.length || allowed.some(key => !Object.hasOwn(value, key))) throw invalid();
  return value as Record<string, unknown>;
}
function publicationPartIds(partIds: unknown): string[] {
  if (!Array.isArray(partIds) || !partIds.length || new Set(partIds).size !== partIds.length ||
      partIds.some(id => typeof id !== 'string' || !id.trim())) throw invalid();
  return partIds;
}
function publicationInput(value: unknown): ScorePublicationInput {
  const hasDestination = value !== null && typeof value === 'object' && 'destination' in value;
  const kind = hasDestination && value.destination !== null && typeof value.destination === 'object' &&
    'kind' in value.destination ? value.destination.kind : undefined;
  const mapped = kind === 'new-scene' || kind === 'arrangement-tracks';
  const destination = hasDestination ? record(value.destination, mapped
    ? ['kind', 'trackTokens', ...(kind === 'new-scene' ? ['name'] : [])] : ['kind', 'token']) : undefined;
  const arrangement = kind === 'arrangement-track' || kind === 'arrangement-tracks' || kind === 'take-lane';
  const input = record(value, ['draftId', 'expectedRevision', 'partIds', ...(destination ? ['destination', ...(arrangement ? ['startBeat'] : [])] : ['startBeat', 'syncTempo'])], ['sourceId', 'layoutId']);
  publicationView(input);
  const partIds = publicationPartIds(input.partIds);
  if (destination && mapped) {
    if (kind === 'new-scene') {
      const name = typeof destination.name === 'string' ? destination.name.trim() : '';
      if (!name || name.length > 120) throw new UiMessageError(uiMessage('Enter a Scene name of up to 120 characters.'));
      destination.name = name;
    }
    const { trackTokens } = destination;
    if (!Array.isArray(trackTokens) || trackTokens.length !== partIds.length || trackTokens.some(token => typeof token !== 'string' || !token)) throw invalid();
    if (new Set(trackTokens).size !== trackTokens.length) throw new UiMessageError(uiMessage('Choose a different MIDI track for each part.'));
  } else if (destination && (partIds.length !== 1 || typeof destination.token !== 'string' || (!arrangement && destination.kind !== 'session'))) throw invalid();
  if ((!destination || arrangement) && (typeof input.startBeat !== 'number' || !Number.isFinite(input.startBeat) || input.startBeat < 0) ||
      (!destination && typeof input.syncTempo !== 'boolean')) throw invalid();
  return input as ScorePublicationInput;
}
function publicationView(input: Record<string, unknown>): ScorePublicationView {
  if (Object.hasOwn(input, 'sourceId') === Object.hasOwn(input, 'layoutId')) throw invalid();
  if (isSafeStorageId(input.sourceId)) return { sourceId: input.sourceId };
  if (isSafeStorageId(input.layoutId)) return { layoutId: input.layoutId };
  throw invalid();
}
function publicationAddresses(owner: ScoreOwnerDocument, view: ScorePublicationView, partIds: readonly string[]) {
  const unavailable = () => new UiMessageError(uiMessage('Choose a visible score part.'));
  const layout = view.layoutId ? namedScoreLayout(owner.layouts, view.layoutId) : undefined;
  for (const id of partIds) {
    if (layout?.partIds && !layout.partIds.includes(id)) throw unavailable();
    if (layout?.partSelections?.some(part => part.partId === id))
      throw new UiMessageError(uiMessage('Switch to the full score to send this part to Live.'));
  }
  const project = layout && owner.version === 3 ? projectNotation(owner, 'native-pitch') : undefined;
  const nativeParts = new Map<string | undefined, Map<string, string>>();
  return partIds.map(partId => {
    const origin = project?.sourceNode(partId);
    if (project && !origin) throw unavailable();
    const sourceId = origin?.sourceId ?? view.sourceId, nativePartId = origin?.localId ?? partId;
    let names = nativeParts.get(sourceId);
    if (!names) {
      const leaf = owner.version === 3 ? owner.sources.find(source => source.id === sourceId)?.document : !sourceId ? owner : undefined;
      if (!leaf) throw unavailable();
      const parts = child(parseMusicXml(leaf.xml, true).documentElement!, 'part-list')!;
      names = new Map(childElements(parts, 'score-part').map(part => [part.getAttribute('id')!, childText(part, 'part-name')?.trim() ?? '']));
      nativeParts.set(sourceId, names);
    }
    const name = names.get(nativePartId);
    if (name === undefined) throw unavailable();
    return { address: sourcePartAddress(owner, sourceId, nativePartId), name: name || partId };
  });
}

function scoreExportInput(value: unknown, format: 'midi' | 'musicxml' | 'mxl' | 'view') {
  const input = record(value, ['draftId', 'expectedRevision'], format === 'view' ? ['layoutId','pitchView','sourceId','excerpt'] : format === 'midi' ? ['layoutId'] : ['layoutId', 'pitchView']);
  if (Object.hasOwn(input, 'layoutId') && !isSafeStorageId(input.layoutId) ||
      Object.hasOwn(input, 'pitchView') && !isScorePitchView(input.pitchView)) throw invalid();
  if (Object.hasOwn(input,'excerpt') && (!isMeasureExcerpt(input.excerpt) || Object.hasOwn(input,'layoutId')===Object.hasOwn(input,'sourceId')) ||
      Object.hasOwn(input,'sourceId') && (!input.excerpt || !isSafeStorageId(input.sourceId))) throw invalid();
  return input as { draftId: unknown; expectedRevision: unknown; layoutId?: string; pitchView?: ScorePitchView; sourceId?:string; excerpt?:MeasureExcerpt };
}
function clipboardScope(input: Record<string, unknown>) {
  if (input.layoutId !== undefined && (!isSafeStorageId(input.layoutId) || input.sourceId !== undefined) || input.sourceId !== undefined && !isSafeStorageId(input.sourceId)) throw invalid();
  return { ...(typeof input.layoutId === 'string' ? { layoutId: input.layoutId } : {}),
    ...(typeof input.sourceId === 'string' ? { sourceId: input.sourceId } : {}) };
}
function clipboardTarget(value: unknown, laneValues: unknown) {
  const shared=!!value&&typeof value==='object'&&Object.hasOwn(value,'sharedAt');
  const hasInsertion=!!value&&typeof value==='object'&&Object.hasOwn(value,'insertion');
  const target = record(value, [...(hasInsertion?['insertion']:[]),'partId', ...(shared?['sharedAt']:['measureIndex','offset']), 'voice', 'staff']);
  if(hasInsertion)parseScoreInsertion(target.insertion);
  if (typeof target.partId !== 'string' || typeof target.voice !== 'string' || !target.voice.trim() || (shared ? typeof target.sharedAt!=='string' : typeof target.offset !== 'string' || !Number.isSafeInteger(target.measureIndex) || (target.measureIndex as number) < 0) || !Number.isSafeInteger(target.staff) || (target.staff as number) < 1) throw invalid();
  if (laneValues !== undefined) {
    if (!Array.isArray(laneValues)) throw invalid();
    for (const lane of laneValues) {
      const entry = record(lane, ['lane', 'to']);
      if (typeof entry.lane !== 'string' || !entry.to || typeof entry.to !== 'object') throw invalid();
      const to = record(entry.to, ['partId', 'voice', 'staff', ...(Object.hasOwn(entry.to, 'instrumentId') ? ['instrumentId'] : [])]);
      if (typeof to.partId !== 'string' || typeof to.voice !== 'string' || !to.voice.trim() || !Number.isSafeInteger(to.staff) || (to.staff as number) < 1 || (Object.hasOwn(to, 'instrumentId') && typeof to.instrumentId !== 'string')) throw invalid();
    }
  }
}
function editResponse({selection, midiControlSelection, createdCommentIds, projectTimingSelection, declarationSelection, annotationSelection, tupletSelection, cursor, staffChanges}: Partial<ScoreEditFeedback>): ScoreWindowCommandResult['edit'] {
  const selected = selection ?? (createdCommentIds ? [] : undefined);
  const edit = {
    ...(midiControlSelection && {midiControlSelection}),
    ...(selected === undefined ? {} : {selection:selected}), ...(createdCommentIds ? {createdCommentIds} : {}),
    ...(projectTimingSelection ? {projectTimingSelection} : {}), ...(declarationSelection ? {declarationSelection} : {}),
    ...(annotationSelection ? {annotationSelection} : {}), ...(tupletSelection ? {tupletSelection} : {}),
    ...(cursor ? {cursor} : {}), ...(staffChanges?.length ? {staffChanges} : {}),
  };
  return Object.keys(edit).length ? edit : undefined;
}
function draftView(summary: ScoreDraftSummary): ScoreWindowDraft {
  const { id, sessionId, title, revision, updatedAt, original, lastPublished } = summary;
  return { id, sessionId, title, revision, updatedAt, ...(original ? { original: { ...original } } : {}),
    ...(lastPublished ? { published: { id: lastPublished.id, version: { ...lastPublished.version }, documentRevision: lastPublished.documentRevision } } : {}) };
}

/** A trusted window keeps one edit history; accepted storage writes drain before its lifetime ends. */
export async function createScoreWindowState(options: {
  storageDirectory: string; sessionId: string; projectKey: string; source?: { kind: 'draft' | 'artifact'; id: string };
  uiLanguage?: UiLanguage; observeShortcutPreferences?: true; changed?(): void; assertCurrent?(): void;
  live?: ScoreLiveDependencies; initialClip?: ScoreClipCapture;
}, initializationSignal?: AbortSignal) {
  throwIfAborted(initializationSignal);
  const { storageDirectory, sessionId, projectKey } = options;
  let shortcutPreferences: ScoreShortcutPreferences = { revision: 0, config: DEFAULT_SCORE_SHORTCUTS };
  let language = options.uiLanguage ?? 'system', closing = false, sequence = 0, tail = Promise.resolve();
  let live: ScoreLiveWindow | undefined;
  let liveGeneration = 0;
  let preparation = createHostAbortController(), closeWork: Promise<void> | undefined;
  const publicationSource = Symbol('score-publication');
  await ensureOwner();
  const resume = !options.source && !options.initialClip ? await resumeScoreDraft(storageDirectory, sessionId) : undefined;
  let drafts = resume?.drafts ?? await listScoreDrafts(storageDirectory, sessionId);
  let sourceId = options.source?.kind === 'draft' ? options.source.id : undefined;
  if (options.initialClip && !sourceId) {
    for (const draft of drafts) {
      const source = await readScoreLiveRecord(storageDirectory, sessionId, draft.id, { projectKey });
      if (source && matchesCapturedScoreClip(source.baseline, options.initialClip.baseline, projectKey)) {
        const loaded = await readScoreDraft(storageDirectory, sessionId, draft.id);
        if (loaded.document.version !== 3 && source.targetGroupId === options.initialClip.targetGroupId &&
            source.targetPartId === options.initialClip.targetPartId && linkedClipTargetAvailable(loaded.document, source.targetGroupId, source.targetPartId)) {
          sourceId = draft.id; break;
        }
      }
    }
  }
  const initial = options.source?.kind === 'artifact'
    ? await openScoreArtifactDraft(storageDirectory, sessionId, options.source.id,
      { projectKey, validateDocument: scoreLayoutPitchView, ...(initializationSignal ? { signal: initializationSignal } : {}), ...(options.assertCurrent ? { assertCurrent: options.assertCurrent } : {}) })
    : sourceId ? await readScoreDraft(storageDirectory, sessionId, sourceId) : resume?.draft;
  if (options.source?.kind === 'artifact') drafts = await listScoreDrafts(storageDirectory, sessionId);
  let editor = await createScoreOwnerEditor(initial?.document ?? options.initialClip?.document ?? createWindowScoreDocument({ title: '', parts: ['piano'], measures: 4, meter: { beats: 4, beatType: 4 } }, language), { ...editorWork(), signal: initializationSignal ?? preparation.signal });
  throwIfAborted(initializationSignal);
  let summary: ScoreDraftSummary = initial?.summary ?? provisionalSummary(createStorageId('score'));
  let importNotice:{draftId:string;message:UiMessage}|undefined;
  let opening: { draftId: string; pitchView: ScorePitchView; layoutId?: string } | undefined;
  let savedRevision = initial?.document.revision;
  let pendingCreation: Pick<CreateScoreDraftInput, 'document' | 'original'> | undefined = initial ? undefined : { document: editor.snapshot() };
  let unconfirmedNewScore: { id: string; previousDraftId: string; input: NewScoreOptions | ScoreMovementRequest; ready: typeof editor } | undefined;
  type PreparedGesture = ReturnType<ScoreLiveWindow['prepareGesture']>;
  let unsavedGesture: PreparedGesture | undefined;
  type PartSave = {
    request: unknown;
    feedback: ScoreWindowCommandResult['edit'];
    accept(): void;
    write(): Promise<ScoreDraftSummary>;
    verifyCompanion(tx: StorageTransactionContext): Promise<boolean>;
  };
  let pendingSave: { document: ScoreOwnerDocument; expectedRevision: number; gesture?: PreparedGesture; part?: PartSave } | undefined;
  const isSaved = () => !pendingSave?.part && savedRevision === editor.documentView().revision;

  function editorWork(assertConnection?: () => void, sourceEdited?: () => void): ScoreEditorWork {
    return {
      requireFullView: true,
      signal: preparation.signal,
      assertCurrent: () => { options.assertCurrent?.(); assertConnection?.(); },
      revisionAccepted(revision, sourceChanged) {
        live?.revisionAccepted(revision);
        if (sourceChanged) sourceEdited?.();
      },
    };
  }
  function provisionalSummary(id: string): ScoreDraftSummary {
    return { id, sessionId, title: inspectScoreDocument(editor.documentView()).title, revision: editor.documentView().revision, updatedAt: new Date().toISOString() };
  }
  async function ensureOwner() {
    const session = (await listSessions(storageDirectory, projectKey)).find(session => session.id === sessionId && !session.archivedAt);
    if (!session) { live?.stop(); throw new UiMessageError(uiMessage('The owning Session is unavailable for this score.')); }
    options.assertCurrent?.();
  }
  let files = await draftOriginalFiles(storageDirectory, summary);
  function snapshot(sourceId?: string, pitchView?: ScorePitchView, layoutId?: string): ScoreWindowSnapshot {
    const workspace = scoreWorkspaceState(editor, sourceId, pitchView, layoutId);
    if(importNotice?.draftId===summary.id) workspace.document.diagnostics=[...workspace.document.diagnostics??[],importNotice.message];
    if (opening?.draftId === summary.id) {
      workspace.openingPitchView = opening.pitchView;
      const id = opening.layoutId;
      if (id && workspace.layouts?.some(item => item.layout.id === id)) workspace.openingLayoutId = id;
    }
    return { sequence, sessionId, draft: { ...draftView(summary), ...(summary.originalManifest ? { originals: files } : {}), revision: workspace.document.revision }, drafts: drafts.map(draftView), workspace,
      saveState: isSaved() ? 'saved' : 'unsaved', uiLanguage: language, shortcutPreferences, ...(live ? { live: live.view() } : {}) };
  }
  function remember(value: ScoreDraftSummary) {
    summary = value; savedRevision = value.revision;
    drafts = [value, ...drafts.filter(draft => draft.id !== value.id)].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  }
  async function rememberView(signal?: AbortSignal) {
    try {
      await rememberScoreDraftView(storageDirectory, sessionId, summary.id, {
        projectKey, ...(signal ? { signal } : {}), ...(options.assertCurrent ? { assertCurrent: options.assertCurrent } : {}),
      });
    } catch { /* The draft remains available if its window preference cannot be saved. */ }
  }
  function rememberPublication(value: ScoreDraftSummary) {
    if (value.id !== summary.id || value.revision !== savedRevision) throw new ScoreDraftRevisionError();
    remember(value);
  }
  async function reconcilePublication() {
    const recovered = await reconcileScoreDraftPublication(storageDirectory, sessionId, summary.id,
      { projectKey, ...(options.assertCurrent ? { assertCurrent: options.assertCurrent } : {}) });
    rememberPublication(recovered.summary);
    if (recovered.status !== 'not-published') invalidateSessionState(storageDirectory!, { sessionId, source: publicationSource });
  }
  async function persistPendingSave(retry = true) {
    const { document, expectedRevision, gesture, part } = pendingSave!;
    if (part) {
      const confirm = () => withStorageTransaction(storageDirectory, async tx => {
        const stored = await readScoreDraftInTransaction(tx, storageDirectory, sessionId, summary.id, {projectKey});
        if (stored.summary.revision === expectedRevision && isDeepStrictEqual(stored.document, editor.snapshot())) return;
        if (!isDeepStrictEqual(stored.document, document) || !await part.verifyCompanion(tx)) throw new ScoreDraftRevisionError();
        return stored.summary;
      });
      let saved = retry ? await confirm() : undefined;
      if (!saved) {
        try { saved = await part.write(); }
        catch (error) {
          if (isStorageCommitOutcomeUnknownError(error)) saved = await confirm();
          if (!saved) { pendingSave = undefined; throw error; }
        }
      }
      remember(saved);
      part.accept();
    } else {
      const persist = () => saveScoreDraft(storageDirectory, sessionId, summary.id, { document, expectedRevision, projectKey,
        ...(options.assertCurrent ? { assertCurrent: options.assertCurrent } : {}) });
      try { remember(await persist()); }
      catch (error) {
        if (!(error instanceof ScoreDraftPublicationPendingError)) throw error;
        await reconcilePublication(); remember(await persist());
      }
    }
    pendingSave = undefined;
    gesture?.accept(document);
    invalidateSessionState(storageDirectory, { sessionId, source: publicationSource });
  }
  async function save(expected?: Record<string, unknown>) {
    await ensureOwner();
    if (pendingCreation) {
      remember(await createScoreDraft(storageDirectory, sessionId, { id: summary.id, ...pendingCreation, projectKey, ...(options.assertCurrent ? { assertCurrent: options.assertCurrent } : {}) }));
      pendingCreation = undefined;
    }
    if (summary.pendingPublication) await reconcilePublication();
    if (pendingSave) {
      await persistPendingSave();
    }
    if (savedRevision !== editor.documentView().revision) {
      pendingSave = { document: editor.snapshot(), expectedRevision: savedRevision!,
        ...(unsavedGesture ? { gesture: unsavedGesture } : {}) };
      unsavedGesture = undefined;
      await persistPendingSave();
    }
    if (expected) selected(expected);
  }
  function selected(params: Record<string, unknown>, revision = true) {
    if (params.draftId !== summary.id || revision && params.expectedRevision !== editor.revision) {
      throw new ScoreError('revision-conflict', 'The score revision changed. Reload before editing.');
    }
  }
  async function readExport<T>(input: Record<string, unknown>, read: (signal: AbortSignal) => T, callerSignal?: AbortSignal, assertConnection?: () => void): Promise<T> {
    const signal = callerSignal ? combineHostAbortSignals([preparation.signal, callerSignal]) : preparation.signal;
    await waitForPromiseWithSignal(tail, signal);
    throwIfAborted(signal);
    if (closing) throw new UiMessageError(uiMessage('This score window has closed. Reopen it to continue.'));
    assertConnection?.();
    selected(input);
    return read(signal);
  }
  function enqueue<T>(operation: () => Promise<T>, notify: boolean): Promise<T> {
    if (closing) return Promise.reject(new UiMessageError(uiMessage('This score window has closed. Reopen it to continue.')));
    const task = tail.then(async () => {
      if (closing) throw new UiMessageError(uiMessage('This score window has closed. Reopen it to continue.'));
      const previous = summary;
      const previousId = pendingCreation ? undefined : previous.id;
      try {
        const result = await operation();
        if (!pendingCreation && summary.id !== previousId) await rememberView();
        return result;
      }
      finally { if (notify || summary !== previous) { sequence++; options.changed?.(); } }
    });
    tail = task.then(() => {}, () => {});
    return task;
  }
  function run(operation: () => Promise<void>): Promise<ScoreWindowSnapshot> {
    return enqueue(operation,true).then(() => snapshot());
  }
  async function createNewDraft(input: NewScoreOptions | ScoreMovementRequest, work: ScoreEditorWork, privateLibrary: boolean) {
    const movement = 'draftId' in input;
    if (!movement && !privateLibrary) {
      if (input.template) throw new ScoreError('invalid-edit','Choose a score template available to this session.');
      if (input.parts?.some(choice => typeof choice === 'object'))
        throw new ScoreError('invalid-edit','Choose an instrument available to this session.');
    }
    if (movement) selected(input);
    await save(movement ? input : undefined);
    const retry = unconfirmedNewScore?.previousDraftId === summary.id && isDeepStrictEqual(unconfirmedNewScore.input, input) ? unconfirmedNewScore : undefined;
    const candidate = retry ?? {
      id: createStorageId('score'), previousDraftId: summary.id, input,
      ready: await createScoreOwnerEditor(movement
        ? await prepareMovement(storageDirectory, sessionId, editor.snapshot(), input)
        : await resolveNewScoreDocument(storageDirectory, input, language, privateLibrary), work),
    };
    const document = candidate.ready.snapshot();
    let receipt: ScoreDraftSummary;
    try {
      const sources: { draftId: string; expectedRevision: number }[] = movement ? [input] : [];
      if (movement && 'append' in input && input.append.draftId !== input.draftId) sources.push(input.append);
      receipt = await createScoreDraft(storageDirectory, sessionId, { id: candidate.id, document, projectKey,
        sourceRevisions: sources,
        ...(work.signal ? { signal: work.signal } : {}), ...(work.assertCurrent ? { assertCurrent: work.assertCurrent } : {}) });
    } catch (error) {
      if (!isStorageCommitOutcomeUnknownError(error)) throw error;
      const stored = await readScoreDraft(storageDirectory, sessionId, candidate.id).catch(() => undefined);
      if (!stored || !isDeepStrictEqual(stored.document, document)) {
        unconfirmedNewScore = candidate;
        throw error;
      }
      receipt = stored.summary;
    }
    unconfirmedNewScore = undefined;
    editor = candidate.ready;
    opening = undefined;
    unsavedGesture = undefined;
    files = [];
    remember(receipt);
    await live?.attach(receipt.id, undefined);
  }
  async function replace(document: ScoreOwnerDocument, original?: CreateScoreDraftInput['original'], work = editorWork(), openingPitchView?: ScorePitchView, openingLayoutId?: string) {
    const ready = await createScoreOwnerEditor(document, work);
    work.assertCurrent?.(); throwIfAborted(work.signal);
    live?.stop();
    editor = ready; summary = provisionalSummary(createStorageId('score')); savedRevision = undefined; pendingSave = undefined; unsavedGesture = undefined;
    opening = openingPitchView === undefined ? undefined : { draftId: summary.id, pitchView: openingPitchView, ...(openingLayoutId && {layoutId:openingLayoutId}) };
    pendingCreation = { document: editor.snapshot(), ...(original ? { original } : {}) };
    await save();
    await live?.attach(summary.id, undefined);
  }
  async function loadDraft(loaded: { document: ScoreOwnerDocument; summary: ScoreDraftSummary }, work: ScoreEditorWork) {
    const ready = await createScoreOwnerEditor(loaded.document, work);
    const originals = await draftOriginalFiles(storageDirectory, loaded.summary);
    work.assertCurrent?.(); throwIfAborted(work.signal);
    if (opening?.draftId !== loaded.summary.id) opening = undefined;
    editor = ready; pendingCreation = undefined; pendingSave = undefined; unsavedGesture = undefined; remember(loaded.summary); files = originals;
  }
  async function attachDraft(capture?: ScoreClipCapture) {
    if (!live) return;
    const ledger=await readProjectClipLedger(storageDirectory,sessionId,summary.id,{projectKey});
    if (await live.attachProject(summary.id, editor.snapshot,ledger)) return;
    await live.attach(summary.id, editor.isProject ? undefined : await readScoreLiveRecord(storageDirectory, sessionId, summary.id, { projectKey }), capture,ledger);
  }
  async function leafPlacement():Promise<{currentSourceId?:string;current?:import('../../score/occurrence-playback.js').OccurrencePlayback}> {
    if (editor.isProject) return {};
    const ledger = await readProjectClipLedger(storageDirectory, sessionId, summary.id, { projectKey });
    const active=ledger?activeProjectClipTargets(editor.snapshot(),ledger):[];
    const base = active.find(t=>t.projection!=='notes')??active[0];
    const currentSourceId=ledger?.leafSourceId??base?.sourceId;
    if (base || currentSourceId) return {...(currentSourceId?{currentSourceId}:{}),...(base&&base.projection!=='notes'?{current:capturedOccurrencePlayback(base.baseline.snapshot,editor.leaf(),base.groupId)}:{})};
    const record = await readScoreLiveRecord(storageDirectory, sessionId, summary.id, { projectKey });
    return record ? { current: capturedOccurrencePlayback(record.baseline.snapshot, editor.leaf(), record.targetGroupId) } : {};
  }
  async function promotionOptions() {
    const base = await leafPlacement();
    return { ...(base.currentSourceId ? {currentSourceId:base.currentSourceId} : {}),
      ...(summary.original ? {originals:{current:'original'}} : {}), ...(base.current ? {playback:{current:base.current}} : {}) };
  }
  async function storeSectionProject(document: ScoreProjectV3, revision: number, check: () => void, imported?: Parameters<typeof prepareProjectClipCapture>[7]) {
    try {
      remember(await saveScoreDraft(storageDirectory,sessionId,summary.id,{document,expectedRevision:revision,projectKey,assertCurrent:check,
        liveCapture:(tx,previous)=>prepareProjectClipCapture(tx,storageDirectory,sessionId,summary.id,previous,document,undefined,imported)}));
    } catch (error) {
      if (!isStorageCommitOutcomeUnknownError(error)) throw error;
      const committed=await readScoreDraft(storageDirectory,sessionId,summary.id);
      if (!isDeepStrictEqual(committed.document,document)) throw error;
      remember(committed.summary);
    }
  }
  function localOperate<Method extends string>(method: Method, value: unknown, assertConnection?: () => void): Promise<ScoreOperationReply<Method>>;
  function localOperate(method: string, value: unknown, assertConnection?: () => void) {
    return operate(method, value, undefined, assertConnection);
  }
  function operate(method: string, value: unknown, authority?: () => void, assertConnection?: () => void): Promise<ScoreWindowCommandResult | ScoreMidiControlsReply> {
      if (method === 'passage_list' || method === 'passage_sources' || method === 'passage_inspect') {
        return (async () => {
          const fields = method === 'passage_list' ? ['query', 'offset'] : method === 'passage_sources' ? ['noteIds', 'anchorNoteId'] : ['id', 'target'];
          const input = record(cloneJsonValue(value), ['draftId', 'expectedRevision', ...fields], method === 'passage_sources' ? ['layoutId'] : method === 'passage_inspect' ? ['sourceId', 'layoutId', 'lanes', 'cue'] : ['sourceId', 'selectedId']);
          const check = () => { throwIfAborted(preparation.signal); options.assertCurrent?.(); assertConnection?.(); authority?.(); selected(input); };
          await tail;
          await ensureOwner();
          check();
          if (input.sourceId !== undefined && !isSafeStorageId(input.sourceId)) throw invalid();
          if (method === 'passage_list') {
            if (typeof input.query !== 'string' || input.query.length > MAX_SEARCH_QUERY_LENGTH || !Number.isSafeInteger(input.offset) || Number(input.offset) < 0) throw invalid();
            if (input.selectedId !== undefined && !isSafeStorageId(input.selectedId)) throw invalid();
            const passagePage = await listPassages(storageDirectory, { sessionId, projectKey, query: input.query, offset: Number(input.offset),
              ...(typeof input.selectedId === 'string' ? { selectedId: input.selectedId } : {}), signal: preparation.signal, assertCurrent: check });
            return { ...snapshot(), passagePage };
          }
          if (method === 'passage_sources') {
            if (!Array.isArray(input.noteIds) || !input.noteIds.every(id => typeof id === 'string') || typeof input.anchorNoteId !== 'string') throw invalid();
            return { ...snapshot(), passageSources: editor.passageSourceSelections(input.noteIds, input.anchorNoteId, Number(input.expectedRevision), clipboardScope(input).layoutId) };
          }
          if (!isSafeStorageId(input.id)) throw invalid();
          clipboardTarget(input.target, input.lanes);
          const text = await readLibraryPassage(storageDirectory, input.id, preparation.signal);
          await ensureOwner();
          check();
          return { ...snapshot(), clipboard: editor.inspectClipboard(text, input.target as ScorePasteTarget, input.lanes as ClipboardLaneMapping[] | undefined, Number(input.expectedRevision), clipboardScope(input), parsePasteCue(input.cue)) };
        })();
      }
      if (method === 'source_view' || method === 'staff_tuning' || method === 'staff_role' || method === 'midi_controls') {
        return (async () => {
          const hasPosition = method === 'staff_tuning' || method === 'staff_role';
          const fields = hasPosition ? ['position'] : method === 'midi_controls' ? ['query'] : [];
          const scopeFields = method === 'midi_controls' ? ['sourceId', 'layoutId'] : ['sourceId', 'pitchView', 'layoutId'];
          const input = record(cloneJsonValue(value), ['draftId', 'expectedRevision', ...fields], scopeFields);
          const { sourceId, pitchView, layoutId, position } = input;
          if (Object.hasOwn(input, 'sourceId') && !isSafeStorageId(sourceId) ||
              Object.hasOwn(input, 'pitchView') && !isScorePitchView(pitchView) ||
              Object.hasOwn(input, 'layoutId') && !isSafeStorageId(layoutId) ||
              sourceId !== undefined && layoutId !== undefined ||
              hasPosition && !staffPositionValidator.validate(position).valid) throw invalid();
          await tail; await ensureOwner(); assertConnection?.();
          if (closing) throw new UiMessageError(uiMessage('This score window has closed. Reopen it to continue.'));
          selected(input);
          if (sourceId !== undefined && !editor.isProject) throw invalid();
          if (method === 'source_view') return snapshot(sourceId as string | undefined, pitchView as ScorePitchView | undefined, layoutId as string | undefined);
          const scope = { ...(typeof sourceId === 'string' ? { sourceId } : {}), ...(typeof layoutId === 'string' ? { layoutId } : {}),
            ...(isScorePitchView(pitchView) ? { pitchView } : {}) };
          if (method === 'midi_controls') return { midiControls: editor.inspectMidiControls(input.query as ScoreMidiControlQuery, scope) };
          const at = position as ScoreStaffRolePosition;
          if (method === 'staff_role') return { ...snapshot(), staffRole: editor.staffRoleAt(at, scope) };
          return { ...snapshot(), staffTuning: editor.staffTuningAt(at, scope) };
        })();
      }
      let params: unknown;
      let edit: ScoreWindowCommandResult['edit'];
      let favoriteId: string | undefined;
      let clipboard: ScoreWindowCommandResult['clipboard'];
      let responseSource: string | undefined;
      let responsePitchView: ScorePitchView | undefined;
      const editing = ['edit', 'history', 'clipboard_paste', 'passage_paste', 'clipboard_cut'].includes(method);
      if (!authority && editing && method !== 'edit') live?.stop();
      try { params = cloneJsonValue(value); } catch { return Promise.reject(invalid()); }
      return run(async () => {
        await ensureOwner();
        assertConnection?.();
        let gesture: PreparedGesture | undefined;
        const work = editorWork(assertConnection, () => { gesture ??= live?.prepareGesture(authority); });
        const saveEdits = () => {
          if (gesture) unsavedGesture = gesture;
          return save();
        };
        const viewField = typeof params === 'object' && params && Object.hasOwn(params, 'sourceId') ? ['sourceId'] : [];
        if (viewField.length) {
          const id = (params as Record<string, unknown>).sourceId;
          if (typeof id !== 'string') throw invalid();
          work.sourceId = id; responseSource = id;
        }
        if (pendingSave?.part && editing) {
          const pending = pendingSave.part;
          if (method !== 'edit' || !isDeepStrictEqual(params, pending.request))
            throw new ScoreError('revision-conflict', 'Retry the pending save or reload the score before editing.');
          if (!authority) live?.stop();
          await persistPendingSave();
          const {pitchView} = params as Record<string, unknown>;
          if (isScorePitchView(pitchView)) responsePitchView = pitchView;
          edit = pending.feedback; return;
        }
        if (method.startsWith('clipboard_') || method.startsWith('passage_')) authority?.();
        switch (method) {
          case 'state': record(params, []); live?.refresh(); drafts = await listScoreDrafts(storageDirectory, sessionId); return;
          case 'edit': {
            const input = record(params, ['draftId', 'expectedRevision', 'edits', ...viewField], ['pitchView','layoutId']); selected(input);
            if(input.layoutId!==undefined) { if(!isSafeStorageId(input.layoutId)||work.sourceId!==undefined) throw invalid(); work.layoutId=input.layoutId; }
            if (Object.hasOwn(input, 'pitchView')) {
              if (!isScorePitchView(input.pitchView)) throw invalid();
              work.pitchView = input.pitchView;
              responsePitchView = input.pitchView;
            }
            if (!Array.isArray(input.edits) || !input.edits.length) throw new ScoreError('invalid-edit', 'Choose a valid score edit.');
            editor.assertEditScope(input.edits, work.layoutId);
            if (!authority) live?.stop();
            const projectTimingOrSections = input.edits.every(isProjectTimelineEdit);
            const converting = projectTimingOrSections && !editor.isProject && work.sourceId === undefined;
            if (converting) {
              await save(input); await live?.drain();
              work.promotion = await promotionOptions();
              work.savePromotion = doc=>storeSectionProject(doc,input.expectedRevision as number,()=>{work.assertCurrent?.(); selected(input);});
            }
            let partEditSaved = false;
            work.preparePartEdit = async added => {
              await save(input);
              await withStorageTransaction(storageDirectory, tx =>
                checkScorePartCreation(tx, storageDirectory, sessionId, summary.id, editor.snapshot(), work.sourceId, added));
              return async (candidate, accept, feedback) => {
                const current = () => { work.assertCurrent?.(); throwIfAborted(work.signal); selected(input); };
                let bindings: Awaited<ReturnType<typeof preparePartTrackCleanup>>;
                gesture = live?.prepareGesture(authority);
                const expectedRevision = Number(input.expectedRevision);
                const part: PartSave = {
                  request: input, accept, feedback: editResponse(feedback),
                  write: () => saveScoreDraft(storageDirectory, sessionId, summary.id, {document: candidate, expectedRevision, projectKey, assertCurrent: current,
                    liveCapture: async (tx, previous) => {
                      bindings = await preparePartTrackCleanup(tx, storageDirectory, sessionId, summary.id, previous, work.sourceId, added);
                      return bindings;
                    }}),
                  verifyCompanion: async tx => !bindings || bindings.matches(await readProjectClipLedgerInTransaction(storageDirectory, sessionId, summary.id, tx, {projectKey})),
                };
                pendingSave = {document: candidate, expectedRevision, part, ...(gesture ? {gesture} : {})};
                await persistPendingSave(false);
                partEditSaved = true;
              };
            };
            work.instrumentDefinitions = await resolveEditInstruments(storageDirectory,input.edits,!!authority);
            const result = await editor.apply(input.edits, input.expectedRevision as number, work);
            edit = editResponse(result);
            if (converting) { await attachDraft(); invalidateSessionState(storageDirectory,{sessionId,source:publicationSource}); }
            else if (!partEditSaved) await saveEdits();
            return;
          }
          case 'passage_save': {
            const input = record(params, ['draftId', 'expectedRevision', 'noteIds', 'anchorNoteId', 'label', ...viewField], ['layoutId']);
            selected(input);
            const scope = clipboardScope(input);
            const { label, noteIds, anchorNoteId } = input;
            if (typeof label !== 'string' || !Array.isArray(noteIds) || !noteIds.every(id => typeof id === 'string') || typeof anchorNoteId !== 'string') throw invalid();
            await save(input);
            const entry = await mutateMaterialLibrary(storageDirectory, () => saveLibraryPassage(storageDirectory, {
              sessionId, projectKey, owner: { kind: 'draft', id: summary.id }, expectedRevision: Number(input.expectedRevision),
              ...scope, label, noteIds, anchorNoteId, signal: preparation.signal,
              assertCurrent: () => { work.assertCurrent?.(); authority?.(); selected(input); },
            }));
            favoriteId = entry.id;
            return;
          }
          case 'clipboard_prepare': case 'clipboard_cut': {
            const input = record(params, ['draftId', 'expectedRevision', 'noteIds', 'anchorNoteId', ...viewField], ['layoutId', ...(method === 'clipboard_cut' ? ['insertion'] : [])]); selected(input);
            const scope = clipboardScope(input);
            if (!Array.isArray(input.noteIds) || !input.noteIds.every(id => typeof id === 'string') || typeof input.anchorNoteId !== 'string') throw invalid();
            if (method === 'clipboard_prepare') { clipboard = { text: editor.prepareClipboard(input.noteIds, input.anchorNoteId, input.expectedRevision as number, scope.sourceId, scope.layoutId).text }; return; }
            const result = await editor.cutClipboard(input.noteIds, input.anchorNoteId, input.expectedRevision as number, { ...work, ...scope }, input.insertion===undefined?undefined:parseScoreInsertion(input.insertion));
            edit = editResponse(result);
            await saveEdits(); return;
          }
          case 'passage_paste': case 'clipboard_inspect': case 'clipboard_paste': {
            const passage = method.startsWith('passage_');
            const input = record(params, ['draftId', 'expectedRevision', passage ? 'id' : 'text', 'target', ...viewField], ['lanes','cue','layoutId']); selected(input);
            if (passage ? !isSafeStorageId(input.id) : typeof input.text !== 'string') throw invalid();
            const text = passage ? await readLibraryPassage(storageDirectory, input.id as string, preparation.signal) : input.text as string;
            authority?.();
            clipboardTarget(input.target, input.lanes);
            const scope = clipboardScope(input), cue = parsePasteCue(input.cue);
            const args = [text, input.target as ScorePasteTarget, input.lanes as ClipboardLaneMapping[] | undefined, Number(input.expectedRevision)] as const;
            if (method.endsWith('_inspect')) { clipboard = editor.inspectClipboard(...args, scope, cue); return; }
            const result = await editor.pasteClipboard(...args, { ...work, ...scope }, cue);
            edit = editResponse(result);
            await saveEdits(); return;
          }
          case 'history': {
            const input = record(params, ['draftId', 'expectedRevision', 'direction', ...viewField]); selected(input);
            if (input.direction !== 'undo' && input.direction !== 'redo') throw invalid();
            const before = editor.projectSources?.map(source => source.id);
            await editor[input.direction](input.expectedRevision as number, work);
            if (!isDeepStrictEqual(before, editor.projectSources?.map(source => source.id))) {
              await live?.drain(); await save(); await attachDraft(); return;
            }
            await saveEdits();
            return;
          }
          case 'save': {
            const input = record(params, ['draftId', 'expectedRevision']); selected(input);
            if (!authority && !isSaved()) live?.stop();
            await save(); return;
          }
          case 'publish': case 'favorite': {
            const input = record(params, ['draftId', 'expectedRevision']); selected(input); await save(input);
            let label = '';
            for (const character of summary.title || (language === 'zh-CN' ? '未命名乐谱' : 'Untitled score')) {
              if (label.length + character.length > 120) break; label += character;
            }
            const assertCurrent = () => { throwIfAborted(preparation.signal); options.assertCurrent?.(); };
            let artifact;
            try {
              artifact = await publishScoreDraftVersion(storageDirectory, sessionId, summary.id, { expectedRevision: Number(input.expectedRevision),
                label, projectKey, signal: preparation.signal, assertCurrent });
            } finally {
              // A failed publication may have reserved or completed its exact identity.
              rememberPublication((await readScoreDraft(storageDirectory, sessionId, summary.id)).summary);
              invalidateSessionState(storageDirectory!, { sessionId, source: publicationSource });
            }
            if (method === 'favorite') {
              const saved = await mutateMaterialLibrary(storageDirectory, () => saveLibraryMaterial(storageDirectory, { sessionId, projectKey, artifact: { kind: 'score', id: artifact.id },
                signal: preparation.signal, assertCurrent }));
              favoriteId = saved.id;
            }
            return;
          }
          case 'open_artifact': {
            const input = record(params, ['artifactId']); if (!isSafeStorageId(input.artifactId)) throw invalid();
            live?.stop(); await save();
            const loaded = await openScoreArtifactDraft(storageDirectory, sessionId, input.artifactId,
              { projectKey, signal: preparation.signal, validateDocument: scoreLayoutPitchView, ...(options.assertCurrent ? { assertCurrent: options.assertCurrent } : {}) });
            await loadDraft(loaded, work); await attachDraft(); return;
          }
          case 'open': {
            const input = record(params, ['draftId']); if (!isSafeStorageId(input.draftId)) throw invalid();
            if (input.draftId !== summary.id) live?.stop();
            await save(); if (input.draftId === summary.id) return;
            const loaded = await readScoreDraft(storageDirectory, sessionId, input.draftId);
            await loadDraft(loaded, work); await attachDraft(); return;
          }
          case 'reload': {
            const input = record(params, ['draftId']); selected(input, false);
            live?.stop();
            const loaded = await readScoreDraft(storageDirectory, sessionId, summary.id);
            await loadDraft(loaded, work); await attachDraft(); return;
          }
          case 'create': {
            const input = parseNewScoreOptions(params);
            if (input.template && authority) work.assertCurrent = authority;
            await createNewDraft(input, work, !!authority); return;
          }
          case 'live_enable': { const input = record(params, ['draftId', 'expectedRevision']); selected(input); if (!authority || !live) throw invalid(); authority(); await save(input); await live.enable(authority); return; }
          case 'live_confirm': { const input = record(params, ['draftId', 'expectedRevision', 'token']); selected(input); if (!authority || !live || typeof input.token !== 'string') throw invalid(); authority(); live.confirm(input.token, authority); return; }
          default: throw invalid();
        }
      }).then(state => {
        return { ...state, ...(responseSource && state.workspace.sources?.some(item => item.id === responseSource) ? { workspace: snapshot(responseSource, responsePitchView).workspace } : {}), ...(edit ? { edit } : {}), ...(favoriteId ? { favoriteId } : {}), ...(clipboard ? { clipboard } : {}) };
      });
    }
  async function openCapture(capture: ScoreClipCapture, forceNew: boolean, authority?: () => void) {
    authority?.();
    const work = editorWork(authority);
    if (!forceNew) {
      const currentRecord = await readScoreLiveRecord(storageDirectory, sessionId, summary.id, { projectKey });
      authority?.();
      if (!editor.isProject && currentRecord && currentRecord.targetGroupId === capture.targetGroupId &&
          currentRecord.targetPartId === capture.targetPartId && matchesCapturedScoreClip(currentRecord.baseline, capture.baseline, projectKey)) {
        await attachDraft(capture); return;
      }
      const savedDrafts = await listScoreDrafts(storageDirectory, sessionId);
      const currentDraft = savedDrafts.find(draft => draft.id === summary.id);
      for (const draft of [...(currentDraft ? [currentDraft] : []), ...savedDrafts.filter(draft => draft.id !== summary.id)]) {
        const saved = await readScoreLiveRecord(storageDirectory, sessionId, draft.id, { projectKey });
        authority?.();
        if (!saved || saved.targetGroupId !== capture.targetGroupId || saved.targetPartId !== capture.targetPartId || !matchesCapturedScoreClip(saved.baseline, capture.baseline, projectKey)) continue;
        const savedDocument = summary.id === draft.id ? editor.snapshot() : (await readScoreDraft(storageDirectory, sessionId, draft.id)).document;
        if (savedDocument.version === 3 || !linkedClipTargetAvailable(savedDocument, saved.targetGroupId, saved.targetPartId)) continue;
        if (summary.id !== draft.id) {
          const loaded = await readScoreDraft(storageDirectory, sessionId, draft.id);
          authority?.();
          await loadDraft(loaded, work);
        }
        authority?.(); await attachDraft(capture); return;
      }
    }
    authority?.(); await replace(capture.document, undefined, work);
    authority?.();
    const saved = await captureScoreLiveBaseline(storageDirectory, sessionId, summary.id, { ...capture.baseline, projectKey }, { projectKey, targetGroupId: capture.targetGroupId, targetPartId: capture.targetPartId });
    authority?.(); await live!.attach(summary.id, saved, capture);
  }
  await save();
  if (options.initialClip && !initial) await captureScoreLiveBaseline(storageDirectory, sessionId, summary.id, { ...options.initialClip.baseline, projectKey }, { projectKey, targetGroupId: options.initialClip.targetGroupId, targetPartId: options.initialClip.targetPartId });
  if (options.live) {
    live = createScoreLiveWindow({ ...options.live, storageDirectory, sessionId, projectKey,
      current: () => ({ draftId: summary.id, revision: editor.documentView().revision, document: () => editor.leaf(), saved: isSaved() }),
      ownerDocument: () => editor.snapshot(),
      ownsPendingSave: async (document, tx) => {
        const pending = pendingSave;
        return pending?.gesture?.isAuthorized() === true && isDeepStrictEqual(pending.document, document) &&
          (!pending.part || await pending.part.verifyCompanion(tx));
      },
      changed: () => { sequence++; options.changed?.(); } });
    await attachDraft(options.initialClip);
  }
  let stopShortcutUpdates: (() => void) | undefined;
  if (options.observeShortcutPreferences) {
    stopShortcutUpdates = subscribeScoreShortcutPreferences(storageDirectory, next => {
      shortcutPreferences = next;
      sequence++; options.changed?.();
    });
    try {
      const loaded = await readScoreShortcutPreferences(storageDirectory);
      if (shortcutPreferences.revision <= loaded.revision) shortcutPreferences = loaded;
    } catch (error) {
      stopShortcutUpdates();
      throw error;
    }
  }
  // Embedded tool editors open a fixed draft independently of the Session's score window.
  if (options.source?.kind !== 'draft' && !resume?.resumed) await rememberView(initializationSignal);
  function trustedAuthority(assertConnection?: () => void) {
    const generation = liveGeneration;
    return () => {
      options.assertCurrent?.(); assertConnection?.();
      if (generation !== liveGeneration || closing) throw new UiMessageError(uiMessage('This score window has disconnected. Reopen the score editor.'));
    };
  }
  function trustedOperate(method: 'movement_sources', value: unknown, assertConnection?: () => void): Promise<ScoreMovementSourcesReply>;
  function trustedOperate(method: 'midi_controls', value: unknown, assertConnection?: () => void): Promise<ScoreMidiControlsReply>;
  function trustedOperate(method: 'passage_preview', value: unknown, assertConnection?: () => void): Promise<ScorePassagePreviewReply>;
  function trustedOperate(method: ScoreTrackFormMethod, value: unknown, assertConnection?: () => void): Promise<ScoreTrackFormReply>;
  function trustedOperate(method: 'live_publish_lanes', value: unknown, assertConnection?: () => void): Promise<ScoreLaneFormReply>;
  function trustedOperate(method: 'live_publish_mapped_tracks', value: unknown, assertConnection?: () => void): Promise<ScoreMappedTrackReply>;
  function trustedOperate(method: string, value: unknown, assertConnection?: () => void): Promise<ScoreWindowCommandResult>;
  function trustedOperate(method: string, value: unknown, assertConnection?: () => void): Promise<ScoreWindowCommandResult | ScoreTrackFormReply | ScoreLaneFormReply | ScoreMappedTrackReply | ScorePassagePreviewReply | ScoreMidiControlsReply | ScoreMovementSourcesReply> {
      const authority = trustedAuthority(assertConnection);
      try { value = cloneJsonValue(value); } catch { return Promise.reject(invalid()); }
      if (method === 'movement_sources') return enqueue(async () => {
        const { draftId, expectedRevision } = record(value, ['draftId','expectedRevision']);
        if (!isSafeStorageId(draftId) || typeof expectedRevision !== 'number') throw invalid();
        await ensureOwner(); authority();
        const current = draftId === summary.id;
        if (current) selected({ draftId, expectedRevision });
        const document = current ? editor.snapshot() : await readMovementDraft(storageDirectory, sessionId, { draftId, expectedRevision });
        authority();
        return { movementSources: movementSources(document) };
      }, false);
      if (method === 'movement') return run(async () => {
        authority();
        await createNewDraft(parseMovementRequest(value), editorWork(authority), true);
      });
      if (method === 'passage_preview') return (async () => {
        const input = record(value, ['draftId','expectedRevision','id'], ['sourceId','view']);
        if(input.view!==undefined && input.view!=='piano-roll' && input.view!=='notation') throw invalid();
        if (!isSafeStorageId(input.id) || input.sourceId !== undefined && !isSafeStorageId(input.sourceId)) throw invalid();
        const check = () => {
          throwIfAborted(preparation.signal); authority(); selected(input);
          if (typeof input.sourceId==='string') editor.leaf(input.sourceId);
        };
        await tail; await ensureOwner(); check();
        const passagePreview = await readPassagePreview(storageDirectory,input.id,preparation.signal,input.view);
        await ensureOwner(); check();
        return { draftId: summary.id, expectedRevision: Number(input.expectedRevision), id: input.id, passagePreview };
      })();
      if (method === 'save_shortcuts' && options.observeShortcutPreferences) return run(async () => {
        const { config, expectedRevision } = record(value, ['config', 'expectedRevision']);
        if (typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw invalid();
        await ensureOwner(); authority();
        await saveScoreShortcutPreferences(storageDirectory, expectedRevision, config, authority);
      });
      if (!method.startsWith('live_') || method === 'live_enable' || method === 'live_confirm') return operate(method, value, authority, assertConnection);
      if (!live) return Promise.reject(invalid());
      try {
        if (method === 'live_off') { const input = record(value, ['draftId']); selected(input, false); authority(); liveGeneration++; live.stop(); return Promise.resolve(snapshot()); }
        if (method === 'live_recheck') { const input = record(value, ['draftId']); selected(input, false); return live.recheck(authority).then(() => run(async () => { authority(); if (summary.id === input.draftId && live!.view().sources) await attachDraft(); })); }
      } catch (error) { return Promise.reject(error); }
      if (method === 'live_publish_mapped_tracks') return enqueue(async () => {
        await ensureOwner(); authority();
        const input = record(value, ['draftId', 'expectedRevision', 'partIds'], ['sourceId', 'layoutId']);
        const view = publicationView(input), partIds = publicationPartIds(input.partIds);
        selected(input);
        const parts = publicationAddresses(editor.snapshot(), view, partIds);
        await save(input); authority();
        const form = { ...view, draftId: summary.id, expectedRevision: editor.revision, partIds };
        const mappedTracks = await live!.publicationMappedTracks(form, parts, authority);
        return { draftId: form.draftId, expectedRevision: form.expectedRevision, mappedTracks };
      }, false);
      if (method === 'live_publish_tracks' || method === 'live_publish_binding' || method === 'live_publish_lanes') return enqueue(async () => {
        await ensureOwner(); authority();
        const saving = method === 'live_publish_binding';
        const needsToken = saving || method === 'live_publish_lanes';
        const input = record(value, ['draftId', 'expectedRevision', 'partId', ...(needsToken ? ['token'] : [])], ['sourceId', 'layoutId']);
        const view = publicationView(input);
        if (typeof input.partId !== 'string' || needsToken && typeof input.token !== 'string') throw invalid();
        selected(input);
        const [part] = publicationAddresses(editor.snapshot(), view, [input.partId]);
        await save(input); authority();
        const form: ScorePublicationTrackForm = { ...view, draftId: summary.id, expectedRevision: Number(input.expectedRevision), partId: input.partId };
        if (method === 'live_publish_lanes') return withStorageTransaction(storageDirectory, async tx => {
          const head = await readScoreDraftInTransaction(tx, storageDirectory, sessionId, form.draftId, {projectKey, assertCurrent: authority});
          authority(); selected(input);
          if (head.document.revision !== form.expectedRevision) throw new ScoreDraftRevisionError();
          publicationAddresses(head.document, view, [form.partId]);
          return {draftId: form.draftId, expectedRevision: form.expectedRevision,
            publicationLanes: live!.publicationLanes(form, input.token as string, authority)};
        });
        const publicationTracks = await live!.publicationTracks(form, part!.address, authority, input.token as string | undefined);
        return {draftId: form.draftId, expectedRevision: form.expectedRevision, publicationTracks};
      }, false);
      let liveClips: ScoreWindowCommandResult['liveClips'];
      let publicationSlots: ScoreWindowCommandResult['publicationSlots'];
      return run(async () => {
        await ensureOwner();
        authority();
        if (method === 'live_set_tempo' || method === 'live_sync_locators' || method === 'live_confirm_project' || method === 'live_cancel_project') {
          const tempo=method==='live_set_tempo', review=method==='live_confirm_project' || method==='live_cancel_project';
          const input=record(value,['draftId','expectedRevision',...(tempo ? ['bpm'] : review ? ['token'] : [])]); selected(input);
          if (tempo && typeof input.bpm!=='number' || review && typeof input.token!=='string') throw invalid();
          await save(input); authority();
          if (method==='live_cancel_project') live!.cancelSet(input.token as string,authority);
          else if (review) await live!.confirmSet(input.token as string,authority);
          else await live!.prepareSet(tempo?'tempo':'locators',input.bpm as number | undefined,authority);
          return;
        }
        if (method === 'live_publish_slots') {
          const input = record(value, ['draftId', 'expectedRevision']);
          selected(input); publicationSlots = live!.choosePublicationSlots(); return;
        }
        if (method === 'live_publish_prepare') {
          const input = publicationInput(value);
          selected(input);
          publicationAddresses(editor.snapshot(), input, input.partIds);
          await save(input); authority();
          await live!.preparePublication(input, authority); return;
        }
        if (method === 'live_import_locators') {
          const input = record(value,['draftId','expectedRevision']); selected(input);
          await save(input); authority();
          const cues = live!.readLocators(), converting = !editor.isProject;
          const check = () => {
            authority(); selected(input);
            if (!isDeepStrictEqual(cues,live!.readLocators())) throw new UiMessageError(uiMessage('The Live locators changed. Import them again.'));
          };
          const existing = editor.sections ?? [];
          const adopted = cues.filter(c=>existing.some(s=>s.id===c.id && s.at===c.at && s.text===c.text)).map(c=>c.binding);
          const work = editorWork(check);
          if (converting) work.promotion = await promotionOptions();
          const changed = await editor.importLocators(cues.map(({binding:_binding,...section})=>section),input.expectedRevision as number, async doc=>{
            if (converting) await live!.drain();
            await storeSectionProject(doc,input.expectedRevision as number,check,{songId:String(options.live!.context.application.song.handle.id),cues:[...adopted,...cues.filter(c=>!existing.some(s=>s.id===c.id)).map(c=>c.binding)]});
          },work);
          if (!changed && adopted.length) {
            await withProjectClipLedger(storageDirectory,sessionId,summary.id,{projectKey,assertCurrent:check},async (ledger,head,_tx,persist)=>{
              if (head.revision!==input.expectedRevision || ledger.set?.operation) throw new ScoreDraftRevisionError();
              const missing=adopted.filter(c=>!ledger.set?.cues.some(bound=>bound.sectionId===c.sectionId));
              if (!missing.length) return;
              ledger.set ??= {songId:String(options.live!.context.application.song.handle.id),cues:[]};
              if (ledger.set.songId!==String(options.live!.context.application.song.handle.id)) throw new ScoreDraftRevisionError();
              ledger.set.cues.push(...missing);check();await persist();
            });
          }
          if (changed) { await attachDraft(); invalidateSessionState(storageDirectory,{sessionId,source:publicationSource}); }
          return;
        }
        if (method === 'live_list') { record(value, []); liveClips = live!.choose(); return; }
        if (method === 'live_append') {
          const input = record(value, ['draftId', 'expectedRevision', 'token', ...(Object.hasOwn(value as object, 'projectBeat') ? ['projectBeat'] : [])]);
          selected(input);
          if (typeof input.token !== 'string' || input.projectBeat !== undefined && (typeof input.projectBeat !== 'number' || !Number.isFinite(input.projectBeat) || input.projectBeat < 0)) throw invalid();
          await save(input); authority();
          const capture = await live!.select(input.token), revision = input.expectedRevision as number;
          if (capture.baseline.snapshot.location.kind === 'session' && input.projectBeat === undefined) throw invalid();
          await live!.drain();
          const check = () => {
            authority(); selected(input);
            const observed = readBoundScoreClip(options.live!.context, capture.binding);
            if (!scoreClipSnapshotMatches(observed, capture.baseline.snapshot, capture.baseline.sources)) throw invalid();
          };
          const work = editorWork(check); check();
          const base = await leafPlacement();
          await editor.append(capture.document, revision, async document => {
            try {
              remember(await saveScoreDraft(storageDirectory, sessionId, summary.id, { projectKey, expectedRevision: revision, document,
                assertCurrent: check, liveCapture: (tx, previous) => prepareProjectClipCapture(tx, storageDirectory, sessionId, summary.id, previous, document,
                  { ...capture, baseline: { ...capture.baseline, projectKey }, ...(typeof input.projectBeat === 'number' ? { projectBeat: input.projectBeat } : {}) }) }));
            } catch (error) {
              if (!isStorageCommitOutcomeUnknownError(error)) throw error;
              const committed = await readScoreDraft(storageDirectory, sessionId, summary.id);
              if (!isDeepStrictEqual(committed.document, document)) throw error;
              remember(committed.summary);
            }
          }, work, {
            ...(summary.original ? { originals: { current: 'original' } } : {}),
            ...(base.currentSourceId ? { currentSourceId: base.currentSourceId } : {}),
            playback: { ...(base.current ? { current: base.current } : {}), addition: capturedOccurrencePlayback(capture.baseline.snapshot, capture.document, capture.targetGroupId) },
            placement: live!.placement(capture.baseline.snapshot, input.projectBeat as number | undefined)
          });
          await attachDraft(); invalidateSessionState(storageDirectory, { sessionId, source: publicationSource }); return;
        }
        if (method === 'live_import') { const input = record(value, ['token']); if (typeof input.token !== 'string') throw invalid(); await save(); authority(); await openCapture(await live!.select(input.token), false, authority); return; }
        if (method === 'live_reload' || method === 'live_capture_new') {
          const input = record(value, ['draftId','expectedRevision'], ['targetId']);
          selected(input);
          if (input.targetId !== undefined && !isSafeStorageId(input.targetId)) throw invalid();
          // Resolving a structural save can advance the visible revision and deliver its authorized gesture.
          if (pendingSave?.part) await save(input);
          await live!.drain(); await save(input); authority();
          const target = await live!.sourceTarget(input.targetId as string | undefined);
          const context = options.live!.context, revision = input.expectedRevision as number;
          const observed = readBoundScoreClip(context,target.binding);
          if (method === 'live_capture_new') {
            await openCapture(await captureWindowScoreClip(context,target.binding.clip),true,authority); return;
          }
          try {
            if (live!.view().status === 'unconfirmed') throw new UiMessageError(uiMessage('Check the previous Live score operation before syncing again.'));
            if (!scoreClipGeometryMatches(observed,target.baseline.snapshot)) {
              throw new UiMessageError(uiMessage('The source Clip timing changed in Live. Keep this draft or capture the Clip as a new score.'));
            }
            const reviews=editor.reviewSourceChanges();
            const capturedSourceId = editor.isProject ? target.sourceId : undefined;
            const result = 'projection' in target && target.projection==='notes'
              ? await preparePublishedClipRefresh(editor.snapshot(),target.ledger,target,observed,reviews)
              : {...await refreshClipNotation(editor.leaf(capturedSourceId),target.groupId,target.partId,target.baseline.sources,observed.notes,reviews?.forSource(capturedSourceId)),sourceId:capturedSourceId};
            const sourceId = result.sourceId;
            const check = () => {
              authority(); selected(input);
              if (!scoreClipSnapshotMatches(readBoundScoreClip(context,target.binding),observed,observed.notes)) throw new UiMessageError(uiMessage('The Clip changed during readback. Read it again.'));
            };
            check();
            const changed = result.document && !isDeepStrictEqual(editor.leaf(sourceId),result.document);
            if (changed || !isDeepStrictEqual(target.baseline.snapshot,observed) || !isDeepStrictEqual(target.baseline.sources,result.sources)) {
              const persist = async (document:ScoreOwnerDocument) => {
                const sources='verify' in result && result.verify ? await result.verify(document) : result.sources;
                check();
                const next = {...target.baseline,snapshot:observed,sources,sourceRevision:target.baseline.sourceRevision+1,documentRevision:document.revision};
                try {
                  const prepare = (tx:StorageTransactionContext) => 'ledger' in target
                    ? prepareProjectClipRefresh(tx,storageDirectory,sessionId,summary.id,target.targetId,target.baseline,next,target.ledger.targets)
                    : prepareLeafClipRefresh(tx,storageDirectory,sessionId,summary.id,target.baseline,next);
                  const options = {projectKey,assertCurrent:check};
                  remember(changed ? await saveScoreDraft(storageDirectory,sessionId,summary.id,{document,expectedRevision:revision,...options,liveCapture:prepare})
                    : await saveScoreDraftLiveBaseline(storageDirectory,sessionId,summary.id,document,options,prepare));
                } catch (error) {
                  if (!isStorageCommitOutcomeUnknownError(error)) throw error;
                  const head = await readScoreDraft(storageDirectory,sessionId,summary.id);
                  const stored = 'ledger' in target
                    ? (await readProjectClipLedger(storageDirectory,sessionId,summary.id,{projectKey}))?.targets.find(t=>t.targetId===target.targetId)
                    : await readScoreLiveRecord(storageDirectory,sessionId,summary.id,{projectKey});
                  if (!isDeepStrictEqual(head.document,document) || !isDeepStrictEqual(stored?.baseline,next)) throw error;
                  remember(head.summary);
                }
              };
              if (changed && result.document) await editor.refreshSource(result.document,sourceId,revision,persist,editorWork(check),reviews);
              else await persist(editor.snapshot());
            }
            const head=await readScoreDraft(storageDirectory,sessionId,summary.id);
            if (head.document.revision!==editor.documentView().revision) throw new ScoreDraftRevisionError();
            authority(); await attachDraft(); invalidateSessionState(storageDirectory,{sessionId,source:publicationSource});
          } catch (error) { live!.refreshFailed(error); throw error; }
          return;
        }
        throw invalid();
      }).then(state => ({ ...state, ...(liveClips ? { liveClips } : {}), ...(publicationSlots ? { publicationSlots } : {}) }));
  }
  return {
    snapshot,
    subscribePassages(listener: () => void) { return subscribeMaterialLibraryInvalidations(storageDirectory, listener); },
    revokeLive() { liveGeneration++; live?.stop(); },
    openClip(clip: MidiClip<'1.0.0'>): Promise<ScoreWindowSnapshot> {
      return run(async () => {
        if (!live || !options.live) throw invalid();
        await ensureOwner(); await save();
        if (live.reusable(clip)?.draftId === summary.id) return;
        await openCapture(await captureWindowScoreClip(options.live.context, clip), false);
      });
    },
    async scoreTemplates(input:unknown, assertConnection?:()=>void):
      Promise<Pick<ScoreWindowCommandResult,'templatePage'|'templateDetails'|'templateReference'|'templateParts'>> {
      const authority = trustedAuthority(assertConnection);
      const operation = parseScoreTemplateOperation(cloneJsonValue(input));
      if (operation.action === 'list' || operation.action === 'read') {
        await ensureOwner(); authority();
        const result = await readScoreTemplateLibrary(storageDirectory,operation);
        await ensureOwner(); authority();
        return result;
      }
      if (operation.action === 'capture-parts') return enqueue(async () => {
        await ensureOwner(); authority(); selected(operation);
        return {templateParts:scoreOwnerStructure(editor.snapshot()).parts.map(part => part.name)};
      },false);
      return enqueue(() => withStorageTransaction(storageDirectory,async transaction => {
        await ensureOwner(); authority();
        if (operation.action === 'save') {
          selected(operation);
          const current = () => { authority(); selected(operation); };
          const ensemble = captureScoreEnsemble(editor.snapshot());
          return {templateReference:await changeScoreTemplateInTransaction(transaction,storageDirectory,{action:'save',id:operation.id,name:operation.name,ensemble},current)};
        }
        return {templateReference:await changeScoreTemplateInTransaction(transaction,storageDirectory,operation,authority)};
      }),false);
    },
    async notationPresets(input:unknown,assertConnection?:()=>void) {
      const authority = trustedAuthority(assertConnection), value = cloneJsonValue(input);
      return withStorageTransaction(storageDirectory,async () => {
        await ensureOwner(); authority();
        const result = await operateInstrumentLibrary(storageDirectory,value,authority);
        authority(); return result;
      });
    },
    trustedOperate,
    updateLanguage(value: UiLanguage) { language = value; sequence++; options.changed?.(); },
    async exportOriginal(draftId: unknown, callerSignal?: AbortSignal, fileId?: string): Promise<ScoreFile> {
      if (!isSafeStorageId(draftId)) throw invalid();
      const signal = callerSignal ? combineHostAbortSignals([preparation.signal, callerSignal]) : preparation.signal;
      await waitForPromiseWithSignal(tail, signal); throwIfAborted(signal);
      selected({ draftId }, false);
      const original = await readScoreOriginal(storageDirectory, sessionId, draftId, fileId);
      throwIfAborted(signal);
      if (!original) throw new UiMessageError(uiMessage('The original score file is unavailable.'));
      return originalScoreFile(original.metadata.name, original.bytes);
    },
    async exportFile(value: unknown, format: 'midi' | 'musicxml' | 'mxl', callerSignal?: AbortSignal): Promise<Uint8Array> {
      let params: unknown;
      try { params = cloneJsonValue(value); } catch { throw invalid(); }
      const input = scoreExportInput(params, format);
      return readExport(input, signal => {
        // The admitted in-memory document remains exportable when its storage needs recovery.
        const document = editor.snapshot();
        if (format === 'midi') return exportScoreMidi(document, { signal, ...(input.layoutId ? { layoutId: input.layoutId } : {}) });
        const xml = Buffer.from(exportScoreOwnerXml(document, input.layoutId as string | undefined, input.pitchView as ScorePitchView | undefined));
        return format === 'mxl' ? compressMusicXml(xml) : xml;
      }, callerSignal);
    },
    async exportNotationView(value: unknown, portable: boolean, assertConnection?: () => void, callerSignal?: AbortSignal): Promise<ScoreWindowSnapshot> {
      const input = scoreExportInput(cloneJsonValue(value), 'view');
      return readExport(input, () => {
        const state = snapshot();
        if (input.excerpt) {
          if (portable) throw invalid();
          state.workspace.document=exportScoreExcerptView(editor.snapshot(),input.excerpt,input);
          return state;
        }
        if (!portable && input.layoutId === undefined && input.pitchView === undefined && !state.workspace.layouts?.length) return state;
        const view = editor.documentView(undefined, input.pitchView, input.layoutId ?? FULL_SCORE_LAYOUT_ID);
        state.workspace.document = portable ? {
          ...view, xml: exportScoreOwnerXml(editor.snapshot(), input.layoutId, input.pitchView),
        } : view;
        return state;
      }, callerSignal, assertConnection);
    },
    exportMidi(value: unknown, signal?: AbortSignal): Promise<Uint8Array> { return this.exportFile(value, 'midi', signal); },
    operate: localOperate,
    clipboardOperate(method: string, value: unknown, assertConnection: () => void) { return localOperate(method, value, assertConnection); },
    importFile(name: string, input: Uint8Array, appendTo?: { draftId: string; expectedRevision: number }, assertConnection?: () => void): Promise<ScoreWindowSnapshot> {
      if (typeof name !== 'string' || !name || !isUint8Array(input) || !input.byteLength || input.byteLength > MAX_SCORE_FILE_BYTES) return Promise.reject(invalid());
      const bytes = Buffer.from(input);
      return run(async () => {
        await ensureOwner();
        if (appendTo) selected(appendTo);
        await save(appendTo);
        const work = editorWork(assertConnection); work.assertCurrent?.();
        const extension = extname(name).toLowerCase(), midi = extension === '.mid' || extension === '.midi';
        const imported: { document: ScoreOwnerDocument; openingPitchView?: ScorePitchView; openingLayoutId?: string; warnings?:string[] } = midi
          ? await importMidiScore(bytes, { title: basename(name, extension), signal: preparation.signal })
          : importPortableScoreWithView(importScoreFile(bytes, name));
        const { document, openingPitchView } = imported;
        const file = { name, bytes, mediaType: midi ? 'audio/midi' : extension === '.mxl' ? 'application/vnd.recordare.musicxml' : 'application/vnd.recordare.musicxml+xml' };
        function importedNotice() {importNotice=imported.warnings?.length?{draftId:summary.id,message:uiMessage(imported.warnings[0]!)}:undefined;}
        if (!appendTo) { await replace(document, file, work, openingPitchView, imported.openingLayoutId); importedNotice();return; }
        if (document.version === 3) throw new ScoreError('invalid-edit', 'Open this score project with Import score.');
        const fileId = materialIdentity([summary.id, String(appendTo.expectedRevision), name, createHash('sha256').update(bytes).digest('hex')]);
        await live?.drain();
        const base = await leafPlacement();
        await editor.append(document, appendTo.expectedRevision, async candidate => {
          try {
            remember(await saveScoreDraft(storageDirectory, sessionId, summary.id, { document: candidate, expectedRevision: appendTo.expectedRevision,
              liveCapture: (tx, previous) => prepareProjectClipCapture(tx, storageDirectory, sessionId, summary.id, previous, candidate),
              addedOriginal: { id: fileId, file }, projectKey, assertCurrent: work.assertCurrent! }));
          } catch (error) {
            if (!isStorageCommitOutcomeUnknownError(error)) throw error;
            const committed = await readScoreDraft(storageDirectory, sessionId, summary.id);
            if (!isDeepStrictEqual(committed.document, candidate) || !(await draftOriginalFiles(storageDirectory, committed.summary)).some(item => item.id === fileId)) throw error;
            remember(committed.summary);
          }
        }, work, {
          originals: { ...(summary.original ? { current: 'original' } : {}), addition: fileId },
          ...(base.currentSourceId ? { currentSourceId: base.currentSourceId } : {}), ...(base.current ? { playback: { current: base.current } } : {})
        });
        importedNotice();files = await draftOriginalFiles(storageDirectory, summary);
        await attachDraft();
        invalidateSessionState(storageDirectory, { sessionId, source: publicationSource });
      });
    },
    async abandonDeletedSession(): Promise<void> {
      if (closeWork) await closeWork.catch(() => {});
      if ((await listSessions(storageDirectory)).some(session => session.id === sessionId)) throw new UiMessageError(uiMessage('The owning Session still exists. Save this score before closing.'));
      closing = true; liveGeneration++; preparation.abort(); await live?.close(); await tail;
      stopShortcutUpdates?.();
      pendingCreation = undefined; pendingSave = undefined; unsavedGesture = undefined; savedRevision = editor.documentView().revision;
    },
    close(): Promise<void> {
      if (closeWork) return closeWork;
      if (closing) return Promise.resolve();
      closing = true; liveGeneration++; preparation.abort();
      const liveClosed = live?.close();
      closeWork = (async () => {
        await tail; await liveClosed;
        if (!isSaved()) await save();
        stopShortcutUpdates?.();
      })().catch(error => {
        live?.reopen(); closing = false; preparation = createHostAbortController(); sequence++; options.changed?.(); throw error;
      }).finally(() => { closeWork = undefined; });
      return closeWork;
    },
  };
}

export function scoreWindowError(error: unknown): UiMessage {
  if (error instanceof UiMessageError) return error.displayMessage;
  if (error instanceof ScoreDraftRevisionError) return uiMessage('Another window changed this score. Reload the saved version or export your changes.');
  if (error instanceof MaterialLibraryError || error instanceof AttachmentProcessingError || error instanceof StaffScoreError) return uiMessage(error.message);
  return uiMessage('The score operation could not finish. Try again.');
}
export type ScoreWindowState = Awaited<ReturnType<typeof createScoreWindowState>>;
