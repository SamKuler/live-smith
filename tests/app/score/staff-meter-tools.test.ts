import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createScoreArtifactToolset } from '../../../src/app/score/artifact-tools.js';
import { createHostAbortController } from '../../../src/runtime/host.js';
import type { ScoreDeclaration } from '../../../src/score/declaration-types.js';
import { createScoreDocument } from '../../../src/score/document.js';
import { projectFromLeaf } from '../../../src/score/project.js';
import type { ScorePitchView } from '../../../src/score/types.js';
import { listScoreArtifacts, saveScoreArtifact } from '../../../src/storage/score-artifacts.js';
import { createSession } from '../../../src/storage/sessions.js';

async function setup(t: test.TestContext) {
  const storageDirectory = await mkdtemp(join(tmpdir(), 'staff-meter-')), projectKey = 'set';
  t.after(() => rm(storageDirectory, { recursive: true, force: true }));
  const session = await createSession(storageDirectory, { projectKey, title: 'Piano', scope: { kind: 'selection', identity: 'set', label: 'Set' } });
  const sessionId = session.id;
  const document = projectFromLeaf(createScoreDocument({
    title: 'Piano', parts: [{ id: 'P', name: 'Piano', presetId: 'piano' }], measures: 2, meter: { beats: 4, beatType: 4 },
  }));
  const original = await saveScoreArtifact(storageDirectory, sessionId, { label: 'Piano', document, source: { kind: 'editor' } });
  const options = { storageDirectory, sessionId, projectKey, signal: createHostAbortController().signal, assertLiveSetCurrent() {} };
  const model = createScoreArtifactToolset({ ...options, actor: { kind: 'model', profileId: 'profile', model: 'composer' } });
  const mcp = createScoreArtifactToolset({ ...options, actor: { kind: 'mcp', clientId: 'piano', clientName: 'Piano' } });
  return { model, mcp, original, sourceId: document.sources[0]!.id, versions: () => listScoreArtifacts(storageDirectory, sessionId) };
}

type Tools = ReturnType<typeof createScoreArtifactToolset>;

async function read(tools: Tools, artifactRef: string, sourceId?: string) {
  const reply = await tools.callTool({ name: 'inspect_score_artifact', id: 'read',
    arguments: JSON.stringify({ artifactRef, section: 'declarations', sourceId }) });
  assert.ok(!reply.failed, reply.content);
  const page = JSON.parse(reply.content) as { documentRevision: number; pitchView: ScorePitchView; declarations: ScoreDeclaration[] };
  return {
    revision: { revisionOf: artifactRef, expectedRevision: page.documentRevision, pitchView: page.pitchView, sourceId },
    meters: page.declarations.filter(d => d.kind === 'time-signature'),
  };
}

function save(tools: Tools, page: Awaited<ReturnType<typeof read>>, ...edits: unknown[]) {
  return tools.callTool({ name: 'save_score_artifact', id: 'write', arguments: JSON.stringify({ ...page.revision, edits }) });
}

test('model and MCP exchange stable staff meter IDs across insert, revision, move and deletion', async t => {
  const { model, mcp, original, versions } = await setup(t);
  const initial = await read(model, original.id);
  const partId = initial.meters[0]!.partId;
  const position = { partId, staff: 2, measureIndex: 0, offset: '0' };
  const groups = [{ beats: 3, beatType: 8 }, { beats: 2, beatType: 8 }];
  const meter = { type: 'set-time-signature', scope: 'staff', ...position, groups };
  const before = await versions();
  assert.equal((await save(mcp, initial, { ...meter, pickup: null })).failed, true);
  assert.equal((await save(mcp, initial, { ...meter, staff: undefined })).failed, true);
  assert.equal((await save(model, initial, { ...meter, staff: 0 })).failed, true);
  assert.equal((await save(model, initial, { ...meter, scope: 'part' })).failed, true);
  assert.equal((await save(mcp, initial, { ...meter, scope: 'part', staff: undefined, independentBarlines: true })).failed, true);
  assert.deepEqual(await versions(), before);

  const created = await save(model, initial, meter);
  assert.ok(!created.failed, created.content);
  const written = await read(mcp, created.artifacts![0]!.id);
  const declarationId = written.meters.find(d => d.staff === 2)!.id;
  assert.deepEqual(written.meters, [...initial.meters, { ...position, id: declarationId, kind: 'time-signature', value: { groups } }]);

  const cut = { groups: [{ beats: 2, beatType: 2 }], symbol: 'cut' };
  const destination = { partId, staff: 1, measureIndex: 1, offset: '3/2' };
  const changed = await save(mcp, written, { ...meter, declarationId, ...cut, independentBarlines: true },
    { type: 'move-declaration', declarationId, position: destination });
  assert.ok(!changed.failed, changed.content);
  const moved = await read(model, changed.artifacts![0]!.id);
  const local = { ...destination, id: declarationId, kind: 'time-signature' };
  assert.deepEqual(moved.meters, [...initial.meters, { ...local, value: { ...cut, independentBarlines: true } }]);
  const revised = await save(model, moved, { ...meter, ...destination, declarationId });
  assert.ok(!revised.failed, revised.content);
  const retained = await read(mcp, revised.artifacts![0]!.id);
  assert.deepEqual(retained.meters, [...initial.meters, { ...local, value: { groups, independentBarlines: true } }]);
  const shared = await save(mcp, retained, { ...meter, ...destination, declarationId, independentBarlines: false });
  assert.ok(!shared.failed, shared.content);
  const cleared = await read(model, shared.artifacts![0]!.id);
  assert.deepEqual(cleared.meters, [...initial.meters, { ...local, value: { groups } }]);
  const removed = await save(model, cleared, { type: 'delete-declaration', declarationId });
  assert.ok(!removed.failed, removed.content);
  assert.deepEqual((await read(mcp, removed.artifacts![0]!.id)).meters, initial.meters);
  assert.deepEqual(await read(model, created.artifacts![0]!.id), written);
});

test('project meter stays in the full score while an MCP client edits a native staff meter through sourceId', async t => {
  const { model, mcp, original, sourceId } = await setup(t);
  const timed = await save(model, await read(model, original.id), { type: 'set-project-meter', at: '0', groups: [{ beats: 3, beatType: 4 }] });
  assert.ok(!timed.failed, timed.content);
  const ref = timed.artifacts![0]!.id, full = await read(mcp, ref), source = await read(mcp, ref, sourceId);
  const groups = [{ beats: 7, beatType: 8 }];
  const meter = { type: 'set-time-signature', scope: 'staff', staff: 2, measureIndex: 1, offset: '0', groups };
  assert.equal((await save(mcp, full, { ...meter, partId: full.meters[0]!.partId })).failed, true);
  const changed = await save(mcp, source, { ...meter, partId: source.meters[0]!.partId });
  assert.ok(!changed.failed, changed.content);
  const revised = changed.artifacts![0]!.id;
  assert.deepEqual((await read(model, revised)).meters, full.meters);
  const native = await read(model, revised, sourceId);
  assert.deepEqual(native.meters.filter(d => d.staff === null), source.meters);
  assert.deepEqual(native.meters.filter(d => d.staff === 2).map(d => [d.measureIndex, d.offset, d.value]), [[1, '0', { groups }]]);
});
