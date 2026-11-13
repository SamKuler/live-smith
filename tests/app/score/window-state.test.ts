import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createScoreWindowState } from '../../../src/app/score/window-state.js';
import { inspectScoreDocument } from '../../../src/score/document.js';
import { parseMidiPerformance, performanceNotes } from '../../../src/score/midi-performance.js';
import { writeStandardMidi } from '../../../src/attachments/midi-writer.js';
import { createSession, setSessionArchived } from '../../../src/storage/sessions.js';
import { readScoreDraft, readScoreOriginal, listScoreDrafts, SCORE_DRAFT_ROOT } from '../../../src/storage/score-drafts.js';
import { StorageCommitOutcomeUnknownError } from '../../../src/storage/persistence.js';
import { withStorageTransaction } from '../../../src/storage/persistence.js';
import { interceptStoredWrites, interceptStoredMutationSetup } from '../../storage/support/sqlite-fault-test-helpers.js';

async function harness(t: test.TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'score-window-state-'));
  const session = await createSession(directory, { title: 'Score', projectKey: 'project', scope: { kind: 'selection', identity: 'set', label: 'Set' } });
  const options = { storageDirectory: directory, sessionId: session.id, projectKey: 'project', uiLanguage: 'zh-CN' as const };
  const state = await createScoreWindowState(options);
  t.after(async () => { await state.close().catch(() => {}); await rm(directory, { recursive: true, force: true }); });
  const input = () => ({ draftId: state.snapshot().draft.id, expectedRevision: state.snapshot().workspace.document.revision });
  const firstId = () => inspectScoreDocument(state.snapshot().workspace.document).notes[0]!.id;
  const edit = (step: 'C' | 'D', revision = input().expectedRevision) => state.operate('edit', { ...input(), expectedRevision: revision, edits: [{ type: 'set-pitch', noteId: firstId(), pitch: { step, octave: 4 } }] });
  return { directory, session, options, state, input, firstId, edit };
}

test('a new piano draft has two staves and completed edits and history survive reopening', async t => {
  const h = await harness(t);
  assert.equal(h.state.snapshot().draft.title, '');
  assert.deepEqual(new Set(inspectScoreDocument(h.state.snapshot().workspace.document).notes.map(note => note.staff)), new Set([1, 2]));
  const next = await h.edit('C'); assert.equal(next.saveState, 'saved'); assert.equal(next.workspace.canUndo, true);
  assert.equal(inspectScoreDocument((await readScoreDraft(h.directory, h.session.id, next.draft.id)).document).notes[0]!.midiPitch, 60);
  await h.state.operate('history', { ...h.input(), direction: 'undo' });
  assert.equal(inspectScoreDocument(h.state.snapshot().workspace.document).notes[0]!.kind, 'rest');
  await h.state.operate('history', { ...h.input(), direction: 'redo' });
  const reopened = await createScoreWindowState({ ...h.options, draftId: next.draft.id }); t.after(() => reopened.close());
  assert.equal(inspectScoreDocument(reopened.snapshot().workspace.document).notes[0]!.midiPitch, 60);
});

test('MIDI import owns the supplied bytes and saves source events without exposing them to the browser', async t => {
  const h = await harness(t);
  const bytes = Buffer.from(writeStandardMidi({ tracks: [{ name: 'Phrase', channel: 1, notes: [{ pitch: 60, startTime: 0.1, duration: 0.9, velocity: 76 }] }], durationBeats: 4 }));
  const original = Buffer.from(bytes), pending = h.state.importFile('Phrase.mid', bytes); bytes.fill(0);
  const imported = await pending;
  assert.equal('midi' in imported.workspace.document, false);
  assert.deepEqual((await readScoreOriginal(h.directory, h.session.id, imported.draft.id))!.bytes, original);
  const sourceId = inspectScoreDocument(imported.workspace.document).notes.find(note => note.kind === 'pitched')!.id;
  await h.state.operate('edit', { ...h.input(), edits: [{ type: 'set-pitch', noteId: sourceId, pitch: { step: 'D', octave: 4 } }] });
  const saved = await readScoreDraft(h.directory, h.session.id, imported.draft.id);
  assert.deepEqual(performanceNotes(saved.document.midi!.performance).map(note => [note.pitch, note.startTick, note.endTick, note.velocity]), [[62, 96, 960, 76]]);
  const beforeExport = h.state.snapshot();
  const exported = parseMidiPerformance(await h.state.exportMidi(h.input()));
  assert.deepEqual(performanceNotes(exported), performanceNotes(saved.document.midi!.performance));
  assert.deepEqual(h.state.snapshot(), beforeExport);
  for (const input of [{ ...h.input(), draftId: 'other' }, { ...h.input(), expectedRevision: 0 }, { ...h.input(), xml: '<score/>' }]) {
    await assert.rejects(h.state.exportMidi(input));
  }
});

