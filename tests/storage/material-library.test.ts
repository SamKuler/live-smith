import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { Buffer } from "node:buffer";
import { access, readdir, rename } from "node:fs/promises";
import test from "node:test";
import { execPath } from "node:process";
import { fileURLToPath } from "node:url";

import { readSessionArtifact } from "../../src/app/session/session-artifacts.js";
import { createSessionLifecycle } from "../../src/app/session/session-lifecycle.js";
import { sessionMutationFence } from "../../src/app/session/session-fences.js";
import { sessionMutationFenceKey } from "../../src/app/session/session-mutation-fence.js";
import { createInteractiveWindowState } from "../../src/app/tools/interactive-window-state.js";
import { readSessionAudioArtifact, savePluginAudioArtifact, sessionAudioArtifactExport } from "../../src/storage/audio-artifacts.js";
import { listAudioJobs } from "../../src/storage/audio-jobs.js";
import {
  cloneLibraryMaterial, deleteLibraryMaterial, findLibraryFavorite, inspectLibraryMaterial, libraryAudioExport, libraryAudioWaveform,
  listLibraryMaterials, MATERIAL_LIBRARY_ROOT, saveLibraryMaterial, type MaterialArtifactRef,
} from "../../src/storage/material-library.js";
import { mediaDirectory, mediaObjectPath } from "../../src/storage/media-files.js";
import { listMidiArtifacts, midiArtifactExport, publishToolMidiArtifact, readMidiArtifact, saveMidiArtifact } from "../../src/storage/midi-artifacts.js";
import { StorageCommitOutcomeUnknownError } from "../../src/storage/persistence.js";
import { readSessionStorageUsage } from "../../src/storage/session-usage.js";
import { createSession } from "../../src/storage/sessions.js";
import { listStoredEntries, removeStoredEntry, STORAGE_CHUNK_BYTES, withStorageDatabase } from "../../src/storage/sqlite.js";
import { listToolPresets, readToolArtifact, readToolPreset, saveToolArtifact, saveToolPreset } from "../../src/storage/tool-artifacts.js";
import type { ToolDefinition } from "../../src/tools/contracts.js";
import { midiBytes, noteTrack } from "../attachments/support/midi-test-helpers.js";
import { toolAlgorithmFixture } from "../runtime/support/tool-algorithm-harness.js";
import { audioStorageHarness, generationJobCases, sessionInput, waveBytes } from "./support/audio-storage-test-helpers.js";
import { interceptStoredMutationSetup, interceptStoredWrites } from "./support/sqlite-fault-test-helpers.js";

const actor = { kind: "model", profileId: "profile", model: "model" } as const;
const plugin = { pluginId: "local-render", serverId: "local", toolName: "render", label: "Rendered take" };
const bytes = midiBytes({ tracks: [noteTrack()] });
const definition: ToolDefinition = {
  name: "Pattern maker", description: "Creates a pattern.", inputKind: "none", html: "<button>Play</button>",
  source: 'function generate({ parameters }) { return {durationBeats: 4, tracks: [{name: "Piano", channel: 1, notes: [{pitch: parameters.voice.pitches[0], startTime: 0, duration: 1, velocity: 90}]}]}; }',
  parametersSchema: { type: "object", required: ["voice"], additionalProperties: false, properties: {
    voice: { type: "object", required: ["pitches"], additionalProperties: false,
      properties: { pitches: { type: "array", minItems: 1, items: { type: "integer", minimum: 0, maximum: 127 } } } },
  } },
  defaults: { voice: { pitches: [60] } },
};
const assertCurrent = () => {};

