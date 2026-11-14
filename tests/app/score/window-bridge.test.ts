import { readScoreLiveRecord } from '../../../src/storage/score-live.js';
import { scoreEditFixture } from '../../live/support/score-edit.test-harness.js';
import { captureWindowScoreClip } from '../../../src/app/score/live-window.js';
import { LiveMutationQueue } from '../../../src/app/live-mutation-queue.js';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { once } from 'node:events';
import { request } from 'node:http';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { WebSocket } from 'ws';
import { parseMidi } from 'midi-file';
import { createScoreWindowState } from '../../../src/app/score/window-state.js';
import { startScoreWindowBridge } from '../../../src/app/score/window-bridge.js';
import { inspectScoreDocument } from '../../../src/score/document.js';
import { writeStandardMidi } from '../../../src/attachments/midi-writer.js';
import { readScoreDraft, readScoreOriginal, listScoreDrafts } from '../../../src/storage/score-drafts.js';
import { formatUiMessage } from '../../../src/i18n/ui-message.js';
import { withStorageTransaction } from '../../../src/storage/persistence.js';
import { interceptStoredWrites } from '../../storage/support/sqlite-fault-test-helpers.js';
import { channelUrl, connectScoreWindow, scoreWindowFixture, waitForScore } from './support/window-fixture.js';
import { annotatedScore } from '../../score/support/musicxml.js';

const pitchEdit = (noteId: string, step = 'F') => [{ type: 'set-pitch', noteId, pitch: { step, octave: 4 } }];
const selected = (state: ReturnType<Awaited<ReturnType<typeof createScoreWindowState>>['snapshot']>) => ({ draftId: state.draft.id, expectedRevision: state.workspace.document.revision });
const firstNote = (state: ReturnType<Awaited<ReturnType<typeof createScoreWindowState>>['snapshot']>) => inspectScoreDocument(state.workspace.document).notes[0]!.id;

test('real score socket correlates edits and history with persisted drafts and refresh retains its owner', async t => {
  const h = await scoreWindowFixture(t), channel = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
  const initial = await channel.call('state'); await h.bridge.ready;
  const noteId = firstNote(initial), draftId = initial.draft.id;
  const edited = await channel.call('edit', { ...selected(initial), edits: pitchEdit(noteId) });
  assert.equal(edited.saveState, 'saved'); assert.equal(edited.workspace.canUndo, true);
  const saved = await readScoreDraft(h.directory, h.session.id, draftId);
  assert.equal(inspectScoreDocument(saved.document).notes[0]!.midiPitch, 65);
  assert.equal(saved.summary.revision, edited.workspace.document.revision);
  assert.ok(channel.messages.some(message => !message.id && message.state?.draft.revision === saved.summary.revision));
  const closed = once(channel.socket, 'close'); channel.socket.close(); await closed;
  const refreshed = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
  const retained = await refreshed.call('state');
  assert.equal(retained.draft.id, draftId); assert.equal(retained.workspace.canUndo, true);
  const undone = await refreshed.call('history', { ...selected(retained), direction: 'undo' });
  assert.equal(inspectScoreDocument(undone.workspace.document).notes[0]!.kind, 'rest');
  assert.equal((await readScoreDraft(h.directory, h.session.id, draftId)).document.xml, undone.workspace.document.xml);
  const replaced = once(refreshed.socket, 'close');
  const replacement = await connectScoreWindow(h.bridge.url, h.configuration.instanceId); await replaced;
  assert.equal((await replacement.call('state')).draft.id, draftId);
  assert.equal((await listScoreDrafts(h.directory, h.session.id)).length, 1);
});

