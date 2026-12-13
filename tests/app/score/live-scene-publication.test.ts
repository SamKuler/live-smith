import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ClipSlot, MidiClip, MidiTrack, Scene } from '@ableton-extensions/sdk';
import { LiveMutationQueue } from '../../../src/app/live-mutation-queue.js';
import { createScoreWindowState } from '../../../src/app/score/window-state.js';
import { sessionMutationFence } from '../../../src/app/session/session-fences.js';
import { sessionMutationFenceKey } from '../../../src/app/session/session-mutation-fence.js';
import { objectInteractionContext } from '../../../src/live/context.js';
import { loadSessionRecoveryEvents } from '../../../src/storage/events.js';
import { readScoreDraft, readScoreOriginal } from '../../../src/storage/score-drafts.js';
import { readProjectClipLedger, type ProjectClipLedger } from '../../../src/storage/score-live-project.js';
import { createSession, updateSession } from '../../../src/storage/sessions.js';
import type { ScorePublicationView } from '../../../src/ui/score-state.js';
import { playedNote, score } from '../../live/support/score-publication-host.js';
import { scoreSceneHost } from '../../live/support/score-scene-host.js';
import { interceptStoredWrites, type StoredWrite } from '../../storage/support/sqlite-fault-test-helpers.js';
import { publicationScore } from './support/publication-window.js';
import { waitForScore } from './support/window-fixture.js';

const full = {layoutId: 'full-score', partIds: ['P1', 'P2']};
type Selection = ScorePublicationView & {partIds: string[]};

async function fixture(t: test.TestContext, xml = publicationScore) {
  const host = scoreSceneHost(), queue = new LiveMutationQueue();
  const dir = await mkdtemp(join(tmpdir(), 'score-scene-')), projectKey = 'score';
  const interaction = objectInteractionContext(host.context, host.audio.clipSlots[0]!.handle);
  const session = await createSession(dir, {title: 'Scene publication', projectKey, scope: interaction.scope});
  const options = {storageDirectory: dir, sessionId: session.id, projectKey, live: {context: host.context, interaction, mutationQueue: queue}};
  let window = await createScoreWindowState(options);
  t.after(async () => { await window.close(); await rm(dir, {recursive: true, force: true}); });
  await window.importFile('Original.musicxml', Buffer.from(xml));
  const params = () => ({draftId: window.snapshot().draft.id, expectedRevision: window.snapshot().draft.revision});
  const call = (method: string, extra = {}) => window.trustedOperate(method, {...params(), ...extra});
  const choices = async (form: Selection = full) =>
    (await window.trustedOperate('live_publish_mapped_tracks', {...params(), ...form})).mappedTracks;
  const tokens = async () => (await choices()).choices.map(choice => choice.token);
  const prepare = (trackTokens: string[], form: Selection = full, name = 'Chorus') =>
    call('live_publish_prepare', {...form, destination: {kind: 'new-scene', name, trackTokens}});
  const publish = async () => prepare(await tokens());
  const confirm = () => call('live_confirm_project', {token: window.snapshot().live!.preview!.token});
  const recheck = () => window.trustedOperate('live_recheck', {draftId: params().draftId});
  const ledger = () => readProjectClipLedger(dir, session.id, params().draftId, {projectKey});
  const reopen = async () => {
    const id = params().draftId;
    await window.close();
    window = await createScoreWindowState({...options, source: {kind: 'draft', id}});
  };
  return {...host, get window() {return window;}, dir, session, queue, params, call, choices, tokens, prepare, publish, confirm, ledger, recheck, reopen};
}

function createdClip(track: MidiTrack<'1.0.0'>) {
  const clip = track.clipSlots[1]!.clip;
  assert.ok(clip instanceof MidiClip);
  return clip;
}

