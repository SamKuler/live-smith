import assert from "node:assert/strict";
import test from "node:test";

import {
  cloneState,
  commandCalls,
  createDialogHarness,
  imageCapableState,
  jsonCalls,
  pendingImage,
  stateFixture,
  type DialogHarness,
} from "../support/chat-dialog.test-harness.js";

const historicalPrompt = "Original **request**\nKeep the exact source.";
const historyEdit = '[data-event-id="history-user"] [data-message-action="edit"]';
const recoveryEdit = '.queued-follow-up[data-queue-id] [data-message-action="edit"]';

function historyState() {
  const state = stateFixture();
  state.openSettingsOnLoad = false;
  state.events = [{
    id: "history-user",
    kind: "user",
    content: historicalPrompt,
    createdAt: "2026-08-01T00:00:00.000Z",
  }, {
    id: "history-error",
    kind: "error",
    content: "The request stopped after an earlier operation.",
    createdAt: "2026-08-01T00:00:01.000Z",
  }];
  return state;
}

function composer(harness: DialogHarness): HTMLTextAreaElement {
  const control = harness.document.querySelector<HTMLTextAreaElement>("#prompt");
  assert.ok(control);
  return control;
}

function submitComposer(harness: DialogHarness): void {
  composer(harness).dispatchEvent(new harness.window.KeyboardEvent("keydown", {
    bubbles: true,
    ctrlKey: true,
    key: "Enter",
  }));
}

function sentPrompts(harness: DialogHarness): unknown[] {
  return jsonCalls(harness, "/send").map(({ body }) =>
    body && typeof body === "object" && "prompt" in body ? body.prompt : undefined
  );
}