test('HTTP and socket admission reject foreign authority and malformed envelopes without edits', async t => {
  const h = await scoreWindowFixture(t), before = h.state.snapshot();
  const wrongToken = new URL(h.bridge.url); wrongToken.searchParams.set('token', 'wrong');
  assert.equal((await fetch(wrongToken)).status, 403);
  const extraQuery = new URL(h.bridge.url); extraQuery.searchParams.set('sessionId', h.session.id);
  assert.equal((await fetch(extraQuery)).status, 403);
  const foreignHost = await new Promise<number | undefined>((resolve, reject) => {
    const req = request(h.bridge.url, { headers: { Host: 'foreign.example' } }, response => { response.resume(); resolve(response.statusCode); }); req.on('error', reject); req.end();
  });
  assert.equal(foreignHost, 403);
  for (const [url, origin] of [[channelUrl(h.bridge.url), 'https://foreign.example'], [channelUrl(wrongToken.href), new URL(h.bridge.url).origin]] as const) {
    const socket = new WebSocket(url, { origin });
    await new Promise<void>((resolve, reject) => { socket.once('error', () => resolve()); socket.once('open', () => reject(new Error('Unauthorized socket opened'))); });
  }
  for (const envelope of [
    { id: '1', instanceId: 'foreign', method: 'edit', params: { ...selected(before), edits: pitchEdit(firstNote(before)) } },
    { id: '1', instanceId: h.configuration.instanceId, method: 'state', params: {}, sessionId: h.session.id },
    { id: 1, instanceId: h.configuration.instanceId, method: 'state', params: {} },
    '{',
  ]) {
    const channel = await connectScoreWindow(h.bridge.url, h.configuration.instanceId), closed = once(channel.socket, 'close');
    channel.socket.send(typeof envelope === 'string' ? envelope : JSON.stringify(envelope));
    assert.equal((await closed)[0], 1008);
  }
  assert.deepEqual(h.state.snapshot(), before);
  assert.equal((await readScoreDraft(h.directory, h.session.id, before.draft.id)).document.revision, 0);
});

test('actual MIDI upload retains its original while invalid imports preserve the active score', async t => {
  const h = await scoreWindowFixture(t);
  const bytes = Buffer.from(writeStandardMidi({ durationBeats: 4, tracks: [{ name: 'Piano', channel: 1, notes: [{ pitch: 60, startTime: 0, duration: 1, velocity: 90 }] }] }));
  const url = new URL(h.bridge.url); url.pathname = '/import';
  const headers = { Origin: url.origin, 'Content-Type': 'application/octet-stream', 'X-Score-Filename': encodeURIComponent('Piano 🎵.mid') };
  for (const override of [{ Origin: 'https://foreign.example' }, { Origin: '' }]) {
    assert.equal((await fetch(url, { method: 'POST', headers: { ...headers, ...override }, body: bytes })).status, 403);
  }
  assert.equal((await listScoreDrafts(h.directory, h.session.id)).length, 1);
  const imported = await fetch(url, { method: 'POST', headers, body: bytes }); assert.equal(imported.status, 200);
  const snapshot = await imported.json() as ReturnType<typeof h.state.snapshot>;
  const original = await readScoreOriginal(h.directory, h.session.id, snapshot.draft.id);
  assert.deepEqual(original!.bytes, Buffer.from(bytes)); assert.equal(original!.metadata.name, 'Piano 🎵.mid');
  assert.equal(inspectScoreDocument(snapshot.workspace.document).notes.some(note => note.midiPitch === 60), true);
  assert.deepEqual(Object.keys(snapshot.workspace.document).sort(), ['format', 'revision', 'version', 'xml']);
  assert.equal(Object.hasOwn((await readScoreDraft(h.directory, h.session.id, snapshot.draft.id)).document, 'midi'), true);
  for (const [name, body] of [['empty.xml', Buffer.alloc(0)], ['invalid.xml', Buffer.from('<score-partwise/>')]] as const) {
    const invalid = await fetch(url, { method: 'POST', headers: { ...headers, 'X-Score-Filename': name }, body });
    assert.equal(invalid.status, 400); const reply = await invalid.json() as { state: typeof snapshot };
    assert.equal(reply.state.draft.id, snapshot.draft.id); assert.equal(reply.state.workspace.document.xml, snapshot.workspace.document.xml);
  }
  const invalidName = await fetch(url, { method: 'POST', headers: { ...headers, 'X-Score-Filename': '%' }, body: bytes });
  assert.equal(invalidName.status, 400);
  assert.equal((await listScoreDrafts(h.directory, h.session.id)).length, 2);
});

