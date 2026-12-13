import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StatementSync } from 'node:sqlite';
import test from 'node:test';
import { writeMidi } from 'midi-file';
import { createScoreWindowState } from '../../../src/app/score/window-state.js';
import { LiveMutationQueue } from '../../../src/app/live-mutation-queue.js';
import { createSession, updateSession } from '../../../src/storage/sessions.js';
import { loadSessionRecoveryEvents } from '../../../src/storage/events.js';
import { readProjectClipLedger, type ProjectClipLedger } from '../../../src/storage/score-live-project.js';
import { readScoreDraft, readScoreOriginal, ScoreDraftRevisionError } from '../../../src/storage/score-drafts.js';
import { inspectScoreDocument } from '../../../src/score/document.js';
import { score, playedNote, takeLanePublicationHost } from '../../live/support/score-publication-host.js';
import { waitForScore } from './support/window-fixture.js';
import { interceptStoredWrites, type StoredWrite } from '../../storage/support/sqlite-fault-test-helpers.js';
import { sessionMutationFence } from '../../../src/app/session/session-fences.js';
import { sessionMutationFenceKey } from '../../../src/app/session/session-mutation-fence.js';
import { publishSessionEditScopesChange } from '../../../src/app/session/session-edit-scope-events.js';

const repeated = score('<barline location="left"><repeat direction="forward"/></barline>'+playedNote('bass')+'<barline location="right"><repeat direction="backward"/></barline>');
const ledgerWrite = (write: StoredWrite): ProjectClipLedger | undefined => write.key.includes('/live-project/') ? JSON.parse(write.bytes.toString()) : undefined;

async function fixture(t: test.TestContext, music: string | Uint8Array = repeated) {
  const host = await takeLanePublicationHost(), queue = new LiveMutationQueue();
  const dir = await mkdtemp(join(tmpdir(), 'score-take-lane-')), projectKey = 'score';
  const session = await createSession(dir, {title: 'Take Lane publication', projectKey, scope: {kind: 'selection', identity: 'set', label: 'Set'}});
  const options = {storageDirectory: dir, sessionId: session.id, projectKey,
    live: {context: host.context, interaction: {target: {track: host.track}} as never, mutationQueue: queue}};
  let window = await createScoreWindowState(options);
  await window.importFile(typeof music === 'string' ? 'Original.musicxml' : 'Original.mid', Buffer.from(music));
  t.after(async () => {await window.close(); await rm(dir, {recursive: true, force: true});});
  const params = () => ({draftId: window.snapshot().draft.id, expectedRevision: window.snapshot().draft.revision});
  const call = (method: string, extra = {}) => window.trustedOperate(method, {...params(), ...extra});
  const form = (partId = 'P2', view = {layoutId: 'full-score'} as {layoutId?: string; sourceId?: string}) => ({...params(), partId, ...view});
  const tracks = async (input = form()) => (await window.trustedOperate('live_publish_tracks', input)).publicationTracks;
  const lanes = async (token: string, input = form()) => (await window.trustedOperate('live_publish_lanes', {...input, token})).publicationLanes;
  const token = async (input = form()) => (await lanes((await tracks(input)).choices[0]!.token, input))[0]!.token;
  const prepare = (token: string, startBeat = 32, input = form()) => {
    const {partId, ...view} = input;
    return call('live_publish_prepare', {...view, partIds: [partId], startBeat, destination: {kind: 'take-lane', token}});
  };
  const publish = async (input = form()) => prepare(await token(input), 32, input);
  const confirm = () => call('live_confirm_project', {token: window.snapshot().live!.preview!.token});
  const recheck = () => window.trustedOperate('live_recheck', {draftId: params().draftId});
  const ledger = () => readProjectClipLedger(dir, session.id, params().draftId, {projectKey});
  const reopen = async () => {const id = params().draftId; await window.close(); window = await createScoreWindowState({...options, source: {kind: 'draft', id}});};
  return {...host, get window() {return window;}, dir, session, options, queue, params, call, form, tracks, lanes, token, prepare, publish, confirm, recheck, ledger, reopen};
}

