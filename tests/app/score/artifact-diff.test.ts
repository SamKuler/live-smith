import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readScoreArtifactDiff, readScoreArtifactDiffLocation } from '../../../src/app/score/artifact-diff.js';
import { importScoreDocument } from '../../../src/score/document.js';
import { arrangeScore, appendScoreSource } from '../../../src/score/project.js';
import type { ScoreDiffNote } from '../../../src/score/note-version-diff.js';
import { scorePerformanceView } from '../../../src/score/performance-groups.js';
import { applyLeafScoreEdits } from '../../../src/score/leaf-transaction.js';
import type { ScoreOwnerDocument } from '../../../src/score/project.js';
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
  const save = (document: ScoreOwnerDocument, revisionOf?: string, owner = sessionId) =>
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
  assert.equal(Object.hasOwn(emptyPage, 'documentInfoChanges'), false);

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

test('saved leaf information uses exact XML, ordered authors and empty work titles in both directions', async t => {
  const h = await fixture(t);
  const title = 'First line\n\n  Second line ' + 'a'.repeat(260);
  const leaf = (work: string, subtitle: string, authors: string[], lyricists: string[], rights: string, movement: string) =>
    importScoreDocument(h.before.xml
      .replace('<work-title>Trio</work-title>', `<work-title>${work}</work-title>`)
      .replace('<part-list>', `<movement-title>${movement}</movement-title><identification>
        ${authors.map(name => `<creator type="composer">${name}</creator>`).join('')}
        ${lyricists.map(name => `<creator type="lyricist">${name}</creator>`).join('')}
        <rights>${rights}</rights><rights xml:lang="fr">Droits locaux</rights></identification>
        <credit><credit-type>subtitle</credit-type><credit-words>${subtitle}</credit-words></credit><part-list>`));
  const authored = leaf(title, 'Evening\n version', ['Ada', 'Bea\n  C.', 'Ada'], ['Dee'], 'Line 1\n\nLine 2', 'Movement I');
  const cleared = leaf('', '', ['Ada', 'Ada', 'Bea\n  C.'], [], '', 'Movement II');
  const base = await h.save(authored);
  const target = await h.save(scorePerformanceView(cleared), base.id);
  assert.notEqual(base.title, title);
  const input = { ...h, artifactRef: target.id };
  const before = { kind: 'leaf', fields: { title, subtitle: 'Evening\n version',
    composers: ['Ada', 'Bea\n  C.', 'Ada'], lyricists: ['Dee'], copyright: 'Line 1\n\nLine 2' } };
  const after = { kind: 'leaf', fields: { title: '', subtitle: '', composers: ['Ada', 'Ada', 'Bea\n  C.'], lyricists: [], copyright: '' } };
  const forward = await readScoreArtifactDiff(input);
  assert.deepEqual(forward.documentInfoChanges, [{ kind: 'work', before, after }]);
  assert.deepEqual(forward.counts, { added: 0, removed: 0, modified: 0, incomparable: 0, unchanged: 1 });
  const reverse = await readScoreArtifactDiff({ ...input, artifactRef: base.id, baseArtifactRef: target.id });
  assert.deepEqual(reverse.documentInfoChanges, [{ kind: 'work', before: after, after: before }]);
  const movement = await h.save(importScoreDocument(cleared.xml.replace('Movement II', 'Movement III')), target.id);
  assert.deepEqual((await readScoreArtifactDiff({ ...input, artifactRef: movement.id })).documentInfoChanges, []);
});

test('saved legacy leaf catalogs with blank titles still compare authored titles', async t => {
  const h = await fixture(t);
  const leaf = importScoreDocument(h.before.xml.replace('<work-title>Trio</work-title>', '<work-number>7</work-number>')
    .replace('<part-list>', '<movement-title>First\n movement</movement-title><part-list>'));
  const base = await h.save(leaf);
  const directory = `${SCORE_ARTIFACT_ROOT}/${h.sessionId}/versions`;
  await writeStoredBytes(h.storageDirectory, `${directory}/${base.id}.json`, Buffer.from(JSON.stringify({ ...base, title: '' })));
  const target = await h.save(h.before, base.id);
  const changed = await readScoreArtifactDiff({ ...h, artifactRef: target.id });
  assert.deepEqual(changed.documentInfoChanges, [{ kind: 'work',
    before: { kind: 'leaf', fields: { title: 'First\n movement' } },
    after: { kind: 'leaf', fields: { title: 'Trio' } } }]);
});

