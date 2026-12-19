import { join } from "node:path";
import { attachmentMutationFence } from "../../../src/app/session/session-fences.js";
import { sessionMutationFenceKey } from "../../../src/app/session/session-mutation-fence.js";
import { interceptStoredWrites } from "../../storage/support/sqlite-fault-test-helpers.js";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { mkdtemp, rm, readFile, readdir, stat } from "node:fs/promises";
import { createServer, connect } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { URL } from "node:url";
import test from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { readMcpResourceBytes } from "../../../src/app/mcp/resources.js";
import { createMcpService } from "../../../src/app/mcp/service.js";
import { LiveMutationQueue } from "../../../src/app/live-mutation-queue.js";
import { saveGlobalSettings } from "../../../src/storage/settings.js";
import { updateSession, setSessionArchived, deleteSession } from "../../../src/storage/sessions.js";
import { deviceParameterFixture } from "../../live/support/device-parameter-fixture.js";
import { waveBytes } from "../../storage/support/audio-storage-test-helpers.js";
import { createHostAbortController } from "../../../src/runtime/host.js";
import { resolveSampleSource } from "../../../src/live/sample-source.js";
import { addSessionAudioSampleSources } from "../../../src/app/audio/request-audio-sources.js";
import { listPendingSessionAttachments } from "../../../src/storage/attachments.js";
import { loadSessionEvents } from "../../../src/storage/events.js";
import { consumedAttachmentIds } from "../../../src/app/agent-request.js";
import { createMcpHttpServer } from "../../../src/app/mcp/server.js";
import { waitForPromiseWithSignal } from "../../../src/runtime/host.js";
import { invalidateGlobalState, invalidateSessionState, subscribeSessionStateInvalidations } from "../../../src/app/session/session-state-events.js";
import { sessionNativeTools } from "../../../src/app/tools/tool-runtime.js";
import { readDeviceParameterArtifact } from "../../../src/storage/device-parameter-artifacts.js";
import { updateAudioJob } from "../../../src/storage/audio-jobs.js";
import { isStorageCommitOutcomeUnknownError } from "../../../src/storage/persistence.js";
import { createSessionAudioJob } from "../../../src/app/audio/audio-job-runtime.js";
import { saveAudioAsset } from "../../../src/storage/audio-assets.js";
import { generationJobCases } from "../../storage/support/audio-storage-test-helpers.js";
import { connectPluginMcpServer } from "../../../src/plugins/mcp/client.js";
import { readScoreArtifact, listScoreArtifacts, saveScoreArtifact } from "../../../src/storage/score-artifacts.js";
import { externalScoreArtifactTools } from "../../../src/app/score/artifact-tools.js";
import { importMidiScore } from "../../../src/score/midi.js";
import type { ScoreMidiControlInspection } from "../../../src/score/midi-control-types.js";
import { importScoreDocument } from "../../../src/score/document.js";
import { exportScoreOwnerXml, projectFromLeaf, type ScoreProjectOccurrence } from "../../../src/score/project.js";
import { event, midiBytes, noteTrack } from "../../attachments/support/midi-test-helpers.js";
import type { ScoreStaffTuningInspection } from "../../../src/score/staff-tuning-types.js";
import type { ScoreNote } from "../../../src/score/types.js";
import type { ScoreAnnotation } from "../../../src/score/annotation-types.js";
import type { ScoreStaffRoleInspection } from "../../../src/score/staff-role-types.js";
import { annotatedScore, twoNotePhrase } from "../../score/support/musicxml.js";

async function setup(t: import("node:test").TestContext, configureDesktop?: NonNullable<Parameters<typeof createMcpService>[0]["configureDesktop"]>) {
  const directory = await mkdtemp("/private/tmp/live-smith-service-");
  const h = deviceParameterFixture();
  Object.assign(h.song, { scaleIntervals: [], cuePoints: [], signatureNumerator: 4, signatureDenominator: 4 });
  Object.defineProperty(h.context, "environment", { value: { storageDirectory: directory, tempDirectory: directory } });
  const listener = createServer(); await new Promise<void>(resolve => listener.listen(0, "127.0.0.1", resolve));
  const port = (listener.address() as { port: number }).port; await new Promise<void>(resolve => listener.close(() => resolve()));
  await saveGlobalSettings(directory, { mcpServer: { enabled: true, port } });
  const opened: string[] = [];
  const liveMutationQueue = new LiveMutationQueue();
  const service = createMcpService({ context: h.context, storageDirectory: directory, liveMutationQueue,
    configureDesktop: configureDesktop ?? (async () => assert.fail("Unexpected client installation")),
    openSession: async id => { opened.push(id); } });
  await service.start(); assert.equal((await service.state()).status, "running");
  const grant = await service.createClient("Composer");
  const client = new Client({ name: "integration", version: "1" }, { versionNegotiation: { mode: "auto" } });
  t.after(async () => { await client.close(); await service.close(); await rm(directory, { recursive: true, force: true }); });
  await client.connect(new StreamableHTTPClientTransport(new URL(grant.url), { requestInit: { headers: { Authorization: `Bearer ${grant.token}` } } }));
  async function result(name: string, args: Record<string, unknown>) {
    const first = await client.callTool({ name, arguments: args });
    let content = first.structuredContent as Record<string, unknown>;
    const operationId = String(content.operationId ?? content.id);
    for (let attempt = 0; attempt < 100 && ["running", "awaiting_approval"].includes(String(content.status)); attempt++) {
      await delay(20);
      content = (await client.callTool({ name: "livesmith_get_operation", arguments: { operationId } })).structuredContent as Record<string, unknown>;
    }
    return content;
  }
  return { ...h, directory, service, grant, client, result, opened, liveMutationQueue };
}

