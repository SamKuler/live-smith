import { publicationTrack, publicationTakeLane, emptyPublicationSlot, prepareScorePublication, recheckScorePublication, publicationPending, type ScorePublicationRequest } from './publication-operation.js';
import { matchedPublicationTrack, type ObservedTrack } from './publication-mapping.js';
import { publicationHistory } from './publication-history.js';
import { ArrangementRangeOccupiedError } from '../../live/resolve.js';
import { ScoreTrackRetryError } from '../../ui/score-state.js';
import { liveTargetAvailable } from './live-target.js';
import { prepareScoreSet, recheckScoreSet } from './set-operation.js';
import type { ScoreCueBinding, ScoreSetLedger, ScorePublicationSessionSlot, ScorePublicationTakeLane } from '../../storage/score-live-project.js';
import { cloneJsonValue } from '../../model/json-clone.js';
import { materialIdentity } from '../../storage/material-reference.js';
import { MidiClip, MidiTrack, type ExtensionContext } from '@ableton-extensions/sdk';
import { isDeepStrictEqual } from 'node:util';
import type { AgentActionPreview } from '../../agent/action-preview.js';
import { validateAgentPlan } from '../../agent/actions.js';
import { assertEditScopesAllow } from '../../agent/edit-scopes.js';
import { uiMessage, UiMessageError, type UiMessage } from '../../i18n/ui-message.js';
import { requiredEditScopesForAction, requiredEditScopesForPlan } from '../../live/action-permissions.js';
import { captureScoreClip, observedSetTempo, readBoundScoreClip, type ScoreClipBinding, type ScoreClipSnapshot } from '../../live/score-binding.js';
import { deriveScoreClipEditAction, scoreClipSnapshotMatches, ScoreClipEditError, type ScoreClipEditResolver } from '../../live/score-edit.js';
import { AgentPlanExecutionError, executeAgentPlanWithProgress } from '../../live/executor.js';
import type { LiveInteractionContext } from '../../live/context.js';
import { clipNumberFraction, clipFractionNumber } from '../../score/clip-time.js';
import { disambiguateScoreLabels } from '../../score/position-label.js';
import { importClipScore } from '../../score/clip-source.js';
import { captureLiveActionPreflightObservation } from '../../live/preflight.js';
import { prepareProjectClipPlan, applyProjectClipGesture, recheckProjectClipOperation } from './project-live-operation.js';
import type { StorageTransactionContext } from '../../storage/persistence.js';
import type { ScoreOwnerDocument } from '../../score/project.js';
import { activeProjectClipTargets, capturedClipPlacement, readPartTrackBinding, replacePartTrackBinding, withProjectClipLedger, type ScorePartAddress, projectFrontExtension, readProjectClipLedger, unresolvedProjectOperation, type ProjectClipLedger } from '../../storage/score-live-project.js';
import type { ScoreDocument } from '../../score/types.js';
import { projectLinkedClip, linkedClipTargetAvailable } from '../../score/linked-clip-projection.js';
import { createHostAbortController, throwIfAborted } from '../../runtime/host.js';
import { createStorageId } from '../../storage/id.js';
import { ScoreDraftRevisionError } from '../../storage/score-drafts.js';
import { appendSessionEvent, loadLatestApplyResultOperationId, loadSessionRecoveryEvents } from '../../storage/events.js';
import { listSessions } from '../../storage/sessions.js';
import { matchesCapturedScoreClip, readScoreLiveRecord, withScoreLiveRecord, beginScoreLiveIntent, withPendingScoreLiveIntent, finishScoreLiveIntent, recordScoreLiveEvent, observeScoreLiveIntent, intentDigest,
  type ScoreLiveBaseline, type ScoreLiveRecord, type ScoreLiveIntent } from '../../storage/score-live.js';
import type { ScoreLiveView, ScoreLiveClipChoice, ScorePublicationInput, ScorePublicationTrackForm, ScorePublishTracks, ScorePublishSlotChoice, ScorePublishLaneChoice, ScoreMappedTrackForm, ScorePublishMappedTracks } from '../../ui/score-state.js';
import { activeRecoveryLedgerFromEvents } from '../context/session-context.js';
import { invalidateSessionState } from '../session/session-state-events.js';
import { sessionMutationFence } from '../session/session-fences.js';
import { sessionMutationFenceKey } from '../session/session-mutation-fence.js';
import { createToolScope } from '../tools/tool-scope.js';
import { preflightAgentPlan } from '../agent-request.js';
import type { LiveMutationQueue } from '../live-mutation-queue.js';

type Api = ExtensionContext<'1.0.0'>;
type ScoreLiveGrant = { assertCurrent(): void };
type ScoreLiveCandidate = { draftId: string; grant: ScoreLiveGrant; assertCurrent(): void } & (
  { kind: 'clip'; document: ScoreDocument; targetGroupId: string; targetPartId: string; binding: ScoreClipBinding } |
  { kind: 'project'; document: ScoreOwnerDocument; bindings: Map<string, ScoreClipBinding> }
);
export interface ScoreClipCapture { binding: ScoreClipBinding; baseline: Omit<ScoreLiveBaseline, 'projectKey'>; document: ScoreDocument; targetGroupId: string; targetPartId: string }
export async function captureWindowScoreClip(context: Api, clip: MidiClip<'1.0.0'>): Promise<ScoreClipCapture> {
  const { binding, snapshot } = captureScoreClip(context, clip);
  const identity = { song: String(context.application.song.handle.id), track: String(binding.track.handle.id),
    parent: String(binding.clip.parent!.handle.id), clip: String(binding.clip.handle.id) };
  const imported = await importClipScore(snapshot.notes, { title: snapshot.clipName, partName: snapshot.trackName,
    ...(snapshot.sceneMeter ? {meter: snapshot.sceneMeter} : {}),
    ...(snapshot.setTempo === undefined ? {} : {tempo:snapshot.setTempo}),
    sourceStartBeat: Math.min(snapshot.startMarker, snapshot.loopStart),
    sourceEndBeat: Math.max(snapshot.startMarker, snapshot.endMarker, snapshot.loopStart, snapshot.loopEnd) });
  return { binding, document: imported.document, targetGroupId: imported.group.id, targetPartId: imported.partId, baseline: { identity, sourceRevision: 0, documentRevision: imported.document.revision,
    snapshot, sources: imported.group.sources } };
}
export interface ScoreLiveDependencies { context: Api; mutationQueue: LiveMutationQueue; interaction: LiveInteractionContext; track?: MidiTrack<'1.0.0'> }
const problem = (message: string) => new UiMessageError(uiMessage(message));

