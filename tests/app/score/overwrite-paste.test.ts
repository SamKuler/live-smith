import assert from 'node:assert/strict';
import test from 'node:test';
import { LiveMutationQueue } from '../../../src/app/live-mutation-queue.js';
import { captureWindowScoreClip } from '../../../src/app/score/live-window.js';
import { importClipScore } from '../../../src/score/clip-source.js';
import { inspectScoreDocument } from '../../../src/score/document.js';
import { createScoreEditor } from '../../../src/score/editor.js';
import { readScoreLiveRecord } from '../../../src/storage/score-live.js';
import { updateSession } from '../../../src/storage/sessions.js';
import type { ScoreWindowCommandResult } from '../../../src/ui/score-state.js';
import { scoreEditFixture } from '../../live/support/score-edit.test-harness.js';
import { readLeafDraft } from '../../score/support/leaf-storage.js';
import { interceptStoredWrites } from '../../storage/support/sqlite-fault-test-helpers.js';
import { connectScoreWindow, scoreWindowFixture, waitForScore } from './support/window-fixture.js';

const sustained = { pitch: 60, startTime: 1 / 32, duration: 4 - 2 / 32, velocity: 87.5,
  muted: true, probability: 0.5, velocityDeviation: -3.5, releaseVelocity: 17.5, selected: true };
const covered = { pitch: 62, startTime: 4, duration: 1, velocity: 71, selected: false };
const untouched = { pitch: 65, startTime: 6, duration: 1, velocity: 82, selected: true };
const copied = [
  { pitch: 67, startTime: 0, duration: 1, velocity: 63, probability: 0.25, releaseVelocity: 23 },
  { pitch: 69, startTime: 3, duration: 1, velocity: 75, probability: 0.75, releaseVelocity: 37 },
];

async function linkedPaste(t: test.TestContext) {
  const host = scoreEditFixture('arrangement', [{ ...sustained }, { ...covered }, { ...untouched }]);
  Object.assign(host.clipData, { startMarker: 0, endMarker: 8, loopStart: 0, loopEnd: 8 });
  const capture = await captureWindowScoreClip(host.context, host.clip);
  const h = await scoreWindowFixture(t, {
    initialClip: capture,
    live: { context: host.context, mutationQueue: new LiveMutationQueue(), interaction: { target: {} } as never, track: host.track },
  });
  const channel = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
  t.after(() => channel.socket.terminate());
  const initial = await channel.call('state');
  const params = () => ({ draftId: initial.draft.id, expectedRevision: h.state.snapshot().workspace.document.revision });
  await channel.call('live_enable', params());

  const { document } = await importClipScore(copied, { title: 'Phrase', sourceEndBeat: 4 });
  const editor = await createScoreEditor(document);
  const notes = inspectScoreDocument(document).notes.filter(note => note.kind === 'pitched');
  const text = editor.prepareClipboard(notes.map(note => note.id), notes[0]!.id, document.revision).text;
  const paste = (): Promise<ScoreWindowCommandResult> => channel.call('clipboard_paste', { ...params(), text,
    target: { partId: capture.targetPartId, measureIndex: 0, offset: '1', voice: '1', staff: 1 } });
  const readRecord = () => readScoreLiveRecord(h.directory, h.session.id, initial.draft.id);
  async function settle(status: 'synced' | 'conflict') {
    await waitForScore(() => h.state.snapshot().live?.status !== 'pending');
    assert.equal(h.state.snapshot().live?.status, status, JSON.stringify(h.state.snapshot().live));
  }
  return { ...h, host, channel, params, readRecord, paste, settle };
}

