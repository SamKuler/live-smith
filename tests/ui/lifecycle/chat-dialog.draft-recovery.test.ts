import assert from "node:assert/strict";
import test from "node:test";
import { commandCalls, createDialogHarness, jsonCalls, stateFixture, waitForCondition, type DialogHarness } from "../support/chat-dialog.test-harness.js";
import type { ChatDraft } from "../../../src/model/chat-draft.js";

const value = (h: DialogHarness, selector: string) => h.document.querySelector<HTMLTextAreaElement>(selector)!.value;
function snapshotTab(h: DialogHarness) {
  const storage = h.window.sessionStorage;
  const snapshot = new Map<string, string>();
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)!;
    snapshot.set(key, storage.getItem(key)!);
  }
  return snapshot;
}

function captureWrites(h: DialogHarness, save: (draft: ChatDraft, revision: string | null) => Promise<Response>) {
  const original = h.window.fetch;
  Object.defineProperty(h.window, "fetch", { configurable: true, value: async (url: string, init?: RequestInit) => {
    if (new URL(url).pathname !== "/session-draft") return original(url, init);
    const data = JSON.parse(String(init?.body));
    return save(data.draft, data.revision);
  } });
}

test("reopening the Session recovers the composer and unsaved brief while keeping the saved brief separate", async () => {
  const state = stateFixture(); state.openSettingsOnLoad = false; state.chatDraft = null;
  const h = await createDialogHarness(state);
  let written: ChatDraft | undefined;
  try {
    captureWrites(h, async draft => {
      written = draft;
      return Response.json({ revision: "draft-1" });
    });
    h.input("#prompt", "Vary the chorus");
    h.input("#creativeBrief", "Keep the pickup");
    h.click("#closeButton");
    await waitForCondition(() => h.hostMessages.length > 0, "close waits for the draft write");
    assert.deepEqual(written, {prompt: "Vary the chorus", brief: {base: "", value: "Keep the pickup"}});
    assert.deepEqual(commandCalls(h), []);
    assert.deepEqual(jsonCalls(h, "/send"), []);
  } finally { h.close(); }
  state.chatDraft = { ...written!, revision: "draft-1" };
  state.sessions.find(session => session.id === state.activeSessionId)!.creativeBrief = "A different saved brief";
  const next = await createDialogHarness(state);
  try {
    assert.equal(value(next, "#prompt"), "Vary the chorus");
    assert.equal(value(next, "#creativeBrief"), "Keep the pickup");
    assert.equal(next.document.querySelector<HTMLButtonElement>("#saveCreativeBriefButton")!.disabled, true);
    next.click("#rebaseCreativeBriefButton");
    assert.equal(next.document.querySelector<HTMLButtonElement>("#saveCreativeBriefButton")!.disabled, false);
    assert.equal(commandCalls(next).length, 0);
    assert.equal(jsonCalls(next, "/send").length, 0);
  } finally { next.close(); }
});

test("an immediate reload restores only this Session's unsent text before the host saves it", async () => {
  const state = stateFixture(); state.openSettingsOnLoad = false;
  const h = await createDialogHarness(state);
  let snapshot: Map<string, string>;
  try {
    h.input("#prompt", "MIDI idea");
    h.input("#creativeBrief", "One octave up");
    snapshot = snapshotTab(h);
  } finally { h.close(); }
  const next = await createDialogHarness(state, undefined, {
    beforeParse(window) { for (const [key, text] of snapshot) window.sessionStorage.setItem(key, text); },
  });
  try {
    assert.equal(value(next, "#prompt"), "MIDI idea");
    assert.equal(value(next, "#creativeBrief"), "One octave up");
    next.click('[data-session-id="session-2"] .session-row'); await next.settle();
    assert.equal(value(next, "#prompt"), "");
    assert.equal(value(next, "#creativeBrief"), "");
    assert.deepEqual(jsonCalls(next, "/send"), []);
  } finally { next.close(); }
});

