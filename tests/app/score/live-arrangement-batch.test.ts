import assert from 'node:assert/strict';
import test from 'node:test';
import { createScoreWindowState } from '../../../src/app/score/window-state.js';
import { sessionMutationFenceKey } from '../../../src/app/session/session-mutation-fence.js';
import { sessionMutationFence } from '../../../src/app/session/session-fences.js';
import { ArrangementRangeOccupiedError } from '../../../src/live/resolve.js';
import { loadSessionRecoveryEvents } from '../../../src/storage/events.js';
import type { ProjectClipLedger } from '../../../src/storage/score-live-project.js';
import { updateSession } from '../../../src/storage/sessions.js';
import { ScoreTrackRetryError } from '../../../src/ui/score-state.js';
import { playedNote, score } from '../../live/support/score-publication-host.js';
import { interceptStoredWrites } from '../../storage/support/sqlite-fault-test-helpers.js';
import { publicationScore, publicationWindow } from './support/publication-window.js';
import { waitForScore } from './support/window-fixture.js';

const selection = {layoutId: 'full-score', partIds: ['P1', 'P2']};

async function fixture(t: test.TestContext, xml?: string) {
  const h = await publicationWindow(t, xml);
  const first = await h.song.createMidiTrack(), second = await h.song.createMidiTrack();
  first.name = 'Keys';
  second.name = 'Strings';
  const choices = async () => (await h.window.trustedOperate('live_publish_mapped_tracks', {...h.params(), ...selection})).mappedTracks;
  const send = (trackTokens: string[], startBeat = 16, partIds = selection.partIds) =>
    h.call('live_publish_prepare', {layoutId: selection.layoutId, partIds, startBeat, destination: {kind: 'arrangement-tracks', trackTokens}});
  const publish = async () => send((await choices()).choices.map(c => c.token));
  return {...h, first, second, choices, send, publish};
}

test('Arrangement review binds ordered parts to distinct existing tracks and links to each returned Clip', async t => {
  const h = await fixture(t);
  await updateSession(h.dir, h.session.id, {approvalMode: 'low-risk', editScopes: ['midi']});
  h.second.name = h.first.name;
  const form = {...h.params(), layoutId: selection.layoutId, partId: 'P1'};
  const defaults = (await h.window.trustedOperate('live_publish_tracks', form)).publicationTracks;
  await h.window.trustedOperate('live_publish_binding', {...form, token: defaults.choices[0]!.token});
  const {choices, saved} = await h.choices();
  assert.deepEqual(saved, [{partId: 'P1', trackLabel: 'Keys', choiceToken: choices[0]!.token}]);
  const preview = (await h.send(choices.map(c => c.token), 16.5, ['P2', 'P1'])).live!.preview!;
  assert.deepEqual(preview.arrangementDestinations, [{trackIndex: 0, trackName: 'Keys'}, {trackIndex: 1, trackName: 'Keys'}]);
  assert.deepEqual(preview.actions!.map(a => a.type === 'create_midi_clip' && [a.name, a.startBeat, a.durationBeats, a.requireEmpty]),
    [['Bass', 16.5, 8, true], ['Piano', 16.5, 8, true]]);
  assert.equal(h.writes.create, 0);
  await h.confirm();
  assert.deepEqual(h.writes, {create: 2, name: 2, notes: 2});
  assert.equal(h.song.tracks.length, 2);
  assert.equal(h.song.scenes.length, 0);
  assert.equal(h.song.tempo, 120);
  assert.deepEqual(h.created.map(({clip, notes}) => [clip!.name, clip!.startTime, clip!.endTime, notes.map(n => [n.pitch, n.startTime])]),
    [['Bass', 16.5, 24.5, [[48, 0], [48, 4]]], ['Piano', 16.5, 24.5, [[60, 0], [60, 4]]]]);
  const ledger = (await h.ledger())!;
  assert.deepEqual(ledger.targets.map(row => [row.partId, row.baseline.identity]), h.created.map(({track, clip}, i) =>
    [i ? 'P1' : 'P2', {song: String(h.song.handle.id), track: String(track.handle.id), parent: String(track.handle.id), clip: String(clip!.handle.id)}]));
  assert.deepEqual(ledger.partTrackBindings!.parts, [{nativePartId: 'P1', trackId: String(h.first.handle.id), trackLabel: 'Keys'}]);
  assert.deepEqual(ledger.publicationReceipts!.map(r => [r.status, r.targetIds]), [['applied', ledger.targets.map(row => row.targetId)]]);
  await h.call('live_enable');
  await h.call('edit', {edits: [{type: 'set-pitch', noteId: 'note-P1', pitch: {step: 'D', octave: 4}}]});
  await waitForScore(() => h.window.snapshot().live?.status === 'synced');
  assert.deepEqual(h.created.map(row => row.notes.map(n => n.pitch)), [[48, 48], [62, 62]]);
  await h.call('history', {direction: 'undo'});
  await waitForScore(() => h.window.snapshot().live?.status === 'synced');
  assert.deepEqual(h.created.map(row => row.notes.map(n => n.pitch)), [[48, 48], [60, 60]]);
});

