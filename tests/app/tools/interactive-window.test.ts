import assert from 'node:assert/strict';
import test from 'node:test';
import { WebSocket } from 'ws';
import { interactiveWindowFixture } from './support/window-fixture.js';
import { createInteractiveWindowState } from '../../../src/app/tools/interactive-window-state.js';
import { listMidiArtifacts } from '../../../src/storage/midi-artifacts.js';
import { deleteSession } from '../../../src/storage/sessions.js';
import { parseCommandInput } from '../../../src/app/chat/chat-bridge-http.js';

async function connect(url: string, instanceId: string) {
  const endpoint = new URL(url); endpoint.pathname = '/channel'; endpoint.protocol = 'ws:';
  const socket = new WebSocket(endpoint, { origin: new URL(url).origin });
  const pending = new Map<string, { resolve(value: any): void; reject(reason: unknown): void }>();
  let id = 0;
  socket.on('message', bytes => { const message = JSON.parse(bytes.toString()); const call = pending.get(message.id); if (call) { pending.delete(message.id); message.error ? call.reject(new Error(message.error)) : call.resolve(message.result); } });
  await new Promise<void>((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  return { socket, call(method: string, params: unknown = {}) { const current = String(++id); return new Promise<any>((resolve, reject) => { pending.set(current, { resolve, reject }); socket.send(JSON.stringify({ id: current, instanceId, method, params })); }); } };
}

test('window state runs actual QuickJS, saves exact snapshots once, presets bind revision and reopening restores controls', async t => {
  const h = await interactiveWindowFixture(t);
  const first = await h.state.page();
  const result = await h.state.operate('run', {}) as { resultId: string };
  const parameters = { ...first.state.parameters, density: 0.5 };
  // Sample schema rejects unowned keys; use a copy of its actual defaults.
  await assert.rejects(h.state.operate('parameters', { parameters, seed: -1 }));
  await h.state.operate('parameters', { parameters: first.state.parameters, seed: 123 });
  assert.equal(h.state.snapshot().result?.seed, 0);
  const preset = await h.state.operate('savePreset', { name: 'Rhythm' }) as { id: string };
  const saved = await h.state.operate('save', { resultId: result.resultId }) as { artifactRef: string };
  assert.equal((await h.state.operate('save', { resultId: result.resultId }) as typeof saved).artifactRef, saved.artifactRef);
  assert.equal((await listMidiArtifacts(h.directory, h.session.id)).length, 2);
  const second = await createInteractiveWindowState({ ...h.options, changed() {} }); t.after(() => second.close());
  assert.equal(second.snapshot().seed, 0);
  await second.operate('applyPreset', { id: preset.id }); assert.equal(second.snapshot().seed, 123);
  await assert.rejects(second.operate('save', { resultId: result.resultId }));
  await second.operate('version', { id: first.versions.find(version => version.id !== h.tool.id)!.id });
  await assert.rejects(second.operate('applyPreset', { id: preset.id }));
  assert.equal(h.state.snapshot().tool.id, h.tool.id);
});

test('scoped bridge validates HTTP authorization, socket origin, unknown fields and closes resources on disconnect', async t => {
  const h = await interactiveWindowFixture(t);
  assert.equal((await fetch(h.bridge.url.replace(/token=.*/, 'token=wrong'))).status, 403);
  const response = await fetch(h.bridge.url); assert.equal(response.status, 200);
  const html = await response.text();
  const config = JSON.parse(html.match(/window\.__LIVE_SMITH_TOOL__=(.*?);window\.__LIVE_SMITH_BRIDGE__/s)![1]!);
  const sandbox = await fetch(config.sandboxUrl); assert.match(sandbox.headers.get('content-security-policy')!, /connect-src 'none'/);
  const wrong = new WebSocket(h.bridge.url.replace('/tool?', '/channel?').replace('http:', 'ws:'), { origin: 'https://foreign.example' });
  await new Promise<void>(resolve => wrong.once('error', () => resolve()));
  const channel = await connect(h.bridge.url, config.instanceId); await channel.call('state'); await h.bridge.ready;
  await assert.rejects(channel.call('run', { source: 'forged' }));
  await assert.rejects(channel.call('fetch', { url: 'file:///private' }));
  await channel.call('run'); const state = await channel.call('state');
  await assert.rejects(channel.call('save', { resultId: 'run_foreign' }));
  const saved = await channel.call('save', { resultId: state.state.result.resultId });
  assert.equal((await fetch(new URL(`/midi/${saved.artifactRef}?token=${config.token}`, h.bridge.url))).status, 200);
  channel.socket.close(); await h.bridge.closed;
  assert.equal((await listMidiArtifacts(h.directory, h.session.id)).length, 2);
  await assert.rejects(fetch(config.sandboxUrl));
});

test('Set change and Session deletion deny later window operations', async t => {
  const h = await interactiveWindowFixture(t); await h.state.operate('run', {}); h.invalidate();
  await assert.rejects(h.state.operate('save', { resultId: h.state.snapshot().result!.resultId }));
  const other = await interactiveWindowFixture(t); await deleteSession(other.directory, other.session.id);
  await assert.rejects(other.state.operate('run', {}));
});

test('tool open command accepts one exact saved version and rejects extra authority', () => {
  assert.deepEqual(parseCommandInput({ kind: 'open_tool', sessionId: 'session_1', toolArtifactId: 'tool_1' }), { kind: 'open_tool', sessionId: 'session_1', toolArtifactId: 'tool_1' });
  assert.throws(() => parseCommandInput({ kind: 'open_tool', sessionId: 'session_1', toolArtifactId: 'tool_1', profileId: 'secret' }));
});

test('late preview callbacks cannot republish after Stop and a sibling window remains independent', async t => {
  const h = await interactiveWindowFixture(t);
  let finish!: (value: import('../../../src/runtime/tool-algorithm-contract.js').ToolAlgorithmJson) => void, started!: () => void;
  const running = new Promise<void>(resolve => { started = resolve; });
  const state = await createInteractiveWindowState({ ...h.options, changed() {}, runner: { async run() { started(); return new Promise(resolve => { finish = resolve; }); } } });
  t.after(() => state.close());
  const preview = state.operate('run', {}); const rejected = assert.rejects(preview);
  await running;
  const stopped = state.operate('stop', {});
  finish({ durationBeats: 1, tracks: [{ name: 'Late', channel: 1, notes: [{ pitch: 60, startTime: 0, duration: 1, velocity: 80 }] }] });
  await stopped; await rejected;
  assert.equal(state.snapshot().result, undefined); assert.equal(state.snapshot().status, 'idle');
  await h.state.operate('run', {}); assert.equal(h.state.snapshot().status, 'ready');
});

test('unconfirmed save keeps its exact run identity and reopening requires explicit recovery', async t => {
  const { interceptStoredWrites } = await import('../../storage/support/sqlite-fault-test-helpers.js');
  const { StorageCommitOutcomeUnknownError } = await import('../../../src/storage/persistence.js');
  const { InteractiveSaveUnknownError } = await import('../../../src/app/tools/interactive-window-state.js');
  const h = await interactiveWindowFixture(t);
  const result = await h.state.operate('run', {}) as { resultId: string };
  let fired = false;
  const restore = interceptStoredWrites(t, { afterCommit(writes) { if (!fired && writes.some(write => write.key.includes('/runs/'))) { fired = true; throw new StorageCommitOutcomeUnknownError('Lost ack'); } } });
  await assert.rejects(h.state.operate('save', { resultId: result.resultId }), error => error instanceof InteractiveSaveUnknownError && error.runId === result.resultId); restore();
  assert.equal((await h.state.page()).unresolvedRunId, result.resultId);
  assert.equal((await listMidiArtifacts(h.directory, h.session.id)).length, 1);
  const reopened = await createInteractiveWindowState({ ...h.options, changed() {} }); t.after(() => reopened.close());
  assert.equal((await listMidiArtifacts(h.directory, h.session.id)).length, 1);
  assert.equal((await reopened.page()).runs[0]!.saved, false);
  const saved = await reopened.operate('recover', { runId: result.resultId }) as { runId: string };
  assert.equal(saved.runId, result.resultId); assert.equal((await listMidiArtifacts(h.directory, h.session.id)).length, 2);
});
