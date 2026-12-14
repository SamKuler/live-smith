import { autoUpdate, computePosition, flip, offset, shift } from "@floating-ui/dom";
import type { MaterialLibraryRequest } from "../../app/session/material-library-contracts.js";
import type { LibraryDetail } from "../../app/session/material-library-view.js";
import type { MaterialPage, MaterialSummary } from "../../storage/material-library.js";
import { isMaterialLibraryResponse } from "./wire-contracts/material-library.js";
import { createNativeArtifactDragButton } from "./native-artifact-drag.js";
import "./chat-artifact-preview.js";
import { createMidiPreview, isScoreView } from "./midi-preview.js";
import { createLocaleBindings, type LocalizedText } from "./locale-bindings.js";
import { createIcon, removeIcon } from "./icon-button.js";
import { artifactKey, type ArtifactSelection, type ArtifactRef } from "../../agent/artifact-contracts.js";
import type { SessionArtifact, SessionArtifacts, MidiPartPreview } from "../../app/session/session-artifacts.js";
import type { PluginResultActions } from "./plugin-results.js";
import { createScoreArtifactDiffView } from "./score-artifact-diff-view.js";
import type { ScoreArtifactDiffRequest, ScoreArtifactDiffLocationRequest } from "../../app/score/artifact-diff.js";
import { createMidiArtifactDiffView } from "./midi-artifact-diff-view.js";
import { isMidiPartPreview, isSessionArtifacts, isSessionArtifactDetail } from "./wire-contracts/artifacts.js";
import { MAX_SEARCH_QUERY_LENGTH, normalizeSearchQuery } from "../../app/session/search-contracts.js";
import { createParameterArtifactView } from "./parameter-artifacts.js";
import type { ParameterArtifactRead, ParameterArtifactCommand } from "../../app/parameters/contracts.js";
import { formatUiMessage, type UiMessage } from "../../i18n/ui-message.js";
import { artifactKindLabel } from "./artifact-summary.js";
import { createPassagePreview } from './score/passage-preview.js';
import { createSavedScorePreview, type SavedScoreDownloads } from "./score/preview.js";
import { readOriginalScoreFile } from "./score/read-original.js";
import type { MeasureExcerpt } from "../../score/measure-excerpt.js";

type DeleteScope = "version" | "group";
type DeleteError = UiMessage | (() => string);

interface Dependencies {
  notify(message: LocalizedText, isError?: boolean): void;
  getState(): { activeSessionId?: string; deletedArtifacts?: ArtifactRef[] };
  read(input: { sessionId: string; offset: number; query?: string; kind?: ArtifactRef["kind"] }, signal?: AbortSignal): Promise<unknown>;
  materialLibrary(input: MaterialLibraryRequest, signal?: AbortSignal): Promise<unknown>;
  libraryAudioUrl(sessionId: string, id: string): string;
  readArtifact(input: { sessionId: string; artifact: ArtifactRef;sourceId?:string }, signal?: AbortSignal): Promise<unknown>;
  readScoreArtifactDiff(input: ScoreArtifactDiffRequest, signal?: AbortSignal): Promise<unknown>;
  readScoreArtifactDiffLocation(input: ScoreArtifactDiffLocationRequest, signal?: AbortSignal): Promise<unknown>;
  readMidiArtifactDiff(input: { sessionId: string; artifactRef: string; baseArtifactRef?: string }, signal?: AbortSignal): Promise<unknown>;
  readMidiPartPreview(input: { sessionId: string; artifactRef: string; partId: string }, signal?: AbortSignal): Promise<unknown>;
  readDeviceParameters(input: ParameterArtifactRead, signal?: AbortSignal): Promise<unknown>;
  parameterCommand(input: ParameterArtifactCommand): Promise<boolean>;
  select(input: { sessionId: string; selection: ArtifactSelection }): Promise<boolean>;
  confirmAction(input: { title: LocalizedText; message: LocalizedText; acceptLabel: LocalizedText; danger: boolean; signal: AbortSignal }): Promise<boolean>;
  remove(input: { sessionId: string; artifact: ArtifactRef; scope: DeleteScope }, reportError: (message: DeleteError) => void): Promise<boolean>;
  transfer(kind: "export_artifact" | "attach_artifact", input: { sessionId: string; artifact: ArtifactRef }): Promise<boolean>;
  openTool?(input: { sessionId: string; toolArtifactId: string }): Promise<boolean>;
  openScore?(input: { sessionId: string; artifactId: string }): Promise<boolean>;
  portableScoreUrl?(sessionId: string, kind: 'artifact' | 'library', id: string): string;
  scoreExcerptUrl?(sessionId: string, kind: 'artifact' | 'library', id: string, excerpt: MeasureExcerpt): string;
  originalScoreUrl?(sessionId: string, kind: 'artifact' | 'library', id: string, fileId?: string): string;
  useInChat(text: string): Promise<void>;
  resultActions: PluginResultActions;
  audioUrl(sessionId: string, id: string): string;
  createAudioPlayer(sessionId: string, descriptor: NonNullable<SessionArtifact["audio"]> & { fileName: string }, sourceUrl: string, options?: { waveformEnabled: boolean }): { element: HTMLElement; media: HTMLAudioElement; suspend(): void; resume(): void; refreshLocale(): void; dispose(): void };
}

