import { preparePublicationOverwrite } from './publication-overwrite.js';
import { prepareMappedTracks, type ObservedTrack } from './publication-mapping.js';
import { prepareSceneAppend, readPublishedScene, sceneChanged, type SceneAppendDestination } from './publication-scene.js';
import { MidiClip, MidiTrack, TakeLane, type ExtensionContext } from '@ableton-extensions/sdk';
import { isDeepStrictEqual } from 'node:util';
import { requiresExplicitConfirmation, validateAgentPlan, type AgentPlan } from '../../agent/actions.js';
import { assertEditScopesAllow } from '../../agent/edit-scopes.js';
import { uiMessage, UiMessageError } from '../../i18n/ui-message.js';
import { requiredEditScopesForAction, requiredEditScopesForPlan } from '../../live/action-permissions.js';
import { captureScoreClip, type ScoreClipSnapshot } from '../../live/score-binding.js';
import { publishedClipNotes, scoreClipGeometryMatches, scoreClipSnapshotMatches, sourcesFromScoreClipReadback } from '../../live/score-edit.js';
import { AgentPlanExecutionError, executeAgentPlanWithProgress, type MidiCreationHooks } from '../../live/executor.js';
import { ArrangementRangeOccupiedError, assertArrangementRangeAvailable, overlappingArrangementClips } from '../../live/resolve.js';
import { midiClipHasAuthoringTiming, midiClipMarkersCoverSection } from '../../live/midi-clip-timing.js';
import type { LiveInteractionContext } from '../../live/context.js';
import { type PerformanceOrigin, projectScoreNotes } from '../../score/note-performance.js';
import { scoreOwnerStructure, type ScoreOwnerDocument } from '../../score/project.js';
import { clipFractionNumber } from '../../score/clip-time.js';
import { throwIfAborted } from '../../runtime/host.js';
import { createStorageId } from '../../storage/id.js';
import { appendSessionEvent, loadSessionRecoveryEvents } from '../../storage/events.js';
import { ScoreDraftRevisionError } from '../../storage/score-drafts.js';
import { readScoreLiveRecordInDraft, type ScoreLiveRecord } from '../../storage/score-live.js';
import { activeProjectClipTargets, projectFrontExtension, unresolvedProjectOperation, scorePublicationDigest, scorePublicationPending, withProjectClipLedger, readProjectClipLedgerInTransaction, type ScoreArrangementDestination, type ScorePublicationTakeLane, type ScorePublicationSessionSlot, type ProjectClipLedger, type ScorePublicationPart, type ScorePublicationIntent, type ScorePublicationReceipt } from '../../storage/score-live-project.js';
import type { StorageTransactionContext } from '../../storage/persistence.js';
import { listSessionsInTransaction, type AgentSession } from '../../storage/sessions.js';
import type { ScoreLivePlanAction, ScorePublicationOverwrite } from '../../ui/score-state.js';
import { preflightAgentPlan } from '../agent-request.js';
import type { LiveMutationQueue } from '../live-mutation-queue.js';
import { createToolScope } from '../tools/tool-scope.js';
import { decidePlanApproval } from '../tools/tool-approvals.js';
import { projectedPartLanes } from './live-target.js';

type Api=ExtensionContext<'1.0.0'>;
type Owner={storageDirectory:string;sessionId:string;draftId:string;projectKey:string};
type Host={context:Api;interaction:LiveInteractionContext;mutationQueue:LiveMutationQueue};
export type ScorePublicationRequest = {sourceId?: string; layoutId?: string} & (
  | {partIds: string[]; startBeat: number; syncTempo: boolean; destination?: never}
  | {partIds: [string]; startBeat: number; destination: {kind: 'arrangement-track'; trackId: string}; syncTempo?: never}
  | {partIds: string[]; startBeat: number; destination: {kind: 'arrangement-tracks'; tracks: ObservedTrack[]}; syncTempo?: never}
  | {partIds: [string]; startBeat: number; destination: {kind: 'take-lane'; trackId: string; lane: ScorePublicationTakeLane}; syncTempo?: never}
  | {partIds: string[]; destination: SceneAppendDestination; startBeat?: never; syncTempo?: never}
  | {partIds: [string]; destination: {kind: 'session'; slot: ScorePublicationSessionSlot}; startBeat?: never; syncTempo?: never}
);
const unresolved=()=>new UiMessageError(uiMessage('Check the previous Live score operation before syncing again.'));
const sessionUnconfirmed = () => new UiMessageError(uiMessage('The Session Clip could not be confirmed. Check the Live result before publishing again.'));
const existingArrangementChanged = () => new UiMessageError(uiMessage('The score or Live Set changed. Review the Arrangement Clip destination.'));
const takeLaneChanged = () => new UiMessageError(uiMessage('The score or Live Set changed. Choose the Take Lane again.'));
const takeLaneUnconfirmed = () => new UiMessageError(uiMessage('The Take Lane Clip could not be confirmed. Check the Live result before publishing again.'));
const arrangementChanged = () => new UiMessageError(uiMessage('The score or Live Set changed. Review the current score before creating MIDI tracks.'));
const publicationPending=scorePublicationPending;
export {publicationPending};
const matchesPlacement=(part:ScorePublicationPart,snapshot:ScoreClipSnapshot)=>snapshot.location.kind===(part.existingArrangement?.takeLane ? 'take-lane' : 'arrangement') &&
  snapshot.startTime===part.startBeat && snapshot.endTime===part.startBeat+part.durationBeats && midiClipMarkersCoverSection(snapshot,part.durationBeats);

