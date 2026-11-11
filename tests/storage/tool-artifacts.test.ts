import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execPath } from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { sessionSummaries } from "../../src/app/context/session-context.js";
import { createSessionLifecycle } from "../../src/app/session/session-lifecycle.js";
import { createHostAbortController } from "../../src/runtime/host.js";
import { deleteSessionMidiArtifacts, saveMidiArtifact } from "../../src/storage/midi-artifacts.js";
import { StorageCommitOutcomeUnknownError, withStorageTransaction } from "../../src/storage/persistence.js";
import { readSessionStorageUsage } from "../../src/storage/session-usage.js";
import { createSession, deleteSession, setSessionArchived } from "../../src/storage/sessions.js";
import { listStoredEntries, removeStoredEntry, readStoredBytes, writeStoredBytes } from "../../src/storage/sqlite.js";
import {
  completeToolRunReceipt, deleteToolPreset, listToolArtifacts, listToolPresets, listToolRunReceipts,
  readToolArtifact, readToolPreset, readToolRunReceipt, saveToolArtifact, saveToolPreset, saveToolRunReceipt,
  TOOL_ARTIFACT_ROOT, type SaveToolRunReceiptInput,
} from "../../src/storage/tool-artifacts.js";
import { parseToolDefinition, TOOL_DEFINITION_LIMITS, type ToolDefinition } from "../../src/tools/contracts.js";
import { parseToolParameterSchema, TOOL_PARAMETER_LIMITS } from "../../src/tools/parameters.js";
import { midiBytes, noteTrack } from "../attachments/support/midi-test-helpers.js";
import { interceptStoredWrites } from "./support/sqlite-fault-test-helpers.js";

const actor = { kind: "model", profileId: "profile", model: "test-model" } as const;

function definition(): ToolDefinition {
  return {
    name: "Arpeggiator", description: "Applies a pattern to source notes.", inputKind: "midi",
    html: "<!doctype html><button>Play</button>", source: "function generate({input}) { return input; }",
    parametersSchema: { type: "object", additionalProperties: false, required: ["chords", "swing"], properties: {
      chords: { type: "array", minItems: 1, maxItems: 8, items: {
        type: "object", required: ["notes", "style"], additionalProperties: false, properties: {
          notes: { type: "array", items: { type: "integer", minimum: 0, maximum: 127 } },
          style: { type: "string", enum: ["up", "down"], minLength: 2, maxLength: 4, default: "up" },
        },
      } },
      swing: { type: "number", exclusiveMinimum: 0, exclusiveMaximum: 1, multipleOf: 0.1 },
    } },
    defaults: { chords: [{ notes: [60, 64, 67], style: "up" }], swing: 0.3 },
  };
}

async function setup(t: test.TestContext) {
  const directory = await fs.mkdtemp(join(tmpdir(), "live-smith-tool-artifacts-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const newSession = (transient = false) => createSession(directory, {
    title: "", projectKey: "set", scope: { kind: "track", identity: "10", label: "Synth" },
  }, { transient });
  const session = await newSession(true);
  const save = (value = definition(), revisionOf?: string) => saveToolArtifact(directory, session.id, {
    definition: value, actor, ...(revisionOf === undefined ? {} : { revisionOf }),
  });
  return { directory, session, newSession, save };
}

test("definition admission accepts nested JSON and enforces types, constraints and resource bounds", () => {
  const original = definition();
  assert.deepEqual(parseToolDefinition(original), original);
  const invalid = [
    { ...original, defaults: { ...original.defaults, swing: 0.35 } },
    { ...original, defaults: { ...original.defaults, swing: 1 } },
    { ...original, defaults: { ...original.defaults, chords: [{ notes: [128], style: "up" }] } },
    { ...original, defaults: { ...original.defaults, chords: [{ notes: [60], style: "top" }] } },
    { ...original, defaults: { ...original.defaults, chords: [{ notes: [60], style: "up", unknown: true }] } },
    { ...original, defaults: { ...original.defaults, chords: [{ notes: [60] }] } },
    { ...original, source: " " },
    { ...original, source: "é".repeat(TOOL_DEFINITION_LIMITS.sourceBytes / 2 + 1) },
    { ...original, html: "a".repeat(TOOL_DEFINITION_LIMITS.htmlBytes), source: "b".repeat(TOOL_DEFINITION_LIMITS.sourceBytes) },
    { ...original, credentials: "never-stored" },
  ];
  for (const input of invalid) assert.throws(() => parseToolDefinition(input));
  assert.throws(() => parseToolDefinition({ ...original, defaults: { undefined: undefined } }));
  const missingIndex = [60, , 67];
  assert.throws(() => parseToolDefinition({ ...original, defaults: { chords: [{ notes: missingIndex, style: "up" }], swing: 0.3 } }));
});

