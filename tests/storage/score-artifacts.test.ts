import { readLeafDraft as readScoreDraft, readLeafArtifact as readScoreArtifact, openLeafArtifactDraft as openScoreArtifactDraft } from '../score/support/leaf-storage.js';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createScoreDocument } from '../../src/score/document.js';
import { importMidiScore } from '../../src/score/midi.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { inspectScoreDocument } from '../../src/score/document.js';
import { parseScoreEdits } from '../../src/score/commands.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { parseMidiPerformance } from '../../src/score/midi-performance.js';
import { midiPerformance, noteValues, portSourceBytes } from '../score/support/port-source.js';
import { createSession, deleteSession, setSessionArchived } from '../../src/storage/sessions.js';
import { createScoreDraft, deleteScoreDraft, listScoreDrafts, readScoreDraft as readStoredScoreDraft, readScoreOriginal, saveScoreDraft, SCORE_DRAFT_ROOT } from '../../src/storage/score-drafts.js';
import { saveScoreArtifact, listScoreArtifacts, publishScoreDraftVersion, readScoreArtifact as readStoredScoreArtifact, reconcileScoreDraftPublication, readScoreArtifactOriginal, SCORE_ARTIFACT_ROOT } from '../../src/storage/score-artifacts.js';
import { deleteStoredSessionArtifacts } from '../../src/storage/delete-artifacts.js';
import { midiBytes, noteTrack } from '../attachments/support/midi-test-helpers.js';
import { interceptStoredMutationSetup, interceptStoredWrites } from './support/sqlite-fault-test-helpers.js';
import { readSessionArtifactDeletions } from '../../src/storage/artifact-deletions.js';
import { listStoredEntries, readStoredBytes, writeStoredBytes } from '../../src/storage/sqlite.js';
import { StorageCommitOutcomeUnknownError } from '../../src/storage/persistence.js';
import { MEDIA_DIRECTORY_NAME } from '../../src/storage/media-files.js';
import { historicalProjectFile, mixedPitchBoundaryProject } from '../app/score/support/transposing-score.js';

