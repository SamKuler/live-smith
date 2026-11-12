import { deleteStoredSessionArtifacts } from "../../../src/storage/delete-artifacts.js";
import { invalidateSessionState } from "../../../src/app/session/session-state-events.js";
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, realpath, rm, symlink, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { URL } from 'node:url';
import type { ExtensionContext } from '@ableton-extensions/sdk';
import { WebSocket } from 'ws';
import { buildToolRunnerScript } from '../../../scripts/build-tool-runner.js';
import { initializeInteractiveWindows } from '../../../src/app/tools/interactive-windows.js';
import { projectKeyForContext } from '../../../src/app/context/session-context.js';
import { publishGlobalSettingsChange } from '../../../src/app/chat/global-settings-events.js';
import { sessionMutationFence } from '../../../src/app/session/session-fences.js';
import { sessionMutationFenceKey } from '../../../src/app/session/session-mutation-fence.js';
import type { NativeChatHost } from '../../../src/runtime/native-chat-window.js';
import { createSession } from '../../../src/storage/sessions.js';
import { saveToolArtifact, listToolRunReceipts } from '../../../src/storage/tool-artifacts.js';
import { listMidiArtifacts, readMidiArtifact } from '../../../src/storage/midi-artifacts.js';
import { loadAgentSettings } from '../../../src/storage/settings.js';