test("desktop setup isolates the Session, verifies real discovery and renews Set access without reinstalling", async t => {
  const installed: unknown[] = [];
  const h = await setup(t, async (_, installation) => { installed.push(installation); });
  const { settings: { port }, projectKey, url } = await h.service.state();
  await h.service.connectDesktop("codex", port, projectKey);
  const state = await h.service.state();
  const grant = state.clients.find(client => client.installation)!;
  assert.notEqual(grant.sessionId, h.grant.client.sessionId);
  assert.equal(grant.verified, false);
  const path = join(h.directory, "mcp-clients", "codex-" + port + ".json");
  const headers = JSON.parse(await readFile(path, "utf8"));
  assert.equal((await stat(path)).mode & 0o077, 0);
  assert.equal(JSON.stringify(state).includes(headers.Authorization.slice(7)), false);
  const client = new Client({ name: "desktop", version: "1" }, { versionNegotiation: { mode: "auto" } });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
  await client.listTools();
  assert.equal((await h.service.state()).clients.find(c => c.id === grant.id)?.verified, true);
  const session = async () => (await client.callTool({ name: "livesmith_get_context", arguments: {} }))
    .structuredContent as { session: { id: string; approvalMode: string } };
  assert.equal((await session()).session.approvalMode, "manual");
  h.song.handle.id = 2n;
  assert.equal((await fetch(url, { headers })).status, 401);
  const current = await h.service.state();
  await assert.rejects(h.service.authorizeClient(grant.id, grant.generation, projectKey, port));
  await h.service.authorizeClient(grant.id, grant.generation, current.projectKey, port);
  const renewed = (await h.service.state()).clients.find(c => c.id === grant.id)!;
  assert.notEqual(renewed.sessionId, grant.sessionId);
  assert.equal((await session()).session.id, renewed.sessionId);
  assert.deepEqual(installed, [{ desktop: "codex", port }]);
  await assert.rejects(h.service.revokeClient(grant.id, grant.generation));
  await h.service.revokeClient(renewed.id, renewed.generation);
  assert.equal((await fetch(url, { headers })).status, 401);
  await assert.rejects(stat(path), { code: "ENOENT" });
});

test("a changed Set during client installation never receives a credential", async t => {
  const h = await setup(t, async () => { h.song.handle.id = 2n; });
  const { settings, projectKey } = await h.service.state();
  await assert.rejects(h.service.connectDesktop("claude", settings.port, projectKey));
  assert.deepEqual((await h.service.state()).clients.map(c => c.id), [h.grant.client.id]);
  await assert.rejects(stat(join(h.directory, "mcp-clients")), { code: "ENOENT" });
});

test("actual MCP service lists full schemas and creates MIDI without a configured model", async t => {
  const h = await setup(t);
  const tools = (await h.client.listTools()).tools;
  assert.equal(tools.some(tool => tool.name === 'list_score_notation_presets'), false);
  for (const tool of sessionNativeTools(true, true, 'mcp')) {
    assert.deepEqual(tools.find(entry => entry.name === tool.function.name)?.inputSchema, tool.function.parameters, tool.function.name);
  }
  for (const name of ["inspect_live_set", "apply_live_actions", "resolve_live_recovery", "save_midi_artifact", "save_device_parameter_artifact", "read_arrangement_audio", "propose_creative_brief"]) assert(tools.some(tool => tool.name === name), name);
  const context = await h.client.callTool({ name: "livesmith_get_context", arguments: {} });
  assert.equal(((context.structuredContent as Record<string, unknown>).session as { id: string }).id, h.grant.client.sessionId);
  const saved = await h.result("save_midi_artifact", { label: "Bass", durationBeats: 4, tracks: [{ name: "Bass", channel: 1, notes: [{ pitch: 48, startTime: 0, duration: 1, velocity: 90 }] }] });
  assert.equal(saved.status, "completed", JSON.stringify(saved));
  const resources = (await h.client.listResources()).resources;
  assert.equal(resources.length, 1);
  assert.equal((await h.client.readResource({ uri: resources[0]!.uri })).contents.length, 1);
  for (const hostname of ["127.0.0.1", "localhost", "[::1]"]) {
    const self = new URL(h.grant.url); self.hostname = hostname;
    await assert.rejects(connectPluginMcpServer({ id: "self", type: "streamable-http", url: self.href, headers: {} },
      undefined, createHostAbortController().signal, { fetchImpl: async () => assert.fail("Self-connections must stop before network access") }), /own outward service/);
  }
  await h.service.revokeClient(h.grant.client.id, h.grant.client.generation);
  assert.equal((await fetch(h.grant.url, { headers: { Authorization: `Bearer ${h.grant.token}` } })).status, 401);
});

test('MCP public score commands and the paged inspection share review comment identities',async t=>{
  const h=await setup(t);
  const created=await h.result('save_score_artifact',{label:'Review',xml:annotatedScore});
  const first=(created.result as {artifacts:{artifactRef:string}[]}).artifacts[0]!.artifactRef;
  const result=await h.result('save_score_artifact',{revisionOf:first,expectedRevision:0,edits:[{type:'add-review-comment',text:'MCP note',target:[{kind:'note',noteId:'chord'}]}]});
  assert.equal(result.status,'completed',JSON.stringify(result));
  const data=result.result as {artifacts:{artifactRef:string}[];createdCommentIds:string[]};
  const page=await h.result('inspect_score_artifact',{artifactRef:data.artifacts[0]!.artifactRef,section:'review-comments'});
  const comments=(page.result as {reviewComments:{id:string;text:string}[]}).reviewComments;
  assert.deepEqual(comments.map(c=>[c.id,c.text]),[[data.createdCommentIds[0],'MCP note']]);
});

test("actual MCP service authors, inspects and revises immutable scores under its client actor", async t => {
  const h = await setup(t);
  const tools = (await h.client.listTools()).tools;
  for (const definition of externalScoreArtifactTools) assert.deepEqual(tools.find(tool => tool.name === definition.function.name)?.inputSchema, definition.function.parameters);
  const created = await h.result("save_score_artifact", { label: "MCP score", xml: annotatedScore });
  assert.equal(created.status, "completed", JSON.stringify(created));
  const first = (created.result as { artifacts: { artifactRef: string }[] }).artifacts[0]!.artifactRef;
  const inspected = await h.result("inspect_score_artifact", { artifactRef: first, section: "notes", limit: 1 });
  assert.equal(inspected.status, "completed", JSON.stringify(inspected));
  const page = inspected.result as { documentRevision: number; notes: { id: string }[] };
  const position = { partId: "P1", measureIndex: 1, offset: "0", staff: 1 };
  const tuning = async (artifactRef: string) => {
    const result = await h.result("inspect_score_artifact", { artifactRef, section: "staff-tuning", position });
    assert.equal(result.status, "completed", JSON.stringify(result));
    return (result.result as { tuning: ScoreStaffTuningInspection }).tuning;
  };
  const before = await tuning(first);
  assert.equal(before.documentRevision, page.documentRevision);
  const revised = await h.result("save_score_artifact", { revisionOf: first, expectedRevision: before.documentRevision,
    edits: [{ type: "set-pitch", noteId: page.notes[0]!.id, pitch: { step: "G", octave: 4 } },
      { type: "set-note-velocity", noteId: page.notes[0]!.id, velocity: 118 },
      { type: "set-note-release-velocity", noteId: page.notes[0]!.id, releaseVelocity: 0 },
      { type: "set-staff-tuning", position: before.source.position, capo: 2 }] });
  assert.equal(revised.status, "completed", JSON.stringify(revised));
  const second = (revised.result as { artifacts: { artifactRef: string }[] }).artifacts[0]!.artifactRef;
  const attacks=await h.result('inspect_score_artifact',{artifactRef:second,section:'notes',limit:1});
  assert.equal((attacks.result as {notes:{attackVelocity:number}[]}).notes[0]!.attackVelocity,118);
  assert.equal((attacks.result as {notes:{releaseVelocity:number}[]}).notes[0]!.releaseVelocity,0);
  assert.deepEqual((await tuning(second)).capo, { value: 2, declaredHere: true });
  assert.deepEqual(await tuning(first), before);
  const artifact = (await readScoreArtifact(h.directory, h.grant.client.sessionId, second)).artifact;
  assert.deepEqual(artifact.source, { kind: "mcp", clientId: h.grant.client.id, clientName: h.grant.client.name });
  assert.deepEqual(artifact.version, { groupId: first, number: 2, derivedFromId: first });
  const listed = await h.result("list_session_artifacts", {});
  assert.equal(listed.status, "completed");
  assert.deepEqual((listed.result as { artifactRef: string }[]).map(entry => entry.artifactRef).sort(), [first, second].sort());
  assert.deepEqual(h.writes, []); assert.equal(h.song.tempo, 120); assert.deepEqual(h.opened, []);
});

