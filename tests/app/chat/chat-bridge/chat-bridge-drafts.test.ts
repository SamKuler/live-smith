import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { URL } from "node:url";
import { runAgentFlow } from "../../../../src/app/agent-flow.js";
import type { LiveInteractionContext } from "../../../../src/live/context.js";
import { readChatDraft, saveChatDraft } from "../../../../src/storage/chat-drafts.js";
import { createSession } from "../../../../src/storage/sessions.js";
import { createSessionLifecycle } from "../../../../src/app/session/session-lifecycle.js";
import type { ChatBridgeState } from "../../../../src/ui/chat-state.js";
import { liveContextPresentationFixture } from "../../context/support/live-context.test-harness.js";

async function directory(t: test.TestContext) {
  const dir = await fs.mkdtemp(join(tmpdir(), "live-smith-drafts-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test("a draft survives a new chat view without entering conversation history or changing the saved brief", async t => {
  const storageDirectory = await directory(t);
  const interaction: LiveInteractionContext = { presentation: liveContextPresentationFixture("Lead"), summary: "Lead", target: {},
    scope: { kind: "track", identity: "track-1", label: "Lead" } };
  interaction.selectionContext = { refresh: () => interaction };
  const draft = { prompt: "Try a second verse", brief: { base: "", value: "Piano only" } };
  let checked = false;
  await runAgentFlow({ application: { song: { handle: { id: 1n } } }, environment: { storageDirectory },
    ui: { showModalDialog: async (url: string) => {
      const route = (path: string) => { const next = new URL(url); next.pathname = path; return next; };
      const read = async () => (await fetch(route("/state"))).json() as Promise<ChatBridgeState>;
      const initial = await read();
      const sessionId = initial.activeSessionId;
      const save = (value: unknown, revision: string | null = null) => fetch(route("/session-draft"), {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sessionId, revision, draft: value }),
      });
      assert.equal(initial.chatDraft, null);
      assert.equal((await save({ ...draft, unauthorized: true })).status, 400);
      const saved = await save(draft);
      assert.equal(saved.status, 200);
      const { revision } = await saved.json() as { revision: string };
      const replayed = await save(draft);
      assert.deepEqual(await replayed.json(), { revision });
      assert.equal((await save({prompt: "stale window"})).status, 409);
      const restored = await read();
      assert.deepEqual(restored.chatDraft, { ...draft, revision });
      assert.deepEqual(restored.events, initial.events);
      assert.equal(restored.sessions.find(s => s.id === sessionId)?.creativeBrief, undefined);
      assert.equal(restored.sessions.find(s => s.id === sessionId)?.hasContent, true);
      assert.equal((await save({prompt: ""}, revision)).status, 200);
      assert.equal((await read()).chatDraft, null);
      checked = true;
    } },
  } as never, interaction, { renderHtml: () => "<html></html>" });
  assert.equal(checked, true);
});

test("deleting a Session clears its draft and a late write cannot recreate it", async t => {
  const dir = await directory(t);
  const { id } = await createSession(dir, { title: "", projectKey: "set", scope: { kind: "track", identity: "1", label: "Lead" } }, { transient: true });
  const prompt = { prompt: "Pick up at bar four" };
  assert.equal(await saveChatDraft(dir, "other-set", id, null, prompt), false);
  const rev = await saveChatDraft(dir, "set", id, null, prompt);
  assert.ok(rev);
  const lifecycle = createSessionLifecycle({ storageDirectory: dir, withSessionMutation: (_session, _signal, run) => run(), notifySessionStateChanged() {} });
  await lifecycle.remove(id, new AbortController().signal, () => {});
  assert.equal(await readChatDraft(dir, id), null);
  assert.equal(await saveChatDraft(dir, "set", id, rev, prompt), false);
});