function createArtifactLibraryView(deps: Dependencies) {
  const bindings = createLocaleBindings();
  const t = (value: string, params?: Record<string, string>) => window.LiveSmithI18n?.t(value, params) ?? value;
  function midiPreviewSummary({ noteCount, parts, durationBeats }: NonNullable<SessionArtifact["midi"]>) {
    return [
      t(noteCount === 1 ? "{count} note" : "{count} notes", { count: String(noteCount) }),
      t(parts.length === 1 ? "{count} part" : "{count} parts", { count: String(parts.length) }),
      t(durationBeats === 1 ? "{beats} beat" : "{beats} beats", { beats: String(durationBeats) }),
    ].join(" · ");
  }

  function scoreDownloads(sessionId:string, kind:'artifact'|'library', id:string):SavedScoreDownloads {
    const {portableScoreUrl,scoreExcerptUrl}=deps;
    const read=(url:string,signal:AbortSignal)=>readOriginalScoreFile(url,signal,'The score file is unavailable.');
    return {
      ...(portableScoreUrl?{full:(signal:AbortSignal)=>read(portableScoreUrl(sessionId,kind,id),signal)}:{}),
      ...(scoreExcerptUrl?{excerpt:(range:MeasureExcerpt,signal:AbortSignal)=>read(scoreExcerptUrl(sessionId,kind,id,range),signal)}:{}),
    };
  }
  const panel = document.getElementById("sessionArtifacts")!;
  const launcher = document.getElementById("artifactsShortcut") as HTMLButtonElement;
  let visible = false;
  let pageSuspended = false;
  let revealRead: AbortController | undefined;
  const content = document.getElementById("artifactLibrary")!;
  let sessionId: string | undefined;
  let snapshot: SessionArtifacts | undefined;
  let libraryPage: MaterialPage | undefined;
  let scope: "chat" | "library" = "chat";
  let materialRead: AbortController | undefined;
  let selectedMaterial: string | undefined;
  let loadedMaterial: string | undefined;
  let libraryConfirmation: AbortController | undefined;
  let materialPlayer: ReturnType<Dependencies["createAudioPlayer"]> | undefined;
  let materialMidiPreview: ReturnType<typeof createMidiPreview> | undefined;
  let materialPassagePreview: ReturnType<typeof createPassagePreview> | undefined;
  let materialScorePreview: ReturnType<typeof createSavedScorePreview> | undefined;
  const materialRows = new Map<string, HTMLButtonElement>();
  let revealedArtifact: SessionArtifact | undefined;
  let pending = false;
  let listRead: AbortController | undefined;
  let searchTimer: number | undefined;
  let composing = false;
  let listIntent: { query: string; kind: ArtifactRef["kind"] | "passage" | undefined; offset: number } = { query: "", kind: undefined, offset: 0 };
  let selectedKey: string | undefined;
  let queryNeedsRead = false;
  let busy = false;
  let serial = 0;
  let deletedArtifactsKey = "[]";
  let deletedArtifacts = new Set<string>();
  const isDeleted = (ref: ArtifactRef) => deletedArtifacts.has(artifactKey(ref));
  const rows = new Map<string, ReturnType<typeof createRow>>();
  const element = <T extends keyof HTMLElementTagNameMap>(tag: T, className: string, text?: LocalizedText): HTMLElementTagNameMap[T] => {
    const node = document.createElement(tag); node.className = className; if (text !== undefined) bindings.text(node, text); return node;
  };
  function iconButton(label: () => string, path: string, action?: () => void) {
    const node = element("button", "icon-button action-tooltip");
    node.type = "button";
    node.append(createIcon(path), element("span", "visually-hidden"));
    bindIconLabel(node, label);
    if (action) node.addEventListener("click", action);
    return node;
  }
  function bindIconLabel(node: HTMLButtonElement, label: () => string) {
    bindings.text(node.lastElementChild!, label);
    bindings.attribute(node, "data-tooltip", label);
  }
  const status = element("p", "field-hint"); status.setAttribute("role", "status");
  const feedback = element("div", "artifact-list-feedback");
  const retryList = element("button", "secondary", () => t("Retry")); retryList.type = "button"; retryList.hidden = true;
  feedback.append(status, retryList); feedback.hidden = true;
  function listStatus(message: LocalizedText, mode: "loading" | "empty" | "error" | "notice" = "notice") {
    bindings.text(status, message); status.hidden = false; feedback.hidden = false;
    retryList.hidden = mode !== "error";
    syncWorkspace();
  }
  const controls = element("div", "artifact-controls");
  const searchField = element("label", "artifact-search", () => t("Search artifacts")); searchField.htmlFor = "artifactSearch";
  const search = element("input", "artifact-search-input"); search.type = "search"; search.id = "artifactSearch";
  search.maxLength = MAX_SEARCH_QUERY_LENGTH;
  bindings.attribute(search, "placeholder", () => t("Search names, versions, or sources"));
  const pages = element("div", "artifact-page-controls");
  const choices = element("div", "artifact-choices");
  const workspace = element("div", "artifact-workspace");
  const catalog = element("aside", "artifact-catalog"); catalog.id = "artifactCatalog";
  const detail = element("section", "artifact-detail"); detail.tabIndex = -1;
  bindings.attribute(detail, "aria-label", () => t("Selected artifact"));
  function focusDetail() { detail.scrollTop = 0; detail.focus({ preventScroll: true }); }
  const emptyDetail = element("p", "field-hint artifact-empty-detail", () => t("Choose an artifact to preview it."));
  const scopeControls = element("div", "artifact-scope-controls");
  scopeControls.setAttribute("role", "group");
  bindings.attribute(scopeControls, "aria-label", () => t("Artifact collection"));
  const scopeButtons = (["chat", "library"] as const).map(value => {
    const tab = element("button", "secondary", () => t(value === "chat" ? "This chat" : "Material Library"));
    tab.type = "button"; tab.setAttribute("aria-pressed", String(value === scope));
    tab.addEventListener("click", () => setScope(value));
    return tab;
  });
  scopeControls.append(...scopeButtons);
  const chooser = element("button", "secondary artifact-catalog-toggle", () => t("Browse artifacts")); chooser.type = "button";
  chooser.setAttribute("aria-controls", catalog.id); chooser.setAttribute("aria-expanded", "false");
  function syncWorkspace() {
    const hasDetail = detail.firstElementChild !== emptyDetail;
    workspace.classList.toggle("has-detail", hasDetail);
    chooser.hidden = !hasDetail;
    chooser.setAttribute("aria-expanded", String(!hasDetail || workspace.classList.contains("catalog-open")));
    emptyDetail.hidden = !feedback.hidden;
  }
  function showCatalog(open: boolean) { workspace.classList.toggle("catalog-open", open); syncWorkspace(); }
  chooser.addEventListener("click", () => showCatalog(!workspace.classList.contains("catalog-open")));
  content.addEventListener("keydown", (event) => { if (event.key === "Escape" && !chooser.hidden && workspace.classList.contains("catalog-open")) { event.preventDefault(); event.stopPropagation(); showCatalog(false); chooser.focus(); } });
  const filters = element("div", "artifact-filters"); filters.setAttribute("role", "group");
  bindings.attribute(filters, "aria-label", () => t("Artifact type"));
  for (const [value, title] of [["", "All"], ["device-parameters", "Parameters"], ["audio", "Audio"], ["midi", "MIDI"], ["score", "Score"], ["passage", "Passages"], ["tool", "Tools"]] as const) {
    const filter = element("button", "secondary", () => t(title)); filter.type = "button"; filter.dataset.artifactKind = value; filter.hidden = value === "passage";
    filter.setAttribute("aria-pressed", String(value === ""));
    filter.addEventListener("click", () => {
      if (listIntent.kind === (value || undefined)) return;
      listIntent = { ...listIntent, kind: value || undefined, offset: 0 };
      for (const child of filters.querySelectorAll("button")) child.setAttribute("aria-pressed", String(child === filter));
      queryNeedsRead = true; changeQuery(true);
    });
    filters.append(filter);
  }
  const load = iconButton(() => t("Refresh artifacts"), "M20 8a8 8 0 1 0 0 8M20 3v5h-5");
  const previous = iconButton(() => t("Previous page"), "m15 5-7 7 7 7");
  const next = iconButton(() => t("Next page"), "m9 5 7 7-7 7");
  previous.hidden = next.hidden = true;
  status.hidden = true;
  const capture = element("details", "artifact-details parameter-capture");
  capture.hidden = true;
  capture.append(element("summary", "", () => t("Save device parameter snapshot")));
  let captureView: ReturnType<typeof createParameterArtifactView> | undefined;
  const parameterDependencies = (owner: string, isActive = () => true) => {
    const isCurrent = () => current(owner) && visible && isActive();
    return {
      sessionId: owner, isCurrent, read: deps.readDeviceParameters, command: deps.parameterCommand,
      openArtifact: async (id: string) => {
        if (!isCurrent()) return;
        revealRead?.abort(); const controller = new window.AbortController(); revealRead = controller;
        try {
          const result = await deps.readArtifact({ sessionId: owner, artifact: { kind: "device-parameters", id } }, controller.signal);
          if (!isCurrent() || revealRead !== controller) return;
          if (!isSessionArtifactDetail(result) || result.sessionId !== owner || result.artifact.ref.kind !== "device-parameters" || result.artifact.ref.id !== id) throw new Error(t("Saved version is unavailable."));
          showArtifact(result.artifact);
        } catch (error) {
          if (isCurrent() && revealRead === controller) { status.hidden = false; bindings.text(status, () => error instanceof Error ? error.message : t("Saved version is unavailable.")); }
        } finally { if (revealRead === controller) revealRead = undefined; }
      },
    };
  };
  function syncCaptureCategory() {
    capture.hidden = scope !== "chat" || (listIntent.kind !== undefined && listIntent.kind !== "device-parameters");
    if (capture.hidden) { capture.open = false; captureView?.suspend(); }
  }
  capture.addEventListener("toggle", () => {
    if (!capture.open) { captureView?.suspend(); return; }
    if (!sessionId || !visible || capture.hidden) return;
    if (!captureView) {
      captureView = createParameterArtifactView(parameterDependencies(sessionId, () => !capture.hidden && capture.open));
      capture.append(captureView.element);
    }
    captureView.update(); captureView.setBusy(operationPending() || busy);
  });
  pages.append(load, previous, next);
  controls.append(searchField, pages, search, filters);
  catalog.append(controls, feedback, choices, capture);
  detail.append(emptyDetail);
  workspace.append(catalog, detail);
  const workspaceHeader = element("div", "artifact-workspace-header");
  workspaceHeader.append(scopeControls, chooser);
  content.append(workspaceHeader, workspace);
  const artifactLabel = (artifact: SessionArtifact) => artifact.version ? `${artifact.label} · v${artifact.version.number}` : artifact.label;
  function sourceLabel(ref: ArtifactRef): string {
    for (const item of [...rows.values()].map((row) => row.artifact()).concat(snapshot?.artifacts ?? [])) {
      if (artifactKey(item.ref) === artifactKey(ref)) return artifactLabel(item);
      const version = ref.kind === item.ref.kind ? item.versions?.find((entry) => entry.id === ref.id) : undefined;
      if (version) return `${version.label} · v${version.number}`;
    }
    return t("Saved source artifact");
  }
  const groupKey = (artifact: SessionArtifact) => artifact.version ? `${artifact.ref.kind}:${artifact.version.groupId}` : artifactKey(artifact.ref);
  const current = (id = sessionId) => !pageSuspended && Boolean(id) && id === deps.getState().activeSessionId;
  const operationPending = () => pending || Boolean(listRead);
  const currentPage = () => scope === "library" ? libraryPage : snapshot;
  function syncBusy() {
    syncWorkspace();
    const page = currentPage();
    load.disabled = operationPending(); previous.disabled = operationPending() || !page?.offset;
    next.disabled = operationPending() || !page || page.offset + 24 >= page.total;
    retryList.disabled = operationPending();
    for (const button of detail.querySelectorAll<HTMLButtonElement>("[data-artifact-transfer]")) button.disabled = operationPending();
    for (const button of detail.querySelectorAll<HTMLButtonElement>("[data-artifact-write]")) button.disabled = operationPending() || busy;
    for (const row of rows.values()) row.syncBusy();
    captureView?.setBusy(operationPending() || busy);
  }
  function cancelListRead() { listRead?.abort(); listRead = undefined; }
  function cancelSearchTimer() { if (searchTimer !== undefined) window.clearTimeout(searchTimer); searchTimer = undefined; }
  function changeQuery(immediate = false) {
    const nextQuery = normalizeSearchQuery(search.value);
    if (nextQuery === listIntent.query && !queryNeedsRead) return;
    cancelSearchTimer(); cancelListRead(); listIntent = { ...listIntent, query: nextQuery, offset: 0 }; queryNeedsRead = true;
    clearMaterialPreview(true);
    if (scope === "library") detail.replaceChildren(emptyDetail);
    snapshot = undefined; libraryPage = undefined; revealedArtifact = undefined; renderSnapshot();
    listStatus(() => t("Loading saved artifacts…"), "loading");
    if (composing) return;
    if (immediate) void read();
    else searchTimer = window.setTimeout(() => { searchTimer = undefined; void read(); }, 180);
  }
  async function read(offset = listIntent.offset) {
    if (!current() || !visible || composing) return;
    const requested = listIntent = { ...listIntent, offset };
    if (pending) { queryNeedsRead = true; return; }
    cancelSearchTimer(); cancelListRead();
    const id = sessionId!; const requestedQuery = requested.query; const requestedKind = requested.kind;
    const retainedMaterial = selectedMaterial;
    const controller = new window.AbortController(); listRead = controller; queryNeedsRead = false; syncBusy();
    const isCurrentRead = () => current(id) && listRead === controller && listIntent === requested;
    listStatus(() => t("Loading saved artifacts…"), "loading");
    try {
      if (scope === "library") {
        const result = await libraryRequest({ action: "list", sessionId: id, offset, ...(requestedQuery ? { query: requestedQuery } : {}),
          ...(requestedKind && requestedKind !== "device-parameters" ? { kind: requestedKind } : {}) }, controller.signal);
        if (!isCurrentRead()) return;
        if (!("page" in result) || (result.page.query ?? "") !== requestedQuery || result.page.kind !== requestedKind ||
            result.page.offset !== offset) throw new Error(t("The Library operation could not finish. Try again."));
        if (retainedMaterial && selectedMaterial === retainedMaterial && !result.page.entries.some(entry => entry.id === retainedMaterial)) {
          try {
            const selected = await libraryRequest({ action: "inspect", sessionId: id, id: retainedMaterial }, controller.signal);
            if (!isCurrentRead()) return;
            if (!("detail" in selected) || selected.detail.entry.id !== retainedMaterial) throw new Error(t("This Library item is unavailable."));
            if (selectedMaterial === retainedMaterial && loadedMaterial !== retainedMaterial && !materialRead) void openMaterial(selected.detail.entry, selected.detail);
          } catch (error) {
            if (!isCurrentRead()) return;
            if (selectedMaterial === retainedMaterial) {
              if (!(error instanceof Error) || !("httpStatus" in error) || error.httpStatus !== 404) throw error;
              clearMaterialPreview(true); detail.replaceChildren(emptyDetail);
            }
          }
        }
        libraryPage = result.page;
      } else {
        const result = await deps.read({ sessionId: id, offset, ...(requestedQuery ? { query: requestedQuery } : {}), ...(requestedKind && requestedKind !== "passage" ? { kind: requestedKind } : {}) }, controller.signal);
        if (!isCurrentRead()) return;
        if (!isSessionArtifacts(result) || result.sessionId !== id || (result.query ?? "") !== requestedQuery || result.kind !== requestedKind || result.offset !== offset) throw new Error(t("Saved artifacts are unavailable."));
        snapshot = result;
      }
      const total = currentPage()!.total;
      if (offset > 0 && offset >= total) {
        await read(Math.max(0, Math.floor((total - 1) / 24) * 24));
        return;
      }
      renderSnapshot();
      const unavailable = scope === "chat" && snapshot?.unavailableCount;
      if (!total) listStatus(() => requestedQuery || requestedKind ? t("No matching artifacts.") : t(scope === "library" ? "No favorites yet." : "No saved artifacts yet."), "empty");
      else if (unavailable) listStatus(() => t("Some saved artifacts are unavailable."));
      else { status.hidden = true; feedback.hidden = true; syncWorkspace(); }
    } catch (error) { if (isCurrentRead()) {
      if (selectedKey && !rows.has(selectedKey)) renderSnapshot();
      listStatus(() => error instanceof Error ? error.message : t("Saved artifacts are unavailable."), "error");
    } }
    finally { if (isCurrentRead()) { listRead = undefined; syncBusy(); } }
  }
  async function select(selection: ArtifactSelection, artifact?: SessionArtifact) {
    if (!current() || operationPending() || busy) return;
    const id = sessionId!; const attempt = ++serial; pending = true; syncBusy();
    try {
      const saved = await deps.select({ sessionId: id, selection });
      if (!current(id)) return;
      if (!saved) { if (artifact) rows.get(groupKey(artifact))?.notify(() => t("Could not save the selection. Try again.")); return; }
      if (selection.action === "continue" && artifact) await deps.useInChat(
        artifact.ref.kind === "midi"
          ? t("Create a new version of {name}. Describe the changes:", { name: artifactLabel(artifact) })
          : t("Continue from {name}. Describe the next variation or edit:", { name: artifactLabel(artifact) }));
    } finally { if (attempt === serial) { pending = false; syncBusy(); if (current(id) && searchTimer === undefined) void read(); } }
  }
  async function transfer(kind: "export_artifact" | "attach_artifact", artifact: SessionArtifact) {
    if (!current() || operationPending()) return;
    const id = sessionId!; const attempt = ++serial; pending = true; syncBusy();
    const card = rows.get(groupKey(artifact));
    card?.notify(() => t(kind === "export_artifact" ? "Opening file download…" : "Attaching file…"));
    try {
      const completed = await deps.transfer(kind, { sessionId: id, artifact: artifact.ref });
      if (current(id)) card?.notify(completed ? undefined : () => t("The file transfer did not complete. Try again."));
    } catch { if (current(id)) card?.notify(() => t("The file transfer did not complete. Try again.")); }
    finally { if (attempt === serial) { pending = false; syncBusy(); if (current(id) && queryNeedsRead && searchTimer === undefined) void read(); } }
  }
  const button = (label: string, action: () => void) => {
    const node = element("button", "secondary", () => t(label)); node.type = "button"; node.addEventListener("click", action); return node;
  };
  async function libraryRequest(input: MaterialLibraryRequest, signal?: AbortSignal) {
    const response = await deps.materialLibrary(input, signal);
    if (!isMaterialLibraryResponse(response) || response.sessionId !== input.sessionId) {
      throw new Error(t("The Library operation could not finish. Try again."));
    }
    return response;
  }
  async function confirmLibraryRemoval(owner: string, name: string, invoker: HTMLButtonElement) {
    if (libraryConfirmation) return false;
    const controller = new window.AbortController(); libraryConfirmation = controller;
    invoker.focus({ preventScroll: true });
    try {
      return await deps.confirmAction({ title: () => t("Remove from Library?"),
        message: () => t("The Library copy of “{name}” and its presets will be deleted. Existing chat copies are kept.", { name }),
        acceptLabel: () => t("Remove from Library"), danger: true, signal: controller.signal,
      }) && !controller.signal.aborted && current(owner) && visible;
    } finally { if (libraryConfirmation === controller) libraryConfirmation = undefined; }
  }
  function clearMaterialPreview(clearSelection = false) {
    materialRead?.abort(); materialRead = undefined;
    materialPassagePreview?.dispose(); materialPassagePreview = undefined;
    materialPlayer?.dispose(); materialPlayer = undefined;
    materialMidiPreview?.dispose(); materialMidiPreview = undefined;
    materialScorePreview?.dispose(); materialScorePreview = undefined;
    loadedMaterial = undefined;
    libraryConfirmation?.abort(); libraryConfirmation = undefined;
    if (clearSelection) selectedMaterial = undefined;
  }
  function setScope(value: "chat" | "library", refresh = true) {
    if (value === scope) return;
    scope = value;
    scopeButtons.forEach((tab, index) => tab.setAttribute("aria-pressed", String(index === (value === "chat" ? 0 : 1))));
    for (const filter of filters.querySelectorAll<HTMLButtonElement>("button")) filter.hidden = value === "library" ? filter.dataset.artifactKind === "device-parameters" : filter.dataset.artifactKind === "passage";
    cancelSearchTimer(); cancelListRead(); revealRead?.abort(); revealRead = undefined;
    if (selectedKey) rows.get(selectedKey)?.close();
    for (const row of rows.values()) row.dispose();
    rows.clear(); selectedKey = undefined;
    clearMaterialPreview(); materialRows.clear(); choices.replaceChildren(); detail.replaceChildren(emptyDetail);
    listIntent = { ...listIntent, offset: 0, kind: listIntent.kind === "device-parameters" || listIntent.kind === "passage" ? undefined : listIntent.kind };
    for (const filter of filters.querySelectorAll<HTMLButtonElement>("button")) filter.setAttribute("aria-pressed", String((filter.dataset.artifactKind || undefined) === listIntent.kind));
    snapshot = undefined; libraryPage = undefined; revealedArtifact = undefined; renderSnapshot();
    if (refresh) void read();
  }
  const materialKindLabel = (entry: MaterialSummary) => t(entry.kind === "passage" ? "Score passage" : artifactKindLabel(entry.kind));
  function renderMaterials() {
    const entries = libraryPage?.entries ?? [];
    const present = new Set(entries.map(entry => entry.id));
    for (const [id, row] of materialRows) if (!present.has(id)) { row.remove(); materialRows.delete(id); }
    let position = choices.firstElementChild;
    for (const entry of entries) {
      let row = materialRows.get(entry.id);
      if (!row) {
        row = element("button", "artifact-open action-tooltip");
        row.type = "button";
        row.addEventListener("click", () => { showCatalog(false); focusDetail(); void openMaterial(entry); });
        row.setAttribute("aria-label", `${entry.label} · v${entry.version}`);
        row.dataset.tooltip = entry.label;
        row.replaceChildren(element("strong", "artifact-work-name", entry.label), element("span", "artifact-work-meta", () => `${materialKindLabel(entry)} · v${entry.version}`));
        materialRows.set(entry.id, row);
      }
      row.setAttribute("aria-current", String(entry.id === selectedMaterial));
      if (row !== position) choices.insertBefore(row, position);
      position = row.nextElementSibling;
    }
    const selected = entries.find(entry => entry.id === selectedMaterial);
    if (selectedMaterial) { if (selected && loadedMaterial !== selected.id && !materialRead) void openMaterial(selected); return; }
    if (entries[0]) void openMaterial(entries[0]);
    else { clearMaterialPreview(Boolean(libraryPage)); detail.replaceChildren(emptyDetail); }
  }
  async function openMaterial(entry: MaterialSummary, retained?: LibraryDetail) {
    const id = sessionId!;
    if (!current(id) || !visible || scope !== "library") return;
    if (selectedMaterial === entry.id && (loadedMaterial === entry.id || materialRead)) return;
    clearMaterialPreview();
    selectedMaterial = entry.id;
    for (const [key, row] of materialRows) row.setAttribute("aria-current", String(entry.id === key));
    const controller = new window.AbortController();
    materialRead = controller;
    const heading = element("header", "artifact-detail-heading");
    heading.append(element("h2", "", entry.label), element("p", "field-hint", () => `${materialKindLabel(entry)} · v${entry.version} · ${t(entry.origin.sourceLabel)}`));
    const body = element("article", "artifact-card");
    const state = element("p", "field-hint", () => t("Loading Library item…")); state.setAttribute("role", "status");
    const material = element("div", "artifact-body");
    material.append(heading, body); detail.replaceChildren(material); body.append(state);
    try {
      const result = retained ? { sessionId: id, detail: retained } : await libraryRequest({ action: "inspect", sessionId: id, id: entry.id }, controller.signal);
      if (!current(id) || materialRead !== controller) return;
      if (!("detail" in result) || result.detail.entry.id !== entry.id || result.detail.entry.kind !== entry.kind) throw new Error(t("This Library item is unavailable."));
      loadedMaterial = entry.id;
      renderMaterialDetail(id, result.detail, body);
    } catch (error) {
      if (!current(id) || materialRead !== controller) return;
      bindings.text(state, () => error instanceof Error ? error.message : t("This Library item is unavailable."));
      body.append(button("Retry preview", () => { void openMaterial(entry); }));
    } finally { if (materialRead === controller) materialRead = undefined; }
  }
  function renderMaterialDetail(owner: string, value: LibraryDetail, body: HTMLElement) {
    const { entry } = value;
    const actions = element("div", "artifact-actions");
    const actionStatus = element("p", "field-hint"); actionStatus.setAttribute("role", "status"); actionStatus.hidden = true;
    async function changeMaterial(action: "use" | "remove") {
      if (!current(owner) || scope !== "library" || selectedMaterial !== entry.id || operationPending() || busy) return;
      if (action === "remove" && !await confirmLibraryRemoval(owner, entry.label, remove)) return;
      if (!current(owner) || scope !== "library" || selectedMaterial !== entry.id || operationPending() || busy) return;
      const attempt = ++serial;
      pending = true; syncBusy();
      let refresh = false;
      const ownsWorkspace = () => current(owner) && visible && attempt === serial;
      const ownsMaterialView = () => ownsWorkspace() && scope === "library" && selectedMaterial === entry.id && body.isConnected;
      const report = (message: LocalizedText, isError = false) => {
        if (ownsWorkspace() && scope === "library" && selectedMaterial === entry.id && actionStatus.isConnected) {
          actionStatus.hidden = false; bindings.text(actionStatus, message);
        } else deps.notify(message, isError);
      };
      try {
        const result = await libraryRequest({ action, sessionId: owner, id: entry.id });
        if (action === "remove" && "removed" in result) {
          if (ownsWorkspace() && scope === "library") {
            if (selectedMaterial === entry.id) { clearMaterialPreview(true); detail.replaceChildren(emptyDetail); focusDetail(); }
            refresh = true;
          } else report(() => t("Removed “{name}” from Library.", { name: entry.label }));
          return;
        }
        if (!("artifact" in result) || result.artifact.kind !== entry.kind) throw new Error(t("The Library operation could not finish. Try again."));
        const copied = result.artifact;
        if (!ownsMaterialView()) { report(() => t("Added “{name}” to its chat.", { name: entry.label })); return; }
        const loaded = await deps.readArtifact({ sessionId: owner, artifact: copied });
        if (!ownsMaterialView()) { report(() => t("Added “{name}” to its chat.", { name: entry.label })); return; }
        if (!isSessionArtifactDetail(loaded) || loaded.sessionId !== owner || artifactKey(loaded.artifact.ref) !== artifactKey(copied)) {
          throw new Error(t("Saved version is unavailable."));
        }
        showArtifact(loaded.artifact);
        refresh = true;
        if (copied.kind === "tool" && deps.openTool) {
          const opened = await deps.openTool({ sessionId: owner, toolArtifactId: copied.id }).catch(() => false);
          if (!opened && ownsWorkspace()) rows.get(groupKey(loaded.artifact))?.notify(() => t("The tool could not open. Try again."));
        }
        if (copied.kind === "score" && deps.openScore) {
          const opened = await deps.openScore({ sessionId: owner, artifactId: copied.id }).catch(() => false);
          if (!opened && ownsWorkspace()) rows.get(groupKey(loaded.artifact))?.notify(() => t("The score editor could not open. Try again."));
        }
      } catch (error) {
        report(() => error instanceof Error ? error.message : t("The Library operation could not finish. Try again."), true);
      } finally {
        if (attempt === serial) {
          pending = false; syncBusy();
          if (current(owner) && (refresh || queryNeedsRead)) void read();
        }
      }
    }
    const use = button(entry.kind === "score" ? "Edit in this chat" : "Use in this chat", () => { void changeMaterial("use"); });
    const remove = iconButton(() => t("Remove from Library"), removeIcon, () => { void changeMaterial("remove"); });
    use.dataset.artifactWrite = ""; remove.dataset.artifactWrite = "";
    if (entry.kind !== "passage") actions.append(use);
    actions.append(remove);
    body.replaceChildren(actions, actionStatus);
    if (entry.kind === "passage") {
      materialPassagePreview = createPassagePreview({ id: `library-passage-${entry.id}`, async read(signal,view) {
        const result = await libraryRequest({action:'passage-preview',sessionId:owner,id:entry.id,view},signal);
        if (!('passagePreview' in result) || result.id !== entry.id) throw new Error(t('This Library item is unavailable.'));
        return result.passagePreview;
      } });
      body.append(materialPassagePreview.element);
      body.append(element("p", "field-hint", () => t("{events} events · {lanes} voices", { events: String(entry.passage.eventCount), lanes: String(entry.passage.laneCount) })),
        element("p", "field-hint", () => t("In a score, choose Edit → Passages → Insert passage from Library…")));
    } else if (entry.kind === "audio") {
      body.append(audioHeading(entry.audio));
      materialPlayer = deps.createAudioPlayer(owner, { ...entry.audio, fileName: entry.label }, deps.libraryAudioUrl(owner, entry.id),
        { waveformEnabled: entry.audio.mediaType === "audio/wav" });
      body.append(materialPlayer.element);
    } else if (entry.kind === "midi" && value.midi) {
      const midi = value.midi;
      const heading = element("h3", "artifact-preview-heading", () => t("MIDI preview"));
      const metadata = element("div", "");
      metadata.append(element("p", "field-hint", () => midiPreviewSummary(midi)));
      let partSelect: HTMLSelectElement | undefined;
      const materialRoll = createMidiPreview({ id: `library-midi-${entry.id}`, label: () => t("Saved MIDI note preview"), title: () => entry.label, heading, metadata,
        onViewChange() { renderNotes(); } });
      function renderNotes(reset = false) {
        if (partSelect) {
          partSelect.options[0]!.disabled = isScoreView(materialRoll.view);
          if (isScoreView(materialRoll.view) && !partSelect.value) { partSelect.value = midi.parts[0]!.id; reset = true; }
        }
        const part = midi.parts.find(candidate => candidate.id === partSelect?.value) ?? (midi.parts.length === 1 ? midi.parts[0] : undefined);
        const preview = part ? { ...midi, parts: [part], notes: midi.notes.filter(note => note.partId === part.id),
          durationBeats: part.durationBeats, noteCount: part.noteCount, sourceTrackIndex: part.sourceTrackIndex } : midi;
        materialRoll.update(preview, reset);
      }
      materialMidiPreview = materialRoll;
      body.append(materialRoll.element);
      if (midi.parts.length > 1) {
        const partLabel = element("label", "artifact-preview-part");
        partLabel.append(element("span", "", () => t("Preview part")));
        const select = element("select", ""); partSelect = select;
        const all = element("option", "", () => t("All source parts")); all.value = ""; select.append(all);
        for (const part of midi.parts) {
          const option = element("option", "", () => `${part.sourceTrackName || `${t("Track")} ${part.sourceTrackIndex + 1}`} · ${t("Channel")} ${part.channel}`);
          option.value = part.id; select.append(option);
        }
        select.addEventListener("change", () => renderNotes(true));
        partLabel.append(select); metadata.append(partLabel);
      }
      renderNotes(true);
    } else if (entry.kind === "score" && value.score?.document) {
      materialScorePreview = createSavedScorePreview(value.score.document, entry.label,
        (entry.score.original || value.score.originals) && deps.originalScoreUrl ? (signal, fileId) => readOriginalScoreFile(deps.originalScoreUrl!(owner, 'library', entry.id, fileId), signal) : undefined, value.score.originals,
        scoreDownloads(owner,'library',entry.id));
      body.append(materialScorePreview.element);
    } else if (entry.kind === "tool") {
      body.append(element("p", "field-hint", entry.tool.description), element("p", "field-hint",
        () => t(entry.tool.inputKind === "midi" ? "Requires MIDI input" : "No MIDI input required")));
      if (entry.tool.presetCount > 0) {
        const presets = element("details", "artifact-details");
        presets.append(element("summary", "", () => t("Presets ({count})", { count: String(entry.tool.presetCount) })));
        for (const preset of value.presets ?? []) presets.append(element("p", "field-hint", preset.name));
        if (entry.tool.presetCount > (value.presets?.length ?? 0)) presets.append(element("p", "field-hint", () => t("Open the copied tool to see all presets.")));
        body.append(presets);
      }
    }
    syncBusy();
  }
  function audioHeading(audio: NonNullable<SessionArtifact["audio"]>) {
    const heading = element("div", "artifact-audio-heading");
    heading.append(element("h3", "artifact-preview-heading", () => t("Audio preview")),
      element("p", "field-hint", `${audio.durationSeconds.toFixed(1)} s · ${audio.mediaType === "audio/wav" ? "WAV" : "MP3"}`));
    return heading;
  }
  function createCard(artifact: SessionArtifact) {
      let toolOpen: HTMLButtonElement | undefined;
      let scoreOpen: HTMLButtonElement | undefined;
      let scorePreview: ReturnType<typeof createSavedScorePreview> | undefined;
      const scoreOwner = sessionId!, ref = artifact.ref;
      const scoreOriginal = (signal: AbortSignal, fileId?: string) => readOriginalScoreFile(deps.originalScoreUrl!(scoreOwner, 'artifact', ref.id, fileId), signal);
      let player: ReturnType<Dependencies["createAudioPlayer"]> | undefined;
      let pianoRoll: ReturnType<typeof createMidiPreview> | undefined;
      let plottedPartId: string | undefined;
      let partSelect: HTMLSelectElement | undefined;
      let midiSummary: HTMLParagraphElement | undefined;
      let omitted: HTMLParagraphElement | undefined;
      let partPreview: MidiPartPreview | undefined;
      let previewRead: AbortController | undefined;
      let partReady = Promise.resolve();
      let previewLoading = false;
      let previewError = "";
      let cardSuspended = false;
      const previewStatus = element("p", "field-hint"); previewStatus.setAttribute("role", "status"); previewStatus.hidden = true;
      const retryPreview = button("Retry preview", () => { void readPart(); }); retryPreview.hidden = true;
      function normalizePreviewPart() {
        if (!partSelect) return false;
        partSelect.options[0]!.disabled = !!pianoRoll && isScoreView(pianoRoll.view);
        if ((!pianoRoll || !isScoreView(pianoRoll.view)) || partSelect.value) return false;
        partSelect.value = artifact.midi!.parts[0]!.id;
        return true;
      }
      const previewMidi = (value: SessionArtifact) => {
        const partId = partSelect?.value;
        if (!value.midi) return;
        if (!partId) return value.midi.parts.length === 1 ? { ...value.midi, sourceTrackIndex: value.midi.parts[0]!.sourceTrackIndex } : value.midi;
        const part = value.midi.parts.find((part) => part.id === partId)!;
        const notes = partPreview?.partId === part.id ? partPreview.notes : value.midi.notes.filter((note) => note.partId === part.id);
        return { ...value.midi, notes, noteCount: part.noteCount, parts: [part], durationBeats: part.durationBeats,
          omittedNoteCount: part.noteCount - notes.length, sourceTrackIndex: part.sourceTrackIndex };
      };
      const card = element("article", "artifact-card");
      function readPart() { return partReady = loadPart(); }
      async function loadPart() {
        previewRead?.abort(); previewRead = undefined; partPreview = undefined; previewError = "";
        const partId = partSelect?.value;
        if (!partId) { previewLoading = false; update(artifact); return; }
        const owner = sessionId!; const controller = new window.AbortController(); previewRead = controller;
        previewLoading = true; update(artifact);
        try {
          const result = await deps.readMidiPartPreview({ sessionId: owner, artifactRef: artifact.ref.id, partId }, controller.signal);
          if (!current(owner) || !card.isConnected || previewRead !== controller) return;
          if (!isMidiPartPreview(result) || result.sessionId !== owner || result.artifactRef !== artifact.ref.id || result.partId !== partId) throw new Error(t("MIDI part preview is unavailable."));
          partPreview = result;
        } catch (error) {
          if (current(owner) && card.isConnected && previewRead === controller) previewError = error instanceof Error ? error.message : t("MIDI part preview is unavailable.");
        } finally {
          if (current(owner) && card.isConnected && previewRead === controller) { previewLoading = false; update(artifact); }
        }
      }
      card.id = `artifact-preview-${artifact.ref.kind}-${artifact.ref.id}`;
      const source = element("p", "field-hint", () => t(artifact.sourceLabel));
      const actions = element("div", "artifact-actions");
      const continueButton = button("Continue creating", () => { void select({ action: "continue", candidate: artifact.ref }, artifact); });
      continueButton.dataset.artifactWrite = "";
      actions.append(continueButton);
      card.append(actions);
      const actionStatus = element("p", "field-hint"); actionStatus.hidden = true;
      actionStatus.setAttribute("role", "status"); actionStatus.setAttribute("aria-live", "polite");
      card.append(actionStatus);
      const importRecord = element("section", "artifact-import-record");
      importRecord.append(element("h3", "", () => t("Last import")));
      const importSummary = element("p", "field-hint"); importRecord.append(importSummary);
      if (artifact.ref.kind === "midi" || artifact.ref.kind === "audio") card.append(importRecord);
      if (artifact.ref.kind === "midi" || artifact.ref.kind === "audio") {
        const attach = iconButton(() => t("Attach to message"), "M20 11 11 20a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7L8 17.4a2 2 0 0 1-2.8-2.8L14 5.8",
          () => { void transfer("attach_artifact", artifact); });
        const download = iconButton(() => t("Export"), "M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5",
          () => { void transfer("export_artifact", artifact); });
        const drag = createNativeArtifactDragButton(() => current() ? { sessionId: sessionId!, artifact: artifact.ref } : undefined);
        for (const control of [attach, download, drag]) {
          if (!control) continue;
          control.dataset.artifactTransfer = ""; actions.append(control);
        }
      }
      let syncFavoriteButton: (() => void) | undefined;
      let invalidateFavorite: (() => void) | undefined;
      let favoriteId: string | undefined;
      let favoritePending = false;
      let favoriteRead: AbortController | undefined;
      let favoriteDirty = false;
      if (ref.kind !== "device-parameters") {
        const ownedRef = { kind: ref.kind, id: ref.id };
        const owner = sessionId!;
        const favoriteStatus = () => t(favoriteId ? "Remove from Library" : "Save to Library");
        const canUpdate = () => current(owner) && scope === "chat" && card.isConnected;
        const readFavorite = async () => {
          favoriteDirty = false;
          favoriteRead?.abort();
          const controller = new window.AbortController(); favoriteRead = controller;
          try {
            const result = await libraryRequest({ action: "status", sessionId: owner, artifact: ownedRef }, controller.signal);
            if (favoriteRead === controller && canUpdate()) favoriteId = "favoriteId" in result ? result.favoriteId : undefined;
          } catch { /* The action can retry when status is unavailable. */ }
          finally { if (favoriteRead === controller) { favoriteRead = undefined; syncFavorite(); } }
        };
        const favoriteButton = iconButton(favoriteStatus, "M6 3h12v18l-6-4-6 4z", async () => {
          if (!canUpdate() || favoritePending || operationPending()) return;
          if (favoriteId && !await confirmLibraryRemoval(owner, artifact.label, favoriteButton)) return;
          if (!canUpdate() || favoritePending || operationPending()) return;
          favoritePending = true; syncFavorite();
          actionStatus.hidden = true;
          try {
            const result = await libraryRequest(favoriteId ? { action: "remove", sessionId: owner, id: favoriteId }
              : { action: "favorite", sessionId: owner, artifact: ownedRef });
            if (!("removed" in result) && !("favoriteId" in result)) throw new Error(t("The Library operation could not finish. Try again."));
          } catch (error) {
            if (canUpdate()) {
              actionStatus.hidden = false;
              bindings.text(actionStatus, () => error instanceof Error ? error.message : t("The Library operation could not finish. Try again."));
            }
          } finally {
            favoritePending = false;
            if (canUpdate()) void readFavorite();
            syncFavorite();
          }
        });
        actions.append(favoriteButton);
        function syncFavorite() {
          if (favoriteDirty && visible && canUpdate() && !favoritePending && !favoriteRead) void readFavorite();
          bindIconLabel(favoriteButton, favoriteStatus);
          favoriteButton.setAttribute("aria-pressed", String(Boolean(favoriteId)));
          favoriteButton.disabled = favoritePending || Boolean(favoriteRead) || operationPending();
        }
        syncFavoriteButton = syncFavorite;
        invalidateFavorite = () => {
          favoriteDirty = true;
          favoriteRead?.abort(); favoriteRead = undefined;
          syncFavorite();
        };
        void readFavorite();
      }
      const parameterView = artifact.ref.kind === "device-parameters" ? createParameterArtifactView(parameterDependencies(sessionId!), artifact) : undefined;
      if (parameterView) card.append(parameterView.element);
      if (artifact.tool) card.append(element("p", "field-hint", artifact.tool.description));
      const toolSource = artifact.ref.kind === "tool" ? artifact.ref.id : artifact.toolRun?.name ? artifact.toolRun.toolArtifactId : undefined;
      if (toolSource) {
        const open = button(artifact.ref.kind === "tool" ? "Open tool" : "Open source tool", () => {
          if (!current() || operationPending() || !deps.openTool) return;
          pending = true; syncBusy(); open.disabled = true;
          void deps.openTool({ sessionId: sessionId!, toolArtifactId: toolSource }).then(completed => {
            actionStatus.hidden = completed; bindings.text(actionStatus, () => completed ? "" : t("The tool could not open. Try again."));
          }, () => { actionStatus.hidden = false; bindings.text(actionStatus, () => t("The tool could not open. Try again.")); }).finally(() => { pending = false; syncBusy(); });
        }); toolOpen = open; actions.append(open);
      }
      if (artifact.toolRun?.name) card.append(element("p", "field-hint", `${artifact.toolRun.name} · v${artifact.toolRun.version}`));
      if (artifact.ref.kind === "score") {
        scoreOpen = button("Open score editor", () => {
          if (!current() || operationPending() || !deps.openScore) return;
          const owner = sessionId!, ref = { ...artifact.ref }, attempt = ++serial;
          pending = true; syncBusy();
          void deps.openScore({ sessionId: owner, artifactId: ref.id }).then(opened => {
            if (!current(owner) || !card.isConnected) return;
            actionStatus.hidden = opened; bindings.text(actionStatus, () => opened ? "" : t("The score editor could not open. Try again."));
          }, () => { if (current(owner) && card.isConnected) { actionStatus.hidden = false; bindings.text(actionStatus, () => t("The score editor could not open. Try again.")); } })
            .finally(() => { if (attempt === serial) { pending = false; syncBusy(); } });
        }); actions.append(scoreOpen);
      }
      let diff: ReturnType<typeof createMidiArtifactDiffView | typeof createScoreArtifactDiffView> | undefined;
      let midiPreview: HTMLElement | undefined;
      if (artifact.audio) {
        card.append(audioHeading(artifact.audio));
        player = deps.createAudioPlayer(sessionId!, { ...artifact.audio, fileName: artifact.label }, deps.audioUrl(sessionId!, artifact.ref.id));
        card.append(player.element);
        const importAudio = button("Prepare import", () => {
          if (!current()) return;
          void deps.useInChat(t("Import saved audio {reference} into Live. Destination and start beat:", { reference: artifact.ref.id }));
        });
        importAudio.classList.add("artifact-import"); importRecord.append(importAudio);
      }
      if (artifact.midi) {
        const midi = artifact.midi;
        midiPreview = element("div", "artifact-midi-preview-section"); card.append(midiPreview);
        const heading = element("h3", "artifact-preview-heading", () => t("MIDI preview"));
        const metadata = element("div", "");
        midiSummary = element("p", "field-hint"); metadata.append(midiSummary);
        if (midi.parts.length > 1) {
          const label = element("label", "artifact-preview-part"); label.append(element("span", "", () => t("Preview part")));
          partSelect = element("select", "");
          const all = element("option", "", () => t("All source parts")); all.value = ""; partSelect.append(all);
          for (const part of midi.parts) {
            const option = element("option", "", () => `${part.sourceTrackName || `${t("Track")} ${part.sourceTrackIndex + 1}`} · ${t("Channel")} ${part.channel}`);
            option.value = part.id; partSelect.append(option);
          }
          partSelect.addEventListener("change", () => { void readPart(); }); label.append(partSelect); metadata.append(label, previewStatus, retryPreview);
        }
        pianoRoll = createMidiPreview({ id: `midi-preview-${artifact.ref.id}`, label: () => t("Saved MIDI note preview"), title: () => artifactLabel(artifact), heading, metadata,
          async onViewChange() {
            if (normalizePreviewPart()) readPart(); else update(artifact);
            let pending: Promise<void>;
            do { pending = partReady; await pending; } while (pending !== partReady);
          } });
        midiPreview.append(pianoRoll.element);
        omitted = element("p", "field-hint"); midiPreview.append(omitted);
        const parts = element("details", "artifact-details"); parts.append(element("summary", "", () => t("Source parts")));
        const partList = element("div", "detail-scroll-region"); partList.tabIndex = 0; partList.setAttribute("role", "region");
        bindings.attribute(partList, "aria-label", () => t("Source parts"));
        for (const part of midi.parts) partList.append(element("p", "field-hint", () => `${part.sourceTrackIndex + 1} · ${part.sourceTrackName || "MIDI"} · ${t("Channel")} ${part.channel} · ${part.noteCount} · ${part.durationBeats}`));
        parts.append(partList);
        const add = button("Import into Live", () => {
          if (!current() || busy || operationPending()) return;
          deps.resultActions.openMidiImport({ sessionId: sessionId!, artifacts: [{ artifactRef: artifact.ref.id, label: artifactLabel(artifact) }],
            ...(partSelect?.value ? { initialPartId: partSelect.value } : {}),
            onComplete(completed) {
              if (!current() || !visible || !card.isConnected) return;
              actionStatus.hidden = completed;
              bindings.text(actionStatus, () => completed ? "" : t("MIDI import did not complete. Review the Session result before retrying."));
              const focused = document.activeElement;
              if ((focused === add || focused === document.body) && !card.hidden && !detail.closest("[inert]")) detail.focus({ preventScroll: true });
              void read();
            },
          });
        }); add.dataset.artifactWrite = "";
        add.classList.add("artifact-import"); importRecord.append(add); card.append(parts);
      }
      const provenance = element("details", "artifact-details artifact-provenance");
      provenance.append(element("summary", "", () => t("Source")), source);
      const parentLabel = element("p", "field-hint"); provenance.append(parentLabel);
      const generation = element("details", "artifact-details"); generation.append(element("summary", "", () => t("Generation parameters")));
      const tool = element("p", "field-hint");
      const parameters = element("pre", "");
      const shortened = element("p", "field-hint", () => t("Showing a summary. Full settings are available in the conversation history."));
      generation.append(tool, parameters, shortened); provenance.append(generation); card.append(provenance);
      const history = element("details", "artifact-details artifact-history"); history.append(element("summary", "", () => t("Operation history")));
      const records = element("div", "artifact-history-records"); history.append(records); card.append(history);
      let historyIdentity = "";
      function renderHistory(value: SessionArtifact) {
        const identity = JSON.stringify([value.history, value.versions, document.documentElement.lang]);
        if (historyIdentity === identity) return;
        historyIdentity = identity; records.replaceChildren();
        for (const record of value.history ?? []) {
          const row = element("div", "artifact-history-entry");
          const time = element("time", "", new Intl.DateTimeFormat(document.documentElement.lang || undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(record.createdAt)));
          time.dateTime = record.createdAt;
          const operation = element("span", "", () => t(record.action === "parameters" ? "Parameter application" : "Import"));
          const version = value.versions?.find((entry) => entry.id === record.artifact.id);
          const reference = isDeleted(record.artifact)
            ? element("span", "", () => t("Deleted artifact"))
            : button(version ? `v${version.number} · ${version.label}` : value.label, () => { void rows.get(groupKey(value))?.browse(record.artifact.id); });
          reference.className = "artifact-history-version"; reference.dataset.historyVersion = record.artifact.id;
          const outcome = element("span", "artifact-history-outcome", () => [t(record.status), record.target].filter(Boolean).join(" · "));
          row.append(time, operation, reference, outcome); records.append(row);
        }
        if (!records.childElementCount) records.append(element("p", "field-hint", () => t("No recorded operations.")));
      }
      function update(value: SessionArtifact) {
          artifact = value; bindings.text(source, () => t(value.sourceLabel)); renderHistory(value);
          if (value.score?.document) {
            if (scorePreview) scorePreview.update(value.score.document, value.label);
            else {
              const readOriginal = (value.score.original || value.score.originals) && deps.originalScoreUrl ? scoreOriginal : undefined;
              scorePreview = createSavedScorePreview(value.score.document, value.label, readOriginal, value.score.originals,
                scoreDownloads(scoreOwner,'artifact',ref.id),async(sourceId,signal)=>{
                  const result=await deps.readArtifact({sessionId:scoreOwner,artifact:ref,sourceId},signal);
                  if(!isSessionArtifactDetail(result)||result.sessionId!==scoreOwner||result.artifact.ref.id!==ref.id||!result.artifact.score?.document)throw Error(t('Saved version is unavailable.'));
                  return result.artifact.score.document;
                });
              card.insertBefore(scorePreview.element, provenance);
            }
          }
          if (normalizePreviewPart()) { void readPart(); return; }
          if (toolOpen && toolSource) toolOpen.hidden = isDeleted({ kind: "tool", id: toolSource });
          const latestImport = value.history?.find((record) => record.action === "import");
          const importedVersion = value.versions?.find((version) => version.id === latestImport?.artifact.id);
          bindings.text(importSummary, () => latestImport ? `${importedVersion ? `v${importedVersion.number} · ${importedVersion.label} · ` : ""}${t(latestImport.status)}` : t("No recorded imports."));
          parameterView?.update(value); player?.refreshLocale();
          if (diff) diff.update(value);
          else if ((value.midi || scorePreview) && (value.version?.derivedFromId || value.versions?.some(version => version.id !== value.ref.id))) {
            const common = { sessionId: scoreOwner, artifact: value,
              isCurrent: () => current(scoreOwner) && card.isConnected && !cardSuspended };
            diff = scorePreview
              ? createScoreArtifactDiffView({ ...common, preview: scorePreview, read: deps.readScoreArtifactDiff, locate: deps.readScoreArtifactDiffLocation })
              : createMidiArtifactDiffView({ ...common, read: deps.readMidiArtifactDiff, onToggle: open => { midiPreview!.hidden = open; } });
            card.insertBefore(diff.element, scorePreview?.element ?? midiPreview!);
          }
          if (cardSuspended && current() && visible) {
            cardSuspended = false; diff?.resume(); player?.resume();
            if (partSelect?.value && !partPreview && !previewRead) void readPart();
          }
          tool.hidden = !value.generation;
          generation.hidden = !value.generation;
          bindings.text(tool, () => value.generation ? t("Tool: {name}", { name: value.generation.toolName }) : "");
          bindings.text(parameters, () => value.generation?.parameters ?? "");
          shortened.hidden = !value.generation?.parametersTruncated;
          parentLabel.hidden = !value.parent || value.parent.kind === value.ref.kind && value.version?.derivedFromId === value.parent.id;
          if (value.parent) {
            bindings.text(parentLabel, () => t("Source artifact: {name}", { name: sourceLabel(value.parent!) }));
          }
          const midi = previewMidi(value);
          if (pianoRoll && midi) {
            const partId = partSelect?.value ?? "";
            // Keep the viewport on metadata/locale refresh; a different part starts at its notes.
            if (!previewLoading && !previewError) { pianoRoll.update(midi, plottedPartId !== partId); plottedPartId = partId; }
            for (const region of [pianoRoll.content, pianoRoll.displayControls]) {
              region.style.visibility = previewLoading ? "hidden" : "";
              region.hidden = Boolean(previewError);
            }
            previewStatus.hidden = !previewLoading && !previewError;
            bindings.text(previewStatus, () => previewLoading ? t("Loading MIDI part…") : previewError);
            retryPreview.hidden = !previewError;
            bindings.text(midiSummary!, () => midiPreviewSummary(midi));
            omitted!.hidden = previewLoading || Boolean(previewError) || !midi.omittedNoteCount;
            bindings.text(omitted!, () => t("{count} notes omitted from this preview.", { count: String(midi.omittedNoteCount) }));
          }
      }
      return { element: card, update,
        syncBusy() { syncFavoriteButton?.(); parameterView?.setBusy(busy || operationPending()); if (toolOpen) toolOpen.disabled = busy || operationPending(); if (scoreOpen) scoreOpen.disabled = busy || operationPending(); },
        invalidateLibrary() { invalidateFavorite?.(); },
        invalidateParameters() { parameterView?.invalidate(); },
        notify(message?: LocalizedText) { actionStatus.hidden = message === undefined; if (message !== undefined) bindings.text(actionStatus, message); },
        pause() { cardSuspended = true; diff?.dispose(); player?.suspend(); parameterView?.suspend(); scorePreview?.suspend(); },
        suspend() {
          cardSuspended = true; player?.suspend(); parameterView?.suspend(); diff?.dispose();
          scorePreview?.suspend();
          previewRead?.abort(); previewRead = undefined; previewLoading = false;
        },
        dispose() { previewRead?.abort(); favoriteRead?.abort(); diff?.dispose(); parameterView?.dispose(); player?.dispose(); pianoRoll?.dispose(); scorePreview?.dispose(); card.remove(); },
      };
  }
  function createRow(initial: SessionArtifact) {
    let head = initial;
    let artifact = initial;
    let opened = false;
    let card: ReturnType<typeof createCard> | undefined;
    let cardKey = "";
    let versionRead: AbortController | undefined;
    let menuScope: AbortController | undefined;
    let stopPositioning: (() => void) | undefined;
    let confirmation: AbortController | undefined;
    const owner = sessionId!;
    const key = groupKey(initial);
    const needsDetail = (value: SessionArtifact) => value.ref.kind === "score" ? !value.score?.document : Boolean(value.midi &&
      (value.midi.omittedNoteCount || value.midi.notationTiming === undefined));
    function retainCompleteDetail(value: SessionArtifact) {
      if (artifact.ref.id === value.ref.id && artifact.score?.document && value.score && artifact.score.documentRevision === value.score.documentRevision) {
        return { ...value, score: { ...value.score, document: artifact.score.document } };
      }
      return artifact.ref.id === value.ref.id && artifact.midi?.omittedNoteCount === 0
        ? { ...value, midi: artifact.midi } : value;
    }
    const row = element("article", "artifact-item");
    const expand = button(initial.version?.groupLabel ?? initial.label, () => {
      activate(key); showCatalog(false); focusDetail();
    });
    expand.className = "artifact-open action-tooltip"; expand.dataset.artifactKey = key;
    const body = element("div", "artifact-body"); body.id = `artifact-group-${initial.ref.kind}-${initial.version?.groupId ?? initial.ref.id}`;
    expand.setAttribute("aria-controls", body.id);
    const heading = element("header", "artifact-detail-heading");
    const title = element("h2", "");
    const description = element("p", "field-hint");
    const headingText = element("div", "artifact-detail-heading-text"); headingText.append(title, description);
    const actions = element("div", "artifact-menu-shell");
    const more = iconButton(() => t("Artifact actions"), "M5 12h.01M12 12h.01M19 12h.01");
    more.classList.add("artifact-menu-button");
    more.setAttribute("aria-haspopup", "menu"); more.setAttribute("aria-expanded", "false");
    bindings.attribute(more, "aria-label", () => t("Artifact actions"));
    const menu = element("div", "artifact-action-menu");
    menu.id = body.id + "-actions"; menu.setAttribute("role", "menu"); menu.hidden = true;
    more.id = menu.id + "-trigger"; more.setAttribute("aria-controls", menu.id);
    menu.setAttribute("aria-labelledby", more.id);
    const hasVersions = () => (head.versions?.length ?? 0) > 1;
    const deleteVersion = deleteItem(() => t("Delete this version"), "version");
    const deleteGroup = deleteItem(() => t(hasVersions() ? "Delete entire artifact" : "Delete artifact"), "group");
    menu.append(deleteVersion, deleteGroup);
    actions.append(more, menu); heading.append(headingText, actions);
    const toolbar = element("div", "artifact-version-toolbar");
    const label = element("label", "artifact-version-field"); label.append(element("span", "", () => t("Version")));
    const version = element("select", "artifact-version-select"); label.append(version);
    const awaitingVersion = () => Boolean(versionRead && (version.value || artifact.ref.id) !== artifact.ref.id || artifact.midi?.omittedNoteCount);
    const ancestry = element("p", "field-hint artifact-version-source");
    const primary = button("Default", () => {
      if (!artifact.version || awaitingVersion()) return;
      void select({ action: "primary", group: { kind: artifact.ref.kind, id: artifact.version.groupId },
        candidate: artifact.primary && artifactKey(artifact.primary) === artifactKey(artifact.ref) ? null : artifact.ref }, artifact);
    });
    primary.classList.add("artifact-primary"); primary.dataset.artifactWrite = "";
    toolbar.append(label, primary);
    const readStatus = element("p", "field-hint artifact-version-status"); readStatus.setAttribute("role", "status"); readStatus.hidden = true;
    const retryRead = button("Retry preview", () => { void readVersion(artifact.ref.id); });
    retryRead.classList.add("artifact-version-retry"); retryRead.hidden = true;
    body.append(heading, toolbar, readStatus, retryRead); row.append(expand);
    function deleteItem(label: () => string, scope: DeleteScope) {
      const item = element("button", "danger-text", label); item.type = "button"; item.tabIndex = -1;
      item.setAttribute("role", "menuitem"); item.dataset.artifactDelete = scope;
      item.addEventListener("click", () => { void confirmDeletion(scope); });
      return item;
    }
    function closeMenu(restoreFocus = false) {
      if (!menuScope) return;
      menuScope.abort(); menuScope = undefined;
      stopPositioning?.(); stopPositioning = undefined;
      menu.hidden = true; more.setAttribute("aria-expanded", "false");
      if (restoreFocus) more.focus({ preventScroll: true });
    }
    function menuItems() { return [...menu.querySelectorAll<HTMLButtonElement>("button:not([hidden])")]; }
    function openMenu() {
      if (more.disabled || menuScope) return;
      const controller = new window.AbortController(); menuScope = controller;
      menu.hidden = false; more.setAttribute("aria-expanded", "true");
      const closeOutside = (event: Event) => { if (!actions.contains(event.target as Node)) closeMenu(); };
      document.addEventListener("click", closeOutside, { signal: controller.signal });
      document.addEventListener("focusin", closeOutside, { signal: controller.signal });
      detail.addEventListener("scroll", () => closeMenu(), { signal: controller.signal });
      stopPositioning = autoUpdate(more, menu, () => {
        void computePosition(more, menu, { strategy: "fixed", placement: "bottom-end",
          middleware: [offset(4), flip({ padding: 6 }), shift({ padding: 6 })],
        }).then(({ x, y }) => { if (menuScope === controller) Object.assign(menu.style, { left: `${x}px`, top: `${y}px` }); });
      });
      menuItems()[0]?.focus({ preventScroll: true });
    }
    more.addEventListener("click", () => { if (menuScope) closeMenu(true); else openMenu(); });
    actions.addEventListener("keydown", (event) => {
      if (!menuScope) {
        if (event.target === more && event.key === "ArrowDown" && !more.disabled) { event.preventDefault(); openMenu(); }
        return;
      }
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeMenu(true); return; }
      const items = menuItems();
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : event.key === "ArrowDown"
        ? (index + 1) % items.length : event.key === "ArrowUp" ? (index - 1 + items.length) % items.length : undefined;
      if (next === undefined) return;
      event.preventDefault(); items[next]?.focus({ preventScroll: true });
    });
    async function confirmDeletion(deletionScope: DeleteScope) {
      if (!opened || !current(owner) || !visible || !menuScope || more.disabled) return;
      closeMenu(true);
      const selected = artifact;
      const controller = new window.AbortController(); confirmation = controller;
      const versionOnly = deletionScope === "version";
      const multipleVersions = hasVersions();
      const name = versionOnly ? artifactLabel(selected) : head.version?.groupLabel ?? head.label;
      const accepted = await deps.confirmAction({
        title: () => t(versionOnly ? "Delete this version?" : "Delete artifact?"),
        message: () => t(versionOnly || !multipleVersions
          ? "“{name}” will be permanently deleted from this chat. Library favorites and material imported into Live are kept."
          : "All versions of “{name}” will be permanently deleted from this chat. Library favorites and material imported into Live are kept.", { name }),
        acceptLabel: () => t("Delete"), danger: true, signal: controller.signal,
      });
      if (confirmation === controller) confirmation = undefined;
      if (!accepted || controller.signal.aborted || !current(owner) || !opened || !visible || more.disabled) return;
      const attempt = ++serial; pending = true; syncBusy();
      readStatus.hidden = true;
      let error: DeleteError | undefined;
      function showFailure() {
        if (!current(owner) || !opened || artifactKey(artifact.ref) !== artifactKey(selected.ref)) return;
        readStatus.hidden = false;
        bindings.text(readStatus, () => typeof error === "function" ? error() : typeof error === "string" ? t(error) : error
          ? window.LiveSmithI18n?.format(error) ?? formatUiMessage(error) : t("Could not delete the artifact. Try again."));
      }
      try {
        if (!await deps.remove({ sessionId: owner, artifact: selected.ref, scope: deletionScope }, (message) => { error = message; })) showFailure();
      } catch { showFailure(); }
      finally {
        if (attempt === serial) {
          pending = false; syncBusy();
          if (current(owner) && searchTimer === undefined) void read();
        }
      }
    }
    function cancelConfirmation() { confirmation?.abort(); confirmation = undefined; }
    function cancelRead() { versionRead?.abort(); versionRead = undefined; version.value = artifact.ref.id; readStatus.hidden = true; retryRead.hidden = true; }
    function syncRowBusy() {
      more.disabled = primary.disabled = operationPending() || busy || awaitingVersion();
      if (more.disabled) closeMenu();
      card?.syncBusy();
    }
    function render() {
      syncRowBusy();
      const versions = head.versions ?? [];
      const versionCount = head.versions?.length ?? 1;
      const name = head.version?.groupLabel ?? head.label;
      expand.replaceChildren(element("strong", "artifact-work-name", name), element("span", "artifact-work-meta", () =>
        `${t(artifactKindLabel(head.ref.kind))} · ${t(versionCount === 1 ? "{count} version" : "{count} versions", { count: String(versionCount) })}`));
      if (head.deviceParameters) expand.append(element("span", "artifact-work-target", `${head.deviceParameters.target.trackName} · ${head.deviceParameters.target.deviceName}`));
      expand.dataset.tooltip = name;
      expand.setAttribute("aria-label", name); expand.setAttribute("aria-current", String(opened));
      expand.setAttribute("aria-expanded", String(opened)); body.hidden = !opened;
      if (!opened) return;
      bindings.text(title, name);
      bindings.text(description, () => head.deviceParameters ? `${t("Parameters")} · ${head.deviceParameters.target.trackName} · ${head.deviceParameters.target.deviceName}` : t(artifactKindLabel(head.ref.kind)));
      deleteVersion.hidden = !hasVersions();
      bindings.text(deleteGroup, () => t(hasVersions() ? "Delete entire artifact" : "Delete artifact"));
      const selectedId = versionRead ? version.value : artifact.ref.id;
      const previousOptions = [...version.options].map((option) => `${option.value}:${option.textContent}`).join("\n");
      const entries = versions.map((entry) => ({ value: entry.id, text: `v${entry.number} · ${entry.label}${head.primary?.id === entry.id ? ` · ${t("Default")}` : ""}` }));
      if (previousOptions !== entries.map((entry) => `${entry.value}:${entry.text}`).join("\n")) {
        version.replaceChildren(...entries.map((entry) => { const option = element("option", "", entry.text); option.value = entry.value; return option; }));
      }
      version.value = selectedId;
      toolbar.hidden = !artifact.version;
      const isPrimary = artifact.primary && artifactKey(artifact.primary) === artifactKey(artifact.ref);
      bindings.text(primary, () => t("Default"));
      bindings.attribute(primary, "title", () => t(isPrimary ? "Use latest as default" : "Set default"));
      primary.setAttribute("aria-pressed", String(Boolean(isPrimary)));
      label.hidden = false;
      const parent = versions.find((entry) => entry.id === artifact.version?.derivedFromId);
      bindings.text(ancestry, () => artifact.version?.derivedFromId
        ? parent ? t("v{version} · based on v{base}", { version: String(artifact.version.number), base: String(parent.number) }) : t("Source version unavailable")
        : artifact.version ? t(artifact.version.number === 1 ? "v{version} · original" : "v{version} · alternative", { version: String(artifact.version.number) }) : "");
      if (awaitingVersion()) {
        if (card) { card.pause(); card.element.hidden = true; } return;
      }
      const identity = artifactKey(artifact.ref);
      if (!card || cardKey !== identity) { card?.dispose(); card = createCard(artifact); cardKey = identity; card.element.querySelector(".artifact-provenance")!.append(ancestry); body.append(card.element); }
      card.element.hidden = false; card.update(artifact); syncBusy();
    }
    async function readVersion(id: string) {
      if (!opened || !current(owner) || isDeleted({ kind: artifact.ref.kind, id })) return;
      if (id !== artifact.ref.id) { closeMenu(); cancelConfirmation(); }
      versionRead?.abort(); versionRead = undefined; readStatus.hidden = true; retryRead.hidden = true;
      if (id === artifact.ref.id && !needsDetail(artifact)) { render(); return; }
      if (id === head.ref.id && !needsDetail(head)) { artifact = head; render(); return; }
      const controller = new window.AbortController(); versionRead = controller;
      readStatus.hidden = false; bindings.text(readStatus, () => t("Loading version…")); render();
      try {
        const result = await deps.readArtifact({ sessionId: owner, artifact: { kind: artifact.ref.kind, id } }, controller.signal);
        if (!current(owner) || !row.isConnected || versionRead !== controller || isDeleted({ kind: artifact.ref.kind, id })) return;
        if (!isSessionArtifactDetail(result) || result.sessionId !== owner || result.artifact.ref.id !== id || groupKey(result.artifact) !== key) throw new Error(t("Saved version is unavailable."));
        artifact = { ...result.artifact, ...(head.versions ? { versions: head.versions } : {}) };
        if (head.primary) artifact.primary = head.primary; else delete artifact.primary;
        readStatus.hidden = true;
      } catch (error) {
        if (!current(owner) || !row.isConnected || versionRead !== controller) return;
        bindings.text(readStatus, () => error instanceof Error ? error.message : t("Saved version is unavailable."));
        retryRead.hidden = !needsDetail(artifact);
      } finally {
        if (current(owner) && row.isConnected && versionRead === controller) { versionRead = undefined; render(); }
      }
    }
    version.addEventListener("change", () => { void readVersion(version.value); });
    return { element: row, artifact: () => artifact, syncBusy: syncRowBusy,
      update(value: SessionArtifact) {
        const previousId = artifact.ref.id;
        head = value;
        if (artifact.ref.id === value.ref.id) {
          artifact = retainCompleteDetail(value);
        } else if (value.versions && !value.versions.some((entry) => entry.id === artifact.ref.id)) {
          cancelConfirmation(); artifact = value;
        }
        else artifact = { ...artifact, history: value.history ?? [], ...(value.versions ? { versions: value.versions } : {}) };
        if (value.primary) artifact.primary = value.primary; else delete artifact.primary;
        render();
        if (opened && artifact.ref.id !== previousId && needsDetail(artifact)) void readVersion(artifact.ref.id);
      },
      open(value?: SessionArtifact) { if (opened && !value) return; closeMenu(); cancelConfirmation(); cancelRead(); artifact = retainCompleteDetail(value ?? head); opened = true; detail.replaceChildren(body); render();
        if (needsDetail(artifact)) void readVersion(artifact.ref.id);
      },
      close() { opened = false; closeMenu(); cancelConfirmation(); cancelRead(); card?.dispose(); card = undefined; cardKey = ""; body.remove(); render(); },
      browse(id: string) { focusDetail(); return readVersion(id); },
      notify(message?: LocalizedText) { card?.notify(message); },
      invalidateLibrary() { card?.invalidateLibrary(); },
      invalidateParameters() { card?.invalidateParameters(); },
      suspend() { closeMenu(); cancelConfirmation(); cancelRead(); card?.suspend(); },
      resume() {
        if (!opened) return;
        render();
        if (needsDetail(artifact) && !versionRead) void readVersion(artifact.ref.id);
      },
      dispose() { closeMenu(); cancelConfirmation(); cancelRead(); card?.dispose(); body.remove(); row.remove(); },
    };
  }
  function activate(key: string, value?: SessionArtifact) {
    if (selectedKey !== key) {
      revealRead?.abort(); revealRead = undefined;
      if (selectedKey) rows.get(selectedKey)?.close();
      selectedKey = key; detail.scrollTop = 0;
    }
    rows.get(key)?.open(value);
  }
  function availableArtifact(value: SessionArtifact): SessionArtifact | undefined {
    if (isDeleted(value.ref)) return;
    if (!value.versions || !deletedArtifacts.size) return value;
    const versions = value.versions.filter(entry => !isDeleted({ kind: value.ref.kind, id: entry.id }));
    if (versions.length === value.versions.length) return value;
    const available = { ...value, versions };
    if (available.primary && isDeleted(available.primary)) delete available.primary;
    return available;
  }
  function renderSnapshot(deferSelection = false) {
    syncCaptureCategory();
    const current = currentPage();
    previous.hidden = next.hidden = !current || current.total <= 24;
    previous.disabled = !current?.offset; next.disabled = !current || current.offset + 24 >= current.total;
    if (scope === "library") { renderMaterials(); syncBusy(); return; }
    const page = snapshot?.artifacts.flatMap(entry => availableArtifact(entry) ?? []) ?? [];
    const revealed = revealedArtifact && availableArtifact(revealedArtifact);
    const entries = revealed && !page.some((entry) => groupKey(entry) === groupKey(revealed)) ? [revealed, ...page] : page;
    const present = new Set(entries.map(groupKey));
    for (const [key, row] of rows) if (!present.has(key)) { row.dispose(); rows.delete(key); }
    let position = choices.firstElementChild;
    for (const artifact of entries) {
      const key = groupKey(artifact);
      let row = rows.get(key);
      if (!row) { row = createRow(artifact); rows.set(key, row); }
      if (row.element !== position) choices.insertBefore(row.element, position);
      position = row.element.nextElementSibling; row.update(artifact);
    }
    if (selectedKey && rows.has(selectedKey)) {
      activate(selectedKey);
    } else if (selectedKey && deferSelection) {
      detail.replaceChildren(emptyDetail);
    } else {
      selectedKey = undefined;
      const first = entries[0];
      if (first) activate(groupKey(first)); else detail.replaceChildren(emptyDetail);
    }
    syncBusy();
  }
  retryList.addEventListener("click", () => { void read(); });
  load.addEventListener("click", () => { void read(); });
  function changePage(offset: number) {
    revealedArtifact = undefined;
    if (scope === "library") { clearMaterialPreview(true); detail.replaceChildren(emptyDetail); }
    void read(offset);
  }
  previous.addEventListener("click", () => changePage(Math.max(0, (currentPage()?.offset ?? 0) - 24)));
  next.addEventListener("click", () => changePage((currentPage()?.offset ?? 0) + 24));
  search.addEventListener("input", () => changeQuery());
  search.addEventListener("compositionstart", () => {
    composing = true; cancelSearchTimer();
    if (materialPassagePreview) { clearMaterialPreview(true); detail.replaceChildren(emptyDetail); queryNeedsRead = true; }
  });
  search.addEventListener("compositionend", () => { composing = false; changeQuery(); });
  search.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.isComposing || composing || !search.value) return;
    event.preventDefault(); event.stopPropagation(); search.value = ""; changeQuery(true);
  });
  window.addEventListener("pagehide", () => {
    pageSuspended = true; revealRead?.abort(); revealRead = undefined; clearMaterialPreview();
    cancelListRead(); captureView?.suspend(); for (const row of rows.values()) row.suspend();
  });
  window.addEventListener("pageshow", (event) => {
    pageSuspended = false;
    if (!event.persisted || !visible) return;
    for (const row of rows.values()) row.resume();
    void read(); if (!capture.hidden && capture.open) captureView?.update();
  });
  function resetFilters() {
    search.value = ""; composing = false; listIntent = { query: "", kind: undefined, offset: 0 };
    for (const filter of filters.querySelectorAll<HTMLButtonElement>("button")) filter.setAttribute("aria-pressed", String(filter.dataset.artifactKind === ""));
    queryNeedsRead = true; changeQuery(true);
  }
  function showArtifact(value: SessionArtifact) {
    const available = availableArtifact(value);
    if (!available) return;
    setScope("chat", false);
    if (listIntent.query || search.value || listIntent.kind) resetFilters();
    revealedArtifact = available; renderSnapshot(); activate(groupKey(available), available);
    showCatalog(false); focusDetail();
  }
  return {
    render() {
      if (bindings.refresh(content)) { materialPlayer?.refreshLocale(); materialMidiPreview?.refresh(); materialScorePreview?.refresh(); materialPassagePreview?.refresh(); renderSnapshot(); }
      const state = deps.getState();
      const nextDeleted = (state.deletedArtifacts ?? []).map(artifactKey);
      const deletedKey = JSON.stringify(nextDeleted);
      const deletionsChanged = deletedKey !== deletedArtifactsKey;
      if (deletionsChanged) { deletedArtifacts = new Set(nextDeleted); deletedArtifactsKey = deletedKey; }
      if (sessionId !== state.activeSessionId) {
        revealRead?.abort(); revealRead = undefined;
        captureView?.dispose(); captureView?.element.remove(); captureView = undefined; capture.open = false;
        cancelSearchTimer(); cancelListRead(); listIntent = { query: "", kind: undefined, offset: 0 }; search.value = ""; composing = false; queryNeedsRead = false;
        for (const filter of filters.querySelectorAll<HTMLButtonElement>("button")) filter.setAttribute("aria-pressed", String(filter.dataset.artifactKind === ""));
        serial++; pending = false; sessionId = state.activeSessionId;
        clearMaterialPreview(true); libraryPage = undefined; snapshot = undefined; revealedArtifact = undefined;
        bindings.text(status, ""); status.hidden = true; feedback.hidden = true; renderSnapshot();
        if (visible) void read();
      } else if (deletionsChanged && scope === "chat") {
        const focused = document.activeElement;
        const selected = selectedKey ? rows.get(selectedKey)?.artifact() : undefined;
        if (revealedArtifact && isDeleted(revealedArtifact.ref)) revealedArtifact = undefined;
        renderSnapshot(visible);
        if (visible && selected && isDeleted(selected.ref) && !detail.closest("[inert]") &&
            (focused === document.body || !focused?.isConnected)) detail.focus({ preventScroll: true });
        if (visible && !pending) void read();
      }
      panel.hidden = !sessionId; launcher.disabled = !sessionId; syncBusy();
    },
    showAll() {
      if (listIntent.query || search.value || listIntent.kind || listIntent.offset || revealedArtifact || listRead) resetFilters();
      else if (visible) void read();
    },
    openArtifact(value: SessionArtifact) {
      showArtifact(value);
    },
    invalidateLibrary() {
      for (const row of rows.values()) row.invalidateLibrary();
      if (scope === "library" && visible) { void read(); }
    },
    invalidateParameters(owner: string) {
      if (owner !== sessionId || !current(owner)) return;
      captureView?.invalidate(); for (const row of rows.values()) row.invalidateParameters();
      if (visible) void read();
    },
    setBusy(value: boolean) { busy = value; syncBusy(); },
    setVisible(value: boolean) {
      const opening = value && !visible;
      visible = value;
      if (opening) for (const row of rows.values()) row.resume();
      if (opening) void read();
      if (opening && !capture.hidden && capture.open) captureView?.update();
      if (!visible) {
        cancelSearchTimer(); cancelListRead(); revealRead?.abort(); revealRead = undefined; clearMaterialPreview();
        captureView?.suspend(); for (const row of rows.values()) row.suspend();
      }
    },
  };
}
function createArtifactLibrary(deps: Dependencies) {
  let view: ReturnType<typeof createArtifactLibraryView> | undefined;
  let busy = false;
  return {
    render() {
      if (!view) { view = createArtifactLibraryView(deps); view.setBusy(busy); }
      view.render();
    },
    showAll() {
      if (!view) { view = createArtifactLibraryView(deps); view.setBusy(busy); view.render(); }
      view.showAll();
    },
    openArtifact(value: SessionArtifact) {
      if (!view) { view = createArtifactLibraryView(deps); view.setBusy(busy); view.render(); }
      view.openArtifact(value);
    },
    setBusy(value: boolean) { busy = value; view?.setBusy(value); },
    invalidateLibrary() { view?.invalidateLibrary(); },
    invalidateParameters(owner: string) { view?.invalidateParameters(owner); },
    setVisible(value: boolean) {
      if (!view) { view = createArtifactLibraryView(deps); view.setBusy(busy); view.render(); }
      view.setVisible(value);
    },
  };
}
window.LiveSmithFactories = window.LiveSmithFactories || {};
window.LiveSmithFactories.createArtifactLibrary = createArtifactLibrary;