export function publicationTrack(context: Api, trackId: string) {
  const tracks = context.application.song.tracks;
  const trackIndex = tracks.findIndex(track => String(track.handle.id) === trackId);
  const track = tracks[trackIndex];
  if (!(track instanceof MidiTrack)) throw new UiMessageError(uiMessage('Choose a current MIDI track.'));
  return { track, trackIndex };
}

/** Selection fixes a row; recovery follows the returned Clip's persisted parent identity. */
export function publicationTakeLane(context: Api, trackId: string, destination: ScorePublicationTakeLane, recovering = false) {
  const { track, trackIndex } = publicationTrack(context, trackId);
  const takeLaneIndex = recovering ? track.takeLanes.findIndex(lane => String(lane.handle.id) === destination.laneId) : destination.takeLaneIndex;
  const lane = track.takeLanes[takeLaneIndex];
  if (!(lane instanceof TakeLane) || String(lane.handle.id) !== destination.laneId || lane.parent?.handle.id !== track.handle.id ||
      !recovering && lane.name !== destination.laneName) throw takeLaneChanged();
  return { track, trackIndex, lane, takeLaneIndex };
}

function publicationGuardState({ partTrackBindings: _preferences, ...state }: ProjectClipLedger) { return state; }

function publicationSlot(context: Api, destination: ScorePublicationSessionSlot) {
  const { track, trackIndex } = publicationTrack(context, destination.trackId);
  const slot = track.clipSlots[destination.slotIndex];
  if (!slot || String(slot.handle.id) !== destination.slotId)
    throw new UiMessageError(uiMessage('Choose a current empty Session slot.'));
  return { track, trackIndex, slot };
}

export function emptyPublicationSlot(context: Api, destination: ScorePublicationSessionSlot) {
  const found = publicationSlot(context, destination);
  if (found.slot.clip !== null) throw new UiMessageError(uiMessage('Choose a current empty Session slot.'));
  return found;
}

type ExistingPart = ScorePublicationPart & ({ sessionSlot: ScorePublicationSessionSlot } | { existingArrangement: ScoreArrangementDestination });
function hasExistingDestination(part: ScorePublicationPart): part is ExistingPart {
  return !!(part.sessionSlot || part.existingArrangement);
}

function observeReturnedClip(context: Api, songId: string, part: ExistingPart, sceneIndex?: number) {
  if (String(context.application.song.handle.id) !== songId) throw unresolved();
  if (part.existingArrangement) {
    const { trackId, takeLane } = part.existingArrangement;
    const { track } = publicationTrack(context, trackId);
    const lane = takeLane && publicationTakeLane(context, trackId, takeLane, true).lane;
    const parent = lane ?? track, clips = lane?.clips ?? track.arrangementClips;
    const clip = clips.find(c => String(c.handle.id) === part.clipId);
    if (!(clip instanceof MidiClip)) throw unresolved();
    const { binding, snapshot } = captureScoreClip(context, clip);
    if (binding.track.handle.id !== track.handle.id || binding.clip.parent?.handle.id !== parent.handle.id ||
        !matchesPlacement(part, snapshot)) throw unresolved();
    if (overlappingArrangementClips(clips, snapshot.startTime, snapshot.endTime, clip).length) {
      if (lane) throw takeLaneUnconfirmed();
      throw new UiMessageError(uiMessage('The Arrangement Clip could not be confirmed. Check the Live result before publishing again.'));
    }
    return snapshot;
  }
  const destination = sceneIndex === undefined ? part.sessionSlot : { ...part.sessionSlot, slotIndex: sceneIndex };
  const occupant = publicationSlot(context, destination).slot.clip;
  if (!(occupant instanceof MidiClip) || String(occupant.handle.id) !== part.clipId) throw unresolved();
  const { binding, snapshot } = captureScoreClip(context, occupant);
  if (String(binding.track.handle.id) !== part.sessionSlot.trackId || String(binding.clip.parent?.handle.id) !== part.sessionSlot.slotId ||
      snapshot.location.kind !== 'session' || snapshot.location.slotIndex !== destination.slotIndex) throw unresolved();
  return snapshot;
}