test("editing historical text keeps history intact until a resend and Escape restores the composer", async () => {
  const state = historyState();
  const harness = await createDialogHarness(state);
  try {
    harness.click(historyEdit);
    await harness.settle();
    assert.equal(composer(harness).value, historicalPrompt);
    assert.equal(harness.document.activeElement, composer(harness));
    assert.deepEqual(jsonCalls(harness, "/send"), []);
    assert.deepEqual(cloneState(harness.readBootstrappedClientStateReference()).events, state.events);
    assert.equal(harness.document.getElementById("composerMessageEdit")?.hidden, false);
    composer(harness).dispatchEvent(new harness.window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Escape" }));
    assert.equal(composer(harness).value, "");
    assert.equal(harness.document.getElementById("composerMessageEdit")?.hidden, true);
    assert.deepEqual(cloneState(harness.readBootstrappedClientStateReference()).events, state.events);
    assert.deepEqual(harness.errors, []);
  } finally {
    harness.close();
  }
});

test("editing another message asks before replacing an existing draft", async () => {
  const harness = await createDialogHarness(historyState());
  try {
    harness.input("#prompt", "Unsent draft");
    harness.click(historyEdit);
    assert.equal(composer(harness).value, "Unsent draft");
    await harness.cancelAppConfirmation();
    await harness.settle();
    assert.equal(composer(harness).value, "Unsent draft");

    harness.click(historyEdit);
    assert.equal(harness.document.querySelector("#appConfirmationAccept")?.textContent, "Replace draft");
    await harness.acceptAppConfirmation();
    await harness.settle();
    assert.equal(composer(harness).value, historicalPrompt);
    harness.click("#cancelMessageEdit");
    assert.equal(composer(harness).value, "Unsent draft");
    assert.deepEqual(jsonCalls(harness, "/send"), []);
    assert.deepEqual(harness.errors, []);
  } finally {
    harness.close();
  }
});

test("a newer draft written during replacement confirmation is never overwritten", async () => {
  const harness = await createDialogHarness(historyState());
  try {
    harness.input("#prompt", "Draft when asked");
    harness.click(historyEdit);
    harness.input("#prompt", "Newer draft while waiting");
    await harness.acceptAppConfirmation();
    await harness.settle();
    assert.equal(composer(harness).value, "Newer draft while waiting");
    assert.deepEqual(jsonCalls(harness, "/send"), []);
    assert.deepEqual(harness.errors, []);
  } finally {
    harness.close();
  }
});

test("a draft changed away and back during replacement still invalidates the old confirmation", async () => {
  const harness = await createDialogHarness(historyState());
  try {
    harness.input("#prompt", "Original draft");
    harness.click(historyEdit);
    harness.input("#prompt", "Intervening draft");
    harness.input("#prompt", "Original draft");
    await harness.acceptAppConfirmation();
    await harness.settle();
    assert.equal(composer(harness).value, "Original draft");
    assert.deepEqual(harness.errors, []);
  } finally {
    harness.close();
  }
});

test("switching Session during replacement does not copy text into the new Session", async () => {
  const harness = await createDialogHarness(historyState());
  try {
    harness.input("#prompt", "Session one draft");
    harness.click(historyEdit);
    harness.click('.session-entry[data-session-id="session-2"] .session-row');
    await harness.settle();
    harness.input("#prompt", "Session two draft");
    await harness.acceptAppConfirmation();
    await harness.settle();
    assert.equal(composer(harness).value, "Session two draft");
    harness.click('.session-entry[data-session-id="session-1"] .session-row');
    await harness.settle();
    assert.equal(composer(harness).value, "Session one draft");
    assert.deepEqual(jsonCalls(harness, "/send"), []);
    assert.deepEqual(harness.errors, []);
  } finally {
    harness.close();
  }
});

test("history can prepare a draft while a send awaits authoritative state", async () => {
  const harness = await createDialogHarness(historyState());
  try {
    harness.failNextSend("Request outcome unavailable.", "unknown");
    harness.failNextState("Current state unavailable.");
    harness.input("#prompt", "Unresolved request");
    harness.click("#sendButton");
    await harness.settle();
    const button = harness.document.querySelector<HTMLButtonElement>(historyEdit);
    assert.ok(button);
    assert.equal(button.disabled, false);
    harness.click(historyEdit);
    await harness.settle();
    assert.equal(composer(harness).value, historicalPrompt);
    assert.deepEqual(sentPrompts(harness), ["Unresolved request"]);
    assert.deepEqual(harness.errors, []);
  } finally {
    harness.close();
  }
});

test("a send started during replacement confirmation prevents late draft restoration", async () => {
  const harness = await createDialogHarness(historyState());
  try {
    harness.input("#prompt", "Request submitted while waiting");
    harness.click(historyEdit);
    harness.holdNextSend();
    harness.click("#sendButton");
    await Promise.resolve();
    await harness.acceptAppConfirmation();
    await harness.settle();
    assert.equal(composer(harness).value, "");
    assert.deepEqual(sentPrompts(harness), ["Request submitted while waiting"]);
    harness.releaseHeldSend();
    await harness.settle();
    assert.deepEqual(harness.errors, []);
  } finally {
    harness.close();
  }
});

test("history editing keeps consumed attachments in history and current pending files unchanged", async () => {
  const state = imageCapableState();
  state.openSettingsOnLoad = false;
  const consumed = pendingImage("consumed-image", "old.png", "image/png");
  const pending = pendingImage("pending-image", "new.png", "image/png");
  state.events = [{
    id: "history-user",
    kind: "user",
    content: historicalPrompt,
    createdAt: "2026-08-01T00:00:00.000Z",
    attachments: [consumed],
  }];
  state.pendingAttachments = [pending];
  const harness = await createDialogHarness(state);
  try {
    harness.click(historyEdit);
    await harness.settle();
    const current = cloneState(harness.readBootstrappedClientStateReference());
    assert.deepEqual(current.events, state.events);
    assert.deepEqual(current.pendingAttachments, [pending]);
    assert.equal(harness.document.querySelectorAll("#pendingAttachments [data-attachment-id]").length, 1);
    harness.click("#cancelMessageEdit");
    assert.deepEqual(cloneState(harness.readBootstrappedClientStateReference()).pendingAttachments, [pending]);
    assert.deepEqual(jsonCalls(harness, "/send"), []);
    assert.deepEqual(harness.errors, []);
  } finally {
    harness.close();
  }
});

test("explicitly editing a paused recovery replaces that head and preserves the queued tail", async () => {
  const harness = await createDialogHarness(historyState());
  try {
    harness.holdNextSend();
    harness.input("#prompt", "Failed original");
    harness.click("#sendButton");
    await Promise.resolve();
    harness.input("#prompt", "Queued tail");
    submitComposer(harness);
    harness.input("#prompt", "Newer unsent draft");
    harness.failNextSend("The prompt was not saved.", "not_persisted");
    harness.releaseHeldSend();
    await harness.settle();

    harness.click(recoveryEdit);
    await harness.acceptAppConfirmation();
    await harness.settle();
    assert.equal(composer(harness).value, "Failed original");
    harness.input("#prompt", "Edited recovery");
    harness.click("#sendButton");
    await harness.settle();
    assert.deepEqual(sentPrompts(harness), ["Failed original", "Edited recovery", "Queued tail"]);
    assert.notEqual(harness.sendIds[0], harness.sendIds[1]);
    assert.equal(harness.document.querySelector(".queued-follow-up"), null);
    assert.deepEqual(harness.errors, []);
  } finally {
    harness.close();
  }
});

test("editing historical text detaches it from an automatically restored failed draft", async () => {
  const state = historyState();
  const harness = await createDialogHarness(state);
  try {
    harness.failNextSend("The original was not saved.", "not_persisted");
    harness.input("#prompt", historicalPrompt);
    harness.click("#sendButton");
    await harness.settle();
    assert.equal(composer(harness).value, historicalPrompt);
    harness.click(historyEdit);
    await harness.settle();
    harness.input("#prompt", "Deliberate separate request");
    harness.click("#sendButton");
    await harness.settle();
    assert.deepEqual(sentPrompts(harness), [historicalPrompt, "Deliberate separate request", historicalPrompt]);
    assert.deepEqual(harness.errors, []);
  } finally {
    harness.close();
  }
});

test("an edited recovery remains owned by its original Session across navigation", async () => {
  const harness = await createDialogHarness(historyState());
  try {
    harness.failNextSend("The original was not saved.", "not_persisted");
    harness.input("#prompt", "Failed original");
    harness.click("#sendButton");
    await harness.settle();
    harness.input("#prompt", "Edited for session one");
    harness.click('.session-entry[data-session-id="session-2"] .session-row');
    await harness.settle();
    harness.input("#prompt", "Session two draft");
    harness.click('.session-entry[data-session-id="session-1"] .session-row');
    await harness.settle();
    assert.equal(composer(harness).value, "Edited for session one");
    harness.click("#sendButton");
    await harness.settle();
    assert.deepEqual(sentPrompts(harness), ["Failed original", "Edited for session one"]);
    harness.click('.session-entry[data-session-id="session-2"] .session-row');
    await harness.settle();
    assert.equal(composer(harness).value, "Session two draft");
    assert.deepEqual(harness.errors, []);
  } finally {
    harness.close();
  }
});

test("editing a failed Slash submission restores its source and sends only the edited argument", async () => {
  const harness = await createDialogHarness(historyState());
  try {
    harness.holdNextSend();
    harness.input("#prompt", "/queue   original guidance  ");
    submitComposer(harness);
    await Promise.resolve();
    harness.input("#prompt", "Newer draft");
    harness.failNextSend("The guidance was not saved.", "not_persisted");
    harness.releaseHeldSend();
    await harness.settle();
    harness.click(recoveryEdit);
    await harness.acceptAppConfirmation();
    await harness.settle();
    assert.equal(composer(harness).value, "/queue   original guidance  ");
    harness.input("#prompt", "/queue   edited guidance  ");
    submitComposer(harness);
    await harness.settle();
    assert.deepEqual(sentPrompts(harness), ["original guidance", "edited guidance"]);
    assert.deepEqual(harness.errors, []);
  } finally {
    harness.close();
  }
});

test("repeated edited failures retain only the latest failed head before the original tail", async () => {
  const harness = await createDialogHarness(historyState());
  try {
    harness.holdNextSend();
    harness.input("#prompt", "Original request");
    harness.click("#sendButton");
    await Promise.resolve();
    harness.input("#prompt", "Queued tail");
    submitComposer(harness);
    harness.failNextSend("Original was not saved.", "not_persisted");
    harness.releaseHeldSend();
    await harness.settle();
    const recoveryId = harness.document.querySelector<HTMLElement>(".queued-follow-up")?.dataset.queueId;
    assert.ok(recoveryId);

    harness.input("#prompt", "First revision");
    harness.failNextSend("Revision was not saved.", "not_persisted");
    harness.click("#sendButton");
    await harness.settle();
    assert.equal(composer(harness).value, "First revision");
    assert.equal(harness.document.querySelector<HTMLElement>(".queued-follow-up")?.dataset.queueId, recoveryId);
    assert.deepEqual(
      [...harness.document.querySelectorAll(".queued-follow-up .timeline-content")]
        .map((item) => item.textContent),
      ["First revision", "Queued tail"],
    );

    harness.input("#prompt", "Final revision");
    harness.click("#sendButton");
    await harness.settle();
    assert.deepEqual(sentPrompts(harness), ["Original request", "First revision", "Final revision", "Queued tail"]);
    assert.equal(new Set(harness.sendIds).size, 4);
    assert.deepEqual(harness.errors, []);
  } finally {
    harness.close();
  }
});

for (const command of ["/compact", "/clear"]) {
  test(`consuming ${command} detaches its draft from the retained failed request`, async () => {
    const harness = await createDialogHarness(historyState());
    try {
      harness.failNextSend("The original was not saved.", "not_persisted");
      harness.input("#prompt", "Failed original");
      harness.click("#sendButton");
      await harness.settle();
      const recoveryId = harness.document.querySelector<HTMLElement>(".queued-follow-up")?.dataset.queueId;
      assert.ok(recoveryId);

      harness.input("#prompt", command);
      submitComposer(harness);
      await harness.settle();
      if (command === "/clear") {
        harness.click('.session-entry[data-session-id="session-1"] .session-row');
        await harness.settle();
      }
      assert.equal(composer(harness).value, "");
      assert.equal(harness.document.querySelector<HTMLElement>(".queued-follow-up")?.dataset.queueId, recoveryId);
      assert.deepEqual(sentPrompts(harness), ["Failed original"]);

      harness.input("#prompt", "Unrelated new request");
      harness.click("#sendButton");
      await harness.settle();
      assert.deepEqual(sentPrompts(harness), ["Failed original", "Unrelated new request", "Failed original"]);
      assert.deepEqual(harness.errors, []);
    } finally {
      harness.close();
    }
  });
}

test("clearing and rewriting a restored draft still replaces the failed request", async () => {
  const harness = await createDialogHarness(historyState());
  try {
    harness.failNextSend("The original was not saved.", "not_persisted");
    harness.input("#prompt", "Failed original");
    harness.click("#sendButton");
    await harness.settle();
    harness.input("#prompt", "");
    harness.input("#prompt", "Rewritten failed request");
    harness.click("#sendButton");
    await harness.settle();
    assert.deepEqual(sentPrompts(harness), ["Failed original", "Rewritten failed request"]);
    assert.deepEqual(harness.errors, []);
  } finally {
    harness.close();
  }
});

test("a command cannot detach a newer recovery edit when its source draft no longer matches", async () => {
  const harness = await createDialogHarness(historyState());
  try {
    harness.failNextSend("The original was not saved.", "not_persisted");
    harness.input("#prompt", "Failed original");
    harness.click("#sendButton");
    await harness.settle();
    harness.holdNextCommand();
    harness.input("#prompt", "/compact");
    submitComposer(harness);
    await Promise.resolve();
    harness.input("#prompt", "Edited original while the command ran");
    harness.releaseHeldCommand();
    await harness.settle();
    assert.equal(composer(harness).value, "Edited original while the command ran");
    harness.click("#sendButton");
    await harness.settle();
    assert.deepEqual(sentPrompts(harness), ["Failed original", "Edited original while the command ran"]);
    assert.deepEqual(harness.errors, []);
  } finally {
    harness.close();
  }
});

for (const content of ["/clear", "/unknown value", "/queue /clear", "/steer /compact", "/"]) {
  test(`historical literal ${JSON.stringify(content)} stays a message when edited and sent`, async () => {
    const state = historyState();
    state.events[0]!.content = content;
    const harness = await createDialogHarness(state);
    try {
      harness.click(historyEdit);
      await harness.settle();
      assert.equal(composer(harness).value, `/queue ${content}`);
      assert.equal(harness.document.querySelector('[data-event-id="history-user"] .timeline-content')?.textContent, content);
      harness.click("#sendButton");
      await harness.settle();
      assert.deepEqual(jsonCalls(harness, "/send").map((call) => call.body), [{
        prompt: content,
        sessionId: "session-1",
      }]);
      assert.deepEqual(commandCalls(harness), []);
      assert.deepEqual(harness.errors, []);
    } finally {
      harness.close();
    }
  });
}

test("a failed edited literal command restores its safe composer source for further editing", async () => {
  const state = historyState();
  state.events[0]!.content = "/clear";
  const harness = await createDialogHarness(state);
  try {
    harness.click(historyEdit);
    await harness.settle();
    harness.failNextSend("The literal message was not saved.", "not_persisted");
    harness.click("#sendButton");
    await harness.settle();
    assert.equal(composer(harness).value, "/queue /clear");
    harness.input("#prompt", "/queue /unknown revised");
    harness.click("#sendButton");
    await harness.settle();
    assert.deepEqual(sentPrompts(harness), ["/clear", "/unknown revised"]);
    assert.deepEqual(commandCalls(harness), []);
    assert.deepEqual(harness.errors, []);
  } finally {
    harness.close();
  }
});


test("historical draft can be edited during generation without steering or stopping it", async () => {
  const harness = await createDialogHarness(historyState());
  try {
    harness.holdNextSend();
    harness.input("#prompt", "Ongoing request");
    harness.click("#sendButton");
    await harness.settle();
    harness.click(historyEdit);
    await harness.settle();
    assert.equal(composer(harness).value, historicalPrompt);
    harness.input("#prompt", "Next draft");
    assert.equal(jsonCalls(harness, "/send").length, 1);
    assert.equal(jsonCalls(harness, "/steer").length, 0);
    assert.equal(jsonCalls(harness, "/stop").length, 0);
    assert.equal(harness.document.querySelector("#sendButton")?.getAttribute("aria-label"), "Stop current response");
    assert.deepEqual(harness.errors, []);
  } finally { harness.close(); }
});

test("message edit replaces its visible tail during admission and restores it on rejection", async () => {
  const h = await createDialogHarness(historyState());
  try {
    h.click(historyEdit);
    await h.settle();
    h.input("#prompt", "Revised");
    h.holdNextSend();
    h.click("#sendButton");
    await h.settle();
    assert.equal(h.document.querySelector('[data-event-id="history-user"]'), null);
    assert.equal(h.document.querySelector('[data-event-id="history-error"]'), null);
    assert.equal(h.document.querySelector(".local-user-message .timeline-content")?.textContent, "Revised");
    const request = h.calls.find(call => call.path === "/send")!;
    assert.deepEqual(JSON.parse(new Headers(request.headers).get("X-Live-Smith-Message-Edit")!), {
      eventId: "history-user", lastEventId: "history-error",
    });
    h.failNextSend("Offline", "not_persisted");
    h.releaseHeldSend();
    await h.settle();
    assert.ok(h.document.querySelector(historyEdit));
    assert.equal(composer(h).value, "Revised");
    h.click("#sendButton");
    await h.settle();
    const retry = h.calls.filter(call => call.path === "/send").at(-1)!;
    assert.equal(new Headers(retry.headers).get("X-Live-Smith-Message-Edit"), new Headers(request.headers).get("X-Live-Smith-Message-Edit"));
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("a streamed replacement and its new history page remove the same tail, including later replies", async () => {
  const state = historyState();
  const first = { ...state.events[0]!, id: "first", content: "Earlier" };
  const next = { ...state.events[0]!, id: "follow-up", content: "Later" };
  const answer = { ...first, id: "answer", kind: "assistant" as const, content: "Old answer" };
  state.events = [first, state.events[0]!, answer, next];
  state.eventHistory = {historyId: "before", total: 4, latestSequence: 4};
  const h = await createDialogHarness(state);
  try {
    h.click(historyEdit);
    h.input("#prompt", "Updated");
    h.holdNextSend();
    h.click("#sendButton");
    await h.settle();
    const visible = () => [...h.document.querySelectorAll("#timeline [data-event-id]")].map(node => node.getAttribute("data-event-id"));
    assert.deepEqual(visible(), ["first"]);
    const replacement = { ...first, id: "revised", content: "Updated" };
    h.emitServerEvent({type: "session_event", sendId: h.sendIds[0], sessionId: "session-1",
      event: replacement, replacesEventId: "history-user"});
    assert.deepEqual(visible(), ["first", "revised"]);
    assert.equal(h.document.querySelector(".local-user-message"), null);
    const updated = cloneState(state);
    updated.events = [first, replacement, {...answer, id: "fresh", content: "New answer"}];
    updated.eventHistory = {historyId: "after", total: 3, latestSequence: 6};
    h.setServerState(updated);
    h.releaseHeldSend();
    await h.settle();
    assert.deepEqual(visible(), ["first", "revised", "fresh"]);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("cancelling after an edit was rejected cannot replay it as a queued send", async () => {
  const h = await createDialogHarness(historyState());
  try {
    h.click(historyEdit);
    h.input("#prompt", "Bad edit");
    h.failNextSend("Unavailable", "not_persisted");
    h.click("#sendButton");
    await h.settle();
    assert.equal(h.document.getElementById("composerMessageEdit")?.hidden, false);
    h.click("#cancelMessageEdit");
    h.input("#prompt", "Start another turn");
    submitComposer(h);
    await h.settle();
    assert.deepEqual(sentPrompts(h), ["Bad edit", "Start another turn"]);
    const request = h.calls.filter(call => call.path === "/send").at(-1)!;
    assert.equal(new Headers(request.headers).has("X-Live-Smith-Message-Edit"), false);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("a failed historical edit stays paused after a different send fails and is retried", async () => {
  const h = await createDialogHarness(historyState());
  try {
    h.click(historyEdit);
    await h.settle();
    h.input("#prompt", "/queue /stop");
    h.holdNextSend();
    submitComposer(h);
    await h.settle();
    h.input("#prompt", "Unrelated request");
    h.failNextSend("Offline", "not_persisted");
    h.releaseHeldSend();
    await h.settle();
    assert.equal(composer(h).value, "Unrelated request");
    h.failNextSend("Offline", "not_persisted");
    submitComposer(h);
    await h.settle();
    submitComposer(h);
    await h.settle();
    assert.deepEqual(sentPrompts(h), ["/stop", "Unrelated request", "Unrelated request"]);
    h.click(recoveryEdit);
    await h.settle();
    assert.equal(composer(h).value, "/queue /stop");
    assert.equal(h.document.getElementById("composerMessageEdit")?.hidden, false);
    h.click("#cancelMessageEdit");
    assert.equal(h.document.querySelector(".queued-follow-up"), null);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("cancelling a paused edit restores the draft typed during its failed send", async () => {
  const h = await createDialogHarness(historyState());
  try {
    h.click(historyEdit);
    await h.settle();
    h.input("#prompt", "Revised");
    h.holdNextSend();
    submitComposer(h);
    await h.settle();
    h.input("#prompt", "New draft");
    h.failNextSend("Offline", "not_persisted");
    h.releaseHeldSend();
    await h.settle();
    h.click(recoveryEdit);
    await h.acceptAppConfirmation();
    await h.settle();
    assert.equal(composer(h).value, "Revised");
    h.click("#cancelMessageEdit");
    assert.equal(composer(h).value, "New draft");
    assert.deepEqual(sentPrompts(h), ["Revised"]);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});
