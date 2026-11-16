import { readLeafDraft as readScoreDraft } from '../../score/support/leaf-storage.js';
import { scoreEditFixture } from '../../live/support/score-edit.test-harness.js';
import { LiveMutationQueue } from '../../../src/app/live-mutation-queue.js';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { URL } from 'node:url';
import test, { type TestContext } from 'node:test';
import type { ExtensionContext } from '@ableton-extensions/sdk';
import { WebSocket } from 'ws';
import { publishGlobalSettingsChange } from '../../../src/app/chat/global-settings-events.js';
import { invalidateSessionState } from '../../../src/app/session/session-state-events.js';
import { initializeScoreWindows } from '../../../src/app/score/windows.js';
import type { LiveInteractionContext } from '../../../src/live/context.js';
import type { NativeChatHost, NativeChatWindow } from '../../../src/runtime/native-chat-window.js';
import { inspectScoreDocument } from '../../../src/score/document.js';
import { listScoreDrafts } from '../../../src/storage/score-drafts.js';
import { createSession, deleteSession, listSessions } from '../../../src/storage/sessions.js';
import { saveScoreArtifact } from '../../../src/storage/score-artifacts.js';
import { importScoreDocument } from '../../../src/score/document.js';
import { annotatedScore } from '../../score/support/musicxml.js';
import { projectKeyForContext } from '../../../src/app/context/session-context.js';
import { loadAgentSettings } from '../../../src/storage/settings.js';
import type { ScoreDocumentConfiguration, ScoreWindowSnapshot } from '../../../src/ui/score-state.js';
import { interceptStoredMutationSetup, interceptStoredWrites } from '../../storage/support/sqlite-fault-test-helpers.js';
import { connectScoreWindow, waitForScore } from './support/window-fixture.js';

type Client = Awaited<ReturnType<typeof connectScoreWindow>>;
type NativeInput = Parameters<NativeChatHost['open']>[0];

async function fixture(t: TestContext, options: { supported?: boolean; handshake?: boolean; pendingNativeStartup?: boolean; browserLaunch?: Promise<void>; live?: ReturnType<typeof scoreEditFixture> } = {}) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'score-windows-owner-')));
  const resources = ['__LIVE_SMITH_TOOL_I18N_SCRIPT__', '__LIVE_SMITH_TOOL_HOST_SCRIPT__', '__LIVE_SMITH_CHAT_STYLES__',
    '__LIVE_SMITH_SCORE_WINDOW_SCRIPT__', '__LIVE_SMITH_SCORE_STYLES__'];
  const descriptors = resources.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const key of resources) Object.defineProperty(globalThis, key, { configurable: true, value: '' });
  const context = { ...options.live?.context, environment: { storageDirectory: directory, tempDirectory: directory }, application: options.live?.application ?? { song: { handle: { id: 1n } } } } as unknown as ExtensionContext<'1.0.0'>;
  const interaction: LiveInteractionContext = { summary: 'Set selection', target: options.live ? { clip: options.live.clip, track: options.live.track } : {}, scope: { kind: 'selection', identity: 'set', label: 'Set' },
    presentation: { origin: 'arrangement-selection', objectKind: 'other', title: 'Set', details: [] } };
  const clients: Client[] = [], configurations: ScoreDocumentConfiguration[] = [], nativeInputs: NativeInput[] = [], browserUrls: string[] = [];
  const windows: { window: NativeChatWindow; physicalClose(): void; focuses: number }[] = [];
  let launchFailure: Error | undefined;
  async function connect(url: string) {
    const response = await fetch(url); assert.equal(response.status, 200);
    const html = await response.text();
    const configuration = JSON.parse(html.match(/window\.__LIVE_SMITH_SCORE__=(.*?);window\.__LIVE_SMITH_BRIDGE__/su)![1]!) as ScoreDocumentConfiguration;
    configurations.push(configuration);
    const client = await connectScoreWindow(url, configuration.instanceId); clients.push(client);
    await client.call('state'); return client;
  }
  const owner = initializeScoreWindows(context, { liveMutationQueue: new LiveMutationQueue(), nativeHost: { supported: options.supported ?? true, async open(input) {
    nativeInputs.push(input);
    if (launchFailure) { const error = launchFailure; launchFailure = undefined; throw error; }
    if (options.pendingNativeStartup) await new Promise<never>((_resolve, reject) => {
      if (!input.signal) { reject(new Error('Native startup has no cancellation signal')); return; }
      input.signal.addEventListener('abort', () => reject(input.signal!.reason), { once: true });
    });
    const client = options.handshake === false ? undefined : await connect(input.url);
    const closed = Promise.withResolvers<void>();
    const entry = { focuses: 0, physicalClose() { client?.socket.terminate(); closed.resolve(); },
      window: { close() { entry.physicalClose(); }, focus() { entry.focuses++; }, closed: closed.promise } };
    windows.push(entry); return entry.window;
  } }, async openBrowser(url) {
    browserUrls.push(url);
    if (launchFailure) { const error = launchFailure; launchFailure = undefined; throw error; }
    if (options.handshake !== false) await connect(url);
    await options.browserLaunch;
  } });
  t.after(async () => {
    for (const client of clients) client.socket.terminate();
    try { await owner.close(); }
    finally {
      for (const [key, previous] of descriptors) {
        if (previous) Object.defineProperty(globalThis, key, previous); else Reflect.deleteProperty(globalThis, key);
      }
      await rm(directory, { recursive: true, force: true });
    }
  });
  return { directory, context, interaction, owner, clients, configurations, nativeInputs, browserUrls, windows, connect,
    failNextLaunch(error = new Error('launch failed')) { launchFailure = error; } };
}