function acceptableCreation(part: ExistingPart, snapshot: ScoreClipSnapshot) {
  if (part.existingArrangement) return matchesPlacement(part, snapshot) && !snapshot.notes.length;
  return midiClipHasAuthoringTiming(snapshot, part.durationBeats) &&
    (!snapshot.notes.length || scoreClipSnapshotMatches(snapshot, snapshot, part.sources));
}

// The call witness belongs to this live execution. A later recheck only has persisted progress.
function existingClipCreation(context: Api, songId: string, part: ExistingPart, persist: () => Promise<void>, readProgress: () => Promise<ScorePublicationPart>) {
  let started = false;
  async function saveReturnedEvidence() {
    try { await persist(); return; }
    catch { /* The write may already have committed. */ }
    const matches = (stored: ScorePublicationPart) => stored.clipId === part.clipId &&
      JSON.stringify(stored.createdSnapshot) === JSON.stringify(part.createdSnapshot);
    const stored = await readProgress();
    if (matches(stored)) return;
    if (!stored.clipStarted || stored.clipId !== undefined || stored.createdSnapshot !== undefined) throw unresolved();
    try { await persist(); } catch { /* The retry may also have committed. */ }
    if (!matches(await readProgress())) throw unresolved();
  }
  const hooks: MidiCreationHooks = {
    async before() { part.clipStarted = true; await persist(); },
    started() { started = true; },
    async created(_index, object) {
      if (!(object instanceof MidiClip)) throw sessionUnconfirmed();
      part.clipId = String(object.handle.id);
      try { part.createdSnapshot = observeReturnedClip(context, songId, part); }
      finally { await saveReturnedEvidence(); }
    },
  };
  return { hooks, async clearUncalledReservation() {
    if (started || !part.clipStarted) return;
    const stored = await readProgress();
    if (!stored.clipStarted) return;
    if (stored.clipId) throw unresolved();
    delete part.clipStarted;
    try { await persist(); } catch { /* A completed commit may have lost its acknowledgement. */ }
    if ((await readProgress()).clipStarted) throw unresolved();
  } };
}

async function recordReceipts(owner:Owner) {
  const {storageDirectory:dir,sessionId,draftId,projectKey}=owner;
  const receipts=await withProjectClipLedger(dir,sessionId,draftId,{projectKey},async ledger=>ledger.publicationReceipts??[]);
    for(const receipt of receipts) {
      if(receipt.eventRecorded)continue;
      const events=await loadSessionRecoveryEvents(dir,sessionId);
      if(!events.some(e=>e.kind==='apply_result'&&e.applyOperation?.id===receipt.id))
        await appendSessionEvent(dir,sessionId,{kind:'apply_result',content:'Score Clips checked in Live.',applyOperation:{id:receipt.id,status:receipt.status}});
      await withProjectClipLedger(dir,sessionId,draftId,{projectKey},async(ledger,_head,_tx,persist)=>{
        const current=ledger.publicationReceipts?.find(r=>r.id===receipt.id);
        if(!current||!isDeepStrictEqual(current,receipt))throw new ScoreDraftRevisionError();
        current.eventRecorded=true;await persist();
      });
    }
}

