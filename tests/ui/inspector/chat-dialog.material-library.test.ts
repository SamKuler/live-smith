import assert from "node:assert/strict";
import test from "node:test";
import { URL } from "node:url";
import type { MaterialLibraryRequest } from "../../../src/app/session/material-library-contracts.js";
import type { SessionArtifact } from "../../../src/app/session/session-artifacts.js";
import type { MaterialSummary } from "../../../src/storage/material-library.js";
import { commandCalls, createDialogHarness, stateFixture, waitForCondition } from "../support/chat-dialog.test-harness.js";
import { installNotationDom } from "../tools/support/notation-dom.js";

const date = "2026-10-03T00:00:00.000Z";
const origin = { sessionId: "deleted-chat", artifactId: "original", version: 1, createdAt: date, sourceLabel: "Interactive MIDI tool" };
const id = (seed: string) => `material_${seed.repeat(64)}_snapshot`;
const note = { partId: "track-0-channel-1", pitch: 60, startTime: 0, duration: 1, velocity: 90 };
const midi: NonNullable<SessionArtifact["midi"]> = { durationBeats: 1, noteCount: 1, notes: [note], omittedNoteCount: 0,
  notationTiming: { ticksPerQuarterNote: 480, timeSignatures: [] },
  parts: [{ id: note.partId, sourceTrackIndex: 0, channel: 1, durationBeats: 1, noteCount: 1 }] };
const saved: SessionArtifact = { ref: { kind: "midi", id: "midi-a" }, label: "Lead line", createdAt: date,
  sourceLabel: "Interactive MIDI tool", version: { number: 1, groupId: "midi-a", groupLabel: "Lead line" }, midi };
const midiMaterial: MaterialSummary = { id: id("a"), kind: "midi", label: saved.label, version: 1, savedAt: date,
  origin, midi: { noteCount: 1, durationBeats: 1 } };
const toolMaterial: MaterialSummary = { id: id("b"), kind: "tool", label: "Chord tool", version: 2, savedAt: date,
  origin: { ...origin, version: 2 }, tool: { description: "Builds harmony from MIDI.", inputKind: "midi", presetCount: 1 } };
const audioMaterial: MaterialSummary = { id: id("c"), kind: "audio", label: "Studio recording", version: 1, savedAt: date,
  origin: { ...origin, sourceLabel: "Plugin-generated audio" },
  audio: { byteLength: 8000, durationSeconds: 1, sampleRate: 8000, channels: 1, mediaType: "audio/wav" } };
const copiedMidi: SessionArtifact = { ...saved, ref: { kind: "midi", id: "midi-copied" }, sourceLabel: "Material Library",
  version: { groupId: "midi-copied", groupLabel: saved.label, number: 1 } };
const copiedTool: SessionArtifact = { ref: { kind: "tool", id: "tool-copied" }, label: toolMaterial.label, createdAt: date,
  sourceLabel: "Material Library", version: { groupId: "tool-copied", groupLabel: toolMaterial.label, number: 1 },
  tool: { description: "Builds harmony from MIDI.", inputKind: "midi" } };

async function setup(initial: MaterialSummary[] = [], language: "en" | "zh-CN" = "en", midiPreview = midi, activeSessionId = "session-1") {
  const state = stateFixture();
  state.openSettingsOnLoad = false;
  state.settings.uiLanguage = language;
  const h = await createDialogHarness(state);
  const requests: MaterialLibraryRequest[] = [];
  const ownedReads: string[] = [];
  const waveforms: string[] = [];
  let available = [...initial];
  let previewReader: (id:string,view?:'piano-roll'|'notation')=>Promise<unknown> = async () => { throw new Error('Unavailable'); };
  let owned = [saved];
  const original = h.window.fetch;
  const reply = (value: unknown) => ({ ok: true, json: async () => value });
  Object.defineProperty(h.window, "fetch", { configurable: true, value: async (target: string, init?: RequestInit) => {
    const url = new URL(String(target));
    if (url.pathname === "/session-artifacts") {
      const input = JSON.parse(String(init?.body));
      return reply({ ...input, artifacts: owned, total: owned.length, unavailableCount: 0 });
    }
    if (url.pathname === "/session-artifact") {
      const input = JSON.parse(String(init?.body));
      ownedReads.push(input.artifact.id);
      return reply({ sessionId: input.sessionId, artifact: owned.find(artifact => artifact.ref.id === input.artifact.id) });
    }
    if (url.pathname.startsWith("/library-audio/")) {
      waveforms.push(url.pathname);
      return reply({ peaks: [0.5, 0.8], durationSeconds: 1 });
    }
    if (url.pathname !== "/material-library") return original(target, init);
    const input = JSON.parse(String(init?.body)) as MaterialLibraryRequest;
    requests.push(input);
    const base = { sessionId: input.sessionId };
    switch (input.action) {
      case "status":
        return reply({ ...base, ...(input.artifact.id === saved.ref.id && available.some(entry => entry.id === midiMaterial.id) ? { favoriteId: midiMaterial.id } : {}) });
      case "favorite":
        available = [...available, midiMaterial];
        return reply({ ...base, favoriteId: midiMaterial.id });
      case "list": {
        const filtered = available.filter(entry => (!input.kind || entry.kind === input.kind) &&
          (!input.query || entry.label.toLowerCase().includes(input.query.toLowerCase())));
        const { offset, query, kind } = input;
        return reply({ ...base, page: { offset, query, kind, total: filtered.length, entries: filtered.slice(offset, offset + 24) } });
      }
      case "inspect": {
        const entry = available.find(entry => entry.id === input.id);
        if (!entry) return { ok: false, status: 404, json: async () => ({ error: "This Library item is unavailable." }) };
        return reply({ ...base, detail: { entry, ...(entry.kind === "midi" ? { midi: midiPreview } : entry.kind === "tool" ? { presets: [{ name: "Wide voicings" }] } : {}) } });
      }
      case "passage-preview": return reply({...base,id:input.id,passagePreview:await previewReader(input.id,input.view)});
      case "use": {
        const artifact = input.id === toolMaterial.id ? copiedTool : copiedMidi;
        owned = [...owned, artifact];
        return reply({ ...base, artifact: artifact.ref });
      }
      case "remove":
        available = available.filter(entry => entry.id !== input.id);
        return reply({ ...base, removed: true });
    }
  } });
  if (activeSessionId !== state.activeSessionId) { h.click(`.session-entry[data-session-id="${activeSessionId}"] .session-row`); await h.settle(); }
  h.click("#artifactsShortcut"); h.click("#openArtifactsButton");
  const button = (label: string) => [...h.document.querySelectorAll<HTMLButtonElement>("#artifactLibrary button")]
    .find(node => node.textContent === label && !node.hidden);
  const click = (label: string) => { const target = button(label); assert.ok(target, label); target.click(); };
  const detail = () => h.document.querySelector(".artifact-detail")!;
  const waitButton = (label: string) => waitForCondition(() => Boolean(button(label) && !button(label)?.disabled), label);
  return { h, state, owner: activeSessionId, requests, ownedReads, waveforms, button, click, detail, waitButton, setPreviewReader: (reader: typeof previewReader) => { previewReader = reader; }, replaceMaterials: (entries: MaterialSummary[]) => { available = [...entries]; } };
}

