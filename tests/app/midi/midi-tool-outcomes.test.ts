import { interceptStoredWrites } from "../../storage/support/sqlite-fault-test-helpers.js";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import { runAgentLoop } from "../../../src/agent/loop.js";
import { createMidiArtifactAuthoringToolset } from "../../../src/app/midi/midi-artifact-tools.js";
import { createHostAbortController } from "../../../src/runtime/host.js";
import { appendSessionEvent, loadSessionEvents } from "../../../src/storage/events.js";
import { listMidiArtifacts, readMidiArtifact } from "../../../src/storage/midi-artifacts.js";
import { createSession } from "../../../src/storage/sessions.js";

const authored = { label: "Melody", durationBeats: 8,
  tracks: [{ name: "Track", channel: 1, notes: [{ pitch: 60, startTime: 0, duration: 1, velocity: 100 }] }] };

test("tempo and meter can be saved independently and leave the other event absent", async t => {
  const directory = await fs.mkdtemp("/private/tmp/live-smith-midi-timing-");
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const session = await createSession(directory, { title: "Timing", projectKey: "set",
    scope: { kind: "selection", identity: "set", label: "Set" } });
  const tools = createMidiArtifactAuthoringToolset({ storageDirectory: directory, sessionId: session.id,
    signal: createHostAbortController().signal, actor: { kind: "mcp", clientId: "client", clientName: "Composer" } });
  const save = (extra: object) => tools.callTool({ id: "save", name: "save_midi_artifact", arguments: JSON.stringify({ ...authored, ...extra }) });
  for (const timing of [{ tempoBpm: 112.5 }, { timeSignature: { numerator: 3, denominator: 4 } }]) {
    const result = await save(timing);
    assert.equal(result.failed, undefined, result.content);
    const { parsed } = await readMidiArtifact(directory, session.id, JSON.parse(result.content).artifacts[0].artifactRef);
    assert.deepEqual(parsed.timing, { ...timing, tempoEventCount: Number("tempoBpm" in timing), timeSignatureEventCount: Number("timeSignature" in timing) });
  }
  for (const invalid of [{ tempoBpm: 0 }, { timeSignature: { numerator: 4 } }, { tempoBpm: 136, tracks: Array(32).fill(authored.tracks[0]) }]) {
    assert.equal((await save(invalid)).invalidArguments, true);
  }
  assert.equal((await listMidiArtifacts(directory, session.id)).length, 2);
});

for (const stopped of [false, true]) {
  test(`authoring records uncertainty after a MIDI metadata commit${stopped ? " even when stopped" : ""}`, async (t) => {
    const directory = await fs.mkdtemp("/private/tmp/live-smith-midi-outcome-");
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const session = await createSession(directory, { title: "MIDI authoring", projectKey: "set",
      scope: { kind: "track", identity: "10", label: "Bass" } });
    const controller = createHostAbortController();
    const { signal } = controller;
    let injected = false;
    const restore = interceptStoredWrites(t, { afterCommit: writes => {
      if (!injected && writes.some(write => write.key.endsWith(".midi.json"))) {
        injected = true;
        if (stopped) controller.abort();
        throw Object.assign(new Error("Metadata commit outcome unknown"), { code: "EIO" });
      }
    } });
    try {
      const onEvent = async (event: Parameters<typeof appendSessionEvent>[2]) => {
        await appendSessionEvent(directory, session.id, event);
      };
      let calls = 0;
      const requestTurn = async () => {
        calls++;
        return { content: null, toolCalls: [{ id: "save", name: "save_midi_artifact", arguments: JSON.stringify(authored) }] };
      };
      const tools = createMidiArtifactAuthoringToolset({ storageDirectory: directory, sessionId: session.id,
        signal, actor: { kind: "model", profileId: "profile", model: "test" } });
      const running = runAgentLoop({ maxConsecutiveFailures: 3, signal,
        externalTools: { names: ["save_midi_artifact"], execute: async call => tools.callTool(call) }, askModel: requestTurn,
        observe: async () => "", confirmActions: async () => false,
        executeActions: async () => ({ results: [], mutationCount: 0 }), onEvent });
      if (stopped) await assert.rejects(running, { name: "AbortError" });
      else await running;
      assert.equal(calls, 1);
      assert.equal(injected, true);
      assert.equal((await listMidiArtifacts(directory, session.id)).length, 1);
      const results = (await loadSessionEvents(directory, session.id)).filter(event => event.kind === "tool_result");
      assert.deepEqual(results.map(event => event.outcome), ["unknown"]);
    } finally { restore(); }
  });
}