test('a part requiring two simultaneous Clips blocks all existing tracks before review', async t => {
  const h = await fixture(t, score(playedNote('one') + '<backup><duration>1</duration></backup>' +
    playedNote('two').replace('<type>', '<voice>2</voice><type>')));
  await assert.rejects(h.publish(), /needs 2 Live Clips/);
  assert.equal(h.window.snapshot().live?.preview, undefined);
  assert.equal(h.writes.create, 0);
});

test('a partial overlap on the last track blocks the batch and renewed tokens preserve the map for an adjacent range', async t => {
  const h = await fixture(t);
  const neighbor = await h.second.createMidiClip(17, 7);
  neighbor.name = 'Bass';
  const writes = {...h.writes};
  const tokens = (await h.choices()).choices.map(c => c.token);
  let retry: string[] = [];
  await assert.rejects(h.send(tokens), (reason: unknown) => {
    assert.ok(reason instanceof ScoreTrackRetryError && 'replacements' in reason.retry);
    const {replacements} = reason.retry;
    retry = tokens.map(token => replacements[token]!);
    assert.ok(retry.every((token, i) => token && token !== tokens[i]));
    return true;
  });
  assert.equal(h.window.snapshot().live?.preview, undefined);
  assert.deepEqual(h.writes, writes);
  await h.send(retry, 24);
  await h.confirm();
  assert.equal(h.first.arrangementClips[0]!.startTime, 24);
  assert.equal(h.first.arrangementClips[0]!.name, 'Piano');
  assert.deepEqual(h.second.arrangementClips.map(c => [c.startTime, c.endTime]), [[17, 24], [24, 32]]);
  assert.deepEqual(neighbor.notes, []);
});

test('Arrangement mapping accepts one observed track per part, one start and no tempo or Scene settings', async t => {
  const h = await fixture(t);
  const trackTokens = (await h.choices()).choices.map(c => c.token);
  const destination = {kind: 'arrangement-tracks', trackTokens};
  await assert.rejects(h.send([trackTokens[0]!, trackTokens[0]!]));
  await assert.rejects(h.send(trackTokens.slice(1)));
  await assert.rejects(h.send(trackTokens, -1));
  for (const extra of [{}, {startBeat: 16, syncTempo: false}, {startBeat: 16, destination: {...destination, name: 'Verse'}}])
    await assert.rejects(h.call('live_publish_prepare', {...selection, destination, ...extra}));
  h.second.name = 'Brass';
  await assert.rejects(h.send(trackTokens));
  assert.equal(h.window.snapshot().live?.preview, undefined);
  assert.equal(h.writes.create, 0);
});

test('matching part names retain their ordinals and an unrelated track can change during review', async t => {
  const h = await fixture(t, publicationScore.replace('Piano', 'Bass'));
  const third = await h.song.createMidiTrack();
  third.name = 'Lead';
  const {choices} = await h.choices();
  const review = await h.send([choices[2]!.token, choices[0]!.token]);
  assert.deepEqual(review.live!.preview!.arrangementDestinations, [
    {trackIndex: 2, trackName: 'Lead', partLabel: '1 · Bass'},
    {trackIndex: 0, trackName: 'Keys', partLabel: '2 · Bass'},
  ]);
  h.second.name = 'Lead';
  const neighbor = await h.second.createMidiClip(16, 8);
  await h.confirm();
  assert.deepEqual(h.created.map(row => row.notes.map(n => n.pitch)), [[48, 48], [], [60, 60]]);
  assert.equal(h.second.arrangementClips[0], neighbor);
});

