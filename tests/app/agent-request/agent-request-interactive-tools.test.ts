import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { handleAgentRequest, type AgentModelTurnRequester } from "../../../src/app/agent-request.js";
import { runtimeProfileForSavedProfile } from "../../../src/app/model/model-request.js";
import { listSessionArtifacts, selectSessionArtifact } from "../../../src/app/session/session-artifacts.js";
import { createHostAbortController } from "../../../src/runtime/host.js";
import { cloneLibraryMaterial, saveLibraryMaterial } from "../../../src/storage/material-library.js";
import { listMidiArtifacts, readMidiArtifact } from "../../../src/storage/midi-artifacts.js";
import { createSession } from "../../../src/storage/sessions.js";
import { readToolArtifact, listToolArtifacts, readToolRunReceipt } from "../../../src/storage/tool-artifacts.js";
import { loadSessionEvents } from "../../../src/storage/events.js";
import { isSessionArtifacts } from "../../../src/ui/client/wire-contracts/artifacts.js";
import { toolAlgorithmFixture } from "../../runtime/support/tool-algorithm-harness.js";
import { liveContextPresentationFixture } from "../context/support/live-context.test-harness.js";
import { modelMessageText } from "../../model/support/model-message-test-helpers.js";
import type { ToolDefinition } from "../../../src/tools/contracts.js";

const definition: ToolDefinition = { name: "Pulse", description: "One pulse", html: "<!doctype html><button>Run</button>", inputKind: "none",
  source: "function generate({parameters,seed}) { if(seed===1) throw new Error('Repair pulse'); return {durationBeats:4,tracks:[{name:'Pulse',channel:1,notes:[{pitch:parameters.pitch,startTime:0,duration:1,velocity:90}]}]}; }",
  parametersSchema: { type: "object", properties: { pitch: { type: "integer", minimum: 0, maximum: 127 } }, required: ["pitch"], additionalProperties: false }, defaults: { pitch: 60 } };
const call = (name: string, args: unknown) => ({ content: "", toolCalls: [{ id: name, name, arguments: JSON.stringify(args) }] });
const done = () => ({ content: "Saved.", toolCalls: [] });

async function setup(t: test.TestContext) {
  const directory = await mkdtemp("/private/tmp/live-smith-interactive-request-");
  t.after(() => rm(directory, { force: true, recursive: true }));
  const session = await createSession(directory, { title: "Tools", projectKey: "project", editScopes: [], scope: { kind: "selection", identity: "set", label: "Set" } });
  const signal = createHostAbortController().signal;
  const { runtime } = await toolAlgorithmFixture(t);
  const song = { handle: { id: 1n }, tempo: 120, tracks: [], returnTracks: [], scenes: [], cuePoints: [] };
  const baseline = { ...song };
  const context = { application: { song }, environment: { storageDirectory: directory, tempDirectory: directory } } as never;
  const input = { storageDirectory: directory, sessionId: session.id, signal, projectKey: "project" };
  const run = (request: AgentModelTurnRequester, destinationId = session.id) => handleAgentRequest(context, directory,
    { presentation: liveContextPresentationFixture("Set"), summary: "Set", target: {}, scope: session.scope }, "Create and repair a MIDI tool.",
    runtimeProfileForSavedProfile({ id: "profile", name: "Profile", defaultModel: "model", connection: { kind: "direct-api", apiFamily: "openai", apiMode: "chat-completions", baseUrl: "https://example.test/v1", apiKey: "test-key" }, models: [{ model: "model", parameters: { maxOutputTokens: 4096, reasoning: { mode: "default" } }, advanced: {} }] }),
    "project", destinationId, { signal, algorithmRunner: runtime, onDelta() {}, onProgress() {}, onSessionEvent() {},
      confirmActions: async () => assert.fail("Tool creation does not request Live approval"),
      withActionExecutionLock: async () => assert.fail("Tool execution does not mutate Live") }, request);
  return { directory, session, input, run, assertUnchanged: () => assert.deepEqual(song, baseline) };
}