test('Take Lane publication uses exact same-name parents and keeps routing, notation, linked edits and Undo', async t => {
  const h = await fixture(t), otherTrack = await h.song.createMidiTrack(); otherTrack.name = 'Lead'; h.addLane(otherTrack);
  const original = (await readScoreDraft(h.dir, h.session.id, h.params().draftId)).document;
  const selected = await h.token(); h.songData.tracks.reverse();
  const preview = (await h.prepare(selected)).live!.preview!;
  assert.deepEqual(preview.takeLaneDestination, {trackIndex: 1, trackName: 'Lead', takeLaneIndex: 0, laneName: 'Alternate'});
  const action = preview.actions![0]!;
  assert.equal(action.type, 'create_midi_clip');
  if (action.type !== 'create_midi_clip') throw Error('Expected MIDI Clip');
  assert.equal(action.requireEmpty, true); assert.equal(action.laneIndex, 0); assert.equal(action.startBeat, 32);
  assert.deepEqual(h.writes, {create: 0, name: 0, notes: 0});
  await h.confirm();
  const clip = h.laneClips[0]!.clip;
  assert.deepEqual((await h.ledger())!.targets[0]!.baseline.identity, {song: '1', track: String(h.selectedTrack.handle.id), parent: String(h.selected.lane.handle.id), clip: String(clip.handle.id)});
  assert.equal((await h.ledger())!.targets[0]!.laneIndex, 0);
  assert.equal(clip.parent, h.selected.lane);
  assert.equal(h.other.lane.clips.length, 0); assert.equal(h.selectedTrack.arrangementClips.length, 0); assert.equal(otherTrack.takeLanes[0]!.clips.length, 0);
  assert.deepEqual(clip.notes.map(n => [n.pitch, n.startTime, n.duration]), [[48, 0, 1], [48, 1, 1]]);
  assert.deepEqual((await readScoreDraft(h.dir, h.session.id, h.params().draftId)).document, original);
  assert.equal((await readScoreOriginal(h.dir, h.session.id, h.params().draftId))!.bytes.toString(), repeated);
  await h.reopen(); await h.call('live_enable');
  await h.call('edit', {edits: [{type: 'set-pitch', noteId: 'bass', pitch: {step: 'D', octave: 3}}]});
  await waitForScore(() => h.window.snapshot().live?.status === 'synced'); assert.deepEqual(clip.notes.map(n => n.pitch), [50, 50]);
  await h.call('history', {direction: 'undo'});
  await waitForScore(() => h.window.snapshot().live?.status === 'synced'); assert.deepEqual(clip.notes.map(n => n.pitch), [48, 48]);
  assert.equal(h.writes.create, 1);
});

test('Lane selection reuses source track preferences, binds the visible part and expires on another observation', async t => {
  const h = await fixture(t);
  const tracks = await h.tracks(), first = await h.lanes(tracks.choices[0]!.token);
  const saved = await h.window.trustedOperate('live_publish_binding', {...h.form(), token: tracks.choices[0]!.token});
  await h.prepare(first[0]!.token);
  await h.call('live_cancel_project', {token: h.window.snapshot().live!.preview!.token});
  const preference = (await h.ledger())!.partTrackBindings!.parts[0]!;
  assert.deepEqual(preference, {nativePartId: 'P2', trackId: String(h.selectedTrack.handle.id), trackLabel: 'Lead'});
  const current = await h.tracks(); assert.ok(current.saved?.choiceToken);
  assert.notEqual(saved.publicationTracks.saved!.choiceToken, tracks.choices[0]!.token);
  const stale = (await h.lanes(current.choices[0]!.token))[0]!.token;
  const fresh = (await h.lanes(current.choices[0]!.token))[1]!.token;
  await assert.rejects(h.prepare(stale), /current Take Lane/);
  await assert.rejects(h.prepare(fresh, 32, h.form('P1')), /current Take Lane/);
  assert.deepEqual(h.writes, {create: 0, name: 0, notes: 0});
});