async function setupScoreTools(t: test.TestContext) {
  const h = await setup(t);
  const save = async (args: Record<string, unknown>) => {
    const result = await h.result("save_score_artifact", args);
    assert.equal(result.status, "completed", JSON.stringify(result));
    return (result.result as { artifacts: { artifactRef: string }[] }).artifacts[0]!.artifactRef;
  };
  const notes = async (artifactRef: string) => {
    const page = await h.result("inspect_score_artifact", { artifactRef, section: "notes" });
    assert.equal(page.status, "completed", JSON.stringify(page));
    return page.result as { documentRevision: number; notes: ScoreNote[] };
  };
  return { ...h, save, notes };
}

test("MCP creates independent movements from saved versions in its own Session", async t => {
  const h = await setupScoreTools(t), sessionId = h.grant.client.sessionId;
  const artifactRef = await h.save({ label: "Phrase", xml: twoNotePhrase });
  const page = await h.result("inspect_score_artifact", { artifactRef, section: "movement-bars" });
  assert.equal(page.status, "completed", JSON.stringify(page));
  const { documentRevision, bars } = page.result as { documentRevision: number; bars: { index: number }[] };
  const source = { artifactRef, expectedRevision: documentRevision };
  const excerpt = await h.save({ label: "A", movement: { ...source, first: bars[0]!.index, last: bars.at(-1)!.index } });
  const movement = { ...source, append: { artifactRef: excerpt, expectedRevision: (await h.notes(excerpt)).documentRevision } };
  const joined = await h.save({ label: "A twice", movement });
  const { artifact } = await readScoreArtifact(h.directory, sessionId, joined);
  assert.deepEqual(artifact.source, { kind: "mcp", clientId: h.grant.client.id, clientName: h.grant.client.name });
  assert.deepEqual(artifact.version, { groupId: joined, number: 1 });
  assert.deepEqual((await h.notes(joined)).notes.flatMap(n => n.pitch ? [n.pitch.step] : []), ["C", "D", "C", "D"]);
  const foreign = await h.service.createClient("Other");
  const other = await saveScoreArtifact(h.directory, foreign.client.sessionId, {
    label: "Other", document: importScoreDocument(twoNotePhrase), source: { kind: "editor" },
  });
  const denied = await h.result("save_score_artifact", { label: "Private", movement: { ...source, append: { artifactRef: other.id, expectedRevision: 0 } } });
  assert.equal(denied.status, "failed");
  assert.equal((await listScoreArtifacts(h.directory, sessionId)).artifacts.length, 3);
  assert.deepEqual(h.writes, []);
});

test("MCP splits and joins a linked range using IDs read from each saved revision", async t => {
  const h = await setupScoreTools(t);
  const project = projectFromLeaf(importScoreDocument(twoNotePhrase));
  const first = await h.save({ label: "Phrase", xml: exportScoreOwnerXml(project) });
  const read = async (artifactRef: string) => {
    const page = await h.result("inspect_score_artifact", { artifactRef, section: "occurrences", offset: 1 });
    assert.equal(page.status, "completed", JSON.stringify(page));
    return page.result as { documentRevision: number; occurrences: ScoreProjectOccurrence[] };
  };
  const copied = await h.save({ revisionOf: first, expectedRevision: project.revision, edits: [
    { type: "copy-project-range", start: "0", end: "1", at: "4" },
  ] });
  const copy = await read(copied);
  const split = await h.save({ revisionOf: copied, expectedRevision: copy.documentRevision, edits: [
    { type: "split-occurrence", occurrenceId: copy.occurrences[0]!.id, at: "9/2" },
  ] });
  const parts = await read(split);
  assert.deepEqual(parts.occurrences.map(item => [item.at, item.sourceStart, item.sourceEnd]),
    [["4", "0", "1/2"], ["9/2", "1/2", "1"]]);
  const joined = await h.save({ revisionOf: split, expectedRevision: parts.documentRevision, edits: [
    { type: "join-occurrences", firstId: parts.occurrences[0]!.id, secondId: parts.occurrences[1]!.id },
  ] });
  assert.deepEqual((await read(joined)).occurrences, copy.occurrences);
  assert.deepEqual(h.writes, []);
});

test("MCP pages successive figured bass columns and revises a duration by annotation ID", async t => {
  const h = await setupScoreTools(t);
  const first = await h.save({ label: "Continuo", xml: twoNotePhrase });
  const initial = await h.notes(first);
  const noteId = initial.notes[1]!.id;
  const suspension = [{ number: "6", extend: "start" }, { number: "4" }], resolution = [{ extend: "stop" }, { number: "3" }];
  const marked = await h.save({ revisionOf: first, expectedRevision: initial.documentRevision, edits: [
    { type: "insert-annotation", annotation: { kind: "figured-bass", noteId, figures: suspension, duration: "1/2" } },
    { type: "insert-annotation", annotation: { kind: "figured-bass", noteId, figures: resolution } },
  ] });
  const column = async (artifactRef: string, offset: number) => {
    const reply = await h.result("inspect_score_artifact", { artifactRef, section: "annotations", offset, limit: 1 });
    assert.equal(reply.status, "completed", JSON.stringify(reply));
    const page = reply.result as { annotations: ScoreAnnotation[]; documentRevision: number; nextOffset?: number };
    const mark = page.annotations[0];
    assert.ok(mark?.kind === "figured-bass");
    return { mark, next: page.nextOffset, revision: page.documentRevision };
  };
  const a = await column(marked, 0), b = await column(marked, a.next!);
  assert.deepEqual([a.mark.figures, b.mark.figures], [suspension, resolution]);
  assert.deepEqual([a.mark.noteId, a.mark.at, a.mark.duration, b.mark.noteId, b.mark.at], [noteId, "1/2", "1/2", noteId, "1"]);
  const revised = await h.save({ revisionOf: marked, expectedRevision: a.revision, edits: [
    { type: "update-annotation", annotationId: a.mark.id, change: { kind: "figured-bass", duration: "1/4" } },
  ] });
  const moved = (await column(revised, 1)).mark;
  assert.deepEqual([moved.id, moved.position.offset, moved.figures], [b.mark.id, "3/4", resolution]);
  assert.deepEqual(h.writes, []);
});

