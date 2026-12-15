import assert from "node:assert/strict";
import test from "node:test";
import { URL } from "node:url";
import { pluginParameterPanel } from "../../../src/plugins/parameter-panel.js";
import { commandCalls, createDialogHarness, jsonCalls, stateFixture, waitForCondition } from "../support/chat-dialog.test-harness.js";

const midiPreview = { sessionId: "", artifactRef: "midi-one", label: "Pattern", durationBeats: 12,
  parts: [{ id: "track-0-channel-1", sourceTrackIndex: 0, sourceTrackName: "Lead", channel: 1, noteCount: 24, durationBeats: 12 }],
  timing: { tempoEventCount: 1, timeSignatureEventCount: 1 },
  targets: [{ trackId: "2", trackName: "Lead" }, { trackId: "3", trackName: "Bass" }], unavailableTargetCount: 0, maxActions: 64 };

async function loadMidiPreview(h: Awaited<ReturnType<typeof createDialogHarness>>) {
  h.click(".plugin-result-import");
  await waitForCondition(() => Boolean(h.document.querySelector(".plugin-result-track")), "Expected observed MIDI targets.");
}

async function fixture(withApp = false, result: unknown = { content: [{ type: "text", text: "Three bars saved <img src=x>" }],
  artifacts: [{ kind: "midi", artifactRef: "midi-one", label: "Pattern", noteCount: 24, durationBeats: 12 }] }, preview = midiPreview) {
  const state = stateFixture();
  state.openSettingsOnLoad = false;
  state.integrationConnections = { revision: "1", connections: [{ id: "patterns", name: "Patterns", enabled: true,
    mcp: { type: "stdio", command: "node", args: ["server.mjs"] }, configuredSecrets: [],
    artifactInputApproved: false, artifactOutputApproved: true }] };
  const panel = pluginParameterPanel("mcp_pattern", { type: "object", properties: {}, additionalProperties: false }, {})!;
  state.sessionToolCatalog = { sessionId: state.activeSessionId, loadedAt: "2026-09-30T00:00:00.000Z",
    modelToolsSupported: true, truncated: false, issues: [], groups: [{ kind: "mcp", serverId: "patterns", connectionId: "patterns", connectionName: "Patterns", tools: [
      { name: "pattern", description: "Saved pattern", panel,
        ...(withApp ? { app: { resourceUri: "ui://pattern/view", signature: "b".repeat(64), toolName: "mcp_pattern" } } : {}) },
    ] }] };
  state.events.push({ id: "result-one", createdAt: "2026-09-30T00:01:00.000Z", kind: "tool_result", name: "mcp_pattern",
    content: JSON.stringify(result) });
  const h = await createDialogHarness(state);
  const originalFetch = h.window.fetch;
  Object.defineProperty(h.window, "fetch", { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === "/midi-import-preview") return { ok: true, json: async () => ({ ...preview, sessionId: state.activeSessionId, artifactRef: JSON.parse(String(init?.body)).artifactRef }) };
    return originalFetch(input, init);
  } });
  h.click("#sessionInspectorScope"); h.click("#toolsTab");
  h.click(".tool-group > summary"); h.click(".tool-entry > summary");
  return { h, state };
}