test('MIDI recovery export uses unsaved in-memory notes without retrying storage or changing history', async t => {
  const h = await harness(t), draftId = h.input().draftId;
  let attempts = 0;
  const restore = interceptStoredWrites(t, { beforeWrite(write) {
    if (write.key.endsWith(`${draftId}.jsonl`)) { attempts++; throw new Error('disk failure'); }
  } });
  try {
    await assert.rejects(h.edit('C'), /disk failure/);
    const before = h.state.snapshot(), writes = attempts;
    const notes = performanceNotes(parseMidiPerformance(await h.state.exportMidi(h.input())));
    assert.deepEqual(notes.map(note => note.pitch), [60]);
    assert.equal(attempts, writes); assert.deepEqual(h.state.snapshot(), before);
    assert.equal((await readScoreDraft(h.directory, h.session.id, draftId)).document.revision, 0);
  } finally { restore(); }
});

test('MIDI export waiting on an admitted edit cancels independently and later exports use the saved revision', async t => {
  const h = await harness(t), held = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const lock = withStorageTransaction(h.directory, async () => { held.resolve(); await release.promise; });
  await held.promise;
  const edit = h.edit('C');
  const controller = new AbortController();
  const cancelled = assert.rejects(h.state.exportMidi(h.input(), controller.signal), { name: 'AbortError' });
  controller.abort();
  try { await cancelled; } finally { release.resolve(); await lock; }
  await edit;
  assert.equal(performanceNotes(parseMidiPerformance(await h.state.exportMidi(h.input())))[0]!.pitch, 60);
  await h.state.close(); await assert.rejects(h.state.exportMidi(h.input()));
});

test('edit replies return exact selected identities without moving selection in background snapshots', async t => {
  const h = await harness(t);
  const initial = await h.edit('C');
  const noteId = inspectScoreDocument(initial.workspace.document).notes.find(note => note.kind === 'pitched')!.id;
  const result = await h.state.operate('edit', { ...h.input(), edits: [{ type: 'add-chord-note', noteId, input: { kind: 'pitched', pitch: { step: 'E', octave: 4 } } }] });
  const added = inspectScoreDocument(result.workspace.document).notes.find(note => note.kind === 'pitched' && note.id !== noteId)!;
  assert.deepEqual(result.edit?.selection, [added.id]);
  assert.equal('edit' in h.state.snapshot(), false);
  assert.equal('edit' in await h.state.operate('state', {}), false);
  assert.equal('midi' in result.workspace.document, false);
});

test('failed save keeps the edit and its undo history in memory until an exact retry succeeds', async t => {
  const h = await harness(t), id = h.input().draftId;
  const restore = interceptStoredWrites(t, { beforeWrite(write) { if (write.key.endsWith(`${id}.jsonl`)) throw new Error('disk failure'); } });
  try { await assert.rejects(h.edit('C'), /disk failure/); }
  finally { restore(); }
  assert.equal(h.state.snapshot().saveState, 'unsaved'); assert.equal(h.state.snapshot().workspace.canUndo, true);
  assert.equal(inspectScoreDocument(h.state.snapshot().workspace.document).notes[0]!.midiPitch, 60);
  assert.equal((await readScoreDraft(h.directory, h.session.id, id)).summary.revision, 0);
  const retry = await h.state.operate('save', h.input()); assert.equal(retry.saveState, 'saved');
  assert.equal((await readScoreDraft(h.directory, h.session.id, id)).summary.revision, 1);
});