test("schema admission rejects unsupported or malformed keywords without echoing author data", () => {
  const rejection = /Interactive tool parameter schema is invalid or exceeds its limits/;
  for (const schema of [
    { type: ["object", "string"] }, { type: "object", $ref: "https://example.invalid/sensitive" },
    { type: "object", oneOf: [{ type: "object" }] },
    { type: "object", required: ["same", "same"] },
    { type: "object", properties: { value: { type: "string", format: "email" } } },
    { type: "object", properties: { value: { type: "string", pattern: "sensitive" } } },
    { type: "object", properties: { value: { type: "array", items: [{ type: "string" }] } } },
    { type: "object", properties: { value: { type: "number", multipleOf: 0 } } },
    { type: "object", properties: { value: { type: "integer", minimum: 1, default: 0 } } },
    { type: "object", description: "a".repeat(TOOL_PARAMETER_LIMITS.schemaBytes) },
    { type: "object", properties: Object.fromEntries(Array.from(
      { length: TOOL_PARAMETER_LIMITS.schemaNodes }, (_, index) => [index, { type: "null" }],
    )) },
  ]) assert.throws(() => parseToolParameterSchema(schema), { message: rejection });
  let deep = { type: "object" };
  for (let index = 0; index < TOOL_PARAMETER_LIMITS.schemaDepth; index++) deep = { type: "object", ...{ properties: { deep } } };
  assert.throws(() => parseToolParameterSchema(deep), { message: rejection });
  assert.deepEqual(parseToolDefinition({
    ...definition(), parametersSchema: { type: "object", additionalProperties: { type: "boolean" } }, defaults: { switch: true },
  }).defaults, { switch: true });
});

test("immutable tool revisions persist transient Sessions and allocate concurrent sibling numbers", async t => {
  const h = await setup(t);
  const original = definition();
  const admission = h.save(original);
  original.source = "function generate() { return null; }";
  const first = await admission;
  assert.deepEqual(first.version, { groupId: first.id, number: 1 });
  const [second, third] = await Promise.all([
    h.save({ ...definition(), name: "Piano revision" }, first.id),
    h.save({ ...definition(), name: "Synth revision" }, first.id),
  ]);
  assert.deepEqual([second.version.number, third.version.number].sort(), [2, 3]);
  assert.equal(second.version.derivedFromId, first.id);
  assert.equal(third.version.derivedFromId, first.id);
  const fourth = await h.save({ ...definition(), name: "Branched revision" }, second.id);
  assert.deepEqual(fourth.version, { groupId: first.id, number: 4, derivedFromId: second.id });
  assert.deepEqual((await readToolArtifact(h.directory, h.session.id, first.id)).definition, definition());
  assert.deepEqual(await withStorageTransaction(h.directory, () => sessionSummaries(h.directory, [h.session])),
    [{ ...h.session, hasContent: true }]);

  const other = await h.newSession();
  await assert.rejects(readToolArtifact(h.directory, other.id, first.id), /unavailable/);
  await assert.rejects(saveToolArtifact(h.directory, other.id, { definition: definition(), actor, revisionOf: first.id }), /existing tool version/);
  await assert.rejects(saveToolArtifact(h.directory, "missing", { definition: definition(), actor }), /owning Session/);
  await assert.rejects(h.save({ ...definition(), source: "" }), /require HTML and algorithm source/);
  assert.equal((await listToolArtifacts(h.directory, h.session.id)).length, 4);
});