test("saved tool result enters the composer without sending or losing existing text", async () => {
  const { h } = await fixture();
  try {
    h.input("#prompt", "Keep the bass line.");
    h.click(".plugin-result-chat");
    await h.settle();
    const prompt = h.document.querySelector<HTMLTextAreaElement>("#prompt")!;
    assert.match(prompt.value, /^Keep the bass line\.\n\n/);
    assert.match(prompt.value, /mcp_pattern/);
    assert.match(prompt.value, /midi-one/);
    assert.equal(h.document.activeElement, prompt);
    assert.equal(jsonCalls(h, "/send").length, 0);
    assert.equal(commandCalls(h).length, 0);
    assert.equal(h.document.querySelector(".plugin-result-card img"), null);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("structured-only results display literal bounded JSON and preserve artifact actions", async () => {
  const structuredContent = { tempo: 115, tracks: ["Lead", "<img src=x onerror=alert(1)>"] };
  const artifact = { kind: "midi", artifactRef: "structured-midi", label: "Structured pattern", noteCount: 24, durationBeats: 12 };
  const { h } = await fixture(false, { content: [], structuredContent,
    _meta: { "io.github.samkuler/live-smith-artifacts": { version: 1, artifacts: [artifact] } } });
  try {
    assert.equal(h.document.querySelector(".plugin-result-summary")!.textContent, JSON.stringify(structuredContent, null, 2));
    assert.equal(h.document.querySelector(".plugin-result-summary")!.tagName, "PRE");
    assert.equal(h.document.querySelector(".plugin-result-card img"), null);
    assert.ok(h.document.querySelector(".plugin-result-import"));
    h.click(".plugin-result-chat");
    await h.settle();
    assert.match(h.document.querySelector<HTMLTextAreaElement>("#prompt")!.value, /structured-midi/);
    assert.deepEqual(commandCalls(h), []);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }

  const large = await fixture(false, { content: [], structuredContent: { data: "x".repeat(8_000) } });
  try {
    const summary = large.h.document.querySelector(".plugin-result-summary")!.textContent!;
    assert.match(summary, /^\{\n  "data": "x/u);
    assert.equal(summary.length, 2000);
    assert.deepEqual(large.h.errors, []);
  } finally { large.h.close(); }
});

test("structured errors retain their failure state and text results remain the summary", async () => {
  const structuredContent = { error: "<script>fixture()</script>", code: "invalid_pattern" };
  const failed = await fixture(false, { content: [], structuredContent, isError: true,
    artifacts: [{ kind: "midi", artifactRef: "failed-midi", label: "Failed pattern", noteCount: 0, durationBeats: 0 }] });
  try {
    assert.equal(failed.h.document.querySelector(".plugin-result-title")!.textContent, "Tool reported an error");
    assert.equal(failed.h.document.querySelector(".plugin-result-summary")!.textContent, JSON.stringify(structuredContent, null, 2));
    assert.equal(failed.h.document.querySelector(".plugin-result-card script"), null);
    assert.equal(failed.h.document.querySelector(".plugin-result-apply"), null);
    assert.ok(failed.h.document.querySelector(".plugin-result-chat"));
    assert.deepEqual(failed.h.errors, []);
  } finally { failed.h.close(); }

  const text = await fixture(false, { content: [{ type: "text", text: "Literal <img src=x> result" }], structuredContent });
  try {
    assert.equal(text.h.document.querySelector(".plugin-result-summary")!.textContent, "Literal <img src=x> result");
    assert.equal(text.h.document.querySelector(".plugin-result-card img"), null);
    assert.deepEqual(text.h.errors, []);
  } finally { text.h.close(); }
});

test("a delayed App close cannot place its result in another Session's composer", async () => {
  const { h } = await fixture(true);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  let closing = false;
  const originalFetch = h.window.fetch;
  Object.defineProperty(h.window, "fetch", { configurable: true, value: async (input: string, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    if (path === "/plugin-apps/open") return { ok: true, json: async () => ({ id: "app-one", toolName: "pattern",
      resourceUri: "ui://pattern/view", html: "<p>Pattern</p>", sandboxUrl: "http://127.0.0.1:32123/apps/test" }) };
    if (path === "/plugin-apps/close") { closing = true; await pending; return { ok: true, json: async () => ({}) }; }
    return originalFetch(input, init);
  } });
  try {
    h.click(".plugin-open-app");
    await waitForCondition(() => Boolean(h.document.querySelector<HTMLIFrameElement>(".plugin-app-frame")?.src), "Expected open App resource.");
    h.click(".plugin-result-chat");
    await waitForCondition(() => closing && !h.document.querySelector(".plugin-app-dialog"), "Expected delayed backend close after modal removal.");
    h.click('.session-entry[data-session-id="session-2"] .session-row');
    await h.settle();
    h.input("#prompt", "New Session draft");
    release();
    await h.settle();
    assert.equal(h.document.querySelector<HTMLTextAreaElement>("#prompt")!.value, "New Session draft");
    assert.equal(jsonCalls(h, "/send").length, 0);
    assert.deepEqual(h.errors, []);
  } finally { release(); await h.settle(); h.close(); }
});

test("MIDI result requests a scoped import with host confirmation and never reruns generation", async () => {
  const { h, state } = await fixture();
  let held = false;
  try {
    await loadMidiPreview(h);
    h.select(".plugin-result-track", "2");
    h.input(".plugin-result-beat", "9");
    h.holdNextCommand(); held = true;
    h.click(".plugin-result-apply");
    await waitForCondition(() => commandCalls(h).length === 1, "Expected explicit MIDI import command.");
    assert.deepEqual(commandCalls(h)[0]!.body, { kind: "import_midi_artifact", sessionId: state.activeSessionId,
      artifactRef: "midi-one", mappings: [{ partId: "track-0-channel-1", trackId: "2", trackName: "Lead" }], startBeat: 8 });
    const event = { type: "command_confirm_request", operationId: "import-operation", commandId: h.commandIds.at(-1), sessionId: state.activeSessionId,
      id: "approval-one", kind: "apply", message: "Import this MIDI clip", groups: [{ title: "Lead", rows: ["Create clip at beat 9"] }] };
    h.emitRawServerEvent({ ...event, commandId: "wrong-command" });
    assert.equal(h.document.querySelector<HTMLElement>("#appConfirmation")!.hidden, true);
    h.emitRawServerEvent(event);
    await waitForCondition(() => Boolean(h.document.querySelector('#timeline [data-pending-confirmation]')), "Expected import preview approval.");
    assert.equal(h.document.querySelector<HTMLElement>("#appConfirmation")!.hidden, true);
    assert.match(h.document.querySelector('#timeline [data-pending-confirmation]')!.textContent!, /Create clip at beat 9/);
    assert.equal(h.document.querySelector(".midi-import-dialog"), null, "the import dialog releases the host approval UI");
    h.emitRawServerEvent(event);
    h.click('#timeline [data-pending-confirmation] .confirm-buttons .primary'); await h.settle();
    assert.deepEqual(jsonCalls(h, "/confirm").map((call) => call.body), [{ id: "approval-one", apply: true }]);
    assert.equal(commandCalls(h).length, 1);
    h.releaseHeldCommand(); held = false;
    await h.settle();
    assert.deepEqual(h.errors, []);
  } finally { if (held) h.releaseHeldCommand(); await h.settle(); h.close(); }
});

test("resolved command approval closes its dialog and cannot send a late acceptance", async () => {
  const { h, state } = await fixture();
  let held = false;
  try {
    await loadMidiPreview(h);
    h.select(".plugin-result-track", "2");
    h.holdNextCommand(); held = true;
    h.click(".plugin-result-apply");
    await waitForCondition(() => commandCalls(h).length === 1, "Expected MIDI import command.");
    const ids = { commandId: h.commandIds.at(-1), sessionId: state.activeSessionId, id: "approval-two" };
    h.emitRawServerEvent({ type: "command_confirm_request", ...ids, kind: "apply", message: "Import MIDI", groups: [{ title: "Lead", rows: ["Create MIDI clip"] }] });
    assert.equal(h.document.querySelector<HTMLElement>("#appConfirmation")!.hidden, false);
    h.emitRawServerEvent({ type: "command_confirm_resolved", ...ids });
    await h.settle();
    assert.equal(h.document.querySelector<HTMLElement>("#appConfirmation")!.hidden, true);
    assert.equal(h.document.querySelector(".app")!.hasAttribute("inert"), false);
    h.click("#appConfirmationAccept");
    assert.equal(jsonCalls(h, "/confirm").length, 0);
    h.releaseHeldCommand(); held = false;
    await h.settle();
    assert.deepEqual(h.errors, []);
  } finally { if (held) h.releaseHeldCommand(); await h.settle(); h.close(); }
});

test("part mapping previews common starts and source boundaries, rejects overlap and supports explicit merge", async () => {
  const { h, state } = await fixture();
  const originalFetch = h.window.fetch;
  Object.defineProperty(h.window, "fetch", { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === "/midi-import-preview") return { ok: true, json: async () => ({ ...midiPreview,
      sessionId: state.activeSessionId, parts: [...midiPreview.parts,
        { id: "track-1-channel-2", sourceTrackIndex: 1, sourceTrackName: "Bass", channel: 2, noteCount: 8, durationBeats: 8 }] }) };
    return originalFetch(input, init);
  } });
  try {
    assert.equal(h.document.querySelector(".midi-import-dialog"), null);
    await loadMidiPreview(h);
    assert.equal(h.document.querySelector<HTMLButtonElement>(".plugin-result-apply")!.disabled, false);
    h.select('[aria-label="Destination for Lead · Channel 1"]', "2");
    h.select('[aria-label="Destination for Bass · Channel 2"]', "2");
    assert.equal(h.document.querySelector<HTMLButtonElement>(".plugin-result-apply")!.disabled, true);
    assert.match(h.document.querySelector('[role="status"].midi-import-status')!.textContent!, /different destination/);
    h.select('[aria-label="Destination for Bass · Channel 2"]', "3");
    h.input(".plugin-result-beat", "");
    assert.equal(h.document.querySelector<HTMLButtonElement>(".plugin-result-apply")!.disabled, true);
    assert.equal(h.document.querySelector('[aria-label="Clip preview"]')!.childElementCount, 0);
    h.input(".plugin-result-beat", "9");
    const preview = h.document.querySelector('[aria-label="Clip preview"]')!.textContent!;
    assert.match(preview, /Lead · Channel 1 → Lead · from beat 9 for 12 beats/);
    assert.match(preview, /Bass · Channel 2 → Bass · from beat 9 for 8 beats/);
    const review = h.document.querySelector<HTMLDetailsElement>(".midi-import-review")!;
    assert.equal(review.open, false);
    h.click(".midi-import-summary");
    assert.equal(review.open, true);
    assert.equal(review.querySelectorAll("li").length, 2);
    assert.equal(commandCalls(h).length, 0);
    h.click(".plugin-result-apply"); await h.settle();
    assert.deepEqual(commandCalls(h)[0]!.body, { kind: "import_midi_artifact", sessionId: state.activeSessionId,
      artifactRef: "midi-one", startBeat: 8, mappings: [
        { partId: "track-0-channel-1", trackId: "2", trackName: "Lead" },
        { partId: "track-1-channel-2", trackId: "3", trackName: "Bass" },
      ] });
    assert.equal(jsonCalls(h, "/send").length, 0);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }

  const merged = await fixture(false, undefined, { ...midiPreview, parts: [...midiPreview.parts,
    { id: "track-1-channel-2", sourceTrackIndex: 1, sourceTrackName: "Bass", channel: 2, noteCount: 8, durationBeats: 8 }] });
  try {
    await loadMidiPreview(merged.h);
    merged.h.select(".plugin-result-mode", "merge");
    assert.equal(merged.h.document.querySelector(".midi-import-summary")!.textContent, "1 Clip · 1 new track");
    merged.h.select('[aria-label="Destination for All source parts"]', "2");
    assert.match(merged.h.document.querySelector('[aria-label="Clip preview"]')!.textContent!, /Lead · from beat 1 for 12 beats/);
    merged.h.click(".plugin-result-apply"); await merged.h.settle();
    assert.deepEqual(commandCalls(merged.h)[0]!.body, { kind: "import_midi_artifact", sessionId: merged.state.activeSessionId,
      artifactRef: "midi-one", startBeat: 0, trackId: "2", trackName: "Lead", mergeParts: true });
  } finally { merged.h.close(); }
});

test("late MIDI preview cannot enable importing into a different Session", async () => {
  const { h, state } = await fixture();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let loading = false;
  const originalFetch = h.window.fetch;
  Object.defineProperty(h.window, "fetch", { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === "/midi-import-preview") {
      loading = true; await gate;
      return { ok: true, json: async () => ({ ...midiPreview, sessionId: state.activeSessionId }) };
    }
    return originalFetch(input, init);
  } });
  try {
    h.click(".plugin-result-import");
    await waitForCondition(() => loading, "Expected pending preview.");
    h.document.querySelector<HTMLButtonElement>(".midi-import-header button")!.click();
    h.click('.session-entry[data-session-id="session-2"] .session-row'); await h.settle();
    release(); await h.settle();
    assert.equal(commandCalls(h).filter((call) => (call.body as { kind: string }).kind === "import_midi_artifact").length, 0);
    assert.equal(h.document.querySelector(".plugin-result-track"), null);
    assert.deepEqual(h.errors, []);
  } finally { release(); h.close(); }
});


test("MIDI mapping accepts full-size Live handle strings and submits them without numeric coercion", async () => {
  const { h, state } = await fixture();
  const trackId = String((1n << 151n) + 7n);
  const originalFetch = h.window.fetch;
  Object.defineProperty(h.window, "fetch", { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === "/midi-import-preview") return { ok: true, json: async () => ({ ...midiPreview,
      sessionId: state.activeSessionId, targets: [{ trackId, trackName: "Lead" }] }) };
    return originalFetch(input, init);
  } });
  try {
    await loadMidiPreview(h);
    h.select(".plugin-result-track", trackId);
    assert.equal(h.document.querySelector<HTMLButtonElement>(".plugin-result-apply")!.disabled, false);
    h.click(".plugin-result-apply"); await h.settle();
    assert.deepEqual(commandCalls(h)[0]!.body, { kind: "import_midi_artifact", sessionId: state.activeSessionId,
      artifactRef: "midi-one", startBeat: 0, mappings: [{ partId: "track-0-channel-1", trackId, trackName: "Lead" }] });
    assert.equal(jsonCalls(h, "/send").length, 0);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});