test('project information and same-name native sources keep their own saved identities and order', async t => {
  const h = await fixture(t);
  const old = appendScoreSource(h.before, h.before);
  const [keep, remove] = old.sources;
  assert.ok(keep && remove);
  const { sources: _sources, occurrences: _occurrences, ...project } = old;
  const sourceDocument = importScoreDocument(keep.document.xml.replace('<part-list>',
    '<credit><credit-type>subtitle</credit-type><credit-words>Native\n Subtitle</credit-words></credit><part-list>'));
  const added = importScoreDocument(h.before.xml.replace('<work-title>Trio</work-title>', '<work-title/>'));
  const next = appendScoreSource({ ...project, documentInfo: { composers: ['Project author'] },
    sources: [{ ...keep, document: scorePerformanceView(sourceDocument) }], occurrences: [old.occurrences[0]!] }, added);
  const newSource = next.sources[1]!;
  const base = await h.save(old);
  const target = await h.save(next, base.id);
  const diff = await readScoreArtifactDiff({ ...h, artifactRef: target.id });
  const expected = [
    { kind: 'work', before: { kind: 'project', fields: { composers: [] } }, after: { kind: 'project', fields: { composers: ['Project author'] } } },
    { kind: 'source', sourceId: keep.id, before: { index: 0, title: 'Trio', fields: { subtitle: '' } },
      after: { index: 0, title: 'Trio', fields: { subtitle: 'Native\n Subtitle' } } },
    { kind: 'source', sourceId: newSource.id, after: { index: 1, title: '', fields: {} } },
    { kind: 'source', sourceId: remove.id, before: { index: 1, title: 'Trio', fields: { title: 'Trio' } } },
  ];
  assert.deepEqual(diff.documentInfoChanges, expected);
  const reverse = await readScoreArtifactDiff({ ...h, artifactRef: base.id, baseArtifactRef: target.id });
  assert.deepEqual(reverse.documentInfoChanges, [expected[0]!, expected[1]!, expected[3]!, expected[2]!].map(({ before, after, ...rest }) =>
    ({ ...rest, ...(after ? { before: after } : {}), ...(before ? { after: before } : {}) })));
  const arranged = await arrangeScore(next, [
    { type: 'remove-occurrence', occurrenceId: next.occurrences[1]!.id },
    { type: 'place-occurrence', sourceId: keep.id, at: '4' },
  ]);
  const layout = await h.save({ ...arranged, layouts: [{ id: 'part-layout', name: 'Reading part' }] }, target.id);
  assert.deepEqual((await readScoreArtifactDiff({ ...h, artifactRef: layout.id })).documentInfoChanges, []);
});

test('fresh promotions keep independent information sources and share the original note lineage', async t => {
  const h = await fixture(t);
  const first = appendScoreSource(h.before, h.before);
  const second = appendScoreSource(h.after, h.before);
  const base = await h.save(first, h.base.id);
  const target = await h.save(second, h.base.id);
  const promoted = await readScoreArtifactDiff({ ...h, artifactRef: base.id });
  assert.deepEqual(promoted.documentInfoChanges, first.sources.map((source, index) => ({
    kind: 'source', sourceId: source.id, after: { index, title: 'Trio', fields: { title: 'Trio' } },
  })));
  const compared = { ...h, artifactRef: target.id, baseArtifactRef: base.id };
  const siblings = await readScoreArtifactDiff(compared);
  assert.deepEqual(siblings.documentInfoChanges, [
    ...second.sources.map((source, index) => ({ kind: 'source', sourceId: source.id, after: { index, title: 'Trio', fields: { title: 'Trio' } } })),
    ...first.sources.map((source, index) => ({ kind: 'source', sourceId: source.id, before: { index, title: 'Trio', fields: { title: 'Trio' } } })),
  ]);
  const row = siblings.rows.find(entry => entry.kind === 'modified');
  assert.ok(row?.kind === 'modified');
  for (const side of ['before', 'after'] as const) {
    const { sourceId, noteId, pitch }: ScoreDiffNote = row[side];
    assert.ok(sourceId);
    const located = await readScoreArtifactDiffLocation({ ...compared, side, sourceId, noteId });
    assert.deepEqual([located.note.sourceId, located.note.pitch], [sourceId, pitch]);
  }
});