for (const change of ['scope', 'approval', 'reordered tracks', 'last track occupied'] as const)
test('queued automatic Arrangement publication stops before any write after a change to ' + change, async t => {
  const h = await fixture(t);
  h.second.name = h.first.name;
  await updateSession(h.dir, h.session.id, {approvalMode: 'everything', editScopes: ['midi']});
  const release = Promise.withResolvers<void>();
  const held = h.queue.run(new AbortController().signal, () => release.promise);
  const pending = h.publish();
  try {
    await waitForScore(() => sessionMutationFence.hasQueuedOrActive(sessionMutationFenceKey(h.dir, h.session.id), 'score-live'));
    if (change === 'scope') await updateSession(h.dir, h.session.id, {editScopes: ['structure']});
    if (change === 'approval') await updateSession(h.dir, h.session.id, {approvalMode: 'low-risk'});
    if (change === 'reordered tracks') h.songData.tracks.reverse();
    if (change === 'last track occupied') await h.second.createMidiClip(23, 2);
  } finally { release.resolve(); }
  await held;
  await assert.rejects(pending);
  assert.equal(h.writes.create, change === 'last track occupied' ? 1 : 0);
  assert.equal(h.first.arrangementClips.length, 0);
  assert.equal((await h.ledger())?.publication, undefined);
  assert.ok(!(await loadSessionRecoveryEvents(h.dir, h.session.id)).some(e => e.kind === 'apply_requested'));
});

function onReservation(t: test.TestContext, index: number, effect: () => void) {
  let fired = false;
  return interceptStoredWrites(t, {afterCommit(writes) {
    for (const write of writes) {
      if (fired || !write.key.includes('/live-project/')) continue;
      const ledger: ProjectClipLedger = JSON.parse(write.bytes.toString());
      if (ledger.publication?.parts[index]?.clipStarted) {
        fired = true;
        effect();
      }
    }
  }});
}

test('a later track occupied during the first reservation cancels without invoking the SDK', async t => {
  const h = await fixture(t);
  const neighbor = await h.second.createMidiClip(0, 1);
  const before = {...h.writes};
  await h.publish();
  const restore = onReservation(t, 0, () => Object.defineProperties(neighbor, {startTime: {value: 16}, endTime: {value: 17}}));
  await assert.rejects(h.confirm(), ArrangementRangeOccupiedError);
  restore();
  const pending = (await h.ledger())!.publication!;
  assert.ok(pending.parts.every(p => !p.clipStarted));
  await h.window.trustedOperate('live_recheck', {draftId: h.params().draftId});
  assert.equal((await h.ledger())!.publicationReceipts![0]!.status, 'cancelled');
  assert.deepEqual(h.writes, before);
});