async function setup(t: test.TestContext) {
  const { storage, signal, session, job, save, saveResult } = await audioStorageHarness(t, generationJobCases[0]!.input);
  const destination = await createSession(storage, { ...sessionInput, title: "Other chat" }, { transient: true });
  const lifecycle = createSessionLifecycle({ storageDirectory: storage, notifySessionStateChanged: () => {},
    withSessionMutation: (id, signal, operation) => sessionMutationFence.run(sessionMutationFenceKey(storage, id), signal, operation),
  });
  const favorite = (artifact: MaterialArtifactRef, label?: string, sessionId = session.id) =>
    saveLibraryMaterial(storage, { sessionId, projectKey: session.projectKey, artifact, signal, assertCurrent, ...(label ? { label } : {}) });
  const use = (id: string, sessionId = destination.id, guard = assertCurrent) =>
    cloneLibraryMaterial(storage, { id, sessionId, projectKey: session.projectKey, signal, assertCurrent: guard });
  const list = (input: { offset?: number; query?: string; kind?: MaterialArtifactRef["kind"] } = {}) =>
    listLibraryMaterials(storage, { offset: 0, ...input, signal });
  const remove = (id: string) => deleteLibraryMaterial(storage, id, assertCurrent);
  const saveMidi = (label = "Sequence", revisionOf?: string) => saveMidiArtifact(storage, session.id, {
    ...plugin, label, bytes, signal, ...(revisionOf ? { revisionOf } : {}),
  });
  return { storage, signal, session, destination, lifecycle, favorite, use, list, remove, saveMidi, job, save, saveResult };
}

