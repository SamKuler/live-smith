import type { ArtifactRef } from '../../src/agent/artifact-contracts.js';
import assert from "node:assert/strict";
import test from "node:test";
import { captureParameterDevice } from "../../src/live/device-parameters.js";
import { readSessionArtifactDeletions, isSessionArtifactDeleted, recordSessionArtifactDeletions } from "../../src/storage/artifact-deletions.js";
import { deleteStoredSessionArtifacts, reconcileSessionArtifactDeletions } from "../../src/storage/delete-artifacts.js";
import { inspectMidiArtifacts, readMidiArtifact, saveMidiArtifact, publishToolMidiArtifact } from "../../src/storage/midi-artifacts.js";
import { listSavedAudioArtifacts, readSessionAudioArtifact, savePluginAudioArtifact } from "../../src/storage/audio-artifacts.js";
import { listAudioAssets } from "../../src/storage/audio-assets.js";
import { loadAudioJob } from "../../src/storage/audio-jobs.js";
import { cloneLibraryMaterial, inspectLibraryMaterial, saveLibraryMaterial } from "../../src/storage/material-library.js";
import { listDeviceParameterArtifacts, readDeviceParameterArtifact, saveDeviceParameterArtifact } from "../../src/storage/device-parameter-artifacts.js";
import { listToolArtifacts, listToolPresets, readToolArtifact, readToolRunReceipt, saveToolArtifact, saveToolPreset, saveToolRunReceipt } from "../../src/storage/tool-artifacts.js";
import { listStoredEntries, storedEntry, writeStoredBytes } from "../../src/storage/sqlite.js";
import { StorageCommitOutcomeUnknownError, withStorageTransaction } from "../../src/storage/persistence.js";
import type { ToolDefinition } from "../../src/tools/contracts.js";
import { midiBytes, noteTrack } from "../attachments/support/midi-test-helpers.js";
import { deviceParameterFixture } from "../live/support/device-parameter-fixture.js";
import { audioStorageHarness, generationJobCases, waveBytes } from "./support/audio-storage-test-helpers.js";
import { interceptStoredWrites } from "./support/sqlite-fault-test-helpers.js";

const actor = { kind: "model", profileId: "profile", model: "model" } as const;
const source = { pluginId: "local-test", serverId: "local", toolName: "render", label: "Take" };
const bytes = midiBytes({ tracks: [noteTrack()] });
const assertCurrent = () => {};
const definition: ToolDefinition = { name: "Pattern", description: "Creates notes.", inputKind: "none", html: "<button>Run</button>",
  source: "function generate(){return {durationBeats:1,tracks:[{name:'Piano',channel:1,notes:[{pitch:60,startTime:0,duration:1,velocity:80}]}]}}",
  parametersSchema: { type: "object", properties: {}, additionalProperties: false }, defaults: {} };
async function setup(t: test.TestContext) {
  const h = await audioStorageHarness(t, generationJobCases[0]!.input);
  return { ...h, midi: (revisionOf?: string) => saveMidiArtifact(h.storage, h.session.id, { ...source, bytes, signal: h.signal, ...(revisionOf ? { revisionOf } : {}) }),
    remove: (kind: ArtifactRef["kind"], id: string, scope: "version" | "group" = "version") =>
      deleteStoredSessionArtifacts(h.storage, h.session.id, { artifact: { kind, id }, scope }, assertCurrent) };
}

test("deletion removes exact MIDI versions, preserves version allocation, and then deletes the full work", async t => {
  const h = await setup(t);
  const first = await h.midi(); const second = await h.midi(first.id);
  assert.deepEqual(await h.remove("midi", second.id), [{ kind: "midi", id: second.id }]);
  await assert.rejects(readMidiArtifact(h.storage, h.session.id, second.id));
  assert.deepEqual((await inspectMidiArtifacts(h.storage, h.session.id)).artifacts.map(a => a.id), [first.id]);
  const third = await h.midi(first.id);
  assert.equal(third.version?.number, 3);
  await h.remove("midi", first.id, "group");
  assert.deepEqual(await inspectMidiArtifacts(h.storage, h.session.id), { artifacts: [], unavailableCount: 0 });
  assert.equal((await readSessionArtifactDeletions(h.storage, h.session.id)).length, 3);
  await assert.rejects(h.midi(first.id));
});