test('Scene review maps parts in request order, appends one row and links edits and undo to the observed Clips', async t => {
  const h = await fixture(t);
  const original = (await readScoreDraft(h.dir, h.session.id, h.params().draftId)).document;
  const tracks = [...h.song.tracks], devices = tracks.map(track => track.devices);
  const before = structuredClone(h.clipData.notes);
  const {choices, saved} = await h.choices();
  assert.deepEqual(saved, []);
  assert.deepEqual(choices.map(c => [c.trackIndex, c.trackName]), [[0, 'Lead'], [2, 'Bass']]);
  assert.ok(choices.every(c => c.trackKey));
  assert.notEqual(choices[0]!.trackKey, choices[1]!.trackKey);
  const order = {...full, partIds: ['P2', 'P1']};
  const preview = (await h.prepare(choices.map(choice => choice.token), order, '  Chorus  ')).live!.preview!;
  assert.deepEqual(preview.sceneDestination, {sceneIndex: 1, sceneName: 'Chorus',
    tracks: [{trackIndex: 0, trackName: 'Lead'}, {trackIndex: 2, trackName: 'Bass'}]});
  assert.deepEqual(preview.actions!.map(action => action.type), ['create_scene', 'create_session_midi_clip', 'create_session_midi_clip']);
  assert.deepEqual(preview.actions!.filter(a => a.type === 'create_session_midi_clip')
    .map(a => [a.name, a.slotIndex, a.requireEmpty, a.durationBeats]), [['Bass', 1, true, 8], ['Piano', 1, true, 8]]);
  assert.equal(h.writes.scene, 0);
  await h.confirm();
  assert.deepEqual(h.song.scenes.map(scene => scene.name), ['Verse', 'Chorus']);
  assert.equal(h.song.tempo, 125);
  assert.equal(h.song.tracks.length, tracks.length);
  for (const [index, track] of tracks.entries()) {
    assert.equal(h.song.tracks[index], track);
    assert.equal(track.devices, devices[index]);
    assert.equal(track.clipSlots.length, 2);
  }
  assert.deepEqual(h.song.tracks.map(track => track.devices.map(d => d.name)), [['Wavetable'], ['Echo'], ['Operator']]);
  assert.equal(h.audio.clipSlots[1]!.clip, null);
  assert.equal(h.slot.clip, h.clip);
  assert.equal(h.bass.clipSlots[0]!.clip, null);
  const bass = createdClip(h.track), piano = createdClip(h.bass);
  assert.deepEqual([bass.name, piano.name], ['Bass', 'Piano']);
  assert.deepEqual([bass, piano].map(clip => clip.notes.map(n => [n.pitch, n.startTime, n.duration])),
    [[[48, 0, 4], [48, 4, 4]], [[60, 0, 4], [60, 4, 4]]]);
  const ledger = (await h.ledger())!;
  assert.deepEqual(ledger.targets.map(target => [target.partId, target.projectBeat, target.baseline.identity]), [
    ['P2', 0, {song: '1', track: String(h.track.handle.id), parent: String(h.track.clipSlots[1]!.handle.id), clip: String(bass.handle.id)}],
    ['P1', 0, {song: '1', track: String(h.bass.handle.id), parent: String(h.bass.clipSlots[1]!.handle.id), clip: String(piano.handle.id)}],
  ]);
  assert.equal(ledger.publicationReceipts![0]!.status, 'applied');
  assert.deepEqual((await readScoreDraft(h.dir, h.session.id, h.params().draftId)).document, original);
  assert.equal((await readScoreOriginal(h.dir, h.session.id, h.params().draftId))!.bytes.toString(), publicationScore);
  await h.reopen();
  assert.deepEqual(h.window.snapshot().live!.lastPublication, {...order, kind: 'new-scene'});
  const restored = await h.choices();
  assert.deepEqual(restored.saved.map(s => [s.partId, s.choiceToken]),
    [['P1', restored.choices[1]!.token], ['P2', restored.choices[0]!.token]]);
  await h.call('live_enable');
  await h.call('edit', {edits: [{type: 'set-pitch', noteId: 'note-P1', pitch: {step: 'D', octave: 4}}]});
  await waitForScore(() => h.window.snapshot().live?.status === 'synced');
  assert.deepEqual(piano.notes.map(n => n.pitch), [62, 62]);
  await h.call('history', {direction: 'undo'});
  await waitForScore(() => h.window.snapshot().live?.status === 'synced');
  assert.deepEqual(piano.notes.map(n => n.pitch), [60, 60]);
  assert.deepEqual(bass.notes.map(n => n.pitch), [48, 48]);
  assert.deepEqual(h.clipData.notes, before);
  assert.deepEqual(h.writes, {scene: 1, sceneName: 1, create: [8, 8], name: 2, notes: 4});
});