for (const fault of ['track renamed', 'notes rejected', 'lost acknowledgement', 'lost handle'] as const)
test('second Arrangement Clip recovery after ' + fault + ' uses persisted evidence without replaying writes', async t => {
  const h = await fixture(t);
  await updateSession(h.dir, h.session.id, {approvalMode: 'everything', editScopes: ['midi']});
  const restore = onReservation(t, 1, () => {
    if (fault === 'track renamed') h.second.name = 'Brass';
    if (fault === 'notes rejected') h.rejectNotes(true);
    if (fault === 'lost acknowledgement') h.failOutput(1);
    if (fault === 'lost handle') h.loseClip(true);
  });
  await assert.rejects(h.publish());
  restore();
  const pending = (await h.ledger())!.publication!;
  assert.deepEqual(pending.parts.map(p => [p.existingArrangement, p.startBeat, p.durationBeats]),
    [h.first, h.second].map(track => [{projectKey: 'score', trackId: String(track.handle.id)}, 16, 8]));
  assert.equal(pending.parts[0]!.clipId, String(h.created[0]!.clip!.handle.id));
  assert.equal(h.window.snapshot().live!.canPublish, false);
  const writes = {...h.writes}, draftId = h.params().draftId;
  assert.equal(writes.create, fault === 'track renamed' ? 1 : 2);
  await h.window.close();
  const next = await createScoreWindowState({...h.options, source: {kind: 'draft', id: draftId}});
  t.after(() => next.close());
  const recheck = () => next.trustedOperate('live_recheck', {draftId});
  if (fault === 'lost handle') {
    assert.equal(pending.parts[1]!.clipStarted, true);
    assert.equal(pending.parts[1]!.clipId, undefined);
    await assert.rejects(recheck());
    await assert.rejects(recheck());
    assert.deepEqual((await h.ledger())!.publication, pending);
    assert.equal(next.snapshot().live?.canPublish, false);
  } else {
    await recheck();
    await recheck();
    const complete = fault === 'lost acknowledgement';
    const ledger = (await h.ledger())!;
    assert.equal(ledger.publication, undefined);
    assert.deepEqual(ledger.targets.map(row => row.partId), complete ? ['P1', 'P2'] : ['P1']);
    const result = [[pending.id, complete ? 'applied' : 'partial']];
    assert.deepEqual(ledger.publicationReceipts!.map(r => [r.id, r.status]), result);
    const events = (await loadSessionRecoveryEvents(h.dir, h.session.id)).filter(event => event.kind === 'apply_result');
    assert.deepEqual(events.map(event => [event.applyOperation!.id, event.applyOperation!.status]), result);
    assert.equal(next.snapshot().live!.canPublish, true);
  }
  assert.deepEqual(h.writes, writes);
});

test('reopening a failed second publication shows the pending revision instead of earlier Clip matches', async t => {
  const h = await fixture(t);
  await updateSession(h.dir, h.session.id, {approvalMode: 'everything', editScopes: ['midi']});
  await h.send((await h.choices()).choices.map(row => row.token), 0);
  const previous = h.window.snapshot().live!.lastResult!;
  assert.equal(previous.status, 'applied');
  await h.call('edit', {edits: [{type: 'set-pitch', noteId: 'note-P1', pitch: {step: 'D', octave: 4}}]});
  const restore = onReservation(t, 1, () => h.rejectNotes(true));
  await assert.rejects(h.publish());
  restore();
  const pending = (await h.ledger())!.publication!;
  assert.notEqual(pending.revision, previous.revision);
  const { draftId } = h.params();
  await h.window.close();
  const reopened = await createScoreWindowState({...h.options, source: {kind: 'draft', id: draftId}});
  t.after(() => reopened.close());
  const live = reopened.snapshot().live!;
  assert.equal(live.status, 'unconfirmed');
  assert.deepEqual(live.lastResult, {revision: pending.revision, status: 'pending', targets: []});
});

test('overwriting an exact Clip is explicit even in Accept Everything and keeps its identity in a mixed batch', async t => {
  const h = await fixture(t);
  await updateSession(h.dir, h.session.id, {approvalMode: 'everything', editScopes: ['midi']});
  const old = await h.second.createMidiClip(16, 8);
  old.name = 'Keep this name';
  old.notes = [{pitch: 36, startTime: 0, duration: 1, velocity: 74}];
  const before = {...h.writes};
  const review = (await h.publish()).live!.preview!;
  assert.deepEqual(review.overwrites, [{partIndex: 1, clipName: old.name, noteCount: 1}]);
  assert.deepEqual(h.writes, before);
  await h.call('live_cancel_project', { token: review.token });
  await assert.rejects(h.call('live_confirm_project', {token: review.token}));
  assert.deepEqual(h.writes, before);
  await h.publish();
  await h.confirm();
  assert.deepEqual(h.writes, {create: 2, name: 2, notes: 3});
  assert.equal(h.second.arrangementClips[0], old);
  assert.equal(old.name, 'Keep this name');
  assert.deepEqual(old.notes.map(n => n.pitch), [48,48]);
  assert.equal((await h.ledger())!.targets[1]!.baseline.identity.clip, String(old.handle.id));
  await h.call('live_enable');
  const linked = await h.publish();
  assert.equal(linked.live?.preview, undefined);
  assert.equal(linked.live?.linked, true);
  assert.deepEqual(h.writes, {create: 2, name: 2, notes: 3});
  await h.call('edit', {edits: [{type: 'set-pitch', noteId: 'note-P2', pitch: {step: 'D', octave: 3}}]});
  await waitForScore(() => h.window.snapshot().live?.status === 'synced');
  assert.deepEqual(old.notes.map(n => n.pitch), [50,50]);
  await h.call('history', {direction:'undo'});
  await waitForScore(() => h.window.snapshot().live?.status === 'synced');
  assert.deepEqual(old.notes.map(n => n.pitch), [48,48]);
});

