import assert from "node:assert/strict";
import test from "node:test";
import { URL } from "node:url";
import type { MidiArtifactDiff } from "../../../src/app/midi/midi-artifact-diff.js";
import type { SessionArtifact } from "../../../src/app/session/session-artifacts.js";
import type { ArtifactSelection } from "../../../src/agent/artifact-contracts.js";
import { cloneState, commandCalls, createDialogHarness, jsonCalls, stateFixture, waitForCondition } from "../support/chat-dialog.test-harness.js";
import { installNotationDom } from "../tools/support/notation-dom.js";

const artifacts: SessionArtifact[] = [
  { ref: { kind: "midi", id: "midi-a" }, label: "Piano variation", createdAt: "2026-10-03T00:00:00Z", sourceLabel: "MIDI generator",
    generation: { toolName: "make", callEventId: "call-a", resultEventId: "result-a", parameters: '{"seed":12}', parametersTruncated: false },
    midi: { durationBeats: 8, noteCount: 2, parts: [{ id: "track-0-channel-1", sourceTrackIndex: 0, channel: 1, sourceTrackName: "Piano", noteCount: 2, durationBeats: 8 }],
      notes: [{ partId: "track-0-channel-1", pitch: 60, startTime: 0, duration: 1 }, { partId: "track-0-channel-1", pitch: 64, startTime: 2, duration: 1 }], omittedNoteCount: 0 } },
  { ref: { kind: "audio", id: "audio-b" }, label: "Warm arrangement", createdAt: "2026-10-03T00:00:01Z", sourceLabel: "Music generator",
    parent: { kind: "midi", id: "midi-a" }, audio: { byteLength: 512_044, durationSeconds: 32, mediaType: "audio/wav", sampleRate: 8000, channels: 1, jobId: "job-b" } },
];

async function setup(defer = false, entries: SessionArtifact[] = artifacts, language: "en" | "zh-CN" = "en") {
  const state = stateFixture(); state.openSettingsOnLoad = false; state.settings.uiLanguage = language;
  const primaries = new Map<string, { kind: "midi" | "audio"; id: string }>();
  let playCount = 0; let readCount = 0; let continuation: ArtifactSelection["candidate"] = null;
  let rejectDelete = false;
  let release!: () => void; const gate = new Promise<void>((resolve) => { release = resolve; });
  const h = await createDialogHarness(state, undefined, { beforeParse(window) {
    Object.defineProperty(window.HTMLMediaElement.prototype, "play", { configurable: true, value: async () => { playCount++; } });
  } });
  const withVersions = (entry: SessionArtifact): SessionArtifact => entry.version ? { ...entry,
    ...(primaries.has(`${entry.ref.kind}:${entry.version.groupId}`) ? { primary: primaries.get(`${entry.ref.kind}:${entry.version.groupId}`)! } : {}),
    versions: entries.filter((item) => item.ref.kind === entry.ref.kind && item.version?.groupId === entry.version!.groupId).map((item) => ({ id: item.ref.id, label: item.label,
      number: item.version!.number, createdAt: item.createdAt, ...(item.version!.derivedFromId ? { derivedFromId: item.version!.derivedFromId } : {}) })) } : entry;
  const originalFetch = h.window.fetch;
  Object.defineProperty(h.window, "fetch", { configurable: true, value: async (input: string, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (path === "/session-artifacts") {
      readCount++; if (defer) await gate;
      const groups = new Map<string, SessionArtifact>();
      for (const entry of entries.filter((entry) => body.sessionId === state.activeSessionId && (!body.kind || entry.ref.kind === body.kind))) {
        const key = `${entry.ref.kind}:${entry.version?.groupId ?? entry.ref.id}`;
        const primary = primaries.get(key);
        if (primary?.id === entry.ref.id || (!primary || groups.get(key)?.ref.id !== primary.id) &&
          (!groups.has(key) || (groups.get(key)!.version?.number ?? 0) < (entry.version?.number ?? 0))) groups.set(key, entry);
      }
      return { ok: true, json: async () => ({ sessionId: body.sessionId,
        artifacts: [...groups.values()].slice(body.offset, body.offset + 24).map(withVersions), total: groups.size, offset: body.offset, unavailableCount: 0,
        ...(continuation ? { continuation } : {}), ...(body.kind ? { kind: body.kind } : {}) }) };
    }
    if (path === "/session-artifact") {
      const artifact = withVersions(entries.find((entry) => entry.ref.id === body.artifact.id)!);
      return { ok: true, json: async () => ({ sessionId: body.sessionId, artifact: { ...artifact,
        ...(artifact.midi ? { midi: { ...artifact.midi, notationTiming: artifact.midi.notationTiming ?? { ticksPerQuarterNote: 480, timeSignatures: [] } } } : {}) } }) };
    }
    if (path === "/midi-artifact-preview") {
      const artifact = entries.find((entry) => entry.ref.id === body.artifactRef)!;
      const part = artifact.midi!.parts.find((entry) => entry.id === body.partId)!;
      const notes = artifact.midi!.notes.filter((note) => note.partId === body.partId);
      return { ok: true, json: async () => ({ ...body, notes, omittedNoteCount: part.noteCount - notes.length }) };
    }
    if (path === "/midi-import-preview") {
      const artifact = entries.find((entry) => entry.ref.id === body.artifactRef)!;
      return { ok: true, json: async () => ({ sessionId: body.sessionId, artifactRef: body.artifactRef,
        label: artifact.label, durationBeats: artifact.midi!.durationBeats, parts: artifact.midi!.parts,
        timing: { tempoEventCount: 1, timeSignatureEventCount: 0 }, targets: [{ trackId: "2", trackName: "Piano" }], unavailableTargetCount: 0, maxActions: 64 }) };
    }
    if (path === "/command" && body.kind === "select_artifact") {
      if (body.selection.action === "primary") {
        const key = `${body.selection.group.kind}:${body.selection.group.id}`;
        if (body.selection.candidate) primaries.set(key, body.selection.candidate); else primaries.delete(key);
      } else {
        assert.equal(body.selection.action, "continue"); continuation = body.selection.candidate;
      }
      const current = cloneState(h.readBootstrappedClientStateReference());
      current.events.push({ id: "artifact-event-" + current.events.length, createdAt: "2026-10-03T00:00:02Z", kind: "candidate", content: "Selected", candidateSelection: body.selection });
      h.setServerState(current);
    }
    if (path === "/command" && body.kind === "delete_artifact") {
      if (rejectDelete) {
        rejectDelete = false;
      } else {
        const selected = entries.find(entry => entry.ref.id === body.artifact.id && entry.ref.kind === body.artifact.kind)!;
        assert.ok(selected);
        const current = cloneState(h.readBootstrappedClientStateReference());
        const deletedArtifacts = [...current.deletedArtifacts ?? []];
        const group = selected.version?.groupId ?? selected.ref.id;
        for (let index = entries.length - 1; index >= 0; index--) {
          const entry = entries[index]!;
          if (entry.ref.kind !== selected.ref.kind || (body.scope === "version" ? entry !== selected : (entry.version?.groupId ?? entry.ref.id) !== group)) continue;
          deletedArtifacts.push(entry.ref);
          entries.splice(index, 1);
        }
        h.setServerState({ ...current, deletedArtifacts });
      }
    }
    return originalFetch(input, init);
  } });
  const open = async () => { assert.deepEqual(h.errors, []); h.click("#artifactsShortcut"); h.click("#openArtifactsButton"); await h.settle(); assert.deepEqual(h.errors, []); await waitForCondition(() => h.document.querySelectorAll(".artifact-open").length === Math.min(new Set(entries.map((entry) => entry.version?.groupId ?? entry.ref.id)).size, 24), `Expected saved artifacts: ${h.document.querySelector("#artifactLibrary")?.textContent}`); };
  return { h, state, open, release, get playCount() { return playCount; }, get readCount() { return readCount; },
    failDelete(message: string) { rejectDelete = true; h.failNextCommand(message); },
  };
}

function action(h: Awaited<ReturnType<typeof setup>>["h"], text: string) {
  const button = [...h.document.querySelectorAll<HTMLButtonElement>("#artifactLibrary button")].find((button) => button.textContent === text)!;
  assert.ok(button, text); button.click();
}

