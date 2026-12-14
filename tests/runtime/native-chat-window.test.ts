import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { PassThrough } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import test from "node:test";
import { createNativeChatHost } from "../../src/runtime/native-chat-window.js";

const capsule = JSON.stringify({ version: 1, files: ["Contents/MacOS/Live Smith", "Contents/Info.plist", "Contents/_CodeSignature/CodeResources"].map(path => {
  const bytes = Buffer.from(path); return { path, base64: bytes.toString("base64"), sha256: createHash("sha256").update(bytes).digest("hex") };
}) });
const url = "http://127.0.0.1:54321/chat?token=private-window-token";
function processFixture(ready = true) {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), killed: false,
    kill() { child.killed = true; queueMicrotask(() => child.emit("close", 0)); return true; } });
  const messages: Array<Record<string, unknown>> = [];
  child.stdin.on("data", chunk => {
    for (const line of String(chunk).trim().split("\n")) messages.push(JSON.parse(line));
    if (messages.length === 1 && ready) child.stdout.write('{"type":"ready"}\n');
  });
  return { child, messages, send(value: unknown) { child.stdout.write(JSON.stringify(value) + "\n"); } };
}
async function waitFor<T>(read: () => T | undefined): Promise<T> {
  for (let attempt = 0; attempt < 100; attempt++) { const value = read(); if (value) return value; await delay(5); }
  throw new Error("Native protocol response did not arrive");
}
const input = { sessionId: "session-one", artifact: { kind: "midi" as const, id: "midi-one" } };

test('native score windows without artifact export authority reject drag preparation', async () => {
  const p = processFixture();
  const host = createNativeChatHost({ platform: 'darwin', osRelease: '23.0.0', capsule, launch: () => p.child as unknown as ChildProcessWithoutNullStreams });
  const window = await host.open({ url: url.replace('/chat?', '/score?'), role: 'score' });
  try {
    p.send({ type: 'prepare', id: 'unavailable', ...input });
    assert.deepEqual(await waitFor(() => p.messages.find(message => message.id === 'unavailable')), { type: 'prepare_failed', id: 'unavailable' });
  } finally { window.close(); await window.closed; }
});

test("native chat stages and removes its bundled app within the host temporary directory", async t => {
  const temporaryDirectory = await fs.mkdtemp(path.join(tmpdir(), "native-chat-host-"));
  t.after(() => fs.rm(temporaryDirectory, { recursive: true, force: true }));
  const bundledCapsule = await fs.readFile(new URL("../../src/runtime/native/chat-capsule.json", import.meta.url), "utf8");
  const p = processFixture();
  let executable = "";
  const host = createNativeChatHost({
    platform: "darwin", osRelease: "23.0.0", capsule: bundledCapsule, temporaryDirectory,
    launch: file => { executable = file; return p.child as unknown as ChildProcessWithoutNullStreams; }
  });
  const window = await host.open({ url, prepareArtifact: async () => { throw new Error("Unexpected drag request"); } });
  try {
    assert.deepEqual(p.messages[0], { protocol: 1, url, role: 'chat', title: 'Live Smith' });
    const app = path.join(executable, "..", "..", "..");
    assert.equal(path.dirname(path.dirname(app)), temporaryDirectory);
    assert.equal(path.basename(app), "Live Smith.app");
    assert.equal(path.relative(app, executable), path.join("Contents", "MacOS", "Live Smith"));
    assert.ok((await fs.stat(executable)).isFile());
  } finally {
    window.close();
    await window.closed;
  }
  assert.deepEqual(await fs.readdir(temporaryDirectory), []);
});

