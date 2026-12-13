import type { AgentAction } from '../agent/action-schema.js';
import { parseAgentAction } from '../agent/action-schema.js';
import { validateAgentPlan } from '../agent/actions.js';
import { isLiveObjectId } from '../live/object-id.js';
import { publishedClipNotes, sourcesFromScoreClipReadback } from '../live/score-edit.js';
import { uiMessage, UiMessageError } from '../i18n/ui-message.js';
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { isDeepStrictEqual } from 'node:util';
import { isSafeStorageId, requireSafeStorageId } from './id.js';
import { readScoreDraftInTransaction, SCORE_DRAFT_ROOT, ScoreDraftRevisionError, type ScoreDraftMutation } from './score-drafts.js';
import { readScoreLiveRecordInDraft, validateScoreClipSnapshot, validateScoreLiveBaseline, validateLiveScoreSources, type ScoreLiveBaseline } from './score-live.js';
import { requireActiveStorageTransaction, withStorageTransaction, type StorageTransactionContext } from './persistence.js';
import { readStoredText, storedEntry, writeStoredBytes } from './sqlite.js';
import { clipNumberFraction, clipFractionNumber } from '../score/clip-time.js';
import { projectLinkedClip } from '../score/linked-clip-projection.js';
import { laneDisplayPrefix } from '../score/project-notation.js';
import { initialSourceOccurrenceId, scoreOwnerStructure, type ScoreOwnerDocument, type ScoreProjectV3 } from '../score/project.js';
import { ScoreError, type LiveScoreSource } from '../score/types.js';
import type { ScoreClipSnapshot } from '../live/score-binding.js';