/** The local editor calls accepted() after its save; Live work acquires its own Session and activation boundaries. */
export function createScoreLiveWindow(input: ScoreLiveDependencies & {
  storageDirectory: string; sessionId: string; projectKey: string;
  current(): { draftId: string; revision: number; document(): ScoreDocument; saved: boolean };
  ownerDocument?(): ScoreOwnerDocument;
  ownsPendingSave?(document: ScoreOwnerDocument, tx: StorageTransactionContext): Promise<boolean>;
  changed(): void;
}) {
  const { context, storageDirectory, sessionId, projectKey } = input;
  const storageOptions = { projectKey };
  const songId = context.application.song.handle.id;
  const eventSource = Symbol('score-live');
  let project: (Pick<ProjectClipLedger, 'targets' | 'leafSourceId'> & { leaf: boolean }) | undefined;
  let lastResult: ScoreLiveView['lastResult'];
  function rememberResult(op: ProjectClipLedger['operations'][number] | undefined) {
    lastResult = op && { revision: op.revision, status: op.status, targets: op.changes.map(change => ({
      targetId: change.targetId, ...(change.result ? { outcome: change.result } : {}),
    })) };
  }
  let publicationState: ProjectClipLedger | undefined;
  let setLedger: ScoreSetLedger | undefined;
  let setController: AbortController | undefined;
  let setReview: { view:NonNullable<ScoreLiveView['preview']>; apply(confirmingAuthority:()=>void):Promise<void> } | undefined;
  let projectAvailability: { revision: number; available: boolean } | undefined;
  let projectBindings = new Map<string, ScoreClipBinding>();
  let binding: ScoreClipBinding | undefined, record: ScoreLiveRecord | undefined, draftId: string | undefined;
  let grant: ScoreLiveGrant | undefined, closed = false, setRetired = false;
  let status: ScoreLiveView['status'] = 'offline', error: UiMessage | undefined;
  let preparing: AbortController | undefined;
  let preview: { token: string; revision: number; previews: AgentActionPreview[]; assertCurrent(): void } | undefined;
  const queued: ScoreLiveCandidate[] = [];
  let active: { controller: AbortController; started: boolean; work: Promise<void> } | undefined;
  type TrackForm = { input: ScorePublicationTrackForm; address: ScorePartAddress; before: ReturnType<typeof readPartTrackBinding> };
  type TrackChoice = { kind: 'track'; form: TrackForm; trackId: string } | { kind: 'clear'; form: TrackForm };
  type MappedTrackScope = Omit<ScoreMappedTrackForm, 'partIds'> & { labels: ReadonlyMap<string, string | undefined> };
  type MappedTrackChoice = { kind: 'mapped-track'; form: MappedTrackScope; track: ObservedTrack };
  type LaneChoice = {kind: 'take-lane'; form: TrackForm; trackId: string; lane: ScorePublicationTakeLane};
  const choices = new Map<string, TrackChoice | LaneChoice | MappedTrackChoice | { kind: 'slot'; draftId: string; revision: number; slot: ScorePublicationSessionSlot } | { kind: 'clip'; clip: MidiClip<'1.0.0'>; trackId: bigint; parentId: bigint; draftId: string; location: ScoreClipSnapshot['location'] }>();
  const capturedDrafts = new Map<string, ScoreClipBinding>();
  let targetAvailability: { draftId: string; revision: number; groupId: string; partId: string; available: boolean } | undefined;
  function targetAvailable(current: { draftId: string; revision: number; document(): ScoreDocument }): boolean {
    if (!record) return false;
    const { targetGroupId: groupId, targetPartId } = record;
    if (targetAvailability?.draftId === current.draftId && targetAvailability.revision === current.revision
      && targetAvailability.groupId === groupId && targetAvailability.partId === targetPartId) return targetAvailability.available;
    const available = linkedClipTargetAvailable(current.document(), groupId, targetPartId);
    targetAvailability = { draftId: current.draftId, revision: current.revision, groupId, partId: targetPartId, available };
    return available;
  }
  const notify = () => input.changed();
  function revokeWork() {
    const previousStatus = status;
    const hadLinkOrReview = Boolean(grant || preview || setReview);
    setController?.abort(); setReview=undefined;
    choices.clear(); grant = undefined; queued.length = 0; preview = undefined; preparing?.abort();
    if (active && !active.started) active.controller.abort();
    if (status !== 'unconfirmed' && status !== 'conflict') status = 'offline';
    return hadLinkOrReview || status !== previousStatus;
  }
  function stop() {
    if (revokeWork()) notify();
  }
  function retireSet() {
    setRetired = true; stop(); projectBindings.clear(); binding = undefined; capturedDrafts.clear(); status = 'conflict';
    error = uiMessage('The Live Set changed. Import the Clip from the current Set again.'); notify();
  }
  function assertBinding() {
    if (context.application.song.handle.id !== songId) retireSet();
    if (setRetired || closed || !binding || draftId !== input.current().draftId) throw problem('The source Clip is no longer linked. Open it again to continue editing.');
    try { return readBoundScoreClip(context, binding); }
    catch (reason) { stop(); throw reason; }
  }
  function identityMatches(capture: ScoreClipCapture, saved: ScoreLiveRecord) { return saved.targetGroupId === capture.targetGroupId && saved.targetPartId === capture.targetPartId && matchesCapturedScoreClip(saved.baseline, capture.baseline, projectKey); }
  function locatorReference() {
    if (closed || setRetired || draftId !== input.current().draftId) return;
    const targets = project ? project.targets.map(target => ({
      baseline: target.baseline, projectBeat: target.projectBeat, bound: projectBindings.get(target.targetId),
    })) : record ? [{baseline:record.baseline,projectBeat:0,bound:binding}] : [];
    const shift = clipNumberFraction(projectFrontExtension(targets));
    const references = targets.filter(t=>t.baseline.projectKey === projectKey && t.baseline.snapshot.location.kind !== 'session').map(t=>({
      baseline:t.baseline, bound:t.bound,
      origin:clipNumberFraction(t.baseline.snapshot.startTime).sub(clipNumberFraction(t.projectBeat).add(shift)),
    }));
    const first = references.find(t=>t.bound);
    if (first && references.every(t=>t.origin.equals(first.origin))) return {...first,references};
  }
  function locatorOrigin() {
    assertSet();
    const ref=locatorReference();
    if (!ref?.bound || !draftId) throw problem('Open a score linked to an Arrangement Clip to import Live locators.');
    for (const reference of ref.references) {
      if (!reference.bound) continue;
      const actual=readBoundScoreClip(context,reference.bound);
      if (actual.location.kind==='session' || actual.startTime!==reference.baseline.snapshot.startTime) throw problem('The source Clip or its location changed. Import the Clip again.');
    }
    return ref.origin;
  }
  function readLocators() {
    const origin=locatorOrigin();
    return context.application.song.cuePoints.filter(cue=>cue.name.trim()).map(cue=>{
      const cueId=String(cue.handle.id);
      const id=setLedger?.cues.find(c=>c.cueId===cueId)?.sectionId ?? 'section_' + materialIdentity([draftId!,String(songId),cueId]);
      return {id,at:clipNumberFraction(cue.time).sub(origin).toFraction(),text:cue.name,
        binding:{sectionId:id,cueId,name:cue.name,time:cue.time} satisfies ScoreCueBinding};
    });
  }
  function sourceView(snapshot: ScoreClipSnapshot) {
    const { notes: _notes, duration: _duration, clipName, trackName, location, ...context } = snapshot;
    return { clipName, trackName, location:{...location}, context:cloneJsonValue(context) };
  }
  function view(): ScoreLiveView {
    const current = input.current();
    const setTempo = closed || setRetired ? undefined : observedSetTempo(context.application.song);
    const shownPreview = setReview?.view ?? (preview ? {purpose:'notes' as const,token:preview.token,revision:preview.revision,previews:preview.previews} : undefined);
    const lastPublication = !closed && !setRetired && draftId === current.draftId && publicationState &&
      context.application.song.handle.id === songId && publicationHistory(publicationState, projectKey, songId)?.selection;
    const capabilities = { ...(lastPublication && {lastPublication}), canPublish: !closed && !setRetired && !(publicationState && publicationPending(publicationState)) && status!=='unconfirmed', ...(shownPreview ? {preview:shownPreview} : {}), ...(setLedger?.operation ? {canRecheck:true} : {}), canSetTempo: setTempo !== undefined, ...(setTempo === undefined ? {} : {setTempo}), canSyncLocators: !!locatorReference() && !!project && !project.leaf };
    const readable = Boolean(binding && !closed && !setRetired && draftId === current.draftId);
    if (project) {
      const shift = clipNumberFraction(projectFrontExtension(project.targets));
      const sources = project.targets.map(target => ({targetId:target.targetId,...(target.sourceId?{sourceId:target.sourceId}:{}),partId:target.partId,...(target.laneIndex!==undefined ? {laneIndex:target.laneIndex} : {}),canRefresh:target.projection!=='notes', ...sourceView(target.baseline.snapshot), projectBeat:clipFractionNumber(clipNumberFraction(target.projectBeat).add(shift)), available:!closed&&!setRetired&&projectBindings.has(target.targetId)}));
      const localTargets = project.targets.filter(target => target.baseline.projectKey === projectKey);
      const allAvailable = localTargets.length > 0 && localTargets.every(target => projectBindings.has(target.targetId)) && !closed && !setRetired;
      if (allAvailable && projectAvailability?.revision !== current.revision) {
        const doc = input.ownerDocument?.();
        const available = !!doc && localTargets.every(t => {
          return liveTargetAvailable(doc,t,project?.leafSourceId);
        });
        projectAvailability = { revision: current.revision, available };
      }
      const leaf = project.leaf && project.targets.find(t => t.sourceId === project?.leafSourceId)?.baseline.snapshot;
      return { ...capabilities, status, canImportLocators:!!locatorReference(), ...(leaf ? { source: sourceView(leaf) } : {}), ...(lastResult ? { lastResult } : {}), linked: !!grant, canChoose: !closed && !setRetired, canLink: allAvailable && projectAvailability?.available === true, canReadSource: sources.some(s => s.available), canCaptureSource:sources.some(s=>s.available), canRecheck: !!setLedger?.operation || !!publicationState && publicationPending(publicationState) || status === 'unconfirmed', sources,
        ...(error ? { error } : {}) };
    }
    const waitingForSave = readable && grant && status === 'synced' && !current.saved;
    return { ...capabilities, canImportLocators:!!locatorReference(), status: waitingForSave ? 'pending' : status, linked: Boolean(grant), canChoose: !closed && !setRetired,
      ...(lastResult ? { lastResult } : {}),
      ...(record ? { source: sourceView(record.baseline.snapshot), canLink: readable && targetAvailable(current), canReadSource: readable, canCaptureSource:readable } : {}),
      ...(error ? { error } : {}) };
  }
  // The owner publishes after the draft, bindings and any project targets have all been restored.
  async function attach(id: string, saved: ScoreLiveRecord | undefined, capture?: ScoreClipCapture, ledger?: ProjectClipLedger) {
    revokeWork(); project = undefined; lastResult = undefined; projectAvailability = undefined; projectBindings = new Map(); draftId = id; record = saved; binding = undefined; error = undefined; targetAvailability = undefined;
    setLedger = ledger?.set; publicationState = ledger;
    await restoreLedgerResult(ledger);
    if (!setRetired && !capture && saved && saved.baseline.projectKey === projectKey) {
      const known = capturedDrafts.get(id);
      if (known) { try { readBoundScoreClip(context, known); binding = known; } catch { /* A new explicit capture can restore this source. */ } }
    }
    if (!setRetired && capture && saved && identityMatches(capture, saved)) {
      binding = capture.binding;
      capturedDrafts.set(id, binding);
    }
    status = setLedger?.operation || saved?.pending || saved?.receipts.some(receipt => !receipt.eventRecorded) ? 'unconfirmed' : 'offline';
    if (saved?.pending?.observed) error = scoreClipSnapshotMatches(saved.pending.observed, saved.pending.baseline.snapshot, saved.pending.sources)
      ? uiMessage('The Live score operation needs checking. Your score is saved locally.')
      : new ScoreClipEditError('readback-mismatch', true, saved.pending.observed).displayMessage;
  }
  async function restoreLedgerResult(ledger: ProjectClipLedger | undefined) {
    if (!ledger) return;
    const pending = unresolvedProjectOperation(ledger);
    if (!pending && ledger.publication) {
      const { revision, scene, parts } = ledger.publication;
      lastResult = { revision, status: 'pending', targets: [],
        ...(scene && { scene: { index: scene.index, name: scene.name, partCount: parts.length } }) };
      return;
    }
    const operation = pending ?? ledger.operations.at(-1);
    const publication = ledger.publicationReceipts?.at(-1);
    if (pending || !publication) { rememberResult(operation); return; }
    if (operation && publication.eventRecorded) {
      const latest = await loadLatestApplyResultOperationId(storageDirectory, sessionId, [operation.id, publication.id]);
      // Historical ledgers may outlive the Session event history.
      if (latest === operation.id || !latest && operation.revision > publication.revision) { rememberResult(operation); return; }
    }
    lastResult = { revision: publication.revision, status: publication.status,
      ...(publication.scene ? { scene: { ...publication.scene } } : {}),
      targets: publication.targetIds.map(targetId => ({ targetId, outcome: 'candidate' })) };
  }
  function assertSet() {
    if (setRetired || context.application.song.handle.id !== songId) { retireSet(); throw problem('The Live Set changed. Import the Clip from the current Set again.'); }
  }
  async function attachProject(id: string, readOwner: () => ScoreOwnerDocument, ledger: ProjectClipLedger | undefined) {
    const pending = ledger && unresolvedProjectOperation(ledger);
    if (!ledger) return false;
    const document = readOwner();
    if (document.version !== 3 && !pending && !ledger.leafSourceId && !ledger.targets.some(t=>t.projection==='notes') && !publicationPending(ledger)) return false;
    await attach(id, undefined,undefined,ledger);
    const visible = new Set(activeProjectClipTargets(document,ledger).map(target => target.targetId));
    pending?.changes.forEach(change=>visible.add(change.targetId));
    project = { leaf: document.version !== 3, targets: ledger.targets.filter(target => !target.retired && visible.has(target.targetId)), ...(ledger.leafSourceId ? { leafSourceId: ledger.leafSourceId } : {}) };
    publicationState=ledger;
    if (!project.targets.length && !pending && !publicationPending(ledger)) { project = undefined; return false; }
    if (!setRetired) refreshBindings(project.targets, projectBindings);
    status = setLedger?.operation || pending || publicationPending(ledger) ? 'unconfirmed' : 'offline';
    return true;
  }
  function currentClips() {
    assertSet();
    const found: { clip: MidiClip<'1.0.0'>; track: MidiTrack<'1.0.0'>; parentId: bigint; location: ScoreClipSnapshot['location'] }[] = [];
    context.application.song.tracks.forEach((track, trackIndex) => {
      if (!(track instanceof MidiTrack)) return;
      const add = (clip: unknown, parentId: bigint, location: ScoreLiveClipChoice['location']) => {
        if (clip instanceof MidiClip) found.push({ clip, track, parentId, location: { ...location, trackIndex } });
      };
      track.arrangementClips.forEach((clip, clipIndex) => add(clip, track.handle.id, { kind: 'arrangement', clipIndex }));
      track.clipSlots.forEach((slot, slotIndex) => add(slot.clip, slot.handle.id, { kind: 'session', slotIndex }));
      track.takeLanes.forEach((lane, laneIndex) => lane.clips.forEach((clip, clipIndex) => add(clip, lane.handle.id, { kind: 'take-lane', laneIndex, laneName: lane.name, clipIndex })));
    });
    return found;
  }
  function refreshBindings(targets: ProjectClipLedger['targets'], bindings: Map<string, ScoreClipBinding>) {
    bindings.clear();
    const local = targets.filter(target => target.baseline.projectKey === projectKey);
    if (!local.length) return;
    const candidates = currentClips();
    for (const target of local) {
      const identity = target.baseline.identity;
      if (identity.song !== String(songId)) continue;
      const exact = candidates.find(c => String(c.track.handle.id) === identity.track && String(c.parentId) === identity.parent && String(c.clip.handle.id) === identity.clip);
      if (!exact) continue;
      try {
        const { binding } = captureScoreClip(context, exact.clip);
        if (String(binding.track.handle.id) === identity.track && String(binding.clip.parent!.handle.id) === identity.parent && String(binding.clip.handle.id) === identity.clip)
          bindings.set(target.targetId, binding);
      } catch { /* The selected Clip may disappear during re-observation. */ }
    }
  }
  function choose(): ScoreLiveClipChoice[] {
    choices.clear();
    return currentClips().map(({ clip, track, parentId, location }) => {
      const token = createStorageId('clip-choice');
      choices.set(token, { kind: 'clip', clip, parentId, trackId: track.handle.id, draftId: input.current().draftId, location });
      return { token, name: clip.name, trackName: track.name, trackIndex: location.trackIndex, location,
        ...(location.kind !== 'session' && { context: { startTime: clip.startTime, endTime: clip.endTime } }) };
    });
  }
  function choosePublicationSlots(): ScorePublishSlotChoice[] {
    choices.clear(); assertSet();
    const { draftId, revision } = input.current();
    const song = context.application.song;
    let scenes: typeof song.scenes | undefined;
    const sceneNames: string[] = [];
    return song.tracks.flatMap((track, trackIndex) => {
      if (!(track instanceof MidiTrack)) return [];
      const trackId = String(track.handle.id);
      let trackName: string | undefined;
      return track.clipSlots.flatMap((slot, slotIndex) => {
        if (slot.clip !== null) return [];
        scenes ??= song.scenes;
        sceneNames[slotIndex] ??= scenes[slotIndex]?.name ?? '';
        trackName ??= track.name;
        const token = createStorageId('slot-choice');
        choices.set(token, { kind: 'slot', draftId, revision, slot: { trackId, slotId: String(slot.handle.id), slotIndex } });
        return [{ token, trackIndex, trackName, slotIndex, sceneName: sceneNames[slotIndex] }];
      });
    });
  }
  const trackKeys = new Map<string, string>();
  function observePublicationTracks(register: (track: ObservedTrack, token: string) => void, trackTokens?: ReadonlyMap<string, string>) {
    choices.clear();
    return context.application.song.tracks.flatMap((track, trackIndex) => {
      if (!(track instanceof MidiTrack)) return [];
      const trackId = String(track.handle.id), token = trackTokens?.get(trackId) ?? createStorageId('track-choice');
      const trackKey = trackKeys.get(trackId) ?? createStorageId('track');
      trackKeys.set(trackId, trackKey);
      const trackName = track.name;
      register({ trackId, trackIndex, trackName }, token);
      return [{ token, trackKey, trackIndex, trackName }];
    });
  }
  function publishTrackChoices(form: TrackForm, ledger: ProjectClipLedger, trackTokens?: ReadonlyMap<string, string>): ScorePublishTracks {
    const saved = form.before.row;
    const preferred = saved ? (form.before.projectKey === projectKey ? saved.trackId : undefined)
      : publicationHistory(ledger, projectKey, songId)?.tracks(form.input).get(form.input.partId)?.trackId;
    let choiceToken: string | undefined;
    const tracks = observePublicationTracks(({ trackId }, token) => {
      choices.set(token, { kind: 'track', form, trackId });
      if (preferred === trackId) choiceToken = token;
    }, trackTokens);
    if (!saved) return { choices: tracks, ...(choiceToken && {suggestedToken: choiceToken}) };
    const clearToken = createStorageId('clear-track');
    choices.set(clearToken, { kind: 'clear', form });
    return { choices: tracks, saved: { trackLabel: saved.trackLabel, ...(choiceToken ? { choiceToken } : {}), clearToken } };
  }
  async function publicationMappedTracks(form: ScoreMappedTrackForm, parts: { address: ScorePartAddress; name: string }[], authority: () => void): Promise<ScorePublishMappedTracks> {
    const check = () => { authority(); assertSet(); };
    check();
    const {bindings, history} = await withProjectClipLedger(storageDirectory, sessionId, form.draftId, { projectKey, assertCurrent: check }, async (ledger, head) => {
      if (head.revision !== form.expectedRevision) throw new ScoreDraftRevisionError();
      return {bindings: parts.map(part => readPartTrackBinding(ledger, part.address)),
        history: publicationHistory(ledger, projectKey, songId)?.tracks(form)};
    }, true);
    check();
    // Keep the original picker numbering when the submitted parts are a subset or in a different order.
    const { partIds, ...view } = form;
    const labels = disambiguateScoreLabels(parts.map(part => part.name));
    const scope = { ...view, labels: new Map(partIds.map((id, i) => [id, labels[i] === parts[i]!.name ? undefined : labels[i]])) };
    const tokens = new Map<string, string>();
    const tracks = observePublicationTracks((track, token) => {
      choices.set(token, { kind: 'mapped-track', form: scope, track });
      tokens.set(track.trackId, token);
    });
    const reserved = new Set(bindings.map(binding => binding.projectKey === projectKey && binding.row?.trackId));
    const saved = bindings.flatMap(({ projectKey: origin, row }, i) => {
      const partId = partIds[i]!, preferred = row ?? history?.get(partId);
      if (!preferred) return [];
      const usable = row ? origin === projectKey : !reserved.has(preferred.trackId);
      const choiceToken = usable && preferred.trackId && tokens.get(preferred.trackId);
      return [{ partId, trackLabel: preferred.trackLabel, ...(choiceToken ? { choiceToken } : {}) }];
    });
    return { choices: tracks, saved };
  }
  async function publicationTracks(form: ScorePublicationTrackForm, address: ScorePartAddress, authority: () => void, token?: string) {
    const check = () => { authority(); assertSet(); };
    check();
    const choice = token === undefined ? undefined : choices.get(token);
    if (token !== undefined && (choice?.kind !== 'clear' && choice?.kind !== 'track' || !isDeepStrictEqual(choice.form.input, form)))
      throw problem('Choose a current MIDI track.');
    const {before, ledger} = await withProjectClipLedger(storageDirectory, sessionId, form.draftId, { projectKey, assertCurrent: () => {
      check();
      if (choice?.kind === 'track') publicationTrack(context, choice.trackId);
    } }, async (ledger, head, _tx, persist) => {
      check();
      if (head.revision !== form.expectedRevision) throw problem('The score changed. Review its current changes.');
      if (choice?.kind === 'track' || choice?.kind === 'clear') {
        const track = choice.kind === 'track' ? { trackId: choice.trackId, trackLabel: publicationTrack(context, choice.trackId).track.name } : undefined;
        replacePartTrackBinding(ledger, address, choice.form.before, projectKey, track);
        await persist();
      }
      return {before: readPartTrackBinding(ledger, address), ledger};
    }, true);
    check();
    const previous = new Map<string, string>();
    if (choice?.kind === 'track' || choice?.kind === 'clear') for (const [key, item] of choices) {
      if (item.kind === 'track' && item.form === choice.form && key !== token) previous.set(item.trackId, key);
    }
    // Saving a preference keeps the current Lane observation; reading new tracks replaces it.
    const lanes = choice ? [...choices].filter((entry): entry is [string, LaneChoice] =>
      entry[1].kind === 'take-lane' && isDeepStrictEqual(entry[1].form.input, form)) : [];
    const updatedForm = { input: form, address, before };
    const result = publishTrackChoices(updatedForm, ledger, previous);
    for (const [key, lane] of lanes) choices.set(key, { ...lane, form: updatedForm });
    return result;
  }
  function publicationLanes(form: ScorePublicationTrackForm, token: string, authority: () => void): ScorePublishLaneChoice[] {
    authority(); assertSet();
    const choice = choices.get(token);
    if (choice?.kind !== 'track' || !isDeepStrictEqual(choice.form.input, form)) throw problem('Choose a current MIDI track.');
    for (const [key, entry] of choices) if (entry.kind === 'take-lane') choices.delete(key);
    const {track} = publicationTrack(context, choice.trackId);
    return track.takeLanes.map((lane, takeLaneIndex) => {
      if (lane.parent?.handle.id !== track.handle.id) throw problem('Choose a current Take Lane.');
      const destination = {laneId: String(lane.handle.id), takeLaneIndex, laneName: lane.name};
      const token = createStorageId('lane-choice');
      choices.set(token, {kind: 'take-lane', form: choice.form, trackId: choice.trackId, lane: destination});
      return {token, takeLaneIndex, laneName: destination.laneName};
    });
  }
  function publicationRequest(input: ScorePublicationInput): { request: ScorePublicationRequest; trackChoice?: Extract<TrackChoice, {kind:'track'}> | LaneChoice; mappedChoices?: [string, MappedTrackChoice][] } {
    if (!input.destination) return { request: input };
    if (input.destination.kind === 'new-scene' || input.destination.kind === 'arrangement-tracks') {
      const { partIds, sourceId, destination } = input;
      const selected = destination.trackTokens.map(token => choices.get(token));
      const mappedChoices = [...choices].filter((entry): entry is [string, MappedTrackChoice] => entry[1].kind === 'mapped-track');
      choices.clear();
      const tracks = selected.map((choice, index) => {
        const partId = partIds[index]!;
        if (choice?.kind !== 'mapped-track' || choice.form.draftId !== input.draftId || choice.form.expectedRevision !== input.expectedRevision ||
            choice.form.sourceId !== sourceId || choice.form.layoutId !== input.layoutId || !choice.form.labels.has(partId))
          throw problem('Choose a current MIDI track.');
        const partLabel = choice.form.labels.get(partId);
        return partLabel ? { ...choice.track, partLabel } : choice.track;
      });
      const parts = { partIds, ...(sourceId ? { sourceId } : {}) };
      if (destination.kind === 'new-scene')
        return { request: { ...parts, destination: { kind: destination.kind, name: destination.name, tracks } } };
      return { mappedChoices, request: { ...parts, startBeat: input.startBeat!, destination: { kind: destination.kind, tracks } } };
    }
    const choice = choices.get(input.destination.token);
    choices.clear();
    if (input.destination.kind === 'arrangement-track' || input.destination.kind === 'take-lane') {
      const { draftId, expectedRevision, sourceId } = input, layoutId = 'layoutId' in input ? input.layoutId : undefined;
      const form = { draftId, expectedRevision, partId: input.partIds[0], ...(sourceId ? { sourceId } : { layoutId }) };
      if (input.destination.kind === 'take-lane') {
        if (choice?.kind !== 'take-lane' || !isDeepStrictEqual(choice.form.input, form)) throw problem('Choose a current Take Lane.');
        publicationTakeLane(context, choice.trackId, choice.lane);
        return {trackChoice: choice, request: {partIds: [form.partId], ...(sourceId ? {sourceId} : {}), startBeat: input.startBeat!,
          destination: {kind: 'take-lane', trackId: choice.trackId, lane: choice.lane}}};
      }
      if (choice?.kind !== 'track' || !isDeepStrictEqual(choice.form.input, form)) throw problem('Choose a current MIDI track.');
      publicationTrack(context, choice.trackId);
      return { trackChoice: choice, request: { partIds: [form.partId], ...(sourceId ? { sourceId } : {}), startBeat: input.startBeat!,
        destination: { kind: 'arrangement-track', trackId: choice.trackId } } };
    }
    if (choice?.kind !== 'slot' || choice.draftId !== input.draftId || choice.revision !== input.expectedRevision) throw problem('Choose a current empty Session slot.');
    emptyPublicationSlot(context, choice.slot);
    return { request: { partIds: [input.partIds[0]!], ...(input.sourceId ? {sourceId: input.sourceId} : {}), destination: { kind: 'session', slot: choice.slot } } };
  }
  async function select(token: string) {
    const choice = choices.get(token); choices.clear(); assertSet();
    if (choice?.kind !== 'clip' || choice.draftId !== input.current().draftId) throw problem('Choose a current Live Clip.');
    const capture = await captureWindowScoreClip(context, choice.clip);
    assertSet();
    if (capture.binding.track.handle.id !== choice.trackId || capture.binding.clip.parent?.handle.id !== choice.parentId || !isDeepStrictEqual(capture.baseline.snapshot.location, choice.location)) throw problem('Choose a current Live Clip.');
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
  function revisionAccepted(revision: number) {
    for (const [token, choice] of choices) if (choice.kind === 'mapped-track' && choice.form.expectedRevision !== revision) choices.delete(token);
    if (setReview && setReview.view.revision !== revision) {
      setController?.abort();
      setController = undefined;
      setReview = undefined;
    } else if (preview && preview.revision !== revision) {
      preview = undefined;
    } else return;
    if (status === 'review') { status = grant ? 'synced' : 'offline'; error = undefined; }
  }
  function accepted(document: ScoreOwnerDocument, authority?: () => void) {
    if (!authority) { stop(); return; }
    try { authority(); } catch { stop(); return; }
    if (document.version !== 3 && record && draftId === input.current().draftId && !targetAvailable({ draftId, revision: document.revision, document: () => document })) { stop(); return; }
    if (project && input.current().revision === document.revision && !view().canLink) { stop(); return; }
    if (!grant || !draftId || draftId !== input.current().draftId) return;
    try { grant.assertCurrent(); } catch { stop(); return; }
    if (project) queued.push({ kind: 'project', draftId, document, bindings: projectBindings, grant, assertCurrent: authority });
    else if (document.version !== 3 && binding && record) queued.push({ kind: 'clip', draftId, document, targetGroupId: record.targetGroupId, targetPartId: record.targetPartId, binding, grant, assertCurrent: authority });
    else { stop(); return; }
    status = 'pending'; error = undefined; pump();
  }
  function prepareGesture(authority?: () => void) {
    const ownedDraftId = draftId, ownedGrant = grant;
    const sameOwner = () => draftId === ownedDraftId && grant === ownedGrant;
    return {
      accept(document: ScoreOwnerDocument) { if (sameOwner()) accepted(document, authority); },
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
    const ownedBinding = candidate.kind === 'clip' ? candidate.binding : undefined;
    const sameBinding = () => candidate.kind === 'clip' ? binding === ownedBinding : projectBindings === candidate.bindings;
    const controller = createHostAbortController();
    const job = { controller, started: false, uncertain: false, work: Promise.resolve() };
    const assertCurrent = () => {
      throwIfAborted(controller.signal); candidate.assertCurrent(); candidate.grant.assertCurrent();
      if (context.application.song.handle.id !== songId) retireSet();
      if (setRetired || !sameBinding() || grant !== candidate.grant || candidate.draftId !== draftId || candidate.draftId !== input.current().draftId || closed) throw problem('The source Clip is no longer linked. Open it again to continue editing.');
      if (ownedBinding) readBoundScoreClip(context, ownedBinding);
    };
    // The saved head can advance while this candidate waits. Its exact contents must
    // still belong to this editor, while projection uses the candidate's own snapshot.
    const ownsHead = async (document: ScoreOwnerDocument, tx: StorageTransactionContext) => {
      if (isDeepStrictEqual(queued.at(-1)?.document, document) || await input.ownsPendingSave?.(document, tx)) return true;
      const current = input.current();
      return current.draftId === candidate.draftId && current.saved && current.revision === document.revision
        && isDeepStrictEqual(document.version === 3 ? input.ownerDocument?.() : current.document(), document);
    };
    const updateAfterCandidate = (saved: ScoreLiveRecord) => {
      if (draftId !== candidate.draftId || binding !== ownedBinding) return;
      record = saved; status = grant ? queued.length ? 'pending' : 'synced' : 'offline';
      error = undefined; notify();
    };
    active = job;
    job.work = sessionMutationFence.runNamed(sessionMutationFenceKey(storageDirectory, sessionId), 'score-live', controller.signal, async () => {
      if (candidate.kind === 'project') {
        await recoveryAvailable();
        const receipt = await applyProjectClipGesture({ storageDirectory, sessionId, projectKey, draftId: candidate.draftId }, input, candidate.document,
          candidate.bindings, await session(), job, assertCurrent, ownsHead);
        if (draftId === candidate.draftId && sameBinding()) {
          if (receipt) rememberResult(receipt);
          if (receipt && receipt.status !== 'applied') { stop(); status = 'offline'; notify(); return; }
          status = grant ? queued.length ? 'pending' : 'synced' : 'offline'; error = undefined; notify();
        }
        return;
      }
      const ownedBinding = candidate.binding;
      const candidateOptions = { ...storageOptions, acceptedDraft: { document: candidate.document, ownsHead }, signal: controller.signal, assertCurrent };
      const saved = await readScoreLiveRecord(storageDirectory, sessionId, candidate.draftId, candidateOptions);
      if (!saved || saved.pending || saved.receipts.some(receipt => !receipt.eventRecorded)) throw problem('Check the previous Live score operation before syncing again.');
      if (saved.baseline.projectKey !== projectKey || saved.targetGroupId !== candidate.targetGroupId || saved.targetPartId !== candidate.targetPartId) throw new ScoreClipEditError('binding-unavailable');
      if (candidate.document.revision < saved.baseline.documentRevision) throw problem('The score changed. Review its current changes.');
      await recoveryAvailable();
      const currentSession = await session();
      assertCurrent();
      const candidateSources = await projectLinkedClip(candidate.document, saved.targetGroupId, saved.targetPartId, controller.signal);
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
    }).catch(async reason => {
      if (candidate.kind === 'project' && job.uncertain && draftId === candidate.draftId && sameBinding()) {
        const latest = await readProjectClipLedger(storageDirectory, sessionId, candidate.draftId, storageOptions).catch(() => undefined);
        if (latest && draftId === candidate.draftId && sameBinding()) rememberResult(latest.operations.at(-1));
      }
      if (controller.signal.aborted && !job.started && !job.uncertain) return;
      if (draftId === candidate.draftId && sameBinding()) {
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
    if (setLedger?.operation || publicationState && publicationPending(publicationState)) throw problem('Check the previous Live score operation before syncing again.');
    if (setReview) { setController?.abort(); setReview=undefined; }
    if (active) throw problem('Wait for the current Live score operation to finish.');
    const current = input.current();
    if (project) {
      const document = input.ownerDocument?.(), owned = projectBindings;
      const assertCurrent = () => {
        authority(); assertSet();
        if (projectBindings !== owned || current.draftId !== input.current().draftId || current.revision !== input.current().revision) throw problem('The score changed. Review its current changes.');
      };
      if (!current.saved || !document) throw problem('The score changed. Review its current changes.');
      const ledger = await readProjectClipLedger(storageDirectory, sessionId, current.draftId, storageOptions);
      if (!ledger || unresolvedProjectOperation(ledger)) { status = 'unconfirmed'; stop(); throw problem('Check the previous Live score operation before syncing again.'); }
      await recoveryAvailable(); const currentSession = await session(); assertCurrent();
      const controller = createHostAbortController(); preparing = controller;
      const scope = createToolScope({ storageDirectory, projectKey, session: currentSession, signal: controller.signal }); scope.subscribe();
      try {
        const batch = await prepareProjectClipPlan(context, projectKey, document, ledger, owned, assertCurrent, controller.signal);
        if (batch.stages.length) {
          const previews: AgentActionPreview[] = [];
          // Each source is a distinct pre-bound Clip. A target's preview does not depend on another target's write.
          for (const {plan} of batch.stages) {
            await preflightAgentPlan(context, input.interaction, plan, controller.signal, undefined, async (api, action, target, audio, _include, states, bound) => {
              const capture = await captureLiveActionPreflightObservation(api, action, target, audio, true, states, bound);
              if (capture.preview) previews.push({ ...capture.preview, actionIndex: previews.length });
              return capture;
            }, { refresh: () => scope.readEditScopes(), assert: (plan, bindings) => assertEditScopesAllow(requiredEditScopesForPlan(context, plan, bindings), scope.currentEditScopes()) }, undefined, batch.resolver);
          }
          throwIfAborted(controller.signal); assertCurrent(); batch.assertBaselines(); assertEditScopesAllow(['midi'], scope.currentEditScopes());
          preview = { token: createStorageId('score-preview'), revision: current.revision, previews, assertCurrent: authority };
          status = 'review';
        } else {
          assertEditScopesAllow(['midi'], await scope.readEditScopes()); batch.assertBaselines(); grant = { assertCurrent: authority }; status = 'synced'; }
        error = undefined; notify(); return;
      } catch (reason) {
        if (reason instanceof ScoreClipEditError && projectBindings === owned && !controller.signal.aborted) {
          stop(); status = 'conflict'; error = reason.displayMessage; notify();
        }
        throw reason;
      } finally { scope.close(); if (preparing === controller) preparing = undefined; }
    }
    if (!current.saved || !record || !binding) throw problem('Check the previous Live score operation before syncing again.');
    const owned = binding;
    const savedRecord = await readScoreLiveRecord(storageDirectory, sessionId, current.draftId, storageOptions);
    authority();
    if (binding !== owned || current.draftId !== input.current().draftId || current.revision !== input.current().revision) throw problem('The score changed. Review its current changes.');
    if (!savedRecord || savedRecord.baseline.projectKey !== projectKey || savedRecord.targetGroupId !== record.targetGroupId || savedRecord.targetPartId !== record.targetPartId) throw problem('The source Clip is no longer linked. Open it again to continue editing.');
    record = savedRecord;
    if (status === 'unconfirmed' || savedRecord.pending || savedRecord.receipts.some(receipt => !receipt.eventRecorded)) {
      status = 'unconfirmed'; stop();
      throw problem('Check the previous Live score operation before syncing again.');
    }
    if (!targetAvailable(current)) throw problem('The linked score part cannot be identified. Capture the Clip again.');
    const observed = assertBinding();
    if (!scoreClipSnapshotMatches(observed, record.baseline.snapshot, record.baseline.sources)) { status = 'conflict'; notify(); throw problem('The source Clip notes changed in Live. Reconcile the draft with Live before applying it.'); }
    const candidateDocument = current.document();
    const candidateSources = await projectLinkedClip(candidateDocument, savedRecord.targetGroupId, savedRecord.targetPartId);
    const currentSession = await session(); authority();
    if (record !== savedRecord || binding !== owned || current.draftId !== input.current().draftId || current.revision !== input.current().revision) throw problem('The score changed. Review its current changes.');
    const latestObserved = assertBinding();
    if (!scoreClipSnapshotMatches(latestObserved, savedRecord.baseline.snapshot, savedRecord.baseline.sources)) throw new ScoreClipEditError('source-conflict', false, latestObserved);
    const action = deriveScoreClipEditAction('score-window', record.baseline.sourceRevision, record.baseline.sources, candidateSources);
    const controller = createHostAbortController();
    const scope = createToolScope({ storageDirectory, projectKey, session: currentSession, signal: controller.signal });
    if (!action.changes.length) { assertEditScopesAllow(['midi'], scope.currentEditScopes()); authority(); grant = { assertCurrent: authority }; status = 'synced'; error = undefined; notify(); return; }
    const saved = record, ownedBinding = binding;
    const resolver: ScoreClipEditResolver = id => id === 'score-window' ? { binding: ownedBinding, baseline: saved.baseline.snapshot, sources: saved.baseline.sources,
      candidateSources, sourceRevision: saved.baseline.sourceRevision, assertCurrent: () => { authority(); if (binding !== ownedBinding) throw problem('Choose a current Live Clip.'); assertBinding(); } } : undefined;
    const plan = validateAgentPlan({ message: 'Sync current score changes', actions: [action] });
    preparing = controller; scope.subscribe();
    let guard: Awaited<ReturnType<typeof preflightAgentPlan>>;
    try {
      guard = await preflightAgentPlan(context, input.interaction, plan, controller.signal, undefined, undefined, {
        refresh: () => scope.readEditScopes(), assert: (proposed, bindings) => assertEditScopesAllow(requiredEditScopesForPlan(context, proposed, bindings), scope.currentEditScopes()),
      }, undefined, resolver);
      assertEditScopesAllow(['midi'], scope.currentEditScopes());
    } finally { scope.close(); if (preparing === controller) preparing = undefined; }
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
    grant = { assertCurrent: authority }; preview = undefined; accepted(project ? input.ownerDocument!() : current.document(), authority);
  }
  async function recheck(authority: () => void) {
    authority(); stop();
    const previous = active?.work;
    const id = draftId, ownedBinding = binding, ownedProject = project && projectBindings;
    if(id && publicationState && publicationPending(publicationState) && !closed) {
      const operationId=publicationState.publication?.id ?? publicationState.publicationReceipts?.find(r=>!r.eventRecorded)?.id;
      const controller=createHostAbortController();setController=controller;
      const check=()=>{authority();assertSet();throwIfAborted(controller.signal);if(draftId!==id)throw problem('Choose a current Live Clip.');};
      try {
        await sessionMutationFence.runNamed(sessionMutationFenceKey(storageDirectory,sessionId),'score-live',controller.signal,async()=>{
          await recoveryAvailable(operationId);
          await input.mutationQueue.run(controller.signal,()=>recheckScorePublication({storageDirectory,sessionId,projectKey,draftId:id},context,check));
        });
        await attachProject(id,input.ownerDocument!,(await readProjectClipLedger(storageDirectory,sessionId,id,storageOptions))!);error=undefined;notify();return;
      } finally {if(setController===controller)setController=undefined;}
    }
    if (id && setLedger?.operation && !closed) {
      const check=()=>{authority(); assertSet(); if (draftId!==id) throw problem('Choose a current Live Clip.');};
      const op=setLedger.operation, controller=createHostAbortController(); setController=controller;
      try {
        await sessionMutationFence.runNamed(sessionMutationFenceKey(storageDirectory,sessionId),'score-live',controller.signal,async()=>{
          await recoveryAvailable(op.id);
          await input.mutationQueue.run(controller.signal,()=>recheckScoreSet({storageDirectory,sessionId,projectKey,draftId:id},context,()=>{check();throwIfAborted(controller.signal);}));
        });
        setLedger=(await readProjectClipLedger(storageDirectory,sessionId,id,storageOptions))?.set;
        status='offline';error=undefined;notify(); return;
      } finally {if (setController===controller) setController=undefined;}
    }
    if (id && !closed && !ownedProject && publicationState?.publicationReceipts?.length && !unresolvedProjectOperation(publicationState)
        && !record?.pending && !record?.receipts.some(receipt => !receipt.eventRecorded)) {
      assertSet(); return;
    }
    if (!id || (!ownedBinding && !ownedProject) || closed) throw problem('Open the source Clip again before checking its result.');
    const controller = createHostAbortController();
    const job = { controller, started: false, uncertain: false, work: Promise.resolve() };
    active = job;
    job.work = (async () => {
      await previous?.catch(() => {}); authority();
      return sessionMutationFence.runNamed(sessionMutationFenceKey(storageDirectory, sessionId), 'score-live', controller.signal, async () => {
      await session();
      if (ownedProject) {
        const check = () => {
          authority(); throwIfAborted(controller.signal);
          if (draftId !== id || projectBindings !== ownedProject) throw problem('Choose a current Live Clip.');
        };
        const ledger = await readProjectClipLedger(storageDirectory, sessionId, id, storageOptions);
        await recoveryAvailable(ledger && unresolvedProjectOperation(ledger)?.id);
        const unresolved = ledger && unresolvedProjectOperation(ledger);
        try {
          await input.mutationQueue.run(controller.signal, async () => {
            check();
            if (unresolved?.status === 'pending') refreshBindings(project!.targets, ownedProject);
            await recheckProjectClipOperation({ storageDirectory, sessionId, projectKey, draftId: id }, context, ownedProject, check);
          });
        } finally {
          const latest = await readProjectClipLedger(storageDirectory, sessionId, id, storageOptions);
          if (latest && draftId === id && projectBindings === ownedProject) { rememberResult(latest.operations.at(-1)); notify(); }
        }
        check(); status = 'offline'; error = undefined; notify(); return;
      }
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
  async function prepareSet(kind:'tempo'|'locators',bpm:number | undefined,authority:()=>void) {
    authority(); assertSet();
    if (active || preparing || status==='unconfirmed' || setLedger?.operation || publicationState && publicationPending(publicationState)) throw problem('Check the previous Live score operation before syncing again.');
    setController?.abort(); setReview=undefined; preview=undefined;
    const current=input.current(), document=input.ownerDocument!();
    const controller=createHostAbortController(); setController=controller;
    let confirmingAuthority:(()=>void) | undefined;
    const request=kind==='tempo' ? {kind, bpm:bpm!} : {kind, origin:locatorOrigin().toFraction()};
    const check=()=>{
      authority(); confirmingAuthority?.(); assertSet(); throwIfAborted(controller.signal);
      if (!current.saved || !input.current().saved || current.draftId!==input.current().draftId || current.revision!==input.current().revision || request.kind==='locators' && request.origin!==locatorOrigin().toFraction()) throw problem('The score changed. Review its current changes.');
    };
    const owner={storageDirectory,sessionId,projectKey,draftId:current.draftId};
    const prepared=await prepareScoreSet(owner,input,await session(),document,request,controller.signal,check,recoveryAvailable);
    check();
    if (!prepared) {status=grant ? 'synced' : 'offline'; notify(); return;}
    async function apply(confirmed:boolean) {
      try {
        check(); setReview=undefined;
        await sessionMutationFence.runNamed(sessionMutationFenceKey(storageDirectory,sessionId),'score-live',controller.signal,()=>prepared!.execute(confirmed));
        status=grant ? 'synced' : 'offline'; error=undefined;
      } catch (reason) {
        status='conflict';
        error=reason instanceof UiMessageError ? reason.displayMessage : uiMessage('The Live Set or its locators changed. Check the current values before syncing.');
        throw reason;
      } finally {
        setLedger=(await readProjectClipLedger(storageDirectory,sessionId,current.draftId,storageOptions))?.set;
        if (setLedger?.operation) {stop();status='unconfirmed';}
        if (setController===controller) setController=undefined;
        invalidateSessionState(storageDirectory,{sessionId,source:eventSource}); notify();
      }
    }
    if (prepared.requiresReview) {
      setReview={view:{purpose:kind,actions:prepared.actions,token:createStorageId('score-set-review'),revision:current.revision,previews:[]},apply:authority=>{confirmingAuthority=authority;return apply(true);}};
      status='review';notify();
    } else await apply(false);
  }
  async function preparePublication(publication:ScorePublicationInput,authority:()=>void) {
    authority();assertSet();
    if(active||preparing||status==='unconfirmed'||setLedger?.operation||publicationState&&publicationPending(publicationState))throw problem('Check the previous Live score operation before syncing again.');
    const { request, trackChoice, mappedChoices } = publicationRequest(publication);
    // Reviewing or cancelling a destination does not revoke the current Clip link.
    setController?.abort(); setReview = undefined; preview = undefined;
    if (status === 'review') status = grant ? 'synced' : 'offline';
    const current=input.current(),document=input.ownerDocument!(),controller=createHostAbortController();setController=controller;
    let confirmingAuthority:(()=>void)|undefined;
    const check=()=>{authority();confirmingAuthority?.();assertSet();throwIfAborted(controller.signal);
      if(!current.saved||!input.current().saved||current.draftId!==input.current().draftId||current.revision!==input.current().revision)throw problem('The score changed. Review its current changes.');};
    const owner={storageDirectory,sessionId,projectKey,draftId:current.draftId};
    let prepared: Awaited<ReturnType<typeof prepareScorePublication>>;
    try {
      prepared = await prepareScorePublication(owner, input, await session(), document,
        publication.layoutId ? {...request, layoutId: publication.layoutId} : request, controller.signal, check, recoveryAvailable);
      check();
      if (grant && prepared.alreadySynced) {
        grant.assertCurrent();
        status = 'synced'; error = undefined; setController = undefined;
        notify();
        return;
      }
    } catch (reason) {
      if (reason instanceof ArrangementRangeOccupiedError && mappedChoices) {
        check();
        // Keep manual assignments only while every displayed row still identifies the same track.
        const tracks = context.application.song.tracks;
        if (!mappedChoices.every(([, choice]) => matchedPublicationTrack(tracks, choice.track))) throw reason;
        const replacements: Record<string, string> = {};
        for (const [previous, choice] of mappedChoices) {
          const token = createStorageId('track-choice');
          replacements[previous] = token;
          choices.set(token, choice);
        }
        throw new ScoreTrackRetryError(reason.displayMessage, { replacements });
      }
      if (reason instanceof ArrangementRangeOccupiedError && trackChoice) {
        const { form, trackId } = trackChoice;
        const retry = await withProjectClipLedger(storageDirectory,sessionId,current.draftId,{projectKey,assertCurrent:check},async (ledger,head) => {
          check();
          if (head.revision !== form.input.expectedRevision || !isDeepStrictEqual(readPartTrackBinding(ledger,form.address),form.before)) return;
          const selectedToken = createStorageId('track-choice');
          const tracks = publishTrackChoices(form, ledger, new Map([[trackId,selectedToken]]));
          if (!tracks.choices.some(track => track.token === selectedToken)) return;
          if (trackChoice.kind === 'track') return { tracks, selectedToken };
          const { takeLaneIndex } = publicationTakeLane(context, trackId, trackChoice.lane);
          const lanes = publicationLanes(form.input, selectedToken, check);
          return { tracks, selectedToken, lane: { choices: lanes, selectedToken: lanes[takeLaneIndex]!.token } };
        },true);
        check();
        if (retry) throw new ScoreTrackRetryError(reason.displayMessage,retry);
      }
      throw reason;
    }
    async function apply(confirmed:boolean) {
      try {
        check();setReview=undefined;
        await sessionMutationFence.runNamed(sessionMutationFenceKey(storageDirectory,sessionId),'score-live',controller.signal,()=>prepared.execute(confirmed));
        error=undefined;
      } catch(reason) {
        error = reason instanceof UiMessageError ? reason.displayMessage : uiMessage(request.destination?.kind === 'take-lane'
          ? 'The Take Lane Clip could not be confirmed. Check the Live result before publishing again.' : request.destination?.kind === 'arrangement-track' || request.destination?.kind === 'arrangement-tracks'
          ? 'The Arrangement Clip could not be confirmed. Check the Live result before publishing again.'
          : request.destination?.kind === 'new-scene' ? 'The new Scene could not be confirmed. Check the Live result before publishing again.'
          : request.destination ? 'The Session Clip could not be confirmed. Check the Live result before publishing again.'
          : 'The score could not be confirmed in Live. Check the created MIDI tracks before continuing.');
        throw reason;
      } finally {
        const ledger=await readProjectClipLedger(storageDirectory,sessionId,current.draftId,storageOptions);
        const resultError=error;
        if(!await attachProject(current.draftId,input.ownerDocument!,ledger)) status=resultError?'conflict':'offline';
        error=resultError;
        if(setController===controller)setController=undefined;
        invalidateSessionState(storageDirectory,{sessionId,source:eventSource});notify();
      }
    }
    if (prepared.requiresReview) {
      setReview = {
        view: { purpose: 'publish', actions: prepared.actions,
          ...(prepared.overwrites.length ? { overwrites: prepared.overwrites } : {}),
          ...(prepared.arrangementDestinations ? { arrangementDestinations: prepared.arrangementDestinations } : {}),
          ...(prepared.arrangementDestination ? { arrangementDestination: prepared.arrangementDestination } : {}),
          ...(prepared.takeLaneDestination ? { takeLaneDestination: prepared.takeLaneDestination } : {}),
          ...(prepared.sessionDestination ? { sessionDestination: prepared.sessionDestination } : {}),
          ...(prepared.sceneDestination ? { sceneDestination: prepared.sceneDestination } : {}),
          token: createStorageId('score-publish-review'), revision: current.revision, previews: [] },
        apply: authority => { confirmingAuthority = authority; return apply(true); },
      };
      status = 'review'; notify();
    } else await apply(false);
  }
  function reviewedSet(token:string,authority:()=>void) {
    authority();
    if (!setReview || setReview.view.token!==token || setReview.view.revision!==input.current().revision) throw problem('The score changed. Review its current changes.');
    return setReview;
  }
  function confirmSet(token:string,authority:()=>void) { return reviewedSet(token,authority).apply(authority); }
  function cancelSet(token:string,authority:()=>void) {
    reviewedSet(token,authority);
    choices.clear();
    setController?.abort(); setController=undefined; setReview=undefined;
    status=grant ? 'synced' : 'offline'; error=undefined; notify();
  }
  async function sourceTarget(targetId?: string) {
    assertSet();
    if (project && targetId !== undefined) {
      const saved = await readProjectClipLedger(storageDirectory,sessionId,input.current().draftId,storageOptions);
      const target = saved && activeProjectClipTargets(input.ownerDocument!(),saved).find(t => t.baseline.projectKey === projectKey && t.targetId === targetId);
      const bound=target&&projectBindings.get(target.targetId);
      const attached=target && project.targets.find(item=>item.targetId===target.targetId);
      if (target && bound && saved && attached && matchesCapturedScoreClip(target.baseline,attached.baseline,projectKey))
        return { ...target, binding:bound, ledger:saved };
    } else if (targetId === undefined && binding && record) {
      return { baseline:record.baseline, binding, groupId:record.targetGroupId, partId:record.targetPartId, sourceId:undefined };
    }
    throw problem('Choose a current Live Clip.');
  }
  return { view, readLocators, sourceTarget, preparePublication, prepareSet, confirmSet, cancelSet, attach, attachProject, choose, publicationTracks, publicationMappedTracks, publicationLanes, choosePublicationSlots, select, revisionAccepted, accepted, prepareGesture, enable, confirm, recheck, stop,
    placement(snapshot: ScoreClipSnapshot, projectBeat?: number) {
      const targets = project?.targets ?? (record ? [{ baseline: record.baseline, projectBeat: 0 }] : []);
      return capturedClipPlacement(targets, snapshot, projectKey, projectBeat);
    },
    async drain() { stop(); await active?.work; },
    refresh() { if (context.application.song.handle.id !== songId) retireSet(); },
    reusable(clip: MidiClip<'1.0.0'>) {
      if (setRetired || !draftId) return;
      const known = capturedDrafts.get(draftId);
      if (!known || known !== binding || known.clip.handle.id !== clip.handle.id) return;
      try { readBoundScoreClip(context, known); return { draftId, binding: known }; } catch { return; }
    },
    refreshFailed(reason: unknown) {
      if (status !== 'unconfirmed') status='conflict';
      error = reason instanceof UiMessageError ? reason.displayMessage : uiMessage('The source Clip could not be read. Try again or import the Clip again.');
      notify();
    },
    async close() {
      const wasOpen = !closed;
      closed = true;
      if (revokeWork() || wasOpen) notify();
      await active?.work.catch(() => {});
    },
    reopen() { closed = false; },
  };
}
export type ScoreLiveWindow = ReturnType<typeof createScoreLiveWindow>;
