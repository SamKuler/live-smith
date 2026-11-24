import type { AgentAction } from '../agent/action-schema.js';
import { parseAgentAction } from '../agent/action-schema.js';
import { sourcesFromScoreClipReadback } from '../live/score-edit.js';
import { uiMessage, UiMessageError } from '../i18n/ui-message.js';
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { isDeepStrictEqual } from 'node:util';
import { isSafeStorageId, requireSafeStorageId } from './id.js';
import { readScoreDraftInTransaction, SCORE_DRAFT_ROOT, ScoreDraftRevisionError, type ScoreDraftMutation } from './score-drafts.js';
import { readScoreLiveRecordInDraft, validateScoreLiveRecord, type ScoreLiveBaseline } from './score-live.js';
import { requireActiveStorageTransaction, withStorageTransaction, type StorageTransactionContext } from './persistence.js';
import { readStoredText, storedEntry, writeStoredBytes } from './sqlite.js';
import { clipNumberFraction, clipFractionNumber } from '../score/clip-time.js';
import { resolveLinkedPart, projectLinkedClip } from '../score/linked-clip-projection.js';
import type { ScoreOwnerDocument, ScoreProjectV3 } from '../score/project.js';
import type { ClipScoreSource } from '../score/types.js';
import type { ScoreClipSnapshot } from '../live/score-binding.js';