test('strict Lane requests reject forged coordinates, missing views and hidden or duplicate parts before writes', async t => {
  const h = await fixture(t);
  const chosen = await h.token();
  const input = {...h.params(), layoutId: 'full-score', partIds: ['P2'], startBeat: 32, destination: {kind: 'take-lane', token: chosen}};
  for (const bad of [{...input, takeLaneIndex: 0}, {...input, destination: {...input.destination, laneId: String(h.selected.lane.handle.id)}},
    {...input, syncTempo: false}, {...input, partIds: ['P2','P2']}, {...input, layoutId: undefined}, {...input, sourceId: 'foreign'}])
    await assert.rejects(h.window.trustedOperate('live_publish_prepare', bad));
  await h.call('edit', {edits: [{type: 'set-layout', layout: {id: 'solo', name: 'Solo', partIds: ['P1']}}]});
  await assert.rejects(h.tracks(h.form('P2', {layoutId: 'solo'})), /visible score part/);
  assert.equal(h.writes.create, 0);
});

test('fractional Lane ranges allow touching neighbors and isolate other Lanes and the main Arrangement', async t => {
  const midi = Uint8Array.from(writeMidi({header: {format: 0, numTracks: 1, ticksPerBeat: 480}, tracks: [[
    {type:'noteOn',deltaTime:0,channel:0,noteNumber:60,velocity:87}, {type:'noteOff',deltaTime:160,channel:0,noteNumber:60,velocity:35}, {type:'endOfTrack',deltaTime:0}]]}));
  const h = await fixture(t, midi), input = h.form('P1');
  await h.selectedTrack.createMidiClip(32, 2); await h.other.lane.createMidiClip(32, 2);
  await h.selected.lane.createMidiClip(31, 1); await h.selected.lane.createMidiClip(32 + 1/3, 1);
  const before = h.writes.create;
  await h.prepare(await h.token(input), 32, input); await h.confirm();
  const clip = h.selected.lane.clips[2]!;
  assert.equal(clip.startTime, 32); assert.equal(clip.endTime, 32 + 1/3); assert.notEqual(clip.duration, 1/3);
  assert.equal(clip.endMarker, 1/3); assert.equal(h.writes.create, before + 1);
  const exact = (await h.prepare(await h.token(input), 32, input)).live!.preview!;
  assert.deepEqual(exact.overwrites, [{partIndex: 0, clipName: clip.name, noteCount: 1, unchanged: true}]);
  await h.confirm();
  assert.equal(h.selected.lane.clips[2], clip);
  for (const start of [32.1, 31.9]) await assert.rejects(h.prepare(await h.token(input), start, input), /not empty/);
  assert.equal(h.writes.create, before + 1);
});

for (const change of ['reorder','replace','parent','occupy'] as const) for (const phase of ['choice','review','reservation'] as const)
test(`${change} at Lane ${phase} stops the SDK call`, async t => {
  const h = await fixture(t);
  const interfere = () => {
    if (change === 'reorder') h.selectedTrack.takeLanes.reverse();
    else if (change === 'replace') {const replacement = h.addLane(); h.selectedTrack.takeLanes.splice(0, 1, replacement.lane);}
    else if (change === 'parent') h.selected.data.parent = h.track;
    else h.selected.data.clips.push(h.object(Object.getPrototypeOf(h.clip), {...h.clipData, handle: {id: 9000n}, parent: h.selected.lane, startTime: 32, endTime: 33, name: 'Bass'}));
  };
  const selected = await h.token();
  if (phase === 'choice') {interfere(); await assert.rejects(h.prepare(selected));}
  else {
    await h.prepare(selected);
    if (phase === 'review') interfere();
    const restore = phase === 'reservation' ? interceptStoredWrites(t, {afterCommit(writes) {
      if (writes.some(write => ledgerWrite(write)?.publication?.parts[0]?.clipStarted)) interfere();
    }}) : () => {};
    try {await assert.rejects(h.confirm());} finally {restore();}
    if (phase === 'reservation') {
      assert.equal((await h.ledger())!.publication!.parts[0]!.clipStarted, undefined);
      await h.recheck(); assert.equal((await h.ledger())!.publicationReceipts!.at(-1)!.status, 'cancelled');
    }
  }
  assert.deepEqual(h.writes, {create: 0, name: 0, notes: 0});
});

