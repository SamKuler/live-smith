import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { MidiClip } from '@ableton-extensions/sdk';
import { LiveMutationQueue } from '../../src/app/live-mutation-queue.js';
import { createScoreWindowState } from '../../src/app/score/window-state.js';
import { objectInteractionContext } from '../../src/live/context.js';
import type { ScoreClipSnapshot } from '../../src/live/score-binding.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { createScoreDraft, ScoreDraftRevisionError } from '../../src/storage/score-drafts.js';
import {
  readProjectClipLedger, scorePublicationDigest, scorePublicationPending, withProjectClipLedger,
  type ScorePublicationIntent,
} from '../../src/storage/score-live-project.js';
import { createSession } from '../../src/storage/sessions.js';
import { writeStoredJson } from '../../src/storage/sqlite.js';
import { publicationScore } from '../app/score/support/publication-window.js';
import { waitForScore } from '../app/score/support/window-fixture.js';
import { scoreSceneHost } from '../live/support/score-scene-host.js';

test('signed SDK identities survive Scene publication, reopening and a linked edit', async t => {
  const host = scoreSceneHost(-448n);
  host.objects.delete(host.song.handle.id);
  host.songData.handle.id = -9007199254740993n;
  host.objects.set(host.song.handle.id, host.song);
  const directory = await mkdtemp(join(tmpdir(), 'signed-scene-')), projectKey = 'score';
  const interaction = objectInteractionContext(host.context, host.audio.clipSlots[0]!.handle);
  const session = await createSession(directory, { title: 'Signed handles', projectKey, scope: interaction.scope });
  const options = { storageDirectory: directory, sessionId: session.id, projectKey,
    live: { context: host.context, interaction, mutationQueue: new LiveMutationQueue() } };
  let window = await createScoreWindowState(options);
  t.after(async () => { await window.close(); await rm(directory, { recursive: true, force: true }); });
  await window.importFile('Piano.musicxml', Buffer.from(publicationScore));
  const { id: draftId, revision: expectedRevision } = window.snapshot().draft;
  const params = { draftId, expectedRevision };
  const part = { ...params, layoutId: 'full-score', partId: 'P1' };
  const { publicationTracks } = await window.trustedOperate('live_publish_tracks', part);
  await window.trustedOperate('live_publish_binding', { ...part, token: publicationTracks.choices[1]!.token });
  const form = { ...params, layoutId: 'full-score', partIds: ['P1'] };
  const tracks = (await window.trustedOperate('live_publish_mapped_tracks', form)).mappedTracks;
  const destination = { kind: 'new-scene', name: 'Verse 2', trackTokens: [tracks.saved[0]!.choiceToken] };
  await window.trustedOperate('live_publish_prepare', { ...form, destination });
  await window.trustedOperate('live_confirm_project', { ...params, token: window.snapshot().live!.preview!.token });
  const slot = host.bass.clipSlots[1]!, clip = slot.clip;
  assert.ok(clip instanceof MidiClip);
  assert.ok(host.song.scenes[1]!.handle.id < 0n && slot.handle.id < 0n && clip.handle.id < 0n);
  const read = () => readProjectClipLedger(directory, session.id, draftId, { projectKey });
  const ledger = (await read())!;
  assert.equal(ledger.publicationReceipts![0]!.status, 'applied');
  assert.equal(ledger.partTrackBindings!.parts[0]!.trackId, String(host.bass.handle.id));
  assert.deepEqual(ledger.targets[0]!.baseline.identity, { song: String(host.song.handle.id),
    track: String(host.bass.handle.id), parent: String(slot.handle.id), clip: String(clip.handle.id) });
  await window.close();
  window = await createScoreWindowState({ ...options, source: { kind: 'draft', id: draftId } });
  await window.trustedOperate('live_enable', params);
  await window.trustedOperate('edit', { ...params, edits: [{ type: 'set-pitch', noteId: 'note-P1', pitch: { step: 'D', octave: 4 } }] });
  await waitForScore(() => window.snapshot().live?.status === 'synced');
  assert.deepEqual(clip.notes.map(note => note.pitch), [62, 62]);
  assert.equal((await read())!.targets[0]!.baseline.sourceRevision, 1);
});

