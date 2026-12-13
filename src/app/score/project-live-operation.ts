import { isDeepStrictEqual } from 'node:util';
import type { ExtensionContext } from '@ableton-extensions/sdk';
import { MAX_AGENT_PLAN_ACTIONS, validateAgentPlan } from '../../agent/actions.js';
import { assertEditScopesAllow } from '../../agent/edit-scopes.js';
import type { AgentPlanBindings } from '../../live/action-bindings.js';
import { requiredEditScopesForAction, requiredEditScopesForPlan } from '../../live/action-permissions.js';
import type { LiveInteractionContext } from '../../live/context.js';
import { readBoundScoreClip, type ScoreClipBinding } from '../../live/score-binding.js';
import { deriveScoreClipEditAction, executeScoreClipEdit, scoreClipSnapshotMatches, ScoreClipEditError, type ScoreClipEditContext } from '../../live/score-edit.js';
import { projectLiveTarget, liveTargetAvailable } from './live-target.js';
import type { StorageTransactionContext } from '../../storage/persistence.js';
import type { ScoreOwnerDocument } from '../../score/project.js';
import { createStorageId } from '../../storage/id.js';
import { ScoreDraftRevisionError } from '../../storage/score-drafts.js';
import { activeProjectClipTargets, finishProjectClipIntent, projectIntentDigest, scorePublicationPending, readProjectClipLedger, unresolvedProjectOperation, withProjectClipLedger, type ProjectClipLedger, type ProjectClipIntent, type ProjectClipReceipt } from '../../storage/score-live-project.js';
import { appendSessionEvent, loadSessionRecoveryEvents } from '../../storage/events.js';
import type { AgentSession } from '../../storage/sessions.js';
import { createToolScope } from '../tools/tool-scope.js';
import { preflightAgentPlan } from '../agent-request.js';
import type { LiveMutationQueue } from '../live-mutation-queue.js';

type Api = ExtensionContext<'1.0.0'>;
type Owner = { storageDirectory: string; sessionId: string; projectKey: string; draftId: string };
export type ProjectBindings = ReadonlyMap<string, ScoreClipBinding>;

export async function prepareProjectClipPlan(context: Api, projectKey: string, document: ScoreOwnerDocument, ledger: ProjectClipLedger, bindings: ProjectBindings, assertCurrent: () => void, signal?: AbortSignal) {
  if (unresolvedProjectOperation(ledger) || scorePublicationPending(ledger)) throw new ScoreDraftRevisionError();
  const entries = new Map<string, ScoreClipEditContext>();
  const changedClips = new Set<bigint>();
  const actions = [];
  const activeTargets=activeProjectClipTargets(document,ledger).filter(target => target.baseline.projectKey === projectKey);
  for (const target of activeTargets) {
    if(!liveTargetAvailable(document,target,ledger.leafSourceId)) continue;
    const targetId=target.targetId;
    const binding = bindings.get(targetId);
    if (!binding) throw new ScoreClipEditError('binding-unavailable');
    const before = target.baseline;
    const availableLanes = new Set(activeTargets.flatMap(item =>
      item.projection === 'notes' && item.sourceId === target.sourceId && item.partId === target.partId ? [item.laneIndex] : []));
    const candidateSources = await projectLiveTarget(document, target, ledger.leafSourceId, signal,availableLanes);
    assertCurrent();
    const observed = readBoundScoreClip(context, binding);
    if (!scoreClipSnapshotMatches(observed, before.snapshot, before.sources)) throw new ScoreClipEditError('source-conflict', false, observed);
    const action = deriveScoreClipEditAction(targetId, before.sourceRevision, before.sources, candidateSources);
    if (action.changes.length) {
      // Keep the plan binder's one-edit-per-Clip rule across plan boundaries.
      const id = binding.clip.handle.id;
      if (changedClips.has(id)) throw new ScoreClipEditError('binding-unavailable');
      changedClips.add(id);
      actions.push(action);
    }
    entries.set(targetId, { binding, baseline: before.snapshot, sources: before.sources, candidateSources, sourceRevision: before.sourceRevision, assertCurrent });
  }
  if (!entries.size) throw new ScoreClipEditError('binding-unavailable');
  const stages = [];
  for (let offset = 0; offset < actions.length; offset += MAX_AGENT_PLAN_ACTIONS) {
    const edits = actions.slice(offset, offset + MAX_AGENT_PLAN_ACTIONS);
    stages.push({offset, edits, plan: validateAgentPlan({message: 'Edit linked score', actions: edits})});
  }
  return { actions, stages, resolver: (id: string) => entries.get(id),
    assertBaselines() {
      assertCurrent();
      for (const entry of entries.values()) {
        const observed = readBoundScoreClip(context, entry.binding);
        if (!scoreClipSnapshotMatches(observed, entry.baseline, entry.sources)) throw new ScoreClipEditError('source-conflict', false, observed);
      }
    },
  };
}

