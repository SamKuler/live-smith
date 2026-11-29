import { clipGroup, midiGroup } from '../score/support/performance.js';
import { readLeafDraft as readScoreDraft, readLeafArtifact as readScoreArtifact } from '../score/support/leaf-storage.js';
import { projectLinkedClip } from '../../src/score/linked-clip-projection.js';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHostAbortController } from '../../src/runtime/host.js';
import { createScoreDocument } from '../../src/score/document.js';
import { importMidiScore } from '../../src/score/midi.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { createSession, deleteSession } from '../../src/storage/sessions.js';
import { createScoreDraft, deleteScoreDraft, readScoreOriginal, saveScoreDraft } from '../../src/storage/score-drafts.js';
import { saveScoreArtifact, publishScoreDraftVersion, readScoreArtifactOriginal, SCORE_ARTIFACT_ROOT } from '../../src/storage/score-artifacts.js';
import { cloneLibraryMaterial, deleteLibraryMaterial, inspectLibraryMaterial, libraryScoreOriginal, listLibraryMaterials, saveLibraryMaterial } from '../../src/storage/material-library.js';
import { deleteStoredSessionArtifacts, reconcileSessionArtifactDeletions } from '../../src/storage/delete-artifacts.js';
import { readSessionStorageUsage } from '../../src/storage/session-usage.js';
import { listStoredEntries, removeStoredEntry, storedEntry, writeStoredBytes } from '../../src/storage/sqlite.js';
import { createSessionLifecycle } from '../../src/app/session/session-lifecycle.js';
import { sessionSummaries } from '../../src/app/context/session-context.js';
import { midiBytes, noteTrack } from '../attachments/support/midi-test-helpers.js';
import { interceptStoredWrites } from './support/sqlite-fault-test-helpers.js';
import { StorageCommitOutcomeUnknownError } from '../../src/storage/persistence.js';

