import assert from "node:assert/strict";
import test from "node:test";
import { commandCalls, createDialogHarness, stateFixture } from "../support/chat-dialog.test-harness.js";
import { installWindowClock } from "../support/window-clock.js";

test("approval mode help follows hover and keyboard focus without intercepting the native selection", async () => {
  const state = stateFixture(); state.openSettingsOnLoad = false;
  const h = await createDialogHarness(state);
  const clock = installWindowClock(h.window);
  try {
    const control = h.document.querySelector<HTMLSelectElement>("#approvalMode")!;
    control.dispatchEvent(new h.window.MouseEvent("pointerover", { bubbles: true }));
    clock.advance(599);
    assert.equal(h.document.querySelector('[role="tooltip"]:not([hidden])'), null);
    clock.advance(1);
    await h.settle();
    const tip = h.document.querySelector<HTMLElement>('[role="tooltip"]')!;
    assert.ok(tip && !tip.hidden);
    assert.equal(tip.textContent, control.dataset.tooltip);
    assert.ok(control.getAttribute("aria-describedby")?.split(/\s+/u).includes(tip.id));
    clock.advance(5_000);
    assert.equal(tip.hidden, false, "Help remains readable while hovering");
    control.dispatchEvent(new h.window.MouseEvent("pointerout", { bubbles: true, relatedTarget: h.document.body }));
    clock.advance(150);
    assert.equal(tip.hidden, true);
    assert.equal(control.getAttribute("aria-describedby"), null);

    control.focus(); await h.settle();
    assert.equal(tip.hidden, false);
    const arrow = new h.window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true });
    control.dispatchEvent(arrow);
    assert.equal(tip.hidden, true);
    assert.equal(arrow.defaultPrevented, false);
    h.document.querySelector<HTMLTextAreaElement>("#prompt")!.focus();
    control.focus(); await h.settle();
    assert.equal(tip.hidden, false);
    const pointer = new h.window.MouseEvent("pointerdown", { bubbles: true, cancelable: true });
    control.dispatchEvent(pointer);
    assert.equal(tip.hidden, true);
    assert.equal(pointer.defaultPrevented, false);
    control.click(); await h.settle();
    assert.equal(tip.hidden, true);
    assert.equal(control.value, "manual");
    assert.deepEqual(commandCalls(h), []);
    h.select("#approvalMode", "low-risk"); await h.settle();
    assert.deepEqual(commandCalls(h).at(-1)?.body, {
      kind: "set_session_approval_mode", sessionId: state.activeSessionId, approvalMode: "low-risk",
    });
    assert.equal(control.value, "low-risk");
    assert.deepEqual(h.errors, []);
  } finally { clock.restore(); h.close(); }
});

