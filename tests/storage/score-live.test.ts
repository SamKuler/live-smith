import { projectLinkedClip } from '../../src/score/linked-clip-projection.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSession, deleteSession } from '../../src/storage/sessions.js';
import { createScoreDraft, deleteScoreDraft, saveScoreDraft } from '../../src/storage/score-drafts.js';
import { captureScoreLiveBaseline, readScoreLiveRecord, beginScoreLiveIntent, finishScoreLiveIntent, recordScoreLiveEvent, intentDigest, type ScoreLiveBaseline } from '../../src/storage/score-live.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { inspectScoreDocument } from '../../src/score/document.js';
import { storedEntry, writeStoredJson } from '../../src/storage/sqlite.js';

async function fixture(t: test.TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'score-live-storage-')); t.after(() => rm(directory, { recursive: true, force: true }));
  const session = await createSession(directory, { title: 'Score', projectKey: 'score', scope: { kind: 'selection', identity: 'set', label: 'Set' } });
  const notes = [{ pitch: 60, startTime: -0.25, duration: 1.125, velocity: 88 }];
  const imported = await importClipScore(notes, { title: 'Phrase', sourceEndBeat: 4 });
  await createScoreDraft(directory, session.id, { id: 'draft', document: imported.document });
  const baseline: ScoreLiveBaseline = { identity: { song: '1', track: '2', parent: '2', clip: '5' }, sourceRevision: 0, documentRevision: 0,
    sources: imported.clipSource.sources, snapshot: { clipName: 'Phrase', trackName: 'Track', location: { kind: 'arrangement', trackIndex: 0, clipIndex: 0 },
      notes, startTime: 16, endTime: 20, duration: 4, startMarker: -0.25, endMarker: 4, loopStart: 0, loopEnd: 4, looping: true } };
  await captureScoreLiveBaseline(directory, session.id, 'draft', baseline);
  const editor = await createScoreEditor(imported.document);
  const noteId = inspectScoreDocument(imported.document).notes.find(note => note.kind === 'pitched')!.id;
  const document = (await editor.apply([{ type: 'set-pitch', noteId, pitch: { step: 'D', octave: 4 } }], 0)).document;
  await saveScoreDraft(directory, session.id, 'draft', { expectedRevision: 0, document });
  const value = { operationId: 'operation', documentRevision: document.revision, baseline, sources: await projectLinkedClip(document, 'legacy-clip', 'P1') };
  const intent = { ...value, digest: intentDigest(value) };
  return { directory, session, baseline, intent, editor, noteId, document,
    read: () => readScoreLiveRecord(directory, session.id, 'draft'),
    begin: (value = intent) => beginScoreLiveIntent(directory, session.id, 'draft', value),
  };
}

test('pending source data stays fixed across later drafts, retries and caller mutation; conflicting operation IDs are rejected', async t => {
  const h = await fixture(t); const first = await h.begin();
  const expected = structuredClone(h.intent); h.intent.sources[0]!.pitch = 90;
  assert.deepEqual((await h.read())!.pending, expected);
  assert.deepEqual((await h.begin(expected)).pending, first.pending);
  const changed = { ...expected, sources: expected.sources.map(source => ({ ...source, pitch: 65 })) }; changed.digest = intentDigest(changed);
  await assert.rejects(h.begin(changed));
  const later = (await h.editor.apply([{ type: 'set-pitch', noteId: h.noteId, pitch: { step: 'E', octave: 4 } }], 1)).document;
  await saveScoreDraft(h.directory, h.session.id, 'draft', { expectedRevision: 1, document: later });
  assert.deepEqual((await h.read())!.pending, expected);
});

test('confirmation releases large pending data, advances baseline and retains compact operation identity for idempotent retry', async t => {
  const h = await fixture(t); await h.begin();
  const result = { snapshot: { ...h.baseline.snapshot, notes: h.intent.sources.map(({ id: _id, ...note }) => note) }, sources: h.intent.sources };
  const done = await finishScoreLiveIntent(h.directory, h.session.id, 'draft', h.intent, result);
  assert.equal(done.pending, undefined); assert.equal(done.baseline.sourceRevision, 1); assert.equal(done.receipts[0]!.eventRecorded, false);
  assert.deepEqual(await finishScoreLiveIntent(h.directory, h.session.id, 'draft', h.intent, result), done);
  assert.deepEqual(await h.begin(), done);
  await recordScoreLiveEvent(h.directory, h.session.id, 'draft', h.intent.operationId);
  assert.equal((await h.read())!.receipts[0]!.eventRecorded, true);
  assert.equal('sources' in done.receipts[0]!, false);
});