function selection(state: ScoreWindowSnapshot) { return { draftId: state.draft.id, expectedRevision: state.workspace.document.revision }; }
function edit(state: ScoreWindowSnapshot, step: 'C' | 'D' = 'C') {
  return { ...selection(state), edits: [{ type: 'set-pitch', noteId: inspectScoreDocument(state.workspace.document).notes[0]!.id, pitch: { step, octave: 4 } }] };
}

test('native score entry owns its route and draft, reuses its window, and receives language broadcasts', { timeout: 10_000 }, async t => {
  const h = await fixture(t);
  assert.equal(initializeScoreWindows(h.context), h.owner);
  await h.owner.open(h.interaction);
  assert.equal(h.nativeInputs.length, 1); assert.equal(h.browserUrls.length, 0);
  const input = h.nativeInputs[0]!;
  assert.equal(new URL(input.url).pathname, '/score'); assert.equal(input.role, 'score');
  assert.equal(input.prepareArtifact, undefined); assert.equal(input.authorizeArtifactClaim, undefined);
  assert.equal(h.configurations[0]!.native, true);
  const client = h.clients[0]!, initial = await client.call('state');
  assert.equal((await listSessions(h.directory)).length, 1);
  assert.equal((await listScoreDrafts(h.directory, initial.sessionId)).length, 1);
  const changed = await client.call('edit', edit(initial));
  assert.equal(changed.saveState, 'saved');
  assert.equal(inspectScoreDocument((await readScoreDraft(h.directory, initial.sessionId, initial.draft.id)).document).notes[0]!.midiPitch, 60);
  await h.owner.open(h.interaction);
  assert.equal(h.nativeInputs.length, 1); assert.equal(h.windows[0]!.focuses, 1);
  const { integrationConnections: _connections, ...settings } = await loadAgentSettings(h.directory);
  publishGlobalSettingsChange(h.directory, { ...settings, uiLanguage: 'zh-CN', commandId: 'language' });
  await waitForScore(() => client.messages.some(message => message.state?.uiLanguage === 'zh-CN'));
  assert.equal((await client.call('state')).uiLanguage, 'zh-CN');
  await h.owner.close();
  await waitForScore(() => client.socket.readyState === WebSocket.CLOSED);
});

