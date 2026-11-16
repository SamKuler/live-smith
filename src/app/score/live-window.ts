import { MidiClip, MidiTrack, type ExtensionContext } from '@ableton-extensions/sdk';
import { isDeepStrictEqual } from 'node:util';
import type { AgentActionPreview } from '../../agent/action-preview.js';
import { validateAgentPlan } from '../../agent/actions.js';
import { assertEditScopesAllow } from '../../agent/edit-scopes.js';
import { uiMessage, UiMessageError, type UiMessage } from '../../i18n/ui-message.js';
import { requiredEditScopesForAction, requiredEditScopesForPlan } from '../../live/action-permissions.js';
import { captureScoreClip, readBoundScoreClip, type ScoreClipBinding, type ScoreClipSnapshot } from '../../live/score-binding.js';
import { deriveScoreClipEditAction, scoreClipSnapshotMatches, ScoreClipEditError, type ScoreClipEditResolver } from '../../live/score-edit.js';
import { AgentPlanExecutionError, executeAgentPlanWithProgress } from '../../live/executor.js';
import type { LiveInteractionContext } from '../../live/context.js';
import { importClipScore } from '../../score/clip-source.js';
import type { ScoreDocument } from '../../score/types.js';
import { projectLinkedClip, resolveLinkedPart } from '../../score/linked-clip-projection.js';
import { createHostAbortController, throwIfAborted } from '../../runtime/host.js';
import { createStorageId } from '../../storage/id.js';
import { appendSessionEvent, loadSessionRecoveryEvents } from '../../storage/events.js';
import { listSessions } from '../../storage/sessions.js';
import { readScoreLiveRecord, withScoreLiveRecord, beginScoreLiveIntent, withPendingScoreLiveIntent, finishScoreLiveIntent, recordScoreLiveEvent, observeScoreLiveIntent, intentDigest,
  type ScoreLiveBaseline, type ScoreLiveRecord, type ScoreLiveIntent } from '../../storage/score-live.js';
import type { ScoreLiveView, ScoreLiveClipChoice } from '../../ui/score-state.js';
import { activeRecoveryLedgerFromEvents } from '../context/session-context.js';
import { invalidateSessionState } from '../session/session-state-events.js';
import { sessionMutationFence } from '../session/session-fences.js';
import { sessionMutationFenceKey } from '../session/session-mutation-fence.js';
import { createToolScope } from '../tools/tool-scope.js';
import { preflightAgentPlan } from '../agent-request.js';
import type { LiveMutationQueue } from '../live-mutation-queue.js';

type Api = ExtensionContext<'1.0.0'>;
type ScoreLiveGrant = { assertCurrent(): void };
type ScoreLiveCandidate = {
  draftId: string;
  document: ScoreDocument;
  targetPartId: string;
  binding: ScoreClipBinding;
  grant: ScoreLiveGrant;
  assertCurrent(): void;
};
export interface ScoreClipCapture { binding: ScoreClipBinding; baseline: ScoreLiveBaseline; document: ScoreDocument; targetGroupId: string; targetPartId: string }
export async function captureWindowScoreClip(context: Api, clip: MidiClip<'1.0.0'>): Promise<ScoreClipCapture> {
  const { binding, snapshot } = captureScoreClip(context, clip);
  const identity = { song: String(context.application.song.handle.id), track: String(binding.track.handle.id),
    parent: String(binding.clip.parent!.handle.id), clip: String(binding.clip.handle.id) };
  const imported = await importClipScore(snapshot.notes, { title: snapshot.clipName, partName: snapshot.trackName,
    sourceEndBeat: Math.max(snapshot.startMarker, snapshot.endMarker, snapshot.loopStart, snapshot.loopEnd) });
  return { binding, document: imported.document, targetGroupId: 'legacy-clip', targetPartId: imported.clipSource.partId, baseline: { identity, sourceRevision: 0, documentRevision: imported.document.revision,
    snapshot, sources: imported.clipSource.sources } };
}
export interface ScoreLiveDependencies { context: Api; mutationQueue: LiveMutationQueue; interaction: LiveInteractionContext; track?: MidiTrack<'1.0.0'> }
const problem = (message: string) => new UiMessageError(uiMessage(message));