for (const change of ['scope','approval','set','cancel','replace','reorder'] as const) test(`queued Lane publication rechecks ${change}`, async t => {
  const h = await fixture(t); await updateSession(h.dir, h.session.id, {approvalMode: 'everything'});
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const held = h.queue.run(new AbortController().signal, () => {entered.resolve(); return release.promise;}); await entered.promise;
  const pending = h.publish();
  await waitForScore(() => sessionMutationFence.hasQueuedOrActive(sessionMutationFenceKey(h.dir, h.session.id), 'score-live'));
  if (change === 'scope') await updateSession(h.dir, h.session.id, {editScopes: []});
  if (change === 'approval') await updateSession(h.dir, h.session.id, {approvalMode: 'manual'});
  if (change === 'set') h.application.song = h.object(Object.getPrototypeOf(h.song), {handle: {id: 999n}, tracks: []});
  if (change === 'cancel') h.window.revokeLive();
  if (change === 'replace') {const replacement = h.addLane(); h.selectedTrack.takeLanes.splice(0, 1, replacement.lane);}
  if (change === 'reorder') h.selectedTrack.takeLanes.reverse();
  release.resolve(); await held; await assert.rejects(pending);
  assert.deepEqual(h.writes, {create: 0, name: 0, notes: 0});
});

for (const failure of ['failName','rejectNotes','loseNotes','loseReturn','unreadable'] as const) test(`Lane ${failure} evidence survives reopen and only rechecks`, async t => {
  const h = await fixture(t); await h.publish(); h.failures[failure] = true;
  await assert.rejects(h.confirm());
  const pending = (await h.ledger())!.publication!, part = pending.parts[0]!;
  assert.equal(part.clipStarted, true); assert.equal(h.writes.create, 1);
  assert.equal(part.clipId, failure === 'loseReturn' ? undefined : String(h.laneClips[0]!.clip.handle.id));
  h.failures[failure] = false; await h.reopen();
  const counts = {...h.writes};
  if (failure === 'loseReturn' || failure === 'unreadable') {
    await assert.rejects(h.recheck()); await assert.rejects(h.publish());
    assert.equal((await h.ledger())!.publication!.id, pending.id);
  } else {
    // Recovery follows the persistent Lane identity after its row changes.
    h.selectedTrack.takeLanes.reverse(); await h.recheck(); await h.recheck();
    const stored = (await h.ledger())!;
    assert.equal(stored.publication, undefined); assert.equal(stored.publicationReceipts!.length, 1);
    assert.equal(stored.publicationReceipts![0]!.status, failure === 'loseNotes' ? 'applied' : 'partial');
    assert.equal(stored.targets.length, failure === 'loseNotes' ? 1 : 0);
    if (stored.targets.length) assert.equal(stored.targets[0]!.baseline.identity.parent, String(h.selected.lane.handle.id));
    assert.equal((await loadSessionRecoveryEvents(h.dir, h.session.id)).filter(e => e.kind === 'apply_result' && e.applyOperation?.id === pending.id).length, 1);
  }
  assert.deepEqual(h.writes, counts);
});

test('Lane returned identity is repaired in the live execution after a lost persistence acknowledgement', async t => {
  const h = await fixture(t); await h.publish(); let lost = false;
  const restore = interceptStoredWrites(t, {afterCommit(writes) {
    if (!lost && writes.some(write => ledgerWrite(write)?.publication?.parts[0]?.clipId)) {lost = true; throw Error('lost returned identity acknowledgement');}
  }});
  try {await h.confirm();} finally {restore();}
  assert.equal(lost, true); assert.equal(h.writes.create, 1); assert.equal((await h.ledger())!.publicationReceipts![0]!.status, 'applied');
});

test('Lane lost final receipt acknowledgement records one result on a read-only recheck', async t => {
  const h = await fixture(t); await h.publish(); let lost = false;
  const restore = interceptStoredWrites(t, {afterCommit(writes) {
    if (!lost && writes.some(write => ledgerWrite(write)?.publicationReceipts?.length)) {lost = true; throw Error('lost receipt acknowledgement');}
  }});
  try {await assert.rejects(h.confirm());} finally {restore();}
  const counts = {...h.writes}, id = (await h.ledger())!.publicationReceipts![0]!.id;
  await h.reopen(); await h.recheck(); await h.recheck();
  assert.deepEqual(h.writes, counts); assert.equal((await h.ledger())!.publicationReceipts![0]!.eventRecorded, true);
  assert.equal((await loadSessionRecoveryEvents(h.dir, h.session.id)).filter(e => e.kind === 'apply_result' && e.applyOperation?.id === id).length, 1);
});

