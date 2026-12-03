import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import test from 'node:test';
import { createScoreArtifactToolset } from '../../../src/app/score/artifact-tools.js';
import { createHostAbortController } from '../../../src/runtime/host.js';
import { exportScoreOwnerXml } from '../../../src/score/project.js';
import { inspectScoreStaffRole } from '../../../src/score/staff-role.js';
import type { ScoreStaffRoleInspection } from '../../../src/score/staff-role-types.js';
import { saveScoreArtifact } from '../../../src/storage/score-artifacts.js';
import { readScoreDraft } from '../../../src/storage/score-drafts.js';
import { createSession } from '../../../src/storage/sessions.js';
import { staffRolePosition, staffRoleProject } from './support/staff-role.js';
import { connectScoreWindow, scoreWindowFixture, waitForScore } from './support/window-fixture.js';

test('window staff_role reads the exact scoped position and edits through the saved owner queue', async t => {
  const h = await scoreWindowFixture(t);
  const channel = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
  const prior = await channel.call('state');
  await h.bridge.ready;
  const { owner, sourceId, positions } = staffRoleProject();
  const before = await h.state.importFile('Guitar.musicxml', Buffer.from(exportScoreOwnerXml(owner)));
  const request = { draftId: before.draft.id, expectedRevision: before.draft.revision, position: positions[0], layoutId: 'guitar-layout', pitchView: 'concert' };
  await waitForScore(() => channel.messages.some(message => !message.id && message.state?.draft.id === before.draft.id));
  const broadcasts = channel.messages.filter(message => !message.id).length;
  const inspection = (await channel.call('staff_role', request)).staffRole!;
  assert.deepEqual(inspection, {
    documentRevision: before.draft.revision, pitchView: 'concert', position: positions[0],
    source: { sourceId, position: staffRolePosition }, role: 'cue', declaredHere: false,
  });

  for (const params of [
    { ...request, draftId: prior.draft.id },
    { ...request, expectedRevision: request.expectedRevision + 1 },
    { ...request, sourceId },
    { ...request, position: { ...request.position, voice: '2' } },
  ]) {
    const reply = await channel.request('staff_role', params);
    assert.ok(reply.error);
    assert.equal(reply.state, undefined);
  }
  h.setAuthorityCheck(() => { throw new Error('Set changed'); });
  const denied = await channel.request('staff_role', request);
  assert.ok(denied.error);
  assert.equal(denied.state, undefined);
  h.setAuthorityCheck(() => {});
  assert.equal(channel.messages.filter(message => !message.id).length, broadcasts);

  const edited = await channel.call('edit', {
    draftId: request.draftId, expectedRevision: request.expectedRevision, sourceId, pitchView: inspection.pitchView,
    edits: [{ type: 'set-staff-role', position: inspection.source.position, role: 'alternate' }],
  });
  assert.equal(edited.saveState, 'saved');
  assert.equal(edited.draft.revision, before.draft.revision + 1);
  const stored = await readScoreDraft(h.directory, h.session.id, before.draft.id);
  assert.equal(inspectScoreStaffRole(stored.document, staffRolePosition, { sourceId }).role, 'alternate');

  const nativeRequest = { draftId: request.draftId, sourceId, position: staffRolePosition };
  const read = async (expectedRevision: number) => (await channel.call('staff_role', { ...nativeRequest, expectedRevision })).staffRole;
  assert.equal((await read(edited.draft.revision))?.role, 'alternate');
  const undone = await channel.call('history', { draftId: request.draftId, expectedRevision: edited.draft.revision, direction: 'undo', sourceId });
  assert.equal((await read(undone.draft.revision))?.role, 'cue');
  const redone = await channel.call('history', { draftId: request.draftId, expectedRevision: undone.draft.revision, direction: 'redo', sourceId });
  assert.equal((await read(redone.draft.revision))?.role, 'alternate');
});

test('model staff-role inspections supply the coordinates to save a new immutable source revision', async t => {
  const h = await scoreWindowFixture(t);
  const { owner, sourceId, positions } = staffRoleProject();
  const artifact = await saveScoreArtifact(h.directory, h.session.id, { document: owner, label: 'Guitar', source: { kind: 'editor' } });
  const options = {
    storageDirectory: h.directory, sessionId: h.session.id, projectKey: h.options.projectKey,
    actor: { kind: 'model' as const, profileId: 'profile', model: 'composer' },
    signal: createHostAbortController().signal, assertLiveSetCurrent() {},
  };
  const tools = createScoreArtifactToolset(options);
  const call = (name: string, args: unknown) => tools.callTool({ id: 'staff-role', name, arguments: JSON.stringify(args) });
  const params = { artifactRef: artifact.id, section: 'staff-role', layoutId: 'guitar-layout', position: positions[0] };
  const read = (updates: Record<string, unknown> = {}) => call('inspect_score_artifact', { ...params, ...updates });
  const result = await read();
  assert.equal(result.failed, undefined, result.content);
  const initial = (JSON.parse(result.content) as { staffRole: ScoreStaffRoleInspection }).staffRole;
  assert.deepEqual(initial.source, { sourceId, position: staffRolePosition });
  assert.deepEqual([initial.role, initial.declaredHere], ['cue', false]);

  for (const invalid of [
    { position: undefined }, { sourceId }, { section: 'notes' }, { offset: 1 }, { limit: 2 },
    { position: { ...params.position, offset: 0 } },
  ]) assert.equal((await read(invalid)).invalidArguments, true);
  const secondPosition = { ...positions[0]!, offset: '1/2' };
  const second = await read({ position: secondPosition });
  assert.equal(second.failed, undefined, second.content);
  assert.notEqual(second.progressKey, result.progressKey);
  assert.equal((await read({ position: { ...positions[0]!, offset: '0/2' } })).progressKey, result.progressKey);

  const foreignSession = await createSession(h.directory, { title: 'Other', projectKey: options.projectKey, scope: { kind: 'selection', identity: 'set', label: 'Set' } });
  const foreign = createScoreArtifactToolset({ ...options, sessionId: foreignSession.id });
  assert.equal((await foreign.callTool({ id: 'read', name: 'inspect_score_artifact', arguments: JSON.stringify(params) })).failed, true);

  const revision = {
    revisionOf: artifact.id, expectedRevision: initial.documentRevision, sourceId: initial.source.sourceId, pitchView: initial.pitchView,
    edits: [{ type: 'set-staff-role', position: initial.source.position, role: 'alternate' }],
  };
  assert.equal((await call('save_score_artifact', { ...revision, expectedRevision: initial.documentRevision + 1 })).failed, true);
  assert.equal((await call('save_score_artifact', { ...revision, sourceId: undefined })).failed, true);
  const saved = await call('save_score_artifact', revision);
  assert.equal(saved.failed, undefined, saved.content);
  const next = JSON.parse((await read({ artifactRef: saved.artifacts![0]!.id })).content).staffRole;
  assert.deepEqual([next.role, next.declaredHere], ['alternate', true]);
  assert.deepEqual(JSON.parse((await read()).content).staffRole, initial);
});
