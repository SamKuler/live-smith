import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import test from 'node:test';
import { createScoreWindowState } from '../../../src/app/score/window-state.js';
import { restoreSession } from '../../../src/storage/sessions.js';
import { playedNote, score } from '../../live/support/score-publication-host.js';
import { publicationScore, publicationWindow } from './support/publication-window.js';

const view = {layoutId: 'full-score'};
const selection = {...view, partIds: ['P2', 'P1']};

async function setup(t: test.TestContext) {
  const h = await publicationWindow(t);
  const a = await h.song.createMidiTrack(), b = await h.song.createMidiTrack();
  a.name = b.name = 'Piano';
  const form = {...h.params(), ...view, partId: 'P1'};
  const single = async (window = h.window) => (await window.trustedOperate('live_publish_tracks', form)).publicationTracks;
  const mapped = async (window = h.window) =>
    (await window.trustedOperate('live_publish_mapped_tracks', {...h.params(), ...selection})).mappedTracks;
  const prepare = async (startBeat = 12.5) => h.call('live_publish_prepare', {...selection, startBeat,
    destination: {kind: 'arrangement-tracks', trackTokens: (await mapped()).choices.map(c => c.token)}});
  const reopen = async (projectKey = h.options.projectKey) => {
    const window = await createScoreWindowState({...h.options, projectKey, source: {kind: 'draft', id: form.draftId}});
    t.after(() => window.close());
    return window;
  };
  return {...h, a, b, form, single, mapped, prepare, reopen};
}

test('a completed mapping reopens by part and track identity with fresh tokens after a reorder or rename', async t => {
  const h = await setup(t);
  const first = await h.mapped();
  await h.prepare();
  assert.equal(h.window.snapshot().live!.lastPublication, undefined);
  await h.confirm();
  const last = {...selection, kind: 'arrangement-tracks', startBeat: 12.5};
  assert.deepEqual(h.window.snapshot().live!.lastPublication, last);
  assert.equal((await h.ledger())!.partTrackBindings, undefined);
  h.songData.tracks.reverse();
  h.b.name = 'Grand';
  const single = await h.single();
  assert.equal(single.suggestedToken, single.choices[0]!.token);
  assert.ok(single.choices[0]!.trackKey);
  assert.equal(single.choices[0]!.trackKey, first.choices[1]!.trackKey);
  assert.notEqual(single.choices[0]!.token, first.choices[1]!.token);
  await h.window.close();
  const reopened = await h.reopen();
  assert.deepEqual(reopened.snapshot().live!.lastPublication, last);
  const {choices, saved} = await h.mapped(reopened);
  assert.deepEqual(saved.map(s => [s.partId, s.choiceToken]), [['P2', choices[1]!.token], ['P1', choices[0]!.token]]);
  assert.notEqual(choices[0]!.trackKey, single.choices[0]!.trackKey);
  h.songData.tracks.shift();
  const replacement = await h.song.createMidiTrack();
  replacement.name = 'Grand';
  h.songData.tracks.reverse();
  assert.equal((await h.single(reopened)).suggestedToken, undefined);
  const missing = await h.mapped(reopened);
  assert.deepEqual(missing.saved.map(s => [s.partId, s.choiceToken]), [['P2', missing.choices[1]!.token], ['P1', undefined]]);
});

test('a saved default overrides a one-time publication and clearing it restores the historical mapping', async t => {
  const h = await setup(t);
  await h.window.trustedOperate('live_publish_binding', {...h.form, token: (await h.single()).choices[0]!.token});
  await h.prepare();
  await h.confirm();
  const single = await h.single();
  assert.equal(single.saved!.choiceToken, single.choices[0]!.token);
  assert.equal(single.suggestedToken, undefined);
  const batch = await h.mapped();
  assert.deepEqual(batch.saved.map(s => [s.partId, s.choiceToken]), [['P2', undefined], ['P1', batch.choices[0]!.token]]);
  await h.window.trustedOperate('live_publish_binding', {...h.form, token: (await h.single()).saved!.clearToken});
  const cleared = await h.single();
  assert.equal(cleared.saved, undefined);
  assert.equal(cleared.suggestedToken, cleared.choices[1]!.token);
});