test('saved tracks are scoped to native parts and one-time Scene choices leave the defaults intact', async t => {
  const h = await fixture(t);
  await h.window.importFile('Second.musicxml', Buffer.from(publicationScore.replace('<step>C</step>', '<step>G</step>')), h.params());
  const [first, second] = h.window.snapshot().workspace.sources!;
  const view = {sourceId: second!.id, partIds: ['P1', 'P2']};
  const part = {...h.params(), sourceId: view.sourceId, partId: 'P1'};
  const tracks = (await h.window.trustedOperate('live_publish_tracks', part)).publicationTracks;
  await h.window.trustedOperate('live_publish_binding', {...part, token: tracks.choices[0]!.token});
  const other = await h.choices({...view, sourceId: first!.id});
  assert.deepEqual(other.saved, []);
  await assert.rejects(h.prepare(other.choices.map(c => c.token), view));
  const {choices, saved} = await h.choices(view);
  assert.deepEqual(saved, [{partId: 'P1', trackLabel: 'Lead', choiceToken: choices[0]!.token}]);
  await h.prepare([choices[1]!.token], {...view, partIds: ['P1']});
  await h.confirm();
  assert.deepEqual(createdClip(h.bass).notes.map(n => n.pitch), [67, 67]);
  assert.equal(h.track.clipSlots[1]!.clip, null);
  const ledger = (await h.ledger())!;
  assert.deepEqual(ledger.targets.map(t => [t.sourceId, t.partId]), [[second!.id, 'P1']]);
  assert.equal(ledger.partTrackBindings!.parts[0]!.trackId, String(h.track.handle.id));
});

test('the review keeps the chosen part ordinal when names repeat and only the second part is published', async t => {
  const h = await fixture(t, publicationScore.replace('Piano', 'Bass'));
  const tokens = await h.tokens();
  const result = await h.prepare([tokens[1]!], {...full, partIds:['P2']});
  assert.equal(result.live!.preview!.sceneDestination!.tracks[0]!.partLabel, '2 · Bass');
  await h.confirm();
  assert.equal(createdClip(h.bass).name, 'Bass');
  assert.equal(h.track.clipSlots[1]!.clip, null);
});

test('Scene preparation accepts only current distinct MIDI choices for the observed parts and no placement or tempo overrides', async t => {
  const h = await fixture(t);
  const one = {...full, partIds: ['P1']};
  const single = await h.choices(one);
  await assert.rejects(h.prepare(single.choices.map(choice => choice.token)));
  const arrangement = await h.window.trustedOperate('live_publish_tracks', {...h.params(), layoutId: full.layoutId, partId: 'P1'});
  await assert.rejects(h.prepare(arrangement.publicationTracks.choices.map(choice => choice.token)));
  const tokens = await h.tokens();
  await assert.rejects(h.prepare([tokens[0]!, tokens[0]!]));
  await assert.rejects(h.prepare(tokens.slice(0, 1)));
  await assert.rejects(h.prepare(tokens, full, '  '));
  await assert.rejects(h.prepare(tokens, full, 'a'.repeat(121)));
  const destination = {kind: 'new-scene', name: 'Chorus', trackTokens: tokens};
  for (const extra of [{startBeat: 0}, {syncTempo: true}, {destination: {...destination, sceneIndex: 0}}]) {
    await assert.rejects(h.call('live_publish_prepare', {...full, destination, ...extra}));
  }
  assert.equal(h.window.snapshot().live?.preview, undefined);
  assert.equal(h.writes.scene, 0);
});

test('Scene choices expire on refresh, use, track changes, score edit and disconnect', async t => {
  const h = await fixture(t);
  const stale = await h.tokens();
  await h.tokens();
  await assert.rejects(h.prepare(stale));
  const chosen = await h.tokens();
  const review = (await h.prepare(chosen)).live!.preview!;
  await h.call('live_cancel_project', {token: review.token});
  await assert.rejects(h.prepare(chosen));
  const renamed = await h.tokens();
  h.trackData.name = 'Strings';
  await assert.rejects(h.prepare(renamed));
  const reordered = await h.tokens();
  h.songData.tracks.reverse();
  await assert.rejects(h.prepare(reordered));
  const beforeEdit = await h.tokens();
  await h.call('edit', {edits: [{type: 'set-pitch', noteId: 'note-P1', pitch: {step: 'D', octave: 4}}]});
  await assert.rejects(h.prepare(beforeEdit));
  const beforeDisconnect = await h.tokens();
  h.window.revokeLive();
  await assert.rejects(h.prepare(beforeDisconnect));
  assert.equal(h.writes.scene, 0);
});