test("favorite the visible version, preview retained MIDI without copying, and open the Session-owned copy", async () => {
  const { h, requests, click, waitButton, detail, ownedReads } = await setup();
  try {
    await waitButton("Save to Library");
    click("Save to Library");
    await waitButton("Remove from Library");
    assert.deepEqual(requests.find(entry => entry.action === "favorite"), { action: "favorite", sessionId: "session-1", artifact: saved.ref });
    click("Material Library");
    await waitButton("Use in this chat");
    assert.match(detail().textContent!, /Lead line/u);
    assert.ok(detail().querySelector("[aria-label='Saved MIDI note preview']"));
    assert.deepEqual(ownedReads, []);
    assert.equal(requests.filter(entry => entry.action === "use").length, 0);
    h.click(".artifact-detail .piano-roll-zoom-in");
    h.input(".artifact-detail .piano-roll-position", "0.25");
    const pianoSpan = detail().querySelector(".piano-roll-span")!.textContent;
    h.select(".artifact-detail .midi-preview-mode", "guitar-fretboard");
    const fretboard = detail().querySelector<HTMLElement>(".guitar-fretboard")!;
    assert.equal(fretboard.hidden, false);
    assert.deepEqual([...fretboard.querySelectorAll("g[data-pitch]")].map(node => node.getAttribute("data-pitch")), ["60"]);
    h.select(".artifact-detail .midi-preview-mode", "piano-roll");
    assert.equal(detail().querySelector<HTMLInputElement>(".piano-roll-position")!.value, "0.25");
    assert.equal(detail().querySelector(".piano-roll-span")!.textContent, pianoSpan);
    assert.deepEqual(ownedReads, []);
    assert.equal(requests.filter(entry => entry.action === "use").length, 0);

    const useButton = [...detail().querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "Use in this chat")!;
    useButton.click(); useButton.click();
    await waitButton("Import into Live");
    assert.deepEqual(requests.filter(entry => entry.action === "use"), [{ action: "use", sessionId: "session-1", id: midiMaterial.id }]);
    assert.deepEqual(ownedReads, ["midi-copied"]);
    assert.equal(fretboard.isConnected, false);
    assert.equal(fretboard.querySelector("g[data-pitch]"), null);
    assert.match(detail().textContent!, /Export/u);
    assert.equal(commandCalls(h).length, 0);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("Library score views keep source parts separate and retain the chosen part in piano roll", async () => {
  const second = { ...note, partId: "track-1-channel-2", pitch: 67 };
  const preview = { ...midi, noteCount: 2, notes: [note, second], parts: [...midi.parts,
    { id: second.partId, sourceTrackIndex: 1, channel: 2, durationBeats: 1, noteCount: 1 }] };
  const material = { ...midiMaterial, midi: { noteCount: 2, durationBeats: 1 } };
  const { h, click, waitButton, detail } = await setup([material], "en", preview); installNotationDom(h.window);
  try {
    await waitButton("Remove from Library"); click("Material Library"); await waitButton("Use in this chat");
    const part = detail().querySelector<HTMLSelectElement>(".artifact-preview-part select")!;
    h.select(".artifact-detail .midi-preview-mode", "staff");
    assert.equal(part.value, note.partId); assert.equal(part.options[0]!.disabled, true);
    await waitForCondition(() => Boolean(detail().querySelector(".midi-staff svg")), "Expected the Library source-part score");
    assert.deepEqual([...new Set([...detail().querySelectorAll(".midi-staff [data-score-pitches]")]
      .flatMap(note => (note.getAttribute("data-score-pitches") || "").split(",").filter(Boolean)))], ["60"]);
    h.select(".artifact-detail .midi-preview-mode", "piano-roll");
    assert.equal(part.options[0]!.disabled, false);
    assert.deepEqual([...detail().querySelectorAll(".piano-roll-note")].map(note => note.getAttribute("data-pitch")), ["60"]);
    h.select(".artifact-preview-part select", second.partId);
    h.select(".artifact-detail .midi-preview-mode", "guitar-tab");
    assert.equal(part.value, second.partId);
    assert.equal(part.options[0]!.disabled, true);
    await waitForCondition(() => detail().querySelector('.midi-staff[data-score-view="guitar-tab"]')?.getAttribute("aria-busy") === "false" && detail().querySelector('.midi-staff[data-score-view="guitar-tab"] [data-score-pitches="67"]') !== null, "Expected selected Library TAB part");
    h.select(".artifact-detail .midi-preview-mode", "piano-roll");
    assert.deepEqual([...detail().querySelectorAll(".piano-roll-note")].map(note => note.getAttribute("data-pitch")), ["67"]);
    h.select(".artifact-preview-part select", "");
    assert.deepEqual([...detail().querySelectorAll(".piano-roll-note")].map(note => note.getAttribute("data-pitch")), ["60", "67"]);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("the passage filter selects a saved phrase and removal applies only to its Library entry", async () => {
  const passage: MaterialSummary = { id:id("d"),kind:"passage",label:"Opening",savedAt:date,version:1,origin,passage:{sourceName:'Guitar',eventCount:3,laneCount:2} };
  const {h,requests,click,waitButton,detail} = await setup([toolMaterial,passage]);
  try {
    await waitButton("Save to Library"); click("Material Library"); await waitButton("Use in this chat");
    h.click('[data-artifact-kind="passage"]');
    await waitForCondition(() => requests.some(request => request.action === "list" && request.kind === "passage"),"Expected passage page");
    await waitForCondition(() => !!h.document.querySelector('[aria-label="Opening · v1"]'),"Expected passage row");
    h.click('[aria-label="Opening · v1"]');
    await waitForCondition(() => detail().textContent?.includes("3 events · 2 voices"),"Expected passage metadata");
    click("Remove from Library"); h.click("#appConfirmationAccept");
    await waitForCondition(() => requests.some(request => request.action === "remove" && request.id === passage.id),"Expected confirmed passage removal");
    assert.deepEqual(requests.filter(request=>request.action==="use"),[]);
  } finally { h.close(); }
});

test("Library filters and search bind audio and tool previews to the selected favorite and remove only that entry", async () => {
  const { h, requests, click, waitButton, detail, waveforms } = await setup([audioMaterial, toolMaterial], "zh-CN");
  try {
    await waitButton("收藏到素材库");
    click("素材库");
    await waitButton("用于当前对话");
    const audio = detail().querySelector<HTMLAudioElement>("audio");
    assert.ok(audio);
    assert.equal(new URL(audio.src).pathname, `/library-audio/${audioMaterial.id}`);
    await waitForCondition(() => waveforms.length === 1, "Expected the retained WAV waveform request");
    assert.equal(detail().textContent?.includes("移出素材库"), true);
    click("移出素材库");
    h.click("#appConfirmationAccept");
    await waitForCondition(() => detail().textContent?.includes("Chord tool"), "Expected the remaining tool");
    await waitButton("用于当前对话");
    assert.match(detail().textContent!, /Wide voicings/u);
    assert.deepEqual(requests.flatMap(entry => entry.action === "remove" ? [entry.id] : []), [audioMaterial.id]);
    h.click('[data-artifact-kind="tool"]');
    h.input("#artifactSearch", "  Chord  ");
    await waitForCondition(() => requests.some(entry => entry.action === "list" && entry.kind === "tool" && entry.query === "Chord"), "Expected combined tool and search filters");
    await waitButton("用于当前对话");
    click("用于当前对话");
    await waitForCondition(() => commandCalls(h).some(call => (call.body as { kind?: string; toolArtifactId?: string }).kind === "open_tool" &&
      (call.body as { toolArtifactId?: string }).toolArtifactId === copiedTool.ref.id), "Expected the copied tool to open");
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test("switching language keeps the selected Library row's authored name and localizes its type beside the exact version", async () => {
  const { h, state, click, waitButton } = await setup([toolMaterial]);
  try {
    await waitButton("Save to Library");
    click("Material Library");
    await waitButton("Use in this chat");
    const selectedRow = () => h.document.querySelector<HTMLButtonElement>('#artifactCatalog button[aria-current="true"]');
    assert.match(selectedRow()?.textContent ?? "", /Chord tool.*Tools · v2/u);

    h.emitServerEvent({ type: "global_settings_changed", defaultFollowUpBehavior: state.settings.defaultFollowUpBehavior,
      defaultFollowUpBehaviorRevision: state.settings.defaultFollowUpBehaviorRevision, showContextUsage: state.settings.showContextUsage,
      contextUsageVisibilityRevision: state.settings.contextUsageVisibilityRevision, uiLanguage: "zh-CN", uiLanguageRevision: "1",
      commandId: "material-library-language" });
    await waitButton("用于当前对话");

    assert.match(selectedRow()?.textContent ?? "", /Chord tool.*工具 · v2/u);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

async function holdLibrary(h: Awaited<ReturnType<typeof setup>>['h'], action: MaterialLibraryRequest['action'], reject = false) {
  const original = h.window.fetch;
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  Object.defineProperty(h.window, 'fetch', { configurable: true, value: async (target: string, init?: RequestInit) => {
    if (new URL(String(target)).pathname !== '/material-library' || JSON.parse(String(init?.body)).action !== action) return original(target, init);
    const result = reject ? undefined : await original(target, init);
    started.resolve(); await release.promise;
    if (reject) throw new Error('Library request failed');
    return result;
  } });
  return { started: started.promise, release: () => release.resolve() };
}

for (const action of ['use', 'remove'] as const) test(`Library ${action} binds its completion to the requested entry while browsing another`, async () => {
  const { h, requests, click, waitButton, detail, ownedReads } = await setup([midiMaterial, toolMaterial]);
  const held = await holdLibrary(h, action);
  try {
    await waitButton('Remove from Library'); click('Material Library'); await waitButton('Use in this chat');
    click(action === 'use' ? 'Use in this chat' : 'Remove from Library');
    if (action === 'remove') h.click('#appConfirmationAccept');
    await held.started;
    h.document.querySelector<HTMLButtonElement>(`#artifactCatalog button[aria-label="${toolMaterial.label} · v2"]`)!.click();
    await waitForCondition(() => detail().textContent?.includes('Wide voicings'), 'Expected browsing tool B');
    held.release();
    if (action === 'use') {
      await waitForCondition(() => h.document.getElementById('status')!.textContent?.includes('Added “Lead line”'), 'Expected the copied source completion');
      await waitButton('Use in this chat');
      assert.deepEqual(ownedReads, []);
      assert.match(detail().textContent!, /Chord tool/);
      click('This chat'); await waitButton('Import into Live');
      h.document.querySelector<HTMLButtonElement>('#artifactCatalog button[data-artifact-key="midi:midi-copied"]')!.click();
      await waitButton('Import into Live');
      assert.equal(h.document.querySelectorAll('#artifactCatalog .artifact-open').length, 2);
      assert.deepEqual(requests.find(request => request.action === 'use'), { action: 'use', sessionId: 'session-1', id: midiMaterial.id });
    } else {
      await waitButton('Use in this chat');
      assert.match(detail().textContent!, /Chord tool/);
      assert.equal(h.document.querySelectorAll('#artifactCatalog .artifact-open').length, 1);
    }
    assert.equal(requests.filter(request => request.action === action).length, 1);
    assert.deepEqual(h.errors, []);
  } finally { held.release(); h.close(); }
});

test('a delayed tool copy preserves the newly selected MIDI preview and remains in its chat', async () => {
  const { h, requests, click, waitButton, detail } = await setup([toolMaterial, midiMaterial]);
  const held = await holdLibrary(h, 'use');
  try {
    await waitButton('Remove from Library'); click('Material Library'); await waitButton('Use in this chat');
    click('Use in this chat'); await held.started;
    h.document.querySelector<HTMLButtonElement>(`#artifactCatalog button[aria-label="${midiMaterial.label} · v1"]`)!.click();
    await waitForCondition(() => Boolean(detail().querySelector('[aria-label="Saved MIDI note preview"]')), 'Expected the newer MIDI preview');
    held.release();
    await waitForCondition(() => h.document.getElementById('status')!.textContent?.includes('Added “Chord tool”'), 'Expected the tool copy completion');
    await waitButton('Use in this chat');
    assert.match(detail().textContent!, /Lead line/);
    assert.equal(commandCalls(h).some(call => (call.body as { kind?: string }).kind === 'open_tool'), false);
    assert.deepEqual(requests.find(request => request.action === 'use'), { action: 'use', sessionId: 'session-1', id: toolMaterial.id });
    click('This chat'); await waitButton('Import into Live');
    assert.ok(h.document.querySelector('#artifactCatalog [data-artifact-key="tool:tool-copied"]'));
    assert.deepEqual(h.errors, []);
  } finally { held.release(); h.close(); }
});

for (const leave of ['workspace', 'session', 'error'] as const) test(`late Library completion after ${leave} uses the shared status without navigation`, async () => {
  const { h, click, waitButton, ownedReads } = await setup([toolMaterial]);
  const held = await holdLibrary(h, 'use', leave === 'error');
  try {
    await waitButton('Save to Library'); click('Material Library'); await waitButton('Use in this chat');
    click('Use in this chat'); await held.started;
    h.click('#closeArtifactsButton');
    if (leave === 'session') { h.click('.session-entry[data-session-id="session-2"] .session-row'); await h.settle(); }
    held.release();
    await waitForCondition(() => Boolean(h.document.getElementById('status')!.textContent?.includes(leave === 'error' ? 'Try again.' : 'Added “Chord tool”')), 'Expected late completion status');
    assert.deepEqual(ownedReads, []);
    assert.equal(commandCalls(h).some(call => (call.body as { kind?: string }).kind === 'open_tool'), false);
    assert.equal(h.document.getElementById('artifactLibrary')!.closest<HTMLElement>('[hidden]') !== null, true);
    assert.deepEqual(h.errors, []);
  } finally { held.release(); h.close(); }
});

test('Library removal confirms consequences, restores Cancel focus and preserves retained items', async () => {
  const { h, requests, click, waitButton, button, detail } = await setup([toolMaterial]);
  try {
    await waitButton('Save to Library'); click('Material Library'); await waitButton('Use in this chat');
    const remove = button('Remove from Library')!;
    remove.focus(); remove.click();
    assert.equal(h.document.activeElement?.id, 'appConfirmationCancel');
    assert.match(h.document.getElementById('appConfirmationMessage')!.textContent!, /presets.*Existing chat copies are kept/);
    assert.equal(requests.some(request => request.action === 'remove'), false);
    h.click('#appConfirmationCancel');
    assert.equal(h.document.activeElement, remove);
    assert.match(detail().textContent!, /Wide voicings/);
    assert.equal(requests.some(request => request.action === 'remove'), false);
    await h.settle(); remove.click(); h.click('#appConfirmationAccept');
    await waitForCondition(() => Boolean(h.document.querySelector('.artifact-list-feedback')?.textContent?.includes('No favorites yet.')), 'Expected empty Library');
    assert.equal(requests.filter(request => request.action === 'remove').length, 1);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test('Library retains selection across scopes and preserves the already loaded audio player', async () => {
  const { h, requests, click, waitButton, detail } = await setup([toolMaterial, audioMaterial]);
  try {
    await waitButton('Save to Library'); click('Material Library'); await waitButton('Use in this chat');
    const row = () => h.document.querySelector<HTMLButtonElement>(`#artifactCatalog button[aria-label="${audioMaterial.label} · v1"]`)!;
    row().click(); await waitForCondition(() => Boolean(detail().querySelector('audio')), 'Expected audio');
    const audio = detail().querySelector('audio');
    const reads = requests.filter(request => request.action === 'inspect').length;
    row().click(); await h.settle();
    assert.equal(detail().querySelector('audio'), audio);
    assert.equal(requests.filter(request => request.action === 'inspect').length, reads);
    click('This chat'); await waitButton('Save to Library'); click('Material Library');
    await waitForCondition(() => Boolean(detail().querySelector('audio')), 'Expected restored audio selection');
    assert.equal(row().getAttribute('aria-current'), 'true');
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test('failed Library preview retries the selected item instead of keeping a failed loaded identity', async () => {
  const { h, requests, click, waitButton, detail } = await setup([toolMaterial]);
  const original = h.window.fetch; let failed = false;
  Object.defineProperty(h.window, 'fetch', { configurable: true, value: async (target: string, init?: RequestInit) => {
    if (!failed && new URL(String(target)).pathname === '/material-library' && JSON.parse(String(init?.body)).action === 'inspect') {
      failed = true; throw new Error('Preview failed');
    }
    return original(target, init);
  } });
  try {
    await waitButton('Save to Library'); click('Material Library'); await waitButton('Retry preview');
    click('Retry preview'); await waitButton('Use in this chat');
    assert.match(detail().textContent!, /Wide voicings/);
    assert.equal(requests.filter(request => request.action === 'inspect').length, 1);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

for (const language of ['en', 'zh-CN'] as const) test(`empty catalog exposes type no-match, All selection and list retry (${language})`, async () => {
  const { h, requests, click, waitButton } = await setup([], language);
  const original = h.window.fetch; let fail = true;
  try {
    await waitButton(language === 'en' ? 'Save to Library' : '收藏到素材库');
    click(language === 'en' ? 'Material Library' : '素材库');
    await waitForCondition(() => requests.some(request => request.action === 'list'), 'Expected list');
    h.click('[data-artifact-kind="tool"]');
    const feedback = () => h.document.querySelector<HTMLElement>('.artifact-list-feedback')!;
    await waitForCondition(() => feedback().textContent?.includes(language === 'en' ? 'No matching artifacts.' : '没有匹配的产物。'), 'Expected kind no-match');
    assert.equal(h.document.querySelector('.artifact-workspace')!.classList.contains('has-detail'), false);
    assert.equal(h.document.querySelector<HTMLButtonElement>('.artifact-catalog-toggle')!.hidden, true);
    h.click('[data-artifact-kind=""]');
    await waitForCondition(() => feedback().textContent?.includes(language === 'en' ? 'No favorites yet.' : '还没有收藏。'), 'Expected cleared no-items');
    Object.defineProperty(h.window, 'fetch', { configurable: true, value: async (target: string, init?: RequestInit) => {
      if (fail && new URL(String(target)).pathname === '/material-library' && JSON.parse(String(init?.body)).action === 'list') { fail = false; throw new Error('List failed'); }
      return original(target, init);
    } });
    await waitButton(language === 'en' ? 'Refresh artifacts' : '刷新产物');
    click(language === 'en' ? 'Refresh artifacts' : '刷新产物');
    await waitForCondition(() => [...feedback().querySelectorAll<HTMLButtonElement>('button')].some(button => !button.hidden && !button.disabled), 'Expected list retry');
    const retry = [...feedback().querySelectorAll<HTMLButtonElement>('button')].find(button => !button.hidden)!;
    retry.click();
    await waitForCondition(() => feedback().textContent?.includes(language === 'en' ? 'No favorites yet.' : '还没有收藏。'), 'Expected recovered no-items');
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

for (const action of ['remove', 'use'] as const) test(`pending Library ${action === 'remove' ? 'removal success' : 'use failure'} refreshes the collection selected during the request`, async () => {
  const { h, requests, click, waitButton, detail, ownedReads } = await setup([toolMaterial]);
  const held = await holdLibrary(h, action, action === 'use');
  try {
    await waitButton('Save to Library'); click('Material Library'); await waitButton('Use in this chat');
    click(action === 'remove' ? 'Remove from Library' : 'Use in this chat');
    if (action === 'remove') h.click('#appConfirmationAccept');
    await held.started;
    click('This chat'); held.release();
    await waitForCondition(() => Boolean(h.document.getElementById('status')!.textContent?.includes(action === 'remove' ? 'Removed' : 'Try again.')), 'Expected operation status');
    await waitForCondition(() => detail().textContent?.includes('Lead line'), 'Expected destination collection to load');
    assert.equal(h.document.querySelectorAll('#artifactCatalog .artifact-open').length, 1);
    assert.equal(h.document.querySelector('.artifact-scope-controls [aria-pressed="true"]')!.textContent, 'This chat');
    if (action === 'remove') assert.equal(requests.filter(request => request.action === action).length, 1);
    assert.equal(commandCalls(h).some(call => (call.body as { kind?: string }).kind === 'open_tool'), false);
    assert.deepEqual(ownedReads, []);
    assert.deepEqual(h.errors, []);
  } finally { held.release(); h.close(); }
});

test("Library empty search restores its preview when the search field is cleared", async () => {
  const { h, click } = await setup([midiMaterial]);
  try {
    await h.settle(); click("Material Library"); await h.settle();
    h.input("#artifactSearch", "missing material");
    await waitForCondition(() => h.document.querySelector(".artifact-workspace")!.classList.contains("has-detail") === false, "Expected an empty search result");
    assert.equal(h.document.querySelector<HTMLElement>(".artifact-empty-detail")!.hidden, true);
    assert.equal(h.document.querySelector(".artifact-workspace")!.classList.contains("has-detail"), false);
    h.input("#artifactSearch", ""); await h.settle();
    await waitForCondition(() => Boolean(h.document.querySelector(".artifact-detail .midi-preview")), "Expected restored Library preview");
    assert.equal(h.document.querySelector<HTMLInputElement>("#artifactSearch")!.value, "");
    assert.equal(h.document.querySelector<HTMLElement>(".artifact-list-feedback")!.hidden, true);
    assert.equal(h.document.querySelector(".artifact-workspace")!.classList.contains("has-detail"), true);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});


test('Library invalidation refreshes different Session views and preserves a retained selection and player', async () => {
  const views = await Promise.all(['session-1', 'session-2'].map(owner => setup([midiMaterial, audioMaterial], 'en', midi, owner)));
  try {
    for (const view of views) {
      await view.waitButton('Remove from Library'); view.click('Material Library'); await view.waitButton('Use in this chat');
      view.h.document.querySelector<HTMLButtonElement>(`#artifactCatalog button[aria-label="${audioMaterial.label} · v1"]`)!.click();
      await waitForCondition(() => Boolean(view.detail().querySelector('audio')), 'Expected retained audio');
    }
    const players = views.map(view => view.detail().querySelector('audio'));
    const stateReads = views.map(view => view.h.calls.filter(call => new URL(call.url).pathname === '/state').length);
    for (const view of views) {
      view.replaceMaterials([toolMaterial, audioMaterial]);
      view.h.emitServerEvent({ type: 'material_library_invalidated' });
    }
    for (const [index, view] of views.entries()) {
      await waitForCondition(() => view.h.document.querySelectorAll('#artifactCatalog .artifact-open').length === 2 &&
        Boolean(view.h.document.querySelector(`#artifactCatalog button[aria-label="${toolMaterial.label} · v2"]`)), 'Expected a peer Library write');
      assert.equal(view.detail().querySelector('audio'), players[index]);
      assert.equal(view.h.calls.filter(call => new URL(call.url).pathname === '/state').length, stateReads[index], 'Library notifications keep model and settings state reads unchanged');
      const libraryReads = view.requests.length;
      view.h.emitServerEvent({ type: 'global_state_invalidated' }); await view.h.settle();
      assert.equal(view.requests.length, libraryReads, 'Settings refresh keeps Library reads unchanged');
      assert.equal(view.h.document.querySelector(`#artifactCatalog button[aria-label="${audioMaterial.label} · v1"]`)!.getAttribute('aria-current'), 'true');
      assert.equal(view.requests.filter(request => request.action === 'list').at(-1)!.sessionId, view.owner);
      view.replaceMaterials([toolMaterial]); view.h.emitServerEvent({ type: 'material_library_invalidated' });
      await waitForCondition(() => Boolean(view.detail().textContent?.includes('Wide voicings')), 'Expected removed selection recovery');
      assert.deepEqual(view.h.errors, []);
    }
  } finally { views.forEach(view => view.h.close()); }
});

test('Library changes refresh visible favorite status and defer hidden Library detail reads until reopening', async () => {
  const view = await setup([midiMaterial]);
  const { h, requests, click, waitButton } = view;
  try {
    await waitButton('Remove from Library');
    view.replaceMaterials([]); h.emitServerEvent({ type: 'material_library_invalidated' });
    await waitButton('Save to Library');
    const statuses = requests.filter(request => request.action === 'status').length;
    h.setServerState(view.state); h.emitServerEvent({ type: 'session_state_invalidated', sessionId: 'session-1' }); await h.settle();
    assert.equal(requests.filter(request => request.action === 'status').length, statuses);
    click('Material Library'); await h.settle(); h.click('#closeArtifactsButton');
    const reads = requests.length;
    view.replaceMaterials([toolMaterial]); h.emitServerEvent({ type: 'material_library_invalidated' }); await h.settle();
    assert.equal(requests.length, reads);
    h.click('#openArtifactsButton'); await waitButton('Use in this chat');
    assert.match(view.detail().textContent!, /Wide voicings/u);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});


test('reconnecting a Library view reloads missed changes while keeping its retained preview', async () => {
  const view = await setup([audioMaterial]); const { h, click, waitButton } = view;
  try {
    await waitButton('Save to Library'); click('Material Library'); await waitButton('Use in this chat');
    const player = view.detail().querySelector('audio');
    h.emitServerEventError(); view.replaceMaterials([audioMaterial, toolMaterial]); h.emitServerEventOpen();
    await waitForCondition(() => Boolean(h.document.querySelector(`#artifactCatalog button[aria-label="${toolMaterial.label} · v2"]`)), 'Expected missed Library change after reconnect');
    assert.equal(view.detail().querySelector('audio'), player);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});


test('Session publication invalidation retains the current Library page before its Library write notification', async () => {
  const entries = Array.from({ length: 26 }, (_, index) => ({ ...toolMaterial,
    id: `material_${index.toString(16).padStart(64, '0')}_snapshot`, label: `Tool ${index + 1}` }));
  const view = await setup(entries); const { h, click, waitButton, requests } = view;
  try {
    await waitButton('Save to Library'); click('Material Library'); await waitButton('Use in this chat');
    click('Next page');
    await waitForCondition(() => Boolean(view.detail().textContent?.includes('Tool 25')), 'Expected second Library page');
    const reads = requests.filter(request => request.action === 'list').length;
    h.emitServerEvent({ type: 'session_state_invalidated', sessionId: 'session-1' });
    await waitForCondition(() => requests.filter(request => request.action === 'list').length > reads, 'Expected Session publication refresh');
    await h.settle();
    h.emitServerEvent({ type: 'material_library_invalidated' }); await h.settle();
    assert.ok(requests.filter(request => request.action === 'list').slice(reads).every(request => request.action === 'list' && request.offset === 24));
    assert.match(view.detail().textContent!, /Tool 25/u);
    assert.equal(h.document.querySelector('#artifactCatalog button[aria-current="true"]')!.getAttribute('aria-label'), 'Tool 25 · v2');
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});


function libraryTools(count: number) {
  return Array.from({ length: count }, (_, index) => ({ ...toolMaterial,
    id: `material_${index.toString(16).padStart(64, '0')}_snapshot`, label: `Tool ${index + 1}` }));
}

for (const shift of ['new favorites', 'earlier deletion'] as const) test(`Library refresh retains an available selection shifted outside its page by ${shift}`, async () => {
  const tools = libraryTools(24);
  const initial = shift === 'new favorites' ? [...tools.slice(0, 23), audioMaterial] : [...tools, audioMaterial, midiMaterial];
  const view = await setup(initial); const { h, click, waitButton, detail, requests } = view;
  try {
    await waitButton(shift === 'new favorites' ? 'Save to Library' : 'Remove from Library'); click('Material Library'); await waitButton('Use in this chat');
    if (shift === 'earlier deletion') { click('Next page'); await waitButton('Use in this chat'); }
    h.document.querySelector<HTMLButtonElement>(`#artifactCatalog button[aria-label="${audioMaterial.label} · v1"]`)!.click();
    await waitForCondition(() => Boolean(detail().querySelector('audio')), 'Expected selected audio');
    const player = detail().querySelector('audio'), body = detail().querySelector('.artifact-card');
    const reads = requests.length;
    view.replaceMaterials(shift === 'new favorites' ? [midiMaterial, ...initial] : initial.slice(1));
    h.emitServerEvent({ type: 'material_library_invalidated' }); await h.settle();
    assert.equal(detail().querySelector('audio'), player);
    assert.equal(detail().querySelector('.artifact-card'), body);
    assert.equal(requests.filter(request => request.action === 'list').at(-1)?.offset, shift === 'new favorites' ? 0 : 24);
    assert.deepEqual(requests.slice(reads).filter(request => request.action === 'inspect').map(request => request.action === 'inspect' && request.id), [audioMaterial.id]);
    assert.equal(h.document.querySelector(`#artifactCatalog button[aria-label="${audioMaterial.label} · v1"]`), null);
    view.replaceMaterials((shift === 'new favorites' ? [midiMaterial, ...initial] : initial.slice(1)).filter(entry => entry.id !== audioMaterial.id));
    h.emitServerEvent({ type: 'material_library_invalidated' }); await h.settle();
    assert.equal(player!.isConnected, false);
    assert.equal(detail().querySelector('audio'), null);
    assert.ok(h.document.querySelector('#artifactCatalog button[aria-current="true"]'));
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test('explicit Library pages and filters choose from their destination after a retained selection moves off page', async () => {
  const tools = libraryTools(23), initial = [...tools, audioMaterial];
  const view = await setup(initial); const { h, click, waitButton, detail } = view;
  try {
    await waitButton('Save to Library'); click('Material Library'); await waitButton('Use in this chat');
    h.document.querySelector<HTMLButtonElement>(`#artifactCatalog button[aria-label="${audioMaterial.label} · v1"]`)!.click();
    await waitForCondition(() => Boolean(detail().querySelector('audio')), 'Expected audio selection');
    const player = detail().querySelector('audio');
    view.replaceMaterials([midiMaterial, toolMaterial, ...initial]);
    h.emitServerEvent({ type: 'material_library_invalidated' }); await h.settle();
    assert.equal(detail().querySelector('audio'), player);
    click('Next page'); await h.settle();
    assert.equal(h.document.querySelector('#artifactCatalog button[aria-current="true"]')!.getAttribute('aria-label'), 'Tool 23 · v2');
    assert.equal(player!.isConnected, false);
    h.click('[data-artifact-kind="audio"]'); await h.settle();
    assert.equal(h.document.querySelector('#artifactCatalog button[aria-current="true"]')!.getAttribute('aria-label'), `${audioMaterial.label} · v1`);
    assert.ok(detail().querySelector('audio'));
    h.input('#artifactSearch', 'unmatched'); await h.settle();
    assert.equal(detail().querySelector('audio'), null);
    assert.equal(h.document.querySelector('#artifactCatalog button[aria-current="true"]'), null);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

for (const navigation of ['row', 'filter'] as const) test(`a stale Library membership response preserves a newer ${navigation} selection`, async () => {
  const tools = libraryTools(23), initial = [...tools, audioMaterial];
  const view = await setup(initial); const { h, click, waitButton, detail } = view;
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let holding = false;
  try {
    await waitButton('Save to Library'); click('Material Library'); await waitButton('Use in this chat');
    h.document.querySelector<HTMLButtonElement>(`#artifactCatalog button[aria-label="${audioMaterial.label} · v1"]`)!.click();
    await waitForCondition(() => Boolean(detail().querySelector('audio')), 'Expected audio selection');
    const original = h.window.fetch;
    Object.defineProperty(h.window, 'fetch', { configurable: true, value: async (target: string, init?: RequestInit) => {
      const input = new URL(String(target)).pathname === '/material-library' ? JSON.parse(String(init?.body)) : undefined;
      if (!holding && input?.action === 'inspect' && input.id === audioMaterial.id) {
        holding = true; const result = await original(target, init); started.resolve(); await release.promise; return result;
      }
      return original(target, init);
    } });
    view.replaceMaterials([midiMaterial, toolMaterial, ...initial.filter(entry => navigation === 'filter' || entry.id !== audioMaterial.id)]);
    h.emitServerEvent({ type: 'material_library_invalidated' });
    await Promise.race([started.promise, waitForCondition(() => holding, 'Expected exact selected-item read')]);
    if (navigation === 'row') h.document.querySelector<HTMLButtonElement>('#artifactCatalog button[aria-label="Tool 2 · v2"]')!.click();
    if (navigation === 'filter') h.click('[data-artifact-kind="tool"]');
    await h.settle();
    const body = detail().querySelector('.artifact-card');
    const title = detail().querySelector('h2')?.textContent;
    release.resolve(); await h.settle();
    assert.equal(detail().querySelector('h2')?.textContent, title);
    assert.equal(detail().querySelector('.artifact-card'), body);
    assert.equal(detail().querySelector('audio'), null);
    assert.deepEqual(h.errors, []);
  } finally { release.resolve(); h.close(); }
});


test('a failed exact Library lookup preserves its retained preview and retries without treating failure as removal', async () => {
  const tools = libraryTools(23), initial = [...tools, audioMaterial];
  const view = await setup(initial); const { h, click, waitButton, detail } = view;
  try {
    await waitButton('Save to Library'); click('Material Library'); await waitButton('Use in this chat');
    h.document.querySelector<HTMLButtonElement>(`#artifactCatalog button[aria-label="${audioMaterial.label} · v1"]`)!.click();
    await waitForCondition(() => Boolean(detail().querySelector('audio')), 'Expected audio selection');
    const player = detail().querySelector('audio'), original = h.window.fetch; let failed = false;
    Object.defineProperty(h.window, 'fetch', { configurable: true, value: async (target: string, init?: RequestInit) => {
      const input = new URL(String(target)).pathname === '/material-library' ? JSON.parse(String(init?.body)) : undefined;
      if (!failed && input?.action === 'inspect' && input.id === audioMaterial.id) {
        failed = true; return { ok: false, status: 503, json: async () => ({ error: 'Lookup temporarily unavailable' }) };
      }
      return original(target, init);
    } });
    view.replaceMaterials([midiMaterial, ...initial]); h.emitServerEvent({ type: 'material_library_invalidated' });
    await waitButton('Retry'); assert.equal(detail().querySelector('audio'), player);
    click('Retry'); await h.settle();
    assert.equal(detail().querySelector('audio'), player);
    assert.equal(h.document.querySelector(`#artifactCatalog button[aria-label="${midiMaterial.label} · v1"]`) !== null, true);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});


for (const change of ['type', 'search'] as const) test(`a shared ${change} change from This chat releases the prior Library selection`, async () => {
  const view = await setup([midiMaterial, audioMaterial]); const { h, click, waitButton, detail, requests } = view;
  try {
    await waitButton('Remove from Library'); click('Material Library'); await waitButton('Use in this chat');
    h.document.querySelector<HTMLButtonElement>(`#artifactCatalog button[aria-label="${audioMaterial.label} · v1"]`)!.click();
    await waitForCondition(() => Boolean(detail().querySelector('audio')), 'Expected Library audio selection');
    click('This chat'); await waitButton('Remove from Library');
    if (change === 'type') h.click('[data-artifact-kind="midi"]');
    else h.input('#artifactSearch', 'Lead line');
    await h.settle();
    await waitButton('Remove from Library');
    const chatBody = detail().querySelector('.artifact-card');
    assert.ok(chatBody);
    h.emitServerEvent({ type: 'material_library_invalidated' }); await h.settle();
    assert.equal(detail().querySelector('.artifact-card'), chatBody);
    assert.ok(detail().querySelector('.midi-preview'));
    const reads = requests.length;
    click('Material Library'); await h.settle();
    assert.equal(detail().querySelector('audio'), null);
    assert.ok(detail().querySelector('.midi-preview'));
    assert.equal(h.document.querySelectorAll('#artifactCatalog .artifact-open').length, 1);
    assert.equal(h.document.querySelector('#artifactCatalog button[aria-current="true"]')!.getAttribute('aria-label'), `${midiMaterial.label} · v1`);
    assert.deepEqual(requests.slice(reads).filter(request => request.action === 'inspect').map(request => request.action === 'inspect' && request.id), [midiMaterial.id]);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});

test('a scope round trip with the same shared query restores the retained Library selection', async () => {
  const view = await setup([midiMaterial, audioMaterial]); const { h, click, waitButton, detail } = view;
  try {
    await waitButton('Remove from Library'); click('Material Library'); await waitButton('Use in this chat');
    h.document.querySelector<HTMLButtonElement>(`#artifactCatalog button[aria-label="${audioMaterial.label} · v1"]`)!.click();
    await waitForCondition(() => Boolean(detail().querySelector('audio')), 'Expected audio selection');
    click('This chat'); await waitButton('Remove from Library');
    click('Material Library'); await h.settle();
    assert.ok(detail().querySelector('audio'));
    assert.equal(h.document.querySelector('#artifactCatalog button[aria-current="true"]')!.getAttribute('aria-label'), `${audioMaterial.label} · v1`);
    assert.deepEqual(h.errors, []);
  } finally { h.close(); }
});


function previewData(pitch:number) {
  return {durationBeats:3.5,parts:[{id:'p',name:'Clarinet'}],events:[
    {id:'r',partId:'p',staff:1,voice:'1',kind:'rest',startTime:0,duration:1},
    {id:'n',partId:'p',staff:1,voice:'1',kind:'pitched',pitch,startTime:1,duration:2.5},
  ]};
}
const passageA:MaterialSummary={id:id('d'),kind:'passage',label:'Phrase A',savedAt:date,version:1,origin,passage:{sourceName:'Clarinet',eventCount:2,laneCount:1}};
const passageB:MaterialSummary={...passageA,id:id('e'),label:'Phrase B'};

test('passage disclosure is on demand, keeps focus, and retires reversed reads and external deletion',async()=>{
  const view=await setup([passageA,passageB]),{h,click,waitButton,requests,detail}=view;
  const first=Promise.withResolvers<unknown>(),second=Promise.withResolvers<unknown>();
  view.setPreviewReader(id=>id===passageA.id?first.promise:second.promise);
  try {
    await waitButton('Save to Library'); click('Material Library'); await waitButton('Remove from Library');
    assert.equal(requests.some(r=>r.action==='passage-preview'),false);
    h.click('.artifact-detail .score-passage-preview summary');
    await waitForCondition(()=>requests.some(r=>r.action==='passage-preview' && r.id===passageA.id),'A preview read');
    h.click('[aria-label="Phrase B · v1"]'); await waitButton('Remove from Library');
    h.click('.artifact-detail .score-passage-preview summary');
    await waitForCondition(()=>requests.some(r=>r.action==='passage-preview' && r.id===passageB.id),'B preview read');
    const search=h.document.querySelector<HTMLInputElement>('#artifactSearch')!; search.focus();
    second.resolve(previewData(69));
    await waitForCondition(()=>!!detail().querySelector('.piano-roll-note[data-pitch="69"]'),'B rendered');
    first.resolve(previewData(58)); await h.settle();
    assert.equal(detail().querySelector('.piano-roll-note[data-pitch="58"]'),null);
    assert.equal(h.document.activeElement,search);
    assert.equal(detail().querySelector('[name="passage-preview-part"]'),null);
    const rendered=detail().querySelector('.piano-roll-note')!;
    assert.match(rendered.getAttribute('aria-label')!,/Clarinet.*voice 1.*beat 2.*length 2.5/);
    view.replaceMaterials([passageA]); h.emitServerEvent({type:'material_library_invalidated'});
    await waitForCondition(()=>!detail().textContent?.includes('Phrase B'),'deleted selection retired');
    assert.equal(detail().querySelector('.piano-roll-note[data-pitch="69"]'),null);
    assert.equal(requests.some(r=>r.action==='use'),false);
  } finally { first.resolve(previewData(58));second.resolve(previewData(69)); h.close(); }
});

test('passage errors retry locally, remain removable, and IME retires the pending preview',async()=>{
  const view=await setup([passageA]),{h,click,waitButton,requests,detail}=view;
  const pending=Promise.withResolvers<unknown>();
  try {
    await waitButton('Save to Library'); click('Material Library'); await waitButton('Remove from Library');
    h.click('.artifact-detail .score-passage-preview summary'); await waitButton('Retry preview');
    assert.equal(view.button('Remove from Library')?.disabled,false);
    view.setPreviewReader(()=>pending.promise); click('Retry preview');
    await waitForCondition(()=>requests.filter(r=>r.action==='passage-preview').length===2,'retry read');
    const search=h.document.querySelector<HTMLInputElement>('#artifactSearch')!;
    search.focus(); search.dispatchEvent(new h.window.CompositionEvent('compositionstart',{bubbles:true}));
    pending.resolve(previewData(58)); await h.settle();
    assert.equal(detail().querySelector('.piano-roll-note'),null);
    assert.equal(h.document.activeElement,search);
    search.value='Phrase'; search.dispatchEvent(new h.window.Event('input',{bubbles:true}));
    const reads=requests.filter(r=>r.action==='list').length; await new Promise(r=>setTimeout(r,210));
    assert.equal(requests.filter(r=>r.action==='list').length,reads);
    search.dispatchEvent(new h.window.CompositionEvent('compositionend',{bubbles:true}));
    await waitForCondition(()=>requests.some(r=>r.action==='list' && r.query==='Phrase'),'committed search');
    await waitButton('Remove from Library');
    click('Remove from Library'); h.click('#appConfirmationAccept');
    await waitForCondition(()=>requests.some(r=>r.action==='remove' && r.id===passageA.id),'bad item remains removable');
  } finally { pending.resolve(previewData(58)); h.close(); }
});


test('chat invalidation preserves the current passage part, zoom and focused native control',async()=>{
  const view=await setup([passageA,passageB]),{h,click,waitButton,requests,detail}=view;
  const value=previewData(58);value.parts.push({id:'kit',name:'Kit'});value.events.push({id:'h',partId:'kit',staff:1,voice:'2',kind:'unpitched',pitch:42,startTime:1,duration:1});
  view.setPreviewReader(async()=>value);
  try{
    await waitButton('Save to Library');click('Material Library');await waitButton('Remove from Library');h.click('.score-passage-preview summary');
    await waitForCondition(()=>!!detail().querySelector('[name="passage-preview-part"]'),'part ready');
    h.select('[name="passage-preview-part"]','kit');h.click('.piano-roll-zoom-in');
    const part=detail().querySelector<HTMLSelectElement>('[name="passage-preview-part"]')!;part.focus();
    const roll=detail().querySelector('.midi-piano-roll')!,span=roll.querySelector('.piano-roll-span')!.textContent;
    const lists=requests.filter(r=>r.action==='list').length;
    view.replaceMaterials([passageA]);h.emitServerEvent({type:'material_library_invalidated'});
    await waitForCondition(()=>requests.filter(r=>r.action==='list').length>lists,'refreshed');await h.settle();
    assert.equal(detail().querySelector('.midi-piano-roll'),roll);assert.equal(h.document.activeElement,part);
    assert.equal(part.value,'kit');assert.equal(roll.querySelector('.piano-roll-span')!.textContent,span);
    assert.deepEqual([...roll.querySelectorAll('.piano-roll-note')].map(n=>n.getAttribute('data-pitch')),['42']);
    assert.equal(requests.filter(r=>r.action==='passage-preview').length,1);
  }finally{h.close();}
});

test('chat Library retries the failed requested page',async()=>{
  const rows=Array.from({length:25},(_,i):MaterialSummary=>({...passageA,id:'material_'+i.toString(16).padStart(64,'0')+'_saved',label:'Passage '+(i+1)}));
  const view=await setup(rows),{h,click,waitButton,requests,detail}=view;
  const original=h.window.fetch;let fail=true;
  Object.defineProperty(h.window,'fetch',{configurable:true,value:async(target:string,init?:RequestInit)=>{
    const input=new URL(String(target)).pathname==='/material-library'?JSON.parse(String(init?.body)):undefined;
    if(fail&&input?.action==='list'&&input.offset===24){fail=false;requests.push(input);return {ok:false,status:503,json:async()=>({error:'Temporary read failure'})};}
    return original(target,init);
  }});
  try{
    await waitButton('Save to Library');click('Material Library');await waitButton('Next page');click('Next page');await waitButton('Retry');click('Retry');
    await waitForCondition(()=>requests.filter(r=>r.action==='list').length===3,'third read');await h.settle();
    assert.deepEqual(requests.flatMap(r=>r.action==='list'?[r.offset]:[]),[0,24,24]);
    assert.equal(detail().querySelector('h2')?.textContent,'Passage 25');
  }finally{h.close();}
});


test('an invalidation during unchanged IME composition leaves the admitted chat list able to finish',async()=>{
  const view=await setup([passageA]),{h,click,waitButton,detail}=view;
  const held=await holdLibrary(h,'list');
  try{
    await waitButton('Save to Library');click('Material Library');await held.started;
    const search=h.document.querySelector<HTMLInputElement>('#artifactSearch')!;
    search.dispatchEvent(new h.window.CompositionEvent('compositionstart',{bubbles:true}));
    h.emitServerEvent({type:'material_library_invalidated'});await h.settle();
    held.release();search.dispatchEvent(new h.window.CompositionEvent('compositionend',{bubbles:true}));
    await waitButton('Remove from Library');assert.equal(detail().querySelector('h2')?.textContent,passageA.label);
  }finally{held.release();h.close();}
});

test('a delayed notation reply cannot replace another Library passage or steal its search focus',async()=>{
  const view=await setup([passageA,passageB]),{h,click,waitButton,requests,detail}=view;
  const pending=Promise.withResolvers<unknown>();
  view.setPreviewReader(async(id,mode)=>mode==='notation'?pending.promise:{...previewData(id===passageA.id?60:69),notationAvailable:true});
  try {
    await waitButton('Save to Library');click('Material Library');await waitButton('Remove from Library');
    h.click('.score-passage-preview summary');await waitForCondition(()=>!!detail().querySelector('[name="passage-preview-mode"]'),'passage modes');
    h.select('[name="passage-preview-mode"]','notation');await waitForCondition(()=>requests.some(r=>r.action==='passage-preview'&&r.view==='notation'),'notation request');
    h.click('[aria-label="Phrase B · v1"]');await waitButton('Remove from Library');h.click('.score-passage-preview summary');
    await waitForCondition(()=>!!detail().querySelector('.piano-roll-note[data-pitch="69"]'),'next passage');
    const search=h.document.querySelector<HTMLInputElement>('#artifactSearch')!;search.focus();
    pending.resolve({view:'notation',xml:'<retired/>'});await h.settle();
    assert.equal(h.document.activeElement,search);assert.equal(detail().querySelector('.score-passage-content .score-canvas-scroll'),null);
    assert.ok(detail().querySelector('.piano-roll-note[data-pitch="69"]'));
  } finally {pending.resolve(undefined);h.close();}
});