test("MCP distributes a phrase across staves and merges it into a named voice", async t => {
  const h = await setupScoreTools(t);
  const first = await h.save({ label: "Hands", xml: twoNotePhrase });
  const initial = await h.notes(first);
  const phrase = initial.notes.filter(n => n.pitch), noteIds = phrase.map(n => n.id);
  const split = await h.save({ revisionOf: first, expectedRevision: initial.documentRevision, edits: [
    { type: "add-staff", partId: phrase[0]!.partId, referenceStaff: 1, side: "below" },
    { type: "split-staves", noteIds, upperStaff: 1, lowerStaff: 2, splitPitch: 62, upperVoice: "right", lowerVoice: "left" },
  ] });
  const divided = await h.notes(split);
  const heads = divided.notes.filter(n => n.pitch);
  assert.deepEqual(heads.map(n => [n.midiPitch, n.staff, n.voice]).sort(), [[60, 2, "left"], [62, 1, "right"]]);
  const merged = await h.save({ revisionOf: split, expectedRevision: divided.documentRevision,
    edits: [{ type: "merge-staves", noteIds: heads.map(n => n.id), staff: 2, voice: "solo" }] });
  assert.deepEqual((await h.notes(merged)).notes.filter(n => n.pitch), phrase.map(n => ({ ...n, staff: 2, voice: "solo" })));
  assert.deepEqual(h.writes, []);
});

test("MCP splits and merges a chord while preserving an instrument change and ossia", async t => {
  const h = await setupScoreTools(t);
  const { save, notes } = h;
  const first = await save({ label: "Divisi", xml: twoNotePhrase });
  const initial = await notes(first);
  const noteId = initial.notes[0]!.id;
  const position = { partId: "P", measureIndex: 0, offset: "1/2", staff: 1 };
  const split = await save({ revisionOf: first, expectedRevision: initial.documentRevision, edits: [
    { type: "add-chord-note", noteId, input: { kind: "pitched", pitch: { step: "G", octave: 4 } } },
    { type: "split-voices", noteIds: [noteId], voices: ["upper", "lower"] },
    { type: "set-instrument-change", position, presetId: "viola" },
    { type: "set-staff-role", position, role: "ossia", size: 68 },
  ] });
  const divided = await notes(split);
  const heads = divided.notes.filter(n => n.kind === "pitched" && n.at === "0");
  assert.deepEqual(Object.fromEntries(heads.map(n => [n.pitch!.step, n.voice])), { C: "lower", G: "upper" });
  const merged = await save({ revisionOf: split, expectedRevision: divided.documentRevision,
    edits: [{ type: "merge-voices", noteIds: heads.map(n => n.id) }] });
  const chord = (await notes(merged)).notes.filter(n => n.kind === "pitched" && n.at === "0");
  assert.deepEqual(chord.map(n => [n.voice, n.chord]), [["1", false], ["1", true]]);
  const read = await h.result("inspect_score_artifact", { artifactRef: merged, section: "staff-role", position });
  assert.equal(read.status, "completed", JSON.stringify(read));
  const { staffRole } = read.result as { staffRole: ScoreStaffRoleInspection };
  assert.deepEqual([staffRole.role, staffRole.size, staffRole.declaredHere], ["ossia", 68, true]);
  assert.equal(staffRole.instrumentChange?.presetId, "viola");
  assert.deepEqual(h.writes, []);
});

test("MCP edits written MIDI automation using discovered part channels without changing Live", async t => {
  const h = await setupScoreTools(t);
  const initial = await h.save({ label: "Notation", xml: twoNotePhrase });
  const inspect = async (artifactRef: string) => {
    const reply = await h.result("inspect_score_artifact", { artifactRef, section: "midi-controls" });
    assert.equal(reply.status, "completed", JSON.stringify(reply));
    return reply.result as ScoreMidiControlInspection & { documentRevision: number };
  };
  const before = await inspect(initial);
  const track = before.tracks[0]!;
  assert.ok(track.notation);
  const control = { kind: "cc", controller: 11, value: 86 };
  const channel = track.channels[0]!, tick = track.ticksPerQuarterNote / 2;
  const changed = await h.save({ revisionOf: initial, expectedRevision: before.documentRevision, edits: [
    { type: "insert-midi-control", groupId: track.groupId, trackId: track.trackId, tick, channel, control },
  ] });
  assert.deepEqual((await inspect(changed)).events.map(e => [e.tick, e.channel, e.control]), [[480, channel, control]]);
  assert.equal((await inspect(initial)).total, 0);
  assert.deepEqual(h.writes, []);
});

test("MCP reads and revises native MIDI controls with the authorized score client", async t => {
  const h = await setup(t);
  const { document } = await importMidiScore(midiBytes({ tracks: [[...event(0, 0xc0, 3), ...noteTrack()]] }), { title: "Keys" });
  const created = await h.result("save_score_artifact", { label: "MIDI", xml: exportScoreOwnerXml(document) });
  assert.equal(created.status, "completed", JSON.stringify(created));
  const first = (created.result as { artifacts: { artifactRef: string }[] }).artifacts[0]!.artifactRef;
  const read = async (artifactRef: string) => {
    const reply = await h.result("inspect_score_artifact", { artifactRef, section: "midi-controls" });
    assert.equal(reply.status, "completed", JSON.stringify(reply));
    return reply.result as ScoreMidiControlInspection & { documentRevision: number };
  };
  const before = await read(first);
  const target = { groupId: before.groupId, trackId: before.trackId };
  const eventId = before.events[0]!.eventId;
  const revised = await h.result("save_score_artifact", { revisionOf: first, expectedRevision: before.documentRevision, edits: [
    { type: "insert-midi-control", ...target, tick: 0, channel: 1, control: { kind: "cc", controller: 0, value: 2 }, beforeEventId: eventId },
    { type: "update-midi-control", ...target, tick: 0, channel: 1, control: { kind: "program-change", value: 45 }, eventId },
    { type: "insert-midi-control", ...target, tick: 240, channel: 1, control: { kind: "pitch-bend", value: -8192 } },
  ] });
  assert.equal(revised.status, "completed", JSON.stringify(revised));
  const second = (revised.result as { artifacts: { artifactRef: string }[] }).artifacts[0]!.artifactRef;
  const after = await read(second);
  assert.deepEqual(after.events.map(e => [e.tick, e.control]), [
    [0, { kind: "cc", controller: 0, value: 2 }], [0, { kind: "program-change", value: 45 }], [240, { kind: "pitch-bend", value: -8192 }],
  ]);
  const removed = await h.result("save_score_artifact", { revisionOf: second, expectedRevision: after.documentRevision,
    edits: [{ type: "remove-midi-control", ...target, eventId: after.events[2]!.eventId }] });
  assert.equal(removed.status, "completed", JSON.stringify(removed));
  const third = (removed.result as { artifacts: { artifactRef: string }[] }).artifacts[0]!.artifactRef;
  assert.deepEqual((await read(third)).events, after.events.slice(0, 2));
  assert.deepEqual(await read(first), before);
  assert.deepEqual(h.writes, []);
});

