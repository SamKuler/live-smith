import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { createSession } from '../../../src/storage/sessions.js';
import { appendSessionEvent } from '../../../src/storage/events.js';
import { saveScoreArtifact } from '../../../src/storage/score-artifacts.js';
import { removeStoredEntry } from '../../../src/storage/sqlite.js';
import { importScoreDocument } from '../../../src/score/document.js';
import { createScoreEditor } from '../../../src/score/editor.js';
import { listSessionArtifacts, readSessionArtifact, selectSessionArtifact } from '../../../src/app/session/session-artifacts.js';
import { createSessionArtifactToolset } from '../../../src/app/session/session-artifact-tools.js';
import { isSessionArtifactDetail, isSessionArtifacts } from '../../../src/ui/client/wire-contracts/artifacts.js';
import { parseCommandInput } from '../../../src/app/chat/chat-bridge-http.js';
import { annotatedScore } from '../../score/support/musicxml.js';

async function fixture(t: test.TestContext) {
  const storageDirectory = await mkdtemp(join(tmpdir(), 'score-catalog-'));
  const session = await createSession(storageDirectory, { title: 'Score', projectKey: 'score-set', scope: { kind: 'selection', identity: 'set', label: 'Set' } });
  t.after(() => rm(storageDirectory, { recursive: true, force: true }));
  return { storageDirectory, sessionId: session.id, projectKey: 'score-set', signal: new AbortController().signal };
}

test('score catalog groups immutable versions, hydrates only the selected detail and keeps model provenance', async t => {
  const h = await fixture(t), document = importScoreDocument(annotatedScore);
  const request = await appendSessionEvent(h.storageDirectory, h.sessionId, { kind: 'user', content: 'Make a score' });
  const call = await appendSessionEvent(h.storageDirectory, h.sessionId, { kind: 'tool_call', name: 'save_score_artifact', content: '{}', requestEventId: request.id });
  const first = await saveScoreArtifact(h.storageDirectory, h.sessionId, { document, label: 'Theme', source: { kind: 'model', profileId: 'profile_one', model: 'model' } });
  await appendSessionEvent(h.storageDirectory, h.sessionId, { kind: 'tool_result', name: 'save_score_artifact', content: JSON.stringify({ artifacts: [{ kind: 'score', artifactRef: first.id }] }) });
  const editor = await createScoreEditor(document); await editor.apply([{ type: 'set-pitch', noteId: 'melody', pitch: { step: 'G', octave: 4 } }], 0);
  const second = await saveScoreArtifact(h.storageDirectory, h.sessionId, { document: editor.snapshot(), label: 'Variation', source: { kind: 'editor' }, revisionOf: first.id });
  let listed = await listSessionArtifacts({ ...h, kind: 'score' });
  assert.equal(listed.total, 1); assert.equal(listed.artifacts[0]!.ref.id, second.id); assert.equal(listed.artifacts[0]!.score!.document, undefined);
  assert.equal(isSessionArtifacts(listed), true); assert.equal(isSessionArtifactDetail({ sessionId: h.sessionId, artifact: listed.artifacts[0] }), false);
  await selectSessionArtifact({ ...h, selection: { action: 'primary', group: { kind: 'score', id: first.id }, candidate: { kind: 'score', id: first.id } } });
  listed = await listSessionArtifacts(h); assert.equal(listed.artifacts[0]!.ref.id, first.id);
  const detail = await readSessionArtifact({ ...h, artifact: { kind: 'score', id: first.id } });
  assert.equal(detail.artifact.generation!.callEventId, call.id); assert.equal(detail.artifact.score!.document!.xml, document.xml);
  assert.deepEqual(Object.keys(detail.artifact.score!.document!).sort(), ['format', 'revision', 'version', 'xml']);
  assert.equal(isSessionArtifactDetail(detail), true);
  const longHistory = Array.from({ length: 257 }, (_, index) => ({ id: index ? `score-history-${index}` : first.id,
    label: `Version ${index + 1}`, number: index + 1, createdAt: first.createdAt }));
  const longDetail = { ...detail, artifact: { ...detail.artifact, versions: longHistory } };
  assert.equal(isSessionArtifactDetail(longDetail), true);
  assert.equal(isSessionArtifacts({ ...listed, artifacts: [longDetail.artifact] }), true);
  assert.equal(isSessionArtifactDetail({ ...detail, artifact: { ...detail.artifact, score: { ...detail.artifact.score, document: { ...detail.artifact.score!.document, midi: {} } } } }), false);
  const tools = createSessionArtifactToolset(h), result = await tools.callTool({ id: 'catalog', name: 'list_session_artifacts', arguments: '{}' });
  assert.equal(result.failed, undefined);
  const records = JSON.parse(result.content) as Array<{ kind: string; artifactRef: string; defaultForWork: boolean; documentRevision: number }>;
  assert.equal(records.length, 2); assert.ok(records.every(value => value.kind === 'score'));
  assert.equal(records.find(value => value.defaultForWork)!.artifactRef, first.id);
  assert.equal(records.find(value => value.artifactRef === second.id)!.documentRevision, 1);
});

test('unavailable score versions fall back within their work and foreign Session references stay inaccessible', async t => {
  const h = await fixture(t), document = importScoreDocument(annotatedScore);
  const first = await saveScoreArtifact(h.storageDirectory, h.sessionId, { document, label: 'Theme', source: { kind: 'editor' } });
  const second = await saveScoreArtifact(h.storageDirectory, h.sessionId, { document, label: 'Version 2', source: { kind: 'editor' }, revisionOf: first.id });
  await selectSessionArtifact({ ...h, selection: { action: 'primary', group: { kind: 'score', id: first.id }, candidate: { kind: 'score', id: second.id } } });
  await removeStoredEntry(h.storageDirectory, `live-smith-score-artifacts/${h.sessionId}/documents/${second.id}.json`);
  const listed = await listSessionArtifacts(h);
  assert.equal(listed.artifacts[0]!.ref.id, first.id); assert.equal(listed.artifacts[0]!.primary, undefined); assert.equal(listed.unavailableCount, 1);
  const other = await createSession(h.storageDirectory, { title: 'Other', projectKey: h.projectKey, scope: { kind: 'selection', identity: 'other', label: 'Other' } });
  await assert.rejects(readSessionArtifact({ ...h, sessionId: other.id, artifact: { kind: 'score', id: first.id } }));
  await assert.rejects(selectSessionArtifact({ ...h, sessionId: other.id, selection: { action: 'continue', candidate: { kind: 'score', id: first.id } } }));
  assert.deepEqual(parseCommandInput({ kind: 'open_score', sessionId: h.sessionId, artifactId: first.id }), { kind: 'open_score', sessionId: h.sessionId, artifactId: first.id });
  for (const input of [{ kind: 'open_score', sessionId: h.sessionId, artifactId: '../foreign' },
    { kind: 'open_score', sessionId: h.sessionId, artifactId: first.id, actor: 'user' },
    { kind: 'open_score', sessionId: h.sessionId, artifactId: [first.id] }]) assert.throws(() => parseCommandInput(input));
});
