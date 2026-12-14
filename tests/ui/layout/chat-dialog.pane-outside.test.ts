import assert from "node:assert/strict";
import test from "node:test";
import { commandCalls, createDialogHarness, stateFixture, type DialogHarness } from "../support/chat-dialog.test-harness.js";

function pointer(h: DialogHarness, selector: string, type = "pointerdown", init: PointerEventInit = {}) {
  const event = new h.window.PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, button: 0, ...init });
  h.document.querySelector(selector)!.dispatchEvent(event);
  return event;
}

function click(h: DialogHarness, selector: string, init: MouseEventInit = {}) {
  const event = new h.window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init });
  h.document.querySelector(selector)!.dispatchEvent(event);
  return event;
}

async function outsideHarness(width = 1024) {
  const state = stateFixture();
  state.openSettingsOnLoad = false;
  return createDialogHarness(state, undefined, { beforeParse(window) { Object.defineProperty(window, "innerWidth", { configurable: true, value: width }); } });
}

test("an outside primary click closes Inspector, preserves its draft, and consumes the background action", async () => {
  const h = await outsideHarness();
  try {
    pointer(h, "#settingsButton");
    click(h, "#settingsButton");
    const inspector = h.document.getElementById("inspectorPane")!;
    assert.equal(inspector.hidden, false, "the opening gesture leaves Inspector open");
    h.click("#settingsInspectorScope");
    h.input("#profileName", "Draft studio name");
    h.document.getElementById("profileName")!.focus();
    let backgroundClicks = 0;
    h.document.getElementById("sendButton")!.addEventListener("click", () => { backgroundClicks += 1; });
    assert.equal(pointer(h, "#sendButton").defaultPrevented, true);
    assert.equal(inspector.hidden, false, "keep the background inert until the click completes");
    assert.equal(click(h, "#sendButton").defaultPrevented, true);
    assert.equal(inspector.hidden, true);
    assert.equal(backgroundClicks, 0);
    assert.equal(h.document.getElementById("chatPage")!.hasAttribute("inert"), false);
    assert.equal(h.document.activeElement?.id, "settingsButton");
    h.click("#settingsButton");
    assert.equal(h.document.querySelector<HTMLInputElement>("#profileName")!.value, "Draft studio name");
    assert.deepEqual(commandCalls(h), []);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("Inspector retains inside gestures, owned help, native selects, and right clicks", async () => {
  const h = await outsideHarness();
  try {
    h.click("#settingsButton");
    const inspector = h.document.getElementById("inspectorPane")!;
    h.click("#settingsInspectorScope");
    pointer(h, "#profileName");
    click(h, ".app");
    assert.equal(inspector.hidden, false, "selection starting inside can end outside");
    pointer(h, "#apiMode");
    click(h, "#apiMode");
    assert.equal(inspector.hidden, false);
    h.document.querySelector<HTMLDetailsElement>("#generationSettings")!.open = true;
    h.click("#contextWindowHelp");
    const tip = h.document.querySelector<HTMLElement>("#inline-help-content")!;
    assert.equal(tip.hidden, false);
    pointer(h, "#inline-help-content");
    click(h, "#inline-help-content");
    assert.equal(inspector.hidden, false);
    pointer(h, ".app", "pointerdown", { button: 2 });
    click(h, ".app", { button: 2 });
    assert.equal(inspector.hidden, false);
    pointer(h, ".app", "pointerdown", { pointerType: "touch" });
    pointer(h, ".app", "pointerup", { pointerType: "touch" });
    click(h, ".app");
    assert.equal(inspector.hidden, true);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("top-level confirmation and native dialog interactions retain Inspector", async () => {
  const h = await outsideHarness();
  try {
    h.click("#settingsButton");
    h.click("#settingsInspectorScope");
    h.click("#deleteProfileButton");
    const inspector = h.document.getElementById("inspectorPane")!;
    assert.equal(h.document.getElementById("appConfirmation")!.hidden, false);
    pointer(h, "#appConfirmationCancel");
    click(h, "#appConfirmationCancel");
    assert.equal(inspector.hidden, false);
    const dialog = h.document.createElement("dialog");
    dialog.setAttribute("open", "");
    h.document.body.append(dialog);
    pointer(h, "dialog[open]");
    click(h, "dialog[open]");
    assert.equal(inspector.hidden, false);
    dialog.remove();
    pointer(h, ".app");
    click(h, ".app");
    assert.equal(inspector.hidden, true);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("outside touch closes floating Sessions while the docked list remains open", async () => {
  const h = await outsideHarness(600);
  try {
    const sessions = h.document.getElementById("sessionsPane")!;
    pointer(h, "#prompt"); click(h, "#prompt");
    assert.equal(sessions.hidden, false, "chat Sessions stays docked");
    h.window.LiveSmithUI.openArtifacts();
    h.click("#sessionsToggleButton");
    assert.equal(sessions.hidden, false);
    assert.equal(h.document.getElementById("artifactsPage")!.hasAttribute("inert"), true);
    h.document.getElementById("sessionSearch")!.focus();
    pointer(h, ".app", "pointerdown", { pointerType: "touch" });
    click(h, ".app");
    assert.equal(sessions.hidden, true);
    assert.equal(h.document.getElementById("artifactsPage")!.hasAttribute("inert"), false);
    assert.equal(h.document.activeElement?.id, "sessionsToggleButton");
    Object.defineProperty(h.window, "innerWidth", { configurable: true, value: 1000 });
    h.window.dispatchEvent(new h.window.Event("resize"));
    h.click("#sessionsToggleButton");
    pointer(h, "#artifactsPage"); click(h, "#artifactsPage");
    assert.equal(sessions.hidden, false, "wide artifact Sessions stays docked");
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("a narrow chat isolates its Sessions drawer and remembers the docked layout across resizes", async () => {
  const h = await outsideHarness(800);
  const resize = (width: number) => {
    Object.defineProperty(h.window, "innerWidth", { configurable: true, value: width });
    h.window.dispatchEvent(new h.window.Event("resize"));
  };
  try {
    const sessions = h.document.getElementById("sessionsPane")!;
    const chat = h.document.getElementById("chatPage")!;
    h.input("#prompt", "Keep this draft");
    resize(390);
    assert.equal(sessions.hidden, true);
    h.click("#sessionsToggleButton");
    assert.equal(chat.hasAttribute("inert"), true);
    assert.equal(h.document.activeElement?.id, "sessionSearch");
    resize(400);
    assert.equal(sessions.hidden, false);
    pointer(h, "#sendButton");
    assert.equal(click(h, "#sendButton").defaultPrevented, true);
    assert.equal(sessions.hidden, true);
    assert.equal(chat.hasAttribute("inert"), false);
    assert.equal(h.document.activeElement?.id, "sessionsToggleButton");
    resize(800);
    assert.equal(sessions.hidden, false);
    h.click("#sessionsToggleButton");
    resize(390);
    h.click("#sessionsToggleButton");
    resize(800);
    assert.equal(sessions.hidden, true);
    assert.equal(chat.hasAttribute("inert"), false);
    assert.equal(h.document.querySelector<HTMLTextAreaElement>("#prompt")!.value, "Keep this draft");
    assert.deepEqual(h.sendIds, []);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("switching Sessions in a narrow chat restores the conversation unless focus returned to search", async () => {
  const h = await outsideHarness(390);
  try {
    const sessions = h.document.getElementById("sessionsPane")!;
    h.click("#sessionsToggleButton");
    const row = (id: string) => h.document.querySelector<HTMLButtonElement>(`[data-session-id="${id}"] .session-row`)!;
    row("session-2").focus();
    row("session-2").click();
    await h.settle();
    assert.equal(sessions.hidden, true);
    assert.equal(h.document.activeElement?.id, "prompt");
    h.click("#sessionsToggleButton");
    h.holdNextCommand();
    row("session-1").focus();
    row("session-1").click();
    h.document.getElementById("sessionSearch")!.focus();
    h.releaseHeldCommand();
    await h.settle();
    assert.equal(row("session-1").getAttribute("aria-pressed"), "true");
    assert.equal(sessions.hidden, false);
    assert.equal(h.document.activeElement?.id, "sessionSearch");
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("outside header controls and docked Session selection still act on their first click", async () => {
  const h = await outsideHarness();
  try {
    const inspector = h.document.getElementById("inspectorPane")!;
    h.click("#settingsButton");
    const sessionRow = '.session-entry[data-session-id="session-2"] .session-row';
    assert.equal(pointer(h, sessionRow).defaultPrevented, false);
    assert.equal(click(h, sessionRow).defaultPrevented, false);
    await h.settle();
    assert.equal(inspector.hidden, true);
    assert.deepEqual(commandCalls(h).map(({ body }) => body), [{ kind: "select_session", sessionId: "session-2" }]);
    h.click("#settingsButton");
    pointer(h, "#sessionsToggleButton"); click(h, "#sessionsToggleButton");
    assert.equal(inspector.hidden, true);
    assert.equal(h.document.getElementById("sessionsPane")!.hidden, true);
    h.click("#settingsButton");
    pointer(h, "#closeButton"); click(h, "#closeButton");
    await h.settle();
    assert.equal(inspector.hidden, true);
    assert.equal(h.hostMessages.length, 1);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("cancelled gestures and old clicks after Inspector reopens preserve its new open state", async () => {
  const h = await outsideHarness();
  try {
    const inspector = h.document.getElementById("inspectorPane")!;
    h.click("#settingsButton");
    pointer(h, ".app");
    pointer(h, ".app", "pointercancel");
    click(h, ".app");
    assert.equal(inspector.hidden, false);
    pointer(h, ".app");
    h.document.dispatchEvent(new h.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    h.click("#settingsButton");
    click(h, ".app");
    assert.equal(inspector.hidden, false, "an old gesture cannot close a reopened pane");
    pointer(h, ".app"); click(h, ".app");
    assert.equal(inspector.hidden, true, "a new outside gesture closes the reopened pane");
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});