export type ProjectClipTarget = {
  targetId: string;
  partId: string;
  baseline: ScoreLiveBaseline;
  /** Coordinate before extending the project's front for earlier captured sources. */
  projectBeat: number;
} & (
  | { sourceId: string; groupId: string; projection?: never; laneIndex?: never; retired?: never }
  /** Replaced projections retain their baselines for historical operation receipts. */
  | { sourceId?: string; groupId?: never; projection: 'notes'; laneIndex: number; retired?: true }
);
export interface ProjectClipChange {
  targetId: string;
  before: ScoreLiveBaseline;
  after: LiveScoreSource[];
  write: 'unknown' | 'unattempted' | 'unconfirmed' | 'confirmed';
  setterSnapshot?: ScoreClipSnapshot;
  result?: 'candidate' | 'baseline' | 'external' | 'unavailable';
  observed?: ScoreClipSnapshot;
}
interface OperationIdentity { id: string; revision: number; digest: string; eventRecorded: boolean }
export interface ProjectClipIntent extends OperationIdentity {
  status: 'pending';
  changes: ProjectClipChange[];
}
export interface ProjectClipReceipt extends OperationIdentity {
  status: 'applied' | 'partial' | 'cancelled';
  changes: { targetId: string; write: ProjectClipChange['write']; result: NonNullable<ProjectClipChange['result']>;
    beforeRevision: number; afterRevision: number; digest: string }[];
}
type ProjectClipOperation = ProjectClipIntent | ProjectClipReceipt;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function projectIntentDigest(operation: Pick<ProjectClipIntent, 'id' | 'revision' | 'changes'>) {
  return digest([operation.id, operation.revision, operation.changes.map(change => [change.targetId, change.before, change.after])]);
}
/** Publish the advanced baselines and compact receipts together before recording the Session event. */
export function finishProjectClipIntent(ledger: ProjectClipLedger, intent: ProjectClipIntent, cancel = false): ProjectClipOperation {
  if (!cancel && intent.changes.some(change => change.result !== 'candidate' && change.result !== 'baseline')) return intent;
  let applied = 0;
  const changes = intent.changes.map(change => {
    const target = ledger.targets.find(item => item.targetId === change.targetId)!;
    const beforeRevision = change.before.sourceRevision;
    if (!cancel && change.result === 'candidate') {
      applied++;
      target.baseline = { ...change.before, snapshot: change.observed!, sources: sourcesFromScoreClipReadback(change.after, change.observed!), sourceRevision: beforeRevision + 1, documentRevision: intent.revision };
    }
    return { targetId:change.targetId, write: change.write, result: change.result!, beforeRevision, afterRevision: target.baseline.sourceRevision, digest: digest(change) };
  });
  const receipt: ProjectClipReceipt = { id: intent.id, revision: intent.revision, digest: intent.digest, eventRecorded: false, changes,
    status: !applied ? 'cancelled' : applied === changes.length ? 'applied' : 'partial' };
  ledger.operations[ledger.operations.indexOf(intent)] = receipt;
  return receipt;
}
export interface ScoreCueBinding { sectionId: string; cueId: string; time: number; name: string }
export type ScoreSetAction = Extract<AgentAction, {type:'set_tempo' | 'create_cue_point' | 'rename_cue_point' | 'delete_cue_point'}>;
export interface ScoreSetStep { action: ScoreSetAction; sectionId?: string; cueId?: string; beforeTempo?: number }
export interface ScoreSetOperation { id: string; revision: number; total: number; applied: number; observations: string[]; partial?: true; step?: ScoreSetStep }
export interface ScoreSetLedger { songId: string; cues: ScoreCueBinding[]; operation?: ScoreSetOperation }
export interface ScorePartAddress { sourceId?: string; nativePartId: string }
export interface ScorePartTrackBinding extends ScorePartAddress { trackId?: string; trackLabel: string }
export interface ScorePublicationTakeLane { laneId: string; takeLaneIndex: number; laneName: string }
export interface ScoreArrangementDestination {
  projectKey: string;
  trackId: string;
  takeLane?: ScorePublicationTakeLane;
  overwrite?: { clipId: string; before: ScoreClipSnapshot };
}
export interface ScorePublicationSessionSlot {
  trackId: string;
  slotId: string;
  slotIndex: number;
}
interface ScorePublicationOutput {
  targetId: string;
  partId: string;
  name: string;
  durationBeats: number;
  sources: LiveScoreSource[];
  clipStarted?: true;
  clipId?: string;
  createdSnapshot?: ScoreClipSnapshot;
}
export type ScorePublicationPart = ScorePublicationOutput & (
  | { sceneTrackId?: never; existingArrangement?: never; sessionSlot?: never; startBeat: number; laneIndex: number; trackStarted?: true; trackId?: string }
  | { sceneTrackId?: never; existingArrangement?: never; sessionSlot: ScorePublicationSessionSlot; startBeat?: never; laneIndex?: never; trackStarted?: never; trackId?: never }
  | { sceneTrackId?: never; existingArrangement: ScoreArrangementDestination; sessionSlot?: never; startBeat: number; laneIndex?: never; trackStarted?: never; trackId?: never }
  | { sceneTrackId: string; existingArrangement?: never; sessionSlot?: ScorePublicationSessionSlot; startBeat?: never; laneIndex?: never; trackStarted?: never; trackId?: never }
);
const publicationKinds = ['new-tracks', 'arrangement-track', 'arrangement-tracks', 'session', 'new-scene', 'take-lane'] as const;
interface ScorePublicationMode {
  kind: typeof publicationKinds[number];
  layoutId?: string;
}
export interface ScorePublicationIntent {
  mode?: ScorePublicationMode;
  /** New-track and Session destinations keep their activation on the operation. */
  projectKey?: string;
  id: string; digest: string; revision: number; songId: string; sourceId?: string;
  projectBeat: number;
  parts: ScorePublicationPart[];
  scene?: { index: number; name: string; started?: true; sceneId?: string };
  tempo?: {before: number; value: number; attempted?: true};
}
export interface ScorePublicationReceipt {
  id: string; digest: string; revision: number; status: 'applied'|'partial'|'cancelled'; eventRecorded: boolean;
  targetIds: string[];
  scene?: { index: number; name: string; partCount: number };
}
export function scorePublicationDigest(operation: Omit<ScorePublicationIntent, 'digest'>): string {
  const parts = operation.parts.map(part => {
    const { targetId, partId, name, durationBeats, sources, sessionSlot } = part;
    // Slots in a new Scene are observed after creation. The reservation pins the track and Scene row.
    if (part.sceneTrackId !== undefined) return [targetId, partId, name, part.sceneTrackId, durationBeats, sources];
    if (sessionSlot) {
      const { trackId, slotId, slotIndex } = sessionSlot;
      return ['session', targetId, partId, name, trackId, slotId, slotIndex, durationBeats, sources];
    }
    if (part.existingArrangement) {
      const {projectKey, trackId, takeLane, overwrite} = part.existingArrangement;
      if (overwrite) return ['overwrite', targetId, partId, name, projectKey, trackId, takeLane, overwrite, part.startBeat, durationBeats, sources];
      if (takeLane) return ['take-lane', targetId, partId, name, projectKey, trackId, takeLane.laneId,
        takeLane.takeLaneIndex, takeLane.laneName, part.startBeat, durationBeats, sources];
      return ['arrangement-track', targetId, partId, name, projectKey, trackId, part.startBeat, durationBeats, sources];
    }
    return [targetId, partId, name, part.startBeat, durationBeats, sources, part.laneIndex];
  });
  const destination = operation.scene ? ['scene', operation.scene.index, operation.scene.name, parts] : parts;
  return digest([operation.id, operation.revision, operation.songId, operation.sourceId ?? null, operation.projectBeat,
    destination, operation.tempo ? [operation.tempo.before, operation.tempo.value] : null, operation.projectKey ?? null,
    ...(operation.mode ? [operation.mode.kind, operation.mode.layoutId ?? null] : [])]);
}
export interface ProjectClipLedger {
  partTrackBindings?: { projectKey: string; parts: ScorePartTrackBinding[] };
  lastPublication?: ScorePublicationMode & { receiptId: string };
  publication?: ScorePublicationIntent;
  publicationReceipts?: ScorePublicationReceipt[];
  set?: ScoreSetLedger;
  leafSourceId?: string;
  version: 1;
  targets: ProjectClipTarget[];
  operations: ProjectClipOperation[];
}
export const scorePublicationPending = (ledger:ProjectClipLedger) => !!ledger.publication || !!ledger.publicationReceipts?.some(r=>!r.eventRecorded);
export const unresolvedProjectOperation = (ledger: ProjectClipLedger) => ledger.operations.find(op => op.status === 'pending' || !op.eventRecorded);
export function projectClipTargetDocument(owner:ScoreOwnerDocument,target:Pick<ProjectClipTarget,'sourceId'>,leafSourceId?:string):ScoreOwnerDocument|undefined {
  if(target.sourceId===undefined)return owner.version===3?owner:undefined;
  return owner.version===3?owner.sources.find(source=>source.id===target.sourceId)?.document:target.sourceId===leafSourceId?owner:undefined;
}
export function activeProjectClipTargets(owner:ScoreOwnerDocument,ledger:Pick<ProjectClipLedger,'targets'|'leafSourceId'>):ProjectClipTarget[] {
  const parts=new Map<ScoreOwnerDocument,Set<string>>();
  return ledger.targets.filter(target=>{
    if(target.retired)return false;
    const document=projectClipTargetDocument(owner,target,ledger.leafSourceId);if(!document)return false;
    if(target.projection!=='notes')return true;
    let visible=parts.get(document);
    if(!visible){visible=new Set(scoreOwnerStructure(document).parts.map(part=>part.id));parts.set(document,visible);}
    return visible.has(target.partId);
  });
}
function key(sessionId: string, draftId: string) {
  return SCORE_DRAFT_ROOT + '/' + requireSafeStorageId(sessionId, 'Session ID') + '/live-project/' + requireSafeStorageId(draftId, 'Draft ID') + '.json';
}

