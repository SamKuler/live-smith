import { saveMidiArtifact, readMidiArtifact } from "../../../src/storage/midi-artifacts.js";
import { parseStandardMidi } from "../../../src/attachments/midi.js";
import { createHostAbortController } from "../../../src/runtime/host.js";
import { midiBytes, meta, endTrack, noteTrack } from "../../attachments/support/midi-test-helpers.js";
import { deleteStoredSessionArtifacts } from "../../../src/storage/delete-artifacts.js";
import { listToolRunReceipts } from "../../../src/storage/tool-artifacts.js";
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { WebSocket } from 'ws';
import { interactiveWindowFixture } from './support/window-fixture.js';
import { createInteractiveWindowState } from '../../../src/app/tools/interactive-window-state.js';
import { listMidiArtifacts } from '../../../src/storage/midi-artifacts.js';
import { deleteSession, restoreSession, setSessionArchived } from '../../../src/storage/sessions.js';
import { listToolPresets, readToolPreset } from '../../../src/storage/tool-artifacts.js';
import { withStorageTransaction } from '../../../src/storage/persistence.js';
import { parseCommandInput } from '../../../src/app/chat/chat-bridge-http.js';
import { ToolAlgorithmError } from '../../../src/runtime/tool-algorithm-contract.js';