/** Only returned SDK identities establish ownership of a newly created object. */
export async function recheckScorePublication(owner:Owner,context:Api,assertCurrent:()=>void) {
  const {storageDirectory:dir,sessionId,draftId,projectKey}=owner;
  await withProjectClipLedger(dir,sessionId,draftId,{projectKey},async(ledger,head,_tx,persist)=>{
    const operation=ledger.publication;if(!operation)return;
    assertCurrent();
    const existing = operation.parts[0]?.existingArrangement;
    const origin = existing?.projectKey ?? operation.projectKey;
    if (origin !== projectKey) throw unresolved();
    if(String(context.application.song.handle.id)!==operation.songId)throw operation.scene ? sceneChanged() : existing?.takeLane ? takeLaneChanged() : existing ? existingArrangementChanged() : operation.parts[0]?.sessionSlot ? sessionUnconfirmed() : arrangementChanged();
    const scene = operation.scene?.started ? readPublishedScene(context, operation.scene, 'recheck') : undefined;
    const targets:ProjectClipLedger['targets']=[];
    let partialClip = false;
    for (const part of operation.parts) {
      let snapshot: ScoreClipSnapshot;
      let trackId: string, parentId: string;
      if (part.sceneTrackId && !part.sessionSlot) continue;
      if (hasExistingDestination(part)) {
        if (!part.clipStarted) continue;
        const overwrite = part.existingArrangement?.overwrite;
        const initial = overwrite?.before ?? part.createdSnapshot;
        if (!initial || !part.clipId || (!overwrite && !acceptableCreation(part, initial))) throw unresolved();
        snapshot = observeReturnedClip(context, operation.songId, part, scene?.index);
        if (!scoreClipGeometryMatches(snapshot, initial)) throw unresolved();
        const expectedName = overwrite ? initial.clipName : part.name;
        if (snapshot.clipName !== expectedName || !scoreClipSnapshotMatches(snapshot, initial, part.sources)) {
          if (snapshot.clipName !== initial.clipName && snapshot.clipName !== expectedName ||
              !scoreClipSnapshotMatches(snapshot, initial, initial.notes)) throw unresolved();
          if (!overwrite) partialClip = true;
          continue;
        }
        trackId = (part.sessionSlot ?? part.existingArrangement).trackId;
        parentId = part.sessionSlot?.slotId ?? part.existingArrangement?.takeLane?.laneId ?? trackId;
      } else {
        if (!part.trackStarted) continue;
        const track = context.application.song.tracks.find(t => String(t.handle.id) === part.trackId);
        if (!(track instanceof MidiTrack) || !part.clipId || !part.createdSnapshot) throw unresolved();
        const clip = track.arrangementClips.find(c => String(c.handle.id) === part.clipId);
        if (!(clip instanceof MidiClip)) throw unresolved();
        snapshot = captureScoreClip(context, clip).snapshot;
        if (!matchesPlacement(part, snapshot) || !scoreClipSnapshotMatches(snapshot, part.createdSnapshot, part.sources)) throw unresolved();
        trackId = parentId = part.trackId!;
      }
      targets.push({targetId:part.targetId,projection:'notes',...(operation.sourceId?{sourceId:operation.sourceId}:{}),partId:part.partId,laneIndex:part.laneIndex??0,projectBeat:operation.projectBeat,
        baseline:{projectKey:origin,identity:{song:operation.songId,track:trackId,parent:parentId,clip:part.clipId},sourceRevision:0,documentRevision:operation.revision,
          snapshot,sources:sourcesFromScoreClipReadback(part.sources,snapshot)}});
    }
    const tempo=operation.tempo;
    if(tempo?.attempted && context.application.song.tempo!==tempo.value && context.application.song.tempo!==tempo.before)throw unresolved();
    const applied = targets.length === operation.parts.length && (!tempo || context.application.song.tempo === tempo.value)
      && (!operation.scene || scene?.name === operation.scene.name);
    const partial = scene || partialClip || targets.length || tempo?.attempted && context.application.song.tempo === tempo.value;
    const receipt: ScorePublicationReceipt = {
      id: operation.id, digest: operation.digest, revision: operation.revision, eventRecorded: false,
      targetIds: targets.map(t => t.targetId!), status: applied ? 'applied' : partial ? 'partial' : 'cancelled',
      ...(scene && { scene: { ...scene, partCount: operation.parts.length } }),
    };
    if (applied && operation.mode) ledger.lastPublication = { ...operation.mode, receiptId: receipt.id };
    const confirmedTargets=new Set(targets.map(target=>target.targetId));
    const completeParts=new Set(operation.parts.map(part=>part.partId));
    for(const expected of operation.parts)if(!confirmedTargets.has(expected.targetId))completeParts.delete(expected.partId);
    for(const target of targets)if(!completeParts.has(target.partId))target.retired=true;
    for(const previous of activeProjectClipTargets(head,ledger)) if(previous.projection==='notes' &&
      targets.some(target => !target.retired && (
        target.partId === previous.partId && target.sourceId === previous.sourceId ||
        target.baseline.projectKey === previous.baseline.projectKey &&
        target.baseline.identity.clip === previous.baseline.identity.clip))) previous.retired=true;
    ledger.targets.push(...targets);(ledger.publicationReceipts??=[]).push(receipt);delete ledger.publication;await persist();
  });
  await recordReceipts(owner);
}