test('a later part that needs two Clips blocks the entire Scene, while a selection keeps the full repeated rest tail', async t => {
  const xml = score('<barline location="left"><repeat direction="forward"/></barline>' + playedNote('one') +
    '<backup><duration>1</duration></backup>' + playedNote('two').replace('<type>', '<voice>2</voice><type>') +
    '<note><rest/><duration>3</duration><type>half</type><dot/></note><barline location="right"><repeat direction="backward"/></barline>');
  const h = await fixture(t, xml);
  await updateSession(h.dir, h.session.id, {approvalMode: 'everything', editScopes: ['structure', 'midi']});
  await assert.rejects(h.publish(), /needs 2 Live Clips/);
  assert.equal(h.writes.scene, 0);
  await h.prepare([(await h.tokens())[0]!], {...full, partIds: ['P1']});
  assert.deepEqual(h.writes.create, [8]);
  assert.deepEqual(createdClip(h.track).notes.map(n => [n.startTime, n.duration]), [[0, 1], [4, 1]]);
  assert.equal(h.bass.clipSlots[1]!.clip, null);
});

test('Scene preparation checks both scopes even under automatic approval and low risk reviews the full plan', async t => {
  const h = await fixture(t);
  for (const scope of ['structure', 'midi'] as const) {
    await updateSession(h.dir, h.session.id, {approvalMode: 'everything', editScopes: [scope]});
    await assert.rejects(h.publish(), /edit scope/);
  }
  await updateSession(h.dir, h.session.id, {approvalMode: 'low-risk', editScopes: ['structure', 'midi']});
  const review = (await h.publish()).live!.preview!;
  assert.equal(review.actions!.length, 3);
  assert.equal(h.writes.scene, 0);
  await updateSession(h.dir, h.session.id, {editScopes: ['structure']});
  await assert.rejects(h.confirm());
  assert.equal(h.writes.scene, 0);
});

for (const change of ['scope', 'approval', 'replaced track', 'new Scene'] as const)
test('queued automatic Scene creation stops after a change to ' + change, async t => {
  const h = await fixture(t);
  await updateSession(h.dir, h.session.id, {approvalMode: 'everything', editScopes: ['midi', 'structure']});
  let release!: () => void;
  const held = h.queue.run(new AbortController().signal, () => new Promise<void>(resolve => {release = resolve;}));
  const pending = h.publish();
  try {
    await waitForScore(() => sessionMutationFence.hasQueuedOrActive(sessionMutationFenceKey(h.dir, h.session.id), 'score-live'));
    if (change === 'scope') await updateSession(h.dir, h.session.id, {editScopes: ['structure']});
    if (change === 'approval') await updateSession(h.dir, h.session.id, {approvalMode: 'low-risk'});
    if (change === 'replaced track') {
      const track = h.object(MidiTrack.prototype, {handle: {id: 888n}, parent: h.song, name: h.bass.name,
        devices: h.bass.devices, clipSlots: [], arrangementClips: [], takeLanes: []});
      track.clipSlots.push(h.object(ClipSlot.prototype, {handle: {id: 889n}, parent: track, clip: null}));
      h.songData.tracks[2] = track;
    }
    if (change === 'new Scene') await h.song.createScene(-1);
  } finally { release(); }
  await held;
  await assert.rejects(pending);
  assert.deepEqual(h.writes, {scene: change === 'new Scene' ? 1 : 0, sceneName: 0, create: [], name: 0, notes: 0});
  assert.equal((await h.ledger())?.publication, undefined);
  assert.equal(h.window.snapshot().live?.canPublish, true);
  assert.ok(!(await loadSessionRecoveryEvents(h.dir, h.session.id)).some(e => e.kind === 'apply_requested'));
});