function observe(context: Api, bindings: ProjectBindings, operation: ProjectClipIntent) {
  for (const change of operation.changes) {
    try {
      const binding = bindings.get(change.targetId);
      if (!binding) throw new ScoreClipEditError('binding-unavailable');
      const snapshot = readBoundScoreClip(context, binding);
      change.observed = snapshot;
      change.result = scoreClipSnapshotMatches(snapshot, change.before.snapshot, change.after) ? 'candidate'
        : scoreClipSnapshotMatches(snapshot, change.before.snapshot, change.before.sources) ? 'baseline' : 'external';
    } catch { change.result = 'unavailable'; delete change.observed; }
  }
}
async function recordEvent(owner: Owner, operation: ProjectClipReceipt) {
  const { storageDirectory: dir, sessionId, projectKey, draftId } = owner;
  const events = await loadSessionRecoveryEvents(dir, sessionId);
  if (!events.some(event => event.kind === 'apply_result' && event.applyOperation?.id === operation.id)) {
    await appendSessionEvent(dir, sessionId, { kind: 'apply_result', content: 'Linked score operation checked in Live.',
      applyOperation: { id: operation.id, status: operation.status } });
  }
  await withProjectClipLedger(dir, sessionId, draftId, { projectKey }, async (ledger, _head, _tx, persist) => {
    const current = ledger.operations.find(item => item.id === operation.id);
    if (current?.status !== operation.status || current.digest !== operation.digest) throw new ScoreDraftRevisionError();
    current.eventRecorded = true; await persist();
  });
}
export async function recheckProjectClipOperation(owner: Owner, context: Api, bindings: ProjectBindings, assertCurrent: () => void) {
  const { storageDirectory: dir, sessionId, projectKey, draftId } = owner;
  const operation = await withProjectClipLedger(dir, sessionId, draftId, { projectKey, assertCurrent }, async (ledger, _head, _tx, persist) => {
    const op = unresolvedProjectOperation(ledger);
    if (op?.status !== 'pending') return op;
    assertCurrent();
    if (op.changes.some(change => change.before.projectKey !== projectKey)) throw new ScoreClipEditError('binding-unavailable');
    observe(context, bindings, op);
    const result = finishProjectClipIntent(ledger, op); await persist(); return result;
  });
  if (operation?.status === 'pending') throw new ScoreClipEditError('source-conflict');
  if (operation) await recordEvent(owner, operation);
}