test('an artifact opens its exact Session and version without creating an empty draft or replacing edited work', async t => {
  const h = await fixture(t); await h.owner.open(h.interaction);
  const first = await h.clients[0]!.call('state');
  const session = await createSession(h.directory, { title: 'Another chat', projectKey: projectKeyForContext(h.context), scope: h.interaction.scope });
  const artifact = await saveScoreArtifact(h.directory, session.id, { document: importScoreDocument(annotatedScore), label: 'Theme', source: { kind: 'editor' } });
  const selected = { sessionId: session.id, artifactId: artifact.id };
  await h.owner.open(h.interaction, selected);
  assert.equal(h.nativeInputs.length, 2); assert.equal(h.configurations[1]!.sessionId, session.id);
  const client = h.clients[1]!, initial = await client.call('state');
  assert.equal(initial.draft.published!.id, artifact.id); assert.equal((await listScoreDrafts(h.directory, session.id)).length, 1);
  const edited = await client.call('edit', { ...selection(initial), edits: [{ type: 'set-pitch', noteId: 'melody', pitch: { step: 'G', octave: 4 } }] });
  await h.owner.open(h.interaction, selected);
  const reopened = await client.call('state');
  assert.notEqual(reopened.draft.id, edited.draft.id); assert.equal(inspectScoreDocument(reopened.workspace.document).notes.find(note => note.id === 'melody')!.midiPitch, 64);
  assert.equal(inspectScoreDocument((await readScoreDraft(h.directory, session.id, edited.draft.id)).document).notes.find(note => note.id === 'melody')!.midiPitch, 67);
  assert.equal(h.windows[1]!.focuses, 1); assert.equal(h.nativeInputs.length, 2);
  assert.equal((await h.clients[0]!.call('state')).draft.id, first.draft.id);
  await assert.rejects(h.owner.open(h.interaction, { sessionId: first.sessionId, artifactId: artifact.id }));
  const foreign = await createSession(h.directory, { title: 'Other Set', projectKey: 'foreign-set', scope: h.interaction.scope });
  await assert.rejects(h.owner.open(h.interaction, { sessionId: foreign.id, artifactId: artifact.id }), /Session/);
});

test('unsupported native hosting falls back to a browser and a failed relaunch preserves the admitted owner', { timeout: 10_000 }, async t => {
  const h = await fixture(t, { supported: false });
  await h.owner.open(h.interaction);
  assert.equal(h.nativeInputs.length, 0); assert.equal(h.configurations[0]!.native, false);
  const client = h.clients[0]!, initial = await client.call('state');
  await client.call('edit', edit(initial));
  h.failNextLaunch(); await assert.rejects(h.owner.open(h.interaction), /launch failed/);
  assert.equal(client.socket.readyState, WebSocket.OPEN);
  assert.equal((await client.call('state')).workspace.canUndo, true);
  await h.owner.open(h.interaction);
  assert.equal(h.browserUrls.length, 3); assert.equal(new Set(h.browserUrls).size, 1);
  const reopened = await h.clients.at(-1)!.call('state');
  assert.equal(reopened.draft.id, initial.draft.id); assert.equal(reopened.workspace.canUndo, true);
});

test('a newly created owner is cleaned up after native launch failure', { timeout: 10_000 }, async t => {
  const h = await fixture(t);
  h.failNextLaunch(); await assert.rejects(h.owner.open(h.interaction), /launch failed/);
  const failedUrl = h.nativeInputs[0]!.url;
  await assert.rejects(fetch(failedUrl));
  await h.owner.open(h.interaction);
  assert.notEqual(h.nativeInputs[1]!.url, failedUrl);
  const state = await h.clients[0]!.call('state');
  assert.equal((await listScoreDrafts(h.directory, state.sessionId)).length, 1);
});