for (const fault of ['Scene name rejected', 'second Clip notes rejected', 'last acknowledgement lost'] as const)
test('Scene recheck after ' + fault + ' links only confirmed Clips and records one result', async t => {
  const h = await fixture(t);
  if (fault === 'Scene name rejected') h.failures.rejectSceneName = true;
  if (fault === 'second Clip notes rejected') h.failures.rejectNotes = 1;
  if (fault === 'last acknowledgement lost') h.failures.loseNotes = 1;
  await h.publish();
  await assert.rejects(h.confirm());
  const pending = (await h.ledger())!.publication!;
  assert.equal(pending.scene!.sceneId, String(h.song.scenes[1]!.handle.id));
  assert.deepEqual(pending.parts.map(p => [p.sceneTrackId, p.sessionSlot]), [h.track, h.bass].map(track => [
    String(track.handle.id), {trackId: String(track.handle.id), slotId: String(track.clipSlots[1]!.handle.id), slotIndex: 1},
  ]));
  const review = h.window.snapshot().live!;
  assert.equal(review.canPublish, false);
  assert.equal(review.canRecheck, true);
  assert.equal(review.lastResult?.status, 'pending');
  assert.deepEqual(review.lastResult?.scene, {index: 1, name: 'Chorus', partCount: 2});
  const writes = structuredClone(h.writes);
  const count = fault === 'Scene name rejected' ? 0 : fault === 'second Clip notes rejected' ? 1 : 2;
  const status = count === 2 ? 'applied' : 'partial';
  assert.deepEqual(writes.create, count ? [8, 8] : []);
  if (count) {
    assert.equal(pending.parts[1]!.clipId, String(createdClip(h.bass).handle.id));
    assert.deepEqual(createdClip(h.bass).notes.map(n => n.pitch), count === 2 ? [48, 48] : []);
  }
  await h.reopen();
  await h.recheck();
  await h.reopen();
  await h.recheck();
  const ledger = (await h.ledger())!;
  assert.equal(ledger.publication, undefined);
  assert.deepEqual(ledger.targets.map(target => target.partId), full.partIds.slice(0, count));
  assert.deepEqual(ledger.publicationReceipts!.map(r => [r.id, r.status, r.eventRecorded]), [[pending.id, status, true]]);
  const results = (await loadSessionRecoveryEvents(h.dir, h.session.id)).filter(e => e.kind === 'apply_result');
  assert.deepEqual(results.map(e => [e.applyOperation!.id, e.applyOperation!.status]), [[pending.id, status]]);
  const live = h.window.snapshot().live!;
  assert.equal(live.lastResult?.status, status);
  assert.equal(live.lastResult?.targets.length, count);
  assert.deepEqual(live.lastResult?.scene, {index: 1, name: h.song.scenes[1]!.name, partCount: 2});
  assert.equal(live.canPublish, true);
  assert.deepEqual(h.writes, writes);
});

for (const lost of ['Scene', 'Clip'] as const)
test('lost ' + lost + ' creation return remains unresolved despite matching contents and repeated rechecks', async t => {
  const h = await fixture(t);
  if (lost === 'Scene') h.failures.loseSceneReturn = true;
  else h.failures.loseClipReturn = 1;
  await h.publish();
  await assert.rejects(h.confirm());
  const pending = (await h.ledger())!.publication!;
  assert.equal(pending.scene!.started, true);
  if (lost === 'Scene') {
    assert.equal(pending.scene!.sceneId, undefined);
    assert.ok(pending.parts.every(p => !p.sessionSlot && !p.clipStarted));
    assert.deepEqual(h.writes, {scene: 1, sceneName: 0, create: [], name: 0, notes: 0});
    h.song.scenes[1]!.name = pending.scene!.name;
  } else {
    const part = pending.parts[1]!, clip = createdClip(h.bass);
    assert.equal(part.clipStarted, true);
    assert.equal(part.clipId, undefined);
    assert.deepEqual(h.writes, {scene: 1, sceneName: 1, create: [8, 8], name: 1, notes: 1});
    clip.name = part.name;
    clip.notes = part.sources;
  }
  const writes = structuredClone(h.writes);
  await h.reopen();
  await assert.rejects(h.recheck());
  await assert.rejects(h.recheck());
  assert.deepEqual((await h.ledger())!.publication, pending);
  assert.equal(h.window.snapshot().live?.canPublish, false);
  assert.deepEqual(h.writes, writes);
});

test('rechecking a moved Scene follows the returned Scene, slot and Clip identities without repeating any writes', async t => {
  const h = await fixture(t);
  h.failures.loseNotes = 1;
  await h.publish();
  await assert.rejects(h.confirm());
  const writes = structuredClone(h.writes);
  h.song.scenes.reverse();
  for (const track of h.song.tracks) track.clipSlots.reverse();
  await h.reopen();
  await h.recheck();
  const result = h.window.snapshot().live!;
  assert.equal(result.lastResult?.status, 'applied');
  assert.equal(result.lastResult?.scene?.index, 0);
  assert.deepEqual(result.sources?.map(row => row.location?.kind === 'session' && row.location.slotIndex), [0,0]);
  assert.deepEqual(h.writes, writes);
});