async function setup(t: test.TestContext) {
  const directory = await fs.mkdtemp(join(tmpdir(), 'live-smith-score-artifacts-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const session = await createSession(directory, { title: '', projectKey: 'set', scope: { kind: 'track', identity: '10', label: 'Keys' } }, { transient: true });
  return { directory, sessionId: session.id };
}
const emptyScore = () => createScoreDocument({ title: 'Sketch', parts: [{ id: 'P1', name: 'Keys', clef: 'treble' }], measures: 1, meter: { beats: 4, beatType: 4 } });
const editorSource = { kind: 'editor' } as const;

test('draft and artifact storage preserve a native mixed project outside both full-score pitch ranges', async t => {
  const h = await setup(t), owner = mixedPitchBoundaryProject();
  const bytes = historicalProjectFile(owner);
  const id = 'mixed-pitch-boundaries';
  const draft = await createScoreDraft(h.directory, h.sessionId, { id, document: owner, original: { name: 'Wind.musicxml', mediaType: 'application/vnd.recordare.musicxml+xml', bytes } });
  assert.equal(draft.title, 'Wind duet');
  assert.deepEqual((await readStoredScoreDraft(h.directory, h.sessionId, id)).document, owner);
  assert.deepEqual((await readScoreOriginal(h.directory, h.sessionId, id))!.bytes, bytes);
  const artifact = await publishScoreDraftVersion(h.directory, h.sessionId, id, { expectedRevision: owner.revision, label: 'Wind duet' });
  assert.deepEqual([artifact.title, artifact.partCount, artifact.measureCount, artifact.noteCount], ['Wind duet', 2, 1, 2]);
  assert.deepEqual((await readStoredScoreArtifact(h.directory, h.sessionId, artifact.id)).document, owner);
  assert.deepEqual((await readScoreArtifactOriginal(h.directory, h.sessionId, artifact.id))!.bytes, bytes);
});

test('versioned endpoint routes survive draft publication, artifact reopening and further edits while retaining original MIDI bytes', async t => {
  const h = await setup(t), bytes = portSourceBytes();
  const initial = (await importMidiScore(bytes, { title: 'Port routes', grid: '1/16' })).document;
  const note = inspectScoreDocument(initial).notes.find(value => value.midiPitch === 60)!;
  const editor = await createScoreEditor(initial);
  await createScoreDraft(h.directory, h.sessionId, { id: 'ports', document: initial, original: { name: 'ports.mid', mediaType: 'audio/midi', bytes } });
  const moved = (await editor.apply(parseScoreEdits([{ type: 'transform-events', mode: 'move', noteIds: [note.id], anchorNoteId: note.id,
    target: { partId: note.partId, sharedAt: '7/4' } }]), 0)).document;
  assert.equal(midiPerformance(moved).version, 2);
  await saveScoreDraft(h.directory, h.sessionId, 'ports', { expectedRevision: 0, document: moved });
  assert.deepEqual((await readScoreDraft(h.directory, h.sessionId, 'ports')).document, moved);
  const artifact = await publishScoreDraftVersion(h.directory, h.sessionId, 'ports', { expectedRevision: 1, label: 'Across port boundary' });
  const material = await readScoreArtifact(h.directory, h.sessionId, artifact.id);
  assert.deepEqual(material.document, moved);
  assert.deepEqual((await readScoreArtifactOriginal(h.directory, h.sessionId, artifact.id))!.bytes, Buffer.from(bytes));
  const decoded = parseMidiPerformance(await exportScoreMidi(material.document));
  assert.deepEqual(noteValues(decoded).find(value => value.pitch === 60), { trackId: 'track-0', channel: 1, port: 3, pitch: 60, startTick: 840, endTick: 1080, velocity: 91, releaseVelocity: 37 });
  const reopened = await openScoreArtifactDraft(h.directory, h.sessionId, artifact.id);
  const continued = (await (await createScoreEditor(reopened.document)).apply(parseScoreEdits([{ type: 'transform-events', mode: 'move', noteIds: [note.id], anchorNoteId: note.id,
    target: { partId: note.partId, sharedAt: '3' } }]), reopened.document.revision)).document;
  await saveScoreDraft(h.directory, h.sessionId, reopened.summary.id, { expectedRevision: reopened.document.revision, document: continued });
  const latest = (await readScoreDraft(h.directory, h.sessionId, reopened.summary.id)).document;
  assert.equal(midiPerformance(latest).version, 2);
  assert.equal(noteValues(parseMidiPerformance(await exportScoreMidi(latest))).find(value => value.pitch === 60)!.port, 4);
  assert.deepEqual((await readScoreArtifact(h.directory, h.sessionId, artifact.id)).document, moved);
});

test('immutable artifacts retain complete MIDI backing and originals with exact retry identity', async t => {
  const h = await setup(t), bytes = midiBytes({ tracks: [noteTrack({ pitch: 60 })] });
  const { document } = await importMidiScore(bytes, { title: 'Performance' });
  const input = { id: 'score-fixed', document, label: 'Performance', source: editorSource, original: { name: 'source.mid', mediaType: 'audio/midi', bytes } };
  const artifact = await saveScoreArtifact(h.directory, h.sessionId, input);
  assert.deepEqual(await saveScoreArtifact(h.directory, h.sessionId, input), artifact);
  assert.deepEqual((await readScoreArtifact(h.directory, h.sessionId, artifact.id)).document, document);
  assert.deepEqual((await readScoreArtifactOriginal(h.directory, h.sessionId, artifact.id))!.bytes, Buffer.from(bytes));
  await assert.rejects(saveScoreArtifact(h.directory, h.sessionId, { ...input, label: 'Different' }));
  await assert.rejects(saveScoreArtifact(h.directory, h.sessionId, { ...input, document: { ...document, revision: 1 } }));
  assert.equal((await listScoreArtifacts(h.directory, h.sessionId)).artifacts.length, 1);
});

test('publication, inspection and reopening retain a large original without allocating its full length', async t => {
  const h = await setup(t), document = emptyScore();
  const bytes = Buffer.from(document.xml.replace('</score-partwise>', `<!--${'x'.repeat(1024 * 1024)}--></score-partwise>`));
  const draft = await createScoreDraft(h.directory, h.sessionId, { id: 'draft', document,
    original: { bytes, name: 'source.musicxml', mediaType: 'application/xml' } });
  const ownerCount = async () => (await listStoredEntries(h.directory)).filter(entry => entry.sha256 === draft.original!.sha256).length;
  const allocate = Buffer.allocUnsafe;
  const allocations = t.mock.method(Buffer, 'allocUnsafe', (size: number) => {
    assert.ok(size < bytes.length, 'Original verification must use bounded buffers');
    return allocate(size);
  });
  const publish = () => publishScoreDraftVersion(h.directory, h.sessionId, draft.id, { expectedRevision: 0, label: 'Sketch' });
  const artifact = await publish();
  assert.equal((await publish()).id, artifact.id);
  assert.deepEqual((await readScoreArtifact(h.directory, h.sessionId, artifact.id)).document, document);
  assert.equal(await ownerCount(), 2);
  await deleteScoreDraft(h.directory, h.sessionId, draft.id);
  assert.equal(await ownerCount(), 1);
  const reopened = await openScoreArtifactDraft(h.directory, h.sessionId, artifact.id);
  assert.deepEqual(reopened.document, document);
  assert.deepEqual(reopened.summary.original, draft.original);
  assert.equal(await ownerCount(), 2);
  allocations.mock.restore();
  assert.deepEqual((await readScoreArtifactOriginal(h.directory, h.sessionId, artifact.id))!.bytes, bytes);
  await deleteStoredSessionArtifacts(h.directory, h.sessionId, { artifact: { kind: 'score', id: artifact.id }, scope: 'version' }, () => {});
  assert.equal(await ownerCount(), 1);
  assert.deepEqual((await readScoreOriginal(h.directory, h.sessionId, reopened.summary.id))!.bytes, bytes);
});

test('same-size original corruption blocks publication and opening despite intact SQLite metadata', async t => {
  const h = await setup(t), document = emptyScore(), bytes = Buffer.from(document.xml);
  const original = { bytes, name: 'source.musicxml', mediaType: 'application/xml' };
  const draft = await createScoreDraft(h.directory, h.sessionId, { id: 'draft', document, original });
  const path = join(h.directory, MEDIA_DIRECTORY_NAME, draft.original!.sha256);
  const corrupt = Buffer.from(bytes); corrupt[corrupt.length - 2] = corrupt[corrupt.length - 2]! ^ 1;
  const publish = () => publishScoreDraftVersion(h.directory, h.sessionId, draft.id, { expectedRevision: 0, label: 'Sketch' });
  await fs.writeFile(path, corrupt);
  await assert.rejects(publish());
  assert.deepEqual(await listStoredEntries(h.directory, SCORE_ARTIFACT_ROOT), []);
  assert.equal((await readScoreDraft(h.directory, h.sessionId, draft.id)).summary.pendingPublication, undefined);
  await fs.writeFile(path, bytes);
  const artifact = await publish();
  await fs.writeFile(path, corrupt);
  await assert.rejects(publish());
  await assert.rejects(readScoreArtifact(h.directory, h.sessionId, artifact.id));
  await assert.rejects(openScoreArtifactDraft(h.directory, h.sessionId, artifact.id));
  await assert.rejects(readScoreArtifactOriginal(h.directory, h.sessionId, artifact.id));
});

test('empty scores publish idempotently and preserve deleted lineage and exact opening semantics', async t => {
  const h = await setup(t), document = emptyScore();
  await createScoreDraft(h.directory, h.sessionId, { id: 'draft', document });
  const publish = () => publishScoreDraftVersion(h.directory, h.sessionId, 'draft', { expectedRevision: 0, label: 'Sketch' });
  const [first, same] = await Promise.all([publish(), publish()]);
  assert.equal(first.id, same.id); assert.equal(first.noteCount, 0);
  const reopened = await openScoreArtifactDraft(h.directory, h.sessionId, first.id);
  assert.equal(reopened.summary.id, 'draft');
  await saveScoreDraft(h.directory, h.sessionId, 'draft', { expectedRevision: 0, document: { ...document, revision: 1 } });
  const separate = await openScoreArtifactDraft(h.directory, h.sessionId, first.id);
  assert.notEqual(separate.summary.id, 'draft'); assert.deepEqual(separate.document, document);
  const second = await publishScoreDraftVersion(h.directory, h.sessionId, 'draft', { expectedRevision: 1, label: 'Next' });
  assert.deepEqual(second.version, { groupId: first.id, number: 2, derivedFromId: first.id });
  assert.equal((await readScoreArtifact(h.directory, h.sessionId, first.id)).document.revision, 0);
  await deleteStoredSessionArtifacts(h.directory, h.sessionId, { artifact: { kind: 'score', id: second.id }, scope: 'group' }, () => {});
  const third = await publishScoreDraftVersion(h.directory, h.sessionId, 'draft', { expectedRevision: 1, label: 'Third' });
  assert.deepEqual(third.version, { groupId: first.id, number: 3, derivedFromId: second.id });
});

for (const phase of ['pending', 'original', 'owner', 'finish'] as const) test(`unknown ${phase} commit reconciles without accidental republishing`, async t => {
  const h = await setup(t), document = emptyScore(), bytes = Buffer.from(document.xml);
  await createScoreDraft(h.directory, h.sessionId, { id: 'draft', document, original: { bytes, name: 'source.musicxml', mediaType: 'application/xml' } });
  let fired = false;
  const restore = interceptStoredWrites(t, { afterCommit(writes) {
    if (fired) return;
    const hit = writes.some(write => {
      if (phase === 'original') return write.key.startsWith(SCORE_ARTIFACT_ROOT) && write.key.includes('/originals/');
      if (phase === 'owner') return write.key.includes('/versions/');
      if (!write.key.endsWith('/drafts/draft.jsonl')) return false;
      const summary = JSON.parse(write.bytes.toString().split('\n')[0]!);
      return phase === 'pending' ? Boolean(summary.pendingPublication) : Boolean(summary.lastPublished) && !summary.pendingPublication;
    });
    if (hit) { fired = true; throw new Error('lost commit acknowledgement'); }
  } });
  await assert.rejects(publishScoreDraftVersion(h.directory, h.sessionId, 'draft', { expectedRevision: 0, label: 'Sketch' }), StorageCommitOutcomeUnknownError);
  restore(); assert.ok(fired);
  const committed = phase === 'owner' || phase === 'finish';
  const result = await reconcileScoreDraftPublication(h.directory, h.sessionId, 'draft');
  assert.equal(result.status, committed ? 'published' : 'not-published');
  assert.equal((await listScoreArtifacts(h.directory, h.sessionId)).artifacts.length, committed ? 1 : 0);
  const references = (await listStoredEntries(h.directory)).filter(entry => entry.sha256 === result.summary.original?.sha256);
  assert.equal(references.length, committed ? 2 : 1);
  assert.deepEqual((await readScoreOriginal(h.directory, h.sessionId, 'draft'))!.bytes, bytes);
  assert.equal((await readScoreDraft(h.directory, h.sessionId, 'draft')).summary.pendingPublication, undefined);
  await saveScoreDraft(h.directory, h.sessionId, 'draft', { expectedRevision: 0, document: { ...document, revision: 1 } });
});

test('reopening an original rechecks scope before reference registration and recovers the committed draft on retry', async t => {
  const h = await setup(t), document = emptyScore(), bytes = Buffer.from(document.xml);
  const artifact = await saveScoreArtifact(h.directory, h.sessionId, { document, label: 'Sketch', source: editorSource,
    original: { bytes, name: 'source.musicxml', mediaType: 'application/xml' } });
  let current = true;
  const reopen = () => openScoreArtifactDraft(h.directory, h.sessionId, artifact.id, { projectKey: 'set',
    assertCurrent() { if (!current) throw new Error('owner changed'); } });
  const interception = interceptStoredMutationSetup(t, key => key.startsWith(SCORE_DRAFT_ROOT) && key.includes('/drafts/'), () => { current = false; });
  await assert.rejects(reopen(), /owner changed/);
  interception.restore(); assert.ok(interception.fired());
  assert.deepEqual(await listStoredEntries(h.directory, SCORE_DRAFT_ROOT), []);
  current = true;

  const restore = interceptStoredWrites(t, { afterCommit(writes) {
    if (writes.some(write => write.key.startsWith(SCORE_DRAFT_ROOT) && write.key.includes('/drafts/'))) throw new Error('lost draft acknowledgment');
  } });
  await assert.rejects(reopen(), StorageCommitOutcomeUnknownError);
  restore();
  const draft = await reopen();
  assert.deepEqual(await listScoreDrafts(h.directory, h.sessionId), [draft.summary]);
  assert.deepEqual((await readScoreOriginal(h.directory, h.sessionId, draft.summary.id))!.bytes, bytes);
});

test('a lost original reference acknowledgment retries one working copy and reopening an edited draft creates another', async t => {
  const h = await setup(t), document = emptyScore(), bytes = Buffer.from(document.xml);
  const artifact = await saveScoreArtifact(h.directory, h.sessionId, { document, label: 'Sketch', source: editorSource,
    original: { bytes, name: 'source.musicxml', mediaType: 'application/xml' } });
  const reopen = () => openScoreArtifactDraft(h.directory, h.sessionId, artifact.id);
  const references = async () => (await listStoredEntries(h.directory)).filter(entry => entry.sha256 === artifact.original!.sha256);
  let committedOriginal: string | undefined;
  const restore = interceptStoredWrites(t, { afterCommit(writes) {
    const original = writes.find(write => write.key.startsWith(SCORE_DRAFT_ROOT) && write.key.includes('/originals/'));
    if (original) {
      committedOriginal = original.key;
      throw new Error('lost original reference acknowledgment');
    }
  } });
  await assert.rejects(reopen(), StorageCommitOutcomeUnknownError);
  restore(); assert.ok(committedOriginal);
  const draft = await reopen();
  assert.deepEqual(draft.document, document);
  assert.equal((await references()).length, 2);
  assert.ok((await references()).some(entry => entry.key === committedOriginal && entry.key.endsWith(`/${draft.summary.id}.bin`)));
  assert.deepEqual((await readScoreOriginal(h.directory, h.sessionId, draft.summary.id))!.bytes, bytes);

  const changed = { ...draft.document, revision: 1 };
  await saveScoreDraft(h.directory, h.sessionId, draft.summary.id, { document: changed, expectedRevision: 0 });
  const fresh = await reopen();
  assert.notEqual(fresh.summary.id, draft.summary.id);
  assert.deepEqual(fresh.document, document);
  assert.deepEqual((await readScoreDraft(h.directory, h.sessionId, draft.summary.id)).document, changed);
  assert.equal((await references()).length, 3);
  await deleteStoredSessionArtifacts(h.directory, h.sessionId, { artifact: { kind: 'score', id: artifact.id }, scope: 'version' }, () => {});
  assert.deepEqual((await readScoreOriginal(h.directory, h.sessionId, fresh.summary.id))!.bytes, bytes);
  await deleteScoreDraft(h.directory, h.sessionId, draft.summary.id);
  await deleteScoreDraft(h.directory, h.sessionId, fresh.summary.id);
  assert.deepEqual(await references(), []);
  await assert.rejects(fs.stat(join(h.directory, MEDIA_DIRECTORY_NAME, artifact.original!.sha256)), { code: 'ENOENT' });
});

test('a legacy inline original is retained with its draft and both references roll back together on a failed reopen', async t => {
  const h = await setup(t), document = emptyScore(), bytes = Buffer.from(document.xml);
  const artifact = await saveScoreArtifact(h.directory, h.sessionId, { document, label: 'Sketch', source: editorSource,
    original: { bytes, name: 'source.musicxml', mediaType: 'application/xml' } });
  await writeStoredBytes(h.directory, `${SCORE_ARTIFACT_ROOT}/${h.sessionId}/originals/${artifact.id}.bin`, bytes);
  const media = join(h.directory, MEDIA_DIRECTORY_NAME, artifact.original!.sha256);
  await assert.rejects(fs.stat(media), { code: 'ENOENT' });
  const reopen = () => openScoreArtifactDraft(h.directory, h.sessionId, artifact.id);
  let insertedReference = false;
  const restore = interceptStoredWrites(t, { beforeWrite(write) {
    if (!write.key.startsWith(SCORE_DRAFT_ROOT)) return;
    if (write.key.includes('/originals/')) insertedReference = true;
    if (write.key.includes('/drafts/')) throw new Error('draft publication failed');
  } });
  await assert.rejects(reopen(), /draft publication failed/);
  restore(); assert.ok(insertedReference);
  assert.deepEqual(await listStoredEntries(h.directory, SCORE_DRAFT_ROOT), []);
  await assert.rejects(fs.stat(media), { code: 'ENOENT' });
  assert.deepEqual((await readScoreArtifactOriginal(h.directory, h.sessionId, artifact.id))!.bytes, bytes);
  const draft = await reopen();
  assert.deepEqual(draft.document, document);
  assert.deepEqual(await fs.readFile(media), bytes);
  assert.deepEqual((await readScoreOriginal(h.directory, h.sessionId, draft.summary.id))!.bytes, bytes);
});

test('known owner failure clears the reservation and later editing publishes a fresh version', async t => {
  const h = await setup(t), document = emptyScore();
  await createScoreDraft(h.directory, h.sessionId, { id: 'draft', document });
  const restore = interceptStoredWrites(t, { beforeWrite(write) { if (write.key.includes('/versions/')) throw new Error('owner failed'); } });
  await assert.rejects(publishScoreDraftVersion(h.directory, h.sessionId, 'draft', { expectedRevision: 0, label: 'Sketch' }), /owner failed/);
  restore();
  assert.equal((await readScoreDraft(h.directory, h.sessionId, 'draft')).summary.pendingPublication, undefined);
  assert.equal((await listScoreArtifacts(h.directory, h.sessionId)).artifacts.length, 0);
  await saveScoreDraft(h.directory, h.sessionId, 'draft', { expectedRevision: 0, document: { ...document, revision: 1 } });
  const saved = await publishScoreDraftVersion(h.directory, h.sessionId, 'draft', { expectedRevision: 1, label: 'Edited' });
  assert.equal(saved.documentRevision, 1); assert.equal(saved.version.number, 1);
});

test('failed draft finishing recovers a deleted reserved publication without reviving it', async t => {
  const h = await setup(t), document = emptyScore();
  await createScoreDraft(h.directory, h.sessionId, { id: 'draft', document });
  const restore = interceptStoredWrites(t, { beforeWrite(write) {
    if (!write.key.endsWith('/drafts/draft.jsonl')) return;
    const summary = JSON.parse(write.bytes.toString().split('\n')[0]!);
    if (summary.lastPublished && !summary.pendingPublication) throw new Error('finish failed');
  } });
  await assert.rejects(publishScoreDraftVersion(h.directory, h.sessionId, 'draft', { expectedRevision: 0, label: 'Sketch' }), /finish failed/);
  restore();
  const pending = (await readScoreDraft(h.directory, h.sessionId, 'draft')).summary.pendingPublication!;
  assert.ok(pending);
  await assert.rejects(saveScoreDraft(h.directory, h.sessionId, 'draft', { expectedRevision: 0, document: { ...document, revision: 1 } }), /pending/);
  await deleteStoredSessionArtifacts(h.directory, h.sessionId, { artifact: { kind: 'score', id: pending.id }, scope: 'version' }, () => {});
  const result = await reconcileScoreDraftPublication(h.directory, h.sessionId, 'draft');
  assert.equal(result.status, 'deleted'); assert.equal(result.summary.lastPublished!.id, pending.id);
  assert.equal((await listScoreArtifacts(h.directory, h.sessionId)).artifacts.length, 0);
  const next = await publishScoreDraftVersion(h.directory, h.sessionId, 'draft', { expectedRevision: 0, label: 'Next' });
  assert.equal(next.version.number, 2); assert.equal(next.version.derivedFromId, pending.id);
});

test('branches share increasing work versions and reject mismatched retry ancestry or source', async t => {
  const h = await setup(t), document = emptyScore();
  const first = await saveScoreArtifact(h.directory, h.sessionId, { id: 'root', document, label: 'Root', source: editorSource });
  const input = { id: 'branch-a', document: { ...document, revision: 1 }, label: 'A', source: { kind: 'model', profileId: 'p1', model: 'model' } as const, revisionOf: first.id };
  const a = await saveScoreArtifact(h.directory, h.sessionId, input);
  const b = await saveScoreArtifact(h.directory, h.sessionId, { ...input, id: 'branch-b', label: 'B' });
  assert.deepEqual(a.version, { groupId: 'root', number: 2, derivedFromId: 'root' });
  assert.deepEqual(b.version, { groupId: 'root', number: 3, derivedFromId: 'root' });
  await assert.rejects(saveScoreArtifact(h.directory, h.sessionId, { ...input, revisionOf: b.id }));
  await assert.rejects(saveScoreArtifact(h.directory, h.sessionId, { ...input, source: editorSource }));
});

test('authoring inherits only the exact saved version while direct revision saves accept their own original', async t => {
  const h = await setup(t), document = emptyScore(), bytes = Buffer.from(document.xml);
  const original = { name: 'source.musicxml', mediaType: 'application/xml', bytes };
  const base = await saveScoreArtifact(h.directory, h.sessionId, { document, label: 'Root', source: editorSource, original });
  const input = { id: 'revision', document: { ...document, revision: 1 }, label: 'Revision', source: editorSource };
  const stale = { ...base, original: { ...base.original!, sha256: '0'.repeat(64) } };
  await assert.rejects(saveScoreArtifact(h.directory, h.sessionId, { ...input, revisionOf: stale }));
  const foreign = await createSession(h.directory, { title: '', projectKey: 'set', scope: { kind: 'track', identity: '10', label: 'Keys' } });
  await assert.rejects(saveScoreArtifact(h.directory, foreign.id, { ...input, revisionOf: base }));

  const supplied = { ...original, name: 'copy.musicxml', bytes: Buffer.concat([bytes, Buffer.from('\n')]) };
  const uploaded = { ...input, id: 'with-upload', revisionOf: base.id, original: supplied };
  const direct = await saveScoreArtifact(h.directory, h.sessionId, uploaded);
  assert.deepEqual(await saveScoreArtifact(h.directory, h.sessionId, uploaded), direct);
  assert.deepEqual((await readScoreArtifactOriginal(h.directory, h.sessionId, direct.id))!.bytes, supplied.bytes);
  const withoutUpload = await saveScoreArtifact(h.directory, h.sessionId, { ...input, id: 'without-upload', revisionOf: base.id });
  assert.equal(withoutUpload.original, undefined);

  const revise = () => saveScoreArtifact(h.directory, h.sessionId, { ...input, revisionOf: base });
  const revision = await revise();
  await deleteStoredSessionArtifacts(h.directory, h.sessionId, { artifact: { kind: 'score', id: base.id }, scope: 'version' }, () => {});
  assert.deepEqual(await revise(), revision);
  assert.deepEqual((await readScoreArtifactOriginal(h.directory, h.sessionId, revision.id))!.bytes, bytes);
});


test('score metadata publication rechecks ownership at the final SQLite mutation', async t => {
  const h = await setup(t), document = emptyScore();
  let current = true;
  const interception = interceptStoredMutationSetup(t, key => key.endsWith('/versions/guarded.json'), () => { current = false; });
  await assert.rejects(saveScoreArtifact(h.directory, h.sessionId, { id: 'guarded', document, label: 'Guarded', source: editorSource,
    assertCurrent() { if (!current) throw new Error('owner changed'); } }), /owner changed/);
  interception.restore(); assert.ok(interception.fired());
  assert.deepEqual(await listStoredEntries(h.directory, 'live-smith-score-artifacts'), []);
  await assert.rejects(saveScoreArtifact(h.directory, h.sessionId, { document, label: 'Wrong set', source: editorSource, projectKey: 'other' }));
  await setSessionArchived(h.directory, h.sessionId, true);
  await assert.rejects(saveScoreArtifact(h.directory, h.sessionId, { document, label: 'Archived', source: editorSource }));
});

test('unconfirmed direct owner publication retries one exact artifact with the original actor', async t => {
  const h = await setup(t), document = emptyScore();
  const input = { id: 'reserved', document, label: 'Reserved', source: { kind: 'mcp', clientId: 'client', clientName: 'Writer' } as const };
  let fired = false;
  const restore = interceptStoredWrites(t, { afterCommit(writes) {
    if (!fired && writes.some(write => write.key.endsWith('/versions/reserved.json'))) { fired = true; throw new Error('lost owner acknowledgement'); }
  } });
  await assert.rejects(saveScoreArtifact(h.directory, h.sessionId, input), StorageCommitOutcomeUnknownError);
  restore();
  const artifact = await saveScoreArtifact(h.directory, h.sessionId, input);
  assert.deepEqual(artifact.source, input.source);
  assert.equal((await listScoreArtifacts(h.directory, h.sessionId)).artifacts.length, 1);
  await assert.rejects(saveScoreArtifact(h.directory, h.sessionId, { ...input, source: editorSource }));
});

test('lost pending cleanup acknowledgement permits recovery and subsequent editing', async t => {
  const h = await setup(t), document = emptyScore();
  await createScoreDraft(h.directory, h.sessionId, { id: 'draft', document });
  let ownerFailed = false, cleanupFailed = false;
  const restore = interceptStoredWrites(t, {
    beforeWrite(write) { if (write.key.includes('/versions/')) { ownerFailed = true; throw new Error('owner failed'); } },
    afterCommit(writes) {
      if (!ownerFailed || cleanupFailed) return;
      if (writes.some(write => write.key.endsWith('/drafts/draft.jsonl') && !JSON.parse(write.bytes.toString().split('\n')[0]!).pendingPublication)) {
        cleanupFailed = true; throw new Error('cleanup acknowledgement lost');
      }
    },
  });
  await assert.rejects(publishScoreDraftVersion(h.directory, h.sessionId, 'draft', { expectedRevision: 0, label: 'Sketch' }), StorageCommitOutcomeUnknownError);
  restore(); assert.ok(ownerFailed && cleanupFailed);
  assert.equal((await reconcileScoreDraftPublication(h.directory, h.sessionId, 'draft')).status, 'not-published');
  await saveScoreDraft(h.directory, h.sessionId, 'draft', { expectedRevision: 0, document: { ...document, revision: 1 } });
  assert.equal((await listScoreArtifacts(h.directory, h.sessionId)).artifacts.length, 0);
});

test('deleted Session prevents pending recovery from publishing or preserving a new owner', async t => {
  const h = await setup(t), document = emptyScore();
  await createScoreDraft(h.directory, h.sessionId, { id: 'draft', document });
  let interrupted = false;
  const restore = interceptStoredWrites(t, { afterCommit(writes) {
    if (!interrupted && writes.some(write => write.key.endsWith('/drafts/draft.jsonl'))) { interrupted = true; throw new Error('lost reservation acknowledgement'); }
  } });
  await assert.rejects(publishScoreDraftVersion(h.directory, h.sessionId, 'draft', { expectedRevision: 0, label: 'Sketch' }), StorageCommitOutcomeUnknownError);
  restore(); await deleteSession(h.directory, h.sessionId);
  await assert.rejects(reconcileScoreDraftPublication(h.directory, h.sessionId, 'draft'));
  await assert.rejects(publishScoreDraftVersion(h.directory, h.sessionId, 'draft', { expectedRevision: 0, label: 'Sketch' }));
  assert.deepEqual(await listStoredEntries(h.directory, 'live-smith-score-artifacts'), []);
});

test('lineage rejects a mismatching deletion version instead of trusting missing metadata', async t => {
  const h = await setup(t), document = emptyScore();
  await createScoreDraft(h.directory, h.sessionId, { id: 'draft', document });
  const artifact = await publishScoreDraftVersion(h.directory, h.sessionId, 'draft', { expectedRevision: 0, label: 'Sketch' });
  await deleteStoredSessionArtifacts(h.directory, h.sessionId, { artifact: { kind: 'score', id: artifact.id }, scope: 'version' }, () => {});
  const deletion = await readSessionArtifactDeletions(h.directory, h.sessionId);
  const entry = (await listStoredEntries(h.directory, 'live-smith-artifact-deletions'))[0]!;
  const prior = await readStoredBytes(h.directory, entry.key);
  deletion[0]!.version = { groupId: 'different', number: 2 };
  await writeStoredBytes(h.directory, entry.key, Buffer.from(JSON.stringify(deletion)));
  await assert.rejects(publishScoreDraftVersion(h.directory, h.sessionId, 'draft', { expectedRevision: 0, label: 'Wrong lineage' }), /lineage/);
  await writeStoredBytes(h.directory, entry.key, prior);
  assert.equal((await publishScoreDraftVersion(h.directory, h.sessionId, 'draft', { expectedRevision: 0, label: 'Valid lineage' })).version.number, 2);
});

test('model score provenance accepts the existing bounded model identifier contract', async t => {
  const h = await setup(t), document = emptyScore(), model = 'family/'.repeat(40);
  const source = { kind: 'model', profileId: 'profile', model } as const;
  const artifact = await saveScoreArtifact(h.directory, h.sessionId, { document, label: 'Model score', source });
  assert.deepEqual((await readScoreArtifact(h.directory, h.sessionId, artifact.id)).artifact.source, source);
});

async function legacyAnnotationArtifact(t:test.TestContext){
  const h=await setup(t),base=emptyScore(),document={...base,xml:base.xml.replace('version="4.0"','version="3.0"').replace('</attributes>','</attributes><direction><direction-type><words>old annotation</words></direction-type></direction>')};
  const original=Buffer.from(document.xml),saved=await saveScoreArtifact(h.directory,h.sessionId,{id:'legacy',document,label:'Legacy',source:editorSource,original:{name:'legacy.musicxml',mediaType:'application/vnd.recordare.musicxml+xml',bytes:original}});
  const bytes=Buffer.from(JSON.stringify(document)),sha256=createHash('sha256').update(bytes).digest('hex'),artifact={...saved,sha256,byteLength:bytes.length};
  const root=`live-smith-score-artifacts/${h.sessionId}`;
  await writeStoredBytes(h.directory,`${root}/documents/legacy.json`,bytes,{storage:'file'});
  await writeStoredBytes(h.directory,`${root}/versions/legacy.json`,Buffer.from(JSON.stringify(artifact)));
  return {...h,document,bytes,artifact,original,root};
}

test('legacy canonical artifact bytes reuse the same draft and unchanged publication after annotation admission',async t=>{
  const h=await legacyAnnotationArtifact(t),first=await openScoreArtifactDraft(h.directory,h.sessionId,h.artifact.id),second=await openScoreArtifactDraft(h.directory,h.sessionId,h.artifact.id);
  assert.equal(second.summary.id,first.summary.id);
  const published=await publishScoreDraftVersion(h.directory,h.sessionId,first.summary.id,{expectedRevision:0,label:'Legacy'});assert.equal(published.id,h.artifact.id);
  assert.deepEqual(await readStoredBytes(h.directory,`${h.root}/documents/legacy.json`),h.bytes);assert.equal((await readScoreArtifact(h.directory,h.sessionId,'legacy')).artifact.sha256,h.artifact.sha256);
  assert.deepEqual((await readScoreArtifactOriginal(h.directory,h.sessionId,'legacy'))!.bytes,h.original);
});

test('legacy pending-publication hash verifies its stored body and reconciles the unchanged reserved owner',async t=>{
  const h=await legacyAnnotationArtifact(t),draft=await openScoreArtifactDraft(h.directory,h.sessionId,'legacy');
  const key=`live-smith-score-drafts/${h.sessionId}/drafts/${draft.summary.id}.jsonl`;
  const summary={...draft.summary,pendingPublication:{id:'legacy',label:h.artifact.label,createdAt:h.artifact.createdAt,documentRevision:0,sha256:h.artifact.sha256}};
  delete summary.lastPublished;
  const header=Buffer.from(JSON.stringify(summary)+'\n');
  const altered=Buffer.from(h.bytes.toString().replace('old annotation','changed annotation'));
  await writeStoredBytes(h.directory,key,Buffer.concat([header,altered]),{storage:'file'});
  await assert.rejects(reconcileScoreDraftPublication(h.directory,h.sessionId,draft.summary.id),/Saved score draft/);
  await writeStoredBytes(h.directory,key,Buffer.concat([header,h.bytes]),{storage:'file'});
  const reconciled=await reconcileScoreDraftPublication(h.directory,h.sessionId,draft.summary.id);assert.equal(reconciled.status,'published');assert.equal(reconciled.artifact!.id,'legacy');
  const published=await publishScoreDraftVersion(h.directory,h.sessionId,draft.summary.id,{expectedRevision:0,label:'Legacy'});assert.equal(published.id,'legacy');
  assert.deepEqual(await readStoredBytes(h.directory,`${h.root}/documents/legacy.json`),h.bytes);
  assert.deepEqual((await readScoreArtifactOriginal(h.directory,h.sessionId,'legacy'))!.bytes,h.original);
});

test('legacy unpublished reservation clears against verified old body without changing retained original or artifact bytes',async t=>{
  const h=await legacyAnnotationArtifact(t),draft=await openScoreArtifactDraft(h.directory,h.sessionId,'legacy');
  const key=`live-smith-score-drafts/${h.sessionId}/drafts/${draft.summary.id}.jsonl`;
  const summary={...draft.summary,pendingPublication:{id:'old-reserved',label:'Legacy',createdAt:h.artifact.createdAt,documentRevision:0,sha256:h.artifact.sha256,base:{id:'legacy',version:h.artifact.version}}};
  await writeStoredBytes(h.directory,key,Buffer.concat([Buffer.from(JSON.stringify(summary)+'\n'),h.bytes]),{storage:'file'});
  const reconciled=await reconcileScoreDraftPublication(h.directory,h.sessionId,draft.summary.id);assert.equal(reconciled.status,'not-published');assert.equal(reconciled.summary.pendingPublication,undefined);
  const published=await publishScoreDraftVersion(h.directory,h.sessionId,draft.summary.id,{expectedRevision:0,label:'Legacy'});assert.equal(published.id,'legacy');
  assert.deepEqual(await readStoredBytes(h.directory,`${h.root}/documents/legacy.json`),h.bytes);assert.equal((await readScoreArtifact(h.directory,h.sessionId,'legacy')).artifact.sha256,h.artifact.sha256);
  assert.deepEqual((await readScoreArtifactOriginal(h.directory,h.sessionId,'legacy'))!.bytes,h.original);
});

test('published cue edits preserve original MIDI attachment bytes and the restorable performance backing', async t => {
  const h = await setup(t), bytes = portSourceBytes();
  const initial = (await importMidiScore(bytes, { title: 'Original take', grid: '1/16' })).document;
  const id = inspectScoreDocument(initial).notes.find(note => note.midiPitch === 60)!.id;
  const editor = await createScoreEditor(initial);
  await createScoreDraft(h.directory, h.sessionId, { id: 'cue-take', document: initial, original: { name: 'take.mid', mediaType: 'audio/midi', bytes } });
  const cue = (await editor.apply([{ type: 'set-cue', noteId: id, enabled: true }], 0)).document;
  await saveScoreDraft(h.directory, h.sessionId, 'cue-take', { expectedRevision: 0, document: cue });
  const published = await publishScoreDraftVersion(h.directory, h.sessionId, 'cue-take', { expectedRevision: 1, label: 'Cued take' });
  const material = await readScoreArtifact(h.directory, h.sessionId, published.id);
  assert.equal(inspectScoreDocument(material.document).notes.find(note => note.id === id)!.cue, true);
  assert.deepEqual(midiPerformance(material.document), midiPerformance(initial));
  assert.deepEqual((await readScoreArtifactOriginal(h.directory, h.sessionId, published.id))!.bytes, Buffer.from(bytes));
  assert.deepEqual(noteValues(parseMidiPerformance(await exportScoreMidi(material.document))).map(note => note.pitch), [67]);
});