function validateArrangementPublication(parts: ScorePublicationPart[]) {
  const first = parts[0]!;
  const projectKey = first.existingArrangement?.projectKey;
  if (typeof projectKey !== 'string' || !projectKey) throw new ScoreDraftRevisionError();
  const tracks = new Set<string>();
  for (const part of parts) {
    const destination = part.existingArrangement;
    if (!destination || destination.projectKey !== projectKey || part.sessionSlot !== undefined ||
        part.startBeat !== first.startBeat || part.durationBeats !== first.durationBeats ||
        !isLiveObjectId(destination.trackId) || tracks.has(destination.trackId)) throw new ScoreDraftRevisionError();
    tracks.add(destination.trackId);
    const { takeLane: lane, overwrite } = destination;
    if (overwrite !== undefined) {
      if (!overwrite || !isLiveObjectId(overwrite.clipId) || part.createdSnapshot ||
          (part.clipStarted ? part.clipId !== overwrite.clipId : part.clipId !== undefined)) throw new ScoreDraftRevisionError();
      validateScoreClipSnapshot(overwrite.before);
      const { location, startTime, endTime } = overwrite.before;
      if (location.kind !== (lane ? 'take-lane' : 'arrangement') || startTime !== part.startBeat ||
          endTime !== part.startBeat + part.durationBeats) throw new ScoreDraftRevisionError();
    }
    if (lane !== undefined && (parts.length !== 1 || !lane || !isLiveObjectId(lane.laneId) ||
        !Number.isSafeInteger(lane.takeLaneIndex) || lane.takeLaneIndex < 0 || typeof lane.laneName !== 'string')) throw new ScoreDraftRevisionError();
  }
}

