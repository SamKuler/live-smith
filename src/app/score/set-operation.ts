import { isDeepStrictEqual } from 'node:util';
import type { ExtensionContext } from '@ableton-extensions/sdk';
import { MAX_AGENT_PLAN_ACTIONS, requiresExplicitConfirmation, validateAgentPlan, type AgentPlan } from '../../agent/actions.js';
import { assertEditScopesAllow } from '../../agent/edit-scopes.js';
import { uiMessage, UiMessageError } from '../../i18n/ui-message.js';
import { bindAgentPlanTargets } from '../../live/action-bindings.js';
import { requiredEditScopesForAction, requiredEditScopesForPlan } from '../../live/action-permissions.js';
import type { LiveInteractionContext } from '../../live/context.js';
import { executeAgentPlanWithProgress } from '../../live/executor.js';
import type { ScoreOwnerDocument } from '../../score/project.js';
import { clipFractionNumber, clipRational } from '../../score/clip-time.js';
import { throwIfAborted } from '../../runtime/host.js';
import { appendSessionEvent, loadSessionRecoveryEvents } from '../../storage/events.js';
import { createStorageId } from '../../storage/id.js';
import { ScoreDraftRevisionError } from '../../storage/score-drafts.js';
import { unresolvedProjectOperation, scorePublicationPending, withProjectClipLedger, type ScoreSetLedger, type ScoreSetStep, type ScoreSetOperation } from '../../storage/score-live-project.js';
import type { AgentSession } from '../../storage/sessions.js';
import { listSessionsInTransaction } from '../../storage/sessions.js';
import { preflightAgentPlan } from '../agent-request.js';
import type { LiveMutationQueue } from '../live-mutation-queue.js';
import { createToolScope } from '../tools/tool-scope.js';
import { decidePlanApproval } from '../tools/tool-approvals.js';

type Api = ExtensionContext<'1.0.0'>;
type Owner = { storageDirectory: string; projectKey: string; sessionId: string; draftId: string };
type Request = { kind: 'tempo'; bpm: number } | { kind: 'locators'; origin: string };
type Host = { context: Api; interaction: LiveInteractionContext; mutationQueue: LiveMutationQueue };
const drift = () => new UiMessageError(uiMessage('The Live Set or its locators changed. Check the current values before syncing.'));
const unresolved = () => new UiMessageError(uiMessage('Check the previous Live score operation before syncing again.'));
const cuesOf = (context: Api) => context.application.song.cuePoints.map(c => ({ cueId: String(c.handle.id), time: c.time, name: c.name }));
const occupied = (time: number, other: number) => Math.abs(time - other) < 0.0001;
const sameTempo = (a: number, b: number) => Math.abs(a - b) < 0.0001;

function propose(context: Api, request: Request, document: ScoreOwnerDocument, set: ScoreSetLedger | undefined): ScoreSetStep[] {
  if (request.kind === 'tempo') {
    const beforeTempo = context.application.song.tempo;
    if (!Number.isFinite(beforeTempo)) throw drift();
    const action = { type: 'set_tempo' as const, tempo: request.bpm };
    validateAgentPlan({ message: 'Set tempo', actions: [action] });
    return sameTempo(beforeTempo, request.bpm) ? [] : [{ action, beforeTempo }];
  }
  if (document.version !== 3) throw drift();
  const cues = cuesOf(context), bindings = set?.cues ?? [], sections = document.sections ?? [];
  const desired = new Map(sections.map(section => [section.id, { name: section.text, time: clipFractionNumber(clipRational(request.origin).add(section.at)) }]));
  const deletes: ScoreSetStep[] = [], renames: ScoreSetStep[] = [], creates: ScoreSetStep[] = [];
  for (const bound of bindings) {
    const cue = cues.find(c => c.cueId === bound.cueId);
    if (!cue || cue.name !== bound.name || cue.time !== bound.time) throw drift();
    const next = desired.get(bound.sectionId);
    if (!next || next.time !== cue.time) deletes.push({ sectionId: bound.sectionId, cueId: cue.cueId, action: { type: 'delete_cue_point', timeBeat: cue.time, cueName: cue.name } });
    else if (next.name !== cue.name) renames.push({ sectionId: bound.sectionId, cueId: cue.cueId, action: { type: 'rename_cue_point', timeBeat: cue.time, cueName: cue.name, newName: next.name } });
  }
  const kept = cues.filter(c => !deletes.some(d => d.cueId === c.cueId)).map(c => c.time);
  for (const [sectionId, next] of desired) {
    if (bindings.some(c => c.sectionId === sectionId && c.time === next.time)) continue;
    if (kept.some(time => occupied(time, next.time))) throw drift();
    kept.push(next.time);
    creates.push({ sectionId, action: { type: 'create_cue_point', timeBeat: next.time, name: next.name } });
  }
  return [...deletes, ...renames, ...creates];
}

