import { createInteractiveToolset } from "../../../src/app/tools/interactive-toolset.js";
import { listStoredEntries } from "../../../src/storage/sqlite.js";
import { sessionMutationFence } from "../../../src/app/session/session-fences.js";
import { sessionMutationFenceKey } from "../../../src/app/session/session-mutation-fence.js";
import { midiBytes, event, endTrack } from "../../attachments/support/midi-test-helpers.js";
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
import { writeStandardMidi } from "../../../src/attachments/midi-writer.js";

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
  const bytes = writeStandardMidi(output);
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
      bytes: writeStandardMidi(output), label: "Different", signal: createHostAbortController().signal, assertCurrent() {} }), /different/);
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

test("a transformer sees faithful overlapping and sub-tick input before normalizing writer-compatible output", async t => {
  const h = await setup(t);
  const bytes = midiBytes({ division: 1920, tracks: [[...event(1, 0x90, 60, 90), ...event(1, 0x90, 60, 95),
    ...event(1, 0x80, 60, 0), ...event(1, 0x80, 60, 0), ...endTrack(1916)]] });
  const source = await saveMidiArtifact(h.directory, h.session.id, { source: { kind: "model", profileId: "profile", model: "model" }, serverId: "host", toolName: "source", label: "Overlapping", bytes, signal: createHostAbortController().signal });
  const transform = await h.save({ ...definition(), inputKind: "midi", source: `function generate({input}) {
    if(input.tracks[0].notes[0].startTime !== 1/1920 || input.tracks[0].notes[1].startTime !== 2/1920) throw new Error('input changed');
    input.tracks[0].notes.forEach((note,i)=>{note.startTime=i*0.5;note.duration=0.25;});return input;
  }` });
  const instance = await createInteractiveToolInstance({ ...h.authority, toolArtifactId: transform.id }); t.after(() => instance.close());
  const preview = await instance.preview({ parameters: { pitch: 60 }, seed: 1, inputArtifactId: source.id });
  const saved = await instance.save(preview.resultId);
  assert.deepEqual((await readMidiArtifact(h.directory, h.session.id, saved.artifact.id)).parsed.notes.map(note => note.startTime), [0, 0.5]);
  const receipt = await readToolRunReceipt(h.directory, h.session.id, preview.resultId);
  assert.deepEqual(receipt.input!.tracks[0]!.notes.map(note => note.startTime), [1/1920, 2/1920]);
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
    input: null, output: result.output, outputMidiId: "midi_recover_queued", outputLabel: "Queued",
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
    bytes: writeStandardMidi(output), signal: createHostAbortController().signal,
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
