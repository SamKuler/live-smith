import assert from "node:assert/strict";
import test from "node:test";
import { URL } from "node:url";
import { captureLiveActionPreflightObservation } from "../../src/live/preflight.js";
import { midiPreviewFixture } from "../live/support/action-preview.test-harness.js";
import type { MidiActionPreview } from "../../src/agent/action-preview.js";
import type { AgentPlan } from "../../src/agent/actions.js";
import type { SessionArtifact } from "../../src/app/session/session-artifacts.js";
import type { ChatSessionEvent } from "../../src/ui/chat-state.js";
import { cloneState, createDialogHarness, jsonCalls, stateFixture, waitForCondition, type DialogHarness } from "./support/chat-dialog.test-harness.js";
import { installNotationDom } from "./tools/support/notation-dom.js";

const preview: MidiActionPreview = { kind: "midi-notes", actionIndex: 0, status: "proposed", targetLabel: "Bass clip",
  range: { coordinate: "clip-beats", start: 0, end: 32 },
  before: { notes: [{ pitch: 48, startTime: 0, duration: 4 }], totalNoteCount: 1, omittedNoteCount: 0 },
  after: { notes: [{ pitch: 50, startTime: 0, duration: 4 }], totalNoteCount: 1, omittedNoteCount: 0 } };
const saved: SessionArtifact = { ref: { kind: "midi", id: "saved-midi" }, label: "低音变奏", sourceLabel: "MIDI generator", createdAt: "2026-10-03T00:00:00Z",
  version: { groupId: "saved-midi", number: 1, groupLabel: "低音变奏" },
  versions: [{ id: "saved-midi", number: 1, label: "低音变奏", createdAt: "2026-10-03T00:00:00Z" }],
  midi: { durationBeats: 32, noteCount: 2, omittedNoteCount: 0,
    parts: [{ id: "part-1", channel: 1, sourceTrackIndex: 0, sourceTrackName: "Bass", noteCount: 1, durationBeats: 32 },
      { id: "part-2", channel: 2, sourceTrackIndex: 1, sourceTrackName: "Lead", noteCount: 1, durationBeats: 32 }],
    notes: [{ pitch: 48, startTime: 0, duration: 4, partId: "part-1" }, { pitch: 72, startTime: 4, duration: 4, partId: "part-2" }] } };
function event(id: string, kind: ChatSessionEvent["kind"], content: string, extra: Partial<ChatSessionEvent> = {}): ChatSessionEvent {
  return { id, kind, content, createdAt: "2026-10-03T00:00:00Z", ...extra };
}
const proposal = () => event("proposal", "apply_requested", "Transpose Bass by two semitones", { applyOperation: { id: "operation-1", status: "proposed", previews: [preview] } });
async function publish(h: DialogHarness, events: ChatSessionEvent[]) {
  const state = { ...cloneState(h.readBootstrappedClientStateReference()), events };
  h.setServerState(state); h.emitServerEvent({ type: "session_state_invalidated", sessionId: state.activeSessionId }); await h.settle();
}
function button(root: ParentNode, text: string): HTMLButtonElement {
  const value = [...root.querySelectorAll<HTMLButtonElement>("button")].find((node) => node.textContent === text);
  assert.ok(value, `Expected button ${text}`); return value;
}