test('whole-project and source Lane publication resolve visible mixed parts and preserve the other source', async t => {
  const h = await fixture(t);
  await h.window.importFile('Second.musicxml', Buffer.from(repeated.replace('<octave>3', '<octave>2')), h.params());
  const parts = inspectScoreDocument(h.window.snapshot().workspace.document).parts;
  const visible = parts.filter(part => part.name.trim() === 'Bass')[1]!;
  await h.publish(h.form(visible.id)); await h.confirm();
  const target = (await h.ledger())!.targets[0]!;
  assert.equal(target.partId, visible.id); assert.equal(target.sourceId, undefined);
  assert.deepEqual(h.laneClips[0]!.clip.notes.map(note => note.pitch), [36, 36]);
  const sourceId = h.window.snapshot().workspace.sources![1]!.id;
  const sourceForm = h.form('P2', {sourceId});
  await h.prepare(await h.token(sourceForm), 40, sourceForm); await h.confirm();
  assert.equal((await h.ledger())!.targets[1]!.sourceId, sourceId);
  assert.equal(h.writes.create, 2);
});

for (const approvalMode of ['manual','low-risk','everything'] as const) test(`Take Lane ${approvalMode} uses the approval policy with only MIDI scope`, async t => {
  const h = await fixture(t); await updateSession(h.dir, h.session.id, {approvalMode, editScopes: ['midi']});
  await h.publish();
  if (approvalMode === 'everything') assert.equal(h.window.snapshot().live?.preview, undefined);
  else {assert.equal(h.writes.create, 0); assert.equal(h.window.snapshot().live?.preview?.purpose, 'publish'); await h.confirm();}
  assert.equal(h.writes.create, 1); assert.equal((await h.ledger())!.publicationReceipts![0]!.status, 'applied');
});

for (const phase of ['reservation','returned'] as const) for (const change of ['scope','set','cancel'] as const)
test(`${change} after the ${phase} boundary stops the remaining Take Lane writes`, async t => {
  const h = await fixture(t); await h.publish(); let fired = false;
  const restore = interceptStoredWrites(t, {afterCommit(writes) {
    const part = writes.map(ledgerWrite).find(ledger => ledger?.publication)?.publication?.parts[0];
    if (fired || !(phase === 'reservation' ? part?.clipStarted : part?.createdSnapshot)) return;
    fired = true;
    if (change === 'scope') publishSessionEditScopesChange(h.dir, {sessionId: h.session.id, editScopes: [], updatedAt: new Date().toISOString()});
    if (change === 'set') h.application.song = h.object(Object.getPrototypeOf(h.song), {handle: {id: 888n}, tracks: []});
    if (change === 'cancel') h.window.revokeLive();
  }});
  try {await assert.rejects(h.confirm());} finally {restore();}
  assert.equal(fired, true);
  const saved = (await h.ledger())!.publication!.parts[0]!;
  assert.equal(saved.clipStarted, phase === 'returned' ? true : undefined);
  assert.equal(!!saved.clipId, phase === 'returned');
  h.application.song = h.song; await h.reopen(); await h.recheck();
  assert.equal((await h.ledger())!.publicationReceipts![0]!.status, phase === 'returned' ? 'partial' : 'cancelled');
  assert.deepEqual(h.writes, {create: phase === 'returned' ? 1 : 0, name: 0, notes: 0});
});

