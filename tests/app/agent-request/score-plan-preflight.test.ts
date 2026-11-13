import assert from 'node:assert/strict';
import test from 'node:test';
import { MidiTrack } from '@ableton-extensions/sdk';
import { assertEditScopesAllow, EditScopeDeniedError, type EditScope } from '../../../src/agent/edit-scopes.js';
import { isAgentActionPreviews } from '../../../src/agent/action-preview.js';
import { preflightAgentPlan, createLiveMutationExecution } from '../../../src/app/tools/live-tool-execution.js';
import { executeAgentPlanWithProgress, AgentPlanExecutionError } from '../../../src/live/executor.js';
import { requiredEditScopesForAction, requiredEditScopesForPlan } from '../../../src/live/action-permissions.js';
import { ScoreClipEditError } from '../../../src/live/score-edit.js';
import { scoreEditFixture } from '../../live/support/score-edit.test-harness.js';

function authorization(f: ReturnType<typeof scoreEditFixture>, read: () => EditScope[]) {
  return { refresh: async () => {}, assert: (plan: Parameters<typeof requiredEditScopesForPlan>[1], bindings: Parameters<typeof requiredEditScopesForPlan>[2]) => {
    assertEditScopesAllow(requiredEditScopesForPlan(f.context, plan, bindings), read());
  } };
}

test('score plan observes the exact binding, supplies preview and guards selection-only/reorder/rename changes', async () => {
  const f = scoreEditFixture('session'), action = f.action(), plan = { message: 'Edit score', actions: [action] };
  const wrongTrack = f.object(MidiTrack.prototype, { ...f.trackData, handle: { id: 99n } });
  const guard = await preflightAgentPlan(f.context, { target: { track: wrongTrack } } as never, plan, new AbortController().signal,
    async () => { throw new Error('A score operation must use its exact binding instead of name observation'); }, undefined,
    authorization(f, () => ['midi']), undefined, f.resolver);
  assert.equal(isAgentActionPreviews(guard.previews), true);
  const preview = guard.previews![0]!;
  assert.equal(preview.kind, 'midi-notes');
  if (preview.kind !== 'midi-notes') throw new Error('Expected MIDI preview');
  assert.equal(preview.before.totalNoteCount, 3);
  assert.equal(preview.before.omittedNoteCount, 0);
  assert.equal(preview.range.start, -0.25);
  assert.equal(preview.before.notes[0]!.startTime, -0.25);
  assert.equal(preview.targetLabel, `${f.trackData.name} · ${f.clipData.name}`);
  f.trackData.name = 'Renamed'; f.clipData.name = 'Renamed phrase';
  f.clipData.notes = f.clipData.notes.map(note => ({ ...note, selected: false })).reverse();
  const bindings = await guard();
  assert.equal(bindings.actionTracks.get(0), f.track);
  const result = await executeAgentPlanWithProgress(f.context, plan, {}, undefined, bindings);
  assert.equal(result.mutationCount, 1);
  assert.equal(f.clipData.notes[2]!.pitch, 62);
  assert.equal(f.clipData.notes[2]!.selected, false);
});

for (const phase of ['before-preflight', 'after-preflight', 'after-queue'] as const) test(`${phase} MIDI scope removal prevents the canonical write`, async () => {
  const f = scoreEditFixture(), plan = { message: 'Edit score', actions: [f.action()] };
  let scopes: EditScope[] = phase === 'before-preflight' ? [] : ['midi'];
  const prepare = () => preflightAgentPlan(f.context, { target: {} } as never, plan, new AbortController().signal,
    undefined, undefined, authorization(f, () => scopes), undefined, f.resolver);
  if (phase === 'before-preflight') await assert.rejects(prepare(), EditScopeDeniedError);
  else {
    const guard = await prepare();
    if (phase === 'after-preflight') { scopes = []; await assert.rejects(guard(), EditScopeDeniedError); }
    else {
      const bindings = await guard(); scopes = [];
      await assert.rejects(executeAgentPlanWithProgress(f.context, plan, {}, undefined, bindings,
        (index, action) => assertEditScopesAllow(requiredEditScopesForAction(f.context, action, index, bindings), scopes)), error =>
        error instanceof AgentPlanExecutionError && error.cause instanceof EditScopeDeniedError);
    }
  }
  assert.equal(f.writes(), 0);
});

for (const phase of ['confirmation', 'setter'] as const) for (const field of ['notes', 'geometry', 'revision', 'candidate'] as const) {
  test(`${field} drift at ${phase} rejects without a setter`, async () => {
    const f = scoreEditFixture(), plan = { message: 'Edit score', actions: [f.action()] };
    const guard = await preflightAgentPlan(f.context, { target: {} } as never, plan, new AbortController().signal,
      undefined, undefined, authorization(f, () => ['midi']), undefined, f.resolver);
    const bindings = phase === 'setter' ? await guard() : undefined;
    if (field === 'notes') f.clipData.notes[0]!.probability = 0.2;
    if (field === 'geometry') f.clipData.startMarker += 0.01;
    if (field === 'revision') f.entry.sourceRevision++;
    if (field === 'candidate') f.entry.candidateSources[0]!.pitch++;
    if (phase === 'confirmation') await assert.rejects(guard());
    else await assert.rejects(executeAgentPlanWithProgress(f.context, plan, {}, undefined, bindings), error =>
      error instanceof AgentPlanExecutionError && error.cause instanceof ScoreClipEditError && !error.cause.writeAttempted);
    assert.equal(f.writes(), 0);
  });
}

test('ordinary apply preparation rejects a hidden score action even with a host resolver attached', async () => {
  const f = scoreEditFixture();
  const execution = createLiveMutationExecution({ context: f.context, interaction: { target: {} } as never,
    storageDirectory: undefined, sessionId: 'session', signal: new AbortController().signal,
    assertLiveSetCurrent() {}, readEditScopes: async () => ['midi'], currentEditScopes: () => ['midi'],
    requestAudioSources: new Map(), onProgress() {}, scoreEdits: f.resolver });
  await assert.rejects(execution.prepareActionPlan!({ id: 'call', name: 'apply_live_actions',
    arguments: JSON.stringify({ message: 'Edit', actions: [f.action()] }) }), /host-owned/);
  assert.equal(f.writes(), 0);
});