test("preset reads and mutations bind the exact revision and archive state", async t => {
  const h = await setup(t);
  const first = await h.save(), second = await h.save(definition(), first.id);
  const parameters = definition().defaults;
  const admission = saveToolPreset(h.directory, h.session.id, first.id, { name: "Rising", parameters, seed: 17 });
  parameters.swing = 0.7;
  const preset = await admission;
  const { id, name, toolArtifactId, createdAt, updatedAt } = preset;
  assert.deepEqual(await listToolPresets(h.directory, h.session.id, first.id), [{ id, name, toolArtifactId, createdAt, updatedAt }]);
  assert.deepEqual(await listToolPresets(h.directory, h.session.id, second.id), []);
  assert.deepEqual(await readToolPreset(h.directory, h.session.id, first.id, id), { ...preset, parameters: definition().defaults });
  await assert.rejects(readToolPreset(h.directory, h.session.id, second.id, id), /unavailable for this tool version/);
  await assert.rejects(saveToolPreset(h.directory, h.session.id, second.id, { id, name, parameters, seed: 9 }), /unavailable for this tool version/);
  assert.equal(await deleteToolPreset(h.directory, h.session.id, second.id, id), false);

  await assert.rejects(saveToolPreset(h.directory, h.session.id, first.id, { name, parameters: { swing: 0 }, seed: 1 }), /match this version/);
  const revised = await saveToolPreset(h.directory, h.session.id, first.id, { id, name: "Revised", parameters, seed: 0xffffffff });
  assert.deepEqual(await readToolPreset(h.directory, h.session.id, first.id, id), revised);
  assert.equal(revised.createdAt, createdAt);
  await setSessionArchived(h.directory, h.session.id, true);
  assert.deepEqual(await readToolPreset(h.directory, h.session.id, first.id, id), revised);
  await assert.rejects(deleteToolPreset(h.directory, h.session.id, first.id, id), /owning Session/);
  await setSessionArchived(h.directory, h.session.id, false);
  assert.equal(await deleteToolPreset(h.directory, h.session.id, first.id, id), true);
  assert.deepEqual(await listToolPresets(h.directory, h.session.id, first.id), []);
});

test("a receipt atomically owns the actual note input and source across restart and source removal", async t => {
  const h = await setup(t);
  const tool = await h.save();
  const midi = await saveMidiArtifact(h.directory, h.session.id, {
    source: actor, serverId: "host", toolName: "save_midi_artifact", label: "Original",
    bytes: midiBytes({ tracks: [noteTrack({ pitch: 60 })] }), signal: createHostAbortController().signal,
  });
  const input = { durationBeats: 1, tracks: [{ name: "Original", channel: 1, notes: [
    { pitch: 60, startTime: 0, duration: 1, velocity: 90 },
  ] }] };
  const output = { ...input, tracks: [{ ...input.tracks[0]!, notes: [{ ...input.tracks[0]!.notes[0]!, pitch: 64 }] }] };
  const request: SaveToolRunReceiptInput = {
    id: "run-1", toolArtifactId: tool.id, outputMidiId: "midi-fixed", outputLabel: "Result", seed: 23,
    parameters: definition().defaults, input, output, inputSource: { kind: "artifact", id: midi.id },
  };
  const admission = saveToolRunReceipt(h.directory, h.session.id, request);
  output.tracks[0]!.notes[0]!.pitch = 67;
  const pending = await admission;
  assert.equal(pending.output.tracks[0]!.notes[0]!.pitch, 64);
  assert.equal(pending.status, "pending");
  assert.deepEqual(pending.toolVersion, tool.version);
  assert.equal(pending.definitionSha256, tool.sha256);
  assert.equal(pending.protocolVersion, 1);
  assert.deepEqual(await listToolRunReceipts(h.directory, h.session.id), [{
    id: pending.id, toolArtifactId: tool.id, outputMidiId: request.outputMidiId, outputLabel: request.outputLabel,
    status: "pending", createdAt: pending.createdAt,
  }]);
  await assert.rejects(saveToolRunReceipt(h.directory, h.session.id, request), /different saved snapshot/);
  await assert.rejects(saveToolRunReceipt(h.directory, h.session.id, { ...request, output: pending.output, outputLabel: "Different" }), /different saved snapshot/);
  const same = { ...request, output: pending.output, parameters: { swing: 0.3, chords: definition().defaults.chords! } };
  assert.deepEqual(await saveToolRunReceipt(h.directory, h.session.id, same), pending);
  await saveToolPreset(h.directory, h.session.id, tool.id, { name: "Restart preset", parameters: request.parameters, seed: 1 });

  await deleteSessionMidiArtifacts(h.directory, h.session.id);
  const restart = `
    import {listToolArtifacts, readToolArtifact, listToolPresets, readToolPreset, readToolRunReceipt}
      from './src/storage/tool-artifacts.ts';
    const [directory, sessionId, runId] = process.argv.slice(1);
    const [tool] = await listToolArtifacts(directory, sessionId);
    const [preset] = await listToolPresets(directory, sessionId, tool.id);
    console.log(JSON.stringify({
      tool: await readToolArtifact(directory, sessionId, tool.id),
      preset: await readToolPreset(directory, sessionId, tool.id, preset.id),
      receipt: await readToolRunReceipt(directory, sessionId, runId)
    }));
  `;
  const cwd = fileURLToPath(new URL("../../", import.meta.url));
  const reloaded = JSON.parse(execFileSync(execPath, ["--import", "tsx", "--input-type=module", "-e", restart, h.directory, h.session.id, pending.id], {
    cwd, encoding: "utf8",
  }));
  assert.deepEqual(reloaded.tool, { artifact: tool, definition: definition() });
  assert.equal(reloaded.preset.name, "Restart preset");
  assert.deepEqual(reloaded.receipt, pending);

  const definitionPath = `${TOOL_ARTIFACT_ROOT}/${h.session.id}/definitions/${tool.id}.json`;
  assert.equal(await removeStoredEntry(h.directory, definitionPath), true);
  assert.deepEqual(await listToolArtifacts(h.directory, h.session.id), [tool]);
  await assert.rejects(readToolArtifact(h.directory, h.session.id, tool.id), /unavailable or invalid/);
  const [first, second] = await Promise.all([
    completeToolRunReceipt(h.directory, h.session.id, pending.id),
    completeToolRunReceipt(h.directory, h.session.id, pending.id),
  ]);
  assert.deepEqual(first, { ...pending, status: "completed" });
  assert.deepEqual(first, second);
  assert.deepEqual(await saveToolRunReceipt(h.directory, h.session.id, same), first);
  assert.equal((await listToolRunReceipts(h.directory, h.session.id))[0]?.status, "completed");
  await assert.rejects(readToolRunReceipt(h.directory, (await h.newSession()).id, pending.id), /unavailable/);
});