test("favorites survive deletion and explicit reuse gets a fresh, deduplicated Session copy", async t => {
  const h = await setup(t); const original = await h.midi();
  const favorite = await saveLibraryMaterial(h.storage, { sessionId: h.session.id, artifact: { kind: "midi", id: original.id }, signal: h.signal, assertCurrent });
  await h.remove("midi", original.id);
  assert.equal((await inspectLibraryMaterial(h.storage, favorite.id, h.signal)).entry.id, favorite.id);
  const use = () => cloneLibraryMaterial(h.storage, { id: favorite.id, sessionId: h.session.id, signal: h.signal, assertCurrent });
  const copy = await use(); await h.remove("midi", copy.id);
  const next = await use(); assert.notEqual(next.id, copy.id); assert.deepEqual(await use(), next);
  assert.deepEqual((await readMidiArtifact(h.storage, h.session.id, next.id)).bytes, bytes);
});

test("audio output deletion leaves jobs readable, preserves siblings and rejects replayed publication", async t => {
  const h = await setup(t);
  const audio = await h.saveResult("music");
  const plugin = await savePluginAudioArtifact(h.storage, h.session.id, { ...source, bytes: waveBytes(), format: "wav", signal: h.signal, revisionOf: { kind: "audio", id: audio.id } });
  const favorite = await saveLibraryMaterial(h.storage, { sessionId: h.session.id, artifact: { kind: "audio", id: audio.id }, signal: h.signal, assertCurrent });
  await h.remove("audio", audio.id);
  assert.deepEqual((await loadAudioJob(h.storage, h.session.id, h.job.id)).outputAssets, []);
  assert.deepEqual(await listAudioAssets(h.storage, h.session.id), []);
  assert.deepEqual((await listSavedAudioArtifacts(h.storage, h.session.id)).map(a => a.id), [plugin.id]);
  await assert.rejects(readSessionAudioArtifact(h.storage, h.session.id, audio.id));
  await assert.rejects(h.save("music"), /deleted/);
  assert.equal((await inspectLibraryMaterial(h.storage, favorite.id, h.signal)).entry.kind, "audio");
  const third = await savePluginAudioArtifact(h.storage, h.session.id, { ...source, bytes: waveBytes(), format: "wav", signal: h.signal, revisionOf: { kind: "audio", id: plugin.id } });
  assert.equal(third.version.number, 3);
  await h.remove("audio", plugin.id, "group");
  assert.deepEqual(await listSavedAudioArtifacts(h.storage, h.session.id), []);
});