async function fixture(t: test.TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'score-scene-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const projectKey = 'score', draftId = 'draft';
  const { id } = await createSession(directory, { title: 'Score', projectKey, scope: { kind: 'selection', identity: 'set', label: 'Set' } });
  const imported = await importClipScore([{ pitch: 60, startTime: 1, duration: 1, velocity: 90 }], { title: 'Phrase', sourceEndBeat: 4 });
  await createScoreDraft(directory, id, { id: draftId, document: imported.document });
  const sources = imported.group.sources.map(row => ({ ...row, originHash: null }));
  const output = { name: 'Phrase', durationBeats: 4, sources };
  const first = { ...output, targetId: 'one', partId: 'P1', sceneTrackId: '10' };
  const second = { ...output, targetId: 'two', partId: 'P2', sceneTrackId: '11' };
  const intent = { id: 'publish', revision: 0, songId: '1', projectBeat: 0, projectKey,
    scene: { index: 3, name: 'Chorus' }, parts: [first, second] };
  const scene = { ...intent.scene, started: true as const, sceneId: '15' };
  const observed = { ...intent, scene, parts: intent.parts.map((part, index) => ({ ...part,
    sessionSlot: { trackId: part.sceneTrackId, slotIndex: scene.index, slotId: String(20 + index) } })) };
  const read = () => readProjectClipLedger(directory, id, draftId, { projectKey });
  const write = (data: unknown) => writeStoredJson(directory, `live-smith-score-drafts/${id}/live-project/${draftId}.json`,
    { version: 1, operations: [], targets: [], publication: data });
  const mutate = (change: Parameters<typeof withProjectClipLedger>[4]) =>
    withProjectClipLedger(directory, id, draftId, { projectKey }, change, true);
  return { intent, first, second, observed, read, write, mutate };
}

test('Scene publication recovers reservations, returned identities, slots and partial progress under one digest', async t => {
  const { intent, observed, read, mutate } = await fixture(t);
  const digest = scorePublicationDigest(intent);
  const [first, second] = observed.parts;
  const reserved = { ...first!, clipStarted: true as const };
  const returned = { ...reserved, clipId: '31' };
  const createdSnapshot: ScoreClipSnapshot = {
    clipName: '', trackName: 'Piano', location: { kind: 'session', trackIndex: 0, slotIndex: 3 },
    notes: [], startTime: 0, endTime: 4, duration: 4, startMarker: 0, endMarker: 4, loopStart: 0, loopEnd: 4, looping: true,
  };
  for (const state of [
    intent, { ...intent, scene: { ...intent.scene, started: true as const } }, { ...intent, scene: observed.scene }, observed,
    ...[reserved, returned, { ...returned, createdSnapshot }].map(part => ({ ...observed, parts: [part, second!] })),
  ]) {
    const publication = { ...state, digest };
    await mutate(async (ledger, _head, _tx, persist) => {
      ledger.publication = publication;
      await persist();
    });
    const stored = (await read())!;
    assert.deepEqual(stored.publication, publication);
    assert.ok(scorePublicationPending(stored));
  }
});

test('a Scene-only partial receipt keeps the publication pending until its event is recorded', async t => {
  const { intent, read, mutate } = await fixture(t);
  const receipt = { id: intent.id, revision: intent.revision, digest: scorePublicationDigest(intent),
    status: 'partial' as const, eventRecorded: false, targetIds: [], scene: { index: intent.scene.index, name: '', partCount: 2 } };
  await mutate(async (ledger, _head, _tx, persist) => {
    ledger.publicationReceipts = [receipt];
    await persist();
  });
  const pending = (await read())!;
  assert.deepEqual(pending.publicationReceipts, [receipt]);
  assert.ok(scorePublicationPending(pending));
  await mutate(async (ledger, _head, _tx, persist) => {
    ledger.publicationReceipts![0]!.eventRecorded = true;
    await persist();
  });
  assert.equal(scorePublicationPending((await read())!), false);
});