test("edits during a draft save are written in order, and a failed write keeps close protection", async () => {
  const state = stateFixture(); state.openSettingsOnLoad = false; state.chatDraft = null;
  const h = await createDialogHarness(state);
  const pending = Promise.withResolvers<Response>();
  const writes: [string, string | null][] = [];
  try {
    captureWrites(h, async (draft, revision) => {
      writes.push([draft.prompt, revision]);
      return writes.length === 1 ? pending.promise : Response.json({}, { status: 409 });
    });
    h.input("#prompt", "A");
    await waitForCondition(() => writes.length === 1, "expected the initial draft save");
    h.input("#prompt", "B");
    h.click("#closeButton");
    pending.resolve(Response.json({revision: "draft-1"}));
    await waitForCondition(() => !h.document.querySelector<HTMLElement>("#appConfirmation")!.hidden, "failed save keeps close protection");
    assert.deepEqual(writes, [["A", null], ["B", "draft-1"]]);
    h.click("#appConfirmationCancel"); await h.settle();
    assert.equal(value(h, "#prompt"), "B");
    assert.deepEqual(h.hostMessages, []);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("sending a restored prompt clears only that prompt and preserves an unpublished brief", async () => {
  const state = stateFixture(); state.openSettingsOnLoad = false;
  const brief = { base: "", value: "Only edit the brass" };
  state.chatDraft = { prompt: "Change the last bar", brief, revision: "draft-1" };
  const h = await createDialogHarness(state);
  const writes: ChatDraft[] = [];
  try {
    captureWrites(h, async draft => {
      writes.push(draft);
      return Response.json({ revision: "draft-2" });
    });
    h.click("#sendButton"); await h.settle();
    await waitForCondition(() => writes.length > 0, "expected the consumed message to be cleared");
    assert.deepEqual(writes, [{prompt: "", brief}]);
    const sends = jsonCalls(h, "/send");
    assert.equal(sends.length, 1);
    assert.deepEqual(sends[0]!.body, { sessionId: state.activeSessionId, prompt: "Change the last bar" });
    assert.equal(value(h, "#creativeBrief"), brief.value);
    assert.equal(value(h, "#prompt"), "");
  } finally { h.close(); }
});

function archiveFirstSession(h: DialogHarness) {
  h.click('[data-session-menu-button="session-1"]');
  h.click('[data-session-id="session-1"] [data-session-action="archive"]');
}

test("archive waits for the latest message and brief even before autosave starts", async () => {
  const state = stateFixture();
  state.openSettingsOnLoad = false;
  state.chatDraft = { prompt: "First version", revision: "draft-1" };
  // The archive response projects the next active Session, which has no draft.
  const h = await createDialogHarness(state, undefined, { serverState: { ...state, chatDraft: null } });
  const receipt = Promise.withResolvers<Response>();
  const writes: [ChatDraft, string | null][] = [];
  try {
    captureWrites(h, async (draft, revision) => {
      writes.push([draft, revision]);
      return receipt.promise;
    });
    h.input("#prompt", "Last version");
    h.input("#creativeBrief", "Keep the bass");
    archiveFirstSession(h);
    await h.settle();
    assert.deepEqual(writes, [[{ prompt: "Last version", brief: { base: "", value: "Keep the bass" } }, "draft-1"]]);
    assert.deepEqual(commandCalls(h), []);
    receipt.resolve(Response.json({ revision: "draft-2" }));
    await h.settle();
    assert.deepEqual(commandCalls(h).map(call => call.body), [{ kind: "archive_session", sessionId: "session-1" }]);
    assert.equal(value(h, "#prompt"), "");
    h.click('[data-session-menu-button="session-1"]');
    h.click('[data-session-id="session-1"] [data-session-action="unarchive"]');
    await h.settle();
    h.setServerState({ ...state, chatDraft: { ...writes[0]![0], revision: "draft-2" } });
    h.click('[data-session-id="session-1"] .session-row');
    await h.settle();
    assert.equal(value(h, "#prompt"), "Last version");
    assert.equal(value(h, "#creativeBrief"), "Keep the bass");
    assert.deepEqual(jsonCalls(h, "/send"), []);
  } finally { h.close(); }
});

test("a failed in-flight draft save cancels archive and leaves the editor available for retry", async () => {
  const state = stateFixture();
  state.openSettingsOnLoad = false;
  state.chatDraft = null;
  const h = await createDialogHarness(state);
  const receipt = Promise.withResolvers<Response>();
  const writes: string[] = [];
  try {
    captureWrites(h, async draft => {
      writes.push(draft.prompt);
      return writes.length === 1 ? receipt.promise : Response.json({ revision: "draft-1" });
    });
    h.input("#prompt", "Incomplete idea");
    await waitForCondition(() => writes.length === 1, "autosave started");
    archiveFirstSession(h);
    receipt.reject(new Error("Connection lost"));
    await h.settle();
    assert.deepEqual(commandCalls(h), []);
    assert.equal(value(h, "#prompt"), "Incomplete idea");
    assert.equal(h.document.querySelector<HTMLTextAreaElement>("#prompt")!.disabled, false);
    h.input("#prompt", "Revised idea");
    archiveFirstSession(h);
    await h.settle();
    assert.deepEqual(writes, ["Incomplete idea", "Revised idea"]);
    assert.deepEqual(commandCalls(h).map(call => call.body), [{ kind: "archive_session", sessionId: "session-1" }]);
  } finally { h.close(); }
});

test("clearing after a lost receipt deletes the committed draft using its actual revision", async () => {
  const state = stateFixture();
  state.openSettingsOnLoad = false;
  state.chatDraft = null;
  const h = await createDialogHarness(state);
  const writes: [string, string | null][] = [];
  try {
    captureWrites(h, async (draft, revision) => {
      writes.push([draft.prompt, revision]);
      if (writes.length === 1) {
        h.setServerState({ ...state, chatDraft: { ...draft, revision: "draft-1" } });
        throw new Error("Receipt lost");
      }
      return Response.json({ revision: null });
    });
    h.input("#prompt", "Discard me");
    await waitForCondition(() => writes.length === 1, "host received the draft");
    h.input("#prompt", "");
    await h.settle();
    assert.deepEqual(writes, [["Discard me", null], ["", "draft-1"]]);
    h.click("#closeButton");
    await waitForCondition(() => h.hostMessages.length > 0, "draft cleared without a discard prompt");
    assert.deepEqual(jsonCalls(h, "/send"), []);
  } finally { h.close(); }
});

test("a lost receipt never authorizes clearing a newer draft from a second window", async () => {
  const state = stateFixture();
  state.openSettingsOnLoad = false;
  state.chatDraft = { prompt: "Original", revision: "draft-1" };
  const h = await createDialogHarness(state);
  const receipt = Promise.withResolvers<Response>();
  const writes: [string, string | null][] = [];
  try {
    captureWrites(h, async (draft, revision) => {
      writes.push([draft.prompt, revision]);
      if (writes.length === 1) return receipt.promise;
      return Response.json({}, { status: 409 });
    });
    h.input("#prompt", "My change");
    await waitForCondition(() => writes.length === 1, "save started");
    h.input("#prompt", "");
    h.setServerState({ ...state, chatDraft: { prompt: "Peer change", revision: "draft-3" } });
    receipt.reject(new Error("Receipt lost"));
    await h.settle();
    archiveFirstSession(h);
    await h.settle();
    assert.deepEqual(commandCalls(h), []);
    assert.deepEqual(writes, [["My change", "draft-1"]]);
    assert.equal(value(h, "#prompt"), "");
  } finally { h.close(); }
});

test("reload recovers edits made while the preceding draft write was awaiting its receipt", async () => {
  const state = stateFixture();
  state.openSettingsOnLoad = false;
  state.chatDraft = null;
  const h = await createDialogHarness(state);
  const receipt = Promise.withResolvers<Response>();
  let committed: ChatDraft | undefined;
  let snapshot: Map<string, string>;
  try {
    captureWrites(h, async draft => {
      committed = draft;
      return receipt.promise;
    });
    h.input("#prompt", "First take");
    await waitForCondition(() => !!committed, "first write reached storage");
    h.input("#creativeBrief", "Leave space for vocals");
    snapshot = snapshotTab(h);
  } finally { h.close(); }
  state.chatDraft = { ...committed!, revision: "draft-1" };
  const next = await createDialogHarness(state, undefined, {
    beforeParse(window) {
      for (const [key, text] of snapshot) window.sessionStorage.setItem(key, text);
    },
  });
  try {
    const writes: [ChatDraft, string | null][] = [];
    captureWrites(next, async (draft, revision) => {
      writes.push([draft, revision]);
      return Response.json({ revision: "draft-2" });
    });
    assert.equal(value(next, "#prompt"), "First take");
    assert.equal(value(next, "#creativeBrief"), "Leave space for vocals");
    next.click("#closeButton");
    await waitForCondition(() => next.hostMessages.length > 0, "the newer brief saved on close");
    assert.deepEqual(writes, [[{
      prompt: "First take", brief: { base: "", value: "Leave space for vocals" },
    }, "draft-1"]]);
  } finally { next.close(); }
});

test("a brief stays locked through archive and a saved archived draft needs no discard prompt", async () => {
  const state = stateFixture();
  state.openSettingsOnLoad = false;
  state.chatDraft = null;
  const h = await createDialogHarness(state);
  const brief = h.document.querySelector<HTMLTextAreaElement>("#creativeBrief")!;
  try {
    captureWrites(h, async () => Response.json({ revision: "draft-1" }));
    h.input("#creativeBrief", "Keep the strings");
    h.holdNextCommand();
    archiveFirstSession(h);
    await waitForCondition(() => commandCalls(h).length === 1, "archive was sent");
    const lockedDuringArchive = brief.disabled;
    h.releaseHeldCommand();
    await h.settle();
    assert.equal(brief.value, "");
    assert.equal(brief.disabled, false);
    h.click("#closeButton");
    await h.settle();
    assert.deepEqual({ lockedDuringArchive, closed: h.hostMessages.length > 0 }, { lockedDuringArchive: true, closed: true });
  } finally { h.close(); }
});