test("native preparation reuses one copy and keeps a claimed file after chat shutdown", async t => {
  const directory = await fs.mkdtemp("/private/tmp/native-chat-runtime-");
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const p = processFixture(); let prepared = 0; let discarded = 0; let executable = "";
  const host = createNativeChatHost({ platform: "darwin", osRelease: "23.0.0", capsule, launch: file => { executable = file; return p.child as unknown as ChildProcessWithoutNullStreams; } });
  const window = await host.open({ url, prepareArtifact: async (actual, signal) => {
    assert.deepEqual(actual, input); assert.equal(signal.aborted, false); prepared++;
    const filePath = path.join(directory, "phrase.mid"); await fs.writeFile(filePath, Buffer.from([1, 2, 3]));
    return { filePath, discard: async () => { discarded++; await fs.rm(filePath); } };
  } });
  p.send({ type: "prepare", id: "prepare-one", ...input });
  const first = await waitFor(() => p.messages.find(message => message.type === "prepared"));
  p.send({ type: "prepare", id: "prepare-two", ...input });
  const second = await waitFor(() => p.messages.find(message => message.id === "prepare-two"));
  assert.equal(first.token, second.token); assert.equal(prepared, 1);
  p.send({ type: "claim", id: "drag-one", token: first.token });
  await waitFor(() => p.messages.find(message => message.type === "claimed"));
  window.close(); await window.closed;
  assert.equal(discarded, 0); assert.deepEqual(await fs.readFile(first.filePath as string), Buffer.from([1, 2, 3]));
  await assert.rejects(fs.stat(executable));
});

test("closing native chat cancels in-flight preparation and discards every unclaimed copy", async () => {
  const p = processFixture(); let discarded = 0; let aborted = false;
  const host = createNativeChatHost({ platform: "darwin", osRelease: "23.0.0", capsule, launch: () => p.child as unknown as ChildProcessWithoutNullStreams });
  const window = await host.open({ url, prepareArtifact: async ({ artifact }, signal) => {
    if (artifact.id === "pending") return new Promise((_, reject) => signal.addEventListener("abort", () => { aborted = true; reject(signal.reason); }, { once: true }));
    return { filePath: "/private/tmp/unused.mid", discard: async () => { discarded++; } };
  } });
  p.send({ type: "prepare", id: "ready", ...input });
  await waitFor(() => p.messages.find(message => message.type === "prepared"));
  p.send({ type: "prepare", id: "pending", ...input, artifact: { kind: "midi", id: "pending" } });
  await delay(0); window.close(); await window.closed;
  assert.equal(discarded, 1); assert.equal(aborted, true);
});

test("native preparation failures stay path-free and retry the same artifact", async () => {
  const p = processFixture(); let calls = 0;
  const host = createNativeChatHost({ platform: "darwin", osRelease: "23.0.0", capsule, launch: () => p.child as unknown as ChildProcessWithoutNullStreams });
  const window = await host.open({ url, prepareArtifact: async () => {
    if (++calls === 1) throw new Error("/private/canary/secret");
    return { filePath: "/private/tmp/ready.mid", discard: async () => {} };
  } });
  p.send({ type: "prepare", id: "first", ...input });
  const failed = await waitFor(() => p.messages.find(message => message.type === "prepare_failed"));
  assert.deepEqual(failed, { type: "prepare_failed", id: "first" });
  p.send({ type: "prepare", id: "second", ...input });
  await waitFor(() => p.messages.find(message => message.type === "prepared")); assert.equal(calls, 2);
  window.close(); await window.closed;
});

test("native host rejects external navigation targets and unsupported platforms before launch", async () => {
  let calls = 0;
  const options = { platform: "darwin" as const, osRelease: "23.0.0", capsule, launch: () => { calls++; return processFixture().child as unknown as ChildProcessWithoutNullStreams; } };
  const prepareArtifact = async () => ({ filePath: "/private/tmp/file.mid", discard: async () => {} });
  for (const url of ["https://example.com/chat?token=x", "http://127.0.0.1:80/other?token=x", "http://127.0.0.1:80/chat"]) {
    await assert.rejects(createNativeChatHost(options).open({ url, prepareArtifact }));
  }
  await assert.rejects(createNativeChatHost({ ...options, platform: "win32" }).open({ url, prepareArtifact }));
  assert.equal(calls, 0);
});

test("a valid preparation can arrive while the native document is finishing its first load", async () => {
  const p = processFixture(false);
  let launched!: () => void; const started = new Promise<void>(resolve => { launched = resolve; });
  const host = createNativeChatHost({ platform: "darwin", osRelease: "23.0.0", capsule, launch: () => { launched(); return p.child as unknown as ChildProcessWithoutNullStreams; } });
  const opening = host.open({ url, prepareArtifact: async () => ({ filePath: "/private/tmp/ready.mid", discard: async () => {} }) });
  await started;
  p.send({ type: "prepare", id: "before-ready", ...input });
  await waitFor(() => p.messages.find(message => message.type === "prepared"));
  assert.equal(p.child.killed, false);
  p.send({ type: "ready" });
  const window = await opening; window.close(); await window.closed;
});