test("pointer selection keeps help dismissed through focus and hover until keyboard navigation resumes", async () => {
  const state = stateFixture(); state.openSettingsOnLoad = false;
  const h = await createDialogHarness(state);
  const clock = installWindowClock(h.window);
  try {
    const control = h.document.querySelector<HTMLSelectElement>("#approvalMode")!;
    control.dispatchEvent(new h.window.MouseEvent("pointerover", { bubbles: true }));
    clock.advance(600); await h.settle();
    const tip = h.document.querySelector<HTMLElement>('[role="tooltip"]')!;
    assert.equal(tip.hidden, false);
    const down = new h.window.MouseEvent("pointerdown", { bubbles: true, cancelable: true });
    control.dispatchEvent(down);
    assert.equal(tip.hidden, true);
    assert.equal(down.defaultPrevented, false);
    control.focus(); await h.settle();
    assert.equal(tip.hidden, true, "Pointer focus must not reopen help before the click finishes");
    control.click();
    control.dispatchEvent(new h.window.MouseEvent("pointerout", { bubbles: true, relatedTarget: h.document.body }));
    control.dispatchEvent(new h.window.MouseEvent("pointerover", { bubbles: true }));
    clock.advance(1_000); await h.settle();
    assert.equal(tip.hidden, true, "Returning from the native picker must not restart hover help");
    h.select("#approvalMode", "everything"); await h.settle();
    assert.equal(tip.hidden, true);
    assert.equal(control.value, "everything");
    assert.deepEqual(commandCalls(h).at(-1)?.body, {
      kind: "set_session_approval_mode", sessionId: state.activeSessionId, approvalMode: "everything",
    });
    const prompt = h.document.querySelector<HTMLTextAreaElement>("#prompt")!;
    prompt.focus();
    prompt.dispatchEvent(new h.window.KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    control.focus(); await h.settle();
    assert.equal(tip.hidden, false, "Keyboard focus still exposes help");
    assert.ok(control.getAttribute("aria-describedby")?.split(/\s+/u).includes(tip.id));
    assert.deepEqual(h.errors, []);
  } finally { clock.restore(); h.close(); }
});

for (const interruption of ["leave", "pointerdown", "Escape", "pagehide"] as const) {
  test(`pending hover help is cancelled by ${interruption}`, async () => {
    const state = stateFixture(); state.openSettingsOnLoad = false;
    const h = await createDialogHarness(state);
    const clock = installWindowClock(h.window);
    try {
      const control = h.document.querySelector<HTMLSelectElement>("#approvalMode")!;
      control.dispatchEvent(new h.window.MouseEvent("pointerover", { bubbles: true }));
      clock.advance(300);
      if (interruption === "leave") control.dispatchEvent(new h.window.MouseEvent("pointerout", { bubbles: true, relatedTarget: h.document.body }));
      if (interruption === "pointerdown") control.dispatchEvent(new h.window.MouseEvent("pointerdown", { bubbles: true }));
      if (interruption === "Escape") control.dispatchEvent(new h.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      if (interruption === "pagehide") h.window.dispatchEvent(new h.window.Event("pagehide"));
      clock.advance(1_000);
      assert.equal(h.document.querySelector('[role="tooltip"]:not([hidden])'), null);
      assert.equal(control.getAttribute("aria-describedby"), null);
      assert.deepEqual(commandCalls(h), []);
      assert.deepEqual(h.errors, []);
    } finally { clock.restore(); h.close(); }
  });
}

test("hovering between help controls restarts the delay and keyboard focus takes priority", async () => {
  const h = await createDialogHarness(stateFixture());
  const clock = installWindowClock(h.window);
  try {
    const baseUrl = h.document.querySelector<HTMLButtonElement>("#baseUrlHelp")!;
    const models = h.document.querySelector<HTMLButtonElement>("#discoverModelsHelp")!;
    const over = (control: HTMLElement) => control.dispatchEvent(new h.window.MouseEvent("pointerover", { bubbles: true }));
    over(baseUrl); clock.advance(600);
    const tip = h.document.querySelector<HTMLElement>('[role="tooltip"]')!;
    assert.equal(tip.hidden, false);
    baseUrl.dispatchEvent(new h.window.MouseEvent("pointerout", { bubbles: true, relatedTarget: models }));
    over(models); clock.advance(599);
    assert.equal(tip.hidden, true);
    clock.advance(1);
    assert.equal(tip.hidden, false);
    assert.equal(tip.textContent, models.dataset.tooltip);

    models.dispatchEvent(new h.window.MouseEvent("pointerout", { bubbles: true, relatedTarget: baseUrl }));
    over(baseUrl); clock.advance(300);
    models.focus();
    assert.equal(tip.hidden, false);
    clock.advance(1_000);
    assert.equal(tip.textContent, models.dataset.tooltip);
    assert.equal(h.document.activeElement, models);
    assert.deepEqual(h.errors, []);
  } finally { clock.restore(); h.close(); }
});

test("closing Edit Scope during its hover delay keeps help dismissed", async () => {
  const state = stateFixture(); state.openSettingsOnLoad = false;
  const h = await createDialogHarness(state);
  const clock = installWindowClock(h.window);
  try {
    h.click("#editScopeButton");
    const help = h.document.querySelector<HTMLButtonElement>("#editScopeHelp")!;
    help.dispatchEvent(new h.window.MouseEvent("pointerover", { bubbles: true }));
    clock.advance(300);
    h.document.querySelector<HTMLElement>("#editScopePanel")!.dispatchEvent(new h.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    assert.equal(h.document.querySelector<HTMLElement>("#editScopePanel")!.hidden, true);
    clock.advance(1_000);
    assert.equal(h.document.querySelector('[role="tooltip"]:not([hidden])'), null);
    assert.deepEqual(h.errors, []);
  } finally { clock.restore(); h.close(); }
});

test("approval hover help changes language while retaining the selector and saved mode", async () => {
  const state = stateFixture(); state.openSettingsOnLoad = false; state.settings.uiLanguage = "en";
  const h = await createDialogHarness(state);
  try {
    const control = h.document.querySelector<HTMLSelectElement>("#approvalMode")!;
    control.focus(); await h.settle();
    const tip = h.document.querySelector<HTMLElement>('[role="tooltip"]')!;
    assert.ok(tip && !tip.hidden);
    const english = tip.textContent;
    h.emitServerEvent({ type: "global_settings_changed", commandId: "peer-language", defaultFollowUpBehavior: state.settings.defaultFollowUpBehavior, defaultFollowUpBehaviorRevision: state.settings.defaultFollowUpBehaviorRevision, showContextUsage: state.settings.showContextUsage, contextUsageVisibilityRevision: state.settings.contextUsageVisibilityRevision, uiLanguage: "zh-CN", uiLanguageRevision: "1" });
    await h.settle();
    assert.notEqual(tip.textContent, english);
    assert.equal(tip.textContent, control.dataset.tooltip);
    assert.equal(tip.hidden, false);
    assert.equal(h.document.activeElement, control);
    assert.equal(control.value, state.approvalMode);
    control.dispatchEvent(new h.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    assert.equal(tip.hidden, true);
    assert.equal(control.getAttribute("aria-describedby"), null);
    assert.deepEqual(commandCalls(h), []);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("keyboard collapse dismisses pinned help inside a disclosure and retains summary focus", async () => {
  const h = await createDialogHarness(stateFixture());
  try {
    const disclosure = h.document.querySelector<HTMLDetailsElement>("#manualModelEntry")!;
    const summary = disclosure.querySelector("summary")!;
    summary.click();
    const button = h.document.querySelector<HTMLButtonElement>("#manualModelHelp")!;
    button.focus(); button.click(); await h.settle();
    const tip = h.document.querySelector<HTMLElement>('[role="tooltip"]')!;
    assert.equal(tip.hidden, false);
    summary.focus(); summary.click(); await h.settle();
    assert.equal(disclosure.open, false);
    assert.equal(tip.hidden, true);
    assert.equal(button.getAttribute("aria-expanded"), "false");
    assert.equal(h.document.activeElement, summary);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("field help opens by click, stays readable under the pointer, and closes with Escape or an outside click", async () => {
  const h = await createDialogHarness(stateFixture());
  try {
    const button = h.document.querySelector<HTMLButtonElement>("#baseUrlHelp")!;
    button.focus(); button.click(); await h.settle();
    const tip = h.document.querySelector<HTMLElement>('[role="tooltip"]')!;
    assert.ok(tip && !tip.hidden);
    assert.equal(tip.parentElement, h.document.body);
    assert.equal(tip.textContent, button.dataset.tooltip);
    assert.equal(button.getAttribute("aria-expanded"), "true");
    button.dispatchEvent(new h.window.MouseEvent("pointerout", { bubbles: true, relatedTarget: tip }));
    tip.dispatchEvent(new h.window.MouseEvent("pointerover", { bubbles: true, relatedTarget: button }));
    await h.settle(); assert.equal(tip.hidden, false);
    button.dispatchEvent(new h.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    assert.equal(tip.hidden, true); assert.equal(h.document.activeElement, button);
    button.click(); await h.settle(); assert.equal(tip.hidden, false);
    h.document.body.dispatchEvent(new h.window.MouseEvent("pointerdown", { bubbles: true }));
    assert.equal(tip.hidden, true); assert.equal(button.getAttribute("aria-expanded"), "false");
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("open help follows a peer language change without replacing the focused control or draft", async () => {
  const state = stateFixture(); state.settings.uiLanguage = "en";
  const h = await createDialogHarness(state);
  try {
    h.input("#baseUrl", "https://example.test/my-api");
    const button = h.document.querySelector<HTMLButtonElement>("#baseUrlHelp")!;
    button.focus(); button.click(); await h.settle();
    const tip = h.document.querySelector<HTMLElement>('[role="tooltip"]')!;
    assert.ok(tip && !tip.hidden); const english = tip.textContent;
    h.emitServerEvent({ type: "global_settings_changed", commandId: "peer-language", defaultFollowUpBehavior: state.settings.defaultFollowUpBehavior, defaultFollowUpBehaviorRevision: state.settings.defaultFollowUpBehaviorRevision, showContextUsage: state.settings.showContextUsage, contextUsageVisibilityRevision: state.settings.contextUsageVisibilityRevision, uiLanguage: "zh-CN", uiLanguageRevision: "1" });
    await h.settle();
    assert.notEqual(tip.textContent, english);
    assert.equal(tip.textContent, button.dataset.tooltip);
    assert.equal(tip.hidden, false); assert.equal(h.document.activeElement, button);
    assert.equal(h.document.querySelector<HTMLInputElement>("#baseUrl")!.value, "https://example.test/my-api");
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("hover does not replace help opened with the keyboard or pinned by click", async () => {
  const h = await createDialogHarness(stateFixture());
  try {
    const baseUrl = h.document.querySelector<HTMLButtonElement>("#baseUrlHelp")!;
    const models = h.document.querySelector<HTMLButtonElement>("#discoverModelsHelp")!;
    const hoverModels = () => models.dispatchEvent(new h.window.MouseEvent("pointerover", { bubbles: true }));
    baseUrl.focus();
    await h.settle();
    const tip = h.document.querySelector<HTMLElement>('[role="tooltip"]')!;
    assert.equal(tip.textContent, baseUrl.dataset.tooltip);
    hoverModels();
    assert.equal(tip.textContent, baseUrl.dataset.tooltip);

    h.document.querySelector<HTMLInputElement>("#baseUrl")!.focus();
    baseUrl.click();
    hoverModels();
    assert.equal(tip.hidden, false);
    assert.equal(tip.textContent, baseUrl.dataset.tooltip);
    models.click();
    assert.equal(tip.textContent, models.dataset.tooltip);
  } finally { h.close(); }
});

test("clicking the shared help for Edit Scope keeps its parent panel open", async () => {
  const state = stateFixture();
  state.openSettingsOnLoad = false;
  const h = await createDialogHarness(state);
  try {
    const panel = h.document.querySelector<HTMLElement>("#editScopePanel")!;
    h.click("#editScopeButton");
    await h.settle();
    h.document.querySelector<HTMLButtonElement>("#editScopeHelp")!.focus();
    await h.settle();
    const tip = h.document.querySelector<HTMLElement>('[role="tooltip"]')!;
    assert.equal(tip.hidden, false);
    tip.dispatchEvent(new h.window.MouseEvent("pointerover", { bubbles: true }));
    tip.dispatchEvent(new h.window.MouseEvent("pointerdown", { bubbles: true }));
    tip.dispatchEvent(new h.window.MouseEvent("mousedown", { bubbles: true }));
    tip.click();
    await h.settle();
    assert.equal(panel.hidden, false);
    assert.equal(tip.hidden, false);
    h.document.body.dispatchEvent(new h.window.MouseEvent("mousedown", { bubbles: true }));
    await h.settle();
    assert.equal(panel.hidden, true);
    assert.equal(tip.hidden, true);
  } finally { h.close(); }
});