test("actual MCP unknown score publication exposes one reserved version for inspection in the next operation", async t => {
  const h = await setup(t);
  let fired = false;
  const restore = interceptStoredWrites(t, { afterCommit(writes) {
    if (!fired && writes.some(write => write.key.includes("/versions/score_"))) { fired = true; throw new Error("lost score commit acknowledgement"); }
  } });
  const result = await h.result("save_score_artifact", { label: "Unconfirmed", xml: annotatedScore });
  restore(); assert.ok(fired); assert.equal(result.status, "failed", JSON.stringify(result));
  assert.equal(result.outcomeUnknown, true);
  const reservedId = (result.result as { artifactRef: string }).artifactRef;
  assert.deepEqual((await listScoreArtifacts(h.directory, h.grant.client.sessionId)).artifacts.map(artifact => artifact.id), [reservedId]);
  const inspected = await h.result("inspect_score_artifact", { artifactRef: reservedId, section: "summary" });
  assert.equal(inspected.status, "completed", JSON.stringify(inspected));
  assert.equal((inspected.result as { artifactRef: string }).artifactRef, reservedId);
});

test("manual MCP mutation waits for exact UI approval and rejects state drift", async t => {
  const h = await setup(t);
  const accepted = await h.client.callTool({ name: "apply_live_actions", arguments: { message: "Tempo", actions: [{ type: "set_tempo", tempo: 128 }] } });
  let snapshot = accepted.structuredContent as { id: string; status: string };
  for (let i = 0; i < 100 && snapshot.status === "running"; i++) {
    await delay(20);
    snapshot = (await h.client.callTool({ name: "livesmith_get_operation", arguments: { operationId: snapshot.id } })).structuredContent as typeof snapshot;
  }
  assert.equal(snapshot.status, "awaiting_approval", JSON.stringify(accepted)); assert.equal(h.song.tempo, 120);
  for (let i = 0; i < 100 && !h.opened.length; i++) await delay(20);
  assert.deepEqual(h.opened, [h.grant.client.sessionId]);
  h.song.tempo = 125;
  h.service.resolveApproval(h.grant.client.sessionId, snapshot.id, true);
  for (let i = 0; i < 100 && ["running", "awaiting_approval"].includes((await h.service.operations(h.grant.client.sessionId))[0]?.status ?? ""); i++) await delay(20);
  const result = (await h.client.callTool({ name: "livesmith_get_operation", arguments: { operationId: snapshot.id } })).structuredContent;
  assert.equal((result as Record<string, unknown>)?.status, "failed", JSON.stringify(result)); assert.equal(h.song.tempo, 125);
  await updateSession(h.directory, h.grant.client.sessionId, { approvalMode: "everything" });
  assert.equal((await h.result("apply_live_actions", { message: "Tempo", actions: [{ type: "set_tempo", tempo: 128 }] })).status, "completed");
  assert.equal(h.song.tempo, 128);
});

test("MCP upload, resource download and Session audio locators preserve file isolation", async t => {
  const h = await setup(t), base = h.grant.url.replace(/\/mcp$/u, "");
  const uploadedBytes = waveBytes(80);
  const response = await fetch(`${base}/attachments`, { method: "POST", headers: { Authorization: `Bearer ${h.grant.token}`,
    "Content-Type": "application/octet-stream", "X-Live-Smith-Filename": encodeURIComponent("音乐.wav") }, body: uploadedBytes as BodyInit });
  assert.equal(response.status, 201);
  const uploaded = await response.json() as { attachment: { id: string; kind: string }; resource: string };
  assert.equal(uploaded.attachment.kind, "audio");
  const bytes = await fetch(`${base}/resources?uri=${encodeURIComponent(uploaded.resource)}`, { headers: { Authorization: `Bearer ${h.grant.token}` } });
  assert.deepEqual(new Uint8Array(await bytes.arrayBuffer()), uploadedBytes);
  const descriptor = (await h.client.readResource({ uri: uploaded.resource })).contents[0]!;
  assert("text" in descriptor);
  assert.equal(JSON.parse(descriptor.text).byteLength, uploadedBytes.byteLength);
  await assert.rejects(readMcpResourceBytes(h.directory, h.grant.client, uploaded.resource, createHostAbortController().signal), /inline response limit/);
  const sources = new Map();
  await addSessionAudioSampleSources({ context: h.context, storageDirectory: h.directory, sessionId: h.grant.client.sessionId, signal: createHostAbortController().signal }, sources, [uploaded.attachment.id]);
  const source = resolveSampleSource(h.context, { kind: "session_audio_attachment", attachmentId: uploaded.attachment.id }, {}, sources);
  assert.equal(source.kind, "session_audio_attachment");
  const other = await h.service.createClient("Other");
  assert.equal((await fetch(`${base}/resources?uri=${encodeURIComponent(uploaded.resource)}`, { headers: { Authorization: `Bearer ${other.token}` } })).status, 400);
  const foreignSources = new Map();
  await assert.rejects(addSessionAudioSampleSources({ context: h.context, storageDirectory: h.directory, sessionId: other.client.sessionId, signal: createHostAbortController().signal }, foreignSources, [uploaded.attachment.id]));
  assert.throws(() => resolveSampleSource(h.context, { kind: "session_audio_attachment", attachmentId: uploaded.attachment.id }, {}, foreignSources));
  for (let index = 0; index < 2; index++) {
    const next = await fetch(`${base}/attachments`, { method: "POST", headers: { Authorization: `Bearer ${h.grant.token}`,
      "Content-Type": "application/octet-stream", "X-Live-Smith-Filename": `take-${index}.wav` }, body: waveBytes() as BodyInit });
    assert.equal(next.status, 201, await next.text());
  }
  const events = await loadSessionEvents(h.directory, h.grant.client.sessionId);
  assert.deepEqual(await listPendingSessionAttachments(h.directory, h.grant.client.sessionId, consumedAttachmentIds(events)), []);
});