test('only full readback advances the remembered publication, including on recovery', async t => {
  const h = await setup(t);
  await h.prepare();
  h.failNotes(true);
  await assert.rejects(h.confirm());
  assert.equal(h.window.snapshot().live!.lastPublication, undefined);
  h.failNotes(false);
  await h.window.trustedOperate('live_recheck', {draftId: h.form.draftId});
  assert.equal(h.window.snapshot().live!.lastResult!.status, 'partial');
  assert.equal(h.window.snapshot().live!.lastPublication, undefined);
  await h.prepare(24);
  h.failOutput(1);
  await assert.rejects(h.confirm());
  h.failOutput(undefined);
  await h.window.trustedOperate('live_recheck', {draftId: h.form.draftId});
  const last = {...selection, kind: 'arrangement-tracks', startBeat: 24};
  assert.deepEqual(h.window.snapshot().live!.lastPublication, last);
  await h.prepare(36);
  await h.call('live_cancel_project', {token: h.window.snapshot().live!.preview!.token});
  assert.deepEqual(h.window.snapshot().live!.lastPublication, last);
  await h.prepare(48);
  h.rejectNotes(true);
  await assert.rejects(h.confirm());
  await h.window.trustedOperate('live_recheck', {draftId: h.form.draftId});
  assert.equal(h.window.snapshot().live!.lastResult!.status, 'partial');
  assert.deepEqual(h.window.snapshot().live!.lastPublication, last);
});

test('a one-part batch remembers its mode and selection only for the matching score view', async t => {
  const h = await setup(t);
  await h.call('edit', {edits: [{type: 'set-layout', layout: {id: 'solo', name: 'Solo', partIds: ['P1']}}]});
  const solo = {layoutId: 'solo', partIds: ['P1']};
  const batch = (await h.window.trustedOperate('live_publish_mapped_tracks', {...h.params(), ...solo})).mappedTracks;
  await h.call('live_publish_prepare', {...solo, startBeat: 0,
    destination: {kind: 'arrangement-tracks', trackTokens: [batch.choices[1]!.token]}});
  await h.confirm();
  assert.deepEqual(h.window.snapshot().live!.lastPublication, {...solo, kind: 'arrangement-tracks', startBeat: 0});
  const full = (await h.window.trustedOperate('live_publish_mapped_tracks', {...h.params(), ...selection})).mappedTracks;
  assert.deepEqual(full.saved, []);
  await h.window.importFile('Other.musicxml', Buffer.from(publicationScore), h.params());
  const [first, second] = h.window.snapshot().workspace.sources!;
  const source = {sourceId: second!.id, partIds: ['P1']};
  await h.call('live_publish_prepare', {...source, startBeat: 8, syncTempo: false});
  await h.confirm();
  assert.deepEqual(h.window.snapshot().live!.lastPublication, {...source, kind: 'new-tracks', startBeat: 8});
  const choices = async (sourceId: string) =>
    (await h.window.trustedOperate('live_publish_tracks', {...h.params(), sourceId, partId: 'P1'})).publicationTracks;
  assert.equal((await choices(first!.id)).suggestedToken, undefined);
  const published = await choices(second!.id);
  assert.equal(published.suggestedToken, published.choices[2]!.token);
  await h.window.importFile('Copy.musicxml', Buffer.from(publicationScore));
  assert.equal(h.window.snapshot().live!.lastPublication, undefined);
});

test('one part published across multiple tracks remains one selection with no single-track suggestion', async t => {
  const h = await publicationWindow(t, score(playedNote('first') + '<backup><duration>1</duration></backup>' +
    playedNote('second').replace('<type>', '<voice>2</voice><type>')));
  const selected = {...view, partIds: ['P2'], startBeat: 4};
  await h.call('live_publish_prepare', {...selected, syncTempo: false});
  await h.confirm();
  assert.equal(h.song.tracks.length, 2);
  assert.deepEqual(h.window.snapshot().live!.lastPublication, {...selected, kind: 'new-tracks'});
  const single = await h.window.trustedOperate('live_publish_tracks', {...h.params(), ...view, partId: 'P2'});
  assert.equal(single.publicationTracks.suggestedToken, undefined);
});

test('the same numeric track handles in a different Set cannot revive a publication', async t => {
  const h = await setup(t);
  await h.prepare();
  await h.confirm();
  await h.window.close();
  h.songData.handle.id++;
  const otherSong = await h.reopen();
  assert.equal(otherSong.snapshot().live!.lastPublication, undefined);
  assert.equal((await h.single(otherSong)).suggestedToken, undefined);
  await otherSong.close();
  h.songData.handle.id--;
  await restoreSession(h.dir, h.session.id, {projectKey: 'other', scope: h.session.scope});
  const other = await h.reopen('other');
  assert.equal(other.snapshot().live!.lastPublication, undefined);
  assert.equal((await h.single(other)).suggestedToken, undefined);
  const {saved} = await h.mapped(other);
  assert.deepEqual(saved.map(s => [s.partId, s.choiceToken]), [['P2', undefined], ['P1', undefined]]);
});
