import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createScoreArtifactToolset } from '../../../src/app/score/artifact-tools.js';
import { createHostAbortController } from '../../../src/runtime/host.js';
import type { ScoreAnnotation } from '../../../src/score/annotation-types.js';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { exportScoreOwnerXml, importPortableScoreWithView, projectFromLeaf } from '../../../src/score/project.js';
import { listScoreArtifacts, readScoreArtifact, saveScoreArtifact } from '../../../src/storage/score-artifacts.js';
import { createSession } from '../../../src/storage/sessions.js';

test('model and MCP edits share one rehearsal direction and its offsets in a repeated lower-staff part', async t => {
  const storageDirectory = await mkdtemp(join(tmpdir(), 'rehearsal-position-')), projectKey = 'set';
  t.after(() => rm(storageDirectory, { recursive: true, force: true }));
  const session = await createSession(storageDirectory, { projectKey, title: 'Piano', scope: { kind: 'selection', identity: 'set', label: 'Set' } });
  const sessionId = session.id, layoutId = 'left';
  const leaf = createScoreDocument({ title: 'Coda', parts: [{ id: 'P', name: 'Keys', presetId: 'piano' }], measures: 2, meter: { beats: 4, beatType: 4 } });
  const project = projectFromLeaf({ ...leaf, layouts: [{ id: layoutId, name: 'Left hand', partSelections: [{ partId: 'P', staves: [{ staff: 2 }] }] }] });
  const first = project.occurrences[0]!, partId = project.layouts![0]!.partSelections![0]!.partId;
  project.occurrences.push({ ...first, id: 'again', at: '8', laneId: first.id });
  const original = await saveScoreArtifact(storageDirectory, sessionId, { label: 'Coda', document: project, source: { kind: 'editor' } });
  const scope = { storageDirectory, sessionId, projectKey, signal: createHostAbortController().signal, assertLiveSetCurrent() {} };
  const model = createScoreArtifactToolset({ ...scope, actor: { kind: 'model', profileId: 'profile', model: 'composer' } });
  const mcp = createScoreArtifactToolset({ ...scope, actor: { kind: 'mcp', clientId: 'player', clientName: 'Player' } });
  const call = (name: string, args: unknown) => model.callTool({ name, id: 'mark', arguments: JSON.stringify(args) });
  const read = async (artifactRef: string, scope: { sourceId: string } | { layoutId: string } = { layoutId }) => {
    const reply = await call('inspect_score_artifact', { artifactRef, section: 'annotations', ...scope });
    assert.ok(!reply.failed, reply.content);
    const page = JSON.parse(reply.content) as { documentRevision: number; annotations: ScoreAnnotation[] };
    return { revision: page.documentRevision, marks: page.annotations.filter(a => a.kind === 'rehearsal') };
  };
  const position = { partId, staff: 1, voice: null, measureIndex: 0, offset: '1' };
  const created = await call('save_score_artifact', { revisionOf: original.id, expectedRevision: 0, layoutId, edits: [
    { type: 'insert-annotation', annotation: { kind: 'rehearsal', position, placement: 'above', text: 'A', relativeX: -2.5, relativeY: 4.25 } },
  ] });
  assert.ok(!created.failed, created.content);
  const revisionOf = created.artifacts![0]!.id, before = await read(revisionOf);
  const [a, b] = before.marks;
  assert.deepEqual(before.marks.map(n => [n.at, n.relativeX, n.relativeY]), [['1', -2.5, 4.25], ['9', -2.5, 4.25]]);
  const shift = (annotationId: string, relativeX: number | null) =>
    ({ type: 'update-annotation', annotationId, change: { kind: 'rehearsal', relativeX } });
  const move = { type: 'update-direction', directionId: a!.directionId, position: { ...a!.position, measureIndex: 1, offset: '3/2' } };
  const save = (edits: unknown[]) => mcp.callTool({ name: 'save_score_artifact', id: 'move',
    arguments: JSON.stringify({ revisionOf, expectedRevision: before.revision, layoutId, edits }) });
  const versions = await listScoreArtifacts(storageDirectory, sessionId);
  assert.equal((await save([move, shift(a!.id, 4), shift(b!.id, 5)])).failed, true);
  assert.deepEqual(await listScoreArtifacts(storageDirectory, sessionId), versions);
  const edited = await save([move, shift(b!.id, null)]);
  assert.ok(!edited.failed, edited.content);
  const ref = edited.artifacts![0]!.id;
  const native = await read(ref, { sourceId: first.sourceId });
  assert.deepEqual(native.marks.map(n => [n.at, n.position.staff, n.relativeX, n.relativeY]), [['11/2', 2, undefined, 4.25]]);
  const { document } = await readScoreArtifact(storageDirectory, sessionId, ref);
  const restored = importPortableScoreWithView(importScoreDocument(exportScoreOwnerXml(document, layoutId)));
  assert.equal(restored.openingLayoutId, layoutId);
  assert.ok(restored.document.version === 2);
  const marks = inspectScoreDocument(restored.document).annotations.filter(n => n.kind === 'rehearsal');
  assert.deepEqual(marks.map(n => [n.id, n.at, n.position.staff, n.relativeX, n.relativeY]),
    [[a!.id, '11/2', 1, undefined, 4.25], [b!.id, '27/2', 1, undefined, 4.25]]);
  assert.deepEqual(await read(revisionOf), before);
});
