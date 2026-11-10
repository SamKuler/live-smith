import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { URL } from "node:url";
import test from "node:test";
import { createAgentRuntime } from "../../../src/app/agent-flow.js";
import { parseCommandInput } from "../../../src/app/chat/chat-bridge-http.js";
import { sessionMutationFence } from "../../../src/app/session/session-fences.js";
import { sessionMutationFenceKey } from "../../../src/app/session/session-mutation-fence.js";
import { listSessionArtifacts, selectSessionArtifact } from "../../../src/app/session/session-artifacts.js";
import { readSessionArtifactDeletions } from "../../../src/storage/artifact-deletions.js";
import { appendSessionEvent } from "../../../src/storage/events.js";
import { readMidiArtifact, saveMidiArtifact } from "../../../src/storage/midi-artifacts.js";
import { createSession, listSessions } from "../../../src/storage/sessions.js";
import type { ChatDialogState } from "../../../src/ui/chat-state.js";
import { midiBytes, noteTrack } from "../../attachments/support/midi-test-helpers.js";
import { liveContextPresentationFixture } from "../context/support/live-context.test-harness.js";

async function harness(t: test.TestContext) {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "live-smith-artifact-delete-command-")));
  const runtime = await createAgentRuntime({
    application: { song: { handle: { id: 1n } } }, environment: { storageDirectory: directory },
  } as never, { presentation: liveContextPresentationFixture("Lead"), summary: "Track: Lead", target: {},
    scope: { kind: "track", identity: "track-1", label: "Lead" } }, { renderHtml: () => "<html></html>" });
  t.after(async () => { await runtime.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const url = new URL(runtime.url);
  const endpoint = (pathname: string) => {
    const target = new URL(pathname, url); target.searchParams.set("token", url.searchParams.get("token")!); return target;
  };
  const state = async () => {
    const response = await fetch(endpoint("/state")); assert.equal(response.status, 200);
    return response.json() as Promise<ChatDialogState>;
  };
  let sequence = 0;
  const command = (input: unknown) => fetch(endpoint("/command"), { method: "POST",
    headers: { "Content-Type": "application/json", "X-Live-Smith-Command-Id": `artifact-delete-${++sequence}` },
    body: JSON.stringify(input) });
  const sessionId = (await state()).activeSessionId;
  const session = (await listSessions(directory)).find(entry => entry.id === sessionId)!;
  const signal = new AbortController().signal;
  const save = (revisionOf?: string) => saveMidiArtifact(directory, sessionId, { connectionId: "midi-generator", serverId: "midi", toolName: "make_midi",
    label: "Lead melody", bytes: midiBytes({ tracks: [noteTrack()] }), signal, ...(revisionOf ? { revisionOf } : {}) });
  return { directory, runtime, endpoint, state, command, sessionId, session, signal, save };
}

test("artifact deletion commands accept exact owned refs and explicit scopes", () => {
  for (const kind of ["midi", "audio", "device-parameters", "tool"] as const) {
    for (const scope of ["version", "group"] as const) {
      const input = { kind: "delete_artifact", sessionId: "session-one", artifact: { kind, id: "artifact-one" }, scope };
      assert.deepEqual(parseCommandInput(input), input);
      for (const invalid of [{ ...input, scope: "all" }, { ...input, path: "/tmp/file" },
        { ...input, artifact: { ...input.artifact, id: "../other" } }, { ...input, sessionId: "../other" },
        { ...input, artifact: { ...input.artifact, sessionId: "another-session" } }]) {
        assert.throws(() => parseCommandInput(invalid));
      }
    }
  }
});

test("delete command updates the current catalog and clears deleted continuation and default references", async t => {
  const h = await harness(t);
  const first = await h.save(); const second = await h.save(first.id);
  const input = { storageDirectory: h.directory, sessionId: h.sessionId, projectKey: h.session.projectKey, signal: h.signal };
  const artifact = { kind: "midi" as const, id: second.id };
  await selectSessionArtifact({ ...input, selection: { action: "continue", candidate: artifact } });
  await selectSessionArtifact({ ...input, selection: { action: "primary", group: { kind: "midi", id: first.id }, candidate: artifact } });
  const response = await h.command({ kind: "delete_artifact", sessionId: h.sessionId, artifact, scope: "version" });
  const body = await response.text(); assert.equal(response.status, 200, body);
  assert.deepEqual((JSON.parse(body) as ChatDialogState).deletedArtifacts, [artifact]);
  const remaining = await listSessionArtifacts(input);
  assert.equal(remaining.total, 1); assert.equal(remaining.unavailableCount, 0);
  assert.equal(remaining.artifacts[0]!.ref.id, first.id);
  assert.equal(remaining.continuation, undefined); assert.equal(remaining.artifacts[0]!.primary, undefined);
  await assert.rejects(readMidiArtifact(h.directory, h.sessionId, second.id, h.signal));
  const third = await h.save(first.id);
  assert.equal(third.version?.number, 3);
  const deletion = await h.command({ kind: "delete_artifact", sessionId: h.sessionId, artifact: { kind: "midi", id: first.id }, scope: "group" });
  assert.equal(deletion.status, 200, await deletion.text());
  assert.equal((await listSessionArtifacts(input)).total, 0);
  assert.deepEqual(new Set((await h.state()).deletedArtifacts?.map(ref => ref.id)), new Set([first.id, second.id, third.id]));
});

test("deletion rejects foreign Session ownership and active sends without touching artifacts", async t => {
  const h = await harness(t); const artifact = { kind: "midi" as const, id: (await h.save()).id };
  const foreign = await createSession(h.directory, { title: "Other Set", projectKey: "another-live-set",
    scope: { kind: "track", identity: "other-track", label: "Other" } });
  for (const input of [
    { kind: "delete_artifact", sessionId: foreign.id, artifact, scope: "version" },
    { kind: "delete_artifact", sessionId: h.sessionId, artifact: { kind: "midi", id: "foreign-midi" }, scope: "group" },
  ]) {
    const response = await h.command(input); assert.ok(response.status >= 400); await response.text();
  }
  let release!: () => void; let enter!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const held = sessionMutationFence.runNamed(sessionMutationFenceKey(h.directory, h.sessionId), "send", undefined, async () => {
    enter(); await new Promise<void>(resolve => { release = resolve; });
  });
  await entered;
  try {
    const response = await h.command({ kind: "delete_artifact", sessionId: h.sessionId, artifact, scope: "version" });
    assert.equal(response.status, 409, await response.text());
  } finally { release(); await held; }
  assert.equal((await readMidiArtifact(h.directory, h.sessionId, artifact.id, h.signal)).artifact.id, artifact.id);
  assert.deepEqual(await readSessionArtifactDeletions(h.directory, h.sessionId), []);
});

test("deleting the Session removes its artifact deletion history", async t => {
  const h = await harness(t); const artifact = { kind: "midi" as const, id: (await h.save()).id };
  const removed = await h.command({ kind: "delete_artifact", sessionId: h.sessionId, artifact, scope: "version" });
  assert.equal(removed.status, 200, await removed.text());
  const deleted = await h.command({ kind: "delete_session", sessionId: h.sessionId });
  assert.equal(deleted.status, 200, await deleted.text());
  assert.deepEqual(await readSessionArtifactDeletions(h.directory, h.sessionId), []);
});

test("pending artifact source survives history pagination and clears on consumption or deletion", async t => {
  const h = await harness(t);
  const artifact = { kind: "midi" as const, id: (await h.save()).id };
  const choose = async () => {
    const response = await h.command({ kind: "select_artifact", sessionId: h.sessionId, selection: { action: "continue", candidate: artifact } });
    assert.equal(response.status, 200, await response.text());
  };
  await choose();
  for (let index = 0; index < 105; index++) {
    await appendSessionEvent(h.directory, h.sessionId, { kind: "tool_result", name: "inspect", content: `Observation ${index}` });
  }
  const paged = await h.state();
  assert.equal(paged.events.some(event => event.candidateSelection), false);
  assert.deepEqual(paged.pendingArtifactSource, artifact);
  await appendSessionEvent(h.directory, h.sessionId, { kind: "user", content: "Create the variation" });
  assert.equal((await h.state()).pendingArtifactSource, null);
  await choose();
  const deleted = await h.command({ kind: "delete_artifact", sessionId: h.sessionId, artifact, scope: "version" });
  assert.equal(deleted.status, 200, await deleted.text());
  assert.equal((await h.state()).pendingArtifactSource, null);
});