export async function prepareScorePublication(owner:Owner,host:Host,session:AgentSession,document:ScoreOwnerDocument,request:ScorePublicationRequest,
  signal:AbortSignal,assertCurrent:()=>void,recoveryAvailable:()=>Promise<unknown>) {
  const {storageDirectory:dir,sessionId,draftId,projectKey}=owner,{context}=host;
  const destination = request.destination;
  const scene = destination?.kind === 'new-scene' ? prepareSceneAppend(context, destination, request.partIds.length) : undefined;
  const mapped = destination?.kind === 'arrangement-tracks'
    ? prepareMappedTracks(context, destination.tracks, request.partIds.length, existingArrangementChanged) : undefined;
  const changed = scene ? sceneChanged : destination?.kind === 'take-lane' ? takeLaneChanged :
    mapped || destination?.kind === 'arrangement-track' ? existingArrangementChanged : destination ? sessionUnconfirmed : arrangementChanged;
  const songId=String(context.application.song.handle.id),options={projectKey,signal,assertCurrent};
  const selected=request.sourceId===undefined?document:document.version===3?document.sources.find(s=>s.id===request.sourceId)?.document:undefined;
  if(!selected)throw changed();
  const {parts}=scoreOwnerStructure(selected);
  if(!request.partIds.length || new Set(request.partIds).size!==request.partIds.length || request.partIds.some(id=>!parts.some(p=>p.id===id)) ||
    (!scene && destination?.kind !== 'session' && (!Number.isFinite(request.startBeat)||request.startBeat!<0)))throw changed();
  let retainedLeaf:ScoreLiveRecord|undefined;
  const saved=await withProjectClipLedger(dir,sessionId,draftId,options,async(ledger,head,tx)=>{
    if(!isDeepStrictEqual(head,document))throw new ScoreDraftRevisionError();
    if(unresolvedProjectOperation(ledger)||ledger.set?.operation||publicationPending(ledger))throw unresolved();
    if(document.version!==3&&!ledger.leafSourceId){retainedLeaf=await readScoreLiveRecordInDraft(tx,dir,sessionId,draftId);
      if(retainedLeaf?.pending||retainedLeaf?.receipts.some(r=>!r.eventRecorded))throw unresolved();}
    return ledger;
  },true);
  await recoveryAvailable();assertCurrent();
  const origins=new Map<string,PerformanceOrigin>();
  const performance=await projectScoreNotes(selected,{origins,signal,parts:new Set(request.partIds)});
  const durationBeats=clipFractionNumber(performance.end);
  if(!(durationBeats>0))throw new UiMessageError(uiMessage('Add music or a measured rest before creating a Live Clip.'));
  const sourceId=request.sourceId??(document.version!==3?saved.leafSourceId??createStorageId('score-source'):undefined);
  // Whole-project playback uses displayed zero; the ledger retains coordinates before front extension.
  const activeTargets = activeProjectClipTargets(document, saved);
  const projectBeat = sourceId === undefined ? -projectFrontExtension(activeTargets) : 0;
  const operation:ScorePublicationIntent={id:createStorageId('score-publish'),digest:'',revision:document.revision,songId,projectBeat,
    mode: {kind: destination?.kind ?? 'new-tracks', ...(request.layoutId && {layoutId: request.layoutId})},
    ...(scene && { scene: scene.scene }),
    ...(destination && !scene && destination.kind !== 'session' ? {} : {projectKey}),
    ...(sourceId?{sourceId}:{}),parts:request.partIds.flatMap((partId, index):ScorePublicationPart[]=>{
      const name=parts.find(p=>p.id===partId)!.name;
      const lanes = projectedPartLanes(performance.notes.filter(note => note.partId === partId),origins);
      if (request.destination) {
        if (lanes.length !== 1) throw new UiMessageError(uiMessage('This part needs {count} Live Clips to preserve its notes. Create MIDI tracks or export MIDI.', {count: lanes.length}));
        const part = { targetId: createStorageId('score-target'), partId, name: name.trim() || partId, durationBeats, sources: lanes[0]! };
        if (request.destination.kind === 'new-scene') return [{ ...part, sceneTrackId: request.destination.tracks[index]!.trackId }];
        if (request.destination.kind === 'session') return [{ ...part, sessionSlot: request.destination.slot }];
        const trackId = request.destination.kind === 'arrangement-tracks'
          ? request.destination.tracks[index]!.trackId : request.destination.trackId;
        return [{ ...part, startBeat: request.startBeat!, existingArrangement: {projectKey, trackId,
          ...(request.destination.kind === 'take-lane' ? {takeLane: request.destination.lane} : {})} }];
      }
      return lanes.map((sources,laneIndex)=>({targetId:createStorageId('score-target'),partId,laneIndex,name:laneIndex?`${name} · ${laneIndex+1}`:name,
        startBeat:request.startBeat,durationBeats,sources}));
    })};
  if(request.syncTempo && performance.initialTempo!==undefined)operation.tempo={before:context.application.song.tempo,value:performance.initialTempo};
  const edits = new Map<string, NonNullable<ReturnType<typeof preparePublicationOverwrite>>>();
  const overwrites: ScorePublicationOverwrite[] = [];
  let alreadySynced = true;
  for (const [partIndex, part] of operation.parts.entries()) {
    const target = part.existingArrangement;
    if (!target) continue;
    const track = mapped ? mapped.selectedTrack(partIndex) : publicationTrack(context, target.trackId).track;
    const lane = target.takeLane && publicationTakeLane(context, target.trackId, target.takeLane).lane;
    const edit = preparePublicationOverwrite(context, track, lane, part, assertCurrent);
    if (!edit) continue;
    const { clipId, before } = edit;
    const prior = activeTargets.find(t => t.baseline.projectKey === projectKey && t.baseline.identity.clip === clipId);
    if (prior && prior.projection !== 'notes' ||
        retainedLeaf?.baseline.projectKey === projectKey && retainedLeaf.baseline.identity.clip === clipId)
      throw new UiMessageError(uiMessage('This Clip is a source of this score. Use Linked editing to update it.'));
    if (!prior || prior.partId !== part.partId || prior.sourceId !== sourceId || !edit.unchanged ||
        !scoreClipSnapshotMatches(before, prior.baseline.snapshot, prior.baseline.sources)) alreadySynced = false;
    target.overwrite = { clipId, before };
    edits.set(part.targetId, edit);
    overwrites.push({ partIndex, clipName: before.clipName, noteCount: before.notes.length, ...(edit.unchanged && { unchanged: true }) });
  }
  alreadySynced &&= edits.size === operation.parts.length;
  operation.digest=scorePublicationDigest(operation);
  const message = scene ? scene.plan.message : destination?.kind === 'take-lane' ? 'Publish score to Take Lane Clip' :
    mapped ? 'Publish score to Arrangement Clips' : destination?.kind === 'arrangement-track' ? 'Publish score to Arrangement Clip' :
    destination ? 'Publish score to Session Clip' : 'Create MIDI tracks from score';
  const stages: AgentPlan[] = operation.parts.map(part => {
    const notes = publishedClipNotes(part.sources);
    if (scene || part.sessionSlot || part.existingArrangement) {
      const slotIndex = scene?.scene.index ?? part.sessionSlot?.slotIndex;
      const placement = slotIndex !== undefined ? { type: 'create_session_midi_clip', slotIndex }
        : { type: 'create_midi_clip', startBeat: part.startBeat,
          ...(part.existingArrangement?.takeLane ? {laneIndex: part.existingArrangement.takeLane.takeLaneIndex} : {}) };
      try {
        return validateAgentPlan({ message, actions: [{ ...placement, requireEmpty: !part.existingArrangement?.overwrite, name: part.name, durationBeats: part.durationBeats, notes }] });
      } catch {
        throw new UiMessageError(uiMessage(slotIndex !== undefined
          ? 'The selected performance does not fit one Session Clip. Shorten or split the part before publishing.'
          : part.existingArrangement?.takeLane ? 'The selected performance does not fit one Take Lane Clip. Shorten or split the part before publishing.'
          : 'The selected performance does not fit one Arrangement Clip. Shorten or split the part before publishing.'));
      }
    }
    return validateAgentPlan({message,actions:[
      {type:'create_midi_track',name:part.name,ref:part.targetId},
      {type:'create_midi_clip',trackRef:part.targetId,name:part.name,startBeat:part.startBeat,durationBeats:part.durationBeats,notes},
    ]});
  });
  if(operation.tempo)stages.push(validateAgentPlan({message,actions:[{type:'set_tempo',tempo:operation.tempo.value}]}));
  const actions = [...(scene?.plan.actions ?? []), ...stages.flatMap(plan => plan.actions)] as ScoreLivePlanAction[];
  // Review displays the projected parts. Execution uses only the bound edit operation for a replacement.
  for (const [index, part] of operation.parts.entries()) {
    const edit = edits.get(part.targetId);
    if (edit) stages[index] = validateAgentPlan({ message, actions: [edit.action] });
  }
  const approval=stages.find(requiresExplicitConfirmation)??stages[0]!;
  const scope=createToolScope({storageDirectory:dir,projectKey,session,signal});
  const check=()=>{
    throwIfAborted(signal);assertCurrent();if(String(context.application.song.handle.id)!==songId)throw changed();
    if (destination?.kind === 'take-lane') publicationTakeLane(context, destination.trackId, destination.lane);
  };
  check();
  if (destination?.kind === 'session') emptyPublicationSlot(context, destination.slot);
  const preflight = (plan: AgentPlan, interaction: LiveInteractionContext) =>
    preflightAgentPlan(context, interaction, plan, signal, undefined, undefined, {
      refresh: () => scope.readEditScopes(),
      assert: (plan, bindings) => {
        assertEditScopesAllow(requiredEditScopesForPlan(context, plan, bindings), scope.currentEditScopes());
        // A new Scene has no slots to bind until Live returns it. Reserve both scopes before creating the row.
        if (scene) assertEditScopesAllow(['structure','midi'], scope.currentEditScopes());
      },
    }, undefined, id => edits.get(id)?.entry);
  type Step = {
    plan: AgentPlan; interaction: LiveInteractionContext; partIndex?: number;
    guard?: Awaited<ReturnType<typeof preflight>>;
  };
  const steps: Step[] = [];
  if (scene) steps.push({ plan: scene.plan, interaction: host.interaction, guard: await preflight(scene.plan, host.interaction) });
  for (const [partIndex, plan] of stages.entries()) {
    const part = operation.parts[partIndex];
    const trackId = part?.sceneTrackId ?? part?.sessionSlot?.trackId ?? part?.existingArrangement?.trackId;
    const interaction = trackId ? { ...host.interaction, target: {
      get track() { return mapped ? mapped.selectedTrack(partIndex) : publicationTrack(context, trackId).track; },
    } } : host.interaction;
    const step: Step = { plan, interaction, partIndex };
    if (!scene) step.guard = await preflight(plan, interaction);
    steps.push(step);
  }
  async function checkAuthorization(tx: StorageTransactionContext, confirmed: boolean) {
    await scope.readEditScopes(tx);
    if (scene) assertEditScopesAllow(['structure','midi'], scope.currentEditScopes());
    if (confirmed) return;
    const current = (await listSessionsInTransaction(tx, dir, projectKey)).find(s => s.id === sessionId && !s.archivedAt);
    if (current?.approvalMode !== 'everything' && !(current?.approvalMode === 'low-risk' && !requiresExplicitConfirmation(approval)))
      throw new UiMessageError(uiMessage('Approval settings changed. Review the publication again.'));
  }
  function checkDestinations() {
    scene?.beforeAppend();
    const tracks = mapped?.selectedTracks();
    for (const [i, part] of operation.parts.entries()) {
      const edit = edits.get(part.targetId);
      if (edit) edit.assertDestination();
      else if (tracks) assertArrangementRangeAvailable(tracks[i]!.arrangementClips, request.startBeat!, durationBeats, tracks[i]!);
    }
  }
  const requiresReview = edits.size > 0 || !(await decidePlanApproval(dir, sessionId, approval, async () => false)).confirmed;
  check();
  checkDestinations();
  const reviewed = destination?.kind === 'session' && emptyPublicationSlot(context, destination.slot);
  const sessionDestination = reviewed && { trackIndex: reviewed.trackIndex, trackName: reviewed.track.name,
    sceneName: context.application.song.scenes[destination.slot.slotIndex]?.name ?? '' };
  const arrangement = destination?.kind === 'arrangement-track' && publicationTrack(context, destination.trackId);
  const arrangementDestination = arrangement && { trackIndex: arrangement.trackIndex, trackName: arrangement.track.name };
  const takeLane = destination?.kind === 'take-lane' && publicationTakeLane(context, destination.trackId, destination.lane);
  const takeLaneDestination = takeLane && {trackIndex: takeLane.trackIndex, trackName: takeLane.track.name,
    takeLaneIndex: takeLane.takeLaneIndex, laneName: takeLane.lane.name};
  return {actions,sessionDestination,arrangementDestination,arrangementDestinations:mapped?.preview,takeLaneDestination,sceneDestination:scene?.preview,overwrites, alreadySynced,
    requiresReview, async execute(confirmed:boolean) {
    scope.subscribe();
    try {
      await host.mutationQueue.run(signal,async()=>{
        await recoveryAvailable();check();
        for (const { guard } of steps) if (guard) { await guard(); check(); }
        checkDestinations();
        await withProjectClipLedger(dir,sessionId,draftId,options,async(ledger,head,tx,persist)=>{
          if(!isDeepStrictEqual(head,document)||!isDeepStrictEqual(publicationGuardState(ledger),publicationGuardState(saved))||publicationPending(ledger)||unresolvedProjectOperation(ledger)||ledger.set?.operation)throw changed();
          await checkAuthorization(tx, confirmed);
          if(document.version!==3)ledger.leafSourceId=operation.sourceId!;
          if(retainedLeaf&&document.version!==3) {
            if(!isDeepStrictEqual(await readScoreLiveRecordInDraft(tx,dir,sessionId,draftId),retainedLeaf))throw changed();
            const sourceId = ledger.leafSourceId!;
            ledger.targets.push({targetId:sourceId,sourceId,groupId:retainedLeaf.targetGroupId,partId:retainedLeaf.targetPartId,baseline:retainedLeaf.baseline,projectBeat:0});
          }
          ledger.publication=operation;await persist();
        },true);
        await appendSessionEvent(dir,sessionId,{kind:'apply_requested',content:message,applyOperation:{id:operation.id,status:'proposed'}});
        for (const { plan: stage, interaction, partIndex, guard: reviewedGuard } of steps) {
          const guard = destination && reviewedGuard ? reviewedGuard : await preflight(stage, interaction);
          const bindings = await guard(); check();
          await withProjectClipLedger(dir,sessionId,draftId,{projectKey},async(ledger,head,tx,persist)=>{
            const current=ledger.publication;
            if(current?.id!==operation.id||current.digest!==operation.digest||!isDeepStrictEqual(head,document))throw changed();
            await checkAuthorization(tx, confirmed);
            const readProgress = async () => {
              const stored = (await readProjectClipLedgerInTransaction(dir, sessionId, draftId, tx, {projectKey}))?.publication;
              if (stored?.id !== operation.id || stored.digest !== operation.digest) throw unresolved();
              return stored;
            };
            const authorize = (index: number) => {
              check();
              assertEditScopesAllow(requiredEditScopesForAction(context,stage.actions[index]!,index,bindings),scope.currentEditScopes());
              if (scene) assertEditScopesAllow(['structure','midi'],scope.currentEditScopes());
            };
            if (partIndex === undefined) {
              const append = scene!.creation(current, persist, readProgress);
              try {
                await executeAgentPlanWithProgress(context, stage, interaction.target, signal, bindings,
                  index => { authorize(index); append.check(); }, undefined, undefined, undefined, append.hooks);
                scene!.checkCreated(current);
              } catch (reason) {
                await append.clearUncalledReservation();
                throw reason;
              }
              return;
            }
            const part = current.parts[partIndex];
            if (scene && !part?.sessionSlot) throw unresolved();
            let initialContentsChecked = false;
            const assertAction=(index:number)=>{
              authorize(index);
              if (mapped) {
                // The first reservation crosses an async storage boundary. Recheck every range before the first SDK call.
                if (partIndex === 0 && part?.clipStarted && !part.clipId) checkDestinations();
                else mapped.selectedTrack(partIndex);
              }
              if (part?.sessionSlot && hasExistingDestination(part)) {
                const { track, trackIndex, slot } = publicationSlot(context, part.sessionSlot);
                scene?.checkTrack(current, partIndex, trackIndex, track.name);
                if (bindings.actionTracks.get(index)?.handle.id !== track.handle.id || bindings.actionObjects.get(index)?.slot?.handle.id !== slot.handle.id ||
                    (part.clipId ? String(slot.clip?.handle.id) !== part.clipId : slot.clip !== null)) throw unresolved();
                if (part.clipId && !initialContentsChecked) {
                  const initial = part.createdSnapshot, observed = observeReturnedClip(context, songId, part);
                  if (!initial || !acceptableCreation(part, initial) || observed.clipName !== initial.clipName ||
                      !scoreClipGeometryMatches(observed, initial) || !isDeepStrictEqual(observed.notes, initial.notes)) throw unresolved();
                  initialContentsChecked = true;
                }
              }
              if(!part&&current.tempo&&context.application.song.tempo!==current.tempo.before)throw changed();
            };
            if(!part){assertAction(0);current.tempo!.attempted=true;await persist();}
            const overwrite = part?.existingArrangement?.overwrite;
            if (part && overwrite) {
              // Persist the exact pre-write identity before invoking the setter. A retry only reads it.
              part.clipStarted = true;
              part.clipId = overwrite.clipId;
              await persist();
              try {
                if (partIndex === 0) checkDestinations();
                else edits.get(part.targetId)!.assertDestination();
                authorize(0);
              } catch (reason) {
                // This frame can prove the setter was never called, even if another app edited the Clip.
                delete part.clipStarted;
                delete part.clipId;
                await persist();
                throw reason;
              }
              await executeAgentPlanWithProgress(context, stage, interaction.target, signal, bindings, assertAction);
              return;
            }
            const creation = part && hasExistingDestination(part) ? existingClipCreation(context, songId, part, persist,
              async () => (await readProgress()).parts[partIndex]!) : undefined;
            const hooks: MidiCreationHooks | undefined = creation ? creation.hooks : part && {
              async before(index,kind){await scope.readEditScopes(tx);assertAction(index);if(kind==='track')part.trackStarted=true;else part.clipStarted=true;await persist();},
              async created(_index,object){
                if(object instanceof MidiTrack)part.trackId=String(object.handle.id);
                else {part.clipId=String(object.handle.id);part.createdSnapshot=captureScoreClip(context,object).snapshot;}
                await persist();
                if(object instanceof MidiClip&&!matchesPlacement(part,part.createdSnapshot!))throw changed();
              },
            };
            try {
              await executeAgentPlanWithProgress(context,stage,interaction.target,signal,bindings,assertAction,undefined,undefined,hooks);
            } catch (reason) {
              await creation?.clearUncalledReservation();
              if (part?.existingArrangement && reason instanceof AgentPlanExecutionError && !reason.completedMutationCount &&
                  reason.cause instanceof ArrangementRangeOccupiedError) throw reason.cause;
              throw reason;
            }
          });
        }
        await recheckScorePublication(owner,context,check);
      });
    } finally {scope.close();}
  }};
}
