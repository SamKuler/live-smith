import { writeStoredBytes } from "../../../src/storage/sqlite.js";
import assert from "node:assert/strict";
import * as path from "node:path";
import test from "node:test";

import { createSessionArtifactToolset } from "../../../src/app/session/session-artifact-tools.js";
import { listSessionArtifacts, selectSessionArtifact } from "../../../src/app/session/session-artifacts.js";
import { readSessionAudioArtifact, savePluginAudioArtifact } from "../../../src/storage/audio-artifacts.js";
import { deleteStoredSessionArtifacts } from "../../../src/storage/delete-artifacts.js";
import { loadSessionEvents } from "../../../src/storage/events.js";
import { saveMidiArtifact } from "../../../src/storage/midi-artifacts.js";
import { createSession } from "../../../src/storage/sessions.js";
import { endTrack, event, midiBytes, midiText, noteTrack } from "../../attachments/support/midi-test-helpers.js";
import { audioStorageHarness, generationJobCases, waveBytes } from "../../storage/support/audio-storage-test-helpers.js";

test("shared artifact reads recover saved Plugin audio without a confirmed tool result and preserve exact defaults", async (t) => {
  const h = await audioStorageHarness(t, generationJobCases[0]!.input);
  const save = (revisionOf?: string) => savePluginAudioArtifact(h.storage, h.session.id, {
    connectionId: "renderer", serverId: "local", toolName: "render", label: "Rendered theme", format: "wav", bytes: waveBytes(),
    signal: h.signal, ...(revisionOf ? { revisionOf: { kind: "audio" as const, id: revisionOf } } : {}),
  });
  const first = await save(); const revision = await save(first.id);
  const builtIn = await h.saveResult("music");
  const host = await saveMidiArtifact(h.storage, h.session.id, { source: { kind: "host", operation: "midi-conditioning-context" },
    serverId: "host", toolName: "observe", label: "Conditioning", bytes: midiBytes({ tracks: [noteTrack()] }), signal: h.signal });
  assert.deepEqual(await loadSessionEvents(h.storage, h.session.id), [], "recovery does not rely on a tool result event");
  const input = { storageDirectory: h.storage, sessionId: h.session.id, signal: h.signal };
  const read = () => createSessionArtifactToolset(input).callTool({ id: "recover", name: "list_session_artifacts", arguments: "{}" });
  const initial = JSON.parse((await read()).content);
  assert.deepEqual(new Set(initial.map((entry: { artifactRef: string }) => entry.artifactRef)), new Set([first.id, revision.id, builtIn.id, host.id]));
  assert.equal(initial.find((entry: { artifactRef: string }) => entry.artifactRef === revision.id).defaultForWork, true);
  assert.equal(initial.find((entry: { artifactRef: string }) => entry.artifactRef === first.id).defaultForWork, false);
  assert.deepEqual(initial.find((entry: { artifactRef: string }) => entry.artifactRef === host.id).parts,
    [{ id: "track-0-channel-1", sourceTrackIndex: 0, channel: 1, durationBeats: 1, noteCount: 1 }]);
  assert.doesNotMatch(JSON.stringify(initial), /sha256|connectionId|serverId|toolName|storageDirectory|jobId|\/private\//);
  assert.equal((await listSessionArtifacts(input)).artifacts.some((entry) => entry.ref.id === host.id), false);
  const ref = { kind: "audio" as const, id: first.id };
  await selectSessionArtifact({ ...input, selection: { action: "primary", group: ref, candidate: ref } });
  const selected = JSON.parse((await read()).content);
  assert.deepEqual(selected.find((entry: { artifactRef: string }) => entry.artifactRef === revision.id).primary, ref);
  assert.equal(selected.find((entry: { artifactRef: string }) => entry.artifactRef === first.id).defaultForWork, true);
  assert.equal(selected.find((entry: { artifactRef: string }) => entry.artifactRef === revision.id).defaultForWork, false);
  assert.deepEqual(new Set(selected.filter((entry: { defaultForWork: boolean }) => entry.defaultForWork)
    .map((entry: { artifactRef: string }) => entry.artifactRef)), new Set([first.id, builtIn.id, host.id]));
  const other = await createSession(h.storage, { title: "Other", projectKey: "test-project", scope: { kind: "selection", identity: "other", label: "Other" } });
  assert.deepEqual(JSON.parse((await createSessionArtifactToolset({ ...input, sessionId: other.id }).callTool({ id: "other", name: "list_session_artifacts", arguments: "{}" })).content), []);
});

test("listing audio reads metadata and leaves byte integrity validation at the consumption boundary", async (t) => {
  const h = await audioStorageHarness(t);
  const saved = await savePluginAudioArtifact(h.storage, h.session.id, { pluginId: "renderer", serverId: "local", toolName: "render",
    label: "Saved audio", format: "wav", bytes: waveBytes(), signal: h.signal });
  await writeStoredBytes(h.storage, path.join(h.storage, "live-smith-audio-artifacts", h.session.id, `${saved.id}.audio`), new Uint8Array(saved.byteLength));
  const listed = await createSessionArtifactToolset({ storageDirectory: h.storage, sessionId: h.session.id, signal: h.signal })
    .callTool({ id: "list", name: "list_session_artifacts", arguments: "{}" });
  assert.equal(listed.failed, undefined);
  assert.equal(JSON.parse(listed.content)[0].artifactRef, saved.id);
  await assert.rejects(readSessionAudioArtifact(h.storage, h.session.id, saved.id, h.signal));
});

test("version queries preserve whole-work defaults across pages, deletion and Session boundaries", async t => {
  const h = await audioStorageHarness(t);
  const input = { storageDirectory: h.storage, sessionId: h.session.id, signal: h.signal };
  const save = (label: string, revisionOf?: string) => saveMidiArtifact(h.storage, h.session.id, {
    connectionId: "generator", serverId: "midi", toolName: "make", label,
    bytes: midiBytes({ tracks: [noteTrack()] }), signal: h.signal, ...(revisionOf ? { revisionOf } : {}),
  });
  const first = await save("Theme"), latest = await save("Reprise", first.id);
  await save("Other theme");
  await h.saveResult();
  const group = { kind: "midi" as const, id: first.id };
  const list = async (args: object, sessionId = input.sessionId) => {
    const result = await createSessionArtifactToolset({ ...input, sessionId }).callTool({
      id: "search", name: "list_session_artifacts", arguments: JSON.stringify(args),
    });
    assert.equal(result.failed, undefined, result.content);
    return JSON.parse(result.content);
  };
  const page = await list({ kind: "midi", groupId: first.id, limit: 1 });
  assert.equal(page.total, 2);
  assert.equal(page.nextOffset, 1);
  assert.equal(page.artifacts[0].artifactRef, latest.id);
  const tail = await list({ groupId: first.id, offset: page.nextOffset, limit: 1 });
  assert.equal(tail.nextOffset, undefined);
  assert.equal(tail.artifacts[0].artifactRef, first.id);
  assert.equal(tail.artifacts[0].defaultForWork, false);
  assert.deepEqual((await list({ query: "  tHeMe ", groupId: first.id })).artifacts, tail.artifacts);
  assert.equal((await list({ kind: "audio", artifactRef: first.id })).total, 0);
  await selectSessionArtifact({ ...input, selection: { action: "primary", group, candidate: group } });
  const exact = await list({ artifactRef: latest.id });
  assert.equal(exact.total, 1);
  assert.equal(exact.artifacts[0].defaultForWork, false);
  assert.deepEqual(exact.artifacts[0].primary, group);
  const other = await createSession(h.storage, { title: "Other", projectKey: "test-project", scope: { kind: "selection", identity: "other", label: "Other" } });
  assert.deepEqual((await list({ artifactRef: latest.id }, other.id)).artifacts, []);
  await deleteStoredSessionArtifacts(h.storage, h.session.id, { artifact: group, scope: "version" }, () => {});
  assert.equal((await list({ artifactRef: first.id })).total, 0);
  const remaining = await list({ groupId: first.id });
  assert.equal(remaining.artifacts[0].defaultForWork, true);
  assert.equal(remaining.artifacts[0].version.number, 2);

  const broken = await save("Lost revision", latest.id);
  await writeStoredBytes(h.storage, `live-smith-midi/${h.session.id}/${broken.id}.mid`, new Uint8Array(broken.byteLength));
  const unavailable = await list({ groupId: first.id, limit: 1 });
  assert.equal(unavailable.unavailableCount, 1);
  assert.deepEqual(unavailable.artifacts, []);
  assert.equal(unavailable.nextOffset, 1);
  const fallback = await list({ groupId: first.id, limit: 1, offset: unavailable.nextOffset });
  assert.deepEqual(fallback.artifacts, remaining.artifacts);
  assert.deepEqual((await list({ artifactRef: broken.id })).artifacts, []);
});

test("MIDI pages filter note onsets and pitches within the exact source part, keeping original indexes", async t => {
  const h = await audioStorageHarness(t);
  const notes = [60, 60, 62, 60, 60].flatMap(pitch => [...event(0, 0x90, pitch, 100), ...event(480, 0x80, pitch, 0)]);
  const saved = await saveMidiArtifact(h.storage, h.session.id, { connectionId: "generator", serverId: "midi", toolName: "make",
    label: "Pattern", bytes: midiBytes({ tracks: [
      [...midiText(0, 3, "/private/plugin-staging/track.mid"), ...notes, ...endTrack()], noteTrack({ startTicks: 480 }),
    ] }), signal: h.signal });
  const tools = createSessionArtifactToolset({ storageDirectory: h.storage, sessionId: h.session.id, signal: h.signal });
  const inspect = (patch: object) => tools.callTool({ id: "read", name: "inspect_midi_artifact",
    arguments: JSON.stringify({ artifactRef: saved.id, partId: "track-0-channel-1", ...patch }) });
  const noteFilter = { startBeat: 1, endBeat: 4, minPitch: 60, maxPitch: 60 };
  const first = await inspect({ noteFilter, limit: 1 });
  assert.equal(first.failed, undefined, first.content);
  const page = JSON.parse(first.content);
  assert.equal(page.total, 2);
  assert.equal(page.part.noteCount, 5);
  const listed = await tools.callTool({ id: "summary", name: "list_session_artifacts", arguments: JSON.stringify({ artifactRef: saved.id }) });
  assert.equal(page.part.sourceTrackName, undefined);
  assert.deepEqual(JSON.parse(listed.content).artifacts[0].parts[0], page.part);
  assert.equal(page.nextOffset, 1);
  assert.deepEqual(page.sourceIndexes, [1]);
  assert.deepEqual(page.notes, [{ pitch: 60, startTime: 1, duration: 1, velocity: 100 }]);
  const next = JSON.parse((await inspect({ noteFilter, offset: page.nextOffset, limit: 1 })).content);
  assert.deepEqual(next.sourceIndexes, [3]);
  assert.equal(next.notes[0].startTime, 3);
  assert.equal(next.nextOffset, undefined);
  const other = await inspect({ noteFilter: { minPitch: 62 }, limit: 1 });
  assert.notEqual(other.progressKey, first.progressKey);
  assert.deepEqual(JSON.parse(other.content).sourceIndexes, [2]);
  const empty = JSON.parse((await inspect({ noteFilter: { minPitch: 63 } })).content);
  assert.deepEqual(empty.notes, []);
  assert.equal(empty.total, 0);
  assert.equal(empty.nextOffset, undefined);
  const missing = await inspect({ partId: "unknown" });
  assert.equal(missing.invalidArguments, true);
  assert.match(missing.content, /track-0-channel-1.*track-1-channel-1/);
  const beyond = await inspect({ noteFilter, offset: 3 });
  assert.equal(beyond.invalidArguments, true);
  assert.match(beyond.content, /offset.*2/);
  for (const bad of [{ startBeat: 1, endBeat: 1 }, { minPitch: 61, maxPitch: 60 }, { minPitch: -1 }, { maxPitch: 128 }, { pitch: 60 }]) {
    const result = await inspect({ noteFilter: bad });
    assert.equal(result.invalidArguments, true);
    assert.match(result.content, /noteFilter/);
  }
});

test("Session listing distinguishes invalid filters from an unavailable catalog without echoing private values", async t => {
  const h = await audioStorageHarness(t);
  const tools = createSessionArtifactToolset({ storageDirectory: h.storage, sessionId: "absent", signal: h.signal });
  const list = (args: object) => tools.callTool({ id: "list", name: "list_session_artifacts", arguments: JSON.stringify(args) });
  for (const args of [{ kind: "plugin" }, { artifactRef: h.storage }, { groupId: "" }, { query: [] }, { offset: null }, { limit: 25 }]) {
    const result = await list(args);
    assert.equal(result.invalidArguments, true);
    assert.ok(result.content.includes(Object.keys(args)[0]!));
    assert.equal(result.content.includes(h.storage), false);
  }
  const failed = await list({ kind: "midi" });
  assert.equal(failed.failed, true);
  assert.equal(failed.invalidArguments, undefined);
  assert.equal(failed.content.includes(h.storage), false);
});