test("saved MIDI renders inline, preserves its part and viewport on refresh, and opens its exact artifact", async () => {
  const state = stateFixture(); state.openSettingsOnLoad = false;
  const h = await createDialogHarness(state); let reads = 0;
  const original = h.window.fetch;
  Object.defineProperty(h.window, "fetch", { configurable: true, value: async (input: string, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    if (path === "/session-artifact") { reads++; return { ok: true, json: async () => ({ sessionId: "session-1", artifact: saved }) }; }
    if (path === "/session-artifacts") return { ok: true, json: async () => ({ sessionId: "session-1", artifacts: [], offset: 0, total: 0, unavailableCount: 0 }) };
    return original(input, init);
  } });
  try {
    const output = event("saved-result", "tool_result", "Saved", { name: "save_midi_artifact", outcome: "success", artifacts: [saved.ref] });
    await publish(h, [output]);
    await waitForCondition(() => Boolean(h.document.querySelector(".chat-midi-preview .piano-roll-note")), "Expected inline saved notes");
    const card = h.document.querySelector<HTMLElement>(".chat-midi-preview")!;
    const step = card.closest<HTMLDetailsElement>(".timeline-activity-step")!;
    assert.equal(step.open, false);
    step.querySelector<HTMLElement>(":scope > summary")!.click();
    assert.equal(step.open, true);
    for (let details = card.closest("details"); details; details = details.parentElement?.closest("details") ?? null) assert.equal(details.open, true);
    assert.match(card.textContent!, /低音变奏 · v1/);
    h.select(".chat-artifact-part select", "part-2");
    h.click(".chat-midi-preview .piano-roll-zoom-in");
    const svg = card.querySelector("svg"); const span = card.querySelector(".piano-roll-span")!.textContent;
    assert.deepEqual([...card.querySelectorAll(".piano-roll-note")].map((note) => note.getAttribute("data-pitch")), ["72"]);
    h.input(".chat-midi-preview .piano-roll-position", "4");
    h.select(".chat-midi-preview .midi-preview-mode", "guitar-fretboard");
    h.select(".chat-midi-preview .midi-preview-mode", "piano-roll");
    assert.equal(card.querySelector<HTMLInputElement>(".piano-roll-position")!.value, "4");
    assert.equal(card.querySelector(".piano-roll-span")!.textContent, span);
    const focus = card.querySelector<HTMLButtonElement>(".piano-roll-zoom-in")!; focus.focus();
    const next = event("next-inspection", "tool_call", "Inspect the destination", { name: "inspect_track" });
    await publish(h, [output, next]);
    const group = card.closest<HTMLDetailsElement>(".timeline-activity-group");
    assert.ok(group);
    assert.equal(group.open, true);
    assert.equal(card.closest(".timeline-activity-step"), step);
    assert.equal(step.open, true);
    assert.equal(h.document.activeElement, focus);
    assert.equal(card.querySelector<HTMLSelectElement>(".chat-artifact-part select")!.value, "part-2");
    assert.equal(card.querySelector(".piano-roll-span")!.textContent, span);
    await publish(h, [output, next, event("assistant", "assistant", "Here is the new version.")]);
    assert.equal(h.document.querySelector(".chat-midi-preview"), card);
    assert.equal(card.querySelector("svg"), svg); assert.equal(card.querySelector(".piano-roll-span")!.textContent, span);
    assert.equal(reads, 1);
    button(card, "Open artifact").click(); await h.settle();
    assert.equal(h.document.getElementById("artifactsPage")!.hidden, false);
    assert.equal(h.document.querySelector("#artifact-preview-midi-saved-midi")?.getAttribute("id"), "artifact-preview-midi-saved-midi");
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("inline MIDI guitar modes follow the selected source part and survive history refresh", async () => {
  const state = stateFixture(); state.openSettingsOnLoad = false;
  const h = await createDialogHarness(state); installNotationDom(h.window);
  const original = h.window.fetch;
  Object.defineProperty(h.window, "fetch", { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === "/session-artifact") return { ok: true, json: async () => ({ sessionId: "session-1", artifact: saved }) };
    return original(input, init);
  } });
  try {
    const output = event("saved-result", "tool_result", "Saved", { name: "save_midi_artifact", outcome: "success", artifacts: [saved.ref] });
    await publish(h, [output]);
    await waitForCondition(() => Boolean(h.document.querySelector(".chat-midi-preview .piano-roll-note")), "Expected inline saved notes");
    const card = h.document.querySelector<HTMLElement>(".chat-midi-preview")!;
    h.select(".chat-midi-preview .midi-preview-mode", "guitar-fretboard");
    const fretboard = card.querySelector<HTMLElement>(".guitar-fretboard")!;
    assert.equal(fretboard.hidden, false);
    assert.deepEqual([...fretboard.querySelectorAll("g[data-pitch]")].map(node => node.getAttribute("data-pitch")), ["48"]);
    h.select(".chat-artifact-part select", "part-2");
    assert.deepEqual([...fretboard.querySelectorAll("g[data-pitch]")].map(node => node.getAttribute("data-pitch")), ["72"]);
    h.select(".chat-midi-preview .midi-preview-mode", "guitar-tab");
    const tab = card.querySelector<HTMLElement>('.midi-staff[data-score-view="guitar-tab"]')!;
    await waitForCondition(() => tab.getAttribute("aria-busy") === "false" && Boolean(tab.querySelector("[data-score-pitches]")), "Expected rendered TAB");
    assert.equal(tab.hidden, false);
    assert.deepEqual([...new Set([...tab.querySelectorAll("[data-score-pitches]")].flatMap(node => node.getAttribute("data-score-pitches")!.split(",")))], ["72"]);
    await publish(h, [output, event("assistant", "assistant", "Saved lead.")]);
    assert.equal(h.document.querySelector(".chat-midi-preview"), card);
    assert.equal(card.querySelector<HTMLSelectElement>(".midi-preview-mode")!.value, "guitar-tab");
    assert.equal(card.querySelector<HTMLSelectElement>(".chat-artifact-part select")!.value, "part-2");
    assert.deepEqual([...new Set([...tab.querySelectorAll("[data-score-pitches]")].flatMap(node => node.getAttribute("data-score-pitches")!.split(",")))], ["72"]);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

for (const initialView of ["staff", "guitar-tab"] as const) test(`inline ${initialView} selects a real source part and restores All in piano roll`, async () => {
  const state = stateFixture(); state.openSettingsOnLoad = false;
  const h = await createDialogHarness(state); installNotationDom(h.window);
  const original = h.window.fetch;
  Object.defineProperty(h.window, "fetch", { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === "/session-artifact") return { ok: true, json: async () => ({ sessionId: "session-1", artifact: saved }) };
    return original(input, init);
  } });
  try {
    await publish(h, [event("saved-result", "tool_result", "Saved", { name: "save_midi_artifact", outcome: "success", artifacts: [saved.ref] })]);
    await waitForCondition(() => Boolean(h.document.querySelector(".chat-midi-preview .piano-roll-note")), "Expected saved MIDI");
    const part = h.document.querySelector<HTMLSelectElement>(".chat-artifact-part select")!;
    h.select(".chat-midi-preview .midi-preview-mode", initialView);
    assert.equal(part.value, "part-1"); assert.equal(part.options[0]!.disabled, true);
    h.select(".chat-midi-preview .midi-preview-mode", "piano-roll");
    assert.equal(part.value, "part-1"); assert.equal(part.options[0]!.disabled, false);
    assert.deepEqual([...h.document.querySelectorAll(".chat-midi-preview .piano-roll-note")].map(note => note.getAttribute("data-pitch")), ["48"]);
    h.select(".chat-artifact-part select", "part-2");
    h.select(".chat-midi-preview .midi-preview-mode", "guitar-tab");
    assert.equal(part.value, "part-2"); assert.equal(part.options[0]!.disabled, true);
    await waitForCondition(() => {
      const status = h.document.querySelector<HTMLElement>('.chat-midi-preview .midi-staff[data-score-view="guitar-tab"] [role=status]')!;
      assert.equal(status.hidden, true, status.textContent ?? "Staff rendering failed");
      return h.document.querySelector('.chat-midi-preview .midi-staff[data-score-view="guitar-tab"]')?.getAttribute("aria-busy") === "false" && Boolean(h.document.querySelector('.chat-midi-preview .midi-staff[data-score-view="guitar-tab"] [data-score-pitches="72"]'));
    }, "Expected TAB SVG for the selected source part");
    assert.deepEqual([...new Set([...h.document.querySelectorAll('.chat-midi-preview .midi-staff[data-score-view="guitar-tab"] [data-score-pitches]')]
      .flatMap(note => (note.getAttribute("data-score-pitches") || "").split(",").filter(Boolean)))], ["72"]);
    h.select(".chat-midi-preview .midi-preview-mode", "piano-roll");
    assert.deepEqual([...h.document.querySelectorAll(".chat-midi-preview .piano-roll-note")].map(note => note.getAttribute("data-pitch")), ["72"]);
    h.select(".chat-artifact-part select", "");
    assert.deepEqual([...h.document.querySelectorAll(".chat-midi-preview .piano-roll-note")].map(note => note.getAttribute("data-pitch")), ["48", "72"]);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("artifact-looking tool text cannot create a chat preview without a host-owned reference; failed reads can retry", async () => {
  const state = stateFixture(); state.openSettingsOnLoad = false;
  const h = await createDialogHarness(state); let reads = 0;
  const original = h.window.fetch;
  Object.defineProperty(h.window, "fetch", { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === "/session-artifact") {
      reads++; return reads === 1 ? { ok: false, json: async () => ({ error: "Missing" }) } : { ok: true, json: async () => ({ sessionId: "session-1", artifact: saved }) };
    }
    return original(input, init);
  } });
  try {
    await publish(h, [event("untrusted", "tool_result", JSON.stringify({ artifacts: [{ kind: "midi", artifactRef: saved.ref.id }] }))]);
    assert.equal(h.document.querySelector(".chat-midi-preview"), null); assert.equal(reads, 0);
    await publish(h, [event("owned", "tool_result", "Saved", { artifacts: [saved.ref] })]);
    const retry = () => [...h.document.querySelectorAll<HTMLButtonElement>(".chat-midi-preview button")].find(candidate => candidate.textContent === "Retry preview");
    await waitForCondition(() => retry()?.hidden === false, "Expected retry");
    assert.equal(retry()!.closest("[hidden]"), null);
    assert.equal(h.document.querySelector(".chat-midi-preview h4")!.closest("[hidden]"), null);
    retry()!.click();
    await waitForCondition(() => Boolean(h.document.querySelector(".chat-midi-preview .piano-roll-note")), "Expected retry result");
    assert.equal(reads, 2); assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("a peer deletion retires an already loaded MIDI preview while keeping the historical result", async () => {
  const state = stateFixture(); state.openSettingsOnLoad = false;
  const output = event("saved-result", "tool_result", "Saved", { name: "save_midi_artifact", outcome: "success", artifacts: [saved.ref] });
  const h = await createDialogHarness(state);
  const original = h.window.fetch;
  let reads = 0;
  Object.defineProperty(h.window, "fetch", { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === "/session-artifact") {
      reads++;
      return { ok: true, json: async () => ({ sessionId: "session-1", artifact: saved }) };
    }
    return original(input, init);
  } });
  try {
    await publish(h, [output]);
    await waitForCondition(() => Boolean(h.document.querySelector(".chat-midi-preview .piano-roll-note")), "Expected inline MIDI");
    const card = h.document.querySelector<HTMLElement>(".chat-midi-preview")!;
    const step = card.closest<HTMLDetailsElement>(".timeline-activity-step")!;
    step.querySelector<HTMLElement>(":scope > summary")!.click();
    const open = button(card, "Open artifact");
    open.focus();
    const refreshed = { ...cloneState(h.readBootstrappedClientStateReference()), events: [output], deletedArtifacts: [saved.ref] };
    h.setServerState(refreshed);
    h.emitServerEvent({ type: "session_state_invalidated", sessionId: refreshed.activeSessionId });
    await waitForCondition(() => Boolean(open.closest("[hidden]")), "Expected deleted MIDI actions to retire");
    assert.equal(card.closest("details"), step);
    assert.equal(step.open, true);
    assert.equal(card.querySelector('[role="status"]')?.textContent, "Deleted artifact");
    assert.equal(h.document.activeElement, card.querySelector('[role="status"]'));
    assert.equal(card.querySelector("h4")!.closest("[hidden]"), null);
    assert.match(card.querySelector("h4")!.textContent!, /低音变奏/);
    assert.ok(card.querySelector(".midi-preview-mode")!.closest("[hidden]"));
    open.click(); await h.settle();
    assert.equal(h.document.getElementById("artifactsPage")!.hidden, true);
    const localized = cloneState(h.readBootstrappedClientStateReference());
    localized.settings.uiLanguage = "zh-CN"; localized.settings.uiLanguageRevision = "1";
    h.setServerState(localized); h.emitServerEvent({ type: "session_state_invalidated", sessionId: localized.activeSessionId }); await h.settle();
    assert.match(card.querySelector("h4")!.textContent!, /低音变奏/);
    assert.equal(reads, 1);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("MIDI artifacts retain tool input, warnings and structured results in a secondary disclosure", async () => {
  const state = stateFixture(); state.openSettingsOnLoad = false;
  const h = await createDialogHarness(state);
  const original = h.window.fetch;
  Object.defineProperty(h.window, "fetch", { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === "/session-artifact") return { ok: true, json: async () => ({ sessionId: "session-1", artifact: saved }) };
    return original(input, init);
  } });
  try {
    const input = JSON.stringify({ requestedBars: 16 });
    const output = JSON.stringify({ content: [{ type: "text", text: "Only 8 of the requested 16 bars were generated." }],
      structuredContent: { generatedBars: 8 }, artifacts: [{ kind: "midi", artifactRef: saved.ref.id }] });
    await publish(h, [event("call", "tool_call", input, { name: "external_midi_generator" }),
      event("result", "tool_result", output, { name: "external_midi_generator", outcome: "success", artifacts: [saved.ref] })]);
    await waitForCondition(() => Boolean(h.document.querySelector(".chat-midi-preview .piano-roll-note")), "Expected saved MIDI");
    const step = h.document.querySelector<HTMLDetailsElement>(".timeline-activity-step")!;
    step.querySelector<HTMLElement>(":scope > summary")!.click();
    const details = [...step.querySelectorAll<HTMLDetailsElement>("details")].find((node) => node.querySelector(":scope > summary")?.textContent === "Tool details");
    assert.ok(details, "Generated MIDI must keep a disclosure for additional tool output");
    assert.equal(details.open, false);
    details.querySelector<HTMLElement>(":scope > summary")!.click();
    assert.equal(details.open, true);
    assert.equal(details.querySelector('[data-event-id="call"] .timeline-activity-detail-content')?.textContent, input);
    assert.equal(details.querySelector('[data-event-id="result"] .timeline-activity-detail-content')?.textContent, output);
    assert.match(step.querySelector(":scope > summary")!.textContent!, /External midi generator/);
    assert.match(step.querySelector(":scope > summary")!.textContent!, /Only 8 of the requested 16 bars/);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("an arriving artifact keeps open input visible and preserves tool-details focus on refresh", async () => {
  const state = stateFixture(); state.openSettingsOnLoad = false;
  const call = event("call", "tool_call", '{"requestedBars":16}', { name: "external_midi_generator" });
  state.events = [call];
  const h = await createDialogHarness(state);
  const original = h.window.fetch;
  Object.defineProperty(h.window, "fetch", { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === "/session-artifact") return { ok: true, json: async () => ({ sessionId: "session-1", artifact: saved }) };
    return original(input, init);
  } });
  try {
    h.click('[data-activity-step-id="call"] > summary');
    h.click('[data-event-id="call"] > summary');
    const input = h.document.querySelector<HTMLDetailsElement>('details[data-event-id="call"]')!;
    const inputSummary = input.querySelector<HTMLElement>(":scope > summary")!;
    inputSummary.focus();
    const result = event("result", "tool_result", "Saved MIDI", { name: "external_midi_generator", outcome: "success", artifacts: [saved.ref] });
    await publish(h, [call, result]);
    assert.equal(h.document.querySelector('[data-event-id="call"]'), input);
    for (let details: HTMLDetailsElement | null = input; details; details = details.parentElement?.closest("details") ?? null) {
      assert.equal(details.open, true, "An artifact arriving must keep the input being read visible");
    }
    assert.equal(h.document.activeElement, inputSummary);
    const toolDetails = input.parentElement as HTMLDetailsElement;
    const summary = toolDetails.querySelector<HTMLElement>(":scope > summary")!;
    summary.focus();
    await publish(h, [call, { ...result, content: "Saved MIDI with details" }]);
    assert.equal(h.document.activeElement, summary, "Refreshing must keep focus on the same tool-details summary");
    summary.click();
    assert.equal(toolDetails.open, false);
    await publish(h, [call, { ...result, content: "Saved MIDI with final details" }]);
    assert.equal(toolDetails.open, false, "A later refresh must respect a user-closed tool disclosure");
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("cached pages retain saved MIDI actions and viewport, while final pagehide disposes them", async () => {
  const state = stateFixture(); state.openSettingsOnLoad = false;
  const h = await createDialogHarness(state, { baseUrl: "http://bridge.test", token: "test-token", hostMode: "browser" } as never);
  const original = h.window.fetch;
  Object.defineProperty(h.window, "fetch", { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === "/session-artifact") return { ok: true, json: async () => ({ sessionId: "session-1", artifact: saved }) };
    return original(input, init);
  } });
  try {
    await publish(h, [event("saved-result", "tool_result", "Saved", { outcome: "success", artifacts: [saved.ref] })]);
    await waitForCondition(() => Boolean(h.document.querySelector(".chat-midi-preview .piano-roll-note")), "Expected inline saved notes");
    const card = h.document.querySelector<HTMLElement>(".chat-midi-preview")!;
    h.select(".chat-artifact-part select", "part-2"); h.click(".chat-midi-preview .piano-roll-zoom-in");
    const span = card.querySelector(".piano-roll-span")!.textContent;
    const exportButton = button(card, "Export MIDI");
    exportButton.click(); await h.settle();
    assert.equal(jsonCalls(h, "/command").filter((call) => (call.body as { kind: string }).kind === "export_artifact").length, 1);
    h.window.dispatchEvent(new h.window.PageTransitionEvent("pagehide", { persisted: true }));
    h.window.dispatchEvent(new h.window.PageTransitionEvent("pageshow", { persisted: true }));
    h.emitServerEventOpen(); await h.settle();
    assert.equal(h.document.querySelector(".chat-midi-preview"), card);
    assert.equal(card.querySelector<HTMLSelectElement>(".chat-artifact-part select")!.value, "part-2");
    assert.equal(card.querySelector(".piano-roll-span")!.textContent, span);
    exportButton.click(); await h.settle();
    assert.equal(jsonCalls(h, "/command").filter((call) => (call.body as { kind: string }).kind === "export_artifact").length, 2);
    h.window.dispatchEvent(new h.window.PageTransitionEvent("pagehide", { persisted: false }));
    exportButton.click(); await h.settle();
    assert.equal(jsonCalls(h, "/command").filter((call) => (call.body as { kind: string }).kind === "export_artifact").length, 2);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("cached pagehide aborts pending MIDI reads and resumes without accepting a late response", async () => {
  const state = stateFixture(); state.openSettingsOnLoad = false;
  const h = await createDialogHarness(state);
  const original = h.window.fetch;
  let reads = 0; let signal: AbortSignal | null | undefined; let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  Object.defineProperty(h.window, "fetch", { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === "/session-artifact") {
      const first = ++reads === 1;
      if (first) { signal = init?.signal; await pending; }
      return { ok: true, json: async () => ({ sessionId: "session-1", artifact: first ? { ...saved, label: "Stale read" } : saved }) };
    }
    return original(input, init);
  } });
  try {
    await publish(h, [event("loading-result", "tool_result", "Saved", { artifacts: [saved.ref] })]);
    assert.equal(reads, 1);
    h.window.dispatchEvent(new h.window.PageTransitionEvent("pagehide", { persisted: true }));
    assert.equal(signal?.aborted, true);
    h.window.dispatchEvent(new h.window.PageTransitionEvent("pageshow", { persisted: true }));
    h.emitServerEventOpen(); await h.settle();
    await waitForCondition(() => Boolean(h.document.querySelector(".chat-midi-preview .piano-roll-note")), "Expected resumed preview");
    assert.equal(reads, 2);
    release(); await h.settle();
    assert.match(h.document.querySelector(".chat-midi-preview h4")!.textContent!, /低音变奏/);
    assert.doesNotMatch(h.document.querySelector(".chat-midi-preview")!.textContent!, /Stale read/);
    assert.deepEqual(h.errors, []);
  } finally { release(); h.close(); }
});

test("artifact-only results use the saved MIDI card while tool input remains in secondary details", async () => {
  const state = stateFixture(); state.openSettingsOnLoad = false;
  const h = await createDialogHarness(state);
  try {
    const input = JSON.stringify({ durationBeats: 32, notes: [{ pitch: 48, duration: 4 }] });
    const output = JSON.stringify({ artifacts: [{ kind: "midi", artifactRef: saved.ref.id, noteCount: 2 }] });
    await publish(h, [event("author-input", "tool_call", input, { name: "save_midi_artifact" }),
      event("author-result", "tool_result", output,
        { name: "save_midi_artifact", outcome: "success", artifacts: [saved.ref] })]);
    const step = h.document.querySelector<HTMLDetailsElement>(".timeline-activity-step")!;
    assert.match(step.querySelector(":scope > summary")!.textContent!, /Saved MIDI/);
    step.querySelector<HTMLElement>(":scope > summary")!.click();
    const details = [...step.querySelectorAll<HTMLDetailsElement>("details")].find((node) => node.querySelector(":scope > summary")?.textContent === "Tool details")!;
    assert.equal(details.open, false);
    details.querySelector<HTMLElement>(":scope > summary")!.click();
    assert.equal(details.querySelector('[data-event-id="author-input"] .timeline-activity-detail-content')?.textContent, input);
    assert.equal(details.querySelector('[data-event-id="author-result"] .timeline-activity-detail-content')?.textContent, output);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

for (const status of ["applied", "partial", "cancelled", "failed"] as const) test(`durable ${status} Live edits retain a proposed preview and separate actual outcome`, async () => {
  const state = stateFixture(); state.openSettingsOnLoad = false;
  state.events = [proposal(), event("approved", "apply_auto_approved", "Automatic approval", { applyOperation: { id: "operation-1", status: "approved" } }),
    event("outcome", "apply_result", `Host outcome: ${status}`, { applyOperation: { id: "operation-1", status } })];
  const h = await createDialogHarness(state);
  try {
    const card = h.document.querySelector<HTMLElement>('[data-operation-id="operation-1"]')!;
    assert.ok(card); assert.equal(h.document.querySelectorAll("[data-operation-id]").length, 1);
    assert.equal(h.document.querySelector("[data-pending-confirmation]"), null); assert.equal(card.closest<HTMLElement>(".timeline-activity-step")!.dataset.status, status === "applied" ? "complete" : status === "cancelled" ? "stopped" : status);
    assert.match(card.querySelector(".timeline-activity-detail-content[role=\"status\"]")!.textContent!, new RegExp(`Host outcome: ${status}`));
    const step = card.closest<HTMLDetailsElement>(".timeline-activity-step")!;
    if (!step.open) step.querySelector<HTMLElement>(":scope > summary")!.click();
    for (let details = card.closest("details"); details; details = details.parentElement?.closest("details") ?? null) assert.equal(details.open, true);
    const title = step.querySelector("summary .timeline-activity-title")!.textContent;
    assert.equal([...h.document.querySelectorAll("summary .timeline-activity-title")].filter((node) => node.textContent === title).length, 1);
    button(card, "Before · 1 notes").click();
    const svg = card.querySelector("svg"); h.click("[data-operation-id] .piano-roll-zoom-in");
    const focus = card.querySelector<HTMLButtonElement>(".piano-roll-zoom-in")!; focus.focus();
    const span = card.querySelector(".piano-roll-span")!.textContent;
    await publish(h, [...state.events!, event("assistant", "assistant", "Review complete")]);
    assert.equal(h.document.querySelector("[data-operation-id]"), card); assert.equal(card.querySelector("svg"), svg);
    assert.equal(card.querySelector(".piano-roll-span")!.textContent, span);
    assert.equal(h.document.activeElement, focus);
    assert.equal(card.querySelector('.midi-preview-switch [aria-pressed="true"]')?.getAttribute("data-side"), "before");
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("Manual review sends only the decision, reuses its card, and never labels approval as successful execution", async () => {
  const state = stateFixture(); state.openSettingsOnLoad = false;
  const h = await createDialogHarness(state); h.holdNextSend();
  try {
    h.input("#prompt", "Transpose bass"); h.click("#sendButton");
    await waitForCondition(() => h.sendIds.length === 1, "Expected send");
    h.emitServerEvent({ type: "session_event", sendId: h.sendIds[0], sessionId: "session-1", event: proposal() });
    h.emitServerEvent({ type: "confirm_request", sendId: h.sendIds[0], sessionId: "session-1", modelTurnEpoch: 0,
      id: "confirmation-1", operationId: "operation-1", confirmationGeneration: 1, kind: "apply", message: "Transpose Bass",
      groups: [{ title: "Write MIDI", rows: ["Transpose notes"] }], previews: [preview] });
    await h.settle();
    const card = h.document.querySelector<HTMLElement>("[data-pending-confirmation]")!; assert.ok(card);
    assert.equal(card.closest("[inert]"), null);
    assert.equal(card.closest<HTMLDetailsElement>(".timeline-activity-step")!.open, true);
    const svg = card.querySelector("svg"); h.click("[data-pending-confirmation] .piano-roll-zoom-in");
    const span = card.querySelector(".piano-roll-span")!.textContent;
    h.holdNextConfirmation();
    h.click(".confirm-buttons .primary"); await h.settle();
    assert.equal(card.querySelector<HTMLButtonElement>(".piano-roll-zoom-in")!.disabled, false);
    h.releaseHeldConfirmation(); await h.settle();
    assert.deepEqual(jsonCalls(h, "/confirm"), [{ path: "/confirm", body: { id: "confirmation-1", apply: true } }]);
    assert.equal(h.document.querySelector("[data-pending-confirmation]"), null);
    assert.equal(h.document.querySelector("[data-operation-id]"), card);
    assert.notEqual(card.closest<HTMLElement>(".timeline-activity-step")!.dataset.status, "complete"); assert.equal(card.querySelector(".timeline-activity-detail-content[role=\"status\"]")!.textContent, "");
    h.emitServerEvent({ type: "session_event", sendId: h.sendIds[0], sessionId: "session-1",
      event: event("outcome", "apply_result", "Notes written", { applyOperation: { id: "operation-1", status: "applied" } }) });
    await h.settle();
    assert.equal(card.closest<HTMLElement>(".timeline-activity-step")!.dataset.status, "complete"); assert.equal(card.querySelector("svg"), svg);
    assert.equal(card.hasAttribute("aria-busy"), false);
    assert.equal(card.querySelector<HTMLButtonElement>(".piano-roll-zoom-in")!.disabled, false);
    assert.equal(card.querySelector(".piano-roll-span")!.textContent, span);
    assert.match(card.textContent!, /Notes written/); assert.deepEqual(h.errors, []);
  } finally { h.releaseHeldSend(); await h.settle(); h.close(); }
});


test("a directly created MIDI Clip exposes its captured score through one disclosure", async () => {
  const fixture = midiPreviewFixture(); fixture.track.arrangementClips.length = 0;
  const notes = Array.from({ length: 42 }, (_, index) => ({ pitch: 55 + index % 12, startTime: Math.floor(index / 3) * 2, duration: 2, velocity: 96 }));
  const action: AgentPlan["actions"][number] = {
    type: "create_midi_clip", name: "G Major Pop Progression", startBeat: 0, durationBeats: 32, notes,
  };
  const observation = await captureLiveActionPreflightObservation(fixture.context, action, { track: fixture.track });
  assert.equal(observation.preview?.kind, "midi-notes");
  const state = stateFixture(); state.openSettingsOnLoad = false;
  state.events = [event("create-request", "apply_requested", "Create a 32-beat Clip with 42 notes", {
    applyOperation: { id: "create-operation", status: "proposed", previews: [observation.preview!],
      plan: { message: "Create a 32-beat Clip", actions: [action] } },
  }), event("create-result", "apply_result", "Created G Major Pop Progression with 42 notes", {
    applyOperation: { id: "create-operation", status: "applied" },
  })];
  const h = await createDialogHarness(state);
  try {
    const step = h.document.querySelector<HTMLDetailsElement>('[data-activity-step-id="create-operation"]')!;
    assert.equal(step.open, false);
    step.querySelector<HTMLElement>(":scope > summary")!.click();
    const review = step.querySelector<HTMLElement>('[data-operation-id="create-operation"]')!;
    assert.equal(review.closest("details:not([open])"), null);
    assert.equal(review.querySelectorAll(".action-preview").length, 1);
    button(review, "Full view").click();
    assert.equal(review.querySelectorAll(".piano-roll-note").length, 42);
    assert.equal(review.querySelector(".piano-roll-span")!.textContent, "32 beats");
    button(review, "Before · 0 notes").click();
    assert.equal(review.querySelectorAll(".piano-roll-note").length, 0);
    assert.match(review.textContent!, /No notes/);
    step.querySelector<HTMLElement>(":scope > summary")!.click(); assert.equal(step.open, false);
    assert.equal(fixture.writes, 0); assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

const composedMidiPlan: AgentPlan = { message: "Write chords and melody", actions: [
  { type: "create_midi_track", name: "Zimmer Chords", ref: "chords" },
  { type: "create_midi_clip", trackRef: "chords", startBeat: 64, durationBeats: 32, name: "Chord progression",
    notes: [{ pitch: 33, startTime: 0, duration: 8, velocity: 90 }, { pitch: 60, startTime: 24.25, duration: 7.5, velocity: 96 }] },
  { type: "create_session_midi_clip", trackRef: "chords", slotIndex: 0, durationBeats: 4, name: "Melody",
    notes: [{ pitch: 72, startTime: .5, duration: 1.25, velocity: 96 }] },
] };

for (const status of ["applied", "partial", "failed"] as const) test(`a saved multi-action ${status} plan previews its explicit MIDI without inventing observed notes`, async () => {
  const state = stateFixture(); state.openSettingsOnLoad = false;
  const events = [event("write-request", "apply_requested", composedMidiPlan.message, {
    applyOperation: { id: "write-operation", status: "proposed", plan: composedMidiPlan },
  }), event("write-result", "apply_result", `Host outcome: ${status}`, { applyOperation: { id: "write-operation", status } })];
  state.events = events;
  const h = await createDialogHarness(state);
  try {
    const step = h.document.querySelector<HTMLDetailsElement>('[data-activity-step-id="write-operation"]')!;
    step.querySelector<HTMLElement>(":scope > summary")!.click();
    const cards = [...step.querySelectorAll<HTMLElement>(".action-preview")];
    assert.equal(cards.length, 2);
    assert.match(cards[0]!.textContent!, /Zimmer Chords/);
    assert.match(cards[1]!.textContent!, /Melody/);
    assert.equal(step.querySelector('.midi-preview-switch [data-side="before"]'), null);
    button(cards[0]!, "Full view").click();
    assert.deepEqual([...cards[0]!.querySelectorAll(".piano-roll-note")].map(note => Number(note.getAttribute("data-pitch"))), [33, 60]);
    assert.equal(cards[0]!.querySelector(".piano-roll-span")!.textContent, "32 beats");
    assert.match(cards[0]!.querySelector('[data-pitch="60"] title')!.textContent!, /25\.25.*7\.5/);
    assert.deepEqual([...cards[1]!.querySelectorAll(".piano-roll-note")].map(note => Number(note.getAttribute("data-pitch"))), [72]);
    const focus = cards[0]!.querySelector<HTMLButtonElement>(".piano-roll-zoom-in")!; focus.click(); focus.focus();
    const svg = cards[0]!.querySelector("svg"); const span = cards[0]!.querySelector(".piano-roll-span")!.textContent;
    await publish(h, [...events, event("later", "assistant", "Review the result")]);
    assert.equal(step.querySelector(".action-preview"), cards[0]);
    assert.equal(cards[0]!.querySelector("svg"), svg); assert.equal(cards[0]!.querySelector(".piano-roll-span")!.textContent, span);
    assert.equal(h.document.activeElement, focus);
    if (status === "applied") {
      const localized = cloneState(h.readBootstrappedClientStateReference());
      localized.settings.uiLanguage = "zh-CN"; localized.settings.uiLanguageRevision = "1";
      h.setServerState(localized); h.emitServerEvent({ type: "session_state_invalidated", sessionId: "session-1" }); await h.settle();
      assert.equal(step.querySelector(".action-preview"), cards[0]); assert.equal(cards[0]!.querySelector("svg"), svg);
      assert.match(cards[0]!.textContent!, /轨道.*Zimmer Chords/);
      assert.match(svg!.getAttribute("aria-label")!, /^拟写入音符/);
      assert.equal(h.document.activeElement, focus);
    }
    assert.equal(step.dataset.status, status === "applied" ? "complete" : status);
    assert.deepEqual(jsonCalls(h, "/confirm"), []); assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("multi-action Manual approval exposes the proposed MIDI while sending only the approval decision", async () => {
  const state = stateFixture(); state.openSettingsOnLoad = false;
  const h = await createDialogHarness(state); h.holdNextSend();
  try {
    h.input("#prompt", "Write chords and melody"); h.click("#sendButton");
    await waitForCondition(() => h.sendIds.length === 1, "Expected send");
    h.emitServerEvent({ type: "session_event", sendId: h.sendIds[0], sessionId: "session-1", event:
      event("write-request", "apply_requested", composedMidiPlan.message, { applyOperation: { id: "write-operation", status: "proposed", plan: composedMidiPlan } }) });
    h.emitServerEvent({ type: "confirm_request", sendId: h.sendIds[0], sessionId: "session-1", modelTurnEpoch: 0,
      id: "confirmation-batch", operationId: "write-operation", confirmationGeneration: 1, kind: "apply",
      message: composedMidiPlan.message, plan: composedMidiPlan, groups: [{ title: "Create", rows: ["Create track", "Write chords", "Write melody"] }] });
    await h.settle();
    const card = h.document.querySelector<HTMLElement>("[data-pending-confirmation]")!;
    assert.equal(card.querySelectorAll(".action-preview").length, 2);
    h.click(".confirm-buttons .primary"); await h.settle();
    assert.deepEqual(jsonCalls(h, "/confirm"), [{ path: "/confirm", body: { id: "confirmation-batch", apply: true } }]);
    assert.deepEqual(h.errors, []);
  } finally { h.releaseHeldSend(); await h.settle(); h.close(); }
});

test("a plan-backed segment preview retains source beat coordinates without inventing unchanged notes", async () => {
  const state = stateFixture(); state.openSettingsOnLoad = false;
  state.events = [event("segment-request", "apply_requested", "Replace a phrase", { applyOperation: {
    id: "segment-operation", status: "proposed", plan: { message: "Replace a phrase", actions: [{
      type: "replace_midi_clip_segment", trackName: "Piano", clipName: "Long phrase", startBeat: 64,
      segmentStartTime: 8, segmentDurationBeats: 8, notes: [{ pitch: 69, startTime: 10.5, duration: 1.25, velocity: 90 }],
    }] },
  } })];
  const h = await createDialogHarness(state);
  try {
    const step = h.document.querySelector<HTMLDetailsElement>('[data-activity-step-id="segment-operation"]')!;
    step.querySelector<HTMLElement>(":scope > summary")!.click();
    const preview = step.querySelector<HTMLElement>(".action-preview")!;
    assert.equal(preview.querySelectorAll(".piano-roll-note").length, 1);
    assert.match(preview.querySelector('[data-pitch="69"] title')!.textContent!, /beat 11\.5.*length 1\.25/);
    assert.match(preview.querySelector(".preview-coordinate")!.textContent!, /9–17/);
    assert.equal(preview.querySelector(".midi-preview-switch"), null);
    assert.deepEqual(jsonCalls(h, "/confirm"), []); assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});