async function collect(stream: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

test("exact favorites survive source deletion, deduplicate files, and publish independently usable copies", async t => {
  const h = await setup(t);
  const tool = await saveToolArtifact(h.storage, h.session.id, { definition, actor });
  const preset = await saveToolPreset(h.storage, h.session.id, tool.id, { name: "High", parameters: { voice: { pitches: [76, 80] } }, seed: 23 });
  const { artifact: midi } = await publishToolMidiArtifact(h.storage, h.session.id, {
    id: "midi_tool_output", toolArtifactId: tool.id, runId: "run_old", label: "Sequence", bytes, signal: h.signal, assertCurrent,
  });
  const jobBytes = waveBytes(2);
  const jobOutput = await h.saveResult("music", jobBytes);
  const pluginBytes = waveBytes();
  const pluginOutput = await savePluginAudioArtifact(h.storage, h.session.id, { ...plugin, bytes: pluginBytes, format: "wav", signal: h.signal });
  const [savedMidi, savedJob, savedPlugin, savedTool] = await Promise.all([
    h.favorite({ kind: "midi", id: midi.id }), h.favorite({ kind: "audio", id: jobOutput.id }),
    h.favorite({ kind: "audio", id: pluginOutput.id }), h.favorite({ kind: "tool", id: tool.id }),
  ]);
  const midiV2 = await h.saveMidi("Sequence revised", midi.id);
  assert.equal(midiV2.version?.number, 2);
  const toolV2 = await saveToolArtifact(h.storage, h.session.id, { definition: { ...definition, description: "Changed." }, actor, revisionOf: tool.id });
  await saveToolPreset(h.storage, h.session.id, tool.id, { id: preset.id, name: "Edited",
    parameters: { voice: { pitches: [63] } }, seed: 0 });
  assert.equal(toolV2.version.number, 2);
  assert.equal(await findLibraryFavorite(h.storage, h.session.id, { kind: "midi", id: midiV2.id }), undefined);
  assert.equal(savedMidi.version, 1);
  assert.deepEqual(savedMidi.origin.toolRun, { toolArtifactId: tool.id, runId: "run_old" });
  assert.equal(savedJob.origin.audioJobId, h.job.id);
  assert.equal((await h.list()).total, 4);
  const storageBefore = await readSessionStorageUsage(h.storage);
  assert.ok(storageBefore.available && storageBefore.media.some(media => media.sessionIds.includes(h.session.id) && media.retained));
  const originalMediaObjects = await readdir(await mediaDirectory(h.storage));

  assert.equal(await h.lifecycle.remove(h.session.id, h.signal, () => {}), true);
  await h.lifecycle.reconcileStartupOrphans();
  const restart = `
    import { listLibraryMaterials } from "./src/storage/material-library.ts";
    import { createHostAbortController } from "./src/runtime/host.ts";
    const [storage] = process.argv.slice(1);
    const page = await listLibraryMaterials(storage, { offset: 0, signal: createHostAbortController().signal });
    console.log(JSON.stringify(page.entries.map(entry => entry.id)));
  `;
  const reopened = JSON.parse(execFileSync(execPath, ["--import", "tsx", "--input-type=module", "-e", restart, h.storage],
    { cwd: fileURLToPath(new URL("../../", import.meta.url)), encoding: "utf8" }));
  assert.deepEqual(new Set(reopened), new Set([savedMidi.id, savedJob.id, savedPlugin.id, savedTool.id]));
  const preview = await inspectLibraryMaterial(h.storage, savedMidi.id, h.signal);
  assert.ok("midi" in preview);
  assert.equal(preview.midi.notes.length, midi.noteCount);
  const toolPreview = await inspectLibraryMaterial(h.storage, savedTool.id, h.signal);
  assert.ok("presets" in toolPreview);
  assert.deepEqual(toolPreview.presets.map(entry => entry.name), ["High"]);
  const libraryJobFile = await libraryAudioExport(h.storage, savedJob.id, async () => {});
  assert.deepEqual(await collect(await libraryJobFile.open(h.signal)), Buffer.from(jobBytes));
  assert.deepEqual(await listMidiArtifacts(h.storage, h.destination.id), []);

  const [copiedMidi, copiedJob, copiedPlugin, copiedTool] = await Promise.all([savedMidi, savedJob, savedPlugin, savedTool].map(entry => h.use(entry.id)));
  assert.deepEqual(await h.use(savedMidi.id), copiedMidi);
  assert.deepEqual(await h.use(savedTool.id), copiedTool);
  assert.equal((await listMidiArtifacts(h.storage, h.destination.id)).length, 1);
  const { artifact } = await readMidiArtifact(h.storage, h.destination.id, copiedMidi!.id);
  assert.deepEqual(artifact.version, { groupId: artifact.id, number: 1 });
  assert.deepEqual(artifact.source, { kind: "library", entryId: savedMidi.id, origin: savedMidi.origin });
  const midiFile = await midiArtifactExport(h.storage, h.destination.id, artifact.id);
  assert.deepEqual(await collect(await midiFile.open(h.signal)), Buffer.from(bytes));
  const sessionMidi = await readSessionArtifact({ storageDirectory: h.storage, sessionId: h.destination.id, signal: h.signal, artifact: copiedMidi! });
  assert.equal(sessionMidi.artifact.parent, undefined);
  assert.equal(sessionMidi.artifact.toolRun, undefined);

  for (const [ref, expected] of [[copiedJob!, jobBytes], [copiedPlugin!, pluginBytes]] as const) {
    const { asset } = await readSessionAudioArtifact(h.storage, h.destination.id, ref.id, h.signal);
    assert.ok("source" in asset && asset.source.kind === "library");
    assert.equal(Object.hasOwn(asset, "pluginId") || Object.hasOwn(asset, "jobId"), false);
    assert.deepEqual(asset.version, { groupId: asset.id, number: 1 });
    const file = await sessionAudioArtifactExport(h.storage, h.destination.id, asset.id);
    assert.deepEqual(await collect(await file.open(h.signal)), Buffer.from(expected));
  }
  assert.deepEqual(await listAudioJobs(h.storage, h.destination.id), []);
  assert.deepEqual((await readdir(await mediaDirectory(h.storage))).sort(), originalMediaObjects.filter(name => name !== toolV2.sha256).sort());

  const copiedToolId = copiedTool!.id;
  const retainedTool = await readToolArtifact(h.storage, h.destination.id, copiedToolId);
  assert.deepEqual(retainedTool.definition, definition);
  assert.deepEqual(retainedTool.artifact.version, { groupId: copiedToolId, number: 1 });
  const [presetHeader] = await listToolPresets(h.storage, h.destination.id, copiedToolId);
  assert.notEqual(presetHeader!.id, preset.id);
  const { parameters, seed } = await readToolPreset(h.storage, h.destination.id, copiedToolId, presetHeader!.id);
  assert.deepEqual(parameters, { voice: { pitches: [76, 80] } }); assert.equal(seed, 23);
  const descendant = await saveToolArtifact(h.storage, h.destination.id, { definition: { ...definition, name: "New version" }, actor, revisionOf: copiedToolId });
  assert.equal(descendant.version.number, 2); assert.equal(descendant.librarySource, undefined);

  for (const entry of [savedMidi, savedJob, savedPlugin, savedTool]) assert.equal(await h.remove(entry.id), true);
  const afterRemove = await readSessionStorageUsage(h.storage);
  assert.ok(afterRemove.available && afterRemove.media.length >= 4 && afterRemove.media.every(media => !media.retained));
  await assert.rejects(h.use(savedTool.id), /unavailable/);
  const runtime = (await toolAlgorithmFixture(t)).runtime;
  const window = await createInteractiveWindowState({ storageDirectory: h.storage, sessionId: h.destination.id,
    projectKey: h.destination.projectKey, toolArtifactId: copiedToolId, runner: runtime, assertLiveSetCurrent: assertCurrent, locale: "en", changed() {} });
  t.after(() => window.close());
  assert.equal((await window.page()).presets[0]?.id, presetHeader!.id);
  await window.operate("applyPreset", { id: presetHeader!.id });
  await window.operate("run", {});
  const result = window.snapshot().result!;
  assert.equal(result.output.tracks[0]!.notes[0]!.pitch, 76);
  const saved = await window.operate("save", { resultId: result.resultId }) as { artifactRef: string };
  const output = await readMidiArtifact(h.storage, h.destination.id, saved.artifactRef);
  assert.equal(output.parsed.notes[0]?.pitch, 76);
  assert.deepEqual(output.artifact.source, { kind: "tool", toolArtifactId: copiedToolId, runId: result.resultId });
  await window.close();
  assert.equal(await h.lifecycle.remove(h.destination.id, h.signal, () => {}), true);
  assert.deepEqual(await readdir(await mediaDirectory(h.storage)), []);
  assert.deepEqual(await listStoredEntries(h.storage, MATERIAL_LIBRARY_ROOT), []);
});

test("large retained audio is independently range-readable and catalog listing stays metadata-only", async t => {
  const h = await setup(t);
  const sourceBytes = waveBytes(240, Math.max(1_920_000, STORAGE_CHUNK_BYTES * 2));
  sourceBytes.set([4, 2, 9, 7], STORAGE_CHUNK_BYTES + 17);
  const audio = await savePluginAudioArtifact(h.storage, h.session.id, { ...plugin, bytes: sourceBytes, format: "wav", signal: h.signal });
  const favorite = await h.favorite({ kind: "audio", id: audio.id });
  const refs = await withStorageDatabase(h.storage, db =>
    db.prepare("SELECT path, media_object FROM entries WHERE media_object=?").all(audio.sha256));
  assert.equal(refs.length, 2);
  assert.ok(refs.some(entry => String(entry.path).startsWith(MATERIAL_LIBRARY_ROOT + "/")));
  await h.lifecycle.remove(h.session.id, h.signal, () => {});
  const file = await libraryAudioExport(h.storage, favorite.id, async () => {});
  assert.deepEqual(await collect(await file.open(h.signal, { offset: STORAGE_CHUNK_BYTES + 17, length: 4 })), Buffer.from([4, 2, 9, 7]));
  assert.ok((await libraryAudioWaveform(h.storage, favorite.id, h.signal))?.peaks.length);
  const object = mediaObjectPath(await mediaDirectory(h.storage), audio.sha256);
  await rename(object, object + ".hidden");
  try {
    assert.deepEqual((await h.list()).entries, [favorite]);
    await assert.rejects(file.open(h.signal, { offset: 0, length: 4 }));
  } finally { await rename(object + ".hidden", object); }
  const copy = await h.use(favorite.id);
  assert.equal((await readSessionAudioArtifact(h.storage, h.destination.id, copy.id)).asset.sha256, audio.sha256);
  assert.equal(await h.remove(favorite.id), true);
  await access(object);
  await h.lifecycle.remove(h.destination.id, h.signal, () => {});
  await assert.rejects(access(object), { code: "ENOENT" });
});

test("known publication failures release tentative refs and lost commit responses recover one exact favorite and import", async t => {
  const h = await setup(t);
  const midi = await h.saveMidi();
  const source = { kind: "midi", id: midi.id } as const;
  let failure: "known" | "favorite" | "clone" | undefined = "known";
  const restore = interceptStoredWrites(t, {
    beforeWrite(write) { if (failure === "known" && write.key.endsWith("/item.json")) throw new Error("write failed"); },
    afterCommit(writes) {
      if (failure === "favorite" && writes.some(write => write.key.endsWith("/item.json")) ||
          failure === "clone" && writes.some(write => write.key.startsWith(`live-smith-midi/${h.destination.id}/`) && write.key.endsWith(".midi.json"))) {
        failure = undefined;
        throw new Error("reply lost");
      }
    },
  });
  try {
    await assert.rejects(h.favorite(source));
    assert.deepEqual(await listStoredEntries(h.storage, MATERIAL_LIBRARY_ROOT), []);
    failure = "favorite";
    await assert.rejects(h.favorite(source), StorageCommitOutcomeUnknownError);
    const favorite = await h.favorite(source);
    assert.equal((await h.list()).total, 1);
    let checks = 0;
    await assert.rejects(h.use(favorite.id, h.destination.id, () => { if (++checks === 4) throw new Error("Set changed"); }), /Set changed/);
    assert.equal((await listStoredEntries(h.storage, `live-smith-midi/${h.destination.id}`)).length, 0);
    failure = "clone";
    await assert.rejects(h.use(favorite.id), StorageCommitOutcomeUnknownError);
    const importRef = await h.use(favorite.id);
    assert.equal((await listMidiArtifacts(h.storage, h.destination.id)).length, 1);
    assert.equal((await readMidiArtifact(h.storage, h.destination.id, importRef.id)).artifact.sha256, midi.sha256);
  } finally { restore(); }
});

test("deletion and retention serialize, and stale snapshot IDs never select a replacement", async t => {
  const h = await setup(t);
  const midi = await h.saveMidi();
  const ref = { kind: "midi", id: midi.id } as const;
  const old = await h.favorite(ref, "First favorite");
  await h.remove(old.id);
  const current = await h.favorite(ref, "Second favorite");
  assert.notEqual(old.id, current.id);
  assert.equal(await h.remove(old.id), false);
  await assert.rejects(h.use(old.id), /unavailable/);
  const [copy, removed] = await Promise.all([h.use(current.id), h.remove(current.id)]);
  assert.equal(removed, true);
  assert.equal((await readMidiArtifact(h.storage, h.destination.id, copy.id)).artifact.label, "Second favorite");

  const inFlight = h.favorite(ref);
  const deletion = h.lifecycle.remove(h.session.id, h.signal, () => {});
  const [retained] = await Promise.all([inFlight, deletion]);
  assert.ok("midi" in await inspectLibraryMaterial(h.storage, retained.id, h.signal));
  await assert.rejects(h.favorite(ref), /active chat/);
  await assert.rejects(h.use(retained.id, h.session.id), /active chat/);
  await assert.rejects(h.favorite(ref, undefined, h.destination.id));
});

test("search returns bounded matching pages, and invalid or uncommitted source bytes cannot be retained", async t => {
  const h = await setup(t);
  const unpublished = await h.save("music");
  await assert.rejects(h.favorite({ kind: "audio", id: unpublished.id }));
  const all = [];
  for (let index = 0; index < 25; index++) {
    const midi = await h.saveMidi(`Pattern ${index}`);
    all.push(await h.favorite({ kind: "midi", id: midi.id }));
  }
  const first = await h.list({ kind: "midi", query: "  PATTERN  " });
  const second = await h.list({ kind: "midi", query: "PATTERN", offset: 24 });
  assert.equal(first.query, "PATTERN"); assert.equal(first.total, 25);
  assert.equal(first.entries.length, 24); assert.equal(second.entries.length, 1);
  assert.equal(new Set([...first.entries, ...second.entries].map(entry => entry.id)).size, 25);
  assert.equal((await h.list({ kind: "tool" })).total, 0);
  const missing = await h.saveMidi("Missing");
  await removeStoredEntry(h.storage, `live-smith-midi/${h.session.id}/${missing.id}.mid`);
  await assert.rejects(h.favorite({ kind: "midi", id: missing.id }));
  assert.equal((await h.list()).total, all.length);
});

test("a new favorite captures current presets while exact retry leaves prior owned edits alone", async t => {
  const h = await setup(t);
  const tool = await saveToolArtifact(h.storage, h.session.id, { definition, actor });
  const original = await saveToolPreset(h.storage, h.session.id, tool.id, { name: "Original",
    parameters: { voice: { pitches: [70] } }, seed: 3 });
  const ref = { kind: "tool", id: tool.id } as const;
  const first = await h.favorite(ref);
  const copy = await h.use(first.id);
  const [copied] = await listToolPresets(h.storage, h.destination.id, copy.id);
  await saveToolPreset(h.storage, h.destination.id, copy.id, { id: copied!.id, name: "Owned edit",
    parameters: { voice: { pitches: [79] } }, seed: 4 });
  assert.deepEqual(await h.use(first.id), copy);
  assert.equal((await readToolPreset(h.storage, h.destination.id, copy.id, copied!.id)).name, "Owned edit");

  await saveToolPreset(h.storage, h.session.id, tool.id, { id: original.id, name: "Source edit",
    parameters: { voice: { pitches: [71] } }, seed: 5 });
  assert.equal((await h.favorite(ref)).id, first.id);
  await h.remove(first.id);
  const second = await h.favorite(ref);
  assert.notEqual(first.id, second.id);
  const secondCopy = await h.use(second.id);
  assert.notEqual(copy.id, secondCopy.id);
  const [secondPreset] = await listToolPresets(h.storage, h.destination.id, secondCopy.id);
  assert.equal(secondPreset!.name, "Source edit");
  assert.equal((await readToolPreset(h.storage, h.destination.id, copy.id, copied!.id)).name, "Owned edit");
});

for (const kind of ["midi", "audio", "tool"] as const) {
  test(`${kind} library publication rechecks authority after SQLite setup and retains independent source content`, async t => {
    const h = await setup(t);
    const artifact = kind === "midi" ? await h.saveMidi()
      : kind === "audio" ? await savePluginAudioArtifact(h.storage, h.session.id, { ...plugin, bytes: waveBytes(), format: "wav", signal: h.signal })
        : await saveToolArtifact(h.storage, h.session.id, { definition, actor });
    let current = true;
    const guard = () => { if (!current) throw new Error("Set changed"); };
    let before = await listStoredEntries(h.storage, "");
    let hook = interceptStoredMutationSetup(t, key => key.startsWith(MATERIAL_LIBRARY_ROOT) && key.endsWith(".json"), () => { current = false; });
    try { await assert.rejects(saveLibraryMaterial(h.storage, { sessionId: h.session.id, artifact: { kind, id: artifact.id }, signal: h.signal, assertCurrent: guard })); }
    finally { hook.restore(); }
    assert.equal(hook.fired(), true);
    assert.deepEqual((await h.list()).entries, []);
    assert.deepEqual(await listStoredEntries(h.storage, ""), before);
    current = true;
    const favorite = await h.favorite({ kind, id: artifact.id });
    before = await listStoredEntries(h.storage, MATERIAL_LIBRARY_ROOT);
    hook = interceptStoredMutationSetup(t, key => key.includes(h.destination.id) && (key.endsWith(".midi.json") || key.endsWith(".artifact.json") || key.includes("/versions/")), () => { current = false; });
    try { await assert.rejects(h.use(favorite.id, h.destination.id, guard)); }
    finally { hook.restore(); }
    assert.equal(hook.fired(), true);
    assert.deepEqual(await listStoredEntries(h.storage, MATERIAL_LIBRARY_ROOT), before);
    assert.deepEqual((await listStoredEntries(h.storage, "")).filter(entry => entry.key.includes(h.destination.id)), []);
    await inspectLibraryMaterial(h.storage, favorite.id, h.signal);
    current = true;
    hook = interceptStoredMutationSetup(t, key => key.startsWith(MATERIAL_LIBRARY_ROOT), () => { current = false; });
    try { await assert.rejects(deleteLibraryMaterial(h.storage, favorite.id, guard)); }
    finally { hook.restore(); }
    assert.equal(hook.fired(), true);
    assert.deepEqual(await listStoredEntries(h.storage, MATERIAL_LIBRARY_ROOT), before);
    await inspectLibraryMaterial(h.storage, favorite.id, h.signal);
  });
}