test("model creates, inspects, runs real QuickJS, repairs an algorithm error into v2 and runs again", async t => {
  const h = await setup(t);
  let turn = 0, v1 = "", v2 = "", firstMidi = "", lastRun = "";
  const fixed = { ...definition, source: definition.source.replace("if(seed===1) throw new Error('Repair pulse');", "") };
  await h.run(async request => {
    turn++;
    if (turn === 1) {
      const names = request.tools.filter(tool => tool.type === "function").map(tool => tool.function.name);
      for (const name of ["save_interactive_tool", "inspect_interactive_tool", "run_interactive_tool"]) assert.ok(names.includes(name));
      return call("save_interactive_tool", { definition });
    }
    const response = JSON.parse(modelMessageText(request.agentMessages.at(-1)));
    if (turn === 2) { v1 = response.artifacts[0].artifactRef; return call("inspect_interactive_tool", { artifactRef: v1, section: "source", limit: 12000 }); }
    if (turn === 3) { assert.equal(response.text, definition.source); return call("run_interactive_tool", { artifactRef: v1, parameters: { pitch: 64 }, seed: 0 }); }
    if (turn === 4) { firstMidi = response.artifacts[0].artifactRef; return call("run_interactive_tool", { artifactRef: v1, parameters: { pitch: 64 }, seed: 1 }); }
    if (turn === 5) { assert.match(response.error, /Repair pulse/); return call("save_interactive_tool", { definition: fixed, revisionOf: v1 }); }
    if (turn === 6) { v2 = response.artifacts[0].artifactRef; assert.equal(response.artifacts[0].version.number, 2); return call("run_interactive_tool", { artifactRef: v2, parameters: { pitch: 67 }, seed: 1 }); }
    assert.equal(turn, 7); lastRun = response.runId; assert.equal(response.artifacts[0].noteCount, 1); return done();
  });
  assert.equal((await readToolArtifact(h.directory, h.session.id, v1)).definition.source, definition.source);
  assert.equal((await readToolArtifact(h.directory, h.session.id, v2)).definition.source, fixed.source);
  assert.equal((await readMidiArtifact(h.directory, h.session.id, firstMidi)).parsed.notes[0]!.pitch, 64);
  assert.equal((await readToolRunReceipt(h.directory, h.session.id, lastRun)).output.tracks[0]!.notes[0]!.pitch, 67);
  const tools = await listToolArtifacts(h.directory, h.session.id); assert.equal(tools.length, 2);
  assert.deepEqual(tools[0]!.actor, { kind: "model", profileId: "profile", model: "model" });
  const catalog = await listSessionArtifacts(h.input);
  assert.ok(isSessionArtifacts(catalog)); assert.equal(catalog.total, 3);
  const summary = catalog.artifacts.find(item => item.ref.kind === "tool")!;
  assert.deepEqual(summary.ref, { kind: "tool", id: v2 }); assert.equal("source" in summary, false); assert.equal("html" in summary, false);
  assert.equal(JSON.stringify(summary).includes(definition.html), false);
  assert.equal(summary.generation, undefined, "creation call arguments contain source and stay in exact history rather than catalog snapshots");
  assert.ok((await loadSessionEvents(h.directory, h.session.id)).some(event => event.artifacts?.some(ref => ref.kind === "tool")));

  const { projectKey, signal } = h.input;
  const assertCurrent = () => {};
  const favorite = await saveLibraryMaterial(h.directory, { ...h.input, artifact: { kind: "tool", id: v2 }, assertCurrent });
  const destination = await createSession(h.directory, { title: "Reuse", projectKey, scope: h.session.scope, editScopes: [] });
  const copied = await cloneLibraryMaterial(h.directory, { id: favorite.id, sessionId: destination.id, projectKey, signal, assertCurrent });
  let importedMidi = "";
  await h.run(async request => {
    const message = request.agentMessages.at(-1);
    if (message?.role !== "tool") return call("run_interactive_tool", { artifactRef: copied.id, parameters: { pitch: 72 }, seed: 1 });
    importedMidi = JSON.parse(modelMessageText(message)).artifacts[0].artifactRef;
    return done();
  }, destination.id);
  const imported = await readMidiArtifact(h.directory, destination.id, importedMidi);
  assert.equal(imported.parsed.notes[0]?.pitch, 72);
  assert.equal(imported.artifact.source?.kind === "tool" && imported.artifact.source.toolArtifactId, copied.id);
  h.assertUnchanged();
});