test('a same-name substitute Scene cannot supply recovery evidence for Clips in the original row', async t => {
  const h = await fixture(t);
  h.failures.loseNotes = 1;
  await h.publish();
  await assert.rejects(h.confirm());
  const original = h.song.scenes[1]!;
  h.song.scenes[1] = h.object(Scene.prototype, {handle: {id: 700n}, parent: h.song, name: original.name});
  await h.reopen();
  await assert.rejects(h.recheck());
  assert.equal((await h.ledger())!.targets.length, 0);
  h.song.scenes[1] = original;
  await h.recheck();
  assert.equal((await h.ledger())!.targets.length, 2);
  assert.deepEqual(h.writes, {scene: 1, sceneName: 1, create: [8, 8], name: 2, notes: 2});
});

function sceneWrite(write: StoredWrite) {
  if (!write.key.includes('/live-project/')) return;
  const ledger: ProjectClipLedger = JSON.parse(write.bytes.toString());
  return ledger.publication?.scene;
}

test('a musician renaming the returned Scene wins over the reviewed name and stops the following Clip writes', async t => {
  const h = await fixture(t);
  await h.publish();
  let renamed = false;
  interceptStoredWrites(t, {afterCommit(writes) {
    if (!renamed && writes.some(write => sceneWrite(write)?.sceneId)) {
      renamed = true;
      h.song.scenes[1]!.name = 'Singer cue';
    }
  }});
  await assert.rejects(h.confirm());
  assert.equal(h.song.scenes[1]!.name, 'Singer cue');
  assert.deepEqual(h.writes.create, []);
  await h.recheck();
  assert.deepEqual(h.window.snapshot().live?.lastResult?.scene, {index:1, name:'Singer cue', partCount:2});
  assert.equal(h.window.snapshot().live?.lastResult?.status, 'partial');
});

test('a track rename after the Scene reservation cancels without leaving an ambiguous SDK call', async t => {
  const h = await fixture(t);
  await h.publish();
  let changed = false;
  interceptStoredWrites(t, {afterCommit(writes) {
    if (!changed && writes.some(write => sceneWrite(write)?.started)) {
      changed = true;
      h.trackData.name = 'Strings';
    }
  }});
  await assert.rejects(h.confirm());
  assert.ok(changed);
  assert.equal((await h.ledger())!.publication!.scene!.started, undefined);
  await h.reopen();
  await h.recheck();
  assert.equal((await h.ledger())!.publicationReceipts![0]!.status, 'cancelled');
  assert.equal(h.writes.scene, 0);
});

for (const phase of ['before', 'after'] as const)
test('a storage fault ' + phase + ' the returned Scene identity commits never repeats the SDK append', async t => {
  const h = await fixture(t);
  await h.publish();
  let injected = false;
  const fail = (write: StoredWrite) => {
    if (injected || !sceneWrite(write)?.sceneId) return;
    injected = true;
    throw Error('Scene identity write failed');
  };
  const restore = interceptStoredWrites(t, phase === 'before' ? {beforeWrite: fail} : {afterCommit: writes => writes.forEach(fail)});
  await h.confirm();
  restore();
  assert.ok(injected);
  assert.equal((await h.ledger())!.publicationReceipts![0]!.status, 'applied');
  assert.deepEqual(h.writes, {scene: 1, sceneName: 1, create: [8, 8], name: 2, notes: 2});
});

test('an occupied destination after Scene creation stops the whole row before writing a Clip', async t => {
  const h = await fixture(t);
  await h.publish();
  let occupied = false;
  interceptStoredWrites(t, {afterCommit(writes) {
    for (const write of writes) {
      if (occupied || !sceneWrite(write)?.sceneId) continue;
      const slot = h.bass.clipSlots[1]!;
      const clip = h.object(MidiClip.prototype, {handle: {id: 701n}, parent: slot, name: 'Player'});
      Object.defineProperty(slot, 'clip', {value: clip});
      occupied = true;
    }
  }});
  await assert.rejects(h.confirm());
  assert.equal(occupied, true);
  assert.equal(createdClip(h.bass).name, 'Player');
  assert.equal(h.track.clipSlots[1]!.clip, null);
  await h.recheck();
  assert.equal((await h.ledger())!.publicationReceipts![0]!.status, 'partial');
  assert.deepEqual(h.writes.create, []);
});