/** The local editor calls accepted() after its save; Live work acquires its own Session and activation boundaries. */
export function createScoreLiveWindow(input: ScoreLiveDependencies & {
  storageDirectory: string; sessionId: string; projectKey: string;
  current(): { draftId: string; revision: number; document(): ScoreDocument; saved: boolean };
  ownsPendingSave?(document: ScoreDocument): boolean;
  changed(): void;
}) {
  const { context, storageDirectory, sessionId, projectKey } = input;
  const storageOptions = { projectKey };
  const songId = context.application.song.handle.id;
  const eventSource = Symbol('score-live');
  let track = input.track;
  let binding: ScoreClipBinding | undefined, record: ScoreLiveRecord | undefined, draftId: string | undefined;
  let grant: ScoreLiveGrant | undefined, closed = false, setRetired = false;
  let status: ScoreLiveView['status'] = 'offline', error: UiMessage | undefined;
  let preparing: AbortController | undefined;
  let preview: { token: string; revision: number; previews: AgentActionPreview[]; assertCurrent(): void } | undefined;
  const queued: ScoreLiveCandidate[] = [];
  let active: { controller: AbortController; started: boolean; work: Promise<void> } | undefined;
  const choices = new Map<string, MidiClip<'1.0.0'>>();
  const capturedDrafts = new Map<string, ScoreClipBinding>();
  const targets = new Map<string, string | null>();
  let targetPartId: string | undefined;
  let targetAvailability: { draftId: string; revision: number; groupId: string; partId: string; available: boolean } | undefined;
  function targetAvailable(current: { draftId: string; revision: number; document(): ScoreDocument }): boolean {
    if (!record || !targetPartId) return false;
    const groupId = record.targetGroupId ?? 'legacy-clip';
    if (targetAvailability?.draftId === current.draftId && targetAvailability.revision === current.revision
      && targetAvailability.groupId === groupId && targetAvailability.partId === targetPartId) return targetAvailability.available;
    const document = current.document();
    let available = false;
    try { available = resolveLinkedPart(document, groupId, targetPartId) === targetPartId; }
    catch { /* The recorded target is unavailable in this revision. */ }
    targetAvailability = { draftId: current.draftId, revision: current.revision, groupId, partId: targetPartId, available };
    return available;
  }
  const notify = () => input.changed();
  function stop() {
    grant = undefined; queued.length = 0; preview = undefined; preparing?.abort();
    if (active && !active.started) active.controller.abort();
    if (status !== 'unconfirmed' && status !== 'conflict') status = 'offline';
    notify();
  }
  function retireSet() {
    setRetired = true; stop(); binding = undefined; capturedDrafts.clear(); targets.clear(); targetPartId = undefined; status = 'conflict';
    error = uiMessage('The Live Set changed. Import the Clip from the current Set again.'); notify();
  }
  function assertBinding() {
    if (context.application.song.handle.id !== songId) retireSet();
    if (setRetired || closed || !binding || draftId !== input.current().draftId) throw problem('The source Clip is no longer linked. Open it again to continue editing.');
    try { return readBoundScoreClip(context, binding); }
    catch (reason) { stop(); throw reason; }
  }
  function identityMatches(capture: ScoreClipCapture, saved: ScoreLiveRecord) { return isDeepStrictEqual(capture.baseline.identity, saved.baseline.identity); }
  function view(): ScoreLiveView {
    const current = input.current();
    const readable = Boolean(binding && !closed && !setRetired && draftId === current.draftId);
    const waitingForSave = readable && grant && status === 'synced' && !current.saved;
    return { status: waitingForSave ? 'pending' : status, linked: Boolean(grant), canChoose: Boolean(track) && !closed && !setRetired,
      ...(record ? { source: { clipName: record.baseline.snapshot.clipName, trackName: record.baseline.snapshot.trackName, location: record.baseline.snapshot.location }, canLink: readable && targetAvailable(current), canReadSource: readable } : {}),
      ...(error ? { error } : {}), ...(preview ? { preview: { token: preview.token, revision: preview.revision, previews: preview.previews } } : {}) };
  }
  async function attach(id: string, saved: ScoreLiveRecord | undefined, capture?: ScoreClipCapture) {
    stop(); draftId = id; record = saved; binding = undefined; error = undefined; targetPartId = undefined; targetAvailability = undefined;
    if (saved) {
      if (!targets.has(id)) {
        let target = saved.targetPartId;
        if (!target) { try { target = resolveLinkedPart(input.current().document(), saved.targetGroupId ?? 'legacy-clip'); } catch { /* Historical target is unknown. */ } }
        targets.set(id, target ?? null);
      }
      targetPartId = targets.get(id) ?? undefined;
    }
    if (!setRetired && !capture && saved) {
      const known = capturedDrafts.get(id);
      if (known) { try { readBoundScoreClip(context, known); binding = known; } catch { /* A new explicit capture can restore this source. */ } }
    }
    if (!setRetired && capture && saved && identityMatches(capture, saved)) {
      binding = capture.binding; track = capture.binding.track instanceof MidiTrack ? capture.binding.track : track;
      capturedDrafts.set(id, binding);
    }
    status = saved?.pending || saved?.receipts.some(receipt => !receipt.eventRecorded) ? 'unconfirmed' : 'offline';
    if (saved?.pending?.observed) error = scoreClipSnapshotMatches(saved.pending.observed, saved.pending.baseline.snapshot, saved.pending.sources)
      ? uiMessage('The Live score operation needs checking. Your score is saved locally.')
      : new ScoreClipEditError('readback-mismatch', true, saved.pending.observed).displayMessage;
    notify();
  }
  function choose(): ScoreLiveClipChoice[] {
    if (!track) throw problem('Choose a current Live Clip.');
    if (setRetired || context.application.song.handle.id !== songId) { retireSet(); throw problem('The Live Set changed. Import the Clip from the current Set again.'); }
    const resolved = context.getObjectFromHandle(track.handle, MidiTrack);
    if (!context.application.song.tracks.some(candidate => candidate.handle.id === resolved.handle.id)) throw problem('The source Clip or its location changed. Import the Clip again.');
    track = resolved; choices.clear();
    const result: ScoreLiveClipChoice[] = [];
    const add = (clip: unknown, location: ScoreLiveClipChoice['location']) => {
      if (!(clip instanceof MidiClip)) return;
      const token = createStorageId('clip-choice'); choices.set(token, clip);
      result.push({ token, name: clip.name, location });
    };
    track.arrangementClips.forEach((clip, index) => add(clip, { kind: 'arrangement', clipIndex: index }));
    track.clipSlots.forEach((slot, index) => add(slot.clip, { kind: 'session', slotIndex: index }));
    track.takeLanes.forEach((lane, laneIndex) => lane.clips.forEach((clip, clipIndex) => add(clip, { kind: 'take-lane', laneIndex, laneName: lane.name, clipIndex })));
    return result;
  }
  async function select(token: string) {
    const clip = choices.get(token); choices.clear();
    if (setRetired || !clip || context.application.song.handle.id !== songId) throw problem('Choose a current Live Clip.');
    const capture = await captureWindowScoreClip(context, clip);
    if (capture.binding.track.handle.id !== track?.handle.id) throw problem('Choose a current Live Clip.');
    return capture;
  }
  async function recoveryAvailable(ownOperation?: string) {
    const events = await loadSessionRecoveryEvents(storageDirectory, sessionId);
    const others = ownOperation ? events.filter(event => event.applyOperation?.id !== ownOperation) : events;
    if (activeRecoveryLedgerFromEvents(others)) throw problem('This Session has an unfinished Live operation. Inspect and resolve it in chat before syncing the score.');
    return events;
  }
  async function session() {
    const found = (await listSessions(storageDirectory, projectKey)).find(value => value.id === sessionId && !value.archivedAt);
    if (!found) throw problem('The owning Session is unavailable for this score.');
    return found;
  }
  function accepted(document: ScoreDocument, authority?: () => void) {
    if (!authority) { stop(); return; }
    try { authority(); } catch { stop(); return; }
    preview = undefined;
    if (record && draftId === input.current().draftId && !targetAvailable({ draftId, revision: document.revision, document: () => document })) { stop(); return; }
    if (!grant || !binding || !record || !targetPartId || draftId !== input.current().draftId) return;
    try { grant.assertCurrent(); } catch { stop(); return; }
    queued.push({ draftId, document, targetPartId, binding, grant, assertCurrent: authority });
    status = 'pending'; error = undefined; pump();
  }
  function prepareGesture(authority?: () => void) {
    const ownedDraftId = draftId, ownedGrant = grant;
    const sameOwner = () => draftId === ownedDraftId && grant === ownedGrant;
    return {
      accept(document: ScoreDocument) { if (sameOwner()) accepted(document, authority); },
      isAuthorized() {
        if (!sameOwner() || !authority || !ownedGrant) return false;
        try { authority(); ownedGrant.assertCurrent(); return true; }
        catch { return false; }
      },
    };
  }
  function pump() {
    if (active || closed) return;
    const candidate = queued.shift();
    if (!candidate) return;
    const { binding: ownedBinding } = candidate;
    const controller = createHostAbortController();
    const job = { controller, started: false, uncertain: false, work: Promise.resolve() };
    const assertCurrent = () => {
      throwIfAborted(controller.signal); candidate.assertCurrent(); candidate.grant.assertCurrent();
      if (context.application.song.handle.id !== songId) retireSet();
      if (setRetired || binding !== ownedBinding || grant !== candidate.grant || candidate.draftId !== draftId || candidate.draftId !== input.current().draftId || closed) throw problem('The source Clip is no longer linked. Open it again to continue editing.');
      readBoundScoreClip(context, ownedBinding);
    };
    // The saved head can advance while this candidate waits. Its exact contents must
    // still belong to this editor, while projection uses the candidate's own snapshot.
    const acceptedDraft = {
      document: candidate.document,
      ownsHead(document: ScoreDocument) {
        if (isDeepStrictEqual(queued.at(-1)?.document, document) || input.ownsPendingSave?.(document)) return true;
        const current = input.current();
        return current.draftId === candidate.draftId && current.saved && current.revision === document.revision
          && isDeepStrictEqual(current.document(), document);
      },
    };
    const candidateOptions = { ...storageOptions, acceptedDraft, signal: controller.signal, assertCurrent };
    const updateAfterCandidate = (saved: ScoreLiveRecord) => {
      if (draftId !== candidate.draftId || binding !== ownedBinding) return;
      record = saved; status = grant ? queued.length ? 'pending' : 'synced' : 'offline';
      error = undefined; notify();
    };
    active = job;
    job.work = sessionMutationFence.runNamed(sessionMutationFenceKey(storageDirectory, sessionId), 'score-live', controller.signal, async () => {
      const saved = await readScoreLiveRecord(storageDirectory, sessionId, candidate.draftId, candidateOptions);
      if (!saved || saved.pending || saved.receipts.some(receipt => !receipt.eventRecorded)) throw problem('Check the previous Live score operation before syncing again.');
      if (candidate.document.revision < saved.baseline.documentRevision) throw problem('The score changed. Review its current changes.');
      await recoveryAvailable();
      const currentSession = await session();
      assertCurrent();
      const candidateSources = await projectLinkedClip(candidate.document, saved.targetGroupId ?? 'legacy-clip', resolveLinkedPart(candidate.document, saved.targetGroupId ?? 'legacy-clip', candidate.targetPartId), controller.signal);
      assertCurrent();
      const action = deriveScoreClipEditAction('score-window', saved.baseline.sourceRevision, saved.baseline.sources, candidateSources);
      if (!action.changes.length) {
        await withScoreLiveRecord(storageDirectory, sessionId, candidate.draftId, candidateOptions, current => {
          if (!current || current.pending || current.receipts.some(receipt => !receipt.eventRecorded) ||
            !isDeepStrictEqual(current.baseline, saved.baseline)) throw problem('Check the previous Live score operation before syncing again.');
          assertCurrent();
          const observed = readBoundScoreClip(context, ownedBinding);
          if (!scoreClipSnapshotMatches(observed, current.baseline.snapshot, current.baseline.sources)) throw new ScoreClipEditError('source-conflict', false, observed);
          updateAfterCandidate(current);
        });
        return;
      }
      const plan = validateAgentPlan({ message: 'Edit linked score', actions: [action] });
      const resolver: ScoreClipEditResolver = id => id === 'score-window' ? { binding: ownedBinding, baseline: saved.baseline.snapshot,
        sources: saved.baseline.sources, candidateSources: candidateSources, sourceRevision: saved.baseline.sourceRevision, assertCurrent } : undefined;
      const scope = createToolScope({ storageDirectory, projectKey, session: currentSession, signal: controller.signal }); scope.subscribe();
      let intent: ScoreLiveIntent | undefined, observed: ScoreClipSnapshot | undefined;
      try {
        const guard = await preflightAgentPlan(context, input.interaction, plan, controller.signal, undefined, undefined, {
          refresh: async () => { assertCurrent(); await scope.readEditScopes(); assertCurrent(); },
          assert: (proposed, bindings) => { assertCurrent(); assertEditScopesAllow(requiredEditScopesForPlan(context, proposed, bindings), scope.currentEditScopes()); },
        }, undefined, resolver);
        await input.mutationQueue.run(controller.signal, async () => {
          const bindings = await guard(); assertCurrent();
          const value = { operationId: createStorageId('score-apply'), documentRevision: candidate.document.revision,
            baseline: saved.baseline, sources: candidateSources };
          intent = { ...value, digest: intentDigest(value) };
          job.uncertain = true;
          await beginScoreLiveIntent(storageDirectory, sessionId, candidate.draftId, intent, candidateOptions);
          await appendSessionEvent(storageDirectory, sessionId, { kind: 'apply_requested', content: 'Sync score notes to Live.', applyOperation: { id: intent.operationId, status: 'proposed' } });
          const outcome = await withPendingScoreLiveIntent(storageDirectory, sessionId, candidate.draftId, intent, candidateOptions,
            async transaction => {
              await scope.readEditScopes(transaction);
              return executeAgentPlanWithProgress(context, plan, input.interaction.target, controller.signal, bindings, (index, current) => {
                assertCurrent(); assertEditScopesAllow(requiredEditScopesForAction(context, current, index, bindings), scope.currentEditScopes());
                job.started = true;
              });
            });
          // Score setters and readback are synchronous. Cancellation after this point only stops later candidates.
          job.started = true;
          const result = outcome.scoreEdits?.[0];
          if (!result) throw problem('Live did not return a score edit result.');
          observed = result.snapshot;
          const settled = await finishScoreLiveIntent(storageDirectory, sessionId, candidate.draftId, intent, result, storageOptions);
          const recorded = await settleEvent(candidate.draftId, settled, intent.operationId); job.uncertain = false;
          updateAfterCandidate(recorded);
        });
      } catch (reason) {
        const cause = reason instanceof AgentPlanExecutionError ? reason.cause : reason;
        if (cause instanceof ScoreClipEditError) { job.started = cause.writeAttempted; observed = cause.observed; }
        if (intent && job.started && observed) await observeScoreLiveIntent(storageDirectory, sessionId, candidate.draftId, intent, observed, storageOptions).catch(() => {});
        if (intent && !job.started) {
          // A failed intent write may have committed. Recover by its exact ID before deciding whether there is anything to cancel.
          const persisted = await readScoreLiveRecord(storageDirectory, sessionId, candidate.draftId, storageOptions);
          if (persisted?.pending?.operationId === intent.operationId) {
            const cancelled = await finishScoreLiveIntent(storageDirectory, sessionId, candidate.draftId, intent, undefined, storageOptions);
            await settleEvent(candidate.draftId, cancelled, intent.operationId);
          }
          job.uncertain = false;
        }
        throw reason;
      } finally { scope.close(); }
    }).catch(reason => {
      if (controller.signal.aborted && !job.started && !job.uncertain) return;
      if (draftId === candidate.draftId && binding === ownedBinding) {
        grant = undefined; queued.length = 0; status = job.started || job.uncertain ? 'unconfirmed' : 'conflict';
        error = reason instanceof UiMessageError ? reason.displayMessage : reason instanceof AgentPlanExecutionError && reason.cause instanceof UiMessageError ? reason.cause.displayMessage : uiMessage('The Live score operation needs checking. Your score is saved locally.');
        notify();
      }
    }).finally(() => {
      invalidateSessionState(storageDirectory, { sessionId, source: eventSource });
      if (active === job) active = undefined; pump();
    });
  }
  async function settleEvent(id: string, saved: ScoreLiveRecord, operationId: string) {
    const receipt = saved.receipts.find(item => item.operationId === operationId)!;
    const events = await loadSessionRecoveryEvents(storageDirectory, sessionId);
    if (!events.some(event => event.kind === 'apply_result' && event.applyOperation?.id === operationId)) {
      await appendSessionEvent(storageDirectory, sessionId, { kind: 'apply_result', content: receipt.status === 'applied' ? 'Score notes synced to Live.' : 'Score sync cancelled.',
        applyOperation: { id: operationId, status: receipt.status } });
    }
    return recordScoreLiveEvent(storageDirectory, sessionId, id, operationId, storageOptions);
  }
  async function enable(authority: () => void) {
    authority();
    if (active) throw problem('Wait for the current Live score operation to finish.');
    const current = input.current();
    if (!current.saved || !record || !binding) throw problem('Check the previous Live score operation before syncing again.');
    const owned = binding;
    const savedRecord = await readScoreLiveRecord(storageDirectory, sessionId, current.draftId, storageOptions);
    authority();
    if (binding !== owned || current.draftId !== input.current().draftId || current.revision !== input.current().revision) throw problem('The score changed. Review its current changes.');
    if (!savedRecord) throw problem('The source Clip is no longer linked. Open it again to continue editing.');
    record = savedRecord;
    if (status === 'unconfirmed' || savedRecord.pending || savedRecord.receipts.some(receipt => !receipt.eventRecorded)) {
      status = 'unconfirmed'; stop();
      throw problem('Check the previous Live score operation before syncing again.');
    }
    if (!targetAvailable(current)) throw problem('The linked score part cannot be identified. Capture the Clip again.');
    const observed = assertBinding();
    if (!scoreClipSnapshotMatches(observed, record.baseline.snapshot, record.baseline.sources)) { status = 'conflict'; notify(); throw problem('The source Clip notes changed in Live. Reconcile the draft with Live before applying it.'); }
    const candidateDocument = current.document();
    const candidateSources = await projectLinkedClip(candidateDocument, savedRecord.targetGroupId ?? 'legacy-clip', resolveLinkedPart(candidateDocument, savedRecord.targetGroupId ?? 'legacy-clip', targetPartId));
    await session(); authority();
    if (record !== savedRecord || binding !== owned || current.draftId !== input.current().draftId || current.revision !== input.current().revision) throw problem('The score changed. Review its current changes.');
    const latestObserved = assertBinding();
    if (!scoreClipSnapshotMatches(latestObserved, savedRecord.baseline.snapshot, savedRecord.baseline.sources)) throw new ScoreClipEditError('source-conflict', false, latestObserved);
    const action = deriveScoreClipEditAction('score-window', record.baseline.sourceRevision, record.baseline.sources, candidateSources);
    if (!action.changes.length) { authority(); grant = { assertCurrent: authority }; status = 'synced'; error = undefined; notify(); return; }
    const controller = createHostAbortController();
    const saved = record, ownedBinding = binding;
    const resolver: ScoreClipEditResolver = id => id === 'score-window' ? { binding: ownedBinding, baseline: saved.baseline.snapshot, sources: saved.baseline.sources,
      candidateSources, sourceRevision: saved.baseline.sourceRevision, assertCurrent: () => { authority(); if (binding !== ownedBinding) throw problem('Choose a current Live Clip.'); assertBinding(); } } : undefined;
    const plan = validateAgentPlan({ message: 'Sync current score changes', actions: [action] });
    preparing = controller;
    let guard: Awaited<ReturnType<typeof preflightAgentPlan>>;
    try { guard = await preflightAgentPlan(context, input.interaction, plan, controller.signal, undefined, undefined, undefined, undefined, resolver); }
    finally { if (preparing === controller) preparing = undefined; }
    throwIfAborted(controller.signal); authority();
    if (current.draftId !== input.current().draftId || current.revision !== input.current().revision) throw problem('The score changed. Review its current changes.');
    preview = { token: createStorageId('score-preview'), revision: current.revision, previews: guard.previews ?? [], assertCurrent: authority };
    status = 'review'; notify();
  }
  function confirm(token: string, authority: () => void) {
    authority();
    const current = input.current();
    if (!preview || preview.token !== token || preview.revision !== current.revision) throw problem('The score changed. Review its current changes.');
    preview.assertCurrent();
    grant = { assertCurrent: authority }; preview = undefined; accepted(current.document(), authority);
  }
  async function recheck(authority: () => void) {
    authority(); stop();
    const previous = active?.work;
    const id = draftId, ownedBinding = binding;
    if (!id || !ownedBinding || closed) throw problem('Open the source Clip again before checking its result.');
    const controller = createHostAbortController();
    const job = { controller, started: false, uncertain: false, work: Promise.resolve() };
    active = job;
    job.work = (async () => {
      await previous?.catch(() => {}); authority();
      return sessionMutationFence.runNamed(sessionMutationFenceKey(storageDirectory, sessionId), 'score-live', controller.signal, async () => {
      await session();
      let saved = await readScoreLiveRecord(storageDirectory, sessionId, id, storageOptions);
      if (!saved) return;
      const pending = saved.pending;
      await recoveryAvailable(pending?.operationId ?? saved.receipts.find(receipt => !receipt.eventRecorded)?.operationId);
      await input.mutationQueue.run(controller.signal, async () => {
        authority();
        if (binding !== ownedBinding || draftId !== id) throw problem('Choose a current Live Clip.');
        const observed = assertBinding(); throwIfAborted(controller.signal); authority();
        if (pending) {
          const applied = scoreClipSnapshotMatches(observed, pending.baseline.snapshot, pending.sources);
          if (!applied && !scoreClipSnapshotMatches(observed, pending.baseline.snapshot, pending.baseline.sources)) throw problem('Live has different notes or timing. Keep this score offline and inspect the Clip.');
          job.started = true;
          saved = await finishScoreLiveIntent(storageDirectory, sessionId, id, pending, applied ? { snapshot: observed, sources: pending.sources } : undefined, storageOptions);
        }
        job.started = true;
        for (const receipt of saved!.receipts.filter(receipt => !receipt.eventRecorded)) saved = await settleEvent(id, saved!, receipt.operationId);
        if (draftId === id && binding === ownedBinding) { record = saved; status = 'offline'; error = undefined; notify(); }
      });
      });
    })().finally(() => { invalidateSessionState(storageDirectory, { sessionId, source: eventSource }); if (active === job) active = undefined; });
    return job.work;
  }
  return { view, attach, choose, select, accepted, prepareGesture, enable, confirm, recheck, stop,
    refresh() { if (context.application.song.handle.id !== songId) retireSet(); },
    reusable(clip: MidiClip<'1.0.0'>) {
      if (setRetired || !draftId) return;
      const known = capturedDrafts.get(draftId);
      if (!known || known !== binding || known.clip.handle.id !== clip.handle.id) return;
      try { readBoundScoreClip(context, known); return { draftId, binding: known }; } catch { return; }
    },
    async recapture() { assertBinding(); return captureWindowScoreClip(context, binding!.clip); },
    async close() { closed = true; stop(); await active?.work.catch(() => {}); },
    reopen() { closed = false; },
  };
}
export type ScoreLiveWindow = ReturnType<typeof createScoreLiveWindow>;
