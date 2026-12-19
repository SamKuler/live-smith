import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Scene } from '@ableton-extensions/sdk';
import { createScoreWindowState } from '../../../src/app/score/window-state.js';
import { captureWindowScoreClip } from '../../../src/app/score/live-window.js';
import { LiveMutationQueue } from '../../../src/app/live-mutation-queue.js';
import { createSession } from '../../../src/storage/sessions.js';
import { readScoreDraft } from '../../../src/storage/score-drafts.js';
import { readScoreLiveRecord } from '../../../src/storage/score-live.js';
import { readProjectClipLedger } from '../../../src/storage/score-live-project.js';
import { parseMusicXml } from '../../../src/score/xml.js';
import { inspectScoreDocument } from '../../../src/score/document.js';
import { projectLinkedClip } from '../../../src/score/linked-clip-projection.js';
import { scoreEditFixture } from '../../live/support/score-edit.test-harness.js';
import { waitForScore } from './support/window-fixture.js';
import { interceptStoredWrites } from '../../storage/support/sqlite-fault-test-helpers.js';

async function fixture(t: test.TestContext, kind: 'session' | 'arrangement' = 'arrangement', second = { pitch: 67, startTime: 2, duration: 1, velocity: 80 }) {
  const first = { pitch: 60, startTime: 0, duration: 1, velocity: 90 };
  const h = scoreEditFixture(kind, [first, second]);
  Object.assign(h.clipData, { startMarker: 0, loopStart: 0, endMarker: 8, loopEnd: 8 });
  const scene = h.object(Scene.prototype, {
    handle: { id: 77n }, tempo: 98,
    dataModel: { sceneGetSignatureNumerator: () => 3n, sceneGetSignatureDenominator: () => 4n },
  });
  Object.defineProperties(h.song, { scenes: { value: [scene] }, tempo: { configurable: true, writable: true, value: 120 }, rootNote: { value: 7 }, scaleName: { value: 'Major' }, scaleMode: { value: true }, scaleIntervals: { value: [0, 2, 4, 5, 7, 9, 11] } });
  const dir = await mkdtemp(join(tmpdir(), 'score-refresh-'));
  const session = await createSession(dir, { projectKey: 'score', title: 'Capture', scope: { kind: 'selection', identity: 'set', label: 'Set' } });
  const window = await createScoreWindowState({ projectKey: 'score', sessionId: session.id, storageDirectory: dir, initialClip: await captureWindowScoreClip(h.context, h.clip), live: { context: h.context, interaction: { target: {} } as never, mutationQueue: new LiveMutationQueue() } });
  t.after(async () => { await window.close(); await rm(dir, { recursive: true, force: true }); });
  const params = () => ({ draftId: window.snapshot().draft.id, expectedRevision: window.snapshot().draft.revision });
  const leaf = async () => {
    const head = (await readScoreDraft(dir, session.id, params().draftId)).document;
    return head.version === 3 ? head.sources[0]!.document : head;
  };
  const read = () => readScoreLiveRecord(dir, session.id, params().draftId);
  return { ...h, window, params, leaf, read, dir, session, first, second };
}
test('Session captures scene meter and tempo, Set and scale evidence; subsequent context changes do not dirty the note baseline', async t => {
  const h = await fixture(t, 'session'), state = h.window.snapshot(), context = state.live!.source!.context!;
  assert.deepEqual(context.sceneMeter, { beats: 3, beatType: 4 }); assert.equal(context.sceneTempo, 98); assert.equal(context.setTempo, 120);
  assert.equal(context.scale?.rootNote, 7); assert.equal(context.scale?.enabled, true);
  assert.deepEqual(inspectScoreDocument(await h.leaf()).parts[0]!.measures[0]!.meter, { beats: 3, beatType: 4 });
  h.song.tempo = 140;
  assert.equal((await h.window.trustedOperate('live_enable', h.params())).live?.linked, true);
  assert.equal(h.writes(), 0); assert.equal(h.window.snapshot().live?.canSyncLocators, false);
});
test('refresh retains a lyric and note IDs across reordered pitch and expression edits, advances only observed baseline and undoes in one step', async t => {
  const h = await fixture(t), id = h.params().draftId;
  const note = inspectScoreDocument(await h.leaf()).notes.find(n => n.midiPitch === 60)!;
  await h.window.trustedOperate('edit', { ...h.params(), edits: [{ type: 'set-lyric', noteId: note.id, verse: '1', text: 'Hello' }] });
  const before = await h.leaf();
  h.clipData.notes = [{ ...h.second, velocity: 72 }, { ...h.first, pitch: 62 }];
  const read = await h.window.trustedOperate('live_reload', h.params());
  assert.equal(read.draft.id, id); assert.equal(read.live?.linked, false); assert.equal(read.draft.revision, before.revision + 1);
  const leaf = await h.leaf();
  const observed = inspectScoreDocument(leaf).notes.find(n => n.id === note.id)!;
  assert.equal(observed.midiPitch, 62); assert.equal(parseMusicXml(leaf.xml).getElementById(note.id)?.getElementsByTagName('lyric')[0]?.textContent, 'Hello');
  const baseline = (await h.read())!.baseline;
  assert.deepEqual(baseline.sources.map(n => [n.id, n.pitch, n.velocity]), [['clip-note-1', 62, 90], ['clip-note-2', 67, 72]]);
  await h.window.trustedOperate('history', { ...h.params(), direction: 'undo' }); assert.equal((await h.leaf()).xml, before.xml);
  const preview = (await h.window.trustedOperate('live_enable', h.params())).live!.preview!;
  assert.ok(preview.token); assert.equal(h.writes(), 0);
  await h.window.trustedOperate('live_confirm', { ...h.params(), token: preview.token }); await waitForScore(() => h.window.snapshot().live?.status === 'synced');
  assert.equal(h.writes(), 1); assert.deepEqual(h.clipData.notes.map(n => [n.pitch, n.velocity]), [[67, 80], [60, 90]]);
});
test('refresh keeps unsent local pitch and external expression separate until explicit note review', async t => {
  const h = await fixture(t), note = inspectScoreDocument(await h.leaf()).notes.find(n => n.midiPitch === 60)!;
  await h.window.trustedOperate('edit', { ...h.params(), edits: [{ type: 'set-pitch', noteId: note.id, pitch: { step: 'D', octave: 4 } }] });
  h.clipData.notes = [{ ...h.first, velocity: 55 }, h.second];
  await h.window.trustedOperate('live_reload', h.params());
  assert.equal((await h.read())!.baseline.sources[0]!.pitch, 60);
  const local = (await projectLinkedClip(await h.leaf(), 'clip', 'P1'))[0]!;
  assert.deepEqual([local.pitch, local.velocity], [62, 55]);
  assert.equal((await h.window.trustedOperate('live_enable', h.params())).live?.status, 'review'); assert.equal(h.writes(), 0);
});
for (const reason of ['duplicate', 'conflict', 'geometry', 'persistence'] as const) test('refresh preserves draft and baseline on ' + reason, async t => {
  const h = await fixture(t, 'arrangement', reason === 'duplicate' ? { pitch: 60, startTime: 0, duration: 1, velocity: 90 } : undefined);
  if (reason === 'conflict') {
    const note = inspectScoreDocument(await h.leaf()).notes.find(n => n.midiPitch === 60)!;
    await h.window.trustedOperate('edit', { ...h.params(), edits: [{ type: 'set-pitch', noteId: note.id, pitch: { step: 'E', octave: 4 } }] });
  }
  const before = await h.leaf(), baseline = await h.read(), rev = h.params();
  if (reason === 'geometry') h.clipData.loopStart = 1;
  else h.clipData.notes[0] = { ...h.clipData.notes[0]!, pitch: 62 };
  const restore = reason === 'persistence' ? interceptStoredWrites(t, { beforeWrite(write) { if (write.key.includes('/live/')) throw new Error('storage unavailable'); } }) : undefined;
  try { await assert.rejects(h.window.trustedOperate('live_reload', rev)); } finally { restore?.(); }
  assert.deepEqual(await h.leaf(), before); assert.deepEqual(await h.read(), baseline); assert.deepEqual(h.params(), rev); assert.equal(h.writes(), 0);
  if (reason === 'geometry') {
    const recovery = await h.window.trustedOperate('live_capture_new', rev);
    assert.notEqual(recovery.draft.id, rev.draftId); assert.equal(recovery.live?.linked, false);
  }
});
test('a project source reread preserves local conductor, other source documents and their baselines', async t => {
  const h = await fixture(t), added = { ...h.clipData, handle: { id: 121n }, startTime: 24, endTime: 32, notes: [{ pitch: 70, startTime: 0, duration: 1 }] };
  const clip = h.object(Object.getPrototypeOf(h.clip), added) as typeof h.clip; h.trackData.arrangementClips.push(clip);
  const choices = (await h.window.trustedOperate('live_list', {})).liveClips!;
  await h.window.trustedOperate('live_append', { ...h.params(), token: choices[1]!.token });
  const xml = Buffer.from((await h.leaf()).xml);
  const archived = await h.window.importFile('original.musicxml', xml, h.params());
  const originalId = archived.draft.originals![0]!.id;
  await h.window.trustedOperate('edit', { ...h.params(), edits: [{ type: 'add-section', at: '0', text: 'Opening' }] });
  const head = async () => { const document = (await readScoreDraft(h.dir, h.session.id, h.params().draftId)).document; assert.equal(document.version, 3); return document; };
  const before = await head(), sourceId = before.sources[1]!.id;
  const ledgers = () => readProjectClipLedger(h.dir, h.session.id, h.params().draftId, { projectKey: 'score' });
  const baseline = (await ledgers())!;
  const targetId = baseline.targets.find(target => target.sourceId === sourceId)!.targetId;
  added.notes[0]!.pitch = 72;
  await assert.rejects(h.window.trustedOperate('live_reload', { ...h.params(), expectedRevision: 0, targetId }));
  await h.window.trustedOperate('live_reload', { ...h.params(), targetId });
  const after = await head(); assert.deepEqual((await h.window.exportOriginal(h.params().draftId, undefined, originalId)).bytes, xml);
  assert.deepEqual(after.sources[2], before.sources[2]); assert.deepEqual(after.sections, before.sections); assert.deepEqual(after.sources[0], before.sources[0]); assert.deepEqual(after.occurrences, before.occurrences);
  assert.equal(inspectScoreDocument(after.sources[1]!.document).notes.find(n => n.kind === 'pitched')!.midiPitch, 72);
  assert.deepEqual((await ledgers())!.targets[0], baseline.targets[0]); assert.equal(h.writes(), 0);
});
test('unique external start and duration changes use written event edits and the resulting playback endpoints', async t => {
  const h = await fixture(t);
  h.clipData.notes = [{ ...h.first, startTime: 1 }, h.second]; await h.window.trustedOperate('live_reload', h.params());
  let note = inspectScoreDocument(await h.leaf()).notes.find(n => n.midiPitch === 60)!;
  assert.equal(note.at, '1');
  h.clipData.notes = [h.clipData.notes[0]!, { ...h.second, duration: 2 }];
  await h.window.trustedOperate('live_reload', h.params());
  note = inspectScoreDocument(await h.leaf()).notes.find(n => n.midiPitch === 67)!; assert.equal(note.duration, '2');
  const projected = await projectLinkedClip(await h.leaf(), 'clip', 'P1'); assert.deepEqual(projected.map(n => [n.startTime, n.duration]), [[1, 1], [2, 2]]);
  assert.equal(h.writes(), 0);
});
test('coincident notes retain their annotated sources across reorder and equivalent readback defaults', async t => {
  const h = await fixture(t, 'arrangement', { pitch: 60, startTime: 0, duration: 1, velocity: 80 });
  const note = inspectScoreDocument(await h.leaf()).notes.find(n => n.midiPitch === 60)!;
  await h.window.trustedOperate('edit', { ...h.params(), edits: [{ type: 'set-lyric', noteId: note.id, verse: '1', text: 'First' }] });
  const originalSources = await projectLinkedClip(await h.leaf(), 'clip', 'P1');
  h.clipData.notes = h.clipData.notes.map(note => ({ ...note, muted: false, probability: 1, velocityDeviation: 0 })).reverse();
  await h.window.trustedOperate('live_reload', h.params());
  const before = await h.leaf(), record = await h.read(), head = h.params();
  assert.deepEqual(await projectLinkedClip(before, 'clip', 'P1'), originalSources);
  assert.equal(parseMusicXml(before.xml).getElementById(note.id)?.getElementsByTagName('lyric')[0]?.textContent, 'First');
  h.clipData.notes = h.clipData.notes.map(n => ({ ...n, velocity: n.velocity! + 10 }));
  await assert.rejects(h.window.trustedOperate('live_reload', head));
  assert.deepEqual(await h.leaf(), before);
  assert.deepEqual(await h.read(), record);
  assert.deepEqual(h.params(), head);
  assert.equal(h.window.snapshot().live?.status, 'conflict');
  assert.equal(h.writes(), 0);
});