test('owner close drains an admitted score save before terminating its view', { timeout: 10_000 }, async t => {
  const h = await fixture(t); await h.owner.open(h.interaction);
  const client = h.clients[0]!, initial = await client.call('state');
  let closing: Promise<void> | undefined;
  const hook = interceptStoredMutationSetup(t, key => key.endsWith(`${initial.draft.id}.jsonl`), () => { closing = h.owner.close(); });
  const outcome = client.call('edit', edit(initial)).catch(() => undefined);
  try {
    await outcome; assert.equal(hook.fired(), true); await closing;
  } finally { hook.restore(); }
  const saved = await readScoreDraft(h.directory, initial.sessionId, initial.draft.id);
  assert.equal(saved.document.revision, 1); assert.equal(inspectScoreDocument(saved.document).notes[0]!.midiPitch, 60);
  await waitForScore(() => client.socket.readyState === WebSocket.CLOSED);
});

test('pending browser launch cancellation drains an already committed edit and permits reopening', { timeout: 10_000 }, async t => {
  const release = Promise.withResolvers<void>(), h = await fixture(t, { supported: false, browserLaunch: release.promise });
  const opening = h.owner.open(h.interaction).then(() => undefined, error => error as Error);
  await waitForScore(() => h.clients.length === 1);
  const client = h.clients[0]!, initial = await client.call('state');
  let closing: Promise<void | Error> | undefined;
  const hook = interceptStoredMutationSetup(t, key => key.endsWith(`${initial.draft.id}.jsonl`), () => {
    closing = h.owner.close().catch(error => error as Error); release.resolve();
  });
  try {
    const outcome = await client.request('edit', edit(initial)).catch(error => error as Error);
    assert.equal(hook.fired(), true); assert.ok(closing); assert.equal(await closing, undefined);
    assert.equal((await opening)?.name, 'AbortError');
    if (!(outcome instanceof Error)) {
      assert.equal(outcome.error, undefined); assert.equal(outcome.result!.saveState, 'saved');
      assert.equal(outcome.result!.workspace.document.revision, 1);
    } else assert.match(outcome.message, /socket closed/i);
    const saved = await readScoreDraft(h.directory, initial.sessionId, initial.draft.id);
    assert.equal(saved.document.revision, 1); assert.equal(inspectScoreDocument(saved.document).notes[0]!.midiPitch, 60);
    await waitForScore(() => client.socket.readyState === WebSocket.CLOSED);
    await assert.rejects(fetch(h.browserUrls[0]!));
    await h.owner.open(h.interaction);
    const resumed = await h.clients.at(-1)!.call('state');
    assert.equal(resumed.draft.id, initial.draft.id); assert.equal(resumed.workspace.document.revision, 1);
    assert.equal(inspectScoreDocument(resumed.workspace.document).notes[0]!.midiPitch, 60);
    const edited = await h.clients.at(-1)!.call('edit', edit(resumed, 'D'));
    assert.equal(edited.saveState, 'saved'); assert.equal(edited.workspace.document.revision, 2);
  } finally { hook.restore(); release.resolve(); await opening; }
});