for (const change of ['replaced', 'notes', 'renamed', 'overlap', 'scope'] as const)
test('overwrite confirmation stops the entire batch before any write after a change to ' + change, async t => {
  const h = await fixture(t);
  const clip = await h.second.createMidiClip(16, 8);
  await h.publish();
  if (change === 'replaced') {
    h.second.arrangementClips.splice(0,1);
    await h.second.createMidiClip(16, 8);
  }
  if (change === 'notes') clip.notes = [{pitch: 44, startTime: 0, duration: 1}];
  if (change === 'renamed') clip.name = 'New name';
  if (change === 'overlap') await h.second.createMidiClip(23, 2);
  if (change === 'scope') await updateSession(h.dir,h.session.id,{editScopes:[]});
  const before = {...h.writes};
  await assert.rejects(h.confirm());
  assert.deepEqual(h.writes,before);
  assert.equal(h.first.arrangementClips.length,0);
  assert.equal((await h.ledger())?.publication,undefined);
});

for (const lost of [true, false]) test('overwrite recovery after ' + (lost ? 'lost acknowledgement' : 'rejected write') + ' is read-only', async t => {
  const h = await fixture(t);
  const before = await h.first.createMidiClip(16, 8);
  before.notes = [{pitch: 30, startTime: 0, duration: 1}];
  await h.publish();
  if (lost) h.failNotes(true);
  else h.rejectNotes(true);
  await assert.rejects(h.confirm());
  const writes = {...h.writes};
  const draftId = h.params().draftId;
  await h.window.close();
  const next = await createScoreWindowState({...h.options,source:{kind:'draft',id:draftId}});
  t.after(() => next.close());
  await next.trustedOperate('live_recheck',{draftId});
  const ledger = (await h.ledger())!;
  assert.equal(ledger.publicationReceipts!.at(-1)!.status, lost ? 'partial' : 'cancelled');
  assert.deepEqual(ledger.targets.map(t=>t.baseline.identity.clip), lost ? [String(before.handle.id)] : []);
  assert.deepEqual(h.writes,writes);
});

test('a matching range with notes outside its visible interval cannot be overwritten', async t => {
  const h = await fixture(t);
  const clip = await h.first.createMidiClip(16, 8);
  clip.notes = [{pitch: 55, startTime: 7, duration: 3}];
  const before = {...h.writes};
  await assert.rejects(h.publish(),/outside the selection/);
  assert.deepEqual(h.writes, before);
  assert.equal(h.window.snapshot().live!.preview, undefined);
});

test('a Clip changed during the reservation stays untouched and rechecking retires the uncalled overwrite', async t => {
  const h = await fixture(t);
  const existing = await h.first.createMidiClip(16, 8);
  await h.publish();
  const external = [{pitch: 38, startTime: 1, duration: 2}];
  const restore = onReservation(t, 0, () => { existing.notes = external; });
  try { await assert.rejects(h.confirm()); } finally { restore(); }
  await h.window.trustedOperate('live_recheck', {draftId: h.params().draftId});
  assert.deepEqual(existing.notes, external);
  assert.equal(h.second.arrangementClips.length, 0);
  assert.equal((await h.ledger())!.publicationReceipts!.at(-1)!.status, 'cancelled');
});

test('an exact Clip plus a second overlap blocks every overwrite', async t => {
  const h = await fixture(t);
  await h.first.createMidiClip(16, 8);
  await h.second.createMidiClip(16, 8);
  await h.second.createMidiClip(21, 1);
  const before = {...h.writes};
  await assert.rejects(h.publish(), ScoreTrackRetryError);
  assert.equal(h.window.snapshot().live!.preview, undefined);
  assert.deepEqual(h.writes, before);
});
