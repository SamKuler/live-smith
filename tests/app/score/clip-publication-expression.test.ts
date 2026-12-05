import assert from 'node:assert/strict';
import test from 'node:test';
import type { NoteDescription } from '@ableton-extensions/sdk';
import { publicationWindow, publishForReadback } from './support/publication-window.js';
import { waitForScore } from './support/window-fixture.js';
import { exportScoreMidi } from '../../../src/score/midi-export.js';
import { parseMidiPerformance, performanceNotes } from '../../../src/score/midi-performance.js';
import { readScoreDraft } from '../../../src/storage/score-drafts.js';

async function captured(t: test.TestContext, notes: NoteDescription[]) {
  const h = await publicationWindow(t);
  const track = await h.song.createMidiTrack();
  const clip = await track.createMidiClip(0, 4);
  clip.notes = notes.map(note => ({ ...note }));
  await h.window.openClip(clip);
  const owner = async () => (await readScoreDraft(h.dir, h.session.id, h.params().draftId)).document;
  return { ...h, clip, owner };
}

test('captured Clip publishes mute and expression through the host setter and keeps row identity after source unmute', async t => {
  const row = { pitch: 60, startTime: 0.125, duration: 1, velocity: 87, releaseVelocity: 24, muted: true, probability: 0, velocityDeviation: -8.5 };
  const ordinary = { pitch: 64, startTime: 2, duration: 1, velocity: 73, releaseVelocity: 64 };
  const h = await captured(t, [row, ordinary]);
  const first = await publishForReadback(h, 'P1');
  assert.deepEqual(h.created[1]!.notes, [row, ordinary]);
  assert.deepEqual(first.baseline.snapshot.notes, [row, ordinary]);
  assert.deepEqual(performanceNotes(parseMidiPerformance(await exportScoreMidi(await h.owner()))).map(n => n.pitch), [64]);

  h.clip.notes[0]!.muted = false;
  const capturedTarget = (await h.ledger())!.targets.find(target => target.projection !== 'notes')!;
  const writesBeforeRefresh = h.writes.notes;
  await h.call('live_reload', { targetId: capturedTarget.targetId });
  assert.equal(h.writes.notes, writesBeforeRefresh);
  const review = await h.call('live_enable');
  assert.equal(review.live?.status, 'review');
  assert.deepEqual(h.created[1]!.notes, [row, ordinary]);
  await h.call('live_confirm', { token: review.live!.preview!.token });
  await waitForScore(() => h.window.snapshot().live?.status === 'synced');
  const next = (await h.ledger())!.targets.find(target => target.targetId === first.targetId)!;
  const unmuted = { ...row, muted: false };
  assert.deepEqual(h.created[1]!.notes, [unmuted, ordinary], 'host notes after linked synchronization');
  assert.deepEqual(next.baseline.snapshot.notes, [unmuted, ordinary], 'ledger snapshot after linked synchronization');
  assert.deepEqual(next.baseline.sources.map(n => [n.id, n.originHash, n.originMembers]),
    first.baseline.sources.map(n => [n.id, n.originHash, n.originMembers]));
  assert.deepEqual(performanceNotes(parseMidiPerformance(await exportScoreMidi(await h.owner()))).map(n => n.pitch), [60, 64]);
});

test('a muted zero-attack capture exports a silent SMF and reports an invalid Live publication velocity', async t => {
  const h = await captured(t, [{ pitch: 60, startTime: 0, duration: 1, velocity: 0, muted: true }]);
  const before = h.writes.notes;
  assert.deepEqual(performanceNotes(parseMidiPerformance(await exportScoreMidi(await h.owner()))), []);
  await assert.rejects(h.call('live_publish_prepare', {layoutId: 'full-score', partIds: ['P1'], startBeat: 16, syncTempo: false }), /velocit/i);
  assert.equal(h.writes.notes, before);
  assert.deepEqual(h.clip.notes, [{ pitch: 60, startTime: 0, duration: 1, velocity: 0, muted: true }]);
});