test('a real save failure during pending launch close retains an editable owner for save and history retry', { timeout: 10_000 }, async t => {
  const release = Promise.withResolvers<void>(), h = await fixture(t, { supported: false, browserLaunch: release.promise });
  const opening = h.owner.open(h.interaction).then(() => undefined, error => error as Error);
  await waitForScore(() => h.clients.length === 1);
  const client = h.clients[0]!, initial = await client.call('state');
  let closing: Promise<void | Error> | undefined, failures = 0;
  const writes = interceptStoredWrites(t, { beforeWrite(write) {
    if (write.key.endsWith(`${initial.draft.id}.jsonl`)) { failures++; throw new Error('disk failure'); }
  } });
  const setup = interceptStoredMutationSetup(t, key => key.endsWith(`${initial.draft.id}.jsonl`), () => {
    closing = h.owner.close().catch(error => error as Error); release.resolve();
  });
  try {
    const rejected = await client.request('edit', edit(initial));
    assert.equal(setup.fired(), true); assert.ok(rejected.error); assert.ok(closing);
    assert.match(String(await closing), /disk failure/); assert.match(String(await opening), /disk failure/);
    assert.ok(failures >= 2); assert.equal(rejected.state!.workspace.document.revision, 1);
    assert.equal(rejected.state!.saveState, 'unsaved'); assert.equal(rejected.state!.workspace.canUndo, true);
    assert.equal((await readScoreDraft(h.directory, initial.sessionId, initial.draft.id)).document.revision, 0);
  } finally { setup.restore(); writes(); release.resolve(); await opening; }
  const retained = await client.call('state');
  const saved = await client.call('save', selection(retained)); assert.equal(saved.saveState, 'saved');
  assert.equal(inspectScoreDocument((await readScoreDraft(h.directory, initial.sessionId, initial.draft.id)).document).notes[0]!.midiPitch, 60);
  const edited = await client.call('edit', edit(saved, 'D')); assert.equal(edited.workspace.document.revision, 2);
  const undone = await client.call('history', { ...selection(edited), direction: 'undo' });
  assert.equal(undone.saveState, 'saved'); assert.equal(inspectScoreDocument(undone.workspace.document).notes[0]!.midiPitch, 60);
  await h.owner.close(); await waitForScore(() => client.socket.readyState === WebSocket.CLOSED);
});

test('dirty native owners retain their document and undo through failed close and launch, and session deletion terminates them', { timeout: 15_000 }, async t => {
  const h = await fixture(t); await h.owner.open(h.interaction);
  const first = h.clients[0]!, initial = await first.call('state');
  let failedWrites = 0;
  const restore = interceptStoredWrites(t, { beforeWrite(write) {
    if (write.key.endsWith(`${initial.draft.id}.jsonl`)) { failedWrites++; throw new Error('disk failure'); }
  } });
  try {
    const reply = await first.request('edit', edit(initial));
    assert.ok(reply.error); assert.equal(reply.state!.saveState, 'unsaved');
    h.windows[0]!.physicalClose();
    await waitForScore(() => failedWrites >= 2);
    await assert.rejects(h.owner.close(), /disk failure/);
    h.failNextLaunch(); await assert.rejects(h.owner.open(h.interaction), /launch failed/);
  } finally { restore(); }
  await h.owner.open(h.interaction);
  const client = h.clients.at(-1)!, reopened = await client.call('state');
  assert.equal(reopened.draft.id, initial.draft.id); assert.equal(reopened.saveState, 'unsaved');
  assert.equal(reopened.workspace.canUndo, true); assert.equal(inspectScoreDocument(reopened.workspace.document).notes[0]!.midiPitch, 60);
  const retried = await client.call('save', selection(reopened)); assert.equal(retried.saveState, 'saved');
  const undone = await client.call('history', { ...selection(retried), direction: 'undo' });
  assert.equal(inspectScoreDocument(undone.workspace.document).notes[0]!.kind, 'rest');
  const failAgain = interceptStoredWrites(t, { beforeWrite(write) { if (write.key.endsWith(`${initial.draft.id}.jsonl`)) throw new Error('disk failure'); } });
  try {
    const dirty = await client.request('edit', edit(undone, 'D')); assert.ok(dirty.error);
    const sequence = dirty.state!.sequence;
    invalidateSessionState(h.directory, { sessionId: initial.sessionId, source: Symbol('metadata') });
    await waitForScore(() => client.messages.some(message => (message.state?.sequence ?? 0) > sequence));
    const alive = await client.call('state');
    assert.equal(alive.saveState, 'unsaved'); assert.equal(alive.workspace.canUndo, true);
    assert.equal(inspectScoreDocument(alive.workspace.document).notes[0]!.midiPitch, 62);
    await deleteSession(h.directory, initial.sessionId);
    invalidateSessionState(h.directory, { sessionId: initial.sessionId, source: Symbol('deleted') });
    await waitForScore(() => client.socket.readyState === WebSocket.CLOSED);
    await h.owner.close();
  } finally { failAgain(); }
});