test("MCP writes share the Live queue and re-read Scope after acquiring it", async t => {
  const h = await setup(t);
  await updateSession(h.directory, h.grant.client.sessionId, { approvalMode: "everything" });
  let release!: () => void;
  const blocking = h.liveMutationQueue.run(createHostAbortController().signal, () => new Promise<void>(resolve => { release = resolve; }));
  await delay(0);
  const started = await h.client.callTool({ name: "apply_live_actions", arguments: { message: "Tempo", actions: [{ type: "set_tempo", tempo: 130 }] } });
  assert.equal((started.structuredContent as { status: string }).status, "running");
  assert.equal(h.song.tempo, 120);
  await updateSession(h.directory, h.grant.client.sessionId, { editScopes: [] });
  release(); await blocking;
  for (let i = 0; i < 100 && (await h.service.operations(h.grant.client.sessionId))[0]?.status === "running"; i++) await delay(20);
  assert.equal((await h.service.operations(h.grant.client.sessionId))[0]?.status, "failed");
  assert.equal(h.song.tempo, 120);
});

test("accepted calls survive disconnect; changed Live Set keeps history and rejects new edits", async t => {
  const h = await setup(t);
  const started = await h.client.callTool({ name: "apply_live_actions", arguments: { message: "Tempo", actions: [{ type: "set_tempo", tempo: 131 }] } });
  const id = (started.structuredContent as { id: string }).id;
  await h.client.close();
  for (let i = 0; i < 100 && !h.service.approvals(h.grant.client.sessionId).length; i++) await delay(20);
  assert.equal(h.service.approvals(h.grant.client.sessionId)[0]?.operationId, id);
  h.song.handle.id = 2n;
  h.service.resolveApproval(h.grant.client.sessionId, id, true);
  for (let i = 0; i < 100 && ["running", "awaiting_approval"].includes((await h.service.operations(h.grant.client.sessionId))[0]?.status ?? ""); i++) await delay(20);
  assert.equal((await h.service.operations(h.grant.client.sessionId))[0]?.status, "failed");
  assert.equal(h.song.tempo, 120);
});

for (const stop of ["cancel", "revoke"] as const) test(`operation query and ${stop} stay available while an upstream MCP tool holds authorization`, async t => {
  const h = await setup(t);
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  const remote = await createMcpHttpServer({ port: 0, authenticate: async () => h.grant.client,
    tools: async () => [{ type: "function", function: { name: "slow", description: "Slow upstream fixture", parameters: { type: "object", properties: {}, additionalProperties: false } } }],
    callTool: async (_client, _name, _args, signal) => { entered(); await waitForPromiseWithSignal(gate, signal); return { content: [{ type: "text", text: "finished" }] }; } });
  try {
    await saveGlobalSettings(h.directory, { integrationConnections: { action: "upsert", expectedRevision: "0", connection: {
      id: "slow-upstream", name: "Slow upstream", enabled: true, mcp: { type: "streamable-http", url: remote.url },
      secrets: { Authorization: "Bearer fixture" }, artifactInputApproved: false, artifactOutputApproved: false,
    } } });
    invalidateGlobalState(h.directory, { source: Symbol("connection-edit"), target: "all" });
    const listed = (await h.client.listTools()).tools;
    const tool = listed.find(entry => entry.description?.includes("Slow upstream fixture"));
    assert(tool, JSON.stringify(listed.map(entry => ({ name: entry.name, description: entry.description?.slice(0, 160) }))));
    const accepted = await h.client.callTool({ name: tool.name, arguments: {} }); await started;
    const id = (accepted.structuredContent as { id: string }).id;
    const queried = await Promise.race([h.client.callTool({ name: "livesmith_get_operation", arguments: { operationId: id } }), delay(1500).then(() => null)]);
    assert(queried, "Operation query must complete before the upstream tool finishes");
    const cancel = stop === "revoke"
      ? h.service.revokeClient(h.grant.client.id, h.grant.client.generation).then(() => true)
      : h.client.callTool({ name: "livesmith_cancel_operation", arguments: { operationId: id } });
    const cancelled = await Promise.race([cancel, delay(1500).then(() => null)]);
    assert(cancelled, "Cancellation must reach the operation while its upstream tool is still waiting");
    for (let i = 0; i < 100 && (await h.service.operations(h.grant.client.sessionId))[0]?.status === "running"; i++) await delay(20);
    assert.equal((await h.service.operations(h.grant.client.sessionId))[0]?.status, "cancelled");
  } finally { release(); await remote.close(); }
});

test("MCP parameter versions and audio listening reuse Session artifacts without a model", async t => {
  const h = await setup(t);
  await updateSession(h.directory, h.grant.client.sessionId, { editScopes: [] });
  const captured = await h.result("capture_device_parameter_artifact", { label: "Synth", trackName: "Lead", deviceName: "Synth" });
  assert.equal(captured.status, "completed", JSON.stringify(captured));
  const capturedOperation = (await h.service.operations(h.grant.client.sessionId)).find(entry => entry.id === (captured.operationId ?? captured.id))!;
  const original = capturedOperation.result!.artifacts![0]!.id;
  const revised = await h.result("save_device_parameter_artifact", { label: "Warm", revisionOf: original,
    values: [{ parameterIndex: 0, parameterName: "Gain", value: 0.6 }] });
  assert.equal(revised.status, "completed", JSON.stringify(revised));
  const revisedOperation = (await h.service.operations(h.grant.client.sessionId)).find(entry => entry.id === (revised.operationId ?? revised.id))!;
  const saved = await readDeviceParameterArtifact(h.directory, h.grant.client.sessionId, revisedOperation.result!.artifacts![0]!.id);
  assert.deepEqual(saved.source, { kind: "mcp", clientId: h.grant.client.id, clientName: "Composer" });
  assert.equal(saved.parameters[0]!.value, 0.6); assert.deepEqual(h.writes, []);
  const presented = await h.result("present_device_parameter_candidates", { artifactRefs: [saved.id] });
  assert.equal(presented.status, "completed", JSON.stringify(presented));
  const presentation = (await h.service.operations(h.grant.client.sessionId)).find(entry => entry.id === (presented.operationId ?? presented.id))!;
  assert.deepEqual(presentation.result!.artifacts, [{ kind: "device-parameters", id: saved.id }]);
  assert.deepEqual(h.writes, []);

  const job = await createSessionAudioJob(h.directory, h.grant.client.sessionId, generationJobCases[0]!.input);
  const asset = await saveAudioAsset(h.directory, h.grant.client.sessionId, { jobId: job.id, role: "music", label: "Music",
    bytes: waveBytes(), origin: { kind: "generated" }, signal: createHostAbortController().signal });
  await updateAudioJob(h.directory, h.grant.client.sessionId, job.id, { outputAssets: [asset] });
  const listened = await h.result("listen_to_audio_asset", { assetRef: asset.id });
  assert.equal(listened.status, "completed", JSON.stringify(listened));
  const response = await h.client.callTool({ name: "livesmith_get_operation", arguments: { operationId: listened.operationId ?? listened.id } });
  const resource = response.content.find(entry => entry.type === "resource_link");
  assert(resource && resource.type === "resource_link");
  const audio = (await h.client.readResource({ uri: resource.uri })).contents[0]!;
  assert("blob" in audio); assert.equal(audio.mimeType, "audio/wav");
  assert.equal(audio.blob, Buffer.from(waveBytes()).toString("base64"));
});