/** Resolve only an SDK-returned create handle. An occupied beat alone cannot identify the creator. */
function settleStep(context: Api, set: ScoreSetLedger): boolean {
  const op = set.operation!, step = op.step;
  if (!step) return true;
  const { action, sectionId, cueId } = step;
  let observation: string | undefined;
  if (action.type === 'set_tempo') {
    const current = context.application.song.tempo;
    if (sameTempo(current, action.tempo)) observation = `Set tempo ${current} BPM.`;
    else if (!sameTempo(current, step.beforeTempo!)) return false;
  } else {
    const cues = cuesOf(context), current = cues.find(c => c.cueId === cueId);
    if (action.type === 'create_cue_point') {
      if (!current) {
        if (cues.some(c => occupied(c.time, action.timeBeat))) return false;
      } else {
        if (current.time !== action.timeBeat) return false;
        set.cues.push({ ...current, sectionId: sectionId! });
        if (current.name !== action.name) op.partial = true;
        observation = `Created locator “${current.name}” at beat ${current.time}.`;
      }
    } else {
      const bound = set.cues.find(c => c.sectionId === sectionId && c.cueId === cueId);
      if (!bound) return false;
      if (action.type === 'delete_cue_point' && !current) {
        set.cues.splice(set.cues.indexOf(bound), 1); observation = `Removed locator “${bound.name}” at beat ${bound.time}.`;
      } else if (current?.time === bound.time && action.type === 'rename_cue_point' && current.name === action.newName) {
        bound.name = current.name; observation = `Renamed locator to “${current.name}” at beat ${current.time}.`;
      } else if (current?.time !== bound.time || current.name !== bound.name) return false;
    }
  }
  if (observation) { op.applied++; op.observations.push(observation); }
  delete op.step;
  return true;
}

export async function recheckScoreSet(owner: Owner, context: Api, assertCurrent: () => void) {
  const { storageDirectory: dir, sessionId, draftId, projectKey } = owner;
  const op = await withProjectClipLedger(dir, sessionId, draftId, { projectKey }, async (ledger, _head, _tx, persist) => {
    const set = ledger.set;
    if (!set?.operation) return;
    assertCurrent();
    if (String(context.application.song.handle.id) !== set.songId || !settleStep(context, set)) throw drift();
    await persist(); return set.operation;
  });
  if (op) await finish(owner, op);
}

async function finish(owner: Owner, op: ScoreSetOperation) {
  const { storageDirectory: dir, sessionId, draftId, projectKey } = owner;
  const events = await loadSessionRecoveryEvents(dir, sessionId);
  if (!events.some(event => event.kind === 'apply_result' && event.applyOperation?.id === op.id)) {
    await appendSessionEvent(dir, sessionId, {
      kind: 'apply_result', content: [`Observed ${op.applied} of ${op.total} score project actions in Live.`, ...op.observations].join('\n'),
      applyOperation: { id: op.id, status: op.applied === 0 ? 'cancelled' : op.applied === op.total && !op.partial ? 'applied' : 'partial' }
    });
  }
  await withProjectClipLedger(dir, sessionId, draftId, { projectKey }, async (ledger, _head, _tx, persist) => {
    if (ledger.set?.operation?.id !== op.id || ledger.set.operation.step) throw new ScoreDraftRevisionError();
    delete ledger.set.operation; await persist();
  });
}