export interface ProjectClipTarget {
  sourceId: string;
  groupId: string;
  partId: string;
  baseline: ScoreLiveBaseline;
  /** Coordinate before extending the project's front for earlier captured sources. */
  projectBeat: number;
}
export interface ProjectClipChange {
  sourceId: string;
  before: ScoreLiveBaseline;
  after: ClipScoreSource[];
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
  changes: { sourceId: string; write: ProjectClipChange['write']; result: NonNullable<ProjectClipChange['result']>;
    beforeRevision: number; afterRevision: number; digest: string }[];
}
type ProjectClipOperation = ProjectClipIntent | ProjectClipReceipt;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function projectIntentDigest(operation: Pick<ProjectClipIntent, 'id' | 'revision' | 'changes'>) {
  return digest([operation.id, operation.revision, operation.changes.map(change => [change.sourceId, change.before, change.after])]);
}
/** Publish the advanced baselines and compact receipts together before recording the Session event. */
export function finishProjectClipIntent(ledger: ProjectClipLedger, intent: ProjectClipIntent, cancel = false): ProjectClipOperation {
  if (!cancel && intent.changes.some(change => change.result !== 'candidate' && change.result !== 'baseline')) return intent;
  let applied = 0;
  const changes = intent.changes.map(change => {
    const target = ledger.targets.find(item => item.sourceId === change.sourceId)!;
    const beforeRevision = change.before.sourceRevision;
    if (!cancel && change.result === 'candidate') {
      applied++;
      target.baseline = { ...change.before, snapshot: change.observed!, sources: sourcesFromScoreClipReadback(change.after, change.observed!), sourceRevision: beforeRevision + 1, documentRevision: intent.revision };
    }
    return { sourceId: change.sourceId, write: change.write, result: change.result!, beforeRevision, afterRevision: target.baseline.sourceRevision, digest: digest(change) };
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
export interface ProjectClipLedger {
  set?: ScoreSetLedger;
  leafSourceId?: string;
  version: 1;
  targets: ProjectClipTarget[];
  operations: ProjectClipOperation[];
}
export const unresolvedProjectOperation = (ledger: ProjectClipLedger) => ledger.operations.find(op => op.status === 'pending' || !op.eventRecorded);
function key(sessionId: string, draftId: string) {
  return SCORE_DRAFT_ROOT + '/' + requireSafeStorageId(sessionId, 'Session ID') + '/live-project/' + requireSafeStorageId(draftId, 'Draft ID') + '.json';
}
function validate(ledger: ProjectClipLedger) {
  if (ledger.version !== 1 || !Array.isArray(ledger.targets) || !Array.isArray(ledger.operations) ||
      new Set(ledger.targets.map(item => item.sourceId)).size !== ledger.targets.length) throw new ScoreDraftRevisionError();
  if (ledger.leafSourceId !== undefined && (!isSafeStorageId(ledger.leafSourceId) || !ledger.targets.some(t => t.sourceId === ledger.leafSourceId))) throw new ScoreDraftRevisionError();
  if (ledger.set) {
    const {songId,cues,operation} = ledger.set;
    if (!/^\d+$/.test(songId) || !Array.isArray(cues) || new Set(cues.map(c=>c.cueId)).size!==cues.length ||
        new Set(cues.map(c=>c.sectionId)).size!==cues.length || cues.some(c=>!isSafeStorageId(c.sectionId) || !/^\d+$/.test(c.cueId) || !Number.isFinite(c.time) || typeof c.name!=='string')) throw new ScoreDraftRevisionError();
    if (operation) {
      if (!isSafeStorageId(operation.id) || !Number.isSafeInteger(operation.revision) || !Number.isSafeInteger(operation.applied) ||
          !Array.isArray(operation.observations) || operation.observations.length!==operation.applied || operation.observations.some(o=>typeof o!=='string') || !Number.isSafeInteger(operation.total) || operation.total<1 || operation.applied<0 || operation.applied>operation.total) throw new ScoreDraftRevisionError();
      if (operation.step) {
        const {action,sectionId,cueId,beforeTempo} = operation.step;
        parseAgentAction(action);
        if (action.type==='set_tempo' ? !Number.isFinite(beforeTempo) :
          !['create_cue_point','rename_cue_point','delete_cue_point'].includes(action.type) || !isSafeStorageId(sectionId) || (action.type!=='create_cue_point' || cueId!==undefined) && !/^\d+$/.test(cueId ?? '')) throw new ScoreDraftRevisionError();
      }
    }
  }
  for (const target of ledger.targets) {
    if (!isSafeStorageId(target.sourceId) || !target.groupId || !target.partId || !Number.isFinite(target.projectBeat)) throw new ScoreDraftRevisionError();
    validateScoreLiveRecord({ version: 1, baseline: target.baseline, receipts: [] });
  }
  for (const op of ledger.operations) {
    if (!isSafeStorageId(op.id) || !Number.isSafeInteger(op.revision) || !['pending','applied','partial','cancelled'].includes(op.status) ||
        typeof op.eventRecorded !== 'boolean' || !Array.isArray(op.changes) || !op.changes.length ||
        new Set(op.changes.map(change => change.sourceId)).size !== op.changes.length) throw new ScoreDraftRevisionError();
    if (!/^[a-f0-9]{64}$/.test(op.digest) || op.changes.some(change => !ledger.targets.some(target => target.sourceId === change.sourceId) ||
        !['unknown', 'unattempted', 'confirmed', 'unconfirmed'].includes(change.write) || change.result && !['candidate','baseline','external','unavailable'].includes(change.result))) throw new ScoreDraftRevisionError();
    if (op.status === 'pending') {
      if (op.eventRecorded || op.digest !== projectIntentDigest(op)) throw new ScoreDraftRevisionError();
      for (const change of op.changes) {
        const target = ledger.targets.find(t => t.sourceId === change.sourceId)!;
        if (!isDeepStrictEqual(target.baseline, change.before)) throw new ScoreDraftRevisionError();
        validateScoreLiveRecord({ version: 1, baseline: { ...change.before, sources: change.after, snapshot: change.observed ?? change.before.snapshot }, receipts: [] });
      }
    } else if (op.changes.some(change => !Number.isSafeInteger(change.beforeRevision) || !Number.isSafeInteger(change.afterRevision) ||
        !change.result || !/^[a-f0-9]{64}$/.test(change.digest))) throw new ScoreDraftRevisionError();

  }
  return ledger;
}
async function read(directory: string, sessionId: string, draftId: string): Promise<ProjectClipLedger | undefined> {
  const path = key(sessionId, draftId);
  return await storedEntry(directory, path) ? validate(JSON.parse(await readStoredText(directory, path))) : undefined;
}
export function readProjectClipLedger(directory: string, sessionId: string, draftId: string, options: ScoreDraftMutation) {
  return withStorageTransaction(directory, async tx => {
    await readScoreDraftInTransaction(tx, directory, sessionId, draftId, options);
    return read(directory, sessionId, draftId);
  });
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
export async function prepareProjectClipRefresh(transaction: StorageTransactionContext, directory: string, sessionId: string, draftId: string, sourceId: string, before: ScoreLiveBaseline, baseline: ScoreLiveBaseline) {
  requireActiveStorageTransaction(transaction,directory);
  const ledger = await read(directory, sessionId, draftId);
  const target = ledger?.targets.find(t=>t.sourceId===sourceId);
  if (!ledger || !target || unresolvedProjectOperation(ledger) || !isDeepStrictEqual(target.baseline,before)) throw new ScoreDraftRevisionError();
  target.baseline = baseline;
  return {key:key(sessionId,draftId),bytes:Buffer.from(JSON.stringify(validate(ledger)))};
}
export function projectFrontExtension(targets: readonly Pick<ProjectClipTarget, 'projectBeat'>[]): number {
  return targets.reduce((shift, target) => Math.max(shift, -target.projectBeat), 0);
}
/** Existing occurrences move by shift when a new captured source extends the project's front. */
export function capturedClipPlacement(targets: readonly Pick<ProjectClipTarget, 'projectBeat' | 'baseline'>[], snapshot: ScoreClipSnapshot, projectBeat?: number) {
  const previousShift = clipNumberFraction(projectFrontExtension(targets));
  const anchor = targets.find(target => target.baseline.snapshot.location.kind !== 'session');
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
  if (unresolvedProjectOperation(ledger)) throw new ScoreDraftRevisionError();
  if (previous.version !== 3 && ledger.leafSourceId && project.sources[0]!.id !== ledger.leafSourceId) throw new ScoreDraftRevisionError();
  if (previous.version !== 3 && !ledger.leafSourceId) {
    const legacy = await readScoreLiveRecordInDraft(transaction, directory, sessionId, draftId);
    if (legacy) {
      if (legacy.pending || legacy.receipts.some(item => !item.eventRecorded)) throw new ScoreDraftRevisionError();
      const groupId = legacy.targetGroupId ?? 'legacy-clip';
      ledger.leafSourceId = project.sources[0]!.id;
      ledger.targets.push({ sourceId: ledger.leafSourceId, groupId, partId: resolveLinkedPart(previous, groupId, legacy.targetPartId), baseline: legacy.baseline, projectBeat: 0 });
    }
  }
  if (capture) {
    const added = project.sources.at(-1)!;
    const active = ledger.targets.filter(t => project.sources.some(s => s.id === t.sourceId));
    if (active.some(target => isDeepStrictEqual(target.baseline.identity, capture.baseline.identity))) throw new UiMessageError(uiMessage('This Clip is already a source in this score.'));
    const { sourceBeat } = capturedClipPlacement(active, capture.baseline.snapshot, capture.projectBeat);
    if (!isDeepStrictEqual(await projectLinkedClip(added.document, capture.targetGroupId, capture.targetPartId), capture.baseline.sources)) throw new ScoreDraftRevisionError();
    ledger.targets.push({ sourceId: added.id, groupId: capture.targetGroupId, partId: capture.targetPartId,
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