function validateScenePublication(scene: NonNullable<ScorePublicationIntent['scene']>, parts: ScorePublicationPart[]) {
  if (!scene || typeof scene.name !== 'string' || scene.started !== undefined && scene.started !== true ||
      scene.sceneId !== undefined && (!scene.started || !isLiveObjectId(scene.sceneId))) throw new ScoreDraftRevisionError();
  validateAgentPlan({ message: 'Publish score', actions: [{ type: 'create_scene', index: -1, name: scene.name }] });
  const tracks = new Set<string>(), slots = new Set<string>();
  for (const part of parts) {
    const { sceneTrackId, sessionSlot } = part;
    if (!isLiveObjectId(sceneTrackId)) throw new ScoreDraftRevisionError();
    tracks.add(sceneTrackId);
    if (sessionSlot === undefined) {
      if (part.clipStarted !== undefined) throw new ScoreDraftRevisionError();
      continue;
    }
    if (!scene.sceneId || !sessionSlot || sessionSlot.trackId !== sceneTrackId || sessionSlot.slotIndex !== scene.index) throw new ScoreDraftRevisionError();
    slots.add(sessionSlot.slotId);
  }
  if (tracks.size !== parts.length || slots.size !== 0 && slots.size !== parts.length) throw new ScoreDraftRevisionError();
}
function validatePublicationMode(mode: ScorePublicationMode) {
  if (!mode || !publicationKinds.includes(mode.kind) || mode.layoutId !== undefined && !isSafeStorageId(mode.layoutId))
    throw new ScoreDraftRevisionError();
}
function validate(ledger: ProjectClipLedger) {
  if (ledger.version !== 1 || !Array.isArray(ledger.targets) || !Array.isArray(ledger.operations) ||
      new Set(ledger.targets.map(target => target.targetId)).size !== ledger.targets.length) throw new ScoreDraftRevisionError();
  if (ledger.leafSourceId !== undefined && !isSafeStorageId(ledger.leafSourceId)) throw new ScoreDraftRevisionError();
  if (ledger.partTrackBindings !== undefined) {
    const bindings = ledger.partTrackBindings;
    if (!bindings || typeof bindings.projectKey !== 'string' || !bindings.projectKey || !Array.isArray(bindings.parts) ||
        bindings.parts.some(p => !p || typeof p.nativePartId !== 'string' || !p.nativePartId ||
          p.sourceId !== undefined && !isSafeStorageId(p.sourceId) || typeof p.trackLabel !== 'string' ||
          p.trackId !== undefined && !isLiveObjectId(p.trackId)) ||
        new Set(bindings.parts.map(p => JSON.stringify([p.sourceId, p.nativePartId]))).size !== bindings.parts.length) throw new ScoreDraftRevisionError();
  }
  if (ledger.set) {
    const {songId,cues,operation} = ledger.set;
    if (!isLiveObjectId(songId) || !Array.isArray(cues) || new Set(cues.map(c=>c.cueId)).size!==cues.length ||
        new Set(cues.map(c=>c.sectionId)).size!==cues.length || cues.some(c=>!isSafeStorageId(c.sectionId) || !isLiveObjectId(c.cueId) || !Number.isFinite(c.time) || typeof c.name!=='string')) throw new ScoreDraftRevisionError();
    if (operation) {
      if (!isSafeStorageId(operation.id) || !Number.isSafeInteger(operation.revision) || !Number.isSafeInteger(operation.applied) ||
          !Array.isArray(operation.observations) || operation.observations.length!==operation.applied || operation.observations.some(o=>typeof o!=='string') || !Number.isSafeInteger(operation.total) || operation.total<1 || operation.applied<0 || operation.applied>operation.total) throw new ScoreDraftRevisionError();
      if (operation.step) {
        const {action,sectionId,cueId,beforeTempo} = operation.step;
        parseAgentAction(action);
        if (action.type==='set_tempo' ? !Number.isFinite(beforeTempo) :
          !['create_cue_point','rename_cue_point','delete_cue_point'].includes(action.type) || !isSafeStorageId(sectionId) || (action.type!=='create_cue_point' || cueId!==undefined) && !isLiveObjectId(cueId)) throw new ScoreDraftRevisionError();
      }
    }
  }
  for (const target of ledger.targets) {
    if (!isSafeStorageId(target.targetId) || target.sourceId!==undefined && !isSafeStorageId(target.sourceId) || (target.projection==='notes' ? target.groupId !== undefined : !target.sourceId || !target.groupId || target.projection!==undefined) ||
      target.retired!==undefined && (target.retired!==true || target.projection!=='notes') || (target.projection==='notes' ? !Number.isSafeInteger(target.laneIndex) || target.laneIndex < 0 : target.laneIndex !== undefined) || !target.partId || !Number.isFinite(target.projectBeat)) throw new ScoreDraftRevisionError();
    validateScoreLiveBaseline(target.baseline);
    if (target.projection === 'notes' && target.baseline.sources.some(row => row.originHash === undefined)) throw new ScoreDraftRevisionError();
  }
  for (const op of ledger.operations) {
    if (!isSafeStorageId(op.id) || !Number.isSafeInteger(op.revision) || !['pending','applied','partial','cancelled'].includes(op.status) ||
        typeof op.eventRecorded !== 'boolean' || !Array.isArray(op.changes) || !op.changes.length ||
        new Set(op.changes.map(change => change.targetId)).size !== op.changes.length) throw new ScoreDraftRevisionError();
    if (!/^[a-f0-9]{64}$/.test(op.digest) || op.changes.some(change => Object.hasOwn(change, 'sourceId') || !ledger.targets.some(target => target.targetId === change.targetId) ||
        !['unknown', 'unattempted', 'confirmed', 'unconfirmed'].includes(change.write) || change.result && !['candidate','baseline','external','unavailable'].includes(change.result))) throw new ScoreDraftRevisionError();
    if (op.status === 'pending') {
      if (op.eventRecorded || op.digest !== projectIntentDigest(op)) throw new ScoreDraftRevisionError();
      for (const change of op.changes) {
        const target = ledger.targets.find(t => t.targetId === change.targetId)!;
        if (!isDeepStrictEqual(target.baseline, change.before)) throw new ScoreDraftRevisionError();
        validateScoreLiveBaseline({ ...change.before, sources: change.after, snapshot: change.observed ?? change.before.snapshot });
        if (target.projection === 'notes' && change.after.some(row => row.originHash === undefined)) throw new ScoreDraftRevisionError();
      }
    } else if (op.changes.some(change => !Number.isSafeInteger(change.beforeRevision) || !Number.isSafeInteger(change.afterRevision) ||
        !change.result || !/^[a-f0-9]{64}$/.test(change.digest))) throw new ScoreDraftRevisionError();

  }
  const publication=ledger.publication;
  if(publication) {
    if (publication.mode !== undefined) validatePublicationMode(publication.mode);
    if (!isSafeStorageId(publication.id) || !Number.isSafeInteger(publication.revision) || !Number.isFinite(publication.projectBeat) || !isLiveObjectId(publication.songId) ||
      publication.sourceId!==undefined && !isSafeStorageId(publication.sourceId) || !Array.isArray(publication.parts) || !publication.parts.length ||
      new Set(publication.parts.map(p=>p.targetId)).size!==publication.parts.length ||
      new Set(publication.parts.map(p=>JSON.stringify([p.partId,p.laneIndex??0]))).size!==publication.parts.length || publication.digest!==scorePublicationDigest(publication)) throw new ScoreDraftRevisionError();
    if(publication.tempo && (!Number.isFinite(publication.tempo.before) || !Number.isFinite(publication.tempo.value))) throw new ScoreDraftRevisionError();
    const { scene, parts, projectKey } = publication;
    if (parts.some(part => part.existingArrangement !== undefined)) {
      if (projectKey !== undefined || scene !== undefined) throw new ScoreDraftRevisionError();
      validateArrangementPublication(parts);
    } else {
      if (typeof projectKey !== 'string' || !projectKey) throw new ScoreDraftRevisionError();
      if (scene !== undefined) validateScenePublication(scene, parts);
    }
    for (const part of parts) {
      if (!isSafeStorageId(part.targetId) || typeof part.partId !== 'string' || !part.partId || typeof part.name !== 'string' ||
          !(part.durationBeats > 0) || !Number.isFinite(part.durationBeats) || !Array.isArray(part.sources)) throw new ScoreDraftRevisionError();
      validateLiveScoreSources(part.sources);
      if (part.sources.some(row => row.originHash === undefined)) throw new ScoreDraftRevisionError();
      const notes = publishedClipNotes(part.sources);
      const { sessionSlot } = part;
      const existing = part.existingArrangement;
      if (part.sceneTrackId !== undefined || sessionSlot !== undefined || existing !== undefined) {
        if (!scene && (part.sceneTrackId !== undefined || sessionSlot !== undefined && parts.length !== 1) || publication.tempo !== undefined ||
            part.laneIndex !== undefined || part.trackStarted !== undefined || part.trackId !== undefined ||
            part.clipStarted !== undefined && part.clipStarted !== true ||
            part.clipId !== undefined && (!isLiveObjectId(part.clipId) || part.clipStarted !== true) ||
            part.createdSnapshot !== undefined && part.clipId === undefined) throw new ScoreDraftRevisionError();
        if (existing !== undefined) {
          const lane = existing.takeLane;
          validateAgentPlan({ message: 'Publish score part', actions: [{ type: 'create_midi_clip', startBeat: part.startBeat,
            ...(lane ? {laneIndex: lane.takeLaneIndex} : {}),
            requireEmpty: !existing.overwrite, name: part.name, durationBeats: part.durationBeats, notes }] });
        } else {
          const slotIndex = scene ? scene.index : sessionSlot?.slotIndex;
          const location = part.createdSnapshot?.location;
          if (part.startBeat !== undefined || sessionSlot !== undefined &&
              (!sessionSlot || !isLiveObjectId(sessionSlot.trackId) || !isLiveObjectId(sessionSlot.slotId)) ||
              part.createdSnapshot !== undefined && (location?.kind !== 'session' || location.slotIndex !== slotIndex)) throw new ScoreDraftRevisionError();
          validateAgentPlan({ message: 'Publish score part', actions: [{ type: 'create_session_midi_clip', slotIndex,
            requireEmpty: true, name: part.name, durationBeats: part.durationBeats, notes }] });
        }
      } else {
        if (!Number.isSafeInteger(part.laneIndex) || part.laneIndex! < 0 ||
            !Number.isFinite(part.startBeat) || part.startBeat < 0 || [part.trackId, part.clipId].some(id => id !== undefined && !isLiveObjectId(id)) ||
            part.clipId && (!part.trackId || !part.createdSnapshot)) throw new ScoreDraftRevisionError();
        parseAgentAction({ type: 'create_midi_clip', startBeat: part.startBeat, durationBeats: part.durationBeats, notes });
      }
    }
  }
  for (const receipt of ledger.publicationReceipts ?? []) {
    const { scene, targetIds } = receipt;
    if (!isSafeStorageId(receipt.id) || !Number.isSafeInteger(receipt.revision) ||
        !/^[a-f0-9]{64}$/.test(receipt.digest) || !['applied','partial','cancelled'].includes(receipt.status) ||
        typeof receipt.eventRecorded !== 'boolean' || !Array.isArray(targetIds) || targetIds.some(id => !isSafeStorageId(id))) throw new ScoreDraftRevisionError();
    if (scene !== undefined && (!scene || !Number.isSafeInteger(scene.index) || scene.index < 0 || scene.index > 4095 ||
        typeof scene.name !== 'string' || !Number.isSafeInteger(scene.partCount) || scene.partCount < 1 || scene.partCount < targetIds.length ||
        receipt.status === 'cancelled' || receipt.status === 'applied' && scene.partCount !== targetIds.length ||
        new Set(targetIds).size !== targetIds.length)) throw new ScoreDraftRevisionError();
  }
  if (ledger.lastPublication !== undefined) {
    validatePublicationMode(ledger.lastPublication);
    const receipt = ledger.publicationReceipts?.findLast(row => row.status === 'applied');
    if (!receipt?.targetIds.length || receipt.id !== ledger.lastPublication.receiptId) throw new ScoreDraftRevisionError();
    const targets = new Set(ledger.targets.filter(target => target.projection === 'notes').map(target => target.targetId));
    if (receipt.targetIds.some(id => !targets.has(id))) throw new ScoreDraftRevisionError();
  }
  return ledger;
}
async function read(directory: string, sessionId: string, draftId: string): Promise<ProjectClipLedger | undefined> {
  const path = key(sessionId, draftId);
  return await storedEntry(directory, path) ? validate(JSON.parse(await readStoredText(directory, path))) : undefined;
}
export function readProjectClipLedger(directory: string, sessionId: string, draftId: string, options: ScoreDraftMutation) {
  return withStorageTransaction(directory, tx => readProjectClipLedgerInTransaction(directory, sessionId, draftId, tx, options));
}
export async function readProjectClipLedgerInTransaction(directory: string, sessionId: string, draftId: string,
  transaction: StorageTransactionContext, options: ScoreDraftMutation): Promise<ProjectClipLedger | undefined> {
  await readScoreDraftInTransaction(transaction, directory, sessionId, draftId, options);
  return read(directory, sessionId, draftId);
}
export function withProjectClipLedger<T>(directory: string, sessionId: string, draftId: string, options: ScoreDraftMutation,
  inspect: (ledger: ProjectClipLedger, head: ScoreOwnerDocument, tx: StorageTransactionContext, persist: () => Promise<void>) => Promise<T>, createForSet = false) {
  return withStorageTransaction(directory, async tx => {
    const { document } = await readScoreDraftInTransaction(tx, directory, sessionId, draftId, options);
    const ledger = await read(directory, sessionId, draftId) ?? (createForSet ? {version:1 as const, targets:[],operations:[]} : undefined);
    if (!ledger) throw new ScoreDraftRevisionError();
    const persist = () => writeStoredBytes(directory, key(sessionId, draftId), Buffer.from(JSON.stringify(validate(ledger))), options.assertCurrent ? { assertCurrent: options.assertCurrent } : {});
    return inspect(ledger, document, tx, persist);
  });
}
export function sourcePartAddress(owner: ScoreOwnerDocument, sourceId: string | undefined, nativePartId: string): ScorePartAddress {
  return { ...trackBindingSource(owner, sourceId), nativePartId };
}
function trackBindingSource(owner: ScoreOwnerDocument, sourceId: string | undefined): { sourceId?: string } {
  return owner.version === 3 && sourceId && sourceId !== owner.sources[0]!.id ? { sourceId } : {};
}