test("tool content usage and both lifecycle cleanup paths account for the full Session subtree", async t => {
  const h = await setup(t);
  const normal = await h.save({ ...definition(), inputKind: "none" });
  const sibling = await h.newSession();
  await saveToolArtifact(h.directory, sibling.id, { actor, definition: definition() });
  await saveToolPreset(h.directory, h.session.id, normal.id, { name: "Keep", parameters: definition().defaults, seed: 1 });
  await saveToolRunReceipt(h.directory, h.session.id, {
    id: "run-1", toolArtifactId: normal.id, input: null,
    output: { durationBeats: 1, tracks: [{ name: "Output", channel: 1, notes: [
      { pitch: 64, startTime: 0, duration: 1, velocity: 90 },
    ] }] },
    parameters: definition().defaults, seed: 1, outputMidiId: "midi-fixed", outputLabel: "Result",
  });
  const before = await readSessionStorageUsage(h.directory);
  assert.equal(before.available, true);
  if (!before.available) throw new Error("Storage usage is unavailable");
  const row = before.sessions.find(({ id }) => id === h.session.id)!;
  const entries = await listStoredEntries(h.directory, `${TOOL_ARTIFACT_ROOT}/${h.session.id}`);
  assert.equal(row.mediaBytes, normal.byteLength);
  assert.equal(row.contentBytes, entries.reduce((sum, entry) => sum + entry.byteLength, Buffer.byteLength(JSON.stringify(h.session))));
  const lifecycle = createSessionLifecycle({ storageDirectory: h.directory,
    withSessionMutation: async (_id, _signal, operation) => operation(), notifySessionStateChanged() {} });
  await lifecycle.remove(h.session.id, createHostAbortController().signal, () => {});
  assert.deepEqual(await listStoredEntries(h.directory, `${TOOL_ARTIFACT_ROOT}/${h.session.id}`), []);
  assert.equal((await listToolArtifacts(h.directory, sibling.id)).length, 1);

  await deleteSession(h.directory, sibling.id);
  assert.equal((await listStoredEntries(h.directory, TOOL_ARTIFACT_ROOT)).length, 2);
  await lifecycle.reconcileStartupOrphans();
  assert.deepEqual(await listStoredEntries(h.directory, TOOL_ARTIFACT_ROOT), []);
  assert.deepEqual(await readSessionStorageUsage(h.directory), { available: true, sessions: [], media: [] });
});