test("MCP forwards upstream content and rejects cached tools after the source is disabled", async t => {
  const h = await setup(t);
  let calls = 0;
  const content = [{ type: "text" as const, text: "Upstream result" }, { type: "resource_link" as const, name: "Reference", uri: "https://example.test/reference" }];
  const remote = await createMcpHttpServer({ port: 0, authenticate: async () => h.grant.client,
    tools: async () => [{ type: "function", function: { name: "inspect", description: "Upstream content fixture", parameters: { type: "object", properties: {}, additionalProperties: false } } }],
    callTool: async () => { calls++; return { content, structuredContent: { voices: 3 } }; } });
  const connection = { id: "upstream", name: "Upstream", enabled: true, mcp: { type: "streamable-http" as const, url: remote.url },
    secrets: { Authorization: "Bearer fixture" }, artifactInputApproved: false, artifactOutputApproved: false };
  try {
    await saveGlobalSettings(h.directory, { integrationConnections: { action: "upsert", expectedRevision: "0", connection } });
    invalidateGlobalState(h.directory, { source: Symbol("connection-edit"), target: "all" });
    const tool = (await h.client.listTools()).tools.find(entry => entry.description?.includes("Upstream content fixture")); assert(tool);
    const completed = await h.result(tool.name, {}); assert.equal(completed.status, "completed", JSON.stringify(completed));
    const response = await h.client.callTool({ name: "livesmith_get_operation", arguments: { operationId: completed.operationId ?? completed.id } });
    assert.deepEqual(response.content, content);
    assert.deepEqual((response.structuredContent as { result: { structuredContent: unknown } }).result.structuredContent, { voices: 3 });
    await saveGlobalSettings(h.directory, { integrationConnections: { action: "upsert", expectedRevision: "1", connection: { ...connection, enabled: false } } });
    invalidateGlobalState(h.directory, { source: Symbol("connection-edit"), target: "all" });
    assert.equal((await h.client.callTool({ name: tool.name, arguments: {} })).isError, true);
    assert.equal(calls, 1);
  } finally { await remote.close(); }
});

test("MCP catalog ignores ordinary state and operation progress, and scopes availability invalidation", { timeout: 10000 }, async t => {
  const h = await setup(t);
  let discoveries = 0;
  const upstream = await createMcpHttpServer({ port: 0, authenticate: async () => h.grant.client,
    tools: async () => { discoveries++; return [{ type: "function", function: { name: "read", description: "Catalog counter",
      parameters: { type: "object", properties: {}, additionalProperties: false } } }]; },
    callTool: async () => ({ content: [{ type: "text", text: "Read" }] }),
  });
  t.after(() => upstream.close());
  await saveGlobalSettings(h.directory, { integrationConnections: { action: "upsert", expectedRevision: "0", connection: {
    id: "catalog-counter", name: "Counter", enabled: true, mcp: { type: "streamable-http", url: upstream.url },
    secrets: { Authorization: "Bearer fixture" }, artifactInputApproved: false, artifactOutputApproved: false,
  } } });
  const source = Symbol("catalog-test");
  invalidateGlobalState(h.directory, { source, target: "all" });
  await h.client.listTools();
  const initialDiscoveries = discoveries;
  assert(initialDiscoveries > 0);
  let notifications = 0;
  let onNotification = () => {};
  h.client.setNotificationHandler("notifications/tools/list_changed", () => { notifications++; onNotification(); });
  const subscription = await h.client.listen({ toolsListChanged: true });
  t.after(() => subscription.close());
  await h.client.listTools();
  assert.equal(discoveries, initialDiscoveries);
  invalidateGlobalState(h.directory, { source });
  invalidateSessionState(h.directory, { source, sessionId: h.grant.client.sessionId });
  invalidateSessionState(h.directory, { source, sessionId: "unrelated-session", target: "tools" });
  await updateSession(h.directory, h.grant.client.sessionId, { title: "Renamed", editScopes: [], approvalMode: "everything" });
  invalidateSessionState(h.directory, { source, sessionId: h.grant.client.sessionId });
  await h.client.listTools();
  assert.equal(discoveries, initialDiscoveries, "ordinary state must keep the catalog");

  const observed = await h.result("inspect_live_set", {});
  assert.equal(observed.status, "completed");
  const afterExecution = discoveries;
  assert(afterExecution > initialDiscoveries, "each call still rebuilds and authorizes its execution runtime");
  await h.client.listTools();
  assert.equal(discoveries, afterExecution, "operation progress and receipts must keep the catalog");

  const secondGrant = await h.service.createClient("Second Session");
  const second = new Client({ name: "second", version: "1" }, { versionNegotiation: { mode: "auto" } });
  t.after(() => second.close());
  await second.connect(new StreamableHTTPClientTransport(new URL(secondGrant.url), {
    requestInit: { headers: { Authorization: `Bearer ${secondGrant.token}` } },
  }));
  await second.listTools();
  const bothCached = discoveries;
  const sessionNotice = new Promise<void>(resolve => { onNotification = resolve; });
  invalidateSessionState(h.directory, { source, sessionId: h.grant.client.sessionId, target: "all" });
  await sessionNotice;
  assert.equal(notifications, 1, "only the availability change sends a protocol notification");
  await second.listTools();
  assert.equal(discoveries, bothCached, "another Session must retain its catalog");
  await h.client.listTools();
  assert(discoveries > bothCached, "the affected Session must rediscover");
  const afterSessionChange = discoveries;
  const globalNotice = new Promise<void>(resolve => { onNotification = resolve; });
  invalidateGlobalState(h.directory, { source, target: "all" });
  await globalNotice;
  assert.equal(notifications, 2);
  await second.listTools();
  await h.client.listTools();
  assert.equal(discoveries, afterSessionChange + 2, "global availability changes affect both Sessions");
  const beforeRotation = discoveries;
  await h.service.rotateClient(secondGrant.client.id, secondGrant.client.generation);
  await h.client.listTools();
  assert.equal(discoveries, beforeRotation, "another client's credential rotation must retain this catalog");
  assert.equal(notifications, 2);
});