export function readPartTrackBinding(ledger: ProjectClipLedger, address: ScorePartAddress) {
  const saved = ledger.partTrackBindings;
  return { projectKey: saved?.projectKey, row: saved?.parts.find(p => p.sourceId === address.sourceId && p.nativePartId === address.nativePartId) };
}

export function replacePartTrackBinding(ledger: ProjectClipLedger, address: ScorePartAddress, before: ReturnType<typeof readPartTrackBinding>,
  projectKey: string, track?: { trackId: string; trackLabel: string }) {
  const current = readPartTrackBinding(ledger, address);
  if (!isDeepStrictEqual(current, before)) throw new UiMessageError(uiMessage('The saved track changed. Read the track choices again.'));
  const parts = (ledger.partTrackBindings?.parts ?? []).filter(p => p !== current.row);
  if (track) {
    if (current.projectKey !== projectKey) for (const part of parts) delete part.trackId;
    parts.push({ ...address, ...track });
  }
  if (parts.length) ledger.partTrackBindings = { projectKey: track ? projectKey : current.projectKey!, parts };
  else delete ledger.partTrackBindings;
}

/** Explicit creation must also respect targets hidden by a part deletion or a project undo. */
export async function checkScorePartCreation(transaction: StorageTransactionContext, directory: string, sessionId: string, draftId: string,
  owner: ScoreOwnerDocument, sourceId: string | undefined, partIds: ReadonlySet<string>) {
  requireActiveStorageTransaction(transaction, directory);
  const ledger = await read(directory, sessionId, draftId);
  const nativeSource = owner.version === 3 ? sourceId : ledger?.leafSourceId;
  const occupied = () => new ScoreError('invalid-edit', 'This part ID is linked to a Live Clip. Choose a new part ID.');
  if (ledger) {
    const lanes = owner.version === 3 ? owner.occurrences.filter(item => item.sourceId === nativeSource).map(item => item.laneId ?? item.id)
      : nativeSource ? [initialSourceOccurrenceId(nativeSource)] : [];
    const prefixes = Array.from(new Set(lanes), lane => laneDisplayPrefix(lane));
    const matches = (targetSource: string | undefined, id: string) => targetSource === undefined
      ? prefixes.some(prefix => id.startsWith(prefix) && partIds.has(id.slice(prefix.length)))
      : targetSource === nativeSource && partIds.has(id);
    const publication = ledger.publication;
    if (ledger.targets.some(target => !target.retired && matches(target.sourceId, target.partId)) ||
      publication?.parts.some(part => matches(publication.sourceId, part.partId))) throw occupied();
  }
  if (owner.version !== 3 && !ledger?.leafSourceId) {
    const leaf = await readScoreLiveRecordInDraft(transaction, directory, sessionId, draftId);
    if (leaf && partIds.has(leaf.targetPartId)) throw occupied();
  }
  return ledger;
}