test("native startup cancellation and invalid protocol stop the process without leaking the URL", async () => {
  for (const abort of [false, true]) {
    const p = processFixture(false); const controller = new AbortController();
    let launched!: () => void; const started = new Promise<void>(resolve => { launched = resolve; });
    const host = createNativeChatHost({ platform: "darwin", osRelease: "23.0.0", capsule, launch: () => { launched(); return p.child as unknown as ChildProcessWithoutNullStreams; } });
    const opening = host.open({ url, signal: controller.signal, prepareArtifact: async () => { throw new Error("not expected"); } });
    const rejected = assert.rejects(opening, error => {
      assert.equal(String(error).includes("private-window-token"), false); return true;
    });
    await started;
    if (abort) controller.abort(); else p.send({ type: "unknown-private-canary" });
    await rejected; assert.equal(p.child.killed, true);
  }
});

test("user cancellation before native readiness completes cleanup before reporting cancellation", async () => {
  const p = processFixture(false);
  let launched!: () => void; const started = new Promise<void>(resolve => { launched = resolve; });
  let discarded!: () => void; const discarding = new Promise<void>(resolve => { discarded = resolve; });
  let release!: () => void; const cleanupGate = new Promise<void>(resolve => { release = resolve; });
  let executable = "";
  const host = createNativeChatHost({ platform: "darwin", osRelease: "23.0.0", capsule, launch: file => {
    executable = file; launched(); return p.child as unknown as ChildProcessWithoutNullStreams;
  } });
  const opening = host.open({ url, prepareArtifact: async () => ({ filePath: "/private/tmp/unclaimed.mid", discard: async () => {
    discarded(); await cleanupGate;
  } }) });
  let settled = false;
  void opening.then(() => { settled = true; }, () => { settled = true; });
  const rejected = assert.rejects(opening, { name: "NativeChatCancelledError" });
  try {
    await started;
    p.send({ type: "prepare", id: "cancelled-preparation", ...input });
    await waitFor(() => p.messages.find(message => message.type === "prepared"));
    p.child.stdout.write('{"type":"cancelled"}\n{"type":"ready"}\n');
    await discarding;
    assert.equal(settled, false);
  } finally { release(); await rejected; }
  assert.equal(p.child.killed, true);
  await assert.rejects(fs.stat(executable));
});

test("native protocol refuses tool source references before invoking file preparation", async () => {
  const p = processFixture(); let prepared = 0;
  const host = createNativeChatHost({ platform: "darwin", osRelease: "23.0.0", capsule, launch: () => p.child as unknown as ChildProcessWithoutNullStreams });
  const window = await host.open({ url, prepareArtifact: async () => { prepared++; return { filePath: "/private/tmp/unused.mid", discard: async () => {} }; } });
  p.send({ type: "prepare", id: "tool-source", sessionId: input.sessionId, artifact: { kind: "tool", id: "tool-one" } });
  await delay(10);
  assert.equal(prepared, 0); assert.equal(p.child.killed, true);
  await window.closed;
});

test('native tool role admits only its fixed route and bounded title, focus and force-close bypass page JavaScript', async () => {
  const p = processFixture();
  const host = createNativeChatHost({ platform: 'darwin', osRelease: '23.0.0', capsule, launch: () => p.child as unknown as ChildProcessWithoutNullStreams });
  const toolUrl = url.replace('/chat?', '/tool?');
  const prepareArtifact = async () => { throw new Error('Unexpected file request'); };
  await assert.rejects(host.open({ url: toolUrl, prepareArtifact }));
  await assert.rejects(host.open({ url, role: 'tool', prepareArtifact }));
  await assert.rejects(host.open({ url: toolUrl, role: 'tool', title: 'Bad\ntitle', prepareArtifact }));
  await assert.rejects(host.open({ url: `${toolUrl}&token=second`, role: 'tool', prepareArtifact }));
  const window = await host.open({ url: toolUrl, role: 'tool', title: '节奏 — Live Smith', prepareArtifact });
  assert.equal(p.messages[0]!.role, 'tool'); assert.equal(p.messages[0]!.title, '节奏 — Live Smith');
  window.focus?.(); assert.deepEqual(p.messages.at(-1), { type: 'focus' });
  window.close(); await window.closed; assert.equal(p.child.killed, true);
});

