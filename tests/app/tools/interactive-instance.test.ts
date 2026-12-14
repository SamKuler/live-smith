import { deleteStoredSessionArtifacts } from "../../../src/storage/delete-artifacts.js";
import { createInteractiveToolset } from "../../../src/app/tools/interactive-toolset.js";
import { listStoredEntries } from "../../../src/storage/sqlite.js";
import { sessionMutationFence } from "../../../src/app/session/session-fences.js";
import { sessionMutationFenceKey } from "../../../src/app/session/session-mutation-fence.js";
import { midiBytes, midiText, event, endTrack, meta, noteTrack } from "../../attachments/support/midi-test-helpers.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createInteractiveToolInstance } from "../../../src/app/tools/interactive-instance.js";
import { createHostAbortController } from "../../../src/runtime/host.js";
import { listMidiArtifacts, readMidiArtifact, saveMidiArtifact, publishToolMidiArtifact } from "../../../src/storage/midi-artifacts.js";
import { createSession, deleteSession } from "../../../src/storage/sessions.js";
import { saveToolArtifact, listToolArtifacts, listToolRunReceipts, readToolRunReceipt, saveToolRunReceipt } from "../../../src/storage/tool-artifacts.js";
import { StorageCommitOutcomeUnknownError } from "../../../src/storage/persistence.js";
import type { ToolDefinition } from "../../../src/tools/contracts.js";
import { toolAlgorithmFixture } from "../../runtime/support/tool-algorithm-harness.js";
import { interceptStoredMutationSetup, interceptStoredWrites } from "../../storage/support/sqlite-fault-test-helpers.js";
import type { InteractiveAlgorithmRunner } from "../../../src/app/tools/interactive-runner.js";
import { parseStandardMidi } from "../../../src/attachments/midi.js";
import { writeStandardMidi } from "../../../src/attachments/midi-writer.js";

const midiFile = { version: 1 as const, ticksPerQuarterNote: 960, globalEvents: [] };
const output = { durationBeats: 4, tracks: [{ name: "Piano", channel: 1, notes: [{ pitch: 60, startTime: 0, duration: 1, velocity: 90 }] }] };
export const definition = (): ToolDefinition => ({ name: "Transpose", description: "A MIDI tool", html: "<button>Run</button>",
  inputKind: "none", parametersSchema: { type: "object", required: ["pitch"], additionalProperties: false, properties: { pitch: { type: "integer", minimum: 0, maximum: 127 } } }, defaults: { pitch: 60 },
  source: `function generate({parameters}) { const score = ${JSON.stringify(output)}; score.tracks[0].notes[0].pitch=parameters.pitch; return score; }` });