test("selected exact source binds revision admission, chunk inspection reconstructs full source and metadata", async t => {
  const h = await setup(t);
  const large = { ...definition, source: `${definition.source}\n/*${"long source ".repeat(2500)}*/` };
  let original = "";
  let turn = 0;
  await h.run(async request => {
    if (++turn === 1) return call("save_interactive_tool", { definition: large });
    original = JSON.parse(modelMessageText(request.agentMessages.at(-1))).artifacts[0].artifactRef; return done();
  });
  await selectSessionArtifact({ ...h.input, selection: { action: "continue", candidate: { kind: "tool", id: original } } });
  turn = 0; let reconstructed = "", next = 0;
  await h.run(async request => {
    if (++turn === 1) return call("inspect_interactive_tool", { artifactRef: original, section: "metadata" });
    const response = JSON.parse(modelMessageText(request.agentMessages.at(-1)));
    if (turn === 2) { assert.deepEqual(response.definition.parametersSchema, definition.parametersSchema); assert.equal(response.sourceLength, large.source.length); return call("inspect_interactive_tool", { artifactRef: original, section: "source", offset: 0 }); }
    if (response.section === "source") {
      reconstructed += response.text; next = response.nextOffset;
      if (next !== undefined) return call("inspect_interactive_tool", { artifactRef: original, section: "source", offset: next });
      assert.equal(reconstructed, large.source); return call("save_interactive_tool", { definition, revisionOf: "other-tool" });
    }
    if (response.error) { assert.match(response.error, /selected tool revision/); return call("save_interactive_tool", { definition }); }
    assert.equal(response.artifacts[0].version.derivedFromId, original); return done();
  });
  assert.equal((await listToolArtifacts(h.directory, h.session.id)).length, 2);
  assert.deepEqual(await listMidiArtifacts(h.directory, h.session.id), []);
});

test("tool details expand only requested operations for one send and leave the execution validators intact", async t => {
  const h = await setup(t);
  let turn = 0;
  let initial = 0;
  const { sessionNativeTools } = await import("../../../src/app/tools/tool-runtime.js");
  const full = sessionNativeTools(true, false, "model");
  const sdk = full.find(tool => tool.function.name === "save_interactive_tool")!.function.description;
  const baseline = JSON.stringify(full).length;
  await h.run(async request => {
    turn++;
    const tools = new Map(request.tools.filter(tool => tool.type === "function").map(tool => [tool.function.name, tool.function]));
    const size = JSON.stringify(request.tools).length;
    if (turn === 1) {
      initial = size;
      assert.ok(initial < baseline / 3, `sent ${initial} of ${baseline} characters`);
      assert.ok(tools.has("save_midi_artifact") && tools.has("inspect_score_artifact"));
      return call("load_tool_details", { names: ["insert-annotation", "unknown-edit"] });
    }
    if (turn === 2) {
      assert.equal(size, initial);
      return call("load_tool_details", { names: ["create_midi_clip", "add-part", "save_interactive_tool"] });
    }
    if (turn === 3) {
      assert.equal(tools.get("save_interactive_tool")!.description, sdk);
      const properties = (name: string) => tools.get(name)!.parameters!.properties as Record<string, { items: Record<string, unknown[]> }>;
      const live = properties("apply_live_actions").actions!.items.anyOf!;
      const score = properties("save_score_artifact").edits!.items.oneOf!;
      assert.equal(live.length, 1);
      assert.equal(score.length, 2);
      const fields = (live[0] as { properties: Record<string, unknown> }).properties;
      assert.ok(fields.notes && fields.startBeat);
      return call("save_score_artifact", { label: "Invalid", expectedRevision: 1, edits: [{ type: "add-part" }] });
    }
    assert.equal(turn, 4);
    const results = (await loadSessionEvents(h.directory, h.session.id)).filter(e => e.kind === "tool_result");
    assert.deepEqual(results.map(e => e.outcome), ["failed", "success", "failed"]);
    return done();
  });
  await h.run(async request => {
    assert.equal(JSON.stringify(request.tools).length, initial);
    return done();
  });
  assert.equal(turn, 4);
  h.assertUnchanged();
});