test('deleted Session rejects late receipts and deleted draft removes its Live sidecar', async t => {
  const h = await fixture(t); await h.begin();
  await deleteScoreDraft(h.directory, h.session.id, 'draft');
  assert.equal(await storedEntry(h.directory, `live-smith-score-drafts/${h.session.id}/live/draft.json`), undefined);
  await assert.rejects(finishScoreLiveIntent(h.directory, h.session.id, 'draft', h.intent, undefined));
  await deleteSession(h.directory, h.session.id);
  await assert.rejects(h.begin()); await assert.rejects(h.read());
});


test('legacy pending record survives a later v2 edit and retains its original digest', async t => {
  const h = await fixture(t), begun = await h.begin(), { targetGroupId: _target, ...legacy } = begun;
  const key = `live-smith-score-drafts/${h.session.id}/live/draft.json`;
  await writeStoredJson(h.directory, key, legacy);
  const original = structuredClone(legacy.pending!);
  const later = (await h.editor.apply([{ type: 'set-pitch', noteId: h.noteId, pitch: { step: 'E', octave: 4 } }], 1)).document;
  await saveScoreDraft(h.directory, h.session.id, 'draft', { expectedRevision: 1, document: later });
  assert.deepEqual((await h.read())!.pending, original);
  const result = { snapshot: { ...h.baseline.snapshot, notes: original.sources.map(({ id: _id, ...note }) => note) }, sources: original.sources };
  const settled = await finishScoreLiveIntent(h.directory, h.session.id, 'draft', original, result);
  assert.equal(settled.targetGroupId, undefined); assert.equal(settled.receipts[0]!.digest, original.digest);
  assert.equal((await projectLinkedClip(later, 'legacy-clip', 'P1'))[0]!.pitch, 64);
});

test('capture reuse requires the saved target group', async t => {
  const h = await fixture(t);
  await assert.rejects(captureScoreLiveBaseline(h.directory, h.session.id, 'draft', h.baseline, { targetGroupId: 'other-group' }));
});

test('intent validation includes foreign sources in its selected part', async t => {
  const h = await fixture(t);
  const copied = (await h.editor.apply([{ type: 'transform-events', mode: 'copy', noteIds: [h.noteId], anchorNoteId: h.noteId,
    target: { partId: 'P1', measureIndex: 2, offset: '0' } }], 1)).document;
  assert.equal(copied.version, 2); if (copied.version !== 2 || copied.groups[0]?.kind !== 'clip') throw new Error('expected Clip group');
  const original = copied.groups[0], secondId = original.sources[1]!.id;
  copied.groups.push({ ...original, id: 'other', sources: original.sources.filter(source => source.id === secondId),
    endpointResiduals: original.endpointResiduals.filter(value => value.sourceId === secondId) });
  original.sources = original.sources.filter(source => source.id !== secondId);
  original.endpointResiduals = original.endpointResiduals.filter(value => value.sourceId !== secondId);
  for (const binding of copied.bindings) if (binding.source.sourceId === secondId) binding.source.groupId = 'other';
  await saveScoreDraft(h.directory, h.session.id, 'draft', { expectedRevision: 1, document: copied });
  const value = { operationId: 'mixed', documentRevision: copied.revision, baseline: h.baseline, sources: await projectLinkedClip(copied, 'legacy-clip', 'P1') };
  const result = await beginScoreLiveIntent(h.directory, h.session.id, 'draft', { ...value, digest: intentDigest(value) });
  assert.equal(result.pending!.sources.length, 2);
  assert.equal(result.pending!.sources[0]!.pitch, 62);
  assert.equal(result.pending!.sources[1]!.pitch, 62);
  assert.match(result.pending!.sources[1]!.id, /^ls-score-ref-v1:/);
});