test('native score role forwards its own route and title while rejecting role and token mismatches before launch', async () => {
  const p = processFixture(); let launches = 0;
  const host = createNativeChatHost({ platform: 'darwin', osRelease: '23.0.0', capsule, launch: () => { launches++; return p.child as unknown as ChildProcessWithoutNullStreams; } });
  const scoreUrl = url.replace('/chat?', '/score?');
  const prepareArtifact = async () => { throw new Error('Unexpected file request'); };
  await assert.rejects(host.open({ url: scoreUrl, prepareArtifact }));
  for (const role of ['chat', 'tool'] as const) await assert.rejects(host.open({ url: scoreUrl, role, prepareArtifact }));
  for (const target of [url, url.replace('/chat?', '/tool?'), scoreUrl.replace('/score?', '/score/part?'), `${scoreUrl}&token=second`, `${scoreUrl}&extra=value`, `${scoreUrl}#fragment`]) {
    await assert.rejects(host.open({ url: target, role: 'score', prepareArtifact }));
  }
  for (const title of ['Bad\ntitle', 'x'.repeat(161)]) await assert.rejects(host.open({ url: scoreUrl, role: 'score', title, prepareArtifact }));
  assert.equal(launches, 0);
  const window = await host.open({ url: scoreUrl, role: 'score', title: '乐谱 — Live Smith', prepareArtifact });
  assert.deepEqual(p.messages[0], { protocol: 1, url: scoreUrl, role: 'score', title: '乐谱 — Live Smith' });
  window.focus?.(); assert.deepEqual(p.messages.at(-1), { type: 'focus' });
  window.close(); await window.closed; assert.equal(p.child.killed, true);
});

test('native score startup cancellation aborts pending preparation and removes its staged executable', async () => {
  const p = processFixture(false);
  let executable = '', preparationSignal: AbortSignal | undefined;
  const host = createNativeChatHost({ platform: 'darwin', osRelease: '23.0.0', capsule, launch: file => { executable = file; return p.child as unknown as ChildProcessWithoutNullStreams; } });
  const opening = host.open({ url: url.replace('/chat?', '/score?'), role: 'score',
    prepareArtifact: async (_input, signal) => {
      preparationSignal = signal;
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    },
  });
  const rejected = assert.rejects(opening, { name: 'NativeChatCancelledError' });
  await waitFor(() => p.messages.find(message => message.protocol === 1));
  p.send({ type: 'prepare', id: 'pending-score-midi', ...input });
  await waitFor(() => preparationSignal);
  p.send({ type: 'cancelled' }); await rejected;
  assert.equal(preparationSignal!.aborted, true); assert.equal(p.child.killed, true);
  await assert.rejects(fs.stat(executable), { code: 'ENOENT' });
});

test('each cached token claim reauthorizes its prepared binding and failed reuse preserves a previously retained copy', async () => {
  const p = processFixture(); let current = true, checks = 0, discarded = 0;
  const host = createNativeChatHost({ platform: 'darwin', osRelease: '23.0.0', capsule, launch: () => p.child as unknown as ChildProcessWithoutNullStreams });
  const window = await host.open({ url,
    prepareArtifact: async prepared => { prepared.artifact.id = 'mutated-by-preparer'; return { filePath: '/private/tmp/retained.mid', discard: async () => { discarded++; } }; },
    async authorizeArtifactClaim(binding, signal) { checks++; assert.deepEqual(binding, input); assert.equal(signal.aborted, false); if (!current) throw new Error('Private authority detail'); },
  });
  try {
    p.send({ type: 'prepare', id: 'prepare', ...input });
    const prepared = await waitFor(() => p.messages.find(message => message.type === 'prepared'));
    p.send({ type: 'claim', id: 'first', token: prepared.token });
    assert.equal((await waitFor(() => p.messages.find(message => message.id === 'first'))).type, 'claimed');
    current = false;
    p.send({ type: 'claim', id: 'second', token: prepared.token });
    assert.deepEqual(await waitFor(() => p.messages.find(message => message.id === 'second')), { type: 'claim_failed', id: 'second' });
    assert.equal(checks, 2);
  } finally { window.close(); await window.closed; }
  assert.equal(discarded, 0);
});