test('a verified Scene receipt preserves the requested part count and distinct confirmed outputs', async t => {
  const { intent, read, mutate } = await fixture(t);
  const scene = { ...intent.scene, partCount: intent.parts.length };
  const receipt = { id: intent.id, revision: intent.revision, digest: scorePublicationDigest(intent),
    status: 'applied' as const, eventRecorded: true, targetIds: intent.parts.map(part => part.targetId), scene };
  for (const change of [
    { scene: { ...scene, index: -1 } }, { scene: { ...scene, partCount: 1 } }, { targetIds: ['one', 'one'] },
    { targetIds: ['one'] }, { status: 'cancelled' as const, targetIds: [] },
  ]) {
    await assert.rejects(mutate(async (ledger, _head, _tx, persist) => {
      ledger.publicationReceipts = [{ ...receipt, ...change }];
      await persist();
    }), ScoreDraftRevisionError);
  }
  await mutate(async (ledger, _head, _tx, persist) => {
    ledger.publicationReceipts = [receipt];
    await persist();
  });
  assert.deepEqual((await read())!.publicationReceipts, [receipt]);
});

test('the reservation pins the Scene name, row and track assignment before Live creates the slots', async t => {
  const { intent, first, second, read, write } = await fixture(t);
  const digest = scorePublicationDigest(intent);
  for (const change of [
    { scene: { ...intent.scene, index: 4 } }, { scene: { ...intent.scene, name: 'Bridge' } },
    { parts: [{ ...first, sceneTrackId: '12' }, second] },
  ]) {
    await write({ ...intent, ...change, digest });
    await assert.rejects(read(), ScoreDraftRevisionError);
  }
});

test('Scene publication rejects mixed destinations, duplicate assignments and invalid action data', async t => {
  const { intent, first, second, observed, read, write } = await fixture(t);
  const { sceneTrackId: _track, ...output } = first;
  for (const change of [
    { projectKey: undefined }, { tempo: { before: 120, value: 100 } }, { scene: undefined },
    { scene: { ...intent.scene, index: -1 } }, { scene: { ...intent.scene, index: 4096 } },
    { scene: { ...intent.scene, name: ' ' } }, { scene: { index: 3 } },
    { parts: [{ ...first, durationBeats: 1.5 }, second] }, { parts: [{ ...first, sceneTrackId: 'track' }, second] },
    { parts: [{ ...first, sceneTrackId: second.sceneTrackId }, second] }, { parts: [{ ...first, partId: second.partId }, second] },
    { parts: [{ ...output, startBeat: 0, laneIndex: 0 }, second] }, { parts: [{ ...first, startBeat: 0 }] },
    { projectKey: undefined, parts: [{ ...output, startBeat: 0, existingArrangement: { projectKey: 'score', trackId: '10' } }] },
    { parts: [{ ...output, sessionSlot: observed.parts[0]!.sessionSlot }] },
  ]) {
    const invalid = { ...intent, ...change };
    await write({ ...invalid, digest: scorePublicationDigest(invalid as Omit<ScorePublicationIntent, 'digest'>) });
    await assert.rejects(read());
  }
});

test('all observed slots must match the returned Scene and reserved tracks before a Clip attempt', async t => {
  const { intent, first, second, observed, read, write } = await fixture(t);
  const part = observed.parts[0]!, other = observed.parts[1]!, { scene } = observed;
  const digest = scorePublicationDigest(intent);
  for (const change of [
    { scene: { ...intent.scene, sceneId: scene.sceneId } }, { scene: { ...scene, sceneId: 'scene' } },
    { scene: { ...scene, sceneId: '-0' } }, { scene: { ...scene, sceneId: '015' } },
    { parts: observed.parts }, { scene, parts: [part, second] }, { scene, parts: [{ ...first, clipStarted: true }, second] },
    ...[{ trackId: '12' }, { slotIndex: 2 }, { slotId: 'slot' }, { slotId: other.sessionSlot.slotId }].map(slot =>
      ({ scene, parts: [{ ...part, sessionSlot: { ...part.sessionSlot, ...slot } }, other] })),
    { scene, parts: [{ ...part, clipId: '31' }, other] },
    { scene, parts: [{ ...part, clipStarted: true, clipId: '31', createdSnapshot: { location: { kind: 'session', slotIndex: 2 } } }, other] },
  ]) {
    await write({ ...intent, ...change, digest });
    await assert.rejects(read(), ScoreDraftRevisionError);
  }
});