test('MIDI download admits only the authenticated selected revision and returns a decodable file', async t => {
  const h = await scoreWindowFixture(t), initial = h.state.snapshot();
  const edited = await h.state.operate('edit', { ...selected(initial), edits: pitchEdit(firstNote(initial)) });
  const beforeExport = h.state.snapshot();
  const url = new URL(h.bridge.url); url.pathname = '/export/midi';
  const headers = { Origin: url.origin, 'Content-Type': 'application/json' };
  const body = JSON.stringify(selected(edited));
  for (const origin of ['', 'https://foreign.example']) {
    assert.equal((await fetch(url, { method: 'POST', headers: { ...headers, Origin: origin }, body })).status, 403);
  }
  const wrongToken = new URL(url); wrongToken.searchParams.set('token', 'wrong');
  assert.equal((await fetch(wrongToken, { method: 'POST', headers, body })).status, 403);
  const result = await fetch(url, { method: 'POST', headers, body });
  assert.equal(result.status, 200); assert.equal(result.headers.get('content-type'), 'audio/midi');
  const bytes = new Uint8Array(await result.arrayBuffer()), parsed = parseMidi(bytes);
  assert.deepEqual(parsed.tracks.flat().filter(event => event.type === 'noteOn').map(event => event.noteNumber), [65]);
  assert.equal(Number(result.headers.get('content-length')), bytes.byteLength);
  for (const invalid of [JSON.stringify(selected(initial)), JSON.stringify({ ...selected(edited), bytes: [] }), 'x'.repeat(4097)]) {
    assert.equal((await fetch(url, { method: 'POST', headers, body: invalid })).status, 400);
  }
  assert.equal((await fetch(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'text/plain' }, body })).status, 400);
  assert.deepEqual(h.state.snapshot(), beforeExport);
});

test('original download preserves imported XML bytes and its filename after notation edits', async t => {
  const h = await scoreWindowFixture(t), bytes = Buffer.from(annotatedScore);
  const imported = await h.state.importFile('原谱.XML', bytes);
  await h.state.operate('edit', { ...selected(imported), edits: pitchEdit('melody') });
  const before = h.state.snapshot();
  const url = new URL(h.bridge.url); url.pathname = `/original/${imported.draft.id}`;
  const response = await fetch(url);
  assert.equal(response.status, 200); assert.equal(response.headers.get('x-score-format'), 'musicxml');
  assert.equal(decodeURIComponent(response.headers.get('x-score-filename')!), '原谱.XML');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes); assert.deepEqual(h.state.snapshot(), before);
  const wrong = new URL(url); wrong.searchParams.set('token', 'foreign'); assert.equal((await fetch(wrong)).status, 403);
  const stale = new URL(url); stale.pathname = '/original/other_draft'; assert.equal((await fetch(stale)).status, 400);
  await h.state.operate('create', { title: 'New', kind: 'piano', measures: 1, meter: { beats: 4, beatType: 4 } });
  assert.equal((await fetch(url)).status, 400);
});