test('close cancels a pending claim authorization and a late success cannot retain or acknowledge its copy', async () => {
  const p = processFixture(); let discarded = 0, authorizationSignal: AbortSignal | undefined;
  let release!: () => void, started!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const authorizing = new Promise<void>(resolve => { started = resolve; });
  const host = createNativeChatHost({ platform: 'darwin', osRelease: '23.0.0', capsule, launch: () => p.child as unknown as ChildProcessWithoutNullStreams });
  const window = await host.open({ url,
    prepareArtifact: async () => ({ filePath: '/private/tmp/unclaimed.mid', discard: async () => { discarded++; } }),
    async authorizeArtifactClaim(_binding, signal) { authorizationSignal = signal; started(); await gate; },
  });
  p.send({ type: 'prepare', id: 'prepare', ...input });
  const prepared = await waitFor(() => p.messages.find(message => message.type === 'prepared'));
  p.send({ type: 'claim', id: 'late', token: prepared.token }); await authorizing;
  window.close(); await window.closed;
  assert.equal(authorizationSignal!.aborted, true); assert.equal(discarded, 1);
  release(); await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(p.messages.some(message => message.id === 'late'), false);
});

for (const invalidation of ['set', 'session'] as const) test(`tool owner rejects cached prepared MIDI after ${invalidation} invalidation`, async () => {
  const { initializeInteractiveWindows } = await import('../../src/app/tools/interactive-windows.js');
  const { projectKeyForContext } = await import('../../src/app/context/session-context.js');
  const { createSession, deleteSession } = await import('../../src/storage/sessions.js');
  const { saveToolArtifact } = await import('../../src/storage/tool-artifacts.js');
  const { publishToolMidiArtifact } = await import('../../src/storage/midi-artifacts.js');
  const { writeStandardMidi } = await import('../../src/attachments/midi-writer.js');
  const { saveGlobalSettings } = await import('../../src/storage/settings.js');
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'tool-native-claim-'));
  const context = { environment: { storageDirectory: directory }, application: { song: { handle: { id: 1n } } } };
  const session = await createSession(directory, { projectKey: projectKeyForContext(context as never), title: 'Tool', scope: { kind: 'selection', identity: 'set', label: 'Set' } });
  const definition = JSON.parse(await fs.readFile('tests/ui/tools/fixtures/drum.json', 'utf8'));
  const tool = await saveToolArtifact(directory, session.id, { definition, actor: { kind: 'model', profileId: 'fixture', model: 'fixture' } });
  const { artifact } = await publishToolMidiArtifact(directory, session.id, { id: 'midi_output', toolArtifactId: tool.id, runId: 'run_output', label: 'Output', signal: new AbortController().signal, assertCurrent() {},
    bytes: writeStandardMidi({ midiFile: { version: 1, ticksPerQuarterNote: 960, globalEvents: [] }, durationBeats: 1, tracks: [{ name: 'Piano', channel: 1, notes: [{ pitch: 60, startTime: 0, duration: 1, velocity: 80 }] }] }) });
  await saveGlobalSettings(directory, { interfaceMode: 'native' });
  const p = processFixture();
  const nativeHost = createNativeChatHost({ platform: 'darwin', osRelease: '23.0.0', capsule, launch: () => p.child as unknown as ChildProcessWithoutNullStreams });
  const owner = initializeInteractiveWindows(context as never, { nativeHost });
  const opening = owner.open(session.id, tool.id); const cancelledOpening = assert.rejects(opening, /closed/);
  let copy: string | undefined;
  try {
    await waitFor(() => p.messages.find(message => message.protocol === 1));
    p.send({ type: 'prepare', id: 'prepared-output', sessionId: session.id, artifact: { kind: 'midi', id: artifact.id } });
    const prepared = await waitFor(() => p.messages.find(message => message.type === 'prepared'));
    copy = prepared.filePath as string; assert.ok((await fs.stat(copy)).isFile());
    if (invalidation === 'set') context.application.song.handle.id = 2n; else await deleteSession(directory, session.id);
    p.send({ type: 'claim', id: 'stale-output', token: prepared.token });
    assert.deepEqual(await waitFor(() => p.messages.find(message => message.id === 'stale-output')), { type: 'claim_failed', id: 'stale-output' });
  } finally { await owner.close(); await cancelledOpening; if (copy) await assert.rejects(fs.stat(copy), { code: 'ENOENT' }); await fs.rm(directory, { recursive: true, force: true }); }
});