export async function preparePartTrackCleanup(transaction: StorageTransactionContext, directory: string, sessionId: string, draftId: string,
  owner: ScoreOwnerDocument, sourceId: string | undefined, partIds: ReadonlySet<string>) {
  const ledger = await checkScorePartCreation(transaction, directory, sessionId, draftId, owner, sourceId, partIds);
  if (!ledger?.partTrackBindings) return;
  const bindingSource = trackBindingSource(owner, sourceId).sourceId;
  const reused = (p: ScorePartTrackBinding) => p.sourceId === bindingSource && partIds.has(p.nativePartId);
  if (!ledger.partTrackBindings.parts.some(reused)) return;
  ledger.partTrackBindings.parts = ledger.partTrackBindings.parts.filter(p => !reused(p));
  if (!ledger.partTrackBindings.parts.length) delete ledger.partTrackBindings;
  return { key: key(sessionId, draftId), bytes: Buffer.from(JSON.stringify(validate(ledger))),
    matches: (stored: ProjectClipLedger | undefined) => !stored?.partTrackBindings?.parts.some(reused) };
}

export async function prepareProjectClipRefresh(transaction: StorageTransactionContext, directory: string, sessionId: string, draftId: string, targetId: string, before: ScoreLiveBaseline, baseline: ScoreLiveBaseline, expectedTargets?: ProjectClipTarget[]) {
  requireActiveStorageTransaction(transaction,directory);
  const ledger = await read(directory, sessionId, draftId);
  const target = ledger?.targets.find(t=>t.targetId===targetId);
  if (!ledger || !target || target.retired || ledger.set?.operation || unresolvedProjectOperation(ledger) || scorePublicationPending(ledger) ||
      expectedTargets && !isDeepStrictEqual(ledger.targets,expectedTargets) || !isDeepStrictEqual(target.baseline,before)) throw new ScoreDraftRevisionError();
  target.baseline = baseline;
  return {key:key(sessionId,draftId),bytes:Buffer.from(JSON.stringify(validate(ledger)))};
}
export function projectFrontExtension(targets: readonly Pick<ProjectClipTarget, 'projectBeat'>[]): number {
  return targets.reduce((shift, target) => Math.max(shift, -target.projectBeat), 0);
}
/** Existing occurrences move by shift when a new captured source extends the project's front. */
export function capturedClipPlacement(targets: readonly Pick<ProjectClipTarget, 'projectBeat' | 'baseline'>[], snapshot: ScoreClipSnapshot, projectKey: string, projectBeat?: number) {
  const previousShift = clipNumberFraction(projectFrontExtension(targets));
  const anchor = targets.find(target => target.baseline.projectKey === projectKey && target.baseline.snapshot.location.kind !== 'session');
  let sourceBeat = previousShift.neg();
  if (projectBeat !== undefined) sourceBeat = clipNumberFraction(projectBeat).sub(previousShift);
  else if (anchor && snapshot.location.kind !== 'session') {
    const distance = clipNumberFraction(snapshot.startTime).sub(clipNumberFraction(anchor.baseline.snapshot.startTime));
    sourceBeat = clipNumberFraction(anchor.projectBeat).add(distance);
  }
  const at = sourceBeat.add(previousShift);
  return { sourceBeat: clipFractionNumber(sourceBeat), at: Math.max(0, clipFractionNumber(at)), shift: Math.max(0, -clipFractionNumber(at)) };
}
/** Prepare the companion row under the same storage lock as the owner document. */
export async function prepareProjectClipCapture(transaction: StorageTransactionContext, directory: string, sessionId: string, draftId: string, previous: ScoreOwnerDocument,
  project: ScoreProjectV3, capture?: { baseline: ScoreLiveBaseline; targetGroupId: string; targetPartId: string; projectBeat?: number }, imported?: {songId:string; cues:ScoreCueBinding[]}) {
  requireActiveStorageTransaction(transaction, directory);
  if (previous.version === 3 && !capture && !imported) return;
  const ledger: ProjectClipLedger = await read(directory, sessionId, draftId) ?? { version: 1, targets: [], operations: [] };
  if (unresolvedProjectOperation(ledger) || scorePublicationPending(ledger)) throw new ScoreDraftRevisionError();
  if (previous.version !== 3 && ledger.leafSourceId && project.sources[0]!.id !== ledger.leafSourceId) throw new ScoreDraftRevisionError();
  if (previous.version !== 3 && !ledger.leafSourceId) {
    const leaf = await readScoreLiveRecordInDraft(transaction, directory, sessionId, draftId);
    if (leaf) {
      if (leaf.pending || leaf.receipts.some(item => !item.eventRecorded)) throw new ScoreDraftRevisionError();
      const sourceId = project.sources[0]!.id;
      ledger.leafSourceId = sourceId;
      ledger.targets.push({ targetId: sourceId, sourceId, groupId: leaf.targetGroupId, partId: leaf.targetPartId, baseline: leaf.baseline, projectBeat: 0 });
    }
    if(ledger.targets.some(t=>t.sourceId===project.sources[0]!.id)) ledger.leafSourceId=project.sources[0]!.id;
  }
  if (capture) {
    const added = project.sources.at(-1)!;
    const active = activeProjectClipTargets(project,ledger);
    if (active.some(target => target.baseline.projectKey === capture.baseline.projectKey && isDeepStrictEqual(target.baseline.identity, capture.baseline.identity))) throw new UiMessageError(uiMessage('This Clip is already a source in this score.'));
    const { sourceBeat } = capturedClipPlacement(active, capture.baseline.snapshot, capture.baseline.projectKey, capture.projectBeat);
    if (!isDeepStrictEqual(await projectLinkedClip(added.document, capture.targetGroupId, capture.targetPartId), capture.baseline.sources)) throw new ScoreDraftRevisionError();
    ledger.targets.push({ targetId: added.id, sourceId: added.id, groupId: capture.targetGroupId, partId: capture.targetPartId,
      baseline: { ...capture.baseline, documentRevision: project.revision }, projectBeat: sourceBeat });
  }
  if (imported) {
    ledger.set ??= {songId:imported.songId,cues:[]};
    if (ledger.set.songId!==imported.songId || ledger.set.operation) throw new ScoreDraftRevisionError();
    const ids = new Set(project.sections?.map(s=>s.id));
    for (const cue of imported.cues.filter(c=>ids.has(c.sectionId))) {
      const bound=ledger.set.cues.find(c=>c.sectionId===cue.sectionId);
      if (bound && bound.cueId!==cue.cueId) throw new ScoreDraftRevisionError();
      if (bound) Object.assign(bound,cue); else ledger.set.cues.push(cue);
    }
  }
  if (!ledger.targets.length) return;
  return { key: key(sessionId, draftId), bytes: Buffer.from(JSON.stringify(validate(ledger))) };
}