test("opening MIDI import observes automatically, suggests the bound target and closes without writes", async () => {
  const { h } = await fixture(false, undefined, { ...midiPreview, suggestedTrackId: "3", suggestedStartBeat: 8 } as typeof midiPreview);
  try {
    const launch = h.document.querySelector<HTMLButtonElement>(".plugin-result-import")!; launch.focus();
    await loadMidiPreview(h);
    assert.equal(h.document.querySelector(".plugin-result-artifact"), null, "a bound single artifact needs no file picker");
    assert.equal(h.document.querySelector<HTMLSelectElement>(".plugin-result-track")!.value, "3");
    assert.equal(h.document.querySelector<HTMLInputElement>(".plugin-result-beat")!.value, "9");
    assert.equal(commandCalls(h).length, 0);
    h.document.querySelector(".midi-import-dialog")!.dispatchEvent(new h.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(h.document.querySelector(".midi-import-dialog"), null);
    assert.equal(h.document.activeElement, launch);
    assert.equal(commandCalls(h).length, 0);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("new-track import includes only checked parts and uses the edited destination name", async () => {
  const { h, state } = await fixture(false, undefined, { ...midiPreview, targets: [], parts: [...midiPreview.parts,
    { id: "track-1-channel-2", sourceTrackIndex: 1, sourceTrackName: "Bass", channel: 2, noteCount: 8, durationBeats: 8 }] });
  try {
    await loadMidiPreview(h);
    assert.equal(h.document.querySelector<HTMLSelectElement>(".plugin-result-track")!.value, "new");
    const parts = h.document.querySelectorAll<HTMLInputElement>(".midi-import-part-enabled"); parts[0]!.click();
    h.input('[aria-label="New track name for Bass · Channel 2"]', "Verse bass");
    h.click(".plugin-result-apply"); await h.settle();
    assert.deepEqual(commandCalls(h)[0]!.body, { kind: "import_midi_artifact", sessionId: state.activeSessionId,
      artifactRef: "midi-one", startBeat: 0, mappings: [{ partId: "track-1-channel-2", createTrack: true, trackName: "Verse bass" }] });
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("closing a pending MIDI dialog aborts its read and ignores the late result", async () => {
  const { h, state } = await fixture();
  let release!: () => void; const gate = new Promise<void>((resolve) => { release = resolve; });
  let signal: AbortSignal | undefined;
  const originalFetch = h.window.fetch;
  Object.defineProperty(h.window, "fetch", { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === "/midi-import-preview") {
      signal = init?.signal ?? undefined; await gate;
      return { ok: true, json: async () => ({ ...midiPreview, sessionId: state.activeSessionId }) };
    }
    return originalFetch(input, init);
  } });
  try {
    h.click(".plugin-result-import"); await waitForCondition(() => Boolean(signal), "Expected cancellable preview read");
    h.document.querySelector<HTMLButtonElement>(".midi-import-header button")!.click();
    assert.equal(signal!.aborted, true);
    release(); await h.settle();
    assert.equal(h.document.querySelector(".midi-import-dialog"), null);
    assert.equal(commandCalls(h).length, 0);
    assert.deepEqual(h.errors, []);
  } finally { release(); h.close(); }
});

test("refreshing Live targets and switching import modes preserve the mapping draft", async () => {
  const { h, state } = await fixture(false, undefined, { ...midiPreview, parts: [...midiPreview.parts,
    { id: "track-1-channel-2", sourceTrackIndex: 1, sourceTrackName: "Bass", channel: 2, noteCount: 8, durationBeats: 8 }] });
  try {
    await loadMidiPreview(h);
    h.document.querySelector<HTMLInputElement>(".midi-import-part-enabled")!.click();
    h.input('[aria-label="New track name for Bass · Channel 2"]', "Verse bass");
    h.input(".plugin-result-beat", "17");
    h.select(".plugin-result-mode", "merge");
    h.select(".plugin-result-track", "2");
    h.select(".plugin-result-mode", "parts");
    h.click(".plugin-result-load");
    await waitForCondition(() => Boolean(h.document.querySelector(".plugin-result-track")), "Expected refreshed mapping");
    assert.equal(h.document.querySelector<HTMLInputElement>(".midi-import-part-enabled")!.checked, false);
    assert.equal(h.document.querySelector<HTMLInputElement>('[aria-label="New track name for Bass · Channel 2"]')!.value, "Verse bass");
    assert.equal(h.document.querySelector<HTMLInputElement>(".plugin-result-beat")!.value, "17");
    h.click(".plugin-result-apply"); await h.settle();
    assert.deepEqual(commandCalls(h)[0]!.body, { kind: "import_midi_artifact", sessionId: state.activeSessionId,
      artifactRef: "midi-one", startBeat: 16, mappings: [{ partId: "track-1-channel-2", createTrack: true, trackName: "Verse bass" }] });
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("refreshing a removed destination requires an explicit replacement instead of silently dropping its part", async () => {
  const preview = { ...midiPreview, targets: [...midiPreview.targets] };
  const { h } = await fixture(false, undefined, preview);
  try {
    await loadMidiPreview(h);
    h.select(".plugin-result-track", "2");
    preview.targets = [{ trackId: "3", trackName: "Bass" }];
    h.click(".plugin-result-load");
    await waitForCondition(() => Boolean(h.document.querySelector(".plugin-result-track")), "Expected refreshed mapping");
    assert.equal(h.document.querySelector<HTMLSelectElement>(".plugin-result-track")!.value, "2");
    assert.equal(h.document.querySelector<HTMLButtonElement>(".plugin-result-apply")!.disabled, true);
    const missing = h.document.querySelector<HTMLSelectElement>(".plugin-result-track")!;
    assert.equal(missing.getAttribute("aria-invalid"), "true");
    assert.equal(missing.selectedOptions[0]!.disabled, true);
    assert.equal(h.document.getElementById(missing.getAttribute("aria-errormessage")!)!.hidden, false);
    h.click(".plugin-result-apply"); assert.equal(commandCalls(h).length, 0);
    h.select(".plugin-result-track", "3");
    assert.equal(missing.getAttribute("aria-invalid"), "false");
    h.click(".plugin-result-apply"); await h.settle();
    assert.equal((commandCalls(h)[0]!.body as { mappings: { trackId: string }[] }).mappings[0]!.trackId, "3");
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("saved Plugin audio exposes exact-file transfers without a MIDI import action", async () => {
  const { h, state } = await fixture(false, { content: [{ type: 'text', text: 'Rendered take' }],
    artifacts: [{ kind: 'audio', artifactRef: 'audio_artifact_take', label: 'Processed take', durationSeconds: 8, mediaType: 'audio/wav' }] });
  try {
    assert.equal(h.document.querySelector('.plugin-result-import'), null);
    const action = (label: string) => [...h.document.querySelectorAll<HTMLButtonElement>('.plugin-result-file button')].find((button) => button.textContent === label)!;
    action('Export audio').click(); await h.settle();
    assert.deepEqual(commandCalls(h).at(-1)!.body, { kind: 'export_artifact', sessionId: state.activeSessionId,
      artifact: { kind: 'audio', id: 'audio_artifact_take' } });
    action('Attach to message').click(); await h.settle();
    assert.deepEqual(commandCalls(h).at(-1)!.body, { kind: 'attach_artifact', sessionId: state.activeSessionId,
      artifact: { kind: 'audio', id: 'audio_artifact_take' } });
    assert.equal(h.document.activeElement?.id, 'prompt');
    assert.equal(jsonCalls(h, '/send').length, 0); assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("a tool reference with audio-shaped metadata cannot gain file transfer actions", async () => {
  const { h } = await fixture(false, { artifacts: [{ kind: "tool", artifactRef: "tool-one", label: "Tool", durationSeconds: 1, mediaType: "audio/wav" }] });
  try {
    assert.equal(h.document.querySelectorAll(".plugin-result-file").length, 0);
    assert.deepEqual(commandCalls(h), []); assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("a failed MIDI import keeps its placement on retry and rechecks the chosen track", async () => {
  const preview = { ...midiPreview, targets: [...midiPreview.targets] };
  const { h } = await fixture(false, undefined, preview);
  try {
    await loadMidiPreview(h);
    h.select(".plugin-result-track", "3"); h.input(".plugin-result-beat", "17");
    h.failNextCommand("The Live track changed.");
    h.click(".plugin-result-apply"); await h.settle();
    preview.targets.pop();
    await loadMidiPreview(h);
    const track = h.document.querySelector<HTMLSelectElement>(".plugin-result-track")!;
    assert.equal(track.value, "3");
    assert.equal(h.document.querySelector<HTMLInputElement>(".plugin-result-beat")!.value, "17");
    assert.equal(h.document.querySelector<HTMLButtonElement>(".plugin-result-apply")!.disabled, true);
    assert.equal(commandCalls(h).length, 1);
    h.select(".plugin-result-track", "2");
    h.click(".plugin-result-apply"); await h.settle();
    assert.equal(commandCalls(h).length, 2);
    await loadMidiPreview(h);
    assert.equal(h.document.querySelector<HTMLInputElement>(".plugin-result-beat")!.value, "1");
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});