async function connect(url: string) {
  const html = await (await fetch(url)).text();
  const configuration = JSON.parse(html.match(/window\.__LIVE_SMITH_TOOL__=(.*?);window\.__LIVE_SMITH_BRIDGE__/u)![1]!);
  const endpoint = new URL(url); endpoint.pathname = '/channel'; endpoint.protocol = 'ws:';
  const socket = new WebSocket(endpoint, { origin: new URL(url).origin });
  const pending = new Map<string, { resolve(value: any): void; reject(error: Error): void }>();
  let id = 0;
  socket.on('message', bytes => {
    const message = JSON.parse(bytes.toString());
    const call = pending.get(message.id);
    if (call) { pending.delete(message.id); message.error ? call.reject(new Error(message.error)) : call.resolve(message.result); }
  });
  socket.on('close', () => { for (const call of pending.values()) call.reject(new Error('Window closed')); pending.clear(); });
  await new Promise<void>((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  return { socket, async call(method: string, params: unknown = {}) {
    const key = String(++id);
    return new Promise<any>((resolve, reject) => {
      pending.set(key, { resolve, reject });
      socket.send(JSON.stringify({ id: key, instanceId: configuration.instanceId, method, params }));
    });
  } };
}

test('native tool owner shares chat fences and closes on deletion while cancelling a queued save', { timeout: 15_000 }, async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'tool-owner-')));
  const alias = `${directory}-alias`;
  await symlink(directory, alias);
  t.after(async () => { await rm(alias); await rm(directory, { recursive: true, force: true }); });
  // Direct module execution supplies the same compile-time resources as the extension bundle.
  const resources = {
    __LIVE_SMITH_TOOL_RUNNER_SCRIPT__: await buildToolRunnerScript(true),
    __LIVE_SMITH_TOOL_SDK_SCRIPT__: '', __LIVE_SMITH_TOOL_WINDOW_SCRIPT__: '',
    __LIVE_SMITH_CHAT_STYLES__: '', __LIVE_SMITH_TOOL_STYLES__: '', __LIVE_SMITH_TOOL_AUTHOR_STYLES__: '',
    __LIVE_SMITH_TOOL_I18N_SCRIPT__: '', __LIVE_SMITH_TOOL_HOST_SCRIPT__: '',
  };
  for (const [key, value] of Object.entries(resources)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => { if (previous) Object.defineProperty(globalThis, key, previous); else Reflect.deleteProperty(globalThis, key); });
  }
  const context = { environment: { storageDirectory: alias, tempDirectory: directory }, application: { song: { handle: { id: 1n } } } } as unknown as ExtensionContext<'1.0.0'>;
  const session = await createSession(directory, { title: 'Alias owner', projectKey: projectKeyForContext(context), scope: { kind: 'selection', identity: 'set', label: 'Set' } });
  const tool = await saveToolArtifact(directory, session.id, { definition: {
    name: 'Notes', description: 'One note', html: '<button>Run</button>', inputKind: 'none', defaults: {}, parametersSchema: { type: 'object' },
    source: 'function generate(){return {durationBeats:1,tracks:[{name:"Piano",channel:1,notes:[{pitch:60,startTime:0,duration:1,velocity:90}]}]};}',
  }, actor: { kind: 'model', profileId: 'profile', model: 'model' } });
  let client: Awaited<ReturnType<typeof connect>> | undefined;
  let nativeInput: Parameters<NativeChatHost['open']>[0] | undefined;
  const closed = Promise.withResolvers<void>();
  const owner = initializeInteractiveWindows(context, { nativeHost: { supported: true, async open(input) {
    nativeInput = input;
    client = await connect(input.url);
    await client.call('state');
    return { close: () => { client!.socket.terminate(); closed.resolve(); }, closed: closed.promise };
  } } });
  t.after(() => owner.close());
  await owner.open(session.id, tool.id);
  const preview = await client!.call('run');
  const key = sessionMutationFenceKey(directory, session.id);
  const release = Promise.withResolvers<void>();
  const holder = sessionMutationFence.run(key, () => release.promise);
  const admitted = Promise.withResolvers<void>();
  const run = sessionMutationFence.run;
  const hook = t.mock.method(sessionMutationFence, 'run', function(this: typeof sessionMutationFence, ...args: Parameters<typeof run>) {
    const result = Reflect.apply(run, this, args);
    admitted.resolve();
    return result;
  });
  const outcome = client!.call('save', { resultId: preview.resultId }).then(value => ({ value }), error => ({ error }));
  try {
    await admitted.promise;
    assert.equal(sessionMutationFence.queuedOrActiveCount(key), 2);
    await client!.call('stop');
    assert.ok('error' in await outcome);
    assert.equal(sessionMutationFence.queuedOrActiveCount(key), 1);
    assert.deepEqual(await listToolRunReceipts(directory, session.id), []);
    assert.deepEqual(await listMidiArtifacts(directory, session.id), []);
  } finally { hook.mock.restore(); release.resolve(); await holder; }
  const { integrationConnections: _connections, ...settings } = await loadAgentSettings(directory);
  publishGlobalSettingsChange(directory, { ...settings, uiLanguage: 'zh-CN', commandId: 'language' });
  assert.equal((await client!.call('state')).uiLanguage, 'zh-CN');
  const next = await client!.call('run');
  const saved = await client!.call('save', { resultId: next.resultId });
  const signal = new AbortController().signal;
  const binding = { sessionId: session.id, artifact: { kind: 'midi' as const, id: saved.artifactRef } };
  await nativeInput!.authorizeArtifactClaim!(binding, signal);
  const prepareArtifact = nativeInput!.prepareArtifact; assert.ok(prepareArtifact);
  const exported = await prepareArtifact(binding, signal);
  try { assert.deepEqual(new Uint8Array(await readFile(exported.filePath)), (await readMidiArtifact(directory, session.id, saved.artifactRef)).bytes); }
  finally { await exported.discard(); }
  const unsaved = await client!.call('run');
  const disconnected = new Promise<void>(resolve => client!.socket.once('close', resolve));
  const deleting = Promise.withResolvers<void>(), proceed = Promise.withResolvers<void>();
  const deletion = sessionMutationFence.run(key, async () => {
    deleting.resolve(); await proceed.promise;
    await deleteStoredSessionArtifacts(directory, session.id, { artifact: { kind: 'tool', id: tool.id }, scope: 'group' }, () => {});
    invalidateSessionState(directory, { sessionId: session.id, source: Symbol('deleted') });
    await disconnected;
    await owner.close();
    assert.equal(sessionMutationFence.queuedOrActiveCount(key), 1);
  });
  await deleting.promise;
  const queued = Promise.withResolvers<void>();
  const queueHook = t.mock.method(sessionMutationFence, 'run', function(this: typeof sessionMutationFence, ...args: Parameters<typeof run>) {
    const result = Reflect.apply(run, this, args); queued.resolve(); return result;
  });
  const lateSave = client!.call('save', { resultId: unsaved.resultId }).then(value => ({ value }), error => ({ error }));
  try {
    await queued.promise; proceed.resolve(); await deletion;
    assert.ok('error' in await lateSave);
  } finally { queueHook.mock.restore(); proceed.resolve(); }
  assert.equal(client!.socket.readyState, WebSocket.CLOSED);
  assert.equal((await listMidiArtifacts(directory, session.id)).some(artifact => artifact.id === saved.artifactRef), true);
});
