import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { TextDecoder, TextEncoder } from 'node:util';
import { JSDOM, VirtualConsole } from 'jsdom';
import { createScoreDocument } from '../../../src/score/document.js';
import { createScoreOwnerEditor } from '../../../src/score/editor.js';
import { scoreWorkspaceState } from '../../../src/score/workspace-state.js';
import type { ScoreLiveView, ScorePublishMappedTracks, ScoreWindowSnapshot } from '../../../src/ui/score-state.js';
import { scoreDocumentFixture, waitForScore } from '../../app/score/support/window-fixture.js';
import { installNotationDom } from '../tools/support/notation-dom.js';

type Call = { id: string; method: string; params: Record<string, unknown> };
const live: ScoreLiveView = { status: 'offline', canChoose: true, canPublish: true, linked: false };
async function openWindow(t: test.TestContext, names: string[]) {
  const directory = await mkdtemp(join(tmpdir(), 'score-scene-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const render = await scoreDocumentFixture(directory);
  const editor = await createScoreOwnerEditor(createScoreDocument({ title: 'Trio', measures: 2, meter: { beats: 4, beatType: 4 },
    parts: names.map((name, i) => ({ id: 'P' + (i + 1), name, presetId: 'treble-staff' })),
  }));
  let sequence = 0;
  function state(overrides: Partial<ScoreWindowSnapshot> = {}): ScoreWindowSnapshot {
    const workspace = scoreWorkspaceState(editor);
    const draft = { id: 'draft', title: 'Trio', revision: workspace.document.revision, sessionId: 'session', updatedAt: '2026-12-01T00:00:00Z' };
    return { sequence: ++sequence, sessionId: 'session', draft, drafts: [draft], workspace, live, saveState: 'saved',
      uiLanguage: 'en', shortcutPreferences: { revision: 0, config: { version: 1, overrides: {} } }, ...overrides };
  }
  const requests: Call[] = [], errors: Error[] = [];
  const console = new VirtualConsole(); console.on('jsdomError', error => errors.push(error));
  let socket!: WebSocket;
  const { window } = new JSDOM(render({ token: 'local', instanceId: 'instance', sessionId: 'session', native: false }), {
    url: 'http://127.0.0.1:43123/score', runScripts: 'dangerously', virtualConsole: console,
    beforeParse(window) {
      Object.assign(window, { TextEncoder, TextDecoder });
      window.WebSocket = class extends window.EventTarget {
        readyState = 1;
        constructor() { super(); socket = this as unknown as WebSocket; }
        send(body: string) { requests.push(JSON.parse(body)); }
        close() { this.readyState = 3; }
      } as unknown as typeof window.WebSocket;
    },
  });
  installNotationDom(window);
  t.after(() => { window.dispatchEvent(new window.Event('pagehide')); window.close(); assert.deepEqual(errors, []); });
  const receive = (data: unknown) => socket.dispatchEvent(new window.MessageEvent('message', { data: JSON.stringify(data) }));
  const reply = (call: Call, result: unknown) => receive({ id: call.id, result });
  const tracks = (call: Call, mappedTracks: ScorePublishMappedTracks) => reply(call, {
    draftId: call.params.draftId, expectedRevision: call.params.expectedRevision, mappedTracks,
  });
  async function next(method: string) {
    await waitForScore(() => requests.length > 0, method);
    const call = requests.shift()!; assert.equal(call.method, method); return call;
  }
  socket.dispatchEvent(new window.Event('open')); reply(await next('state'), state());
  const doc = window.document;
  const button = (label: string) => doc.querySelector<HTMLButtonElement>('button[data-text="' + label + '"]')!;
  const destination = doc.querySelector<HTMLSelectElement>('[name=publish-destination]')!;
  const form = destination.form!, submit = form.querySelector<HTMLButtonElement>('button[type=submit]')!;
  const title = form.querySelector<HTMLInputElement>('[name=publish-scene-name]')!;
  const checks = () => [...form.querySelectorAll<HTMLInputElement>('[name=publish-mapped-part]')];
  const selects = () => [...form.querySelectorAll<HTMLSelectElement>('[name=publish-mapped-track]')];
  const refresh = form.querySelector<HTMLButtonElement>('.score-publication-mapping button')!;
  function change(control: HTMLSelectElement | HTMLInputElement, value: string) {
    control.value = value;
    control.dispatchEvent(new window.Event(control === title ? 'input' : 'change', { bubbles: true }));
  }
  async function open(kind = 'new-scene') {
    button('Live').click(); button('Send to Live…').click();
    await waitForScore(() => !destination.closest('[hidden]') && !destination.disabled);
    change(destination, kind);
    return next('live_publish_mapped_tracks');
  }
  return { doc, open, requestList: requests, reply, tracks, next, receive, state, button, change, destination, title, checks, selects, submit, refresh, editor };
}

test('a new Scene pairs checked parts with distinct tracks and reviews the prepared Scene in order', async t => {
  const h = await openWindow(t, ['Violin', 'Viola', 'Cello']);
  const read = await h.open();
  assert.deepEqual(read.params, { draftId: 'draft', expectedRevision: 0, layoutId: 'full-score', partIds: ['P1', 'P2', 'P3'] });
  assert.equal(h.title.value, 'Trio'); assert.equal(h.submit.disabled, true);
  h.tracks(read, { choices: [
    { token: 'c', trackIndex: 0, trackName: 'Cello' }, { token: 'v', trackIndex: 1, trackName: 'Violin' },
    { token: 's', trackIndex: 4, trackName: 'Strings' },
  ], saved: [{ partId: 'P1', trackLabel: 'Strings', choiceToken: 's' }] });
  await waitForScore(() => !h.selects()[0]!.disabled);
  assert.deepEqual(h.selects().map(track => track.value), ['s', '', 'c']);
  h.change(h.selects()[1]!, 's'); assert.equal(h.submit.disabled, true);
  assert.deepEqual(h.selects().map(track => track.getAttribute('aria-invalid')), ['true', 'true', null]);
  h.checks()[1]!.click(); assert.equal(h.selects()[1]!.disabled, true); assert.equal(h.submit.disabled, false);
  assert.ok(h.selects().every(track => !track.hasAttribute('aria-invalid')));
  h.change(h.title, '   '); assert.equal(h.submit.disabled, true);
  h.change(h.title, 'x'.repeat(121)); assert.equal(h.submit.disabled, true);
  h.change(h.title, '  Coda  ');
  h.receive({ state: h.state({ uiLanguage: 'zh-CN' }) });
  assert.deepEqual(h.selects().map(track => track.value), ['s', 's', 'c']);
  assert.equal(h.selects()[0]!.selectedOptions[0]!.text, '轨道 5 Strings');
  h.submit.click();
  const prepare = await h.next('live_publish_prepare');
  assert.deepEqual(prepare.params, {
    draftId: 'draft', expectedRevision: 0, layoutId: 'full-score', partIds: ['P1', 'P3'],
    destination: { kind: 'new-scene', name: 'Coda', trackTokens: ['s', 'c'] },
  });
  const note = { pitch: 60, startTime: 0, duration: 1, velocity: 96 };
  const review: ScoreLiveView = { ...live, status: 'review', preview: {
    purpose: 'publish', token: 'scene-review', revision: 0, previews: [],
    sceneDestination: { sceneIndex: 2, sceneName: 'Coda', tracks: [{ trackIndex: 4, trackName: 'Strings', partLabel: '1 · Violin' }, { trackIndex: 0, trackName: 'Cello' }] },
    actions: [{ type: 'create_scene', index: -1, name: 'Coda' },
      { type: 'create_session_midi_clip', slotIndex: 2, requireEmpty: true, name: 'Violin', durationBeats: 8, notes: [note, { ...note, startTime: 2 }] },
      { type: 'create_session_midi_clip', slotIndex: 2, requireEmpty: true, name: 'Cello', durationBeats: 8, notes: [note] }],
  } };
  h.reply(prepare, h.state({ live: review, uiLanguage: 'zh-CN' }));
  await waitForScore(() => !h.button('Apply to Live').closest('[hidden]'));
  assert.deepEqual([...h.doc.querySelectorAll('.score-set-preview li')].map(item => item.textContent),
    ['创建场景 3「Coda」（8 拍）', '1 · Violin → 轨道 5 Strings（2 个音符）', 'Cello → 轨道 1 Cello（1 个音符）']);
  h.receive({ state: h.state({ live: review }) });
  assert.equal(h.doc.querySelector('.score-set-preview li:last-child')?.textContent, 'Cello → Track 1 Cello (1 note)');
  h.button('Apply to Live').click();
  const confirm = await h.next('live_confirm_project');
  assert.deepEqual(confirm.params, { draftId: 'draft', expectedRevision: 0, token: 'scene-review' });
  const scene = { index: 2, name: 'Coda', partCount: 2 };
  const status = h.doc.querySelector<HTMLElement>('.score-live-state')!;
  const sources = [{ targetId: 'violin', trackName: 'Strings', clipName: 'Violin', projectBeat: 0, available: true },
    { targetId: 'cello', trackName: 'Cello', clipName: 'Cello', projectBeat: 0, available: true }];
  h.reply(confirm, h.state({ live: { ...live, sources: sources.slice(0, 1), lastResult: { revision: 0, status: 'partial', targets: [{ targetId: 'violin' }], scene } } }));
  assert.equal(status.hidden, false);
  assert.equal(status.textContent, 'Scene 3 incomplete · 1/2 Clips confirmed · Coda');
  h.receive({ state: h.state({ live: { ...live, status: 'unconfirmed', lastResult: { revision: 0, status: 'pending', targets: [], scene } } }) });
  assert.equal(status.textContent, 'Live result unconfirmed');
  const applied: ScoreLiveView = { ...live, sources, lastResult: { revision: 0, status: 'applied', targets: [{ targetId: 'violin' }, { targetId: 'cello' }], scene } };
  h.receive({ state: h.state({ live: applied }) });
  assert.equal(status.textContent, 'Scene 3 · 2/2 Clips confirmed · Coda');
  h.receive({ state: h.state({ live: { ...applied, status: 'synced', linked: true } }) });
  assert.equal(status.textContent, 'Live Clips · 2 synced');
  assert.match(status.title, /2\/2 Clips confirmed · Coda/);
  h.receive({ state: h.state({ live: { ...applied, sources: sources.map(source => ({ ...source, available: false })) } }) });
  assert.equal(status.textContent, 'Live Clips · 2 offline');
  const mixed = [sources[0]!, { ...sources[1]!, available: false }];
  h.receive({ state: h.state({ live: { ...live, sources: mixed, lastResult: {
    revision: 0, status: 'applied', targets: [{ targetId: 'violin' }], scene: { ...scene, partCount: 1 },
  } } }) });
  assert.equal(status.textContent, 'Live Clips · 1 available · 1 offline');
  assert.match(status.title, /1\/1 Clips confirmed/);
  h.receive({ state: h.state({ live: { ...live, sources: mixed, lastResult: {
    revision: 0, status: 'partial', targets: [], scene,
  } } }) });
  assert.match(status.textContent, /1 offline.*0\/2 Clips confirmed/);
});

test('late and refreshed choices never assign ambiguous names, shared defaults or stale bindings by track order', async t => {
  const h = await openWindow(t, ['Flute', 'Viola', 'Harp', 'Cello', 'Cello', 'Bass']);
  const stale = await h.open();
  h.change(h.destination, 'new-tracks');
  assert.equal(h.submit.disabled, false);
  h.change(h.destination, 'new-scene');
  const current = await h.next('live_publish_mapped_tracks');
  const choices = ['Flute', 'Viola', 'Harp', 'Harp', 'Cello', 'Bass'].map((trackName, trackIndex) => ({ trackName, trackIndex, token: 't' + trackIndex }));
  h.tracks(current, { choices, saved: [
    { partId: 'P1', trackLabel: 'Flute', choiceToken: 't0' }, { partId: 'P2', trackLabel: 'Flute', choiceToken: 't0' },
    { partId: 'P6', trackLabel: 'Bass' },
  ] });
  await waitForScore(() => !h.refresh.disabled);
  h.tracks(stale, { choices: [{ token: 'stale', trackName: 'Flute', trackIndex: 0 }], saved: [] });
  await Promise.resolve();
  assert.ok(h.selects().every(track => !track.disabled && !track.value && track.options.length === 7));
  h.change(h.selects()[0]!, 't2');
  for (const check of h.checks()) check.click();
  assert.equal(h.submit.disabled, true);
  h.checks()[0]!.click(); assert.equal(h.submit.disabled, false);
  h.change(h.title, 'Coda'); h.refresh.click();
  assert.equal(h.submit.disabled, true);
  const refresh = await h.next('live_publish_mapped_tracks');
  assert.deepEqual(refresh.params, current.params);
  h.tracks(refresh, { choices: [], saved: [] });
  await waitForScore(() => !h.refresh.disabled);
  assert.equal(h.submit.disabled, true); assert.equal(h.selects()[0]!.disabled, true);
  h.refresh.click();
  h.tracks(await h.next('live_publish_mapped_tracks'), { choices: [{ token: 'new', trackIndex: 3, trackName: 'Flute' }], saved: [] });
  await waitForScore(() => !h.refresh.disabled);
  assert.equal(h.selects()[0]!.value, '');
  assert.equal(h.submit.disabled, true);
});

test('refresh and preparation errors keep manual destinations only while the same tokens remain valid', async t => {
  const h = await openWindow(t, ['Flute']);
  const choices = (token: string) => ({ saved: [], choices: [
    { token: 'flute', trackIndex: 0, trackName: 'Flute' }, { token, trackIndex: 2, trackName: 'Strings' },
  ] });
  h.tracks(await h.open(), choices('strings'));
  await waitForScore(() => !h.submit.disabled);
  const track = h.selects()[0]!;
  assert.equal(track.value, 'flute');
  h.change(track, 'strings'); h.refresh.click();
  h.tracks(await h.next('live_publish_mapped_tracks'), choices('strings'));
  await waitForScore(() => !h.refresh.disabled);
  assert.equal(track.value, 'strings');
  h.refresh.click();
  h.tracks(await h.next('live_publish_mapped_tracks'), choices('new'));
  await waitForScore(() => !h.refresh.disabled);
  assert.equal(track.value, ''); assert.equal(h.submit.disabled, true);
  h.change(track, 'new'); h.submit.click();
  const prepare = await h.next('live_publish_prepare');
  assert.deepEqual(prepare.params.destination, { kind: 'new-scene', name: 'Trio', trackTokens: ['new'] });
  assert.equal(h.refresh.disabled, true);
  h.refresh.click(); assert.deepEqual(h.requestList, []);
  h.receive({ id: prepare.id, error: 'Choose a current MIDI track.' });
  const retry = await h.next('live_publish_mapped_tracks');
  assert.equal(h.submit.disabled, true);
  h.tracks(retry, choices('another'));
  await waitForScore(() => !h.refresh.disabled);
  assert.equal(track.value, ''); assert.equal(h.submit.disabled, true);
});

test('new Scene choices follow the full visible parts of the active layout and expire on revision change', async t => {
  const h = await openWindow(t, ['Violin', 'Viola', 'Cello']);
  await h.editor.apply([{ type: 'set-layout', layout: { id: 'desk', name: 'Desk', partIds: ['P1', 'P3'],
    partSelections: [{ partId: 'P1', staves: [{ staff: 1, voices: ['1'] }] }] } }], 0);
  h.receive({ state: h.state() });
  const layout = () => h.doc.querySelector<HTMLButtonElement>('[data-layout-id=desk]')!;
  layout().click();
  h.reply(await h.next('source_view'), h.state({ workspace: scoreWorkspaceState(h.editor, undefined, undefined, 'desk') }));
  await waitForScore(() => layout().getAttribute('aria-pressed') === 'true');
  const read = await h.open();
  assert.deepEqual(read.params, { draftId: 'draft', expectedRevision: 1, layoutId: 'desk', partIds: ['P3'] });
  assert.deepEqual(h.checks().map(check => check.value), ['P3']);
  await h.editor.apply([{ type: 'set-layout', layout: { id: 'desk', name: 'Solo', partIds: ['P3'] } }], 1);
  h.receive({ state: h.state() });
  h.tracks(read, { choices: [{ token: 'expired', trackName: 'Cello', trackIndex: 0 }], saved: [] });
  await waitForScore(() => !!h.destination.closest('[hidden]'));
  h.reply(await h.next('source_view'), h.state({ workspace: scoreWorkspaceState(h.editor, undefined, undefined, 'desk') }));
  assert.deepEqual(h.requestList, []);
});

test('an occupied Arrangement range keeps per-part choices for a new offset and reviews the selected tracks in order', async t => {
  const h = await openWindow(t, ['Lead', 'Bass', 'Pad']);
  const read = await h.open('arrangement-tracks');
  const pairs = ['One', 'Two'].map((trackName, trackIndex) => ({ token: 't' + trackIndex, trackName, trackIndex }));
  h.tracks(read, { choices: pairs, saved: [] });
  await waitForScore(() => !h.selects()[0]!.disabled);
  assert.ok(h.title.disabled);
  const start = h.destination.form!.querySelector<HTMLInputElement>('[name=publish-start-beat]')!;
  h.checks()[1]!.click();
  h.change(h.selects()[0]!, 't1'); h.change(h.selects()[2]!, 't1');
  assert.ok(h.submit.disabled);
  h.change(h.selects()[2]!, 't0'); h.submit.click();
  const prepare = await h.next('live_publish_prepare');
  assert.deepEqual(prepare.params, {
    draftId: 'draft', expectedRevision: 0, layoutId: 'full-score', partIds: ['P1', 'P3'],
    startBeat: 0, destination: { kind: 'arrangement-tracks', trackTokens: ['t1', 't0'] },
  });
  h.receive({ id: prepare.id, error: { source: 'Occupied', values: {} }, trackRetry: { replacements: { t0: 'new0', t1: 'new1' } } });
  await waitForScore(() => !h.submit.disabled);
  assert.deepEqual(h.selects().map(track => track.value), ['new1', '', 'new0']);
  const alert = h.destination.form!.querySelector<HTMLElement>('[role=alert]')!;
  assert.equal(alert.hidden, false);
  h.change(start, '8.5'); assert.equal(alert.hidden, true);
  h.submit.click();
  const retry = await h.next('live_publish_prepare');
  assert.deepEqual(retry.params, { ...prepare.params, startBeat: 8.5,
    destination: { kind: 'arrangement-tracks', trackTokens: ['new1', 'new0'] } });
  const actions = ['Lead', 'Pad'].map(name => ({type:'create_midi_clip' as const, requireEmpty:true, name, startBeat:8.5,
    durationBeats:8, notes:[{pitch:60,startTime:0,duration:1,velocity:88}]}));
  h.reply(retry, h.state({live:{...live, status:'review', preview:{ purpose:'publish', token:'approval', revision:0,
    actions, previews:[], arrangementDestinations: [{trackIndex:1,trackName:'Two'}, {trackIndex:0,trackName:'One'}] }}}));
  await waitForScore(() => !h.button('Apply to Live').closest('[hidden]'));
  const rows = [...h.doc.querySelectorAll('.score-set-preview li')].map(item => item.textContent ?? '');
  assert.match(rows[0]!, /8\.5–16\.5/);
  assert.match(rows[1]!, /Lead.*Two/); assert.match(rows[2]!, /Pad.*One/);
  h.button('Apply to Live').click();
  assert.equal((await h.next('live_confirm_project')).params.token, 'approval');
});