export async function applyProjectClipGesture(owner: Owner, input: { context: Api; interaction: LiveInteractionContext; mutationQueue: LiveMutationQueue },
  document: ScoreOwnerDocument, bindings: ProjectBindings, session: AgentSession, job: { controller: AbortController; started: boolean; uncertain: boolean },
  assertCurrent: () => void, ownsHead: (head: ScoreOwnerDocument, tx: StorageTransactionContext) => Promise<boolean> | boolean) {
  const { storageDirectory: dir, sessionId, projectKey, draftId } = owner, { context } = input;
  const signal = job.controller.signal, options = { projectKey, signal, assertCurrent };
  const saved = await readProjectClipLedger(dir, sessionId, draftId, options);
  if (!saved) throw new ScoreDraftRevisionError();
  const batch = await prepareProjectClipPlan(context, projectKey, document, saved, bindings, assertCurrent, signal);
  async function check(head: ScoreOwnerDocument, ledger: ProjectClipLedger, tx: StorageTransactionContext) {
    if (head.revision === document.revision ? !isDeepStrictEqual(head, document) : head.revision < document.revision || !await ownsHead(head, tx)) throw new ScoreDraftRevisionError();
    if (!isDeepStrictEqual(ledger.targets, saved!.targets)) throw new ScoreDraftRevisionError();
  }
  if (!batch.stages.length) {
    await withProjectClipLedger(dir, sessionId, draftId, options, async (ledger, head, tx) => {
      await check(head, ledger, tx); if (unresolvedProjectOperation(ledger) || scorePublicationPending(ledger)) throw new ScoreDraftRevisionError(); batch.assertBaselines();
    }); return;
  }
  const scope = createToolScope({ storageDirectory: dir, projectKey, session, signal }); scope.subscribe();
  try {
    const guards: Awaited<ReturnType<typeof preflightAgentPlan>>[] = [];
    for (const {plan} of batch.stages) {
      guards.push(await preflightAgentPlan(context, input.interaction, plan, signal, undefined, undefined, {
        refresh: async () => { assertCurrent(); await scope.readEditScopes(); },
        assert: (plan, bindings) => assertEditScopesAllow(requiredEditScopesForPlan(context, plan, bindings), scope.currentEditScopes()),
      }, undefined, batch.resolver));
    }
    return await input.mutationQueue.run(signal, async () => {
      const stages: (typeof batch.stages[number] & {locked: AgentPlanBindings})[] = [];
      for (const [i, guard] of guards.entries()) stages.push({...batch.stages[i]!, locked: await guard()});
      const request = { id: createStorageId('score-apply'), revision: document.revision,
        changes: batch.actions.map(action => ({ targetId: action.bindingId, write: 'unknown' as const, before: saved.targets.find(t => t.targetId === action.bindingId)!.baseline,
          after: [...batch.resolver(action.bindingId)!.candidateSources] })) };
      const operation: ProjectClipIntent = { ...request, digest: projectIntentDigest(request), status: 'pending', eventRecorded: false };
      await withProjectClipLedger(dir, sessionId, draftId, options, async (ledger, head, tx, persist) => {
        await check(head, ledger, tx); if (unresolvedProjectOperation(ledger) || scorePublicationPending(ledger)) throw new ScoreDraftRevisionError();
        batch.assertBaselines(); ledger.operations.push(operation); job.uncertain = true; await persist();
      });
      await appendSessionEvent(dir, sessionId, { kind: 'apply_requested', content: 'Sync score notes to Live.', applyOperation: { id: operation.id, status: 'proposed' } });
      let failure: unknown;
      const result = await withProjectClipLedger(dir, sessionId, draftId, { projectKey }, async (ledger, head, tx, persist) => {
        const op = unresolvedProjectOperation(ledger);
        if (op?.status !== 'pending' || op.digest !== operation.digest || op.id !== operation.id) throw new ScoreDraftRevisionError();
        // The reservation precedes host execution. Only this execution frame can attest
        // which setters were reached when its observations commit.
        for (const change of op.changes) change.write = 'unattempted';
        try {
          await check(head, ledger, tx); await scope.readEditScopes(tx); batch.assertBaselines();
          for (const {plan, locked} of stages)
            assertEditScopesAllow(requiredEditScopesForPlan(context, plan, locked), scope.currentEditScopes());
          context.withinTransaction(() => {
            for (const {offset, edits, locked} of stages) for (const [index, action] of edits.entries()) {
              const change = op.changes[offset + index]!;
              try {
                const result = executeScoreClipEdit(context, action, locked.actionObjects.get(index)?.scoreEdit, signal, () => {
                  assertCurrent(); assertEditScopesAllow(requiredEditScopesForAction(context, action, index, locked), scope.currentEditScopes());
                });
                job.started = true;
                change.write = 'confirmed'; change.setterSnapshot = result.snapshot;
              } catch (reason) {
                if (reason instanceof ScoreClipEditError && reason.writeAttempted) {
                  job.started = true; change.write = 'unconfirmed';
                  if (reason.observed) change.setterSnapshot = reason.observed;
                }
                throw reason;
              }
            }
          });
        } catch (reason) {
          failure = reason;
        }
        // A throw can occur on either side of a setter. Record the entire observed batch,
        // including untouched targets, before releasing the mutation queue.
        observe(context, bindings, op);
        const outcome = failure && job.started ? op : finishProjectClipIntent(ledger, op, !!failure);
        await persist(); return outcome;
      });
      if (result.status !== 'pending') { await recordEvent(owner, result); job.uncertain = false; }
      if (failure) throw failure;
      if (result.status === 'pending') throw new ScoreClipEditError('readback-mismatch', true);
      return result;
    });
  } finally { scope.close(); }
}