test("tool deletion removes definitions and presets while saved MIDI remains independently usable", async t => {
  const h = await setup(t); const tool = await saveToolArtifact(h.storage, h.session.id, { definition, actor });
  await saveToolPreset(h.storage, h.session.id, tool.id, { name: "Default", parameters: {}, seed: 1 });
  const receipt = await saveToolRunReceipt(h.storage, h.session.id, { id: "run_one", toolArtifactId: tool.id,
    outputMidiId: "midi_output", outputLabel: "Output", parameters: {}, seed: 1, input: null, midiFile: { version: 1, ticksPerQuarterNote: 960, globalEvents: [] },
    output: { durationBeats: 1, tracks: [{ name: "Piano", channel: 1, notes: [{ pitch: 60, startTime: 0, duration: 1, velocity: 80 }] }] } });
  const { artifact: output } = await publishToolMidiArtifact(h.storage, h.session.id, { id: "midi_output", toolArtifactId: tool.id, runId: "run_one", label: "Output", bytes, signal: h.signal, assertCurrent });
  const revision = await saveToolArtifact(h.storage, h.session.id, { definition, actor, revisionOf: tool.id });
  await h.remove("tool", revision.id);
  assert.equal((await saveToolArtifact(h.storage, h.session.id, { definition, actor, revisionOf: tool.id })).version.number, 3);
  await h.remove("tool", tool.id, "group");
  assert.deepEqual(await listToolArtifacts(h.storage, h.session.id), []);
  await assert.rejects(readToolArtifact(h.storage, h.session.id, tool.id));
  await assert.rejects(listToolPresets(h.storage, h.session.id, tool.id));
  assert.deepEqual((await readMidiArtifact(h.storage, h.session.id, output.id)).bytes, bytes);
  await assert.rejects(publishToolMidiArtifact(h.storage, h.session.id, { id: "midi_pending", toolArtifactId: tool.id, runId: "run_pending", label: "Pending", bytes, signal: h.signal, assertCurrent }), /deleted/);
  await h.remove("midi", output.id);
  assert.deepEqual(await readToolRunReceipt(h.storage, h.session.id, receipt.id), receipt);
  await assert.rejects(publishToolMidiArtifact(h.storage, h.session.id, { id: output.id, toolArtifactId: tool.id, runId: "run_one", label: "Output", bytes, signal: h.signal, assertCurrent }), /deleted/);
});

test("parameter deletion preserves sibling snapshots and their monotonic version numbers", async t => {
  const h = await setup(t); const fixture = deviceParameterFixture();
  const snapshot = await captureParameterDevice(fixture.context, fixture.target);
  const save = (revisionOf?: string) => saveDeviceParameterArtifact(h.storage, h.session.id, { ...snapshot, label: "Synth", source: { kind: "captured" }, signal: h.signal, ...(revisionOf ? { revisionOf } : {}) });
  const first = await save(); const second = await save(first.id);
  await h.remove("device-parameters", second.id);
  assert.equal((await save(first.id)).version.number, 3);
  await h.remove("device-parameters", first.id, "group");
  assert.deepEqual(await listDeviceParameterArtifacts(h.storage, h.session.id), []);
  await assert.rejects(readDeviceParameterArtifact(h.storage, h.session.id, first.id));
});

test("published deletion hides a whole work through cleanup failure and retries release its references", async t => {
  const h = await setup(t); const first = await h.midi(); const second = await h.midi(first.id);
  const restore = interceptStoredWrites(t, { beforeDelete(key) { if (key.endsWith(`${first.id}.mid`)) throw new Error("disk failure"); } });
  await assert.rejects(h.remove("midi", first.id, "group"), StorageCommitOutcomeUnknownError); restore();
  assert.ok(await storedEntry(h.storage, `live-smith-midi/${h.session.id}/${first.id}.mid`));
  assert.deepEqual(await inspectMidiArtifacts(h.storage, h.session.id), { artifacts: [], unavailableCount: 0 });
  await assert.rejects(readMidiArtifact(h.storage, h.session.id, second.id));
  await reconcileSessionArtifactDeletions(h.storage, h.session.id);
  await reconcileSessionArtifactDeletions(h.storage, h.session.id);
  assert.deepEqual(await listStoredEntries(h.storage, `live-smith-midi/${h.session.id}`), []);
});

test("invalid ownership and expired publication authority leave the selected artifact intact", async t => {
  const h = await setup(t); const midi = await h.midi();
  await assert.rejects(deleteStoredSessionArtifacts(h.storage, "unknown_session", { artifact: { kind: "midi", id: midi.id }, scope: "version" }, assertCurrent));
  await assert.rejects(deleteStoredSessionArtifacts(h.storage, h.session.id, { artifact: { kind: "midi", id: midi.id }, scope: "version" }, () => { throw new Error("Set changed"); }), /Set changed/);
  assert.equal(await isSessionArtifactDeleted(h.storage, h.session.id, { kind: "midi", id: midi.id }), false);
  assert.deepEqual((await readMidiArtifact(h.storage, h.session.id, midi.id)).bytes, bytes);
  assert.deepEqual(await readSessionArtifactDeletions(undefined, h.session.id), []);
});