test('linked overwrite paste sends one Clip write and Undo restores the source identities and endpoints', async t => {
  const h = await linkedPaste(t);
  const before = (await h.readRecord())!.baseline;
  const edit = await h.paste();
  await h.settle('synced');

  const after = (await h.readRecord())!.baseline;
  assert.equal(after.documentRevision, before.documentRevision + 1);
  assert.equal(h.host.writes(), 1);
  assert.equal(h.host.setters(), 0);
  const [attack, release, first, second] = [
    after.sources.find(note => note.pitch === 60 && note.startTime < 1)!,
    after.sources.find(note => note.pitch === 60 && note.startTime === 2)!,
    after.sources.find(note => note.pitch === 67)!,
    after.sources.find(note => note.pitch === 69)!,
  ];
  const [oldSustain, oldCovered, oldUntouched] = before.sources;
  assert.deepEqual(attack, { ...oldSustain, duration: 1 - 1 / 32 });
  const newSourceIds = [release.id, first.id, second.id];
  assert.equal(new Set(newSourceIds).size, 3);
  assert.ok(newSourceIds.every(id => !before.sources.some(source => source.id === id)));
  assert.ok(after.sources.every(source => source.id !== oldCovered!.id));
  assert.deepEqual(after.sources.find(source => source.id === oldUntouched!.id), oldUntouched);

  const notesInTimeOrder = () => [...h.host.clipData.notes].sort((left, right) => left.startTime - right.startTime);
  assert.deepEqual(notesInTimeOrder(), [
    { ...sustained, duration: 1 - 1 / 32 },
    { ...copied[0], startTime: 1, selected: false },
    { ...sustained, startTime: 2, duration: 2 - 1 / 32, selected: false },
    { ...copied[1], startTime: 4, selected: false },
    untouched,
  ]);
  const selected = new Set(edit.edit!.selection);
  assert.deepEqual(inspectScoreDocument(edit.workspace.document).notes.filter(note => selected.has(note.id))
    .map(note => [note.midiPitch, note.at]), [[67, '1'], [69, '4']]);
  assert.deepEqual(edit.edit!.cursor, { partId: 'P1', measureIndex: 0, offset: '1', voice: '1', staff: 1 });

  await h.channel.call('history', { ...h.params(), direction: 'undo' });
  await h.settle('synced');
  const final = (await h.readRecord())!;
  assert.equal(h.host.writes(), 2);
  assert.deepEqual(notesInTimeOrder(), [sustained, covered, untouched]);
  const byIdentity = (sources: typeof before.sources) => new Map(sources.map(source => [source.id, source]));
  assert.deepEqual(byIdentity(final.baseline.sources), byIdentity(before.sources));
  assert.deepEqual(final.receipts.map(receipt => [receipt.documentRevision, receipt.status, receipt.eventRecorded]),
    [[before.documentRevision + 1, 'applied', true], [before.documentRevision + 2, 'applied', true]]);
});

test('scope revoked after an overwrite paste intent preserves the local edit with zero Clip writes', async t => {
  const h = await linkedPaste(t);
  const before = (await h.readRecord())!.baseline;
  let scopeSave: Promise<unknown> | undefined;
  interceptStoredWrites(t, { afterCommit(writes) {
    if (!scopeSave && writes.some(write => write.key.includes('/live/') && JSON.parse(write.bytes.toString()).pending)) {
      scopeSave = updateSession(h.directory, h.session.id, { editScopes: [] });
    }
  } });

  const edited = await h.paste();
  await h.settle('conflict');
  assert.ok(scopeSave);
  await scopeSave;
  assert.equal(h.host.writes(), 0);
  assert.equal(h.host.setters(), 0);
  assert.deepEqual(h.host.clipData.notes, [sustained, covered, untouched]);
  assert.equal(edited.saveState, 'saved');
  assert.equal(edited.workspace.document.revision, before.documentRevision + 1);
  assert.equal((await readLeafDraft(h.directory, h.session.id, edited.draft.id)).document.xml, edited.workspace.document.xml);
  const final = (await h.readRecord())!;
  assert.deepEqual(final.baseline, before);
  assert.equal(final.pending, undefined);
  assert.deepEqual(final.receipts.map(receipt => [receipt.documentRevision, receipt.status, receipt.eventRecorded]),
    [[edited.workspace.document.revision, 'cancelled', true]]);
});