async function connect(url: string, instanceId: string) {
  const endpoint = new URL(url); endpoint.pathname = '/channel'; endpoint.protocol = 'ws:';
  const socket = new WebSocket(endpoint, { origin: new URL(url).origin });
  const pending = new Map<string, { resolve(value: any): void; reject(reason: unknown): void }>();
  let id = 0;
  socket.on('message', bytes => { const message = JSON.parse(bytes.toString()); const call = pending.get(message.id); if (call) { pending.delete(message.id); message.error ? call.reject(new Error(message.error)) : call.resolve(message.result); } });
  await new Promise<void>((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  return { socket, call(method: string, params: unknown = {}) { const current = String(++id); return new Promise<any>((resolve, reject) => { pending.set(current, { resolve, reject }); socket.send(JSON.stringify({ id: current, instanceId, method, params })); }); } };
}

test('tool socket sends a safe algorithm failure and keeps the window available for retry', async t => {
  const h = await interactiveWindowFixture(t);
  const runtime = h.options.runner;
  const run = runtime.run.bind(runtime);
  const privateDetail = '/private/user/midi-input token=secret';
  let attempt = 0;
  t.mock.method(runtime, 'run', (request: Parameters<typeof run>[0]) => {
    switch (++attempt) {
      case 1: throw new ToolAlgorithmError('algorithm_error', privateDetail);
      case 2: throw Object.assign(new Error(privateDetail), { code: 'algorithm_error' });
      default: return run(request);
    }
  });
  const html = await (await fetch(h.bridge.url)).text();
  const config = JSON.parse(html.match(/window\.__LIVE_SMITH_TOOL__=(.*?);window\.__LIVE_SMITH_BRIDGE__/s)![1]!);
  const channel = await connect(h.bridge.url, config.instanceId);
  t.after(() => channel.socket.close());
  await channel.call('state');

  const known = await channel.call('run').catch(error => error);
  assert.match(known.message, /algorithm failed/i);
  assert.equal(h.state.snapshot().status, 'error');
  assert.equal(h.state.snapshot().error, known.message);
  assert.equal(h.state.snapshot().result, undefined);
  assert.doesNotMatch(known.message, /private|secret/);

  const unknown = await channel.call('run').catch(error => error);
  assert.match(unknown.message, /refresh the tool/i);
  assert.doesNotMatch(JSON.stringify([unknown.message, h.state.snapshot()]), /private\/user|token=secret/);

  const preview = await channel.call('run');
  assert.ok(preview.output.tracks[0].notes.length > 0);
  assert.equal(h.state.snapshot().status, 'ready');
  assert.equal(h.state.snapshot().error, undefined);
});

test('window state runs actual QuickJS, saves exact snapshots once, presets bind revision and reopening restores controls', async t => {
  const h = await interactiveWindowFixture(t);
  const first = await h.state.page();
  const result = await h.state.operate('run', {}) as { resultId: string };
  const parameters = { ...first.state.parameters, density: 0.5 };
  // Sample schema rejects unowned keys; use a copy of its actual defaults.
  await assert.rejects(h.state.operate('parameters', { parameters, seed: -1 }));
  await h.state.operate('parameters', { parameters: first.state.parameters, seed: 123 });
  assert.equal(h.state.snapshot().result?.seed, 0);
  const preset = await h.state.operate('savePreset', { toolArtifactId: h.tool.id, name: 'Rhythm' }) as { id: string };
  const saved = await h.state.operate('save', { resultId: result.resultId }) as { artifactRef: string };
  assert.equal((await h.state.operate('save', { resultId: result.resultId }) as typeof saved).artifactRef, saved.artifactRef);
  assert.equal((await listMidiArtifacts(h.directory, h.session.id)).length, 2);
  const second = await createInteractiveWindowState({ ...h.options, changed() {} }); t.after(() => second.close());
  assert.equal(second.snapshot().seed, 0);
  await second.operate('applyPreset', { id: preset.id }); assert.equal(second.snapshot().seed, 123);
  await assert.rejects(second.operate('save', { resultId: result.resultId }));
  const nextId = first.versions.find(version => version.id !== h.tool.id)!.id;
  await second.operate('version', { id: nextId });
  await assert.rejects(second.operate('applyPreset', { id: preset.id }));
  await assert.rejects(second.operate('savePreset', { toolArtifactId: h.tool.id, name: 'Old page' }), /Tool source changed/);
  await assert.rejects(second.operate('savePreset', { toolArtifactId: nextId, id: preset.id, name: 'Other version' }));
  await assert.rejects(second.operate('removePreset', { toolArtifactId: h.tool.id, id: preset.id }), /Tool source changed/);
  assert.deepEqual(await listToolPresets(h.directory, h.session.id, nextId), []);
  assert.equal((await readToolPreset(h.directory, h.session.id, h.tool.id, preset.id)).name, 'Rhythm');
  assert.equal(h.state.snapshot().tool.id, h.tool.id);
});

for (const change of ['Set', 'window close'] as const) {
  test(`preset mutation rechecks ${change} after SQLite setup and before changing the record`, async t => {
    const h = await interactiveWindowFixture(t);
    const toolArtifactId = h.tool.id;
    const preset = await h.state.operate('savePreset', { toolArtifactId, name: 'Original' }) as { id: string };
    const original = await readToolPreset(h.directory, h.session.id, toolArtifactId, preset.id);
    const prepare = DatabaseSync.prototype.prepare;
    let invalidated = false;
    let closed: Promise<void> | undefined;
    const hook = t.mock.method(DatabaseSync.prototype, 'prepare', function (this: DatabaseSync, sql: string) {
      if (!invalidated && sql.startsWith('SELECT media_object FROM entries WHERE path=?')) {
        invalidated = true;
        if (change === 'Set') h.invalidate(); else closed = h.state.close();
      }
      return prepare.call(this, sql);
    });
    try {
      const operation = change === 'Set'
        ? h.state.operate('savePreset', { toolArtifactId, id: preset.id, name: 'Changed' })
        : h.state.operate('removePreset', { toolArtifactId, id: preset.id });
      await assert.rejects(operation);
      assert.equal(invalidated, true);
      await closed;
    } finally { hook.mock.restore(); }
    assert.deepEqual(await readToolPreset(h.directory, h.session.id, toolArtifactId, preset.id), original);
  });
}

test('switching versions invalidates an update waiting behind storage work', async t => {
  const h = await interactiveWindowFixture(t);
  let onAuthorityCheck = () => {};
  const state = await createInteractiveWindowState({ ...h.options, changed() {}, assertLiveSetCurrent: () => onAuthorityCheck() });
  t.after(() => state.close());
  const toolArtifactId = h.tool.id;
  const nextId = (await state.page()).versions.find(item => item.id !== toolArtifactId)!.id;
  const preset = await state.operate('savePreset', { toolArtifactId, name: 'Original' }) as { id: string };
  const held = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const owner = withStorageTransaction(h.directory, async () => { held.resolve(); await release.promise; });
  await held.promise;
  let checked = 0;
  const admitted = Promise.withResolvers<void>();
  onAuthorityCheck = () => { if (++checked === 2) admitted.resolve(); };
  const rejected = assert.rejects(state.operate('savePreset', { toolArtifactId, id: preset.id, name: 'Late edit' }));
  const changing = Promise.withResolvers<void>();
  let switched: Promise<unknown> | undefined;
  try {
    await admitted.promise;
    checked = 0;
    onAuthorityCheck = () => { if (++checked === 3) changing.resolve(); };
    switched = state.operate('version', { id: nextId });
    // The third check belongs to the transition after it has invalidated the old source.
    await changing.promise;
  } finally { release.resolve(); await owner; }
  await rejected;
  await switched;
  assert.equal(state.snapshot().tool.id, nextId);
  assert.equal((await readToolPreset(h.directory, h.session.id, toolArtifactId, preset.id)).name, 'Original');
});

test('a preset update admitted before Session reassignment cannot mutate its new Set', async t => {
  const h = await interactiveWindowFixture(t);
  let onAuthorityCheck = () => {};
  const state = await createInteractiveWindowState({ ...h.options, changed() {}, assertLiveSetCurrent: () => onAuthorityCheck() });
  t.after(() => state.close());
  const toolArtifactId = h.tool.id;
  const preset = await state.operate('savePreset', { toolArtifactId, name: 'Original' }) as { id: string };
  const held = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const owner = withStorageTransaction(h.directory, async () => { held.resolve(); await release.promise; });
  await held.promise;
  const reassigned = restoreSession(h.directory, h.session.id, { projectKey: 'other-set', scope: h.session.scope });
  let checked = 0;
  const admitted = Promise.withResolvers<void>();
  onAuthorityCheck = () => { if (++checked === 2) admitted.resolve(); };
  const rejected = assert.rejects(state.operate('savePreset', { toolArtifactId, id: preset.id, name: 'Late edit' }), /owning Session/);
  try { await admitted.promise; }
  finally { release.resolve(); await owner; }
  await reassigned;
  await rejected;
  assert.equal((await readToolPreset(h.directory, h.session.id, toolArtifactId, preset.id)).name, 'Original');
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

test('deleting saved MIDI clears its tool result and recovery action while a new run can save again', async t => {
  const h = await interactiveWindowFixture(t);
  const result = await h.state.operate('run', {}) as { resultId: string };
  const saved = await h.state.operate('save', { resultId: result.resultId }) as { artifactRef: string; runId: string };
  await deleteStoredSessionArtifacts(h.directory, h.session.id, { artifact: { kind: 'midi', id: saved.artifactRef }, scope: 'version' }, () => {});
  assert.equal(await h.state.reconcileArtifacts(), true);
  assert.equal(h.state.snapshot().status, 'idle');
  assert.equal(h.state.snapshot().result, undefined);
  assert.deepEqual((await h.state.page()).runs, []);
  assert.equal((await listToolRunReceipts(h.directory, h.session.id)).some(run => run.id === saved.runId), true);
  await assert.rejects(h.state.operate('recover', { runId: saved.runId }));
  const next = await h.state.operate('run', {}) as { resultId: string };
  const nextSaved = await h.state.operate('save', { resultId: next.resultId }) as { artifactRef: string };
  assert.notEqual(nextSaved.artifactRef, saved.artifactRef);
});

test('deleting the current tool revokes its instance and preserves its saved MIDI', async t => {
  const h = await interactiveWindowFixture(t);
  const result = await h.state.operate('run', {}) as { resultId: string };
  const saved = await h.state.operate('save', { resultId: result.resultId }) as { artifactRef: string };
  await deleteStoredSessionArtifacts(h.directory, h.session.id, { artifact: { kind: 'tool', id: h.tool.id }, scope: 'version' }, () => {});
  assert.equal(await h.state.reconcileArtifacts(), false);
  await assert.rejects(h.state.operate('run', {}));
  assert.equal((await listMidiArtifacts(h.directory, h.session.id)).some(artifact => artifact.id === saved.artifactRef), true);
});

test('deletion clears the current MIDI input before a concurrent Stop finishes cancelling its preview', async t => {
  const h = await interactiveWindowFixture(t, 'transform');
  const started = Promise.withResolvers<void>(), aborted = Promise.withResolvers<void>();
  const output = Promise.withResolvers<import('../../../src/runtime/tool-algorithm-contract.js').ToolAlgorithmJson>();
  const state = await createInteractiveWindowState({ ...h.options, changed() {}, runner: {
    run({ signal }) {
      assert.ok(signal);
      signal.addEventListener('abort', () => aborted.resolve(), { once: true });
      started.resolve();
      return output.promise;
    },
  } });
  t.after(() => state.close());
  const midi = (await listMidiArtifacts(h.directory, h.session.id))[0]!;
  await state.operate('input', { id: midi.id });
  await state.reconcileArtifacts();
  const running = state.operate('run', {});
  const rejected = assert.rejects(running);
  await started.promise;
  await deleteStoredSessionArtifacts(h.directory, h.session.id, { artifact: { kind: 'midi', id: midi.id }, scope: 'version' }, () => {});
  const reconciliation = state.reconcileArtifacts();
  try {
    await aborted.promise;
    assert.equal(state.snapshot().input, null);
    const stopping = state.operate('stop', {});
    output.resolve({ durationBeats: 1, tracks: [{ name: 'Piano', channel: 1, notes: [{ pitch: 60, startTime: 0, duration: 1, velocity: 80 }] }] });
    await stopping;
    assert.equal(await reconciliation, true);
    await rejected;
    assert.equal(state.snapshot().input, null);
    assert.equal(state.snapshot().result, undefined);
  } finally {
    output.resolve({ durationBeats: 1, tracks: [{ name: 'Piano', channel: 1, notes: [{ pitch: 60, startTime: 0, duration: 1, velocity: 80 }] }] });
    await Promise.allSettled([reconciliation, rejected]);
  }
});


test('tool input exposes source timing before Run and HTTP export retains the conductor map exactly', async t => {
  const h = await interactiveWindowFixture(t, 'transform');
  t.mock.method(h.options.runner, 'run', async (request: Parameters<typeof h.options.runner.run>[0]) => request.input);
  const bytes = midiBytes({ division: 1000, tracks: [[...meta(0, 0x51, [7, 161, 33]), ...meta(0, 0x58, [7, 3, 24, 8]),
    ...meta(1000, 0x58, [3, 2, 24, 8]), ...endTrack(2000)], noteTrack({ startTicks: 1, durationTicks: 1 })] });
  const source = await saveMidiArtifact(h.directory, h.session.id, { source: { kind: 'model', profileId: 'p', model: 'm' }, serverId: 'host', toolName: 'source', label: 'Map', bytes, signal: createHostAbortController().signal });
  await h.state.operate('input', { id: source.id });
  const inputTiming = { version: 1, ticksPerQuarterNote: 1000, globalEvents: [
    { type: 'tempo', tick: 0, microsecondsPerQuarterNote: 500001 },
    { type: 'time_signature', tick: 0, numerator: 7, denominatorPower: 3, clocksPerMetronomeClick: 24, thirtySecondNotesPerQuarter: 8 },
    { type: 'time_signature', tick: 1000, numerator: 3, denominatorPower: 2, clocksPerMetronomeClick: 24, thirtySecondNotesPerQuarter: 8 },
  ] };
  assert.equal(h.state.snapshot().result, undefined);
  assert.deepEqual(h.state.snapshot().input?.midiFile, inputTiming);
  await h.state.operate('stop', {});
  assert.deepEqual(h.state.snapshot().input?.midiFile, inputTiming);
  const preview = await h.state.operate('run', {}) as { resultId: string };
  const saved = await h.state.operate('save', { resultId: preview.resultId }) as { artifactRef: string };
  const url = new URL(h.bridge.url); url.pathname = `/midi/${saved.artifactRef}`;
  const response = await fetch(url); assert.equal(response.status, 200);
  const exported = new Uint8Array(await response.arrayBuffer());
  assert.deepEqual(exported, (await readMidiArtifact(h.directory, h.session.id, saved.artifactRef)).bytes);
  const parsed = parseStandardMidi(exported);
  assert.equal(parsed.ticksPerQuarterNote, 1000);
  assert.deepEqual(parsed.tracks[0]!.events, parseStandardMidi(bytes).tracks[0]!.events);
  const reopened = await createInteractiveWindowState({ ...h.options, changed() {} });
  t.after(() => reopened.close());
  assert.equal(reopened.snapshot().result, undefined);
  assert.deepEqual(reopened.snapshot().input?.midiFile, inputTiming);
});

test('saving and recovering publish catalog invalidation for every Session consumer', async t => {
  const { subscribeSessionStateInvalidations } = await import('../../../src/app/session/session-state-events.js');
  const h = await interactiveWindowFixture(t);
  const changes: string[] = [];
  const unsubscribe = subscribeSessionStateInvalidations(h.directory, change => changes.push(change.sessionId));
  t.after(async () => unsubscribe());
  const run = await h.state.operate('run', {}) as { resultId: string };
  await h.state.operate('save', { resultId: run.resultId });
  assert.deepEqual(changes, [h.session.id]);
  const other = await createInteractiveWindowState({ ...h.options, changed() {} }); t.after(() => other.close());
  await other.operate('recover', { runId: run.resultId });
  assert.deepEqual(changes, [h.session.id, h.session.id]);
  assert.equal((await listMidiArtifacts(h.directory, h.session.id)).length, 2);
});

for (const resolution of [480, 1920]) test(`consumed transformer example runs and saves one-tick notes at ${resolution} PPQN`, async t => {
  const h = await interactiveWindowFixture(t, 'transform');
  const source = await saveMidiArtifact(h.directory, h.session.id, {
    source: { kind: 'model', profileId: 'fixture', model: 'fixture' }, serverId: 'host', toolName: 'fixture', label: 'One tick',
    signal: createHostAbortController().signal, bytes: midiBytes({ division: resolution, tracks: [noteTrack({ startTicks: 1, durationTicks: 1 })] }),
  });
  await h.state.operate('parameters', { parameters: { ...h.state.snapshot().parameters, humanize: 0 }, seed: 0 });
  await h.state.operate('input', { id: source.id });
  const preview = await h.state.operate('run', {}) as import('../../../src/app/tools/interactive-instance.js').InteractivePreviewResult;
  const note = preview.output.tracks[0]!.notes[0]!;
  assert.equal(note.startTime, 1 / resolution);
  assert.equal(note.duration, 1 / resolution);
  assert.equal(preview.output.durationBeats, 2 / resolution);
  const saved = await h.state.operate('save', { resultId: preview.resultId }) as { artifactRef: string };
  const midi = await readMidiArtifact(h.directory, h.session.id, saved.artifactRef);
  assert.equal(midi.parsed.ticksPerQuarterNote, resolution);
  const notes = parseStandardMidi(midi.bytes).tracks.flatMap(track => track.notes);
  assert.deepEqual(notes.map(note => [note.startTick, note.durationTicks]), [[1, 1]]);
  const recovered = await h.state.operate('recover', { runId: preview.resultId }) as { artifactRef: string };
  assert.equal(recovered.artifactRef, saved.artifactRef);
  assert.deepEqual((await readMidiArtifact(h.directory, h.session.id, recovered.artifactRef)).bytes, midi.bytes);
});

test('persistent score bridge retains authenticated recovery after failed close and exports offline after a Set change', async t => {
  const { inspectScoreDocument } = await import('../../../src/score/document.js');
  const { readScoreDraft } = await import('../../../src/storage/score-drafts.js');
  const { interceptStoredWrites } = await import('../../storage/support/sqlite-fault-test-helpers.js');
  const h = await interactiveWindowFixture(t, 'transform');
  const page = await h.state.page(); await h.state.operate('input', { id: page.inputs[0]!.id });
  const config = JSON.parse((await (await fetch(h.bridge.url)).text()).match(/window\.__LIVE_SMITH_TOOL__=(.*?);window\.__LIVE_SMITH_BRIDGE__/s)![1]!);
  let channel = await connect(h.bridge.url, config.instanceId); await channel.call('state');
  const scope = { generation: 1, toolArtifactId: h.tool.id };
  await channel.call('scoreFrame', scope);
  const call = (method: string, params: unknown) => channel.call('score', { scope, method, params });
  const first = await call('scoreOpen', { source: { kind: 'midi-input', artifactRef: page.inputs[0]!.id } });
  const noteId = inspectScoreDocument(first.workspace.document).notes.find(note => note.kind === 'pitched')!.id;
  const restore = interceptStoredWrites(t, { beforeWrite({ key }) { if (key.includes('/drafts/')) throw new Error('Storage unavailable'); } });
  try {
    await assert.rejects(call('scoreEdit', { editorId: first.editorId, draftId: first.draftId, expectedRevision: 0, edits: [{ type: 'set-pitch', noteId, pitch: { step: 'E', octave: 4 } }] }));
    await assert.rejects(h.bridge.close());
    assert.equal(channel.socket.readyState, WebSocket.OPEN);
  } finally { restore(); }
  await new Promise<void>(resolve => { channel.socket.once('close', resolve); channel.socket.close(); });
  h.invalidate();
  assert.equal((await fetch(h.bridge.url)).status, 200);
  channel = await connect(h.bridge.url, config.instanceId);
  assert.equal((await channel.call('state')).toolAvailable, false);
  await channel.call('scoreFrame', scope);
  const reopened = await call('scoreOpen', { source: { kind: 'score-draft', draftId: first.draftId } });
  assert.equal(reopened.workspace.document.revision, 1); assert.equal(reopened.saveState, 'unsaved');
  const selected = { editorId: reopened.editorId, draftId: reopened.draftId, expectedRevision: 1 };
  const url = new URL(h.bridge.url); url.pathname = '/export/midi';
  const exported = await fetch(url, { method: 'POST', headers: { Origin: url.origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ scope, params: selected }) });
  assert.equal(exported.status, 200); assert.ok((await exported.arrayBuffer()).byteLength);
  url.pathname = '/export/state';
  const notation = await fetch(url, { method: 'POST', headers: { Origin: url.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ scope, params: { ...selected, pitchView: 'concert' } }) });
  assert.equal(notation.status, 200);
  const projection = await notation.json() as typeof reopened;
  assert.equal(projection.workspace.document.pitchView, 'concert');
  assert.equal(inspectScoreDocument(projection.workspace.document).notes.find(note => note.id === noteId)!.midiPitch, 64);
  await call('scoreSave', selected);
  await h.bridge.close();
  assert.equal((await readScoreDraft(h.directory, h.session.id, first.draftId)).summary.revision, 1);
});

test('tool notation HTTP cancellation ends the host read while its paired edit remains queued', async t => {
  const { inspectScoreDocument } = await import('../../../src/score/document.js');
  const h = await interactiveWindowFixture(t, 'transform');
  const page = await h.state.page(); await h.state.operate('input', { id: page.inputs[0]!.id });
  const config = JSON.parse((await (await fetch(h.bridge.url)).text()).match(/window\.__LIVE_SMITH_TOOL__=(.*?);window\.__LIVE_SMITH_BRIDGE__/s)![1]!);
  const channel = await connect(h.bridge.url, config.instanceId); t.after(() => channel.socket.terminate());
  await channel.call('state');
  const scope = { generation: 1, toolArtifactId: h.tool.id }; await channel.call('scoreFrame', scope);
  const call = (method: string, params: unknown) => channel.call('score', { scope, method, params });
  const first = await call('scoreOpen', { source: { kind: 'midi-input', artifactRef: page.inputs[0]!.id } });
  const expectedRevision = first.workspace.document.revision;
  const selected = { editorId: first.editorId, draftId: first.draftId, expectedRevision };
  const url = new URL(h.bridge.url); url.pathname = '/export/state';
  const post = (params: unknown, signal?: AbortSignal) => fetch(url, { method: 'POST', headers: { Origin: url.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ scope, params }), ...(signal ? { signal } : {}) });
  assert.equal((await post({ ...selected, editorId: 'foreign-editor' })).status, 400);
  assert.equal((await post({ ...selected, expectedRevision: expectedRevision + 1 })).status, 400);
  await setSessionArchived(h.directory, h.session.id, true);
  try { assert.equal((await post(selected)).status, 400); }
  finally { await setSessionArchived(h.directory, h.session.id, false); }

  const entered = Promise.withResolvers<void>(), settled = Promise.withResolvers<unknown>();
  const exportState = h.state.scores.exportState.bind(h.state.scores);
  const hook = t.mock.method(h.state.scores, 'exportState', async (...args: Parameters<typeof exportState>) => {
    entered.resolve();
    try { const value = await exportState(...args); settled.resolve(value); return value; }
    catch (reason) { settled.resolve(reason); throw reason; }
  });
  const locked = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const lock = withStorageTransaction(h.directory, async () => { locked.resolve(); await release.promise; });
  await locked.promise;
  const note = inspectScoreDocument(first.workspace.document).notes.find(note => note.kind === 'pitched')!;
  const edit = call('scoreEdit', { ...selected, edits: [{ type: 'set-pitch', noteId: note.id, pitch: { step: 'A', octave: 4 } }] });
  const controller = new AbortController();
  try {
    assert.equal(await Promise.race([edit.then(() => 'saved'), delay(50, 'queued')]), 'queued');
    const request = post({ ...selected, pitchView: 'concert' }, controller.signal);
    await Promise.race([entered.promise, request.then(() => assert.fail('Export replied before the host read'))]);
    assert.equal(await Promise.race([settled.promise, delay(50, 'queued')]), 'queued');
    const cancelled = assert.rejects(request, { name: 'AbortError' });
    controller.abort(); await cancelled;
    const error = await Promise.race([settled.promise, delay(1200, undefined, { ref: false })]);
    assert.ok(error instanceof Error && error.name === 'AbortError');
  } finally { hook.mock.restore(); release.resolve(); await lock; }
  const edited = await edit;
  assert.equal(edited.workspace.document.revision, expectedRevision + 1);
  const result = await post({ ...selected, expectedRevision: expectedRevision + 1, pitchView: 'concert' });
  assert.equal(result.status, 200);
  assert.equal(inspectScoreDocument((await result.json() as typeof edited).workspace.document).notes.find(candidate => candidate.id === note.id)!.midiPitch, 69);
});

test('interactive socket bounds private clipboard envelopes and keeps normal large responses', async t => {
  const h = await interactiveWindowFixture(t, 'transform');
  const page = await h.state.page(); await h.state.operate('input', { id: page.inputs[0]!.id });
  const config = JSON.parse((await (await fetch(h.bridge.url)).text()).match(/window\.__LIVE_SMITH_TOOL__=(.*?);window\.__LIVE_SMITH_BRIDGE__/s)![1]!);
  const channel = await connect(h.bridge.url, config.instanceId); t.after(() => channel.socket.terminate());
  await channel.call('state');
  const scope = { generation: 1, toolArtifactId: h.tool.id }; await channel.call('scoreFrame', scope);
  const score = await channel.call('score', { scope, method: 'scoreOpen', params: { source: { kind: 'midi-input', artifactRef: page.inputs[0]!.id } } });
  const { inspectScoreDocument } = await import('../../../src/score/document.js');
  const note = inspectScoreDocument(score.workspace.document).notes.find(value => value.kind === 'pitched')!;
  const selected = { editorId: score.editorId, draftId: score.draftId, expectedRevision: score.workspace.document.revision };
  const call = (method: string, params: unknown) => channel.call('scoreClipboard', { scope, method, params });
  const base = h.state.operate.bind(h.state);
  let text = 'x'.repeat(1024 * 1024 - 1024);
  const hook = t.mock.method(h.state, 'operate', (method: string, params: unknown) => method === 'scoreClipboard' && (params as { method?: string }).method === 'clipboard_prepare' ? Promise.resolve({ text }) : base(method, params));
  const args = { ...selected, noteIds: [note.id], anchorNoteId: note.id };
  assert.equal((await call('clipboard_prepare', args)).text.length, text.length);
  text = 'x'.repeat(1024 * 1024);
  await assert.rejects(call('clipboard_prepare', args)); hook.mock.restore();
  const target = { partId: note.partId, measureIndex: 0, offset: '0', voice: '1', staff: 1 };
  for (const method of ['clipboard_inspect', 'clipboard_paste']) {
    const params = { ...selected, text: '🎼'.repeat(262144), target };
    const outer = Buffer.byteLength(JSON.stringify({ id: '999', instanceId: config.instanceId, method: 'scoreClipboard', params: { scope, method, params } }));
    assert.ok(outer > 1024 * 1024 && outer < 1024 * 1024 + 4096);
    await assert.rejects(call(method, params));
    assert.equal((await channel.call('score', { scope, method: 'scoreState', params: { editorId: score.editorId } })).workspace.document.revision, selected.expectedRevision);
  }
  const mock = t.mock.method(h.state, 'operate', (method: string, params: unknown) => method === 'state' ? Promise.resolve({ payload: 'x'.repeat(1024 * 1024 + 1) }) : base(method, params));
  assert.equal((await channel.call('state')).payload.length, 1024 * 1024 + 1); mock.mock.restore();
  assert.equal((await channel.call('score', { scope, method: 'scoreState', params: { editorId: score.editorId } })).workspace.document.revision, selected.expectedRevision);
});

test('interactive score SDK accepts part lifecycle commands through its existing edit entry', async t => {
  const h = await interactiveWindowFixture(t, 'transform');
  const page = await h.state.page(); await h.state.operate('input', { id: page.inputs[0]!.id });
  const config = JSON.parse((await (await fetch(h.bridge.url)).text()).match(/window\.__LIVE_SMITH_TOOL__=(.*?);window\.__LIVE_SMITH_BRIDGE__/s)![1]!);
  const channel = await connect(h.bridge.url, config.instanceId); t.after(() => channel.socket.terminate());
  await channel.call('state'); const scope = { generation: 1, toolArtifactId: h.tool.id }; await channel.call('scoreFrame', scope);
  const score = await channel.call('score', { scope, method: 'scoreOpen', params: { source: { kind: 'midi-input', artifactRef: page.inputs[0]!.id } } });
  const { inspectScoreDocument } = await import('../../../src/score/document.js');
  const partId = inspectScoreDocument(score.workspace.document).parts[0]!.id;
  const result = await channel.call('score', { scope, method: 'scoreEdit', params: { editorId: score.editorId, draftId: score.draftId, expectedRevision: score.workspace.document.revision, edits: [{ type: 'add-part', partId: 'Added', name: 'Added', presetId: 'piano', referencePartId: partId, referenceStaff: 1 }] } });
  assert.equal(inspectScoreDocument(result.workspace.document).parts[1]!.id, 'Added');
  const deleted = await channel.call('score', { scope, method: 'scoreEdit', params: { editorId: score.editorId, draftId: score.draftId, expectedRevision: result.workspace.document.revision, edits: [{ type: 'delete-part', partId }] } });
  assert.ok(!inspectScoreDocument(deleted.workspace.document).parts.some(part => part.id === partId));
});

test('tool MIDI HTTP export preserves safe score diagnostics and redacts unknown causes', async t => {
  const { createScoreDraft } = await import('../../../src/storage/score-drafts.js');
  const { importScoreDocument } = await import('../../../src/score/document.js');
  const { formatUiMessage } = await import('../../../src/i18n/ui-message.js');
  const h = await interactiveWindowFixture(t);
  const document = importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Flute</part-name></score-part></part-list><part id="P"><measure number="A"><sound fine="3.5"/></measure></part></score-partwise>');
  const draft = await createScoreDraft(h.directory, h.session.id, { id: 'export_diagnostic', document, projectKey: 'fixture' });
  const config = JSON.parse((await (await fetch(h.bridge.url)).text()).match(/window\.__LIVE_SMITH_TOOL__=(.*?);window\.__LIVE_SMITH_BRIDGE__/s)![1]!);
  const channel = await connect(h.bridge.url, config.instanceId); t.after(() => channel.socket.close()); await channel.call('state');
  const scope = { generation: 1, toolArtifactId: h.tool.id }; await channel.call('scoreFrame', scope);
  const opened = await channel.call('score', { scope, method: 'scoreOpen', params: { source: { kind: 'score-draft', draftId: draft.id } } });
  const params = { editorId: opened.editorId, draftId: draft.id, expectedRevision: 0 }, url = new URL(h.bridge.url); url.pathname = '/export/midi';
  const request = () => fetch(url, { method: 'POST', headers: { Origin: url.origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ scope, params }) });
  const response = await request(); assert.equal(response.status, 400); assert.match(response.headers.get('content-type')!, /application\/json/);
  const body = await response.json() as { error: import('../../../src/i18n/ui-message.js').UiMessage };
  assert.equal(formatUiMessage(body.error), 'Part Flute (P), measure A, beat offset 0: This Fine duration (3.5) is not yet supported. Export MusicXML to preserve it.');
  const wrong = new URL(url); wrong.searchParams.set('token', 'wrong');
  assert.equal((await fetch(wrong, { method: 'POST', headers: { Origin: url.origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ scope, params }) })).status, 403);
  t.mock.method(h.state.scores, 'exportMidi', async () => { throw new Error('private key=secret /users/private'); });
  const unknown = await request(); assert.equal(unknown.status, 400);
  assert.deepEqual(await unknown.json(), { error: { source: 'The score operation could not finish. Try again.', values: {} } });
  const { readScoreDraft } = await import('../../../src/storage/score-drafts.js');
  assert.deepEqual((await readScoreDraft(h.directory, h.session.id, draft.id)).document, document);
});