test("MCP invalidation during discovery cannot repopulate the cache with obsolete tools", { timeout: 10000 }, async t => {
  const h = await setup(t);
  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  let generation = 0;
  let discoveries = 0;
  const upstream = await createMcpHttpServer({ port: 0, authenticate: async () => h.grant.client,
    tools: async () => {
      discoveries++;
      const version = generation;
      if (version === 0) { enter(); await gate; }
      return [{ type: "function", function: { name: `read_${version}`, description: `Generation ${version}`,
        parameters: { type: "object", properties: {}, additionalProperties: false } } }];
    }, callTool: async () => ({ content: [] }),
  });
  t.after(() => { release(); return upstream.close(); });
  await saveGlobalSettings(h.directory, { integrationConnections: { action: "upsert", expectedRevision: "0", connection: {
    id: "changing-catalog", name: "Changing catalog", enabled: true, mcp: { type: "streamable-http", url: upstream.url },
    secrets: { Authorization: "Bearer fixture" }, artifactInputApproved: false, artifactOutputApproved: false,
  } } });
  const pending = h.client.request({ method: "tools/list" });
  await entered;
  generation = 1;
  invalidateGlobalState(h.directory, { source: Symbol("configuration"), target: "all" });
  const current = await h.client.listTools();
  release();
  await pending;
  for (const { tools } of [current, await h.client.listTools()]) {
    assert(tools.some(tool => tool.description?.includes("Generation 1")));
    assert(!tools.some(tool => tool.description?.includes("Generation 0")));
  }
  assert.equal(discoveries, 2);
});

test("first saved audio job adds recovery tools; subsequent jobs and updates keep the catalog", async t => {
  const h = await setup(t);
  assert(!(await h.client.listTools()).tools.some(tool => tool.name === "list_audio_jobs"));
  const notices: string[] = [];
  t.after(subscribeSessionStateInvalidations(h.directory, change => { notices.push(change.target ?? "state"); }));
  const first = await createSessionAudioJob(h.directory, h.grant.client.sessionId, generationJobCases[0]!.input);
  assert.deepEqual(notices, ["tools"]);
  assert((await h.client.listTools()).tools.some(tool => tool.name === "list_audio_jobs"));
  await createSessionAudioJob(h.directory, h.grant.client.sessionId, generationJobCases[0]!.input);
  await updateAudioJob(h.directory, h.grant.client.sessionId, first.id, { status: "running" });
  assert.deepEqual(notices, ["tools"]);
});

test("an uncertain first audio-job commit still invalidates the cached recovery tools", async t => {
  const h = await setup(t);
  assert(!(await h.client.listTools()).tools.some(tool => tool.name === "list_audio_jobs"));
  let failed = false;
  interceptStoredWrites(t, { afterCommit: writes => {
    if (!failed && writes.some(write => write.key.endsWith(".job.json"))) {
      failed = true;
      throw new Error("Injected audio job commit acknowledgement failure");
    }
  } });
  await assert.rejects(createSessionAudioJob(h.directory, h.grant.client.sessionId, generationJobCases[0]!.input), isStorageCommitOutcomeUnknownError);
  assert(failed);
  assert((await h.client.listTools()).tools.some(tool => tool.name === "list_audio_jobs"));
});

test("cached catalogs still require an active bound Session", async t => {
  const h = await setup(t);
  const initial = await h.client.listTools();
  await setSessionArchived(h.directory, h.grant.client.sessionId, true);
  await assert.rejects(h.client.listTools());
  await setSessionArchived(h.directory, h.grant.client.sessionId, false);
  assert.deepEqual(await h.client.listTools(), initial);
  await deleteSession(h.directory, h.grant.client.sessionId);
  await assert.rejects(h.client.listTools());
});


test("MCP partial uploads release the Session fence and revalidate ownership before publication", async t => {
  const h = await setup(t);
  const url = new URL(h.grant.url);
  const bytes = waveBytes(); const partialLength = Math.floor(bytes.byteLength/2);
  const socket = connect(Number(url.port),url.hostname);
  const chunks: Buffer[] = [];
  socket.on("data",chunk => chunks.push(chunk));
  const closed = new Promise<void>((resolve,reject) => {socket.once("end",resolve);socket.once("error",reject);});
  try {
    await new Promise<void>((resolve,reject) => {socket.once("connect",resolve);socket.once("error",reject);});
    socket.write(["POST /attachments HTTP/1.1",`Host: ${url.host}`,`Authorization: Bearer ${h.grant.token}`,
      "Content-Type: application/octet-stream","X-Live-Smith-Filename: partial.wav",`Content-Length: ${bytes.byteLength}`,
      "Connection: close","",""].join("\r\n"));
    socket.write(bytes.subarray(0,partialLength));
    const mediaDirectory = join(h.directory,"live-smith-media");
    let observed = false;
    for(let attempt=0;attempt<200;attempt++) {
      const names = await readdir(mediaDirectory).catch(() => [] as string[]);
      for(const name of names.filter(name => name.startsWith(".staging-"))) {
        if ((await stat(join(mediaDirectory,name))).size === partialLength) observed = true;
      }
      if(observed) break;
      await delay(10);
    }
    assert.ok(observed,"The partial body must reach staging before Session deletion.");
    const controller = createHostAbortController();
    const deletion = attachmentMutationFence.run(sessionMutationFenceKey(h.directory,h.grant.client.sessionId),controller.signal,
      () => deleteSession(h.directory,h.grant.client.sessionId));
    const timer = setTimeout(() => controller.abort(),2000);
    try { await deletion; } finally { clearTimeout(timer); }
    socket.write(bytes.subarray(partialLength));
    await closed;
    assert.match(Buffer.concat(chunks).toString("utf8").split("\r\n",1)[0]!,/^HTTP\/1\.1 400 /);
    assert.deepEqual((await readdir(mediaDirectory)).filter(name => name.startsWith(".staging-")),[]);
    assert.deepEqual(await listPendingSessionAttachments(h.directory,h.grant.client.sessionId,[]),[]);
  } finally {socket.destroy();}
});