test('closing the owner interrupts startup before the first client state handshake', { timeout: 5_000 }, async t => {
  const h = await fixture(t, { supported: false, handshake: false });
  let expire: (() => void) | undefined;
  const set = globalThis.setTimeout;
  const timer = t.mock.method(globalThis, 'setTimeout', ((handler: () => void, delay?: number, ...args: unknown[]) => {
    if (delay === 30_000) { expire = handler; return set(() => {}, 60_000); }
    return set(handler, delay, ...args);
  }) as typeof setTimeout);
  const opening = h.owner.open(h.interaction).then(() => ({ opened: true }), error => ({ error }));
  try {
    await waitForScore(() => h.browserUrls.length === 1);
    const closing = h.owner.close();
    let limit: ReturnType<typeof setTimeout> | undefined;
    const interrupted = await Promise.race([closing.then(() => true), new Promise<false>(resolve => { limit = set(() => resolve(false), 250); })]);
    clearTimeout(limit);
    expire?.(); assert.ok('error' in await opening); await closing;
    assert.equal(interrupted, true, 'close must release an open waiting for the first state without its startup deadline');
  } finally { expire?.(); timer.mock.restore(); await opening; }
});

test('immediate native close and reopen waits for the old owner before opening a usable view', { timeout: 10_000 }, async t => {
  const h = await fixture(t); await h.owner.open(h.interaction);
  const previous = await h.clients[0]!.call('state');
  h.windows[0]!.physicalClose();
  await h.owner.open(h.interaction);
  assert.equal(h.nativeInputs.length, 2);
  const next = await h.clients.at(-1)!.call('state');
  assert.equal(next.draft.id, previous.draft.id); assert.equal(next.saveState, 'saved');
});

test('owner close cancels pending native startup through its host signal', { timeout: 5_000 }, async t => {
  const h = await fixture(t, { pendingNativeStartup: true });
  const opening = h.owner.open(h.interaction).then(() => ({ opened: true }), error => ({ error }));
  await waitForScore(() => h.nativeInputs.length === 1);
  const input = h.nativeInputs[0]!;
  await h.owner.close();
  assert.ok('error' in await opening);
  assert.ok(input.signal); assert.equal(input.signal.aborted, true);
  assert.equal(h.windows.length, 0);
  await assert.rejects(fetch(input.url));
});

test('actual MidiClip invocation imports directly, focuses its modified draft and shares the activation writer', async t => {
  const live = scoreEditFixture('take-lane', [{ pitch: 60, startTime: 0, duration: 1, probability: 0.5 }]);
  const h = await fixture(t, { live });
  await h.owner.open(h.interaction);
  const client = h.clients[0]!, initial = await client.call('state');
  assert.equal((await listScoreDrafts(h.directory, initial.sessionId)).length, 1);
  assert.equal(initial.live?.source?.location.kind, 'take-lane'); assert.equal(initial.live?.linked, false);
  await client.call('live_enable', selection(initial));
  const noteId = inspectScoreDocument(initial.workspace.document).notes.find(note => note.kind === 'pitched')!.id;
  const changed = await client.call('edit', { ...selection(initial), edits: [{ type: 'set-pitch', noteId, pitch: { step: 'D', octave: 4 } }] });
  await waitForScore(() => live.writes() === 1);
  await h.owner.open(h.interaction);
  const reused = await client.call('state'); assert.equal(reused.draft.id, changed.draft.id);
  assert.equal(reused.workspace.document.revision, changed.workspace.document.revision);
  assert.equal((await listScoreDrafts(h.directory, initial.sessionId)).length, 1); assert.equal(h.windows[0]!.focuses, 1);
});