for (const change of ['name','notes','geometry','parent','replace','overlap'] as const)
test(`external ${change} after the Take Lane returned snapshot remains pending after reopen`, async t => {
  const h = await fixture(t); await h.publish(); let fired = false;
  const restore = interceptStoredWrites(t, {afterCommit(writes) {
    if (fired || !writes.some(write => ledgerWrite(write)?.publication?.parts[0]?.createdSnapshot)) return;
    fired = true;
    const {clip, data} = h.laneClips[0]!;
    if (change === 'name') data.name = 'Player take';
    if (change === 'notes') data.notes = [{pitch: 78, startTime: 0, duration: 1}];
    if (change === 'geometry') data.endTime++;
    if (change === 'parent') {data.parent = h.other.lane; h.selected.data.clips.length = 0; h.other.data.clips.push(clip);}
    if (change === 'replace') h.selected.data.clips[0] = h.object(Object.getPrototypeOf(clip), {...data, handle: {id: 9999n}});
    if (change === 'overlap') h.selected.data.clips.push(h.object(Object.getPrototypeOf(clip), {...data, handle: {id: 9999n}, name: 'Neighbor'}));
  }});
  try {await assert.rejects(h.confirm());} finally {restore();}
  assert.equal(fired, true); const before = (await h.ledger())!.publication;
  await h.reopen(); await assert.rejects(h.recheck()); await assert.rejects(h.publish());
  assert.deepEqual((await h.ledger())!.publication, before); assert.deepEqual(h.writes, {create: 1, name: 0, notes: 0});
});

test('a persistent failure to save the returned Lane identity never adopts a matching visible Clip', async t => {
  const h = await fixture(t); await h.publish(); let attempts = 0;
  const restore = interceptStoredWrites(t, {beforeWrite(write) {
    if (ledgerWrite(write)?.publication?.parts[0]?.clipId) {attempts++; throw Error('returned identity write failed');}
  }});
  try {await assert.rejects(h.confirm());} finally {restore();}
  assert.equal(attempts, 2);
  const part = (await h.ledger())!.publication!.parts[0]!;
  assert.equal(part.clipStarted, true); assert.equal(part.clipId, undefined);
  h.laneClips[0]!.data.name = part.name; h.laneClips[0]!.data.notes = part.sources;
  await h.reopen(); await assert.rejects(h.recheck());
  assert.deepEqual(h.writes, {create: 1, name: 0, notes: 0});
});

test('a Lane reordered while SDK creation returns keeps the exact object as a partial result', async t => {
  const h = await fixture(t); await h.publish();
  h.failures.beforeReturn = () => {h.selectedTrack.takeLanes.reverse();};
  await assert.rejects(h.confirm());
  const part = (await h.ledger())!.publication!.parts[0]!;
  assert.equal(part.clipId, String(h.laneClips[0]!.clip.handle.id)); assert.equal(part.createdSnapshot?.location.kind, 'take-lane');
  await h.reopen(); await h.recheck();
  assert.equal((await h.ledger())!.publicationReceipts![0]!.status, 'partial');
  assert.deepEqual(h.writes, {create: 1, name: 0, notes: 0});
});

test('an unknown Song at the SDK return stores the Clip ID without borrowing a snapshot from the new Set', async t => {
  const h = await fixture(t); await h.publish();
  h.failures.beforeReturn = () => {h.application.song = h.object(Object.getPrototypeOf(h.song), {handle: {id: 888n}, tracks: h.song.tracks});};
  await assert.rejects(h.confirm());
  const part = (await h.ledger())!.publication!.parts[0]!;
  assert.equal(part.clipId, String(h.laneClips[0]!.clip.handle.id)); assert.equal(part.createdSnapshot, undefined);
  h.application.song = h.song; await h.reopen(); await assert.rejects(h.recheck());
  assert.deepEqual(h.writes, {create: 1, name: 0, notes: 0});
});

test('simultaneous unisons require multiple outputs before any Lane call', async t => {
  const h = await fixture(t, score(playedNote('one') + '<backup><duration>1</duration></backup>' + playedNote('two').replace('<type>', '<voice>2</voice><type>')));
  await assert.rejects(h.publish(), /needs 2 Live Clips/);
  assert.deepEqual(h.writes, {create: 0, name: 0, notes: 0}); assert.equal((await h.ledger())?.publication, undefined);
});