test('an unknown import publication can accept another edit and reconcile under the same reserved draft ID', async t => {
  const h = await harness(t); let target = '', writing = false, failed = false;
  const previous = h.input().draftId;
  const restore = interceptStoredWrites(t, {
    beforeWrite(write) { if (!failed && write.key.includes('/drafts/') && !write.key.endsWith(`${previous}.jsonl`)) { writing = true; target = write.key; } },
    afterCommit() { if (writing && !failed) { writing = false; failed = true; throw new Error('lost acknowledgement'); } },
  });
  // The controller switches to the imported document before publishing it.
  const bytes = Buffer.from(writeStandardMidi({ tracks: [{ name: 'Import', channel: 1, notes: [{ pitch: 60, startTime: 0, duration: 1, velocity: 80 }] }], durationBeats: 4 }));
  try { await h.state.importFile('Import.mid', bytes); }
  catch (error) { assert.ok(error instanceof StorageCommitOutcomeUnknownError); }
  finally { restore(); }
  if (!failed) assert.fail('Expected the stored publication fault to be exercised');
  const id = h.input().draftId; assert.notEqual(id, previous); assert.ok(target.endsWith(`${id}.jsonl`));
  await h.edit('D');
  assert.equal(h.state.snapshot().draft.id, id); assert.equal(h.state.snapshot().saveState, 'saved');
  assert.equal((await listScoreDrafts(h.directory, h.session.id)).length, 2);
  assert.equal(inspectScoreDocument((await readScoreDraft(h.directory, h.session.id, id)).document).notes.find(note => note.kind === 'pitched')!.midiPitch, 62);
});

test('queued stale edits fail without changing the accepted score and closed windows reject further work', async t => {
  const h = await harness(t);
  const results = await Promise.allSettled([h.edit('C', 0), h.edit('D', 0)]);
  assert.equal(results[0]!.status, 'fulfilled'); assert.equal(results[1]!.status, 'rejected');
  assert.equal(inspectScoreDocument(h.state.snapshot().workspace.document).notes[0]!.midiPitch, 60);
  await h.state.close(); await assert.rejects(h.edit('D'), /closed/i);
});

test('another edit reconciles an unacknowledged saved revision before publishing the newer revision', async t => {
  const h = await harness(t); let committing = false, failed = false;
  const restore = interceptStoredWrites(t, {
    beforeWrite(write) { if (!failed && write.key.endsWith(`${h.input().draftId}.jsonl`)) committing = true; },
    afterCommit() { if (committing && !failed) { committing = false; failed = true; throw new Error('lost acknowledgement'); } },
  });
  try { await assert.rejects(h.edit('C'), StorageCommitOutcomeUnknownError); }
  finally { restore(); }
  assert.equal((await readScoreDraft(h.directory, h.session.id, h.input().draftId)).summary.revision, 1);
  assert.equal(h.state.snapshot().saveState, 'unsaved');
  await h.edit('D');
  assert.equal(h.state.snapshot().saveState, 'saved');
  const saved = await readScoreDraft(h.directory, h.session.id, h.input().draftId);
  assert.equal(saved.document.revision, 2); assert.equal(inspectScoreDocument(saved.document).notes[0]!.midiPitch, 62);
});

test('failed close retains an editable owner and exact save recovery remains available', async t => {
  const h = await harness(t);
  const restore = interceptStoredWrites(t, { beforeWrite(write) { if (write.key.endsWith(`${h.input().draftId}.jsonl`)) throw new Error('disk failure'); } });
  try { await assert.rejects(h.edit('C'), /disk failure/); await assert.rejects(h.state.close(), /disk failure/); }
  finally { restore(); }
  assert.equal(h.state.snapshot().saveState, 'unsaved');
  await h.state.operate('save', h.input());
  assert.equal(h.state.snapshot().saveState, 'saved'); await h.state.close();
});

test('close drains an already admitted save and later archive prevents publication', async t => {
  const h = await harness(t), key = `${SCORE_DRAFT_ROOT}/${h.session.id}/drafts/${h.input().draftId}.jsonl`;
  let closing: Promise<void> | undefined;
  const hook = interceptStoredMutationSetup(t, value => value === key, () => { closing = h.state.close(); });
  try { await h.edit('C'); await closing; }
  finally { hook.restore(); }
  assert.equal(inspectScoreDocument((await readScoreDraft(h.directory, h.session.id, h.input().draftId)).document).notes[0]!.midiPitch, 60);
  const second = await createScoreWindowState(h.options); t.after(() => second.close().catch(() => {}));
  await setSessionArchived(h.directory, h.session.id, true);
  await assert.rejects(second.operate('create', { title: 'Denied', kind: 'piano', measures: 4, meter: { beats: 4, beatType: 4 } }), /Session/);
  assert.equal((await listScoreDrafts(h.directory, h.session.id)).length, 1);
});