test('a shared beat after shifting repeated notes cannot identify the source carrying a lyric', async t => {
  const h = await fixture(t, 'arrangement', { pitch: 60, startTime: 1, duration: 1, velocity: 90 });
  const note = inspectScoreDocument(await h.leaf()).notes.find(n => n.kind === 'pitched' && n.at === '0')!;
  await h.window.trustedOperate('edit', { ...h.params(), edits: [{ type: 'set-lyric', noteId: note.id, verse: '1', text: 'First' }] });
  const head = h.params(), before = await h.leaf(), record = await h.read();
  assert.equal(parseMusicXml(before.xml).getElementById(note.id)?.getElementsByTagName('lyric')[0]?.textContent, 'First');
  h.clipData.notes = h.clipData.notes.map(n => ({ ...n, startTime: n.startTime + 1 }));
  await assert.rejects(h.window.trustedOperate('live_reload', head));
  assert.deepEqual(await h.leaf(), before);
  assert.deepEqual(await h.read(), record);
  assert.deepEqual(h.params(), head);
  assert.equal(h.window.snapshot().live?.status, 'conflict');
  assert.equal(h.writes(), 0);
});

test('the only complete correspondence retains source IDs when one old note initially has two candidates', async t => {
  const h = await fixture(t);
  h.clipData.notes = [{ ...h.second, pitch: 60 }, { ...h.first, startTime: 3 }];
  await h.window.trustedOperate('live_reload', h.params());
  const baseline = (await h.read())!.baseline.sources;
  assert.deepEqual(baseline.map(note => [note.id, note.pitch, note.startTime]), [['clip-note-1', 60, 3], ['clip-note-2', 60, 2]]);
  assert.equal(h.writes(), 0);
});