test('a partial Lane publication preserves the active output; a complete repeat publication replaces it', async t => {
  const h = await fixture(t); await h.publish(); await h.confirm();
  const first = (await h.ledger())!.targets[0]!;
  h.failures.failName = true; await h.prepare(await h.token(), 40); await assert.rejects(h.confirm()); await h.recheck();
  assert.equal((await h.ledger())!.targets[0]!.retired, undefined);
  h.failures.failName = false; await h.prepare(await h.token(), 48); await h.confirm();
  const targets = (await h.ledger())!.targets;
  assert.equal(targets[0]!.targetId, first.targetId); assert.equal(targets[0]!.retired, true); assert.equal(targets[1]!.retired, undefined);
  assert.equal(h.selected.lane.clips.length, 3);
  await h.call('live_enable'); await h.call('edit', {edits: [{type: 'set-pitch', noteId: 'bass', pitch: {step: 'E', octave: 3}}]});
  await waitForScore(() => h.window.snapshot().live?.status === 'synced');
  assert.deepEqual(h.laneClips.map(({clip}) => clip.notes.map(n => n.pitch)), [[48,48], [], [52,52]]);
});

test('a peer saved revision invalidates Lane candidates before any host selection is issued', async t => {
  const h = await fixture(t), form = h.form(), track = (await h.tracks()).choices[0]!.token;
  const peer = await createScoreWindowState({...h.options, source: {kind: 'draft', id: form.draftId}});
  t.after(() => peer.close());
  await peer.operate('edit', {...h.params(), edits: [{type: 'set-pitch', noteId: 'bass', pitch: {step: 'G', octave: 4}}]});
  assert.equal((await readScoreDraft(h.dir, h.session.id, form.draftId)).document.revision, form.expectedRevision + 1);
  assert.equal(h.window.snapshot().draft.revision, form.expectedRevision);
  await assert.rejects(h.lanes(track, form), ScoreDraftRevisionError);
  assert.deepEqual(h.writes, {create: 0, name: 0, notes: 0});
});

for (const change of ['disconnect','set'] as const) test(`Lane candidates recheck ${change} after the persisted draft read`, async t => {
  const h = await fixture(t), track = (await h.tracks()).choices[0]!.token;
  const get = StatementSync.prototype.get; let fired = false;
  const intercept = t.mock.method(StatementSync.prototype, 'get', function(this: StatementSync, ...args: Parameters<typeof get>) {
    const result = Reflect.apply(get, this, args);
    if (!fired && this.sourceSQL.startsWith('SELECT * FROM entries WHERE path=') && String(args[0]).includes('/drafts/')) {
      fired = true;
      if (change === 'disconnect') h.window.revokeLive();
      else h.application.song = h.object(Object.getPrototypeOf(h.song), {handle: {id: 999n}, tracks: []});
    }
    return result;
  });
  try {await assert.rejects(h.lanes(track));} finally {intercept.mock.restore();}
  assert.equal(fired, true); assert.deepEqual(h.writes, {create: 0, name: 0, notes: 0});
});

test('serialized track refresh and preference saves keep Lane token ownership in request order', async t => {
  const h = await fixture(t), form = h.form();
  const readTrack = async () => (await h.tracks()).choices[0]!.token;
  let track = await readTrack();
  const first = h.lanes(track);
  const refreshed = h.tracks();
  const [oldLanes] = await Promise.all([first, refreshed]);
  await assert.rejects(h.prepare(oldLanes[0]!.token), /current Take Lane/);
  track = (await h.tracks()).choices[0]!.token;
  const refreshing = h.tracks(), stale = h.lanes(track);
  const results = await Promise.allSettled([refreshing, stale]);
  assert.equal(results[0]!.status, 'fulfilled'); assert.equal(results[1]!.status, 'rejected');
  track = await readTrack();
  const candidates = h.lanes(track);
  const saving = h.window.trustedOperate('live_publish_binding', {...form, token: track});
  const [lanes, saved] = await Promise.all([candidates, saving]);
  await h.prepare(lanes[0]!.token);
  await h.call('live_cancel_project', {token: h.window.snapshot().live!.preview!.token});
  assert.equal(saved.publicationTracks.saved?.choiceToken, saved.publicationTracks.choices[0]!.token);
  track = await readTrack();
  const savedFirst = h.window.trustedOperate('live_publish_binding', {...form, token: track});
  const staleAfterSave = h.lanes(track);
  const afterSave = await Promise.allSettled([savedFirst, staleAfterSave]);
  assert.equal(afterSave[0]!.status, 'fulfilled'); assert.equal(afterSave[1]!.status, 'rejected');
  assert.deepEqual(h.writes, {create: 0, name: 0, notes: 0});
});