test("committed source and receipt writes survive lost SQLite acknowledgements", async t => {
  const h = await setup(t);
  let interruptPath = "/versions/";
  const restore = interceptStoredWrites(t, {
    afterCommit(writes) {
      if (interruptPath && writes.some(({ key }) => key.includes(interruptPath))) {
        interruptPath = "";
        throw new Error("commit acknowledgement interrupted");
      }
    },
  });
  try {
    const savedDefinition = { ...definition(), inputKind: "none" as const };
    await assert.rejects(h.save(savedDefinition), StorageCommitOutcomeUnknownError);
    const [tool] = await listToolArtifacts(h.directory, h.session.id);
    assert.ok(tool);
    assert.deepEqual((await readToolArtifact(h.directory, h.session.id, tool.id)).definition, savedDefinition);

    const request: SaveToolRunReceiptInput = {
      id: "run-1", toolArtifactId: tool.id, input: null,
      output: { durationBeats: 1, tracks: [{ name: "Output", channel: 1, notes: [
        { pitch: 64, startTime: 0, duration: 1, velocity: 90 },
      ] }] },
      parameters: savedDefinition.defaults, seed: 1, outputMidiId: "midi-fixed", outputLabel: "Result",
    };
    interruptPath = "/runs/";
    await assert.rejects(saveToolRunReceipt(h.directory, h.session.id, request), StorageCommitOutcomeUnknownError);
    const pending = await saveToolRunReceipt(h.directory, h.session.id, request);
    assert.equal(pending.status, "pending");
    assert.equal((await listToolRunReceipts(h.directory, h.session.id)).length, 1);

    interruptPath = "/runs/";
    await assert.rejects(completeToolRunReceipt(h.directory, h.session.id, request.id), StorageCommitOutcomeUnknownError);
    assert.deepEqual(await completeToolRunReceipt(h.directory, h.session.id, request.id), { ...pending, status: "completed" });
  } finally { restore(); }
});


test("receipt timing settings are immutable, validated, and legacy attachment references decode only", async t => {
  const h = await setup(t);
  const tool = await h.save();
  const score = { durationBeats: 2, tracks: [{ name: "Keys", channel: 1, notes: [{ pitch: 60, startTime: 0, duration: 1, velocity: 90 }] }] };
  const request: SaveToolRunReceiptInput = { id: "run-map", toolArtifactId: tool.id, outputMidiId: "midi-map", outputLabel: "Map",
    seed: 0, parameters: definition().defaults, input: score, output: score, inputSource: { kind: "artifact", id: "midi-source" },
    midiFile: { version: 1, ticksPerQuarterNote: 1920, globalEvents: [{ type: "tempo", tick: 0, microsecondsPerQuarterNote: 500001 }] } };
  const pending = saveToolRunReceipt(h.directory, h.session.id, request);
  request.midiFile!.ticksPerQuarterNote = 960;
  const receipt = await pending;
  assert.equal(receipt.midiFile!.ticksPerQuarterNote, 1920);
  assert.deepEqual((await readToolRunReceipt(h.directory, h.session.id, receipt.id)).midiFile, receipt.midiFile);
  await assert.rejects(saveToolRunReceipt(h.directory, h.session.id, request), /different saved snapshot/);
  for (const midiFile of [
    { version: 2, ticksPerQuarterNote: 1920, globalEvents: [] },
    { version: 1, ticksPerQuarterNote: 32768, globalEvents: [] },
    { version: 1, ticksPerQuarterNote: 1920, globalEvents: [{ type: "tempo", tick: 0, microsecondsPerQuarterNote: 0 }] },
    { version: 1, ticksPerQuarterNote: 1920, globalEvents: [{ type: "tempo", tick: 1, microsecondsPerQuarterNote: 500000 }, { type: "tempo", tick: 0, microsecondsPerQuarterNote: 400000 }] },
  ]) await assert.rejects(saveToolRunReceipt(h.directory, h.session.id, { ...request, id: "invalid", midiFile } as SaveToolRunReceiptInput));
  await assert.rejects(saveToolRunReceipt(h.directory, h.session.id, { ...request, id: "attachment", inputSource: { kind: "attachment", id: "old-file" } } as unknown as SaveToolRunReceiptInput));
  // A legacy disk record remains readable without granting a new attachment input path.
  const key = `${TOOL_ARTIFACT_ROOT}/${h.session.id}/runs/${receipt.id}.jsonl`;
  const raw = await readStoredBytes(h.directory, key);
  assert.ok(raw);
  const lines = Buffer.from(raw).toString().trimEnd().split("\n");
  const snapshot = JSON.parse(lines[1]!); delete snapshot.midiFile;
  snapshot.inputSource = { kind: "attachment", id: "old-file" };
  await writeStoredBytes(h.directory, key, Buffer.from(`${lines[0]}\n${JSON.stringify(snapshot)}\n`));
  const legacy = await readToolRunReceipt(h.directory, h.session.id, receipt.id);
  assert.deepEqual(legacy.inputSource, snapshot.inputSource);
  assert.equal(legacy.midiFile, undefined);
  assert.deepEqual((await completeToolRunReceipt(h.directory, h.session.id, receipt.id)).inputSource, snapshot.inputSource);
});