test("audio and tool favorites remain reusable after their Session copies are deleted", async t => {
  const h = await setup(t);
  const audio = await savePluginAudioArtifact(h.storage, h.session.id, { ...source, bytes: waveBytes(), format: "wav", signal: h.signal });
  const tool = await saveToolArtifact(h.storage, h.session.id, { definition, actor });
  for (const artifact of [{ kind: "audio" as const, id: audio.id }, { kind: "tool" as const, id: tool.id }]) {
    const favorite = await saveLibraryMaterial(h.storage, { sessionId: h.session.id, artifact, signal: h.signal, assertCurrent });
    const use = () => cloneLibraryMaterial(h.storage, { sessionId: h.session.id, id: favorite.id, signal: h.signal, assertCurrent });
    const first = await use(); await h.remove(first.kind, first.id);
    const second = await use(); assert.notEqual(second.id, first.id); assert.deepEqual(await use(), second);
    if (second.kind === "tool") assert.deepEqual((await readToolArtifact(h.storage, h.session.id, second.id)).definition, definition);
    else assert.deepEqual((await readSessionAudioArtifact(h.storage, h.session.id, second.id)).bytes, waveBytes());
  }
});

test("startup reconciles remaining artifact references once while retaining deletion and application history", async t => {
  const h = await setup(t);
  const deleted = [
    ...Array.from({ length: 1000 }, (_, index) => ({ kind: "tool" as const, id: `tool_removed_${index}` })),
    { kind: "midi" as const, id: "midi_partial" },
    { kind: "audio" as const, id: "asset_partial" },
    { kind: "audio" as const, id: "audio_artifact_partial" },
    { kind: "device-parameters" as const, id: "parameters_partial" },
    { kind: "tool" as const, id: "tool_partial" },
  ];
  await withStorageTransaction(h.storage, transaction => recordSessionArtifactDeletions(transaction, h.storage, h.session.id,
    deleted.map(artifact => ({ artifact, version: { groupId: artifact.id, number: 1 } })), assertCurrent));
  const remaining = [
    `live-smith-midi/${h.session.id}/midi_partial.mid`,
    `live-smith-audio/${h.session.id}/asset_partial.asset.json`,
    `live-smith-audio-artifacts/${h.session.id}/audio_artifact_partial.audio`,
    `live-smith-device-parameters/${h.session.id}/parameters_partial.json`,
    `live-smith-tool-artifacts/${h.session.id}/presets/tool_partial/preset_one.jsonl`,
  ];
  const retained = [
    `live-smith-tool-artifacts/${h.session.id}/runs/run_old.jsonl`,
    `live-smith-device-parameters/${h.session.id}/applications/application_old.json`,
    `live-smith-tool-artifacts/${h.session.id}/definitions/tool_active.json`,
    "live-smith-tool-artifacts/other_session/definitions/tool_partial.json",
  ];
  for (const key of [...remaining, ...retained]) await writeStoredBytes(h.storage, key, new Uint8Array([1]));
  const deletions: string[] = [];
  const restore = interceptStoredWrites(t, { beforeDelete(key) { deletions.push(key); } });
  await reconcileSessionArtifactDeletions(h.storage, h.session.id);
  assert.ok(deletions.length > 0);
  for (const key of remaining) assert.equal(await storedEntry(h.storage, key), undefined);
  for (const key of retained) assert.ok(await storedEntry(h.storage, key));
  deletions.length = 0;
  await reconcileSessionArtifactDeletions(h.storage, h.session.id);
  await reconcileSessionArtifactDeletions(h.storage, h.session.id);
  assert.deepEqual(deletions, []);
  restore();
  assert.equal((await readSessionArtifactDeletions(h.storage, h.session.id)).length, deleted.length);
});