test("small MIDI reads notation detail once and retains it through catalog refresh and reopening", async () => {
  const s = await setup(); const { h } = s; installNotationDom(h.window);
  const originalFetch = h.window.fetch;
  let reads = 0;
  Object.defineProperty(h.window, "fetch", { configurable: true, value: async (input: string, init?: RequestInit) => {
    const response = await originalFetch(input, init);
    if (new URL(String(input)).pathname !== "/session-artifact") return response;
    reads++;
    const detail = await response.json();
    return { ok: true, json: async () => ({ ...detail, artifact: { ...detail.artifact,
      midi: { ...detail.artifact.midi, notationTiming: { ticksPerQuarterNote: 480,
        timeSignatures: [{ tick: 0, sourceTrackIndex: 0, numerator: 3, denominatorPower: 2 }] } } } }) };
  } });
  try {
    await s.open();
    await waitForCondition(() => reads === 1, "Expected exact notation timing for a small MIDI artifact");
    await h.settle();
    const preview = h.document.querySelector(".artifact-midi-preview-section .midi-preview")!;
    h.select(".artifact-midi-preview-section .midi-preview-mode", "guitar-tab");
    action(h, "Refresh artifacts"); await h.settle();
    assert.equal(reads, 1);
    assert.equal(h.document.querySelector(".artifact-midi-preview-section .midi-preview"), preview);
    assert.equal(h.document.querySelector<HTMLSelectElement>(".artifact-midi-preview-section .midi-preview-mode")!.value, "guitar-tab");
    h.click('button.artifact-open[data-artifact-key="audio:audio-b"]');
    h.click('button.artifact-open[data-artifact-key="midi:midi-a"]'); await h.settle();
    assert.equal(reads, 1);
    assert.deepEqual([...h.document.querySelectorAll(".artifact-midi-preview-section .piano-roll-note")].map(note => note.getAttribute("data-pitch")), ["60", "64"]);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("artifact staff selection reads one source part and hides stale merged notes until that read finishes", async () => {
  const first = artifacts[0]!.midi!.parts[0]!;
  const second = { ...first, id: "track-1-channel-2", sourceTrackIndex: 1, channel: 2, noteCount: 1 };
  const source: SessionArtifact = { ...artifacts[0]!, midi: { ...artifacts[0]!.midi!,
    parts: [{ ...first, noteCount: 1 }, second], notes: [artifacts[0]!.midi!.notes[0]!,
      { ...artifacts[0]!.midi!.notes[1]!, partId: second.id }] } };
  const s = await setup(false, [source]); const { h } = s; installNotationDom(h.window);
  const originalFetch = h.window.fetch;
  const held = Promise.withResolvers<void>();
  let partRead: string | undefined;
  Object.defineProperty(h.window, "fetch", { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === "/midi-artifact-preview") {
      partRead = JSON.parse(String(init?.body)).partId; await held.promise;
    }
    return originalFetch(input, init);
  } });
  try {
    await s.open();
    const part = h.document.querySelector<HTMLSelectElement>(".artifact-preview-part select")!;
    h.select(".artifact-midi-preview-section .midi-preview-mode", "staff");
    assert.equal(part.value, first.id); assert.equal(part.options[0]!.disabled, true);
    assert.equal(partRead, first.id);
    assert.equal(h.document.querySelector<HTMLElement>(".artifact-midi-preview-section .midi-preview-content")!.style.visibility, "hidden");
    assert.equal(part.closest("[hidden]"), null);
    held.resolve(); await h.settle();
    await waitForCondition(() => Boolean(h.document.querySelector(".artifact-midi-preview-section .midi-staff svg")), "Expected a single source-part score");
    assert.deepEqual([...new Set([...h.document.querySelectorAll(".artifact-midi-preview-section .midi-staff [data-score-pitches]")]
      .flatMap(note => (note.getAttribute("data-score-pitches") || "").split(",").filter(Boolean)))], ["60"]);
    h.select(".artifact-midi-preview-section .midi-preview-mode", "piano-roll");
    assert.equal(part.options[0]!.disabled, false); assert.equal(part.value, first.id);
    assert.deepEqual([...h.document.querySelectorAll(".artifact-midi-preview-section .piano-roll-note")].map(note => note.getAttribute("data-pitch")), ["60"]);
    h.select(".artifact-preview-part select", second.id); await h.settle();
    h.select(".artifact-midi-preview-section .midi-preview-mode", "guitar-tab");
    assert.equal(part.value, second.id); assert.equal(part.options[0]!.disabled, true);
    h.select(".artifact-midi-preview-section .midi-preview-mode", "piano-roll");
    assert.deepEqual([...h.document.querySelectorAll(".artifact-midi-preview-section .piano-roll-note")].map(note => note.getAttribute("data-pitch")), ["64"]);
    h.select(".artifact-preview-part select", "");
    assert.deepEqual([...h.document.querySelectorAll(".artifact-midi-preview-section .piano-roll-note")].map(note => note.getAttribute("data-pitch")), ["60", "64"]);
    assert.deepEqual(h.errors, []);
  } finally { held.resolve(); h.close(); }
});

test("artifact MIDI guitar modes retain selection through catalog refresh and release a closed preview", async () => {
  const s = await setup(); const { h } = s; installNotationDom(h.window);
  try {
    await s.open(); h.click('button.artifact-open[data-artifact-key="midi:midi-a"]');
    h.select(".artifact-midi-preview-section .midi-preview-mode", "guitar-fretboard");
    const fretboard = h.document.querySelector<HTMLElement>(".artifact-midi-preview-section .guitar-fretboard")!;
    assert.equal(fretboard.hidden, false);
    assert.deepEqual([...fretboard.querySelectorAll("g[data-pitch]")].map(node => node.getAttribute("data-pitch")), ["60"]);
    h.select(".artifact-midi-preview-section .midi-preview-mode", "guitar-tab");
    const tab = h.document.querySelector<HTMLElement>('.artifact-midi-preview-section .midi-staff[data-score-view="guitar-tab"]')!;
    await waitForCondition(() => tab.getAttribute("aria-busy") === "false" && Boolean(tab.querySelector("[data-score-pitches]")), "Expected rendered TAB");
    assert.equal(tab.hidden, false);
    assert.deepEqual([...new Set([...tab.querySelectorAll("[data-score-pitches]")].flatMap(node => node.getAttribute("data-score-pitches")!.split(",")))], ["60", "64"]);
    action(h, "Refresh artifacts"); await h.settle();
    assert.equal(h.document.querySelector('.artifact-midi-preview-section .midi-staff[data-score-view="guitar-tab"]'), tab);
    assert.equal(h.document.querySelector<HTMLSelectElement>(".artifact-midi-preview-section .midi-preview-mode")!.value, "guitar-tab");
    h.click('button.artifact-open[data-artifact-key="audio:audio-b"]');
    assert.equal(fretboard.isConnected, false);
    assert.equal(fretboard.querySelector("g[data-pitch]"), null);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("switching MIDI parts retains the current score until replacement notes arrive", async () => {
  const first = { ...artifacts[0]!.midi!.parts[0]!, noteCount: 2 };
  const second = { ...first, id: "track-1-channel-2", sourceTrackIndex: 1, channel: 2 };
  const source: SessionArtifact = { ...artifacts[0]!, midi: { ...artifacts[0]!.midi!, noteCount: 4,
    parts: [first, second], notes: [first, second].flatMap((part, index) => [48, 72].map(pitch => ({
      partId: part.id, pitch: pitch + index * 4, startTime: 0, duration: 4, velocity: 90,
    }))) } };
  const s = await setup(false, [source]); const { h } = s; installNotationDom(h.window);
  const original = h.window.fetch; const held = Promise.withResolvers<void>();
  Object.defineProperty(h.window, "fetch", { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === "/midi-artifact-preview" && JSON.parse(String(init?.body)).partId === second.id) await held.promise;
    return original(input, init);
  } });
  try {
    await s.open(); h.select(".artifact-midi-preview-section .midi-preview-mode", "staff"); await h.settle();
    const staff = h.document.querySelector<HTMLElement>('.artifact-midi-preview-section .midi-staff[data-score-view="staff"]')!;
    await waitForCondition(() => staff.getAttribute("aria-busy") === "false" && Boolean(staff.querySelector("svg")), "Expected the first part's score");
    const score = staff.querySelector("svg");
    h.select(".artifact-preview-part select", second.id); await h.settle();
    await waitForCondition(() => staff.getAttribute("aria-busy") === "false", "Expected settled notation while waiting for notes");
    assert.equal(staff.querySelector("svg"), score, "Pending reads must not replace the score with an empty engraving");
    held.resolve(); await h.settle();
    await waitForCondition(() => staff.querySelector('[data-score-pitches="76"]') !== null, "Expected the replacement part's notes");
    assert.equal(staff.querySelector('[data-score-pitches="72"]'), null);
    assert.deepEqual(h.errors, []);
  } finally { held.resolve(); h.close(); }
});

test("a failed MIDI part read keeps its heading, source selection and retry reachable", async () => {
  const second = { id: "track-1-channel-2", sourceTrackIndex: 1, channel: 2, sourceTrackName: "Bass", noteCount: 1, durationBeats: 8 };
  const midi: SessionArtifact = { ...artifacts[0]!, midi: { ...artifacts[0]!.midi!, noteCount: 3,
    parts: [...artifacts[0]!.midi!.parts, second], notes: [...artifacts[0]!.midi!.notes, { partId: second.id, pitch: 48, startTime: 0, duration: 4 }] } };
  const s = await setup(false, [midi]); const { h } = s;
  const original = h.window.fetch; let partReads = 0;
  Object.defineProperty(h.window, "fetch", { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === "/midi-artifact-preview" && ++partReads === 1) {
      return { ok: false, json: async () => ({ error: "Part read failed." }) };
    }
    return original(input, init);
  } });
  try {
    await s.open(); h.select(".artifact-preview-part select", second.id); await h.settle();
    const preview = h.document.querySelector<HTMLElement>(".artifact-midi-preview-section")!;
    const status = preview.querySelector<HTMLElement>('[role="status"]')!;
    const retry = [...preview.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "Retry preview")!;
    assert.match(status.textContent!, /Part read failed/);
    for (const element of [status, retry, preview.querySelector("h3")!, preview.querySelector(".artifact-preview-part select")!]) {
      assert.equal(element.closest("[hidden]"), null);
    }
    assert.equal(preview.querySelector<HTMLElement>(".midi-preview-content")!.hidden, true);
    retry.click(); await h.settle();
    assert.equal(partReads, 2); assert.equal(status.hidden, true); assert.equal(retry.hidden, true);
    assert.equal(preview.querySelector<HTMLElement>(".midi-preview-content")!.hidden, false);
    assert.deepEqual([...preview.querySelectorAll(".piano-roll-note")].map(note => note.getAttribute("data-pitch")), ["48"]);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("artifact browsing keeps source selection out of the timeline and prepares only a draft", async () => {
  const s = await setup(); const { h } = s;
  try {
    await s.open(); h.click('button.artifact-open[data-artifact-key="midi:midi-a"]');
    assert.equal(h.document.querySelector('[aria-label="Saved MIDI note preview"]')!.getAttribute("role"), "group");

    assert.match(h.document.querySelector("#artifactLibrary")!.textContent!, /"seed":12/);
    const generationSections = [...h.document.querySelectorAll<HTMLDetailsElement>(".artifact-card details")].filter((details) => details.querySelector("summary")?.textContent === "Generation parameters");
    assert.equal(generationSections.length, 1);
    assert.equal(generationSections[0]!.hidden, false);
    generationSections[0]!.open = true; assert.match(generationSections[0]!.textContent!, /"seed":12/);
    h.click('button.artifact-open[data-artifact-key="audio:audio-b"]');
    assert.equal(h.document.querySelectorAll(".artifact-card").length, 1);
    assert.match(h.document.querySelector("#artifactLibrary")!.textContent!, /Source artifact: Piano variation/);
    const audio = h.document.querySelector<HTMLAudioElement>(".artifact-card audio")!;
    assert.match(audio.src, /\/audio-assets\/audio-b\?token=.*sessionId=/); assert.equal(audio.controls, false);
    h.click(".artifact-card .attachment-audio-toggle"); await h.settle(); assert.equal(s.playCount, 1);
    h.click('button.artifact-open[data-artifact-key="midi:midi-a"]');
    assert.equal(audio.isConnected, false);
    h.input("#prompt", "Keep the dynamics."); action(h, "Continue creating");
    await waitForCondition(() => h.document.querySelector<HTMLTextAreaElement>("#prompt")!.value.includes("Piano variation"), "Expected candidate draft");
    assert.match(h.document.querySelector<HTMLTextAreaElement>("#prompt")!.value, /^Keep the dynamics\./);
    assert.equal(jsonCalls(h, "/send").length, 0);
    assert.equal(h.document.getElementById('artifactsPage')!.hidden, true);
    assert.equal(h.document.getElementById('chatPage')!.hidden, false);
    assert.equal(h.document.activeElement?.id, 'prompt');
    assert.deepEqual(commandCalls(h)[0]!.body, { kind: "select_artifact", sessionId: s.state.activeSessionId,
      selection: { action: "continue", candidate: { kind: "midi", id: "midi-a" } } });
    await h.settle();
    const source = h.document.querySelector<HTMLElement>("#composerArtifactSource")!;
    assert.equal(source.hidden, false);
    assert.match(source.textContent!, /Based on Piano variation/);
    assert.doesNotMatch(h.document.querySelector("#artifactLibrary")!.textContent!, /Next request starts from|Clear next-request source/);
    assert.equal(h.document.querySelector("#timeline .candidate"), null);
    assert.doesNotMatch(h.document.querySelector("#timeline")!.textContent!, /Selected|Artifact selection/);
    const activeAudio = h.document.querySelector(".artifact-card audio");
    const admitted = cloneState(h.readBootstrappedClientStateReference());
    admitted.events.push({ id: "artifact-event-0", createdAt: "2026-10-03T00:00:02Z", kind: "candidate", content: "Selected",
      candidateSelection: { action: "continue", candidate: { kind: "midi", id: "midi-a" } } });
    admitted.events.push({ id: "steered-user", createdAt: "2026-10-03T00:00:03Z", kind: "user", content: "Keep the tempo",
      steeringAck: { sendId: "send-1", steerId: "steer-1" } });
    h.setServerState(admitted);
    h.emitServerEvent({ type: "session_state_invalidated", sessionId: s.state.activeSessionId }); await h.settle();
    assert.equal(source.hidden, false, "steering preserves the source for a new message");
    admitted.events.push({ id: "continued-user", createdAt: "2026-10-03T00:00:03Z", kind: "user", content: "Make a variation",
      parentCandidate: { kind: "midi", id: "midi-a" } });
    h.setServerState(admitted);
    h.emitServerEvent({ type: "session_state_invalidated", sessionId: s.state.activeSessionId }); await h.settle();
    assert.equal(source.hidden, true);
    assert.equal(h.document.querySelector(".artifact-card audio"), activeAudio, "consuming the source does not replace the active player");
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("a saved source survives paged history and ignores metadata from a previous chat or deleted version", async () => {
  const s = await setup(); const { h } = s;
  const source = h.document.querySelector<HTMLElement>("#composerArtifactSource")!;
  const originalFetch = h.window.fetch;
  const first = artifacts[0]!;
  const second: SessionArtifact = { ...artifacts[1]!, version: { number: 1, groupId: "audio-b", groupLabel: "Warm arrangement" } };
  let firstRead: AbortSignal | undefined;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let reads = 0;
  Object.defineProperty(h.window, "fetch", { configurable: true, value: async (input: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const path = new URL(String(input)).pathname;
    if (path === "/session-artifact") {
      reads++;
      if (body.sessionId === "session-1") { firstRead = init?.signal ?? undefined; await gate; }
      return { ok: true, json: async () => ({ sessionId: body.sessionId, artifact: body.sessionId === "session-1" ? first : second }) };
    }
    if (path === "/command" && body.kind === "select_session") {
      h.setServerState({ ...s.state, pendingArtifactSource: second.ref });
    }
    return originalFetch(input, init);
  } });
  try {
    const projected = { ...s.state, pendingArtifactSource: first.ref };
    h.setServerState(projected);
    h.emitServerEvent({ type: "session_state_invalidated", sessionId: "session-1" });
    await waitForCondition(() => Boolean(firstRead), "Expected exact metadata for the projected source");
    assert.equal(source.hidden, false);
    assert.equal(source.querySelector("span")!.textContent, "Based on a saved version");
    assert.equal(h.readBootstrappedClientStateReference().events.length, 0);

    h.click('[data-session-id="session-2"] .session-row');
    await waitForCondition(() => /Warm arrangement · v1/.test(source.textContent!), "Expected the second chat's own source");
    assert.equal(firstRead!.aborted, true);
    release(); await h.settle();
    assert.match(source.textContent!, /Based on Warm arrangement · v1/);
    assert.equal(reads, 2);

    h.setServerState({ ...s.state, activeSessionId: "session-2", approvalMode: "low-risk",
      liveContext: { sessionId: "session-2", availability: "unavailable", label: "Lead" },
      pendingArtifactSource: second.ref, deletedArtifacts: [second.ref] });
    h.emitServerEvent({ type: "session_state_invalidated", sessionId: "session-2" }); await h.settle();
    assert.equal(source.hidden, true);
    assert.equal(reads, 2);
    assert.equal(jsonCalls(h, "/send").length, 0);
    assert.deepEqual(h.errors, []);
  } finally { release(); h.close(); }
});

test("an admitted message clears the canonical source before the active send completes", async () => {
  const s = await setup(); const { h } = s;
  try {
    const selected = artifacts[0]!.ref;
    h.setServerState({ ...s.state, pendingArtifactSource: selected });
    h.emitServerEvent({ type: "session_state_invalidated", sessionId: s.state.activeSessionId });
    const source = h.document.querySelector<HTMLElement>("#composerArtifactSource")!;
    await waitForCondition(() => !source.hidden, "Expected the source selected in the Session");
    h.holdNextSend();
    h.input("#prompt", "Create a variation."); h.click("#sendButton");
    try {
      await waitForCondition(() => h.sendIds.length === 1, "Expected the submitted message");
      assert.equal(source.hidden, false, "starting transport alone does not consume the selection");
      assert.equal(source.querySelector<HTMLButtonElement>("button")!.disabled, true);
      h.emitServerEvent({ type: "session_event", sendId: h.sendIds[0], sessionId: s.state.activeSessionId,
        event: { id: "admitted-message", createdAt: "2026-10-03T00:00:03Z", kind: "user", content: "Create a variation.", parentCandidate: selected } });
      await waitForCondition(() => source.hidden, "Expected admission to consume the source during the send");
      h.setServerState({ ...s.state, pendingArtifactSource: null });
    } finally { h.releaseHeldSend(); }
    await h.settle();
    assert.equal(source.hidden, true);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("clearing the composer source preserves the draft and waits for a successful command", async () => {
  const entry: SessionArtifact = { ...artifacts[1]!, version: { number: 1, groupId: "audio-b", groupLabel: "Warm arrangement" } };
  const s = await setup(false, [entry], "zh-CN"); const { h } = s;
  try {
    await s.open(); h.click(".artifact-open"); action(h, "继续创作"); await h.settle();
    h.input("#prompt", "Keep the chorus.");
    const source = h.document.querySelector<HTMLElement>("#composerArtifactSource")!;
    const remove = source.querySelector<HTMLButtonElement>("button")!;
    assert.equal(source.hidden, false);
    assert.match(source.textContent!, /基于 Warm arrangement · v1/);
    assert.equal(remove.getAttribute("aria-label"), "移除创作来源");

    const originalFetch = h.window.fetch;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let pending = false;
    Object.defineProperty(h.window, "fetch", { configurable: true, value: async (input: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (new URL(String(input)).pathname === "/command" && body.kind === "select_artifact" && body.selection.candidate === null && !pending) {
        pending = true;
        await gate;
        return { ok: false, status: 400, json: async () => ({ error: "Selection could not be cleared." }) };
      }
      return originalFetch(input, init);
    } });
    remove.focus(); remove.click();
    try {
      await waitForCondition(() => pending, "Expected the clear operation");
      assert.equal(remove.disabled, true);
      assert.equal(source.hidden, false);
    } finally { release(); }
    await h.settle();
    assert.equal(source.hidden, false);
    assert.equal(remove.disabled, false);
    assert.match(h.document.getElementById("status")!.textContent!, /Selection could not be cleared/);
    remove.focus(); remove.click(); await h.settle();
    assert.equal(source.hidden, true);
    assert.equal(h.document.activeElement?.id, "prompt");
    assert.equal(h.document.querySelector<HTMLTextAreaElement>("#prompt")!.value, "Keep the chorus.");
    assert.deepEqual(commandCalls(h).at(-1)!.body, { kind: "select_artifact", sessionId: s.state.activeSessionId,
      selection: { action: "continue", candidate: null } });
    assert.equal(jsonCalls(h, "/send").length, 0);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("artifact MIDI import reuses observed mapping preview and audio import only prepares a draft", async () => {
  const s = await setup(); const { h } = s;
  try {
    await s.open(); h.click('button.artifact-open[data-artifact-key="midi:midi-a"]');
    action(h, "Import into Live"); await waitForCondition(() => Boolean(h.document.querySelector(".plugin-result-track")), "Expected M2 mapping");
    h.select(".plugin-result-track", "2"); h.input(".plugin-result-beat", "9");
    assert.match(h.document.querySelector('[aria-label="Clip preview"]')!.textContent!, /Piano.*from beat 9 for 8 beats/);
    h.click(".plugin-result-apply"); await h.settle();
    assert.deepEqual(commandCalls(h)[0]!.body, { kind: "import_midi_artifact", sessionId: s.state.activeSessionId,
      artifactRef: "midi-a", startBeat: 8, mappings: [{ partId: "track-0-channel-1", trackId: "2", trackName: "Piano" }] });
    h.click('button.artifact-open[data-artifact-key="audio:audio-b"]');
    assert.equal(h.document.querySelector<HTMLElement>(".artifact-import-record")!.hidden, true);
    action(h, "Prepare import"); await h.settle();
    assert.match(h.document.querySelector<HTMLTextAreaElement>("#prompt")!.value, /audio-b/);
    assert.equal(jsonCalls(h, "/send").length, 0); assert.equal(commandCalls(h).length, 1);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

for (const focus of ["import", "search", "chat"] as const) test(`MIDI import completion preserves ${focus} focus while refreshing its history`, async () => {
  const s = await setup(); const { h } = s; let commandHeld = false;
  let holdRead = false, refreshStarted = false;
  let releaseRead!: () => void; const gate = new Promise<void>((resolve) => { releaseRead = resolve; });
  const original = h.window.fetch;
  Object.defineProperty(h.window, "fetch", { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (holdRead && new URL(String(input)).pathname === "/session-artifacts") { refreshStarted = true; await gate; }
    return original(input, init);
  } });
  try {
    await s.open();
    const detail = h.document.querySelector<HTMLElement>(".artifact-detail")!; detail.scrollTop = 150;
    const add = detail.querySelector<HTMLButtonElement>(".artifact-import")!; add.focus(); add.click();
    await waitForCondition(() => Boolean(h.document.querySelector(".plugin-result-track")), "Expected MIDI mapping");
    h.holdNextCommand(); commandHeld = true; h.click(".plugin-result-apply"); await h.settle();
    if (focus === "search") h.document.getElementById("artifactSearch")!.focus();
    else if (focus === "chat") h.click("#closeArtifactsButton");
    const retainedFocus = h.document.activeElement;
    holdRead = true; h.releaseHeldCommand(); commandHeld = false; await h.settle();
    if (focus === "chat") {
      assert.equal(refreshStarted, false); assert.equal(h.document.activeElement, retainedFocus);
      assert.equal(h.document.activeElement?.id, "chatPage");
    } else {
      await waitForCondition(() => refreshStarted, "Expected the import history refresh");
      assert.equal(add.disabled, true);
      assert.equal(h.document.activeElement, focus === "import" ? detail : h.document.getElementById("artifactSearch"));
      assert.equal(detail.scrollTop, 150);
    }
    releaseRead(); await h.settle(); assert.deepEqual(h.errors, []);
  } finally { releaseRead(); if (commandHeld) h.releaseHeldCommand(); await h.settle(); h.close(); }
});

test("read-only browsing and compact audio playback remain available during generation", async () => {
  const s = await setup(); const { h } = s; let held = false;
  try {
    await s.open(); h.click('button.artifact-open[data-artifact-key="audio:audio-b"]');
    h.click("#closeArtifactsButton");
    h.holdNextSend(); held = true; h.input("#prompt", "Continue composing"); h.click("#sendButton"); await h.settle(); h.click("#artifactsShortcut"); h.click("#openArtifactsButton");
    const continuation = [...h.document.querySelectorAll<HTMLButtonElement>("#artifactLibrary button")].find((button) => button.textContent === "Continue creating")!;
    assert.equal(continuation.disabled, true);
    h.click(".artifact-card .attachment-audio-toggle"); await h.settle(); assert.equal(s.playCount, 1);
    h.click('button.artifact-open[data-artifact-key="midi:midi-a"]');
    assert.ok(h.document.querySelector('[aria-label="Saved MIDI note preview"]'));
    const reads = s.readCount; action(h, "Refresh artifacts");
    await waitForCondition(() => s.readCount > reads, "Expected read-only refresh while generating");
    assert.equal(commandCalls(h).length, 0);
    h.releaseHeldSend(); held = false; await h.settle(); assert.deepEqual(h.errors, []);
  } finally { if (held) h.releaseHeldSend(); h.close(); }
});

test("delayed artifact read cannot populate another Session or keep its audio player", async () => {
  const s = await setup(true); const { h } = s;
  try {
    h.click("#artifactsShortcut"); h.click("#openArtifactsButton"); await waitForCondition(() => s.readCount > 0, "Expected candidate read");
    h.click('.session-entry[data-session-id="session-2"] .session-row'); await h.settle();
    s.release(); await h.settle();
    assert.equal(h.document.querySelector(".artifact-card"), null);
    assert.equal(h.document.querySelector(".artifact-card audio"), null);
    assert.equal(commandCalls(h).filter((call) => (call.body as { kind: string }).kind === "select_artifact").length, 0);
    assert.deepEqual(h.errors, []);
  } finally { s.release(); h.close(); }
});


test("MIDI version actions retain the exact selected version for export, chat attachments and revision drafts", async () => {
  const original: SessionArtifact = { ...artifacts[0]!, version: { groupId: "midi-a", number: 1, groupLabel: "Verse piano" } };
  const revised: SessionArtifact = { ...original, ref: { kind: "midi", id: "midi-v2" },
    version: { groupId: "midi-a", number: 2, derivedFromId: "midi-a", groupLabel: "Verse piano" } };
  const s = await setup(false, [revised, original]); const { h } = s;
  try {
    await s.open(); h.click('button.artifact-open[data-artifact-key="midi:midi-a"]');
    action(h, "Export"); await h.settle();
    assert.deepEqual(commandCalls(h).at(-1)!.body, { kind: "export_artifact", sessionId: s.state.activeSessionId, artifact: { kind: "midi", id: "midi-v2" } });
    action(h, "Attach to message"); await h.settle();
    assert.equal(h.document.getElementById("inspectorPane")!.hidden, true);
    assert.equal(h.document.getElementById('artifactsPage')!.hidden, true);
    assert.equal(h.document.getElementById('chatPage')!.hidden, false);
    assert.equal(h.document.activeElement?.id, "prompt");
    h.click("#artifactsShortcut"); h.click("#openArtifactsButton");
    await waitForCondition(() => [...h.document.querySelectorAll<HTMLButtonElement>("#artifactLibrary button")].some((button) => button.textContent === "Continue creating" && !button.disabled), "Expected refreshed version controls");
    assert.deepEqual(commandCalls(h).at(-1)!.body, { kind: "attach_artifact", sessionId: s.state.activeSessionId, artifact: { kind: "midi", id: "midi-v2" } });
    assert.equal(jsonCalls(h, "/send").length, 0);
    action(h, "Continue creating"); await h.settle();
    assert.deepEqual(commandCalls(h).at(-1)!.body, { kind: "select_artifact", sessionId: s.state.activeSessionId,
      selection: { action: "continue", candidate: { kind: "midi", id: "midi-v2" } } });
    assert.match(h.document.querySelector<HTMLTextAreaElement>("#prompt")!.value, /new version.*Piano variation · v2/);
    assert.equal(jsonCalls(h, "/send").length, 0);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("switching works disposes audio while refreshing preserves the selected MIDI import draft", async () => {
  const s = await setup(); const { h } = s;
  try {
    await s.open(); h.click('button.artifact-open[data-artifact-key="audio:audio-b"]');
    const audio = h.document.querySelector<HTMLAudioElement>(".artifact-card audio")!;
    h.click(".artifact-card .attachment-audio-toggle"); await h.settle(); audio.currentTime = 12;
    h.click('button.artifact-open[data-artifact-key="midi:midi-a"]');
    assert.equal(h.document.querySelector(".artifact-card audio"), null, "switching work disposes the previous player");
    assert.equal(audio.currentTime, 12);
    action(h, "Import into Live"); await waitForCondition(() => Boolean(h.document.querySelector(".plugin-result-track")), "Expected mapping");
    h.select(".plugin-result-track", "2"); h.input(".plugin-result-beat", "9");
    const track = h.document.querySelector<HTMLSelectElement>(".plugin-result-track")!;
    const refreshed = cloneState(h.readBootstrappedClientStateReference());
    h.setServerState(refreshed);
    h.emitServerEvent({ type: "session_state_invalidated", sessionId: s.state.activeSessionId }); await h.settle();
    assert.equal(h.document.querySelector(".artifact-card audio"), null);
    assert.equal(audio.currentTime, 12);
    assert.equal(h.document.querySelector(".plugin-result-track"), track);
    assert.equal(track.value, "2");
    assert.equal(h.document.querySelector<HTMLInputElement>(".plugin-result-beat")!.value, "9");
    h.document.querySelector<HTMLButtonElement>(".midi-import-header button")!.click();
    action(h, "Refresh artifacts"); await h.settle();
    h.click('button.artifact-open[data-artifact-key="midi:midi-a"]');
    assert.equal(h.document.querySelector(".artifact-card audio"), null);
    h.click('button.artifact-open[data-artifact-key="audio:audio-b"]');
    assert.notEqual(h.document.querySelector(".artifact-card audio"), audio);
    assert.ok(h.document.querySelector(".artifact-card audio"));
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("keyboard navigation and reopening artifacts refresh saved results while preserving playback", async () => {
  const entries = [...artifacts];
  const s = await setup(false, entries); const { h } = s;
  try {
    h.document.getElementById("artifactsShortcut")!.focus(); h.click("#artifactsShortcut"); h.click("#openArtifactsButton");
    await waitForCondition(() => h.document.querySelectorAll(".artifact-open").length === 2, "Expected keyboard-opened artifacts");
    assert.equal(h.document.activeElement?.id, "artifactsPage");
    assert.equal(h.document.getElementById("artifactsPage")!.hidden, false);
    h.click('button.artifact-open[data-artifact-key="audio:audio-b"]');
    const audio = h.document.querySelector<HTMLAudioElement>(".artifact-card audio")!; audio.currentTime = 8;
    h.click("#closeArtifactsButton");
    assert.equal(h.document.getElementById("inspectorPane")!.hidden, true);
    assert.equal(h.document.activeElement?.id, "prompt");
    assert.equal(h.document.querySelector(".chat-pane")!.hasAttribute("inert"), false);
    entries.push({ ...artifacts[0]!, ref: { kind: "midi", id: "midi-new" } });
    h.click("#artifactsShortcut"); h.click("#openArtifactsButton");
    await waitForCondition(() => h.document.querySelectorAll(".artifact-open").length === 3, "Expected newly saved artifact on reopen");
    assert.equal(h.document.querySelector(".artifact-card audio"), audio); assert.equal(audio.currentTime, 8);
    h.click('button.artifact-open[data-artifact-key="midi:midi-a"]'); assert.equal(h.document.querySelector(".artifact-card audio"), null);
    assert.equal(h.document.querySelector<HTMLInputElement>('button.artifact-open[data-artifact-key="audio:audio-b"]')!.getAttribute("aria-expanded"), "false");
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});


test("pagination releases off-page media and returns to a fresh work list", async () => {
  const entries: SessionArtifact[] = [artifacts[1]!, ...Array.from({ length: 25 }, (_, index): SessionArtifact => ({
    ...artifacts[0]!, ref: { kind: "midi", id: `midi-page-${index}` }, label: `Piano ${index}`,
  }))];
  const s = await setup(false, entries); const { h } = s;
  try {
    await s.open(); h.click('button.artifact-open[data-artifact-key="audio:audio-b"]');
    const audio = h.document.querySelector<HTMLAudioElement>('.artifact-card audio')!;
    action(h, "Next page"); await h.settle();
    assert.equal(audio.isConnected, false);
    assert.equal(h.document.querySelectorAll('.artifact-open').length, 2);
    action(h, "Previous page"); await h.settle();
    assert.equal(h.document.querySelectorAll('.artifact-open').length, 24);
    assert.equal(h.document.querySelector<HTMLInputElement>('button.artifact-open[data-artifact-key="audio:audio-b"]')!.getAttribute("aria-expanded"), "true");
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("previewing one MIDI part carries that part into import without changing exported content", async () => {
  const second = { id: "track-1-channel-2", sourceTrackIndex: 1, channel: 2, sourceTrackName: "Alternative B", noteCount: 1, durationBeats: 8 };
  const midi: SessionArtifact = { ...artifacts[0]!, midi: { ...artifacts[0]!.midi!, noteCount: 3,
    parts: [...artifacts[0]!.midi!.parts, second], notes: [...artifacts[0]!.midi!.notes, { partId: second.id, pitch: 48, startTime: 0, duration: 4 }] } };
  const s = await setup(false, [midi]); const { h } = s;
  try {
    await s.open(); h.click('button.artifact-open[data-artifact-key="midi:midi-a"]');
    h.select('.artifact-preview-part select', second.id); await h.settle();
    assert.deepEqual([...h.document.querySelectorAll('rect[data-pitch]')].map((note) => note.getAttribute('data-pitch')), ["48"]);
    action(h, "Export"); await h.settle();
    assert.deepEqual(commandCalls(h).at(-1)!.body, { kind: "export_artifact", sessionId: s.state.activeSessionId, artifact: { kind: "midi", id: "midi-a" } });
    action(h, "Import into Live"); await waitForCondition(() => Boolean(h.document.querySelector('.midi-import-part-enabled')), "Expected part mapping");
    assert.deepEqual([...h.document.querySelectorAll<HTMLInputElement>('.midi-import-part-enabled')].map((part) => part.checked), [false, true]);
    h.click('.plugin-result-apply'); await h.settle();
    assert.deepEqual(commandCalls(h).at(-1)!.body, { kind: "import_midi_artifact", sessionId: s.state.activeSessionId,
      artifactRef: "midi-a", startBeat: 0, mappings: [{ partId: second.id, createTrack: true, trackName: "Alternative B" }] });
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("all MIDI source parts remain in a named keyboard region across refresh and language changes", async () => {
  const parts = Array.from({ length: 512 }, (_, index) => ({
    id: `track-${Math.floor(index / 16)}-channel-${index % 16 + 1}`, sourceTrackIndex: Math.floor(index / 16),
    channel: index % 16 + 1, sourceTrackName: `Track ${Math.floor(index / 16) + 1}`, noteCount: 1, durationBeats: 8,
  }));
  const notes = parts.map((part) => ({ partId: part.id, pitch: 60, startTime: 0, duration: 1 }));
  const midi: SessionArtifact = { ...artifacts[0]!, midi: { durationBeats: 8, noteCount: notes.length,
    parts, notes: notes.slice(0, 256), omittedNoteCount: notes.length - 256 } };
  const s = await setup(false, [midi]); const { h } = s;
  const originalFetch = h.window.fetch;
  Object.defineProperty(h.window, "fetch", { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === "/session-artifact") return { ok: true, json: async () => ({
      sessionId: s.state.activeSessionId, artifact: { ...midi, midi: { ...midi.midi!, notes, omittedNoteCount: 0 } },
    }) };
    return originalFetch(input, init);
  } });
  try {
    await s.open(); h.click('.artifact-open');
    await waitForCondition(() => Boolean(h.document.querySelector('.artifact-card')), "Expected complete MIDI artifact");
    const summary = [...h.document.querySelectorAll('summary')].find((node) => node.textContent === "Source parts")!;
    const disclosure = summary.closest('details')!;
    const region = disclosure.querySelector<HTMLElement>('[role="region"][aria-label="Source parts"]');
    assert.ok(region, "Source parts need a named keyboard scroll region");
    assert.equal(disclosure.open, false);
    summary.click();
    assert.equal(disclosure.open, true);
    assert.equal(region.tabIndex, 0);
    region.focus(); assert.equal(h.document.activeElement, region);
    const partRows = [...region.querySelectorAll('p')];
    assert.deepEqual(partRows.map((row) => row.textContent), parts.map((part) =>
      `${part.sourceTrackIndex + 1} · ${part.sourceTrackName} · Channel ${part.channel} · ${part.noteCount} · ${part.durationBeats}`));
    const preview = h.document.querySelector<HTMLSelectElement>('.artifact-preview-part select')!;
    assert.equal(preview.options.length, parts.length + 1);
    const reads = s.readCount; action(h, "Refresh artifacts");
    await waitForCondition(() => s.readCount > reads, "Expected refreshed artifacts"); await h.settle();
    assert.equal(disclosure.querySelector('[role="region"]'), region);
    assert.equal(disclosure.open, true); assert.equal(h.document.activeElement, region);
    h.emitServerEvent({ type: 'global_settings_changed', defaultFollowUpBehavior: s.state.settings.defaultFollowUpBehavior,
      defaultFollowUpBehaviorRevision: s.state.settings.defaultFollowUpBehaviorRevision, showContextUsage: s.state.settings.showContextUsage,
      contextUsageVisibilityRevision: s.state.settings.contextUsageVisibilityRevision, uiLanguage: 'zh-CN', uiLanguageRevision: '1', commandId: 'source-parts-language' });
    await h.settle();
    assert.equal(region.getAttribute('aria-label'), "源声部"); assert.equal(summary.textContent, "源声部");
    assert.equal(disclosure.open, true); assert.equal(h.document.activeElement, region);
    assert.deepEqual([...region.querySelectorAll('p')], partRows);
    assert.match(partRows.at(-1)!.textContent!, /32 · Track 32 · 通道 16 · 1 · 8/);
    assert.equal(h.document.querySelector('.artifact-preview-part select'), preview);
    assert.ok([...h.document.querySelectorAll<HTMLButtonElement>('.artifact-card button')].some((button) => button.textContent === "导入 Live" && !button.disabled));
    assert.deepEqual(commandCalls(h), []); assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("audio artifacts export and attach the exact saved audio without starting a model request", async () => {
  const s = await setup(); const { h } = s;
  try {
    await s.open(); h.click('button.artifact-open[data-artifact-key="audio:audio-b"]');
    action(h, "Export"); await h.settle();
    assert.deepEqual(commandCalls(h).at(-1)!.body, { kind: "export_artifact", sessionId: s.state.activeSessionId, artifact: { kind: "audio", id: "audio-b" } });
    action(h, "Attach to message"); await h.settle();
    assert.deepEqual(commandCalls(h).at(-1)!.body, { kind: "attach_artifact", sessionId: s.state.activeSessionId, artifact: { kind: "audio", id: "audio-b" } });
    assert.equal(h.document.activeElement?.id, "prompt");
    assert.equal(jsonCalls(h, "/send").length, 0);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});


test("a selected MIDI part loads notes outside the overview budget and ignores a cancelled part read", async () => {
  const later = { id: "track-1-channel-2", sourceTrackIndex: 1, channel: 2, sourceTrackName: "Later phrase", noteCount: 1, durationBeats: 300 };
  const midi: SessionArtifact = { ...artifacts[0]!, midi: { ...artifacts[0]!.midi!, noteCount: 257, durationBeats: 300, omittedNoteCount: 1,
    parts: [{ ...artifacts[0]!.midi!.parts[0]!, noteCount: 256, durationBeats: 300 }, later],
    notes: Array.from({ length: 256 }, (_, index) => ({ partId: "track-0-channel-1", pitch: 60, startTime: index, duration: .5 })) } };
  const s = await setup(false, [midi]); const { h } = s;
  let release!: () => void; const gate = new Promise<void>((resolve) => { release = resolve; });
  let reads = 0; let heldSignal: AbortSignal | undefined;
  const originalFetch = h.window.fetch;
  Object.defineProperty(h.window, "fetch", { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === "/session-artifact") {
      const body = JSON.parse(String(init?.body));
      return { ok: true, json: async () => ({ sessionId: body.sessionId, artifact: { ...midi, midi: {
        ...midi.midi!, notes: [...midi.midi!.notes, { partId: later.id, pitch: 48, startTime: 280, duration: 2 }], omittedNoteCount: 0,
      } } }) };
    }
    if (new URL(String(input)).pathname === "/midi-artifact-preview") {
      const body = JSON.parse(String(init?.body)); reads++;
      if (reads > 1) { heldSignal = init?.signal ?? undefined; await gate; }
      return { ok: true, json: async () => ({ ...body, notes: [{ partId: later.id, pitch: 48, startTime: 280, duration: 2 }], omittedNoteCount: 0 }) };
    }
    return originalFetch(input, init);
  } });
  try {
    await s.open(); h.click('button.artifact-open[data-artifact-key="midi:midi-a"]');
    await waitForCondition(() => Boolean(h.document.querySelector('.artifact-preview-part select')), 'Expected complete MIDI load');
    h.select('.artifact-preview-part select', later.id); await h.settle();
    assert.deepEqual([...h.document.querySelectorAll('rect[data-pitch]')].map((note) => note.getAttribute('data-pitch')), ["48"]);
    h.select('.artifact-preview-part select', "");
    h.select('.artifact-preview-part select', later.id); await waitForCondition(() => Boolean(heldSignal), "Expected second part read");
    h.select('.artifact-preview-part select', ""); assert.equal(heldSignal!.aborted, true);
    release(); await h.settle();
    assert.equal(h.document.querySelectorAll('rect[data-pitch="60"]').length, 16);
    assert.equal(h.document.querySelector('rect[data-pitch="48"]'), null);
    assert.equal(h.document.querySelector<HTMLElement>('.midi-piano-roll')!.hidden, false);
    h.input('.artifact-midi-preview-section .piano-roll-position', '272');
    assert.ok(h.document.querySelector('rect[data-pitch="48"]'));
    h.click('.artifact-midi-preview-section .piano-roll-focus');
    assert.equal(h.document.querySelectorAll('rect[data-pitch="60"]').length, 16);
    assert.deepEqual(h.errors, []);
  } finally { release(); h.close(); }
});

function versions(): SessionArtifact[] {
  return [1, 2, 3].map((number) => ({ ...artifacts[0]!, ref: { kind: "midi", id: number === 1 ? "midi-a" : `midi-v${number}` },
    label: `Phrase ${number}`, version: { groupId: "midi-a", groupLabel: "Verse piano", number, ...(number > 1 ? { derivedFromId: "midi-a" } : {}) },
    midi: { ...artifacts[0]!.midi!, notes: [{ partId: "track-0-channel-1", pitch: 59 + number, startTime: 0, duration: 1 }], noteCount: 1 },
  }));
}

test("artifact actions confirm the exact version and keep its remaining work selected", async () => {
  const s = await setup(false, [artifacts[1]!, ...versions()]); const { h } = s;
  try {
    await s.open(); h.click('[data-artifact-key="midi:midi-a"]');
    const trigger = h.document.querySelector<HTMLButtonElement>(".artifact-menu-button")!;
    assert.equal(h.document.querySelector<HTMLSelectElement>(".artifact-version-select")!.value, "midi-v3");
    trigger.focus();
    trigger.dispatchEvent(new h.window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    assert.equal(h.document.activeElement, h.document.querySelector('[data-artifact-delete="version"]'));
    h.click('[data-artifact-delete="version"]');
    assert.equal(h.document.activeElement?.id, "appConfirmationCancel");
    assert.deepEqual(commandCalls(h), []);
    await h.cancelAppConfirmation();
    assert.equal(h.document.activeElement, trigger);
    assert.deepEqual(commandCalls(h), []);

    h.click(".artifact-menu-button"); h.click('[data-artifact-delete="version"]');
    const previous = h.document.querySelector(".artifact-card");
    await h.acceptAppConfirmation();
    await waitForCondition(() => h.document.querySelector<HTMLSelectElement>(".artifact-version-select")?.value === "midi-v2", "Expected the next available version");
    assert.equal(previous?.isConnected, false);
    assert.equal(h.document.querySelector('.artifact-version-select option[value="midi-v3"]'), null);
    assert.deepEqual(commandCalls(h).map(call => call.body), [{
      kind: "delete_artifact", sessionId: s.state.activeSessionId, artifact: { kind: "midi", id: "midi-v3" }, scope: "version",
    }]);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("whole artifact deletion anchors to the browsed version and returns to a remaining work", async () => {
  const s = await setup(false, [...versions(), artifacts[1]!], "zh-CN"); const { h } = s;
  try {
    await s.open(); h.select(".artifact-version-select", "midi-v2"); await h.settle();
    h.click(".artifact-menu-button"); h.click('[data-artifact-delete="group"]');
    assert.match(h.document.getElementById("appConfirmationMessage")!.textContent!, /所有版本.*素材库收藏.*已导入 Live/);
    await h.acceptAppConfirmation();
    await waitForCondition(() => Boolean(h.document.querySelector(".artifact-card audio")), "Expected the remaining work");
    assert.equal(h.document.querySelector('[data-artifact-key="midi:midi-a"]'), null);
    assert.equal(h.document.activeElement, h.document.querySelector(".artifact-detail"));
    assert.deepEqual(commandCalls(h).map(call => call.body), [{
      kind: "delete_artifact", sessionId: s.state.activeSessionId, artifact: { kind: "midi", id: "midi-v2" }, scope: "group",
    }]);
    h.click(".artifact-menu-button");
    assert.deepEqual([...h.document.querySelectorAll(".artifact-action-menu button:not([hidden])")].map(item => item.textContent), ["删除产物"]);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("changing the browsed version cancels deletion and failed commands retain the artifact", async () => {
  const s = await setup(false, versions()); const { h } = s;
  try {
    await s.open();
    h.click(".artifact-menu-button"); h.click('[data-artifact-delete="version"]');
    h.select(".artifact-version-select", "midi-v2"); await h.settle();
    assert.equal(h.document.querySelector<HTMLElement>("#appConfirmation")!.hidden, true);
    h.click("#appConfirmationAccept");
    assert.deepEqual(commandCalls(h), []);
    s.failDelete("The tool is in use.");
    h.click(".artifact-menu-button"); h.click('[data-artifact-delete="version"]');
    await h.acceptAppConfirmation(); await h.settle();
    const status = h.document.querySelector<HTMLElement>(".artifact-version-status")!;
    assert.equal(status.hidden, false); assert.equal(status.textContent, "The tool is in use.");
    assert.equal(h.document.querySelector<HTMLSelectElement>(".artifact-version-select")!.value, "midi-v2");
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("deleting the last artifact on a page returns to the previous page", async () => {
  const entries: SessionArtifact[] = Array.from({ length: 25 }, (_, index) => ({
    ...artifacts[0]!, ref: { kind: "midi", id: `midi-delete-${index}` }, label: `MIDI ${index}`,
  }));
  const s = await setup(false, entries); const { h } = s;
  try {
    await s.open(); action(h, "Next page");
    await waitForCondition(() => Boolean(h.document.querySelector('[data-artifact-key="midi:midi-delete-24"]')), "Expected the last page");
    h.click(".artifact-menu-button"); h.click('[data-artifact-delete="group"]');
    await h.acceptAppConfirmation();
    await waitForCondition(() => h.document.querySelectorAll(".artifact-open").length === 24, "Expected the previous page");
    assert.equal(h.document.querySelector('[data-artifact-key="midi:midi-delete-24"]'), null);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("one work switches exact versions, keeps the chosen version on refresh and routes all actions to it", async () => {
  const s = await setup(false, versions()); const { h } = s;
  try {
    await s.open(); h.click('.artifact-open');
    assert.equal(h.document.querySelector('.artifact-work-name')!.textContent, "Verse piano");
    assert.equal(h.document.querySelector<HTMLSelectElement>('.artifact-version-select')!.value, "midi-v3");
    assert.equal(h.document.querySelectorAll('.artifact-version-select option').length, 3);
    assert.match(h.document.querySelector('.artifact-version-source')!.textContent!, /v3.*v1/);
    h.select('.artifact-version-select', 'midi-v2'); await h.settle();
    assert.deepEqual([...h.document.querySelectorAll('rect[data-pitch]')].map((note) => note.getAttribute('data-pitch')), ['61']);
    action(h, 'Refresh artifacts'); await h.settle();
    assert.equal(h.document.querySelector<HTMLSelectElement>('.artifact-version-select')!.value, 'midi-v2');
    action(h, 'Export'); await h.settle();
    assert.equal((commandCalls(h).at(-1)!.body as { artifact: { id: string } }).artifact.id, 'midi-v2');
    action(h, 'Import into Live'); await waitForCondition(() => !!h.document.querySelector('.plugin-result-track'), 'Expected selected version import');
    h.click('.plugin-result-apply'); await h.settle();
    assert.equal((commandCalls(h).at(-1)!.body as { artifactRef: string }).artifactRef, 'midi-v2');
    assert.equal(jsonCalls(h, '/send').length, 0);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

for (const next of ['latest', 'session'] as const) test(`a cancelled version read cannot replace the ${next} view`, async () => {
  const s = await setup(false, versions()); const { h } = s;
  const originalFetch = h.window.fetch;
  let release!: () => void; const gate = new Promise<void>((resolve) => { release = resolve; });
  let signal: AbortSignal | undefined;
  Object.defineProperty(h.window, 'fetch', { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === '/session-artifact' && JSON.parse(String(init?.body)).artifact.id === 'midi-a') {
      signal = init?.signal ?? undefined; await gate;
    }
    return originalFetch(input, init);
  } });
  try {
    await s.open(); h.click('.artifact-open'); h.select('.artifact-version-select', 'midi-a');
    await waitForCondition(() => Boolean(signal), 'Expected pending version read');
    if (next === 'latest') h.select('.artifact-version-select', 'midi-v3');
    else { h.click('.session-entry[data-session-id="session-2"] .session-row'); await h.settle(); }
    assert.equal(signal!.aborted, true); release(); await h.settle();
    if (next === 'latest') {
      assert.equal(h.document.querySelector<HTMLSelectElement>('.artifact-version-select')!.value, 'midi-v3');
      action(h, 'Export'); await h.settle();
      assert.equal((commandCalls(h).at(-1)!.body as { artifact: { id: string } }).artifact.id, 'midi-v3');
    } else assert.equal(h.document.querySelector('.artifact-card'), null);
    assert.deepEqual(h.errors, []);
  } finally { release(); h.close(); }
});

function diffFixture(sessionId: string): MidiArtifactDiff {
  const before = { pitch: 60, startTime: 0, duration: 1, velocity: 96 };
  const after = { ...before, pitch: 62 };
  const part = { id: 'track-0-channel-1', label: 'Piano', channel: 1 };
  return { sessionId, artifactRef: 'midi-v3', baseArtifactRef: 'midi-a', baseVersion: 1, version: 3,
    beforeDurationBeats: 8, afterDurationBeats: 12, added: 0, removed: 0, modified: 1, unchanged: 0,
    parts: [{ before: part, after: part, added: 0, removed: 0, modified: 1, unchanged: 0, transposeSemitones: 2,
      properties: { pitch: 1, startTime: 0, duration: 0, velocity: 0 },
      changes: [{ kind: 'modified', before, after }] }] };
}

test("version differences use the actual parent, display note changes and perform no write or send", async () => {
  const s = await setup(false, versions()); const { h } = s;
  const requests: unknown[] = [];
  const originalFetch = h.window.fetch;
  Object.defineProperty(h.window, 'fetch', { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === '/midi-artifact-diff') {
      requests.push(JSON.parse(String(init?.body)));
      return { ok: true, json: async () => diffFixture(s.state.activeSessionId!) };
    }
    return originalFetch(input, init);
  } });
  try {
    await s.open(); h.click('.artifact-open');
    assert.equal(requests.length, 0);
    h.click('.artifact-diff > summary'); await h.settle();
    assert.deepEqual(requests, [{ sessionId: s.state.activeSessionId, artifactRef: 'midi-v3', baseArtifactRef: 'midi-a' }]);
    assert.equal(h.document.querySelector('.artifact-diff > summary')!.textContent, 'Version comparison');
    assert.match(h.document.querySelector('.artifact-diff-overview')!.textContent!, /Up 2 semitones/);
    assert.match(h.document.querySelector('.artifact-diff-content')!.textContent!, /8 → 12/);
    const before = h.document.querySelector('.artifact-diff-chart .piano-roll-note.before')!;
    const after = h.document.querySelector('.artifact-diff-chart .piano-roll-note.after')!;
    assert.equal(before.getAttribute('data-pitch'), '60'); assert.equal(after.getAttribute('data-pitch'), '62');
    assert.equal(before.getAttribute('x'), after.getAttribute('x'));
    assert.equal(before.getAttribute('width'), after.getAttribute('width'));
    assert.match(after.textContent!, /Before: C3.*After: D3/s);
    assert.equal(h.document.querySelector<HTMLElement>('.artifact-midi-preview-section')!.hidden, true);
    h.click('.artifact-diff > summary'); await h.settle();
    assert.equal(h.document.querySelector<HTMLElement>('.artifact-midi-preview-section')!.hidden, false);
    assert.equal(commandCalls(h).length, 0); assert.equal(jsonCalls(h, '/send').length, 0);
    assert.equal(h.document.querySelector('#timeline .candidate'), null);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("switching versions aborts stale differences and never presents them under the next version", async () => {
  const s = await setup(false, versions()); const { h } = s;
  let release!: () => void; const gate = new Promise<void>((resolve) => { release = resolve; });
  let signal: AbortSignal | undefined;
  const originalFetch = h.window.fetch;
  Object.defineProperty(h.window, 'fetch', { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === '/midi-artifact-diff') {
      signal = init?.signal ?? undefined; await gate;
      return { ok: true, json: async () => diffFixture(s.state.activeSessionId!) };
    }
    return originalFetch(input, init);
  } });
  try {
    await s.open(); h.click('.artifact-open'); h.click('.artifact-diff > summary');
    await waitForCondition(() => !!signal, 'Expected difference read');
    h.select('.artifact-version-select', 'midi-a'); await h.settle();
    assert.equal(signal!.aborted, true); release(); await h.settle();
    assert.equal(h.document.querySelector('.artifact-diff-chart'), null);
    assert.equal(h.document.querySelector<HTMLDetailsElement>('.artifact-diff')!.open, false);
    assert.equal(h.document.querySelector<HTMLSelectElement>('.artifact-version-select')!.value, 'midi-a');
    assert.equal(commandCalls(h).length, 0); assert.deepEqual(h.errors, []);
  } finally { release(); h.close(); }
});

test("historical preference and source events stay readable without becoming chat messages", async () => {
  const state = stateFixture(); state.openSettingsOnLoad = false;
  state.events = ['prefer', 'continue'].map((action, index) => ({ id: `selection-${index}`, createdAt: '2026-10-03T00:00:00Z',
    kind: 'candidate' as const, content: 'Internal selection record', candidateSelection: { action: action as 'prefer' | 'continue', candidate: { kind: 'midi' as const, id: 'midi-a' } } }));
  const h = await createDialogHarness(state);
  try {
    assert.equal(h.readBootstrappedClientStateReference().events.length, 2);
    assert.doesNotMatch(h.document.querySelector('#timeline')!.textContent!, /Internal selection|Artifact selection/);
    assert.ok(h.document.querySelector('#timeline .empty'));
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

for (const media of ['midi', 'audio'] as const) test(`${media} primary is work-scoped, persists through reopening and never overrides an explicit version`, async () => {
  const entries: SessionArtifact[] = media === 'midi' ? versions() : [1, 2, 3].map((number) => ({ ...artifacts[1]!,
    ref: { kind: 'audio', id: `audio-v${number}` }, label: `Mix ${number}`, version: { groupId: 'audio-v1', groupLabel: 'Arrangement', number,
      ...(number > 1 ? { derivedFromId: 'audio-v1' } : {}) } }));
  const other: SessionArtifact = { ...entries[0]!, ref: { kind: media, id: `${media}-other` }, label: 'Other work',
    version: { groupId: `${media}-other`, groupLabel: 'Other work', number: 1 } };
  const s = await setup(false, [...entries, other]); const { h } = s;
  const ids = entries.map((entry) => entry.ref.id);
  try {
    await s.open(); h.click('.artifact-open');
    h.select('.artifact-version-select', ids[0]!); await h.settle();
    action(h, 'Set as default'); await h.settle();
    assert.deepEqual(commandCalls(h).at(-1)!.body, { kind: 'select_artifact', sessionId: s.state.activeSessionId,
      selection: { action: 'primary', group: { kind: media, id: ids[0] }, candidate: { kind: media, id: ids[0] } } });
    assert.match(h.document.querySelector<HTMLSelectElement>('.artifact-version-select')!.selectedOptions[0]!.textContent!, /Default/);
    h.select('.artifact-version-select', ids[1]!); await h.settle();
    action(h, 'Refresh artifacts'); await h.settle();
    assert.equal(h.document.querySelector<HTMLSelectElement>('.artifact-version-select')!.value, ids[1]);
    action(h, media === 'midi' ? 'Export' : 'Export'); await h.settle();
    assert.equal((commandCalls(h).at(-1)!.body as { artifact: { id: string } }).artifact.id, ids[1]);
    h.click('.artifact-open');
    assert.equal(h.document.querySelector<HTMLSelectElement>('.artifact-version-select')!.value, ids[1], 'selecting the same work preserves its explicit browsed version');
    h.click(`[data-artifact-key="${media}:${other.ref.id}"]`); h.click(`[data-artifact-key="${media}:${ids[0]}"]`);
    assert.equal(h.document.querySelector<HTMLSelectElement>('.artifact-version-select')!.value, ids[0], 're-entering a closed work uses its saved default');
    action(h, 'Follow latest'); await h.settle();
    assert.deepEqual((commandCalls(h).at(-1)!.body as { selection: ArtifactSelection }).selection,
      { action: 'primary', group: { kind: media, id: ids[0] }, candidate: null });
    assert.equal(h.document.querySelector<HTMLSelectElement>('.artifact-version-select')!.value, ids[0], 'clearing the default preserves the browsed version');
    assert.equal(h.document.querySelector('.artifact-primary')!.textContent, 'Set as default');
    h.click(`[data-artifact-key="${media}:${other.ref.id}"]`); h.click(`[data-artifact-key="${media}:${ids[0]}"]`);
    assert.equal(h.document.querySelector<HTMLSelectElement>('.artifact-version-select')!.value, ids[2], 'without an explicit default, re-entry uses the latest version');
    assert.equal(h.document.querySelector('#timeline .candidate'), null);
    assert.equal(jsonCalls(h, '/send').length, 0); assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("changing the MIDI comparison baseline cancels its previous read and accepts a same-work sibling", async () => {
  const s = await setup(false, versions()); const { h } = s;
  let release!: () => void; const gate = new Promise<void>((resolve) => { release = resolve; });
  let signal: AbortSignal | undefined;
  const requested: string[] = [];
  const originalFetch = h.window.fetch;
  Object.defineProperty(h.window, 'fetch', { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === '/midi-artifact-diff') {
      const body = JSON.parse(String(init?.body)); requested.push(body.baseArtifactRef);
      if (body.baseArtifactRef === 'midi-a') { signal = init?.signal ?? undefined; await gate; }
      return { ok: true, json: async () => ({ ...diffFixture(s.state.activeSessionId!), baseArtifactRef: body.baseArtifactRef,
        baseVersion: body.baseArtifactRef === 'midi-a' ? 1 : 2 }) };
    }
    return originalFetch(input, init);
  } });
  try {
    await s.open(); h.click('.artifact-open'); h.click('.artifact-diff > summary');
    await waitForCondition(() => !!signal, 'Expected pending parent comparison');
    h.select('.artifact-diff-baseline select', 'midi-v2'); await h.settle();
    assert.equal(signal!.aborted, true); release(); await h.settle();
    assert.deepEqual(requested, ['midi-a', 'midi-v2']);
    assert.equal(commandCalls(h).length, 0); assert.deepEqual(h.errors, []);
  } finally { release(); h.close(); }
});

test("a parentless MIDI version retains the selected comparison after its only sibling disappears", async () => {
  const entries = versions().slice(0, 1);
  const s = await setup(false, entries); const { h } = s;
  try {
    await s.open(); h.click('.artifact-open');
    assert.equal(h.document.querySelector('.artifact-diff'), null);
    entries.push(versions()[1]!);
    action(h, 'Refresh artifacts'); await h.settle();
    assert.equal(h.document.querySelector<HTMLSelectElement>('.artifact-version-select')!.value, 'midi-a');
    assert.equal(h.document.querySelectorAll('.artifact-version-select option').length, 2);
    assert.deepEqual([...h.document.querySelectorAll<HTMLOptionElement>('.artifact-diff-baseline option')].map((option) => option.value), ['midi-v2']);
    const baseline = h.document.querySelector<HTMLSelectElement>('.artifact-diff-baseline select')!;
    entries.pop(); action(h, 'Refresh artifacts'); await h.settle();
    assert.equal(h.document.querySelector('.artifact-diff-baseline select'), baseline);
    assert.equal(baseline.value, 'midi-v2'); assert.equal(baseline.selectedOptions[0]!.disabled, true);
    assert.equal(h.document.querySelector<HTMLSelectElement>('.artifact-version-select')!.value, 'midi-a');
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("new comparison baselines preserve expanded state and a pending unchanged comparison", async () => {
  const entries = versions();
  const s = await setup(false, entries); const { h } = s;
  let release!: () => void; const gate = new Promise<void>((resolve) => { release = resolve; });
  let signal: AbortSignal | undefined;
  const requests: string[] = [];
  const originalFetch = h.window.fetch;
  Object.defineProperty(h.window, 'fetch', { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === '/midi-artifact-diff') {
      const body = JSON.parse(String(init?.body)); requests.push(body.baseArtifactRef);
      if (body.baseArtifactRef === 'midi-v2') { signal = init?.signal ?? undefined; await gate; }
      return { ok: true, json: async () => ({ ...diffFixture(s.state.activeSessionId!), baseArtifactRef: body.baseArtifactRef,
        baseVersion: body.baseArtifactRef === 'midi-v2' ? 2 : 1 }) };
    }
    return originalFetch(input, init);
  } });
  try {
    await s.open(); h.click('.artifact-open'); h.click('.artifact-diff > summary'); await h.settle();
    h.select('.artifact-diff-baseline select', 'midi-v2');
    await waitForCondition(() => Boolean(signal), 'Expected pending sibling comparison');
    const detail = h.document.querySelector<HTMLDetailsElement>('.artifact-diff')!;
    entries.push({ ...entries[2]!, ref: { kind: 'midi', id: 'midi-v4' }, label: 'Phrase 4',
      version: { ...entries[2]!.version!, number: 4 } });
    action(h, 'Refresh artifacts'); await h.settle();
    assert.equal(h.document.querySelector('.artifact-diff'), detail); assert.equal(detail.open, true);
    assert.equal(h.document.querySelector<HTMLSelectElement>('.artifact-version-select')!.value, 'midi-v3');
    assert.equal(h.document.querySelector<HTMLSelectElement>('.artifact-diff-baseline select')!.value, 'midi-v2');
    assert.deepEqual([...h.document.querySelectorAll<HTMLOptionElement>('.artifact-diff-baseline option')].map((option) => option.value), ['midi-a', 'midi-v2', 'midi-v4']);
    assert.equal(signal!.aborted, false); assert.deepEqual(requests, ['midi-a', 'midi-v2']);
    release(); await h.settle();
    const loaded = h.document.querySelector('.artifact-diff-content')!.textContent;
    action(h, 'Refresh artifacts'); await h.settle();
    assert.equal(h.document.querySelector('.artifact-diff-content')!.textContent, loaded);
    assert.deepEqual(requests, ['midi-a', 'midi-v2']); assert.deepEqual(h.errors, []);
  } finally { release(); h.close(); }
});

test("an unavailable selected sibling aborts its comparison until another baseline is chosen", async () => {
  const entries = versions();
  const s = await setup(false, entries); const { h } = s;
  let release!: () => void; const gate = new Promise<void>((resolve) => { release = resolve; });
  let signal: AbortSignal | undefined;
  const requests: string[] = [];
  const originalFetch = h.window.fetch;
  Object.defineProperty(h.window, 'fetch', { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === '/midi-artifact-diff') {
      const body = JSON.parse(String(init?.body)); requests.push(body.baseArtifactRef);
      if (body.baseArtifactRef === 'midi-v2') { signal = init?.signal ?? undefined; await gate; }
      return { ok: true, json: async () => ({ ...diffFixture(s.state.activeSessionId!), baseArtifactRef: body.baseArtifactRef,
        baseVersion: body.baseArtifactRef === 'midi-v2' ? 2 : 1 }) };
    }
    return originalFetch(input, init);
  } });
  try {
    await s.open(); h.click('.artifact-open'); h.click('.artifact-diff > summary'); await h.settle();
    h.select('.artifact-diff-baseline select', 'midi-v2');
    await waitForCondition(() => Boolean(signal), 'Expected pending sibling comparison');
    entries.splice(1, 1); action(h, 'Refresh artifacts'); await h.settle();
    assert.equal(signal!.aborted, true);
    const baseline = h.document.querySelector<HTMLSelectElement>('.artifact-diff-baseline select')!;
    assert.equal(baseline.value, 'midi-v2'); assert.equal(baseline.selectedOptions[0]!.disabled, true);
    assert.equal(baseline.selectedOptions[0]!.textContent, 'v2 · unavailable');
    assert.deepEqual(requests, ['midi-a', 'midi-v2']);
    h.select('.artifact-diff-baseline select', 'midi-a'); await h.settle();
    assert.deepEqual(requests, ['midi-a', 'midi-v2', 'midi-a']);
    release(); await h.settle();
    assert.deepEqual(h.errors, []);
  } finally { release(); h.close(); }
});

test("a deleted MIDI parent remains visible and the surviving sibling requires explicit selection", async () => {
  const entries = versions();
  const s = await setup(false, entries); const { h } = s;
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  let sourceRead: AbortSignal | undefined;
  const requested: string[] = [];
  const originalFetch = h.window.fetch;
  Object.defineProperty(h.window, "fetch", { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname !== "/midi-artifact-diff") return originalFetch(input, init);
    const { baseArtifactRef } = JSON.parse(String(init?.body));
    requested.push(baseArtifactRef);
    if (baseArtifactRef === "midi-a") { sourceRead ??= init?.signal ?? undefined; await gate; }
    return { ok: true, json: async () => ({ ...diffFixture(s.state.activeSessionId!), baseArtifactRef, baseVersion: baseArtifactRef === "midi-a" ? 1 : 2 }) };
  } });
  const deletedArtifacts: SessionArtifact["ref"][] = [];
  const deleteInPeer = () => {
    deletedArtifacts.push(entries.shift()!.ref);
    h.setServerState({ ...s.state, deletedArtifacts });
    h.emitServerEvent({ type: "session_state_invalidated", sessionId: s.state.activeSessionId });
  };
  try {
    await s.open();
    h.click(".artifact-diff > summary");
    await waitForCondition(() => Boolean(sourceRead), "Expected the original comparison");
    const comparison = h.document.querySelector<HTMLDetailsElement>(".artifact-diff")!;
    deleteInPeer();
    await waitForCondition(() => sourceRead?.aborted === true, "Expected deleted parent read cancellation");
    const baseline = comparison.querySelector<HTMLSelectElement>(".artifact-diff-baseline select")!;
    assert.equal(comparison.open, true); assert.equal(baseline.value, "midi-a");
    assert.equal(baseline.selectedOptions[0]!.textContent, "v1 · unavailable");
    assert.deepEqual(requested, ["midi-a"]);
    h.select(".artifact-diff-baseline select", "midi-v2");
    await waitForCondition(() => requested.includes("midi-v2"), "Expected the selected sibling comparison");
    release(); deleteInPeer();
    await waitForCondition(() => baseline.disabled, "Expected unavailable comparison choices");
    assert.equal(baseline.value, "midi-v2"); assert.equal(baseline.selectedOptions[0]!.textContent, "v2 · unavailable");
    assert.equal(comparison.querySelector(".artifact-diff-chart"), null);
    h.click(".artifact-diff > summary"); await h.settle();
    assert.equal(h.document.querySelector<HTMLElement>(".artifact-midi-preview-section")!.hidden, false);
    assert.deepEqual(requested, ["midi-a", "midi-v2"]);
    assert.deepEqual(h.errors, []);
  } finally { release(); h.close(); }
});

for (const media of ['midi', 'audio'] as const) test(`${media} primary waits for the exact selected version to finish loading`, async () => {
  const entries: SessionArtifact[] = media === 'midi' ? versions() : [1, 2, 3].map((number) => ({ ...artifacts[1]!,
    ref: { kind: 'audio', id: `audio-v${number}` }, version: { groupId: 'audio-v1', groupLabel: 'Arrangement', number,
      ...(number > 1 ? { derivedFromId: 'audio-v1' } : {}) } }));
  entries[2]!.primary = entries[2]!.ref;
  const s = await setup(false, entries); const { h } = s;
  const selected = entries[0]!.ref.id;
  let release!: () => void; const gate = new Promise<void>((resolve) => { release = resolve; });
  let loading = false;
  const originalFetch = h.window.fetch;
  Object.defineProperty(h.window, 'fetch', { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === '/session-artifact') { loading = true; await gate; }
    return originalFetch(input, init);
  } });
  try {
    await s.open(); h.click('.artifact-open');
    assert.equal(h.document.querySelector('.artifact-primary')!.textContent, 'Follow latest');
    h.select('.artifact-version-select', selected);
    await waitForCondition(() => loading, 'Expected pending version read');
    h.emitServerEvent({ type: 'session_state_invalidated', sessionId: s.state.activeSessionId }); await h.settle();
    assert.equal(h.document.querySelector<HTMLButtonElement>('.artifact-primary')!.disabled, true);
    assert.equal(h.document.querySelector('.artifact-primary')!.textContent, 'Set as default');
    h.click('.artifact-primary'); await h.settle(); assert.deepEqual(commandCalls(h), []);
    release(); await h.settle();
    assert.equal(h.document.querySelector<HTMLButtonElement>('.artifact-primary')!.disabled, false);
    h.click('.artifact-primary'); await h.settle();
    assert.deepEqual((commandCalls(h).at(-1)!.body as { selection: ArtifactSelection }).selection,
      { action: 'primary', group: { kind: media, id: selected }, candidate: { kind: media, id: selected } });
    assert.deepEqual(h.errors, []);
  } finally { release(); h.close(); }
});


test("audio siblings describe their stored alternative version without implying a parent", async () => {
  const entries: SessionArtifact[] = [1, 2].map((number) => ({ ...artifacts[1]!,
    ref: { kind: "audio", id: `audio-v${number}` },
    version: { groupId: "audio-v1", groupLabel: "Arrangement", number } }));
  const s = await setup(false, entries); const { h } = s;
  try {
    await s.open(); h.click(".artifact-open");
    assert.equal(h.document.querySelector(".artifact-version-source")!.textContent, "v2 · alternative");
    assert.equal(h.document.querySelector(".artifact-diff"), null);
    h.select(".artifact-version-select", "audio-v1"); await h.settle();
    assert.equal(h.document.querySelector(".artifact-version-source")!.textContent, "v1 · original");
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});


test("Chinese artifact sources preserve authored names and exact artifact actions", async () => {
  const entries = [{ ...artifacts[0]!, label: "Primary", sourceLabel: "Live MIDI source" },
    { ...artifacts[1]!, label: "Source", sourceLabel: "Plugin-generated audio" }];
  const s = await setup(false, entries, "zh-CN"); const { h } = s;
  try {
    await s.open(); h.click('button.artifact-open[data-artifact-key="midi:midi-a"]');
    assert.equal(h.document.querySelector('#artifact-preview-midi-midi-a .artifact-provenance > p')!.textContent, "Live MIDI 来源");
    h.click('button.artifact-open[data-artifact-key="audio:audio-b"]');
    assert.equal(h.document.querySelector('#artifact-preview-audio-audio-b .artifact-provenance > p')!.textContent, "插件生成的音频");
    assert.deepEqual([...h.document.querySelectorAll('.artifact-work-name')].map((node) => node.textContent), ["Primary", "Source"]);
    action(h, "导出"); await h.settle();
    assert.deepEqual(commandCalls(h).at(-1)!.body, { kind: "export_artifact", sessionId: s.state.activeSessionId, artifact: { kind: "audio", id: "audio-b" } });
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("changing language refreshes retained artifact, difference and import views without resetting choices", async () => {
  const s = await setup(false, [...versions(), artifacts[1]!]); const { h } = s;
  const originalFetch = h.window.fetch;
  Object.defineProperty(h.window, "fetch", { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === "/midi-artifact-diff") {
      const body = JSON.parse(String(init?.body));
      return { ok: true, json: async () => ({ ...diffFixture(s.state.activeSessionId!), artifactRef: body.artifactRef, baseArtifactRef: body.baseArtifactRef }) };
    }
    return originalFetch(input, init);
  } });
  try {
    await s.open(); h.click('button.artifact-open[data-artifact-key="midi:midi-a"]');
    h.select('.artifact-version-select', 'midi-v2'); await h.settle();
    h.click('.artifact-diff > summary');
    await waitForCondition(() => Boolean(h.document.querySelector('.artifact-diff-overview')), "Expected loaded difference");
    const version = h.document.querySelector<HTMLSelectElement>('.artifact-version-select')!;
    const baseline = h.document.querySelector<HTMLSelectElement>('.artifact-diff-baseline select')!;
    action(h, 'Import into Live'); await waitForCondition(() => Boolean(h.document.querySelector('.plugin-result-track')), 'Expected import');
    h.select('.plugin-result-track', '2'); h.input('.plugin-result-beat', '9');
    const track = h.document.querySelector<HTMLSelectElement>('.plugin-result-track')!;
    h.emitServerEvent({ type: 'global_settings_changed', defaultFollowUpBehavior: s.state.settings.defaultFollowUpBehavior,
      defaultFollowUpBehaviorRevision: s.state.settings.defaultFollowUpBehaviorRevision, showContextUsage: s.state.settings.showContextUsage,
      contextUsageVisibilityRevision: s.state.settings.contextUsageVisibilityRevision, uiLanguage: 'zh-CN', uiLanguageRevision: '1', commandId: 'peer-language' });
    await h.settle();
    assert.equal(h.document.querySelector('.artifact-primary')!.textContent, '设为默认');
    assert.equal(h.document.querySelector('.artifact-diff-baseline span')!.textContent, '比较基准');
    assert.match(h.document.querySelector('.artifact-diff-overview')!.textContent!, /升高 2 个半音/);
    assert.match(h.document.querySelector('.artifact-diff-chart .after title')!.textContent!, /修改前：C3 · 第 1 拍/s);
    assert.equal(h.document.querySelector('#midi-import-heading')!.textContent, '将 MIDI 添加到 Live');
    assert.match(h.document.querySelector('.plugin-result-preview')!.textContent!, /Piano.*第 9 拍起，共 8 拍/);
    assert.equal(h.document.querySelector('.artifact-version-select'), version); assert.equal(version.value, 'midi-v2');
    assert.equal(h.document.querySelector('.artifact-diff-baseline select'), baseline); assert.equal(baseline.value, 'midi-a');
    assert.equal(h.document.querySelector('.plugin-result-track'), track); assert.equal(track.value, '2');
    h.emitServerEvent({ type: 'global_settings_changed', defaultFollowUpBehavior: s.state.settings.defaultFollowUpBehavior,
      defaultFollowUpBehaviorRevision: s.state.settings.defaultFollowUpBehaviorRevision, showContextUsage: s.state.settings.showContextUsage,
      contextUsageVisibilityRevision: s.state.settings.contextUsageVisibilityRevision, uiLanguage: 'en', uiLanguageRevision: '2', commandId: 'peer-language-en' });
    await h.settle();
    assert.equal(h.document.querySelector('#midi-import-heading')!.textContent, 'Add MIDI to Live');
    assert.match(h.document.querySelector('.artifact-diff-overview')!.textContent!, /Up 2 semitones/);
    assert.equal(h.document.querySelector('.plugin-result-track'), track); assert.equal(track.value, '2');
    assert.equal(commandCalls(h).length, 0); assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});


test("difference part selection shows only that part on a shared beat scale without another request", async () => {
  const s = await setup(false, versions()); const { h } = s;
  const result = diffFixture(s.state.activeSessionId!);
  result.modified = 2;
  result.parts.push({ ...result.parts[0]!, before: { id: 'track-1-channel-2', label: 'Bass F', channel: 2 },
    after: { id: 'track-1-channel-2', label: 'Bass G', channel: 2 },
    changes: [{ kind: 'modified', before: { pitch: 36, startTime: 4, duration: 2, velocity: 90 },
      after: { pitch: 38, startTime: 4, duration: 2, velocity: 90 } }] });
  let reads = 0; const originalFetch = h.window.fetch;
  Object.defineProperty(h.window, 'fetch', { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === '/midi-artifact-diff') { reads++; return { ok: true, json: async () => result }; }
    return originalFetch(input, init);
  } });
  try {
    await s.open(); h.click('.artifact-open'); h.click('.artifact-diff > summary'); await h.settle();
    h.select('.artifact-diff-part-select', '1');
    const notes = [...h.document.querySelectorAll('.artifact-diff-chart .piano-roll-note')];
    assert.deepEqual(notes.map((node) => node.getAttribute('data-pitch')), ['36', '38']);
    assert.equal(Number(notes[0]!.getAttribute('x')), 4 / 12 * 640);
    assert.equal(notes[0]!.getAttribute('x'), notes[1]!.getAttribute('x'));
    h.select('.artifact-diff-part-select', '0');
    assert.deepEqual([...h.document.querySelectorAll('.artifact-diff-chart .piano-roll-note')].map((node) => node.getAttribute('data-pitch')), ['60', '62']);
    assert.equal(reads, 1); assert.deepEqual(commandCalls(h), []); assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});


test("long and short MIDI versions share zoom and pan while refresh and language changes retain the viewport", async () => {
  const s = await setup(false, versions()); const { h } = s;
  const result = diffFixture(s.state.activeSessionId!);
  result.beforeDurationBeats = 4; result.afterDurationBeats = 128;
  const part = result.parts[0]!;
  delete part.transposeSemitones;
  part.changes = [{ kind: 'modified', before: { pitch: 60, startTime: 0, duration: 4, velocity: 96 },
    after: { pitch: 62, startTime: 0, duration: 4, velocity: 96 } },
    { kind: 'added', after: { pitch: 72, startTime: 120, duration: 8, velocity: 96 } }];
  result.added = part.added = 1;
  let reads = 0; const originalFetch = h.window.fetch;
  Object.defineProperty(h.window, 'fetch', { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === '/midi-artifact-diff') { reads++; return { ok: true, json: async () => result }; }
    return originalFetch(input, init);
  } });
  try {
    await s.open(); h.click('.artifact-open'); h.click('.artifact-diff > summary'); await h.settle();
    const prefix = '.artifact-diff-chart ';
    const position = h.document.querySelector<HTMLInputElement>(prefix + '.piano-roll-position')!;
    const notes = () => [...h.document.querySelectorAll(prefix + 'rect[data-pitch]')];
    assert.equal(position.value, '0'); assert.equal(position.max, '112');
    assert.deepEqual(notes().map((node) => node.getAttribute('data-pitch')), ['60', '62']);
    assert.deepEqual(notes().map((node) => node.getAttribute('width')), ['160', '160']);
    h.click(prefix + '.piano-roll-zoom-in');
    assert.deepEqual(notes().map((node) => node.getAttribute('width')), ['320', '320']);
    position.dispatchEvent(new h.window.KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    assert.equal(position.value, '120');
    assert.deepEqual(notes().map((node) => node.getAttribute('data-pitch')), ['72']);
    assert.equal(notes()[0]!.getAttribute('x'), '0'); assert.equal(notes()[0]!.getAttribute('width'), '640');
    const figure = h.document.querySelector(prefix + 'figure')!;
    const vertical = new h.window.WheelEvent('wheel', { deltaY: 40, bubbles: true, cancelable: true });
    figure.dispatchEvent(vertical); assert.equal(vertical.defaultPrevented, false); assert.equal(position.value, '120');
    const horizontal = new h.window.WheelEvent('wheel', { deltaX: -320, bubbles: true, cancelable: true });
    figure.dispatchEvent(horizontal); assert.equal(horizontal.defaultPrevented, true); assert.equal(position.value, '116');
    action(h, 'Refresh artifacts'); await h.settle();
    assert.equal(h.document.querySelector(prefix + '.piano-roll-position'), position); assert.equal(position.value, '116');
    h.emitServerEvent({ type: 'global_settings_changed', defaultFollowUpBehavior: s.state.settings.defaultFollowUpBehavior,
      defaultFollowUpBehaviorRevision: s.state.settings.defaultFollowUpBehaviorRevision, showContextUsage: s.state.settings.showContextUsage,
      contextUsageVisibilityRevision: s.state.settings.contextUsageVisibilityRevision, uiLanguage: 'zh-CN', uiLanguageRevision: '1', commandId: 'piano-language' });
    await h.settle();
    assert.equal(position.value, '116'); assert.equal(position.getAttribute('aria-valuetext'), '第 117–125 拍');
    assert.equal(h.document.querySelector(prefix + '.piano-roll-full')!.textContent, '查看全曲');
    h.click(prefix + '.piano-roll-full');
    assert.equal(position.hidden, true);
    assert.deepEqual(notes().map((node) => node.getAttribute('data-pitch')), ['60', '62', '72']);
    assert.equal(notes()[0]!.getAttribute('width'), '20');
    h.click(prefix + '.piano-roll-focus');
    assert.equal(position.hidden, false); assert.equal(position.value, '0'); assert.equal(position.max, '112');
    assert.equal(reads, 1); assert.deepEqual(commandCalls(h), []); assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("late changes are focused automatically and notes crossing a viewport edge are clipped on the same beat scale", async () => {
  const s = await setup(false, versions()); const { h } = s;
  const result = diffFixture(s.state.activeSessionId!);
  result.beforeDurationBeats = 512; result.afterDurationBeats = 128;
  const part = result.parts[0]!; delete part.transposeSemitones;
  part.properties = { pitch: 0, startTime: 0, duration: 1, velocity: 0 };
  part.changes = [{ kind: 'modified', before: { pitch: 60, startTime: 120, duration: 80, velocity: 96 },
    after: { pitch: 60, startTime: 120, duration: 4, velocity: 96 } }];
  const originalFetch = h.window.fetch;
  Object.defineProperty(h.window, 'fetch', { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === '/midi-artifact-diff') return { ok: true, json: async () => result };
    return originalFetch(input, init);
  } });
  try {
    await s.open(); h.click('.artifact-open'); h.click('.artifact-diff > summary'); await h.settle();
    const prefix = '.artifact-diff-chart ';
    const position = h.document.querySelector<HTMLInputElement>(prefix + '.piano-roll-position')!;
    assert.equal(position.value, '118'); assert.equal(position.max, '496');
    h.input(prefix + '.piano-roll-position', '122');
    const before = h.document.querySelector(prefix + '.piano-roll-note.before')!;
    const after = h.document.querySelector(prefix + '.piano-roll-note.after')!;
    assert.equal(before.getAttribute('x'), '0'); assert.equal(before.getAttribute('width'), '640');
    assert.equal(after.getAttribute('x'), '0'); assert.equal(after.getAttribute('width'), '80');
    assert.match(before.textContent!, /beat 121.*length 80/);
    h.input(prefix + '.piano-roll-position', '198');
    assert.equal(h.document.querySelector(prefix + '.piano-roll-note.before')!.getAttribute('width'), '80');
    assert.equal(h.document.querySelector(prefix + '.piano-roll-note.after'), null);
    h.click(prefix + '.piano-roll-focus'); assert.equal(position.value, '118');
    assert.deepEqual(commandCalls(h), []); assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});


test("a dense preview retries its exact read and retains complete notes when the catalog refreshes", async () => {
  const notes = Array.from({ length: 300 }, (_, index) => ({ partId: 'track-0-channel-1', pitch: 60, startTime: index, duration: .5 }));
  const base = { ...artifacts[0]!, midi: { ...artifacts[0]!.midi!, noteCount: 300, durationBeats: 300,
    parts: [{ ...artifacts[0]!.midi!.parts[0]!, noteCount: 300, durationBeats: 300 }], notes: notes.slice(0, 256), omittedNoteCount: 44 } };
  const s = await setup(false, [base]); const { h } = s;
  let reads = 0; const originalFetch = h.window.fetch;
  Object.defineProperty(h.window, 'fetch', { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === '/session-artifact') {
      reads++;
      return reads === 1 ? { ok: false, json: async () => ({ error: 'Preview read failed.' }) }
        : { ok: true, json: async () => ({ sessionId: s.state.activeSessionId,
          artifact: { ...base, midi: { ...base.midi, notes, omittedNoteCount: 0 } } }) };
    }
    return originalFetch(input, init);
  } });
  try {
    await s.open(); h.click('.artifact-open'); await h.settle();
    assert.match(h.document.querySelector('.artifact-version-status')!.textContent!, /Preview read failed/);
    assert.equal(h.document.querySelector('.midi-piano-roll'), null);
    h.click('.artifact-version-retry'); await h.settle();
    h.input('.piano-roll-position', '280');
    const position = h.document.querySelector<HTMLInputElement>('.piano-roll-position')!;
    const svg = h.document.querySelector('svg[aria-label="Saved MIDI note preview"]')!;
    assert.match(svg.textContent!, /beat 281/);
    action(h, 'Refresh artifacts'); await h.settle();
    assert.equal(h.document.querySelector('.piano-roll-position'), position); assert.equal(position.value, '280');
    assert.equal(h.document.querySelector('svg[aria-label="Saved MIDI note preview"]'), svg);
    assert.match(svg.textContent!, /beat 296/);
    assert.equal(reads, 2); assert.deepEqual(commandCalls(h), []); assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("browser resume restarts an interrupted dense MIDI preview without a user retry", async () => {
  const notes = Array.from({ length: 300 }, (_, index) => ({ partId: "track-0-channel-1", pitch: 60, startTime: index, duration: .5 }));
  const base = { ...artifacts[0]!, midi: { ...artifacts[0]!.midi!, noteCount: 300, durationBeats: 300,
    parts: [{ ...artifacts[0]!.midi!.parts[0]!, noteCount: 300, durationBeats: 300 }], notes: notes.slice(0, 256), omittedNoteCount: 44 } };
  const s = await setup(false, [base]); const { h } = s;
  let reads = 0; let heldSignal: AbortSignal | null | undefined;
  let release!: () => void; const held = new Promise<void>((resolve) => { release = resolve; });
  const originalFetch = h.window.fetch;
  Object.defineProperty(h.window, "fetch", { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === "/session-artifact") {
      reads++;
      if (reads === 1) { heldSignal = init?.signal; await held; }
      return { ok: true, json: async () => ({ sessionId: s.state.activeSessionId,
        artifact: { ...base, midi: { ...base.midi, notes, omittedNoteCount: 0 } } }) };
    }
    return originalFetch(input, init);
  } });
  try {
    await s.open(); h.click(".artifact-open");
    await waitForCondition(() => Boolean(heldSignal), "Expected full MIDI hydration");
    h.window.dispatchEvent(new h.window.PageTransitionEvent("pagehide", { persisted: true }));
    assert.equal(heldSignal!.aborted, true); release(); await h.settle();
    assert.equal(reads, 1); assert.equal(h.document.querySelector(".midi-piano-roll"), null);
    h.window.dispatchEvent(new h.window.PageTransitionEvent("pageshow", { persisted: true }));
    await waitForCondition(() => Boolean(h.document.querySelector(".midi-piano-roll")), "Expected a resumed complete preview");
    assert.equal(reads, 2);
    h.input(".piano-roll-position", "280");
    assert.match(h.document.querySelector('svg[aria-label="Saved MIDI note preview"]')!.textContent!, /beat 296/);
    assert.deepEqual(commandCalls(h), []); assert.deepEqual(h.errors, []);
  } finally { release(); h.close(); }
});

test("work history opens its exact version without changing the default or continuation", async () => {
  const entries = versions();
  const s = await setup(false, entries); const { h } = s;
  try {
    await s.open();
    const record = h.document.querySelector<HTMLElement>(".artifact-import-record")!;
    const history = h.document.querySelector<HTMLDetailsElement>(".artifact-history")!;
    assert.equal(record.hidden, true); assert.equal(history.hidden, true);
    assert.equal(h.document.querySelector(".artifact-import")!.closest("[hidden]"), null);
    for (const entry of entries) entry.history = [{ id: "application", createdAt: entry.createdAt,
      artifact: { kind: "midi", id: "midi-a" }, action: "import", status: "partial" }];
    action(h, "Refresh artifacts"); await h.settle();
    assert.equal(record.hidden, false); assert.equal(history.hidden, false);
    assert.match(record.textContent!, /v1 .*partial/);
    assert.equal(h.document.querySelector<HTMLSelectElement>(".artifact-version-select")!.value, "midi-v3");
    const detail = h.document.querySelector<HTMLElement>('.artifact-detail')!; detail.scrollTop = 400;
    h.click('.artifact-history > summary');
    const reference = h.document.querySelector<HTMLButtonElement>('[data-history-version="midi-a"]')!;
    reference.focus(); reference.click();
    assert.equal(h.document.querySelector<HTMLButtonElement>('.artifact-primary')!.disabled, true);
    await h.settle();
    assert.equal(h.document.querySelector<HTMLSelectElement>(".artifact-version-select")!.value, "midi-a");
    assert.equal(h.document.activeElement, detail); assert.equal(detail.scrollTop, 0);
    assert.match(h.document.querySelector('.artifact-history-records')!.textContent!, /partial/);
    assert.deepEqual(commandCalls(h), []); assert.equal(h.document.querySelectorAll('.artifact-card').length, 1);
  } finally { h.close(); }
});

test("catalog navigation returns to the selected work heading and Escape closes the catalog first", async () => {
  const s = await setup(); const { h } = s;
  try {
    await s.open(); h.click('[data-artifact-key="audio:audio-b"]');
    const detail = h.document.querySelector<HTMLElement>('.artifact-detail')!;
    const player = detail.querySelector('audio');
    const chooser = h.document.querySelector<HTMLButtonElement>('.artifact-catalog-toggle')!;
    detail.scrollTop = 400; chooser.focus(); chooser.click();
    chooser.dispatchEvent(new h.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(h.document.getElementById('artifactsPage')!.hidden, false);
    assert.equal(chooser.getAttribute('aria-expanded'), 'false'); assert.equal(h.document.activeElement, chooser);
    assert.equal(detail.scrollTop, 400, 'Closing the catalog preserves the reading position');
    chooser.click(); h.click('[data-artifact-key="audio:audio-b"]');
    assert.equal(h.document.activeElement, detail); assert.equal(detail.scrollTop, 0);
    assert.equal(chooser.getAttribute('aria-expanded'), 'false'); assert.equal(detail.querySelector('audio'), player);
    assert.deepEqual(commandCalls(h), []); assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("saved WAV requests only its authenticated waveform and uses the original URL for playback", async () => {
  const s = await setup(); const { h } = s;
  const reads: URL[] = [];
  let byteReads = 0;
  const original = h.window.fetch;
  Object.defineProperty(h.window, 'fetch', { configurable: true, value: async (input: string, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === '/audio-assets/audio-b') {
      reads.push(url);
      assert.equal(url.searchParams.get('waveform'), '1');
      const response = Response.json({ peaks: [0, .25, 1], durationSeconds: 32 });
      const readBytes = response.arrayBuffer.bind(response);
      response.arrayBuffer = async () => { byteReads++; return readBytes(); };
      return response;
    }
    return original(input, init);
  } });
  try {
    await s.open(); h.click('[data-artifact-key="audio:audio-b"]');
    await waitForCondition(() => Boolean(h.document.querySelector('.artifact-audio-player .attachment-waveform path')?.getAttribute('d')), 'Expected saved waveform summary');
    const media = h.document.querySelector<HTMLAudioElement>('.artifact-card audio')!;
    const playback = new URL(media.src);
    assert.equal(playback.searchParams.get('sessionId'), 'session-1');
    assert.equal(playback.searchParams.get('token'), 'test-token');
    assert.equal(playback.searchParams.has('waveform'), false);
    const expectedRead = new URL(playback);
    expectedRead.searchParams.set('waveform', '1');
    assert.deepEqual(reads, [expectedRead]);
    h.input('.artifact-audio-options input[type="range"]', '0.3'); assert.equal(media.volume, 0.3);
    h.click('.artifact-audio-options input[type="checkbox"]'); assert.equal(media.loop, true);
    h.click('[data-artifact-key="midi:midi-a"]'); assert.equal(media.isConnected, false); assert.equal(media.hasAttribute('src'), false);
    h.click('[data-artifact-key="audio:audio-b"]');
    await waitForCondition(() => Boolean(h.document.querySelector('.artifact-audio-player .attachment-waveform path')?.getAttribute('d')), 'Expected cached waveform');
    assert.deepEqual(reads, [expectedRead]);
    assert.equal(byteReads, 0);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("a malformed WAV summary leaves playback usable and a retry can load a valid waveform", async () => {
  const s = await setup(false, [artifacts[1]!]); const { h } = s;
  const original = h.window.fetch;
  let reads = 0;
  Object.defineProperty(h.window, 'fetch', { configurable: true, value: async (input: string, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === '/audio-assets/audio-b' && url.searchParams.get('waveform') === '1') {
      return Response.json({ peaks: ++reads === 1 ? [2] : [0, .25, 1], durationSeconds: 32 });
    }
    return original(input, init);
  } });
  try {
    await s.open();
    const retry = () => [...h.document.querySelectorAll<HTMLButtonElement>('.artifact-audio-player button')]
      .find(button => button.textContent === 'Retry preview' && !button.hidden);
    await waitForCondition(() => retry() !== undefined, 'Expected a retry for invalid waveform data');
    assert.equal(h.document.querySelector('.attachment-waveform path')?.hasAttribute('d'), false);
    h.click('.artifact-card .attachment-audio-toggle'); await h.settle(); assert.equal(s.playCount, 1);
    retry()!.click();
    await waitForCondition(() => Boolean(h.document.querySelector('.attachment-waveform path')?.getAttribute('d')), 'Expected the valid waveform after retry');
    assert.equal(reads, 2);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

for (const oversized of [false, true]) test(`artifact MP3 ${oversized ? 'refuses oversized decode before allocation' : 'uses exact source metadata for a bounded decode'}`, async () => {
  const durationSeconds = oversized ? 900 : 1, sampleRate = oversized ? 48000 : 24000, channels = oversized ? 2 : 1;
  const entry = { ...artifacts[1]!, audio: { ...artifacts[1]!.audio!, mediaType: 'audio/mpeg' as const, durationSeconds, sampleRate, channels } };
  const s = await setup(false, [entry]); const { h } = s;
  let fetchCalls = 0, decodeCalls = 0; const rates: number[] = [];
  Object.defineProperty(h.window, 'AudioContext', { configurable: true, value: class {
    constructor(options: { sampleRate: number }) { rates.push(options.sampleRate); }
    async decodeAudioData() { decodeCalls++; return { sampleRate, numberOfChannels: channels, length: durationSeconds * sampleRate,
      duration: durationSeconds, getChannelData() { assert.equal(oversized, false, 'Oversized input must never allocate PCM data'); return new Float32Array(sampleRate).fill(.25); } }; }
    async close() {}
  } });
  const original = h.window.fetch;
  Object.defineProperty(h.window, 'fetch', { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === '/audio-assets/audio-b') {
      fetchCalls++;
      return { ok: true, arrayBuffer: async () => new ArrayBuffer(1) };
    }
    return original(input, init);
  } });
  try {
    await s.open();
    await waitForCondition(() => oversized ? h.document.querySelector('.artifact-audio-player [role="status"]')?.textContent?.includes('unavailable') === true
      : Boolean(h.document.querySelector('.attachment-waveform path')?.getAttribute('d')), 'Expected bounded waveform outcome');
    assert.equal(decodeCalls, oversized ? 0 : 1); assert.deepEqual(rates, oversized ? [] : [sampleRate]);
    assert.equal(fetchCalls, oversized ? 0 : 1);
    h.click('.attachment-audio-toggle'); await h.settle(); assert.equal(s.playCount, 1, 'Waveform admission keeps ordinary playback available');
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("Artifacts opens an independent main page and returns to the unchanged chat draft and scroll", async () => {
  const s = await setup(); const { h } = s;
  try {
    h.input('#prompt', 'Keep this unsent draft');
    const timeline = h.document.getElementById('timeline')!; timeline.scrollTop = 83;
    await s.open();
    const page = h.document.getElementById('artifactsPage')!;
    assert.ok(page, 'Artifacts owns a main page');
    assert.equal(page.parentElement?.tagName, 'MAIN');
    assert.equal(h.document.getElementById('inspectorPane')!.contains(page), false);
    assert.equal(h.document.getElementById('inspectorPane')!.hidden, true);
    assert.equal(h.document.getElementById('chatPage')!.hidden, true);
    h.click('#closeArtifactsButton');
    assert.equal(page.hidden, true); assert.equal(h.document.getElementById('chatPage')!.hidden, false);
    assert.equal(h.document.activeElement?.id, 'prompt');
    assert.equal(h.document.querySelector<HTMLTextAreaElement>('#prompt')!.value, 'Keep this unsent draft');
    assert.equal(timeline.scrollTop, 83); assert.deepEqual(commandCalls(h), []); assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("Inspector tabs and focus isolation follow the visible artifact page without owning its preview", async () => {
  const s = await setup(); const { h } = s;
  try {
    await s.open(); h.click('[data-artifact-key="audio:audio-b"]');
    const player = h.document.querySelector('.artifact-card audio'); const reads = s.readCount;
    const page = h.document.getElementById('artifactsPage')!;
    assert.ok(page);
    h.click('#settingsButton');
    assert.equal(h.document.getElementById('inspectorPane')!.hidden, false); assert.equal(page.hidden, false);
    assert.equal(page.hasAttribute('inert'), true); assert.equal(h.document.getElementById('chatPage')!.hasAttribute('inert'), true);
    h.click('#skillsTab'); h.click('#contextTab'); await h.settle();
    assert.equal(h.document.querySelector('.artifact-card audio'), player); assert.equal(s.readCount, reads + 1, "Opening the summary reads metadata without replacing the full preview");
    h.document.getElementById('contextTab')!.focus(); h.click('#settingsButton');
    assert.equal(page.hasAttribute('inert'), false); assert.equal(h.document.activeElement?.id, 'settingsButton');
    page.dispatchEvent(new h.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(page.hidden, true); assert.equal(h.document.activeElement?.id, 'prompt'); assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

for (const kind of ['parameter', 'midi']) test(`${kind} manual approval reveals the real chat timeline from the artifact page`, async () => {
  const s = await setup(); const { h } = s;
  const command = { id: `direct-${kind}`, sessionId: s.state.activeSessionId!, stopping: false };
  const confirmationId = `confirm-${kind}`;
  try {
    await s.open(); h.input('#prompt', 'Unsent draft');
    h.emitServerEvent({ type: 'command_activity', command, bridgeStateRevision: '100' }); await h.settle();
    h.emitServerEvent({ type: 'command_confirm_request', commandId: command.id, sessionId: command.sessionId,
      id: confirmationId, kind: 'apply', operationId: `apply-${kind}`, message: kind === 'midi' ? 'Import saved MIDI' : 'Audition saved parameters',
      groups: [{ title: 'Live changes', rows: [kind === 'midi' ? 'Create MIDI clip' : 'Set device parameters'] }] }); await h.settle();
    const review = h.document.querySelector<HTMLElement>(`#timeline [data-operation-id="apply-${kind}"]`)!;
    assert.ok(review); assert.equal(h.document.getElementById('chatPage')!.hidden, false);
    assert.equal(h.document.getElementById('artifactsPage')!.hidden, true); assert.equal(h.document.getElementById('inspectorPane')!.hidden, true);
    assert.equal(h.document.getElementById('chatPage')!.hasAttribute('inert'), false);
    assert.equal(h.document.activeElement, review.querySelector('[data-confirm-cancel]'));
    assert.equal(h.document.querySelector<HTMLTextAreaElement>('#prompt')!.value, 'Unsent draft');
    review.querySelector<HTMLButtonElement>('.confirm-buttons .primary')!.click(); await h.settle();
    assert.deepEqual(jsonCalls(h, '/confirm').at(-1)!.body, { id: confirmationId, apply: true });
    assert.equal(jsonCalls(h, '/send').length, 0); assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("an asynchronously resolved approval preserves focus on the visible artifact page", async () => {
  const s = await setup(); const { h } = s;
  const command = { id: 'background-resolution', sessionId: s.state.activeSessionId!, stopping: false };
  try {
    h.emitServerEvent({ type: 'command_activity', command, bridgeStateRevision: '100' }); await h.settle();
    h.emitServerEvent({ type: 'command_confirm_request', commandId: command.id, sessionId: command.sessionId,
      id: 'pending-review', kind: 'apply', operationId: 'pending-operation', message: 'Apply parameters', groups: [{ title: 'Device', rows: ['Set Gain'] }] }); await h.settle();
    assert.ok(h.document.querySelector('#timeline [data-pending-confirmation]'));
    await s.open();
    const page = h.document.getElementById('artifactsPage')!;
    assert.equal(h.document.activeElement, page);
    h.emitServerEvent({ type: 'command_confirm_resolved', commandId: command.id, sessionId: command.sessionId, id: 'pending-review' }); await h.settle();
    assert.equal(page.hidden, false); assert.equal(h.document.activeElement, page);
    assert.equal(h.document.getElementById('chatPage')!.hidden, true); assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("tool artifact can be selected as a revision source while file transfer controls stay unavailable", async () => {
  const tool: SessionArtifact = { ref: { kind: "tool", id: "tool-one" }, label: "Arpeggiator", createdAt: "2026-10-03T00:00:00Z",
    sourceLabel: "Interactive MIDI tool", tool: { description: "A phrase generator", inputKind: "midi" } };
  const s = await setup(false, [tool]); const { h } = s;
  try {
    await s.open(); h.document.querySelector<HTMLButtonElement>(".artifact-open")!.click(); await h.settle();
    const texts = [...h.document.querySelectorAll<HTMLButtonElement>("#artifactLibrary button")].map(button => button.textContent);
    assert.ok(texts.includes("Continue creating"));
    assert.equal(texts.includes("Export"), false); assert.equal(texts.includes("Attach to message"), false);
    action(h, "Continue creating"); await h.settle();
    const selected = commandCalls(h).map(call => call.body as { kind: string; selection?: unknown }).find(call => call.kind === "select_artifact");
    assert.deepEqual(selected?.selection, { action: "continue", candidate: { kind: "tool", id: "tool-one" } });
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test('tool artifact opens the selected immutable revision from the Tools filter and preserves chat continuation', async () => {
  const entries: SessionArtifact[] = [1, 2].map(number => ({ ref: { kind: 'tool', id: `tool-${number}` }, label: `Phrase ${number}`,
    createdAt: `2026-10-03T00:00:0${number}Z`, sourceLabel: 'Interactive MIDI tool', version: { groupId: 'tool-1', number, groupLabel: 'Phrase' },
    tool: { description: 'Phrase generator', inputKind: 'none' } }));
  const { h, open } = await setup(false, entries);
  try {
    await open(); h.click('[data-artifact-kind="tool"]'); await h.settle(); h.document.querySelector<HTMLButtonElement>('.artifact-open')!.click(); await h.settle();
    action(h, 'Open tool'); await h.settle();
    assert.ok(commandCalls(h).some(call => (call.body as { kind: string; toolArtifactId?: string }).kind === 'open_tool' && (call.body as { toolArtifactId?: string }).toolArtifactId === 'tool-2'));
    const version = h.document.querySelector<HTMLSelectElement>('.artifact-version-select') ?? h.document.querySelector<HTMLSelectElement>('.artifact-detail select');
    assert.ok(version); version.value = 'tool-1'; version.dispatchEvent(new h.window.Event('change', { bubbles: true })); await h.settle();
    await waitForCondition(() => version.value === 'tool-1' && Boolean(h.document.querySelector('.artifact-card:not([hidden])')), 'Exact tool version did not load');
    action(h, 'Open tool'); await h.settle();
    assert.ok(commandCalls(h).some(call => (call.body as { toolArtifactId?: string }).toolArtifactId === 'tool-1'));
    action(h, 'Continue creating'); await h.settle();
    assert.deepEqual((commandCalls(h).findLast(call => (call.body as { kind: string }).kind === 'select_artifact')!.body as { selection: unknown }).selection, { action: 'continue', candidate: { kind: 'tool', id: 'tool-1' } });
    assert.match(h.document.querySelector("#composerArtifactSource")!.textContent!, /Based on Phrase 1 · v1/);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("empty catalog recovery remains available and refresh errors retain a selected preview", async () => {
  const s = await setup(false, []); const { h } = s;
  const original = h.window.fetch;
  let failed = false;
  Object.defineProperty(h.window, "fetch", { configurable: true, value: async (input: string, init?: RequestInit) => {
    if (new URL(String(input)).pathname === "/session-artifacts" && failed) return { ok: false, json: async () => ({ error: "Catalog failed." }) };
    return original(input, init);
  } });
  try {
    await s.open();
    const feedback = h.document.querySelector<HTMLElement>(".artifact-list-feedback")!;
    const workspace = h.document.querySelector<HTMLElement>(".artifact-workspace")!;
    assert.equal(feedback.hidden, false);
    assert.equal(h.document.querySelector<HTMLElement>(".artifact-empty-detail")!.hidden, true);
    assert.equal(workspace.classList.contains("has-detail"), false);
    h.click('[data-artifact-kind="audio"]'); await h.settle();
    h.click('[data-artifact-kind=""]'); await h.settle();
    assert.equal(h.document.querySelector('[data-artifact-kind=""]')!.getAttribute("aria-pressed"), "true");
    failed = true; action(h, "Refresh artifacts"); await h.settle();
    assert.match(feedback.textContent!, /Catalog failed/);
    failed = false; action(h, "Retry"); await h.settle();
    assert.equal([...feedback.querySelectorAll("button")].find(node => node.textContent === "Retry")!.hidden, true);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }

  const retained = await setup();
  try {
    await retained.open();
    const preview = retained.h.document.querySelector(".artifact-card");
    Object.defineProperty(retained.h.window, "fetch", { configurable: true, value: async () => ({ ok: false, json: async () => ({ error: "Catalog failed." }) }) });
    action(retained.h, "Refresh artifacts"); await retained.h.settle();
    assert.equal(retained.h.document.querySelector(".artifact-card"), preview);
    assert.equal(retained.h.document.querySelector(".artifact-workspace")!.classList.contains("has-detail"), true);
    assert.deepEqual(retained.h.errors, []);
  } finally { retained.h.close(); }
});

test("Escape leaves an empty filtered catalog without focusing its hidden browse control", async () => {
  const s = await setup(false, [artifacts[1]!]); const { h } = s;
  try {
    await s.open();
    h.click('.artifact-catalog-toggle');
    h.click('[data-artifact-kind="midi"]'); await h.settle();
    const chooser = h.document.querySelector<HTMLButtonElement>('.artifact-catalog-toggle')!;
    assert.equal(chooser.hidden, true);
    const filter = h.document.querySelector<HTMLButtonElement>('[data-artifact-kind="midi"]')!;
    filter.focus();
    filter.dispatchEvent(new h.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    assert.equal(h.document.getElementById('artifactsPage')!.hidden, true);
    assert.equal(h.document.getElementById('chatPage')!.hidden, false);
    assert.notEqual(h.document.activeElement, chooser);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});