async function setup(t: test.TestContext) {
  const directory = await fs.mkdtemp(join(tmpdir(), 'live-smith-score-material-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const newSession = () => createSession(directory, { title: '', projectKey: 'set', scope: { kind: 'track', identity: '10', label: 'Keys' } }, { transient: true });
  const session = await newSession(), target = await newSession(), signal = createHostAbortController().signal;
  const lifecycle = createSessionLifecycle({ storageDirectory: directory, withSessionMutation: async (_id, _signal, operation) => operation(), notifySessionStateChanged() {} });
  return { directory, session, target, signal, lifecycle, newSession };
}
const emptyScore = () => createScoreDocument({ title: 'Sketch', parts: [{ id: 'P1', name: 'Keys', presetId: 'treble-staff' }], measures: 1, meter: { beats: 4, beatType: 4 } });
const assertCurrent = () => {};

test('Clip performance survives draft revisions, retained favorites and an independent Session copy', async t => {
  const h = await setup(t);
  const notes = [
    { pitch: 60, startTime: -0.123456789012345, duration: 0.3, velocity: 72.25, muted: false,
      probability: 0.37, velocityDeviation: -4.25, releaseVelocity: 63.5, selected: true },
    { pitch: 67, startTime: 52.434004144743085, duration: 0.1 },
  ];
  const { document } = await importClipScore(notes, { title: 'Live phrase' });
  await createScoreDraft(h.directory, h.session.id, { id: 'clip-draft', document });
  assert.deepEqual((await readScoreDraft(h.directory, h.session.id, 'clip-draft')).document, document);
  const first = await publishScoreDraftVersion(h.directory, h.session.id, 'clip-draft', { expectedRevision: 0, label: 'Live phrase' });
  const favorite = await saveLibraryMaterial(h.directory, { sessionId: h.session.id, artifact: { kind: 'score', id: first.id }, signal: h.signal, assertCurrent });
  const editor = await createScoreEditor(document);
  const noteId = document.bindings.find(binding => binding.source.sourceId === clipGroup(document).sources[0]!.id)!.noteId;
  const changed = (await editor.apply([{ type: 'set-pitch', noteId, pitch: { step: 'D', octave: 4 } }], 0)).document;
  await saveScoreDraft(h.directory, h.session.id, 'clip-draft', { expectedRevision: 0, document: changed });
  const second = await publishScoreDraftVersion(h.directory, h.session.id, 'clip-draft', { expectedRevision: 1, label: 'Live phrase' });
  assert.equal(second.version.number, 2);
  assert.deepEqual((await readScoreArtifact(h.directory, h.session.id, first.id)).document, document);
  assert.deepEqual((await projectLinkedClip((await readScoreArtifact(h.directory, h.session.id, second.id)).document, 'clip', 'P1')).map(({ id: _id, ...note }) => note),
    [{ ...notes[0], pitch: 62 }, notes[1]]);
  await h.lifecycle.remove(h.session.id, h.signal, assertCurrent);
  const retained = await inspectLibraryMaterial(h.directory, favorite.id, h.signal);
  assert.ok('score' in retained);
  assert.deepEqual(retained.score.document, document);
  const copy = await cloneLibraryMaterial(h.directory, { id: favorite.id, sessionId: h.target.id, signal: h.signal, assertCurrent });
  await deleteLibraryMaterial(h.directory, favorite.id, assertCurrent);
  const reopened = (await readScoreArtifact(h.directory, h.target.id, copy.id)).document;
  assert.deepEqual(reopened, document);
  assert.deepEqual(clipGroup(reopened).sources.map(({ id: _id, ...note }) => note), notes);
});

test('score favorites retain complete documents and original ownership through source and copy deletion', async t => {
  const h = await setup(t), bytes = midiBytes({ tracks: [noteTrack({ pitch: 60 })] });
  const { document } = await importMidiScore(bytes, { title: 'Performance' });
  await createScoreDraft(h.directory, h.session.id, { id: 'draft', document, original: { bytes, name: 'source.mid', mediaType: 'audio/midi' } });
  const artifact = await publishScoreDraftVersion(h.directory, h.session.id, 'draft', { expectedRevision: 0, label: 'Performance' });
  const save = () => saveLibraryMaterial(h.directory, { sessionId: h.session.id, artifact: { kind: 'score', id: artifact.id }, signal: h.signal, assertCurrent });
  const favorite = await save(); assert.equal(favorite.kind, 'score'); assert.deepEqual(await save(), favorite);
  const page = await listLibraryMaterials(h.directory, { kind: 'score', offset: 0, signal: h.signal }); assert.deepEqual(page.entries, [favorite]);
  const use = () => cloneLibraryMaterial(h.directory, { id: favorite.id, sessionId: h.target.id, signal: h.signal, assertCurrent });
  const copy = await use(); assert.deepEqual(await use(), copy);
  const saved = await readScoreArtifact(h.directory, h.target.id, copy.id);
  assert.deepEqual(saved.document, document); assert.deepEqual(saved.artifact.version, { groupId: copy.id, number: 1 });
  assert.equal(saved.artifact.source.kind, 'library');
  const originalHash = artifact.original!.sha256;
  const originals = (await listStoredEntries(h.directory)).filter(entry => entry.sha256 === originalHash);
  assert.equal(originals.length, 4);
  const usage = await readSessionStorageUsage(h.directory); assert.equal(usage.available, true);
  if (usage.available) assert.ok(usage.media.some(media => media.bytes === bytes.length && media.retained && media.sessionIds.length === 2));
  await h.lifecycle.remove(h.session.id, h.signal, () => {});
  const detail = await inspectLibraryMaterial(h.directory, favorite.id, h.signal);
  assert.ok('score' in detail); assert.deepEqual(detail.score.document, document);
  assert.deepEqual((await libraryScoreOriginal(h.directory, favorite.id, h.signal))!.bytes, Buffer.from(bytes));
  await deleteStoredSessionArtifacts(h.directory, h.target.id, { artifact: copy, scope: 'version' }, assertCurrent);
  const fresh = await use(); assert.notEqual(fresh.id, copy.id); assert.deepEqual(await use(), fresh);
  await deleteLibraryMaterial(h.directory, favorite.id, assertCurrent);
  assert.deepEqual((await readScoreArtifact(h.directory, h.target.id, fresh.id)).document, document);
  assert.deepEqual((await readScoreArtifactOriginal(h.directory, h.target.id, fresh.id))!.bytes, Buffer.from(bytes));
});

test('deleting versions and drafts releases each independent original reference', async t => {
  const h = await setup(t), document = emptyScore(), bytes = Buffer.from(document.xml);
  await createScoreDraft(h.directory, h.session.id, { id: 'draft', document, original: { bytes, name: 'source.xml', mediaType: 'application/xml' } });
  const artifact = await publishScoreDraftVersion(h.directory, h.session.id, 'draft', { expectedRevision: 0, label: 'Sketch' });
  await deleteStoredSessionArtifacts(h.directory, h.session.id, { artifact: { kind: 'score', id: artifact.id }, scope: 'version' }, assertCurrent);
  assert.deepEqual((await readScoreOriginal(h.directory, h.session.id, 'draft'))!.bytes, bytes);
  assert.equal((await listStoredEntries(h.directory)).filter(entry => entry.sha256 === artifact.original!.sha256).length, 1);
  await deleteScoreDraft(h.directory, h.session.id, 'draft');
  assert.equal((await listStoredEntries(h.directory)).filter(entry => entry.sha256 === artifact.original!.sha256).length, 0);
});

test('original recovery works after document loss, while favorites refuse incomplete dual content', async t => {
  const h = await setup(t), document = emptyScore(), bytes = Buffer.from(document.xml);
  const artifact = await saveScoreArtifact(h.directory, h.session.id, { id: 'score-original', document, label: 'Original', source: { kind: 'editor' }, original: { bytes, name: 'source.xml', mediaType: 'application/xml' } });
  const favorite = await saveLibraryMaterial(h.directory, { sessionId: h.session.id, artifact: { kind: 'score', id: artifact.id }, signal: h.signal, assertCurrent });
  await writeStoredBytes(h.directory, `${SCORE_ARTIFACT_ROOT}/${h.session.id}/documents/${artifact.id}.json`, Buffer.from('{}'), { storage: 'file' });
  await assert.rejects(readScoreArtifact(h.directory, h.session.id, artifact.id));
  assert.deepEqual((await readScoreArtifactOriginal(h.directory, h.session.id, artifact.id))!.bytes, bytes);
  const libraryDocument = (await listStoredEntries(h.directory, 'live-smith-material-library')).find(entry => entry.key.endsWith('/content'))!;
  await removeStoredEntry(h.directory, libraryDocument.key);
  await assert.rejects(inspectLibraryMaterial(h.directory, favorite.id, h.signal));
  assert.deepEqual((await libraryScoreOriginal(h.directory, favorite.id, h.signal))!.bytes, bytes);
  const bad = await saveScoreArtifact(h.directory, h.session.id, { id: 'score-missing', document, label: 'Incomplete', source: { kind: 'editor' }, original: { bytes, name: 'source.xml', mediaType: 'application/xml' } });
  await removeStoredEntry(h.directory, `${SCORE_ARTIFACT_ROOT}/${h.session.id}/originals/${bad.id}.bin`);
  await assert.rejects(saveLibraryMaterial(h.directory, { sessionId: h.session.id, artifact: { kind: 'score', id: bad.id }, signal: h.signal, assertCurrent }));
  assert.equal((await listLibraryMaterials(h.directory, { offset: 0, signal: h.signal })).total, 1);
});

test('score-only Sessions count content and cleanup retries all artifact references', async t => {
  const h = await setup(t), document = emptyScore();
  const artifact = await saveScoreArtifact(h.directory, h.session.id, { id: 'score-only', document, label: 'Only score', source: { kind: 'editor' } });
  assert.equal((await sessionSummaries(h.directory, [h.session]))[0]!.hasContent, true);
  const usage = await readSessionStorageUsage(h.directory); assert.equal(usage.available, true);
  if (usage.available) assert.equal(usage.sessions.find(session => session.id === h.session.id)!.mediaBytes, artifact.byteLength);
  let failed = false;
  const restore = interceptStoredWrites(t, { beforeDelete(key) { if (!failed && key.includes('/documents/')) { failed = true; throw new Error('interrupted cleanup'); } } });
  await assert.rejects(deleteStoredSessionArtifacts(h.directory, h.session.id, { artifact: { kind: 'score', id: artifact.id }, scope: 'version' }, assertCurrent), StorageCommitOutcomeUnknownError);
  restore(); assert.ok(failed);
  await assert.rejects(readScoreArtifact(h.directory, h.session.id, artifact.id));
  assert.ok(await storedEntry(h.directory, `${SCORE_ARTIFACT_ROOT}/${h.session.id}/documents/${artifact.id}.json`));
  await reconcileSessionArtifactDeletions(h.directory, h.session.id);
  assert.deepEqual(await listStoredEntries(h.directory, SCORE_ARTIFACT_ROOT), []);
  await saveScoreArtifact(h.directory, h.target.id, { id: 'score-orphan', document, label: 'Orphan', source: { kind: 'editor' } });
  await deleteSession(h.directory, h.target.id);
  await h.lifecycle.reconcileStartupOrphans();
  assert.deepEqual(await listStoredEntries(h.directory, SCORE_ARTIFACT_ROOT), []);
});

for (const phase of ['reference', 'owner'] as const) test(`unknown Library ${phase} commit recovers one complete dual-reference item`, async t => {
  const h = await setup(t), document = emptyScore(), bytes = Buffer.from(document.xml);
  const artifact = await saveScoreArtifact(h.directory, h.session.id, { document, label: 'Sketch', source: { kind: 'editor' }, original: { bytes, name: 'source.xml', mediaType: 'application/xml' } });
  const save = () => saveLibraryMaterial(h.directory, { sessionId: h.session.id, artifact: { kind: 'score', id: artifact.id }, signal: h.signal, assertCurrent });
  let fired = false;
  const restore = interceptStoredWrites(t, { afterCommit(writes) {
    if (!fired && writes.some(write => write.key.startsWith('live-smith-material-library/') && write.key.endsWith(phase === 'reference' ? '/original' : '/item.json'))) {
      fired = true; throw new Error('lost Library commit acknowledgement');
    }
  } });
  await assert.rejects(save(), StorageCommitOutcomeUnknownError);
  restore(); assert.ok(fired);
  const favorite = await save(); assert.deepEqual(await save(), favorite);
  const detail = await inspectLibraryMaterial(h.directory, favorite.id, h.signal);
  assert.ok('score' in detail); assert.deepEqual(detail.score.document, document);
  assert.deepEqual((await libraryScoreOriginal(h.directory, favorite.id, h.signal))!.bytes, bytes);
  assert.equal((await listLibraryMaterials(h.directory, { offset: 0, signal: h.signal })).total, 1);
});

test('an incomplete favorite cannot report successful reuse or publish a Session copy', async t => {
  const h = await setup(t), document = emptyScore(), bytes = Buffer.from(document.xml);
  const artifact = await saveScoreArtifact(h.directory, h.session.id, { document, label: 'Sketch', source: { kind: 'editor' }, original: { bytes, name: 'source.xml', mediaType: 'application/xml' } });
  const save = () => saveLibraryMaterial(h.directory, { sessionId: h.session.id, artifact: { kind: 'score', id: artifact.id }, signal: h.signal, assertCurrent });
  const favorite = await save();
  const original = (await listStoredEntries(h.directory, 'live-smith-material-library')).find(entry => entry.key.endsWith('/original'))!;
  await removeStoredEntry(h.directory, original.key);
  await assert.rejects(save());
  await assert.rejects(cloneLibraryMaterial(h.directory, { id: favorite.id, sessionId: h.target.id, signal: h.signal, assertCurrent }));
  assert.deepEqual(await listStoredEntries(h.directory, `${SCORE_ARTIFACT_ROOT}/${h.target.id}`), []);
});

test('draft, publication and retained material carry layout metadata and the exact original MIDI',async t=>{
  const h=await setup(t), bytes=midiBytes({tracks:[noteTrack({pitch:65})]});
  const {document}=await importMidiScore(bytes,{title:'Layout source'});
  await createScoreDraft(h.directory,h.session.id,{id:'layout-draft',document,original:{bytes,name:'phrasing.mid',mediaType:'audio/midi'}});
  const first=await publishScoreDraftVersion(h.directory,h.session.id,'layout-draft',{expectedRevision:0,label:'Part'});
  const editor=await createScoreEditor(document);
  const sourceChanges:boolean[]=[];
  const layout={id:'part',name:'Solo',partIds:[midiGroup(document).parts[0]!.partId]};
  const work={revisionAccepted:(_revision:number,sourceChanged:boolean)=>{sourceChanges.push(sourceChanged);}};
  const edit=await editor.apply([{type:'set-layout',layout}],0,work);
  await editor.undo(1,work); await editor.redo(2,work);
  assert.deepEqual(sourceChanges,[false,false,false]);
  assert.deepEqual(edit.document,{...document,revision:1,layouts:[layout]});
  await saveScoreDraft(h.directory,h.session.id,'layout-draft',{expectedRevision:0,document:edit.document});
  const published=await publishScoreDraftVersion(h.directory,h.session.id,'layout-draft',{expectedRevision:1,label:'Solo'});
  const favorite=await saveLibraryMaterial(h.directory,{sessionId:h.session.id,artifact:{kind:'score',id:published.id},signal:h.signal,assertCurrent});
  assert.deepEqual((await readScoreArtifact(h.directory,h.session.id,first.id)).document,document);
  await h.lifecycle.remove(h.session.id,h.signal,assertCurrent);
  const copy=await cloneLibraryMaterial(h.directory,{id:favorite.id,sessionId:h.target.id,signal:h.signal,assertCurrent});
  assert.deepEqual((await readScoreArtifact(h.directory,h.target.id,copy.id)).document,edit.document);
  assert.deepEqual((await libraryScoreOriginal(h.directory,favorite.id,h.signal))!.bytes,Buffer.from(bytes));
});
