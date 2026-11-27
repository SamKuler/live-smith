import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readScoreArtifactDiff, readScoreArtifactDiffLocation } from '../../../src/app/score/artifact-diff.js';
import { applyLeafScoreEdits } from '../../../src/score/leaf-transaction.js';
import type { ScoreDocument } from '../../../src/score/types.js';
import { deleteStoredSessionArtifacts } from '../../../src/storage/delete-artifacts.js';
import { MEDIA_DIRECTORY_NAME } from '../../../src/storage/media-files.js';
import { readScoreArtifact, saveScoreArtifact, SCORE_ARTIFACT_ROOT, ScoreArtifactStorageError } from '../../../src/storage/score-artifacts.js';
import { listScoreDrafts } from '../../../src/storage/score-drafts.js';
import { createSession } from '../../../src/storage/sessions.js';
import { removeStoredEntry, writeStoredBytes } from '../../../src/storage/sqlite.js';
import { scoreVersionDiffLeafFixture } from '../../score/support/score-version-diff.js';

async function fixture(t: test.TestContext) {
  const storageDirectory = await mkdtemp(join(tmpdir(), 'live-smith-score-artifact-diff-'));
  t.after(() => rm(storageDirectory, { recursive: true, force: true }));
  const makeSession = () => createSession(storageDirectory, { title: 'Trio', projectKey: 'set',
    scope: { kind: 'selection', identity: 'set', label: 'Set' } });
  const { id: sessionId } = await makeSession();
  const { signal } = new AbortController();
  const save = (document: ScoreDocument, revisionOf?: string, owner = sessionId) =>
    saveScoreArtifact(storageDirectory, owner, { document, label: 'Trio', source: { kind: 'editor' }, ...(revisionOf ? { revisionOf } : {}) });
  const { before, after } = scoreVersionDiffLeafFixture();
  const base = await save(before);
  const target = await save(after, base.id);
  return { storageDirectory, sessionId, signal, makeSession, save, before, after, base, target, artifactRef: target.id };
}

test('score differences keep the exact parent, direction and sibling versions', async t => {
  const h = await fixture(t);
  const { storageDirectory, sessionId, signal, base, target, artifactRef } = h;
  const input = { storageDirectory, sessionId, signal, artifactRef };
  const sibling = await h.save(applyLeafScoreEdits(h.before, [{ type: 'set-pitch', noteId: 'melody', pitch: { step: 'E', octave: 4 } }]).document, base.id);
  const defaultPage = await readScoreArtifactDiff(input);
  assert.deepEqual([defaultPage.baseArtifactRef, defaultPage.baseVersion, defaultPage.version, defaultPage.limit], [base.id, 1, 2, 64]);
  assert.deepEqual(defaultPage.counts, { added: 0, removed: 0, modified: 1, incomparable: 0, unchanged: 0 });
  const reverse = await readScoreArtifactDiff({ ...input, artifactRef: base.id, baseArtifactRef: target.id });
  const [reversed] = reverse.rows;
  assert.ok(reversed?.kind === 'modified');
  assert.deepEqual([reverse.baseVersion, reverse.version, reversed.before.pitch, reversed.after.pitch],
    [2, 1, { kind: 'pitched', step: 'D', octave: 4 }, { kind: 'pitched', step: 'C', octave: 4 }]);
  const branch = await readScoreArtifactDiff({ ...input, baseArtifactRef: sibling.id, limit: 1 });
  const [changed] = branch.rows;
  assert.ok(changed?.kind === 'modified');
  assert.deepEqual([branch.baseArtifactRef, branch.total, changed.before.pitch, changed.after.pitch],
    [sibling.id, 1, { kind: 'pitched', step: 'E', octave: 4 }, { kind: 'pitched', step: 'D', octave: 4 }]);
  const emptyPage = await readScoreArtifactDiff({ ...input, baseArtifactRef: sibling.id, offset: 1, limit: 1 });
  assert.equal(emptyPage.total, 1);
  assert.deepEqual(emptyPage.rows, []);

  const location = await readScoreArtifactDiffLocation({ ...input, baseArtifactRef: sibling.id, side: 'before', noteId: changed.before.noteId });
  assert.deepEqual([location.baseArtifactRef, location.side, location.note.pitch], [sibling.id, 'before', changed.before.pitch]);
  for (const artifact of [base, target, sibling]) {
    assert.deepEqual((await readScoreArtifact(storageDirectory, sessionId, artifact.id)).artifact, artifact);
  }
  assert.deepEqual(await listScoreDrafts(storageDirectory, sessionId), []);
});

test('score pair admission rejects the same version, an unrelated work and another Session', async t => {
  const { storageDirectory, sessionId, signal, base, target, after, save, makeSession } = await fixture(t);
  const unrelated = await save(after);
  const foreign = await save(after, undefined, (await makeSession()).id);
  const input = { storageDirectory, sessionId, signal, artifactRef: target.id };
  await assert.rejects(readScoreArtifactDiff({ ...input, artifactRef: base.id }), /no source version/u);
  await assert.rejects(readScoreArtifactDiff({ ...input, baseArtifactRef: target.id }), /different score version/u);
  await assert.rejects(readScoreArtifactDiff({ ...input, baseArtifactRef: unrelated.id }), /same work/u);
  await assert.rejects(readScoreArtifactDiff({ ...input, baseArtifactRef: foreign.id }), ScoreArtifactStorageError);
  for (const noteId of ['missing', 'melody']) {
    await assert.rejects(readScoreArtifactDiffLocation({ ...input, side: 'after', noteId,
      ...(noteId === 'melody' ? { sourceId: 'foreign-source' } : {}) }), /note is unavailable/u);
  }
});

for (const failure of ['missing', 'corrupt', 'deleted', 'missing file'] as const) {
  test(`score comparison keeps an unavailable parent explicit (${failure})`, async t => {
    const { storageDirectory, sessionId, signal, base, target, after, save } = await fixture(t);
    const sibling = await save(after, base.id);
    const root = `${SCORE_ARTIFACT_ROOT}/${sessionId}`;
    if (failure === 'missing') await removeStoredEntry(storageDirectory, `${root}/versions/${base.id}.json`);
    if (failure === 'corrupt') await writeStoredBytes(storageDirectory, `${root}/documents/${base.id}.json`, Buffer.from('{}'), { storage: 'file' });
    if (failure === 'deleted') await deleteStoredSessionArtifacts(storageDirectory, sessionId, { artifact: { kind: 'score', id: base.id }, scope: 'version' }, () => {});
    if (failure === 'missing file') await rm(join(storageDirectory, MEDIA_DIRECTORY_NAME, base.sha256));
    const input = { storageDirectory, sessionId, signal, artifactRef: target.id };
    await assert.rejects(readScoreArtifactDiff(input), ScoreArtifactStorageError);
    await assert.rejects(readScoreArtifactDiffLocation({ ...input, side: 'after', noteId: 'melody' }), ScoreArtifactStorageError);
    const explicit = await readScoreArtifactDiff({ ...input, baseArtifactRef: sibling.id });
    assert.equal(explicit.baseArtifactRef, sibling.id);
  });
}