async function setup(t: test.TestContext, runner?: InteractiveAlgorithmRunner) {
  const directory = await mkdtemp(join(tmpdir(), "interactive-instance-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const session = await createSession(directory, { title: "Tools", projectKey: "project", scope: { kind: "selection", identity: "set", label: "Set" } });
  const runtime = runner ?? (await toolAlgorithmFixture(t)).runtime;
  let current = true;
  const authority = { storageDirectory: directory, sessionId: session.id, projectKey: "project", runner: runtime,
    assertLiveSetCurrent() { if (!current) throw new Error("Set changed"); } };
  const save = (value = definition()) => saveToolArtifact(directory, session.id, { definition: value, actor: { kind: "model", profileId: "profile", model: "model" } });
  const tool = await save();
  const instance = await createInteractiveToolInstance({ ...authority, toolArtifactId: tool.id });
  t.after(() => instance.close());
  return { directory, session, tool, instance, authority, save, invalidate: () => { current = false; } };
}

test("real QuickJS preview is ephemeral, deterministic and captures immutable admission data; exact save and restart reuse one MIDI", async t => {
  const h = await setup(t);
  const binding = { ...h.authority, toolArtifactId: h.tool.id };
  const bound = await createInteractiveToolInstance(binding); t.after(() => bound.close());
  binding.sessionId = "foreign-session"; binding.toolArtifactId = "foreign-tool";
  const boundPreview = await bound.preview({ parameters: { pitch: 65 }, seed: 2 });
  assert.equal(boundPreview.output.tracks[0]!.notes[0]!.pitch, 65);
  h.instance.definition.source = "function generate(){throw new Error('caller changed source')}";
  const controls = { pitch: 65 };
  const running = h.instance.preview({ parameters: controls, seed: 2 }); controls.pitch = 80;
  const first = await running;
  assert.equal(first.output.tracks[0]!.notes[0]!.pitch, 65);
  const second = await h.instance.preview({ parameters: { pitch: 65 }, seed: 2 });
  assert.deepEqual(second.output, first.output);
  assert.deepEqual(await listMidiArtifacts(h.directory, h.session.id), []);
  assert.deepEqual(await listToolRunReceipts(h.directory, h.session.id), []);
  await assert.rejects(h.instance.save(first.resultId));
  second.output.tracks[0]!.notes[0]!.pitch = 99;
  const { artifact: saved } = await h.instance.save(second.resultId);
  assert.equal((await readMidiArtifact(h.directory, h.session.id, saved.id)).parsed.notes[0]!.pitch, 65);
  assert.deepEqual(saved.source, { kind: "tool", toolArtifactId: h.tool.id, runId: second.resultId });
  assert.equal((await h.instance.save(second.resultId)).artifact.id, saved.id);
  await h.instance.close();
  const reopened = await createInteractiveToolInstance({ ...h.authority, toolArtifactId: h.tool.id });
  t.after(() => reopened.close());
  assert.equal((await reopened.recover(second.resultId)).artifact.id, saved.id);
  assert.equal((await listMidiArtifacts(h.directory, h.session.id)).length, 1);
  const receipt = await readToolRunReceipt(h.directory, h.session.id, second.resultId);
  assert.deepEqual(receipt.parameters, { pitch: 65 }); assert.equal(receipt.status, "completed");
});

test("instances reject foreign results and input artifacts, empty preview cannot be saved, Set/session invalidation blocks publication", async t => {
  const h = await setup(t);
  const b = await createInteractiveToolInstance({ ...h.authority, toolArtifactId: h.tool.id }); t.after(() => b.close());
  const aResult = await h.instance.preview({ parameters: { pitch: 60 }, seed: 0 });
  const bResult = await b.preview({ parameters: { pitch: 62 }, seed: 0 });
  assert.notEqual(aResult.resultId, bResult.resultId);
  await assert.rejects(b.save(aResult.resultId));
  const silent = await h.save({ ...definition(), source: `function generate(){return ${JSON.stringify({ ...output, tracks: [{ name: "Silent", channel: 1, notes: [] }] })};}` });
  const empty = await createInteractiveToolInstance({ ...h.authority, toolArtifactId: silent.id }); t.after(() => empty.close());
  const preview = await empty.preview({ parameters: { pitch: 60 }, seed: 0 });
  assert.throws(() => empty.save(preview.resultId), /at least one note/);
  h.invalidate(); await assert.rejects(h.instance.save(aResult.resultId), /Set changed/);
  const other = await setup(t);
  const admitted = await other.instance.preview({ parameters: { pitch: 60 }, seed: 0 });
  await deleteSession(other.directory, other.session.id);
  await assert.rejects(other.instance.save(admitted.resultId), /Session/);
});

test("MIDI input is Session-owned, original bytes survive, receipt contains actual note snapshot", async t => {
  const h = await setup(t);
  const bytes = writeStandardMidi({ ...output, midiFile });
  const source = await saveMidiArtifact(h.directory, h.session.id, { source: { kind: "model", profileId: "profile", model: "model" }, serverId: "host", toolName: "save", label: "Input", bytes, signal: createHostAbortController().signal });
  const transform = await h.save({ ...definition(), inputKind: "midi", source: "function generate({input,parameters}) {input.tracks[0].notes[0].pitch=parameters.pitch;return input;}" });
  const instance = await createInteractiveToolInstance({ ...h.authority, toolArtifactId: transform.id }); t.after(() => instance.close());
  await assert.rejects(instance.preview({ parameters: { pitch: 67 }, seed: 0, inputArtifactId: "foreign-midi" }));
  const result = await instance.preview({ parameters: { pitch: 67 }, seed: 0, inputArtifactId: source.id });
  await instance.save(result.resultId);
  const receipt = await readToolRunReceipt(h.directory, h.session.id, result.resultId);
  assert.equal(receipt.input!.tracks[0]!.notes[0]!.pitch, 60);
  assert.equal(receipt.output.tracks[0]!.notes[0]!.pitch, 67);
  assert.deepEqual(receipt.inputSource, { kind: "artifact", id: source.id });
  assert.deepEqual((await readMidiArtifact(h.directory, h.session.id, source.id)).bytes, bytes);
});

test("replacement waits for old child settlement, stop/close reject late completion and free ownership", async t => {
  const jobs: { signal: AbortSignal; resolve(value: typeof output): void }[] = [];
  const runner: InteractiveAlgorithmRunner = { run: request => new Promise(resolve => { jobs.push({ signal: request.signal!, resolve }); }) };
  const h = await setup(t, runner);
  const waitJobs = async (count: number) => { for (let i = 0; i < 100 && jobs.length < count; i++) await new Promise(resolve => setTimeout(resolve, 2)); assert.equal(jobs.length, count); };
  const first = h.instance.preview({ parameters: { pitch: 60 }, seed: 0 }); const firstRejected = assert.rejects(first);
  await waitJobs(1);
  const second = h.instance.preview({ parameters: { pitch: 61 }, seed: 0 });
  assert.equal(jobs[0]!.signal.aborted, true); assert.equal(jobs.length, 1);
  jobs[0]!.resolve(output); await firstRejected; await waitJobs(2);
  const secondRejected = assert.rejects(second); const stopped = h.instance.stop(); jobs[1]!.resolve(output); await stopped; await secondRejected;
  const third = h.instance.preview({ parameters: { pitch: 62 }, seed: 0 }); const thirdRejected = assert.rejects(third); await waitJobs(3);
  const closed = h.instance.close(); jobs[2]!.resolve(output); await closed; await thirdRejected;
  assert.throws(() => h.instance.preview({ parameters: { pitch: 60 }, seed: 0 }), /closed/);
  assert.deepEqual(await listToolRunReceipts(h.directory, h.session.id), []);
});

test("pending receipt recovers orphan bytes and unknown committed MIDI without duplicate publication", async t => {
  const h = await setup(t);
  for (const outcome of ["orphan", "unknown"] as const) {
    const result = await h.instance.preview({ parameters: { pitch: 70 }, seed: 0 });
    let fired = false;
    const restore = interceptStoredWrites(t, outcome === "orphan" ? { beforeWrite(write) {
      if (!fired && write.key.endsWith(".midi.json")) { fired = true; throw new Error("fault before metadata"); }
    } } : { afterCommit(writes) {
      if (!fired && writes.some(write => write.key.endsWith(".midi.json"))) { fired = true; throw new StorageCommitOutcomeUnknownError("Lost commit confirmation"); }
    } });
    await assert.rejects(h.instance.save(result.resultId)); restore(); assert.equal(fired, true);
    assert.equal((await readToolRunReceipt(h.directory, h.session.id, result.resultId)).status, "pending");
    const resumed = await createInteractiveToolInstance({ ...h.authority, toolArtifactId: h.tool.id }); t.after(() => resumed.close());
    const { artifact: midi } = await resumed.recover(result.resultId);
    assert.equal((await resumed.recover(result.resultId)).artifact.id, midi.id);
    assert.equal((await readToolRunReceipt(h.directory, h.session.id, result.resultId)).status, "completed");
    await assert.rejects(publishToolMidiArtifact(h.directory, h.session.id, { id: midi.id, toolArtifactId: h.tool.id, runId: result.resultId,
      bytes: writeStandardMidi({ ...output, midiFile }), label: "Different", signal: createHostAbortController().signal, assertCurrent() {} }), /different/);
  }
  assert.equal((await listMidiArtifacts(h.directory, h.session.id)).length, 2);
});

test("confirmed receipt accepts Save through Stop; Stop after MIDI commit still reports the saved artifact", async t => {
  const h = await setup(t);
  const first = await h.instance.preview({ parameters: { pitch: 60 }, seed: 0 });
  let stopped: Promise<void> | undefined;
  let restore = interceptStoredWrites(t, { afterCommit(writes) {
    if (!stopped && writes.some(write => write.key.includes("/runs/"))) stopped = h.instance.stop();
  } });
  const accepted = await h.instance.save(first.resultId); await stopped; restore();
  assert.equal(accepted.receiptStatus, "completed");
  assert.equal((await listMidiArtifacts(h.directory, h.session.id)).length, 1);
  const second = await h.instance.preview({ parameters: { pitch: 65 }, seed: 0 }); stopped = undefined;
  restore = interceptStoredWrites(t, { afterCommit(writes) {
    if (!stopped && writes.some(write => write.key.endsWith(".midi.json"))) stopped = h.instance.stop();
  } });
  const { artifact: saved } = await h.instance.save(second.resultId); await stopped; restore();
  assert.equal((await readMidiArtifact(h.directory, h.session.id, saved.id)).parsed.notes[0]!.pitch, 65);
  assert.equal((await readToolRunReceipt(h.directory, h.session.id, second.resultId)).status, "completed");
});

test("receipt completion failure returns committed MIDI with pending status and same-run recovery completes it", async t => {
  const h = await setup(t);
  const result = await h.instance.preview({ parameters: { pitch: 60 }, seed: 0 });
  const restore = interceptStoredWrites(t, { beforeWrite(write) {
    if (write.key.includes("/runs/") && write.bytes.toString().includes('"status":"completed"')) throw new Error("completion fault");
  } });
  const saved = await h.instance.save(result.resultId); restore();
  assert.equal(saved.receiptStatus, "pending");
  assert.equal((await readMidiArtifact(h.directory, h.session.id, saved.artifact.id)).parsed.notes.length, 1);
  assert.equal((await readToolRunReceipt(h.directory, h.session.id, result.resultId)).status, "pending");
  const recovered = await h.instance.recover(result.resultId);
  assert.equal(recovered.artifact.id, saved.artifact.id); assert.equal(recovered.receiptStatus, "completed");
});

test("ambiguous overlapping source notes are rejected before execution", async t => {
  let calls = 0;
  const h = await setup(t, { run: async () => { calls++; return output; } });
  const bytes = midiBytes({ division: 1920, tracks: [[...event(1, 0x90, 60, 90), ...event(1, 0x90, 60, 95),
    ...event(1, 0x80, 60, 0), ...event(1, 0x80, 60, 0), ...endTrack(1916)]] });
  const source = await saveMidiArtifact(h.directory, h.session.id, { source: { kind: "model", profileId: "profile", model: "model" }, serverId: "host", toolName: "source", label: "Overlapping", bytes, signal: createHostAbortController().signal });
  const transform = await h.save({ ...definition(), inputKind: "midi" });
  const instance = await createInteractiveToolInstance({ ...h.authority, toolArtifactId: transform.id }); t.after(() => instance.close());
  await assert.rejects(instance.preview({ parameters: { pitch: 60 }, seed: 1, inputArtifactId: source.id }), error => error instanceof Error && error.name === "InteractiveMidiError");
  assert.equal(calls, 0);
  assert.deepEqual((await readMidiArtifact(h.directory, h.session.id, source.id)).bytes, bytes);
});

test("Stop before receipt admission cancels a queued save without publishing any durable result", async t => {
  const h = await setup(t);
  const result = await h.instance.preview({ parameters: { pitch: 60 }, seed: 0 });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const key = sessionMutationFenceKey(h.directory, h.session.id);
  const held = sessionMutationFence.run(key, () => gate);
  const pending = h.instance.save(result.resultId); const rejected = assert.rejects(pending);
  try {
    assert.equal(sessionMutationFence.queuedOrActiveCount(key), 2);
    await h.instance.stop();
    assert.equal(sessionMutationFence.queuedOrActiveCount(key), 1);
    await rejected;
    assert.deepEqual(await listToolRunReceipts(h.directory, h.session.id), []);
    assert.deepEqual(await listMidiArtifacts(h.directory, h.session.id), []);
  } finally { release(); await held; await rejected; }
});

test("closing an instance cancels queued recovery before the unrelated Session owner finishes", async t => {
  const h = await setup(t);
  const result = await h.instance.preview({ parameters: { pitch: 60 }, seed: 0 });
  const receipt = await saveToolRunReceipt(h.directory, h.session.id, {
    id: result.resultId, toolArtifactId: h.tool.id, parameters: result.parameters, seed: result.seed,
    input: null, output: result.output, midiFile: result.midiFile, outputMidiId: "midi_recover_queued", outputLabel: "Queued",
  });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const key = sessionMutationFenceKey(h.directory, h.session.id);
  const held = sessionMutationFence.run(key, () => gate);
  const rejected = assert.rejects(h.instance.recover(receipt.id));
  const closing = h.instance.close();
  try {
    assert.equal(sessionMutationFence.queuedOrActiveCount(key), 1);
    await closing;
    await rejected;
    assert.equal((await readToolRunReceipt(h.directory, h.session.id, receipt.id)).status, "pending");
    assert.deepEqual(await listMidiArtifacts(h.directory, h.session.id), []);
  } finally { release(); await held; await closing; await rejected; }
});

test("Set change between MIDI bytes and metadata prevents publication and leaves a recoverable pending run", async t => {
  const h = await setup(t);
  const result = await h.instance.preview({ parameters: { pitch: 60 }, seed: 0 });
  const restore = interceptStoredWrites(t, { afterCommit(writes) {
    if (writes.some(write => write.key.endsWith(".mid"))) h.invalidate();
  } });
  await assert.rejects(h.instance.save(result.resultId)); restore();
  assert.equal((await readToolRunReceipt(h.directory, h.session.id, result.resultId)).status, "pending");
  assert.deepEqual(await listMidiArtifacts(h.directory, h.session.id), []);
});

test("a rejected replacement still invalidates the previous admitted preview", async t => {
  let finish!: (value: typeof output) => void;
  let started!: () => void;
  const startedRun = new Promise<void>(resolve => { started = resolve; });
  const h = await setup(t, { run: () => new Promise(resolve => { finish = resolve; started(); }) });
  const first = h.instance.preview({ parameters: { pitch: 60 }, seed: 0 }); const rejected = assert.rejects(first);
  await startedRun;
  assert.throws(() => h.instance.preview({ parameters: { pitch: 200 }, seed: 0 }));
  finish(output); await rejected;
  assert.deepEqual(await listToolRunReceipts(h.directory, h.session.id), []);
});

test("lost pending-receipt acknowledgement retains run identity for explicit recovery before MIDI publication", async t => {
  const h = await setup(t);
  const result = await h.instance.preview({ parameters: { pitch: 62 }, seed: 0 });
  let fired = false;
  const restore = interceptStoredWrites(t, { afterCommit(writes) {
    if (!fired && writes.some(write => write.key.includes("/runs/"))) { fired = true; throw new StorageCommitOutcomeUnknownError("Lost acknowledgement"); }
  } });
  await assert.rejects(h.instance.save(result.resultId), error => error instanceof StorageCommitOutcomeUnknownError); restore();
  assert.equal(fired, true); assert.deepEqual(await listMidiArtifacts(h.directory, h.session.id), []);
  assert.equal((await readToolRunReceipt(h.directory, h.session.id, result.resultId)).status, "pending");
  const saved = await h.instance.recover(result.resultId);
  assert.equal(saved.runId, result.resultId); assert.equal(saved.receiptStatus, "completed");
  assert.equal((await listMidiArtifacts(h.directory, h.session.id)).length, 1);
});

test("full MIDI capacity rejects a new save before accepting its receipt while exact saved-run recovery still works", async t => {
  const h = await setup(t);
  const first = await h.instance.preview({ parameters: { pitch: 60 }, seed: 0 });
  const accepted = await h.instance.save(first.resultId);
  for (let i = 1; i < 64; i++) await saveMidiArtifact(h.directory, h.session.id, {
    source: { kind: "model", profileId: "profile", model: "model" }, serverId: "host", toolName: "fill", label: `MIDI ${i}`,
    bytes: writeStandardMidi({ ...output, midiFile }), signal: createHostAbortController().signal,
  });
  const before = await listToolRunReceipts(h.directory, h.session.id);
  const next = await h.instance.preview({ parameters: { pitch: 65 }, seed: 0 });
  await assert.rejects(h.instance.save(next.resultId), /storage limit/);
  assert.deepEqual(await listToolRunReceipts(h.directory, h.session.id), before);
  assert.equal((await h.instance.recover(first.resultId)).artifact.id, accepted.artifact.id);
  assert.equal((await listMidiArtifacts(h.directory, h.session.id)).length, 64);
});

for (const change of ["Stop", "close", "Set"] as const) {
  test(`${change} during pending receipt setup prevents durable acceptance`, async t => {
    const h = await setup(t, { run: async () => output });
    const preview = await h.instance.preview({ parameters: { pitch: 60 }, seed: 0 });
    let stopped: Promise<void> | undefined;
    const hook = interceptStoredMutationSetup(t, key => key.includes("/runs/"), () => {
      if (change === "Set") h.invalidate();
      else stopped = change === "Stop" ? h.instance.stop() : h.instance.close();
    });
    try { await assert.rejects(h.instance.save(preview.resultId)); }
    finally { hook.restore(); }
    await stopped;
    assert.equal(hook.fired(), true);
    assert.deepEqual(await listToolRunReceipts(h.directory, h.session.id), []);
    assert.deepEqual(await listMidiArtifacts(h.directory, h.session.id), []);
  });
}

test("Set invalidation during accepted MIDI metadata setup leaves only its pending receipt and cleans unpublished bytes", async t => {
  const h = await setup(t, { run: async () => output });
  const preview = await h.instance.preview({ parameters: { pitch: 60 }, seed: 0 });
  const hook = interceptStoredMutationSetup(t, key => key.endsWith(".midi.json"), h.invalidate);
  try { await assert.rejects(h.instance.save(preview.resultId)); }
  finally { hook.restore(); }
  assert.equal(hook.fired(), true);
  assert.equal((await readToolRunReceipt(h.directory, h.session.id, preview.resultId)).status, "pending");
  assert.deepEqual(await listMidiArtifacts(h.directory, h.session.id), []);
  assert.deepEqual(await listStoredEntries(h.directory, "live-smith-midi"), []);
});

test("Set invalidation during receipt completion preserves committed MIDI and pending recovery status", async t => {
  const h = await setup(t, { run: async () => output });
  const preview = await h.instance.preview({ parameters: { pitch: 60 }, seed: 0 });
  let hook: ReturnType<typeof interceptStoredMutationSetup> | undefined;
  const restore = interceptStoredWrites(t, { afterCommit(writes) {
    if (writes.some(write => write.key.endsWith(".midi.json"))) {
      hook = interceptStoredMutationSetup(t, key => key.includes("/runs/"), h.invalidate);
    }
  } });
  let saved;
  try { saved = await h.instance.save(preview.resultId); }
  finally { hook?.restore(); restore(); }
  assert.equal(hook?.fired(), true);
  assert.equal(saved.receiptStatus, "pending");
  assert.equal((await readToolRunReceipt(h.directory, h.session.id, preview.resultId)).status, "pending");
  assert.equal((await listMidiArtifacts(h.directory, h.session.id)).length, 1);
});

test("model tool authoring rechecks Set authority at metadata publication and cleans unpublished definitions", async t => {
  const h = await setup(t, { run: async () => output });
  const before = await listStoredEntries(h.directory, "live-smith-tool-artifacts");
  const toolset = createInteractiveToolset({ ...h.authority, actor: { kind: "model", profileId: "profile", model: "model" } });
  const hook = interceptStoredMutationSetup(t, key => key.includes("/versions/"), h.invalidate);
  let result;
  try { result = await toolset.callTool({ id: "save", name: "save_interactive_tool", arguments: JSON.stringify({ definition: definition() }) }); }
  finally { hook.restore(); }
  assert.equal(hook.fired(), true);
  assert.equal(result.failed, true);
  assert.equal((await listToolArtifacts(h.directory, h.session.id)).length, 1);
  assert.deepEqual(await listStoredEntries(h.directory, "live-smith-tool-artifacts"), before);
});


test("transform admission rejects expression before the runner and retains original bytes", async t => {
  let calls = 0;
  const h = await setup(t, { run: async request => { calls++; return request.input; } });
  const transform = await h.save({ ...definition(), inputKind: "midi" });
  const instance = await createInteractiveToolInstance({ ...h.authority, toolArtifactId: transform.id }); t.after(() => instance.close());
  for (const expression of [[0xb0, 64, 127], [0xe0, 0, 64], [0xa0, 60, 50], [0xd0, 50], [0xc0, 5], [0xf0, 1, 0xf7], [0xff, 6, 1, 65]]) {
    const bytes = midiBytes({ tracks: [[...event(0, ...expression), ...noteTrack()]] });
    const source = await saveMidiArtifact(h.directory, h.session.id, { source: { kind: "model", profileId: "p", model: "m" }, serverId: "host", toolName: "source", label: "Expression", bytes, signal: createHostAbortController().signal });
    await assert.rejects(instance.preview({ parameters: { pitch: 60 }, seed: 0, inputArtifactId: source.id }), error => error instanceof Error && error.name === "InteractiveMidiError");
    assert.deepEqual((await readMidiArtifact(h.directory, h.session.id, source.id)).bytes, bytes);
  }
  assert.equal(calls, 0);
  assert.deepEqual(await listToolRunReceipts(h.directory, h.session.id), []);
});

test("a transformer preserves imported track names locally without publishing them to the tool caller", async t => {
  const h = await setup(t, { run: async request => request.input });
  const transform = await h.save({ ...definition(), inputKind: "midi" });
  const name = "/private/plugin-output/track.mid";
  const bytes = midiBytes({ tracks: [[...midiText(0, 3, name), ...noteTrack()]] });
  const source = await saveMidiArtifact(h.directory, h.session.id, { connectionId: "generator", serverId: "local", toolName: "make",
    label: "Lead", bytes, signal: createHostAbortController().signal });
  const tools = createInteractiveToolset({ ...h.authority, actor: { kind: "model", profileId: "test", model: "test" } });
  const result = await tools.callTool({ id: "run", name: "run_interactive_tool", arguments: JSON.stringify({
    artifactRef: transform.id, parameters: { pitch: 60 }, seed: 1, inputArtifactRef: source.id,
  }) });
  assert.equal(result.failed, undefined, result.content);
  const [published] = JSON.parse(result.content).artifacts;
  const { parsed } = await readMidiArtifact(h.directory, h.session.id, published.artifactRef);
  assert.equal(parsed.parts[0]!.sourceTrackName, name);
  assert.equal(published.parts[0].id, parsed.parts[0]!.id);
  assert.equal(published.parts[0].sourceTrackName, undefined);
});

test("source PPQN and ordered integer tempo/meter survive preview, save and recovery", async t => {
  const h = await setup(t, { run: async request => request.input });
  const transform = await h.save({ ...definition(), inputKind: "midi" });
  const instance = await createInteractiveToolInstance({ ...h.authority, toolArtifactId: transform.id }); t.after(() => instance.close());
  const bytes = midiBytes({ division: 1920, tracks: [
    [...meta(0, 0x51, [7, 161, 33]), ...meta(0, 0x58, [7, 3, 24, 8]), ...meta(1921, 0x51, [9, 39, 192]), ...endTrack(1919)],
    noteTrack({ startTicks: 1, durationTicks: 1 }),
  ] });
  const source = await saveMidiArtifact(h.directory, h.session.id, { source: { kind: "model", profileId: "p", model: "m" }, serverId: "host", toolName: "source", label: "Map", bytes, signal: createHostAbortController().signal });
  const result = await instance.preview({ parameters: { pitch: 60 }, seed: 0, inputArtifactId: source.id });
  assert.equal(result.output.tracks[0]!.notes[0]!.duration, 1 / 1920);
  const restore = interceptStoredWrites(t, { beforeWrite(write) { if (write.key.endsWith(".midi.json")) throw new Error("synthetic publication failure"); } });
  await assert.rejects(instance.save(result.resultId)); restore();
  await deleteStoredSessionArtifacts(h.directory, h.session.id, { artifact: { kind: "midi", id: source.id }, scope: "version" }, () => {});
  await assert.rejects(readMidiArtifact(h.directory, h.session.id, source.id));
  const saved = await instance.recover(result.resultId);
  const stored = await readMidiArtifact(h.directory, h.session.id, saved.artifact.id);
  const parsed = parseStandardMidi(stored.bytes);
  assert.equal(parsed.ticksPerQuarterNote, 1920);
  const events = parsed.tracks[0]!.events.filter(event => event.type === "tempo" || event.type === "time_signature");
  assert.deepEqual(events, parseStandardMidi(bytes).tracks[0]!.events);
  assert.deepEqual((await instance.recover(result.resultId)).artifact.sha256, saved.artifact.sha256);
});

test("a saved generator retains its tempo and meter across previews, fresh runs and recovery", async t => {
  const h = await setup(t);
  const toolset = createInteractiveToolset({ ...h.authority, actor: { kind: "model", profileId: "p", model: "m" } });
  const call = async (name: string, args: unknown) => {
    const result = await toolset.callTool({ id: name, name, arguments: JSON.stringify(args) });
    assert.equal(result.failed, undefined, result.content);
    return JSON.parse(result.content);
  };
  const timing = { tempoBpm: 136.5, timeSignature: { numerator: 5, denominator: 4 } };
  const { artifactRef } = (await call("save_interactive_tool", { definition: { ...definition(), ...timing } })).artifacts[0];
  const generator = await createInteractiveToolInstance({ ...h.authority, toolArtifactId: artifactRef });
  t.after(() => generator.close());
  const preview = await generator.preview({ parameters: { pitch: 60 }, seed: 1 });
  assert.deepEqual(preview.output, output);
  assert.deepEqual(preview.midiFile.globalEvents, [
    { type: "tempo", tick: 0, microsecondsPerQuarterNote: 439560 },
    { type: "time_signature", tick: 0, numerator: 5, denominatorPower: 2, clocksPerMetronomeClick: 24, thirtySecondNotesPerQuarter: 8 },
  ]);
  for (const pitch of [64, 67]) {
    const run = await call("run_interactive_tool", { artifactRef, parameters: { pitch }, seed: 1 });
    const saved = run.artifacts[0];
    const receipt = await readToolRunReceipt(h.directory, h.session.id, run.runId);
    assert.deepEqual(receipt.midiFile, preview.midiFile);
    const { parsed } = await readMidiArtifact(h.directory, h.session.id, saved.artifactRef);
    assert.deepEqual(parsed.timing, { ...timing, tempoEventCount: 1, timeSignatureEventCount: 1 });
    assert.equal(parsed.parts[0]!.id, "track-1-channel-1");
    assert.deepEqual(saved.timing, parsed.timing);
    assert.deepEqual(saved.parts.map((part: { id: string }) => part.id), parsed.parts.map(part => part.id));
    assert.equal(parsed.notes[0]!.pitch, pitch);
    const recovered = await call("run_interactive_tool", { artifactRef, recoverRunId: run.runId });
    assert.deepEqual(recovered.artifacts, run.artifacts);
  }
});

test("invalid timing and overrides of a transformer's source map fail before definition storage", async t => {
  const h = await setup(t, { run: async () => output });
  const toolset = createInteractiveToolset({ ...h.authority, actor: { kind: "mcp", clientId: "client", clientName: "Test" } });
  for (const extra of [
    { inputKind: "midi", tempoBpm: 136 }, { inputKind: "midi", timeSignature: { numerator: 4, denominator: 4 } },
    { tempoBpm: "136" }, { tempoBpm: 1 }, { timeSignature: { numerator: 0, denominator: 4 } },
    { timeSignature: { numerator: 3, denominator: 3 } }, { timeSignature: { numerator: 4, denominator: 4, tick: 1 } },
  ]) {
    const result = await toolset.callTool({ id: "save", name: "save_interactive_tool",
      arguments: JSON.stringify({ definition: { ...definition(), ...extra } }) });
    assert.equal(result.failed, true);
  }
  assert.deepEqual(await listToolArtifacts(h.directory, h.session.id), [h.tool]);
});

test("generator preview uses the saved tick grid", async t => {
  const raw = { durationBeats: 1.0002, tracks: [{ name: "Rounded", channel: 1, notes: [{ pitch: 60, velocity: 90, startTime: 0.0006, duration: 0.5001 }] }] };
  const h = await setup(t, { run: async () => raw });
  const result = await h.instance.preview({ parameters: { pitch: 60 }, seed: 0 });
  const saved = await h.instance.save(result.resultId);
  const parsed = (await readMidiArtifact(h.directory, h.session.id, saved.artifact.id)).parsed;
  assert.deepEqual(parsed.timing, { tempoEventCount: 0, timeSignatureEventCount: 0 });
  assert.equal(result.output.durationBeats, parsed.durationBeats);
  assert.deepEqual(result.output.tracks[0]!.notes, parsed.notes);
});


test("model and MCP tool runs reject unsupported MIDI before execution or receipt publication", async t => {
  let calls = 0;
  const h = await setup(t, { run: async () => { calls++; return output; } });
  const transform = await h.save({ ...definition(), inputKind: "midi" });
  const bytes = midiBytes({ tracks: [[...event(0, 0xb0, 74, 100), ...noteTrack()]] });
  const source = await saveMidiArtifact(h.directory, h.session.id, { source: { kind: "model", profileId: "p", model: "m" }, serverId: "host", toolName: "source", label: "Expression", bytes, signal: createHostAbortController().signal });
  for (const actor of [{ kind: "model", profileId: "p", model: "m" } as const, { kind: "mcp", clientId: "client", clientName: "Test" } as const]) {
    const toolset = createInteractiveToolset({ ...h.authority, actor });
    const result = await toolset.callTool({ id: "run", name: "run_interactive_tool", arguments: JSON.stringify({ artifactRef: transform.id, parameters: { pitch: 60 }, seed: 0, inputArtifactRef: source.id }) });
    assert.equal(result.failed, true);
    assert.match(JSON.parse(result.content).error, /controller events/);
  }
  assert.equal(calls, 0); assert.deepEqual(await listToolRunReceipts(h.directory, h.session.id), []);
});


test("BOM-only generated names produce a stable valid preview that saves exactly", async t => {
  const h = await setup(t);
  const raw = { durationBeats: 2, tracks: ["\uFEFF", "\uFEFF\uFEFF", "\uFEFFKeys"].map((name, i) => ({ name, channel: i + 1,
    notes: [{ pitch: 60 + i, startTime: 0, duration: 1, velocity: 90 }] })) };
  const tool = await h.save({ ...definition(), source: `function generate() { return ${JSON.stringify(raw)}; }` });
  const instance = await createInteractiveToolInstance({ ...h.authority, toolArtifactId: tool.id }); t.after(() => instance.close());
  const result = await instance.preview({ parameters: { pitch: 60 }, seed: 0 });
  assert.deepEqual(result.output.tracks.map(track => track.name), ["Track 1", "Track 2", "Keys"]);
  const saved = await instance.save(result.resultId);
  const encoded = parseStandardMidi((await readMidiArtifact(h.directory, h.session.id, saved.artifact.id)).bytes);
  assert.deepEqual(encoded.tracks.map(track => track.name), result.output.tracks.map(track => track.name));
  assert.equal((await instance.recover(result.resultId)).artifact.sha256, saved.artifact.sha256);
});

test("transform algorithms receive source PPQN while generator algorithms receive 960", async t => {
  const h = await setup(t);
  const transform = await h.save({ ...definition(), inputKind: "midi", source: `function generate({input,timing}) {
    input.tracks[0].notes[0].duration = 0.5 + 1 / timing.ticksPerQuarterNote;
    return input;
  }` });
  const instance = await createInteractiveToolInstance({ ...h.authority, toolArtifactId: transform.id }); t.after(() => instance.close());
  for (const ppq of [480, 960]) {
    const source = await saveMidiArtifact(h.directory, h.session.id, { source: { kind: "model", profileId: "p", model: "m" },
      serverId: "host", toolName: "source", label: "Same notes", signal: createHostAbortController().signal,
      bytes: midiBytes({ division: ppq, tracks: [noteTrack({ durationTicks: ppq })] }) });
    const result = await instance.preview({ parameters: { pitch: 60 }, seed: 0, inputArtifactId: source.id });
    assert.equal(result.output.tracks[0]!.notes[0]!.duration, 0.5 + 1 / ppq);
    const saved = await instance.save(result.resultId);
    assert.equal((await readMidiArtifact(h.directory, h.session.id, saved.artifact.id)).parsed.ticksPerQuarterNote, ppq);
  }
  const generator = await h.save({ ...definition(), source: `function generate({timing}) {
    return { durationBeats:1, tracks:[{name:"Tick",channel:1,notes:[{pitch:60,velocity:90,startTime:0,duration:1/timing.ticksPerQuarterNote}]}] };
  }` });
  const generated = await createInteractiveToolInstance({ ...h.authority, toolArtifactId: generator.id }); t.after(() => generated.close());
  assert.equal((await generated.preview({ parameters: { pitch: 60 }, seed: 0 })).output.tracks[0]!.notes[0]!.duration, 1 / 960);
});