export async function prepareScoreSet(owner: Owner, host: Host, session: AgentSession, document: ScoreOwnerDocument, request: Request,
  signal: AbortSignal, assertCurrent: () => void, recoveryAvailable: () => Promise<unknown>) {
  const { storageDirectory: dir, sessionId, draftId, projectKey } = owner, { context } = host;
  const songId = String(context.application.song.handle.id), options = { projectKey, signal, assertCurrent };
  const ledger = await withProjectClipLedger(dir, sessionId, draftId, options, async (saved, head) => {
    if (!isDeepStrictEqual(head, document)) throw new ScoreDraftRevisionError();
    return saved;
  }, true);
  if (unresolvedProjectOperation(ledger) || scorePublicationPending(ledger) || ledger.set?.operation) throw unresolved();
  if (ledger.set && ledger.set.songId !== songId) throw drift();
  await recoveryAvailable(); assertCurrent();
  const steps = propose(context, request, document, ledger.set);
  if (!steps.length) return;
  const actions = steps.map(s => s.action);
  const message = request.kind === 'tempo' ? 'Set current Live tempo' : 'Sync score sections to Live locators';
  const stages: AgentPlan[] = [];
  for (let start = 0; start < actions.length; start += MAX_AGENT_PLAN_ACTIONS) {
    stages.push(validateAgentPlan({ message, actions: actions.slice(start, start + MAX_AGENT_PLAN_ACTIONS) }));
  }
  const approvalPlan = stages.find(requiresExplicitConfirmation) ?? stages[0]!;
  const scope = createToolScope({ storageDirectory: dir, projectKey, session, signal });
  const check = () => { throwIfAborted(signal); assertCurrent(); if (String(context.application.song.handle.id) !== songId) throw drift(); };
  const preflight = (plan: AgentPlan) => preflightAgentPlan(context, host.interaction, plan, signal, undefined, undefined, {
    refresh: () => scope.readEditScopes(),
    assert: (p, b) => assertEditScopesAllow(requiredEditScopesForPlan(context, p, b), scope.currentEditScopes()),
  });
  const guards: Awaited<ReturnType<typeof preflight>>[] = [];
  for (const stage of stages) guards.push(await preflight(stage));
  const decision = await decidePlanApproval(dir, sessionId, approvalPlan, async () => false);
  check();
  return {
    actions,
    requiresReview: !decision.confirmed,
    async execute(confirmed: boolean) {
      scope.subscribe();
      try {
        await host.mutationQueue.run(signal, async () => {
          await recoveryAvailable(); check();
          for (const guard of guards) { await guard(); check(); }
          const op: ScoreSetOperation = { id: createStorageId('score-set'), revision: document.revision, total: steps.length, applied: 0, observations: [] };
          await withProjectClipLedger(dir, sessionId, draftId, options, async (saved, head, _tx, persist) => {
            check();
            if (!isDeepStrictEqual(head, document) || !isDeepStrictEqual(saved.set, ledger.set) || unresolvedProjectOperation(saved) || scorePublicationPending(saved) ||
              !isDeepStrictEqual(propose(context, request, document, saved.set), steps)) throw new ScoreDraftRevisionError();
            saved.set ??= { songId, cues: [] }; saved.set.operation = op; await persist();
          }, true);
          await appendSessionEvent(dir, sessionId, { kind: 'apply_requested', content: message, applyOperation: { id: op.id, status: 'proposed' } });
          for (const [index, step] of steps.entries()) {
            if (index > 0 && index % MAX_AGENT_PLAN_ACTIONS === 0) {
              // Earlier stages have changed the Set. Recompute the remaining correspondence before continuing the reviewed actions.
              await withProjectClipLedger(dir, sessionId, draftId, options, async (saved, head) => {
                check();
                if (!isDeepStrictEqual(head, document) || saved.set?.operation?.id !== op.id ||
                    !isDeepStrictEqual(propose(context, request, document, saved.set), steps.slice(index))) throw drift();
              });
              const guard = await preflight(stages[index / MAX_AGENT_PLAN_ACTIONS]!);
              await guard();
            }
            check();
            await withProjectClipLedger(dir, sessionId, draftId, { projectKey }, async (saved, head, tx, persist) => {
              const set = saved.set, current = set?.operation;
              if (!set || current?.id !== op.id || current.step || !isDeepStrictEqual(head, document)) throw new ScoreDraftRevisionError();
              await scope.readEditScopes(tx);
              if (!confirmed) {
                const currentSession = (await listSessionsInTransaction(tx, dir, projectKey)).find(s => s.id === sessionId && !s.archivedAt);
                if (currentSession?.approvalMode !== 'everything' && !(currentSession?.approvalMode === 'low-risk' && !requiresExplicitConfirmation(approvalPlan))) throw drift();
              }
              const single = validateAgentPlan({ message, actions: [step.action] });
              const bindings = bindAgentPlanTargets(context, single, host.interaction.target);
              const assertAction = () => {
                check(); assertEditScopesAllow(requiredEditScopesForAction(context, step.action, 0, bindings), scope.currentEditScopes());
                if (step.action.type === 'set_tempo') {
                  if (!sameTempo(context.application.song.tempo, step.beforeTempo!)) throw drift();
                } else {
                  const at = step.action.timeBeat, cues = cuesOf(context);
                  if (step.action.type === 'create_cue_point') {
                    if (current.step?.cueId ? !cues.some(c => c.cueId === current.step!.cueId && c.time === at) : cues.some(c => occupied(c.time, at))) throw drift();
                  } else {
                    const name = step.action.cueName;
                    if (!cues.some(c => c.cueId === step.cueId && c.time === at && c.name === name)) throw drift();
                  }
                }
              };
              assertAction(); current.step = { ...step }; await persist(); assertAction();
              await executeAgentPlanWithProgress(context, single, host.interaction.target, signal, bindings, assertAction, undefined, async id => {
                current.step!.cueId = String(id); await persist();
              });
              const prior = current.applied;
              if (!settleStep(context, set) || current.applied !== prior + 1) throw drift();
              if (step.action.type === 'create_cue_point' && set.cues.find(c => c.sectionId === step.sectionId)?.name !== step.action.name) throw drift();
              await persist();
            });
          }
          await recheckScoreSet(owner, context, check);
        });
      } finally { scope.close(); }
    }
  };
}
