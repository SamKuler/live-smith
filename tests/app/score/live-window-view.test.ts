import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Song } from '@ableton-extensions/sdk';
import { captureWindowScoreClip, createScoreLiveWindow } from '../../../src/app/score/live-window.js';
import { LiveMutationQueue } from '../../../src/app/live-mutation-queue.js';
import { createScoreEditor } from '../../../src/score/editor.js';
import type { ScoreLiveRecord } from '../../../src/storage/score-live.js';
import { scoreEditFixture } from '../../live/support/score-edit.test-harness.js';

async function fixture(t: test.TestContext) {
  const host = scoreEditFixture('arrangement', [{ pitch: 60, startTime: 0, duration: 1, velocity: 96 }]);
  const capture = await captureWindowScoreClip(host.context, host.clip);
  const directory = await mkdtemp(join(tmpdir(), 'score-live-view-'));
  let editor = await createScoreEditor(capture.document), draftId = 'first', saved = true, documentReads = 0;
  const record: ScoreLiveRecord = { version: 1, targetGroupId: capture.targetGroupId, targetPartId: capture.targetPartId,
    baseline: { ...capture.baseline, projectKey: 'project' }, receipts: [] };
  const live = createScoreLiveWindow({ context: host.context, track: host.track, storageDirectory: directory,
    sessionId: 'session', projectKey: 'project', mutationQueue: new LiveMutationQueue(), interaction: { target: {} } as never,
    current: () => ({ draftId, revision: editor.documentView().revision, saved, document: () => { documentReads++; return editor.snapshot(); } }),
    changed() {},
  });
  await live.attach(draftId, record, capture);
  t.after(async () => {
    await live.close(); await rm(directory, { recursive: true, force: true });
    assert.equal(host.writes(), 0); assert.equal(host.setters(), 0);
  });
  return { ...host, capture, record, live, reads: () => documentReads, editor: () => editor,
    async reload(document: Parameters<typeof createScoreEditor>[0]) { editor = await createScoreEditor(document); },
    setDraft(id: string) { draftId = id; }, setSaved(value: boolean) { saved = value; },
    addPart: async () => (await editor.apply([{ type: 'add-part', partId: 'other', name: 'Other', clef: 'bass', referencePartId: capture.targetPartId }], editor.documentView().revision)).document,
    deleteTarget: async () => (await editor.apply([{ type: 'delete-part', partId: capture.targetPartId }], editor.documentView().revision)).document,
  };
}

test('repeated Live views reuse the current target result while lifecycle gates remain live', async t => {
  const h = await fixture(t);
  for (let i = 0; i < 3; i++) assert.equal(h.live.view().canLink, true);
  assert.equal(h.reads(), 1);
  h.setSaved(false); h.live.stop();
  assert.equal(h.live.view().canLink, true); assert.equal(h.live.view().linked, false); assert.equal(h.reads(), 1);
  await h.live.close();
  assert.equal(h.live.view().canLink, false); assert.equal(h.live.view().canReadSource, false); assert.equal(h.reads(), 1);
  h.live.reopen(); assert.equal(h.live.view().canLink, true);
  h.application.song = h.object(Song.prototype, { ...h.songData, handle: { id: 98n } }); h.live.refresh();
  h.application.song = h.song; h.live.refresh();
  assert.equal(h.live.view().canLink, false); assert.equal(h.live.view().canReadSource, false); assert.equal(h.reads(), 1);
});

test('accepted candidates supply their revision result and unsaved edits, undo and redo derive new results', async t => {
  const h = await fixture(t); assert.equal(h.live.view().canLink, true);
  const withOther = await h.addPart(); h.live.accepted(withOther, () => {});
  assert.equal(h.live.view().canLink, true); assert.equal(h.reads(), 1);
  await h.deleteTarget(); h.setSaved(false);
  assert.equal(h.live.view().canLink, false); assert.equal(h.live.view().canReadSource, true); assert.equal(h.reads(), 2);
  assert.equal(h.live.view().canLink, false); assert.equal(h.reads(), 2);
  await h.editor().undo(h.editor().documentView().revision);
  assert.equal(h.live.view().canLink, true); assert.equal(h.reads(), 3);
  await h.editor().redo(h.editor().documentView().revision);
  assert.equal(h.live.view().canLink, false); assert.equal(h.reads(), 4);
});

test('an older accepted candidate never supplies the result for the current revision', async t => {
  const h = await fixture(t), withOther = await h.addPart(), deleted = await h.deleteTarget();
  h.live.accepted(withOther, () => {});
  assert.equal(h.live.view().canLink, false); assert.equal(h.reads(), 1);
  await h.editor().undo(deleted.revision); h.live.accepted(deleted, () => {});
  assert.equal(h.live.view().canLink, true); assert.equal(h.reads(), 2);
});

test('attach clears a same revision result and draft switches retain the recorded target identity', async t => {
  const h = await fixture(t), withOther = await h.addPart();
  assert.equal(h.live.view().canLink, true); assert.equal(h.reads(), 1);
  const deleted = await h.deleteTarget(); await h.reload({ ...deleted, revision: withOther.revision });
  await h.live.attach('first', h.record, h.capture);
  assert.equal(h.live.view().canLink, false); assert.equal(h.reads(), 2);
  h.setDraft('second');
  assert.equal(h.live.view().canReadSource, false); assert.equal(h.live.view().canLink, false); assert.equal(h.reads(), 2);
  await h.live.attach('second', { ...h.record, targetPartId: 'other' }, h.capture);
  assert.equal(h.live.view().canLink, true); assert.equal(h.reads(), 3);
  h.setDraft('first'); await h.live.attach('first', h.record, h.capture);
  assert.equal(h.live.view().canLink, false); assert.equal(h.reads(), 4);
});

test('unknown historical targets stop reading complete documents after attach resolves their ambiguity', async t => {
  const h = await fixture(t); await h.addPart(); await h.deleteTarget(); h.setDraft('historical');
  const historical = { ...h.record }; delete historical.targetPartId;
  await h.live.attach('historical', historical, h.capture);
  const reads = h.reads(); assert.equal(reads, 1);
  for (let i = 0; i < 3; i++) { assert.equal(h.live.view().canLink, false); assert.equal(h.live.view().canReadSource, true); }
  assert.equal(h.reads(), reads);
});

test('unbound drafts and absent Live records never read complete documents for a view', async t => {
  const h = await fixture(t); h.setDraft('unbound'); await h.live.attach('unbound', h.record);
  for (let i = 0; i < 3; i++) { assert.equal(h.live.view().canLink, false); assert.equal(h.live.view().canReadSource, false); }
  assert.equal(h.reads(), 0);
  await h.live.attach('unbound', undefined);
  assert.equal(h.live.view().source, undefined); assert.equal(h.reads(), 0);
});