test('abandoning a MIDI download cancels its projection without closing the editor', async t => {
  const h = await scoreWindowFixture(t), entered = Promise.withResolvers<void>(), aborted = Promise.withResolvers<void>();
  const hook = t.mock.method(h.state, 'exportMidi', async (_input: unknown, signal?: AbortSignal) => {
    entered.resolve();
    await new Promise<void>((_resolve, reject) => signal!.addEventListener('abort', () => { aborted.resolve(); reject(signal!.reason); }, { once: true }));
    return new Uint8Array();
  });
  const url = new URL(h.bridge.url); url.pathname = '/export/midi';
  const controller = new AbortController();
  const rejected = assert.rejects(fetch(url, { method: 'POST', headers: { Origin: url.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(selected(h.state.snapshot())), signal: controller.signal }), { name: 'AbortError' });
  await entered.promise; controller.abort(); await rejected; await aborted.promise; hook.mock.restore();
  assert.equal((await fetch(h.bridge.url)).status, 200);
});

test('stale edits and concurrent owners preserve the stored winner and recover by reload', async t => {
  const h = await scoreWindowFixture(t), channel = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
  const initial = await channel.call('state'), noteId = firstNote(initial);
  const other = await createScoreWindowState({ ...h.options, changed() {} }); t.after(() => other.close());
  const winner = await other.operate('edit', { ...selected(initial), edits: pitchEdit(noteId, 'G') });
  const lost = await channel.request('edit', { ...selected(initial), edits: pitchEdit(noteId, 'F') });
  assert.match(formatUiMessage(lost.error!), /Another window changed/); assert.equal(lost.state!.saveState, 'unsaved');
  assert.equal(inspectScoreDocument((await readScoreDraft(h.directory, h.session.id, initial.draft.id)).document).notes[0]!.midiPitch, 67);
  const reloaded = await channel.call('reload', { draftId: initial.draft.id });
  assert.equal(reloaded.workspace.document.xml, winner.workspace.document.xml); assert.equal(reloaded.saveState, 'saved');
  const changed = await channel.call('edit', { ...selected(reloaded), edits: pitchEdit(noteId, 'A') });
  const stale = await channel.request('edit', { ...selected(reloaded), edits: pitchEdit(noteId, 'B') });
  assert.ok(stale.error);
  assert.equal(stale.state!.workspace.document.xml, changed.workspace.document.xml);
});

test('bridge close drains a mutation admitted to saving and closes its socket and listener', async t => {
  const h = await scoreWindowFixture(t), channel = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
  const initial = await channel.call('state'), closed = once(channel.socket, 'close');
  let closing: Promise<void> | undefined;
  interceptStoredWrites(t, { beforeWrite(write) { if (write.key.endsWith(`${initial.draft.id}.jsonl`)) closing ??= h.bridge.close(); } });
  const operation = channel.call('edit', { ...selected(initial), edits: pitchEdit(firstNote(initial)) });
  const saved = await operation; assert.equal(saved.saveState, 'saved');
  await closed; assert.ok(closing); await closing; await h.bridge.closed;
  assert.equal(inspectScoreDocument((await readScoreDraft(h.directory, h.session.id, initial.draft.id)).document).notes[0]!.midiPitch, 65);
  await assert.rejects(fetch(h.bridge.url));
});

test('unadmitted startup and disconnected editor release their listener at their deadlines', async t => {
  const h = await scoreWindowFixture(t);
  const unopened = await createScoreWindowState({ ...h.options, changed() {} });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const startup = await startScoreWindowBridge({ state: unopened, sessionId: h.session.id, native: false });
  t.after(() => startup.close());
  let startupClosed = false; void startup.closed.then(() => { startupClosed = true; });
  t.mock.timers.tick(29_999); await Promise.resolve(); assert.equal(startupClosed, false);
  t.mock.timers.tick(1); await startup.closed; await assert.rejects(startup.ready, /closed/);
  t.mock.timers.reset();
  const channel = await connectScoreWindow(h.bridge.url, h.configuration.instanceId); await channel.call('state');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const disconnected = once(channel.socket, 'close'); channel.socket.terminate(); await disconnected;
  await setImmediate(); await setImmediate();
  let editorClosed = false; void h.bridge.closed.then(() => { editorClosed = true; });
  t.mock.timers.tick(14_999); await Promise.resolve(); assert.equal(editorClosed, false);
  t.mock.timers.tick(1); await h.bridge.closed;
  t.mock.timers.reset();
  await assert.rejects(fetch(h.bridge.url)); await assert.rejects(fetch(startup.url));
});

test('failed idle cleanup retains a dirty owner for same-URL reconnect and save retry', async t => {
  const h = await scoreWindowFixture(t), channel = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
  const initial = await channel.call('state'), cleanupAttempt = Promise.withResolvers<void>();
  let fail = true, writes = 0, closed = false;
  void h.bridge.closed.then(() => { closed = true; });
  const restore = interceptStoredWrites(t, { beforeWrite(write) {
    if (fail && write.key.includes('/drafts/')) {
      if (++writes >= 2) cleanupAttempt.resolve();
      throw new Error('Fixture score save failed');
    }
  } });
  try {
    const failed = await channel.request('edit', { ...selected(initial), edits: pitchEdit(firstNote(initial)) });
    assert.ok(failed.error); assert.equal(failed.state!.saveState, 'unsaved');
    assert.equal((await readScoreDraft(h.directory, h.session.id, initial.draft.id)).document.revision, 0);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const disconnected = once(channel.socket, 'close'); channel.socket.terminate(); await disconnected;
    await setImmediate(); await setImmediate();
    t.mock.timers.tick(15_000); await cleanupAttempt.promise;
    await assert.rejects(h.bridge.close(), /Fixture score save failed/);
    assert.equal(closed, false);
    t.mock.timers.reset();
    const refreshed = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
    const retained = await refreshed.call('state');
    assert.equal(retained.draft.id, initial.draft.id); assert.equal(retained.saveState, 'unsaved');
    assert.equal(inspectScoreDocument(retained.workspace.document).notes[0]!.midiPitch, 65);
    fail = false;
    const saved = await refreshed.call('save', selected(retained));
    assert.equal(saved.saveState, 'saved');
    assert.equal(inspectScoreDocument((await readScoreDraft(h.directory, h.session.id, initial.draft.id)).document).notes[0]!.midiPitch, 65);
  } finally { restore(); t.mock.timers.reset(); }
});

test('a delayed state result from a disconnected client preserves its idle cleanup deadline', async t => {
  const h = await scoreWindowFixture(t), channel = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
  await channel.call('state');
  const held = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>(), completed = Promise.withResolvers<void>();
  const storage = withStorageTransaction(h.directory, async () => { held.resolve(); await release.promise; });
  await held.promise;
  const operate = h.state.trustedOperate;
  const hook = t.mock.method(h.state, 'trustedOperate', (method: string, params: unknown) => {
    const result = operate(method, params);
    if (method === 'state') { entered.resolve(); return result.finally(() => completed.resolve()); }
    return result;
  });
  let closed = false; void h.bridge.closed.then(() => { closed = true; });
  try {
    const result = channel.call('state'); const rejected = assert.rejects(result, /socket closed/);
    await entered.promise;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const disconnected = once(channel.socket, 'close'); channel.socket.terminate(); await disconnected; await rejected;
    await setImmediate(); await setImmediate();
    release.resolve(); await storage; await completed.promise; await setImmediate();
    t.mock.timers.tick(15_000); t.mock.timers.reset();
    await waitForScore(() => closed, 'Late disconnected state reply cancelled the idle cleanup deadline');
    await assert.rejects(fetch(h.bridge.url));
  } finally { release.resolve(); await storage; hook.mock.restore(); t.mock.timers.reset(); }
});

for (const replacement of ['disconnect', 'takeover'] as const) test(`queued old-connection enable and local edit remain unpublished after ${replacement}`, async t => {
  const source = scoreEditFixture('arrangement', [{ pitch: 60, startTime: 0, duration: 1 }]);
  const h = await scoreWindowFixture(t, { initialClip: await captureWindowScoreClip(source.context, source.clip),
    live: { context: source.context, mutationQueue: new LiveMutationQueue(), interaction: { target: {} } as never, track: source.track } });
  const old = await connectScoreWindow(h.bridge.url, h.configuration.instanceId); const initial = await old.call('state'); await h.bridge.ready;
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const held = withStorageTransaction(h.directory, async () => { entered.resolve(); await release.promise; }); await entered.promise;
  const earlierRead = h.state.operate('state', {});
  const admitted = Promise.withResolvers<void>(), operate = h.state.trustedOperate;
  const hook = t.mock.method(h.state, 'trustedOperate', (method: string, params: unknown, assertConnection?: () => void) => {
    const work = operate(method, params, assertConnection); if (method === 'edit') admitted.resolve(); return work;
  });
  const enabling = old.call('live_enable', selected(initial)).catch(() => undefined);
  const localEdit = old.call('edit', { ...selected(initial), edits: pitchEdit(firstNote(initial), 'D') }).catch(() => undefined);
  let next: Awaited<ReturnType<typeof connectScoreWindow>> | undefined;
  try {
    await admitted.promise;
    if (replacement === 'disconnect') { const disconnected = once(old.socket, 'close'); old.socket.terminate(); await disconnected; }
    next = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
    const nextRead = next.call('state');
    release.resolve(); await held; await earlierRead; await enabling; await localEdit;
    const retained = await nextRead;
    assert.equal(retained.live?.linked, false);
    assert.equal(retained.saveState, 'saved'); assert.deepEqual(retained.workspace, initial.workspace);
    assert.equal((await readScoreDraft(h.directory, h.session.id, initial.draft.id)).document.revision, initial.workspace.document.revision);
    await next.call('edit', { ...selected(retained), edits: pitchEdit(firstNote(retained), 'E') });
    await h.bridge.close(); assert.equal(source.writes(), 0);
  } finally { release.resolve(); await held; await earlierRead.catch(() => {}); hook.mock.restore(); next?.socket.terminate(); old.socket.terminate(); }
});

test('connection retirement after the setter starts preserves its exact durable result', async t => {
  const source = scoreEditFixture('arrangement', [{ pitch: 60, startTime: 0, duration: 1 }]);
  const h = await scoreWindowFixture(t, { initialClip: await captureWindowScoreClip(source.context, source.clip),
    live: { context: source.context, mutationQueue: new LiveMutationQueue(), interaction: { target: {} } as never, track: source.track } });
  const old = await connectScoreWindow(h.bridge.url, h.configuration.instanceId); const initial = await old.call('state'); await h.bridge.ready;
  await old.call('live_enable', selected(initial));
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let held: Promise<void> | undefined;
  source.setWrite(notes => {
    source.clipData.notes = notes;
    held = withStorageTransaction(h.directory, async () => { entered.resolve(); await release.promise; });
    old.socket.terminate();
  });
  let next: Awaited<ReturnType<typeof connectScoreWindow>> | undefined;
  try {
    await old.call('edit', { ...selected(initial), edits: pitchEdit(firstNote(initial), 'D') });
    await entered.promise; await waitForScore(() => !h.state.snapshot().live?.linked);
    next = await connectScoreWindow(h.bridge.url, h.configuration.instanceId); const refreshed = next.call('state');
    release.resolve(); await held; await refreshed;
    await h.bridge.close();
    const saved = await readScoreLiveRecord(h.directory, h.session.id, initial.draft.id);
    assert.equal(saved!.pending, undefined); assert.equal(saved!.receipts.length, 1);
    assert.equal(saved!.receipts[0]!.status, 'applied'); assert.equal(saved!.receipts[0]!.eventRecorded, true);
    assert.equal(source.writes(), 1); assert.equal(source.clipData.notes[0]!.pitch, 62);
  } finally { release.resolve(); await held; next?.socket.terminate(); old.socket.terminate(); }
});

test('score socket bounds clipboard frames and preserves large ordinary responses', async t => {
  const h = await scoreWindowFixture(t), channel = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
  t.after(() => channel.socket.terminate());
  const initial = await channel.call('state'); await h.bridge.ready;
  const base = h.state.trustedOperate.bind(h.state);
  let text = 'x'.repeat(1024 * 1024 - 1024);
  const mock = t.mock.method(h.state, 'trustedOperate', (method: string, params: unknown, authority?: () => void) => method === 'clipboard_prepare'
    ? Promise.resolve({ ...h.state.snapshot(), clipboard: { text } }) : base(method, params, authority));
  const args = { ...selected(initial), noteIds: [firstNote(initial)], anchorNoteId: firstNote(initial) };
  const near = await channel.request('clipboard_prepare', args);
  assert.equal((near.result as unknown as { text: string }).text.length, text.length);
  text = 'x'.repeat(1024 * 1024);
  const oversized = await channel.request('clipboard_prepare', args);
  assert.ok(oversized.error);
  mock.mock.restore();
  for (const method of ['clipboard_inspect', 'clipboard_paste']) {
    const params = { ...selected(initial), target: { partId: 'P1', measureIndex: 0, offset: '0', voice: '1', staff: 1 }, text: '🎼'.repeat(261900) };
    const wire = Buffer.byteLength(JSON.stringify({ id: '999', instanceId: h.configuration.instanceId, method, params }));
    assert.ok(wire < 1024 * 1024 && wire > 1024 * 1024 - 2048);
    assert.ok((await channel.request(method, params)).error);
    assert.equal((await channel.call('state')).workspace.document.revision, initial.workspace.document.revision);
  }
  const large = { ...h.state.snapshot(), workspace: { ...h.state.snapshot().workspace, document: { ...h.state.snapshot().workspace.document, xml: 'x'.repeat(1024 * 1024 + 1) } } };
  const stateMock = t.mock.method(h.state, 'trustedOperate', (method: string, params: unknown, authority?: () => void) => method === 'state' ? Promise.resolve(large) : base(method, params, authority));
  assert.equal((await channel.call('state')).workspace.document.xml.length, 1024 * 1024 + 1);
  stateMock.mock.restore();
  assert.equal((await channel.call('state')).workspace.document.revision, initial.workspace.document.revision);
  const closed = once(channel.socket, 'close');
  channel.socket.send(JSON.stringify({ id: '9999', instanceId: h.configuration.instanceId, method: 'clipboard_paste', params: { ...selected(initial), text: '🎼'.repeat(262144), target: { partId: 'P1', measureIndex: 0, offset: '0', voice: '1', staff: 1 } } }));
  await closed;
  const reconnected = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
  t.after(() => reconnected.socket.terminate());
  assert.equal((await reconnected.call('state')).workspace.document.revision, initial.workspace.document.revision);
});

test('standalone MIDI HTTP export retains the same located score diagnostic and current revision', async t => {
  const h = await scoreWindowFixture(t);
  const xml = '<score-partwise><part-list><score-part id="P"><part-name>Flute</part-name></score-part></part-list><part id="P"><measure number="A"><sound fine="3.5"/></measure></part></score-partwise>';
  const state = await h.state.importFile('jump.musicxml', Buffer.from(xml));
  const url = new URL(h.bridge.url); url.pathname = '/export/midi';
  const response = await fetch(url, { method: 'POST', headers: { Origin: url.origin, 'Content-Type': 'application/json' }, body: JSON.stringify(selected(state)) });
  assert.equal(response.status, 400); assert.match(response.headers.get('content-type')!, /application\/json/);
  const body = await response.json() as { error: import('../../../src/i18n/ui-message.js').UiMessage; state: typeof state };
  assert.equal(formatUiMessage(body.error), 'Part Flute (P), measure A, beat offset 0: This Fine duration (3.5) is not yet supported. Export MusicXML to preserve it.');
  assert.equal(body.state.workspace.document.revision, state.workspace.document.revision);
  assert.deepEqual(h.state.snapshot(), state);
});
