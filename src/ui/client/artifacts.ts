import { createNativeArtifactDragButton } from "./native-artifact-drag.js";
import "./chat-artifact-preview.js";
import { createMidiPianoRoll } from "./midi-piano-roll.js";
import { createLocaleBindings, type LocalizedText } from "./locale-bindings.js";
import { artifactKey, pendingArtifactParentFromEvents, type ArtifactHistoryEvent, type ArtifactSelection, type ArtifactRef } from "../../agent/artifact-contracts.js";
import type { SessionArtifact, SessionArtifacts, MidiPartPreview } from "../../app/session/session-artifacts.js";
import type { PluginResultActions } from "./plugin-results.js";
import { createMidiArtifactDiffView } from "./midi-artifact-diff-view.js";
import { isMidiPartPreview, isSessionArtifacts, isSessionArtifactDetail } from "./wire-contracts/artifacts.js";
import { MAX_SEARCH_QUERY_LENGTH, normalizeSearchQuery } from "../../app/session/search-contracts.js";
import { createParameterArtifactView } from "./parameter-artifacts.js";
import type { ParameterArtifactRead, ParameterArtifactCommand } from "../../app/parameters/contracts.js";

interface Dependencies {
  getState(): { activeSessionId?: string; events?: ArtifactHistoryEvent[] };
  read(input: { sessionId: string; offset: number; query?: string; kind?: ArtifactRef["kind"] }, signal?: AbortSignal): Promise<unknown>;
  readArtifact(input: { sessionId: string; artifact: ArtifactRef }, signal?: AbortSignal): Promise<unknown>;
  readMidiArtifactDiff(input: { sessionId: string; artifactRef: string; baseArtifactRef?: string }, signal?: AbortSignal): Promise<unknown>;
  readMidiPartPreview(input: { sessionId: string; artifactRef: string; partId: string }, signal?: AbortSignal): Promise<unknown>;
  readDeviceParameters(input: ParameterArtifactRead, signal?: AbortSignal): Promise<unknown>;
  parameterCommand(input: ParameterArtifactCommand): Promise<boolean>;
  select(input: { sessionId: string; selection: ArtifactSelection }): Promise<boolean>;
  transfer(kind: "export_artifact" | "attach_artifact", input: { sessionId: string; artifact: ArtifactRef }): Promise<boolean>;
  openTool?(input: { sessionId: string; toolArtifactId: string }): Promise<boolean>;
  useInChat(text: string): Promise<void>;
  resultActions: PluginResultActions;
  audioUrl(sessionId: string, id: string): string;
  createAudioPlayer(sessionId: string, descriptor: NonNullable<SessionArtifact["audio"]> & { fileName: string }, sourceUrl: string): { element: HTMLElement; media: HTMLAudioElement; suspend(): void; resume(): void; refreshLocale(): void; dispose(): void };
}

function createArtifactLibraryView(deps: Dependencies) {
  const bindings = createLocaleBindings();
  const t = (value: string, params?: Record<string, string>) => window.LiveSmithI18n?.t(value, params) ?? value;
  const panel = document.getElementById("sessionArtifacts")!;
  const launcher = document.getElementById("artifactsShortcut") as HTMLButtonElement;
  let visible = false;
  let pageSuspended = false;
  let revealRead: AbortController | undefined;
  const content = document.getElementById("artifactLibrary")!;
  let sessionId: string | undefined;
  let snapshot: SessionArtifacts | undefined;
  let revealedArtifact: SessionArtifact | undefined;
  let pending = false;
  let listRead: AbortController | undefined;
  let searchTimer: number | undefined;
  let composing = false;
  let query = "";
  let kind: ArtifactRef["kind"] | undefined;
  let selectedKey: string | undefined;
  let queryNeedsRead = false;
  let busy = false;
  let serial = 0;
  let continuationIdentity = "";
  const rows = new Map<string, ReturnType<typeof createRow>>();
  const element = <T extends keyof HTMLElementTagNameMap>(tag: T, className: string, text?: LocalizedText): HTMLElementTagNameMap[T] => {
    const node = document.createElement(tag); node.className = className; if (text !== undefined) bindings.text(node, text); return node;
  };
  const status = element("p", "field-hint"); status.setAttribute("role", "status");
  const controls = element("div", "artifact-controls");
  const searchField = element("label", "artifact-search"); searchField.htmlFor = "artifactSearch";
  searchField.append(element("span", "", () => t("Search artifacts")));
  const search = element("input", "artifact-search-input"); search.type = "search"; search.id = "artifactSearch";
  search.maxLength = MAX_SEARCH_QUERY_LENGTH;
  bindings.attribute(search, "placeholder", () => t("Search names, versions, or sources"));
  searchField.append(search);
  const pages = element("div", "artifact-page-controls");
  const choices = element("div", "artifact-choices");
  const workspace = element("div", "artifact-workspace");
  const catalog = element("aside", "artifact-catalog"); catalog.id = "artifactCatalog";
  const detail = element("section", "artifact-detail"); detail.tabIndex = -1;
  bindings.attribute(detail, "aria-label", () => t("Selected artifact"));
  function focusDetail() { detail.scrollTop = 0; detail.focus({ preventScroll: true }); }
  const emptyDetail = element("p", "field-hint artifact-empty-detail", () => t("Choose an artifact to preview it."));
  const chooser = element("button", "secondary artifact-catalog-toggle", () => t("Browse artifacts")); chooser.type = "button";
  chooser.setAttribute("aria-controls", catalog.id); chooser.setAttribute("aria-expanded", "false");
  function showCatalog(open: boolean) { workspace.classList.toggle("catalog-open", open); chooser.setAttribute("aria-expanded", String(open)); }
  chooser.addEventListener("click", () => showCatalog(!workspace.classList.contains("catalog-open")));
  content.addEventListener("keydown", (event) => { if (event.key === "Escape" && workspace.classList.contains("catalog-open")) { event.preventDefault(); event.stopPropagation(); showCatalog(false); chooser.focus(); } });
  const filters = element("div", "artifact-filters"); filters.setAttribute("role", "group");
  bindings.attribute(filters, "aria-label", () => t("Artifact type"));
  for (const [value, title] of [["", "All"], ["device-parameters", "Parameters"], ["audio", "Audio"], ["midi", "MIDI"], ["tool", "Tools"]] as const) {
    const filter = element("button", "secondary", () => t(title)); filter.type = "button"; filter.dataset.artifactKind = value;
    filter.setAttribute("aria-pressed", String(value === ""));
    filter.addEventListener("click", () => {
      if (kind === (value || undefined)) return;
      kind = value || undefined;
      for (const child of filters.querySelectorAll("button")) child.setAttribute("aria-pressed", String(child === filter));
      queryNeedsRead = true; changeQuery(true);
    });
    filters.append(filter);
  }
  const context = element("p", "field-hint");
  const clear = element("button", "secondary", () => t("Clear next-request source")); clear.type = "button";
  const load = element("button", "secondary", () => t("Refresh artifacts")); load.type = "button";
  const previous = element("button", "secondary", () => t("Previous page")); previous.type = "button";
  const next = element("button", "secondary", () => t("Next page")); next.type = "button";
  previous.hidden = next.hidden = true;
  status.hidden = true;
  const capture = element("details", "artifact-details parameter-capture");
  capture.append(element("summary", "", () => t("Save device parameter snapshot")));
  let captureView: ReturnType<typeof createParameterArtifactView> | undefined;
  const parameterDependencies = (owner: string) => ({ sessionId: owner, isCurrent: () => current(owner) && visible,
    read: deps.readDeviceParameters, command: deps.parameterCommand,
    openArtifact: async (id: string) => {
      if (!current(owner)) return;
      revealRead?.abort(); const controller = new window.AbortController(); revealRead = controller;
      try {
        const result = await deps.readArtifact({ sessionId: owner, artifact: { kind: "device-parameters", id } }, controller.signal);
        if (!current(owner) || revealRead !== controller) return;
        if (!isSessionArtifactDetail(result) || result.sessionId !== owner || result.artifact.ref.kind !== "device-parameters" || result.artifact.ref.id !== id) throw new Error(t("Saved version is unavailable."));
        showArtifact(result.artifact);
      } catch (error) {
        if (current(owner) && revealRead === controller) { status.hidden = false; bindings.text(status, () => error instanceof Error ? error.message : t("Saved version is unavailable.")); }
      } finally { if (revealRead === controller) revealRead = undefined; }
    },
  });
  capture.addEventListener("toggle", () => {
    if (!capture.open) { captureView?.suspend(); return; }
    if (!sessionId) return;
    if (!captureView) { captureView = createParameterArtifactView(parameterDependencies(sessionId)); capture.append(captureView.element); }
    captureView.update(); captureView.setBusy(busy || pending);
  });
  pages.append(load, previous, next);
  controls.append(searchField, filters, pages, status);
  catalog.append(controls, choices, capture);
  detail.append(emptyDetail);
  workspace.append(catalog, detail);
  content.append(chooser, context, clear, workspace);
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
  function syncBusy() {
    load.disabled = operationPending(); previous.disabled = operationPending() || !snapshot?.offset;
    next.disabled = operationPending() || !snapshot || snapshot.offset + 24 >= snapshot.total;
    clear.disabled = operationPending() || busy;
    for (const button of detail.querySelectorAll<HTMLButtonElement>("[data-artifact-transfer]")) button.disabled = operationPending();
    for (const button of detail.querySelectorAll<HTMLButtonElement>("[data-artifact-write]")) button.disabled = operationPending() || busy;
    for (const row of rows.values()) row.syncBusy();
    captureView?.setBusy(operationPending() || busy);
  }
  function cancelListRead() { listRead?.abort(); listRead = undefined; }
  function cancelSearchTimer() { if (searchTimer !== undefined) window.clearTimeout(searchTimer); searchTimer = undefined; }
  function changeQuery(immediate = false) {
    const nextQuery = normalizeSearchQuery(search.value);
    if (nextQuery === query && !queryNeedsRead) return;
    cancelSearchTimer(); cancelListRead(); query = nextQuery; queryNeedsRead = true;
    snapshot = undefined; revealedArtifact = undefined; renderSnapshot();
    status.hidden = false; bindings.text(status, () => t("Loading saved artifacts…"));
    if (composing) return;
    if (immediate) void read();
    else searchTimer = window.setTimeout(() => { searchTimer = undefined; void read(); }, 180);
  }
  async function read(offset = 0) {
    if (!current() || !visible || pending || composing) return;
    cancelSearchTimer(); cancelListRead();
    const id = sessionId!; const requestedQuery = query; const requestedKind = kind;
    const controller = new window.AbortController(); listRead = controller; queryNeedsRead = false; syncBusy();
    const isCurrentRead = () => current(id) && listRead === controller;
    status.hidden = false; bindings.text(status, () => t("Loading saved artifacts…"));
    try {
      const result = await deps.read({ sessionId: id, offset, ...(requestedQuery ? { query: requestedQuery } : {}), ...(requestedKind ? { kind: requestedKind } : {}) }, controller.signal);
      if (!isCurrentRead()) return;
      if (!isSessionArtifacts(result) || result.sessionId !== id || (result.query ?? "") !== requestedQuery || result.kind !== requestedKind || result.offset !== offset) throw new Error(t("Saved artifacts are unavailable."));
      if (offset > 0 && offset >= result.total) {
        await read(Math.max(0, Math.floor((result.total - 1) / 24) * 24));
        return;
      }
      snapshot = result;
      renderSnapshot();
      status.hidden = !result.unavailableCount && result.total > 0;
      bindings.text(status, () => result.unavailableCount ? t("Some saved artifacts are unavailable.") : result.total ? "" : t(requestedQuery ? "No matching artifacts." : "No saved artifacts yet."));
    } catch (error) { if (isCurrentRead()) { status.hidden = false; bindings.text(status, () => error instanceof Error ? error.message : t("Saved artifacts are unavailable.")); } }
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
    } finally { if (attempt === serial) { pending = false; syncBusy(); if (current(id) && searchTimer === undefined) void read(snapshot?.offset ?? 0); } }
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
  function createCard(artifact: SessionArtifact) {
      let toolOpen: HTMLButtonElement | undefined;
      let player: ReturnType<Dependencies["createAudioPlayer"]> | undefined;
      let pianoRoll: ReturnType<typeof createMidiPianoRoll> | undefined;
      let plottedPartId: string | undefined;
      let partSelect: HTMLSelectElement | undefined;
      let midiSummary: HTMLParagraphElement | undefined;
      let omitted: HTMLParagraphElement | undefined;
      let partPreview: MidiPartPreview | undefined;
      let previewRead: AbortController | undefined;
      let previewLoading = false;
      let previewError = "";
      let cardSuspended = false;
      const previewStatus = element("p", "field-hint"); previewStatus.setAttribute("role", "status"); previewStatus.hidden = true;
      const retryPreview = button("Retry preview", () => { void readPart(); }); retryPreview.hidden = true;
      const previewMidi = (value: SessionArtifact) => {
        const partId = partSelect?.value;
        if (!value.midi || !partId) return value.midi;
        const part = value.midi.parts.find((part) => part.id === partId)!;
        const notes = partPreview?.partId === part.id ? partPreview.notes : value.midi.notes.filter((note) => note.partId === part.id);
        return { ...value.midi, notes, noteCount: part.noteCount, parts: [part], durationBeats: part.durationBeats,
          omittedNoteCount: part.noteCount - notes.length };
      };
      const card = element("article", "artifact-card");
      async function readPart() {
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
      const transfers = actions;
      transfers.append(button("Attach to message", () => { void transfer("attach_artifact", artifact); }),
        button("Export", () => { void transfer("export_artifact", artifact); }));
      const drag = artifact.ref.kind !== "midi" && artifact.ref.kind !== "audio" ? undefined : createNativeArtifactDragButton(() => current()
        ? { sessionId: sessionId!, artifact: artifact.ref } : undefined);
      if (drag) transfers.append(drag);
      for (const button of transfers.querySelectorAll<HTMLButtonElement>("button:not([data-artifact-write])")) button.dataset.artifactTransfer = "";
      if (artifact.ref.kind !== "midi" && artifact.ref.kind !== "audio") for (const button of transfers.querySelectorAll("[data-artifact-transfer]")) button.remove();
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
      let diff: ReturnType<typeof createMidiArtifactDiffView> | undefined;
      let midiPreview: HTMLElement | undefined;
      if (artifact.audio) {
        card.append(element("h3", "artifact-preview-heading", () => t("Audio preview")), element("p", "field-hint", `${artifact.audio.durationSeconds.toFixed(1)} s · ${artifact.audio.mediaType === "audio/wav" ? "WAV" : "MP3"}`));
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
        midiPreview = element("div", "artifact-midi-preview-section"); midiPreview.append(element("h3", "artifact-preview-heading", () => t("MIDI preview"))); card.append(midiPreview);
        if (midi.parts.length > 1) {
          const label = element("label", "artifact-preview-part"); label.append(element("span", "", () => t("Preview part")));
          partSelect = element("select", "");
          const all = element("option", "", () => t("All source parts")); all.value = ""; partSelect.append(all);
          for (const part of midi.parts) {
            const option = element("option", "", () => `${part.sourceTrackName || `${t("Track")} ${part.sourceTrackIndex + 1}`} · ${t("Channel")} ${part.channel}`);
            option.value = part.id; partSelect.append(option);
          }
          partSelect.addEventListener("change", () => { void readPart(); }); label.append(partSelect); midiPreview.append(label, previewStatus, retryPreview);
        }
        midiSummary = element("p", "field-hint"); midiPreview.append(midiSummary);
        pianoRoll = createMidiPianoRoll({ id: `midi-preview-${artifact.ref.id}`, label: () => t("Saved MIDI note preview") });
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
              void read(snapshot?.offset ?? 0);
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
          const reference = button(version ? `v${version.number} · ${version.label}` : value.label, () => { void rows.get(groupKey(value))?.browse(record.artifact.id); });
          reference.className = "artifact-history-version"; reference.dataset.historyVersion = record.artifact.id;
          const outcome = element("span", "artifact-history-outcome", () => [t(record.status), record.target].filter(Boolean).join(" · "));
          row.append(time, operation, reference, outcome); records.append(row);
        }
        if (!records.childElementCount) records.append(element("p", "field-hint", () => t("No recorded operations.")));
      }
      function update(value: SessionArtifact) {
          artifact = value; bindings.text(source, () => t(value.sourceLabel)); renderHistory(value);
          const latestImport = value.history?.find((record) => record.action === "import");
          const importedVersion = value.versions?.find((version) => version.id === latestImport?.artifact.id);
          bindings.text(importSummary, () => latestImport ? `${importedVersion ? `v${importedVersion.number} · ${importedVersion.label} · ` : ""}${t(latestImport.status)}` : t("No recorded imports."));
          parameterView?.update(value); player?.refreshLocale();
          if (value.midi && (value.version?.derivedFromId || (value.versions?.length ?? 0) > 1)) {
            if (!diff) {
              diff = createMidiArtifactDiffView({ sessionId: sessionId!, artifact: value, read: deps.readMidiArtifactDiff,
                isCurrent: () => current() && card.isConnected,
                onToggle: (open) => { midiPreview!.hidden = open; } });
              card.insertBefore(diff.element, midiPreview!);
            } else diff.update(value);
          } else if (diff) {
            diff.dispose(); diff.element.remove(); diff = undefined;
            if (midiPreview) midiPreview.hidden = false;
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
            pianoRoll.element.style.visibility = previewLoading ? "hidden" : "";
            pianoRoll.element.hidden = Boolean(previewError);
            previewStatus.hidden = !previewLoading && !previewError;
            bindings.text(previewStatus, () => previewLoading ? t("Loading MIDI part…") : previewError);
            retryPreview.hidden = !previewError;
            bindings.text(midiSummary!, () => t("{notes} notes · {parts} parts · {beats} beats", {
              notes: String(midi.noteCount), parts: String(midi.parts.length), beats: String(midi.durationBeats) }));
            omitted!.hidden = previewLoading || Boolean(previewError) || !midi.omittedNoteCount;
            bindings.text(omitted!, () => t("{count} notes omitted from this preview.", { count: String(midi.omittedNoteCount) }));
          }
      }
      return { element: card, update,
        syncBusy() { parameterView?.setBusy(busy || operationPending()); if (toolOpen) toolOpen.disabled = busy || operationPending(); },
        invalidateParameters() { parameterView?.invalidate(); },
        notify(message?: LocalizedText) { actionStatus.hidden = message === undefined; if (message !== undefined) bindings.text(actionStatus, message); },
        pause() { cardSuspended = true; player?.suspend(); parameterView?.suspend(); },
        suspend() {
          cardSuspended = true; player?.suspend(); parameterView?.suspend(); diff?.dispose();
          previewRead?.abort(); previewRead = undefined; previewLoading = false;
        },
        dispose() { previewRead?.abort(); diff?.dispose(); parameterView?.dispose(); player?.dispose(); card.remove(); },
      };
  }
  function createRow(initial: SessionArtifact) {
    let head = initial;
    let artifact = initial;
    let opened = false;
    let card: ReturnType<typeof createCard> | undefined;
    let cardKey = "";
    let versionRead: AbortController | undefined;
    const owner = sessionId!;
    const key = groupKey(initial);
    const row = element("article", "artifact-item");
    const expand = button(initial.version?.groupLabel ?? initial.label, () => {
      activate(key); showCatalog(false); focusDetail();
    });
    expand.className = "artifact-open"; expand.dataset.artifactKey = key;
    const body = element("div", "artifact-body"); body.id = `artifact-group-${initial.ref.kind}-${initial.version?.groupId ?? initial.ref.id}`;
    expand.setAttribute("aria-controls", body.id);
    const heading = element("header", "artifact-detail-heading");
    const title = element("h2", "");
    const description = element("p", "field-hint"); heading.append(title, description);
    const toolbar = element("div", "artifact-version-toolbar");
    const label = element("label", "artifact-version-field"); label.append(element("span", "", () => t("Version")));
    const version = element("select", "artifact-version-select"); label.append(version);
    const ancestry = element("p", "field-hint artifact-version-source");
    const primary = button("Default", () => {
      if (!artifact.version || versionRead) return;
      void select({ action: "primary", group: { kind: artifact.ref.kind, id: artifact.version.groupId },
        candidate: artifact.primary && artifactKey(artifact.primary) === artifactKey(artifact.ref) ? null : artifact.ref }, artifact);
    });
    primary.classList.add("artifact-primary"); primary.dataset.artifactWrite = "";
    toolbar.append(label, primary);
    const readStatus = element("p", "field-hint artifact-version-status"); readStatus.setAttribute("role", "status"); readStatus.hidden = true;
    const retryRead = button("Retry preview", () => { void readVersion(artifact.ref.id); });
    retryRead.classList.add("artifact-version-retry"); retryRead.hidden = true;
    body.append(heading, toolbar, readStatus, retryRead); row.append(expand);
    function cancelRead() { versionRead?.abort(); versionRead = undefined; version.value = artifact.ref.id; readStatus.hidden = true; retryRead.hidden = true; }
    function syncRowBusy() { primary.disabled = operationPending() || busy || Boolean(versionRead); card?.syncBusy(); }
    function render() {
      syncRowBusy();
      const versions = head.versions ?? [];
      const name = head.version?.groupLabel ?? head.label;
      expand.replaceChildren(element("strong", "artifact-work-name", name), element("span", "artifact-work-meta", () =>
        `${t(head.ref.kind === "tool" ? "Tools" : head.ref.kind === "device-parameters" ? "Parameters" : head.ref.kind === "midi" ? "MIDI" : "Audio")} · ${t("{count} versions", { count: String(head.versions?.length ?? 1) })}`));
      if (head.deviceParameters) expand.append(element("span", "artifact-work-target", `${head.deviceParameters.target.trackName} · ${head.deviceParameters.target.deviceName}`));
      expand.setAttribute("aria-label", name); expand.setAttribute("aria-current", String(opened));
      expand.setAttribute("aria-expanded", String(opened)); body.hidden = !opened;
      if (!opened) return;
      bindings.text(title, name);
      bindings.text(description, () => head.deviceParameters ? `${t("Parameters")} · ${head.deviceParameters.target.trackName} · ${head.deviceParameters.target.deviceName}` : t(head.ref.kind === "tool" ? "Tools" : head.ref.kind === "midi" ? "MIDI" : "Audio"));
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
      if (versionRead || artifact.midi?.omittedNoteCount) { if (card) { card.pause(); card.element.hidden = true; } return; }
      const identity = artifactKey(artifact.ref);
      if (!card || cardKey !== identity) { card?.dispose(); card = createCard(artifact); cardKey = identity; card.element.querySelector(".artifact-provenance")!.append(ancestry); body.append(card.element); }
      card.element.hidden = false; card.update(artifact); syncBusy();
    }
    async function readVersion(id: string) {
      if (!opened || !current(owner)) return;
      versionRead?.abort(); versionRead = undefined; readStatus.hidden = true; retryRead.hidden = true;
      if (id === artifact.ref.id && !artifact.midi?.omittedNoteCount) { render(); return; }
      if (id === head.ref.id && !head.midi?.omittedNoteCount) { artifact = head; render(); return; }
      const controller = new window.AbortController(); versionRead = controller;
      readStatus.hidden = false; bindings.text(readStatus, () => t("Loading version…")); render();
      try {
        const result = await deps.readArtifact({ sessionId: owner, artifact: { kind: artifact.ref.kind, id } }, controller.signal);
        if (!current(owner) || !row.isConnected || versionRead !== controller) return;
        if (!isSessionArtifactDetail(result) || result.sessionId !== owner || result.artifact.ref.id !== id || groupKey(result.artifact) !== key) throw new Error(t("Saved version is unavailable."));
        artifact = { ...result.artifact, ...(head.versions ? { versions: head.versions } : {}) };
        if (head.primary) artifact.primary = head.primary; else delete artifact.primary;
        readStatus.hidden = true;
      } catch (error) {
        if (!current(owner) || !row.isConnected || versionRead !== controller) return;
        bindings.text(readStatus, () => error instanceof Error ? error.message : t("Saved version is unavailable."));
        retryRead.hidden = !artifact.midi?.omittedNoteCount;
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
          artifact = { ...value, ...(artifact.midi?.omittedNoteCount === 0 && value.midi?.omittedNoteCount ? { midi: artifact.midi } : {}) };
        } else if (value.versions && !value.versions.some((entry) => entry.id === artifact.ref.id)) artifact = value;
        else artifact = { ...artifact, history: value.history ?? [], ...(value.versions ? { versions: value.versions } : {}) };
        if (value.primary) artifact.primary = value.primary; else delete artifact.primary;
        render();
        if (opened && artifact.ref.id !== previousId && artifact.midi?.omittedNoteCount) void readVersion(artifact.ref.id);
      },
      open(value?: SessionArtifact) { cancelRead(); artifact = value ?? head; opened = true; detail.replaceChildren(body); render();
        if (artifact.midi?.omittedNoteCount) void readVersion(artifact.ref.id);
      },
      close() { opened = false; cancelRead(); card?.dispose(); card = undefined; cardKey = ""; body.remove(); render(); },
      browse(id: string) { focusDetail(); return readVersion(id); },
      notify(message?: LocalizedText) { card?.notify(message); },
      invalidateParameters() { card?.invalidateParameters(); },
      suspend() { cancelRead(); card?.suspend(); },
      resume() {
        if (!opened) return;
        render();
        if (artifact.midi?.omittedNoteCount && !versionRead) void readVersion(artifact.ref.id);
      },
      dispose() { cancelRead(); card?.dispose(); body.remove(); row.remove(); },
    };
  }
  function activate(key: string, value?: SessionArtifact) {
    if (selectedKey !== key) {
      revealRead?.abort(); revealRead = undefined;
      if (selectedKey) rows.get(selectedKey)?.close();
      selectedKey = key; rows.get(key)?.open(value); detail.scrollTop = 0;
    }
    else if (value) rows.get(key)?.open(value);
  }
  function renderSnapshot() {
    previous.hidden = next.hidden = !snapshot || snapshot.total <= 24;
    previous.disabled = !snapshot?.offset; next.disabled = !snapshot || snapshot.offset + 24 >= snapshot.total;
    const page = snapshot?.artifacts ?? [];
    const entries = revealedArtifact && !page.some((entry) => groupKey(entry) === groupKey(revealedArtifact!)) ? [revealedArtifact, ...page] : page;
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
    if (!selectedKey || !rows.has(selectedKey)) {
      selectedKey = undefined;
      const first = entries[0];
      if (first) activate(groupKey(first)); else detail.replaceChildren(emptyDetail);
    }
    renderContext(); syncBusy();
  }
  function renderContext() {
    clear.hidden = !snapshot?.continuation;
    context.hidden = !snapshot?.continuation;
    bindings.text(context, () => snapshot?.continuation ? t("Next request starts from: {name}", { name: sourceLabel(snapshot.continuation) }) : "");
  }
  load.addEventListener("click", () => { void read(snapshot?.offset ?? 0); });
  previous.addEventListener("click", () => { revealedArtifact = undefined; void read(Math.max(0, (snapshot?.offset ?? 0) - 24)); });
  next.addEventListener("click", () => { revealedArtifact = undefined; void read((snapshot?.offset ?? 0) + 24); });
  clear.addEventListener("click", () => { void select({ action: "continue", candidate: null }); });
  search.addEventListener("input", () => changeQuery());
  search.addEventListener("compositionstart", () => { composing = true; cancelSearchTimer(); });
  search.addEventListener("compositionend", () => { composing = false; changeQuery(); });
  search.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.isComposing || composing || !search.value) return;
    event.preventDefault(); event.stopPropagation(); search.value = ""; changeQuery(true);
  });
  window.addEventListener("pagehide", () => {
    pageSuspended = true; revealRead?.abort(); revealRead = undefined;
    cancelListRead(); captureView?.suspend(); for (const row of rows.values()) row.suspend();
  });
  window.addEventListener("pageshow", (event) => {
    pageSuspended = false;
    if (!event.persisted || !visible) return;
    for (const row of rows.values()) row.resume();
    void read(snapshot?.offset ?? 0); if (capture.open) captureView?.update();
  });
  function resetFilters() {
    search.value = ""; composing = false; kind = undefined;
    for (const filter of filters.querySelectorAll<HTMLButtonElement>("button")) filter.setAttribute("aria-pressed", String(filter.dataset.artifactKind === ""));
    queryNeedsRead = true; changeQuery(true);
  }
  function showArtifact(value: SessionArtifact) {
    if (query || search.value || kind) resetFilters();
    revealedArtifact = value; renderSnapshot(); activate(groupKey(value), value);
    showCatalog(false); focusDetail();
  }
  return {
    render() {
      if (bindings.refresh(content)) renderSnapshot();
      const continuation = pendingArtifactParentFromEvents(deps.getState().events ?? []);
      const identity = continuation ? artifactKey(continuation) : "";
      if (sessionId !== deps.getState().activeSessionId) {
        revealRead?.abort(); revealRead = undefined;
        captureView?.dispose(); captureView?.element.remove(); captureView = undefined; capture.open = false;
        cancelSearchTimer(); cancelListRead(); query = ""; kind = undefined; search.value = ""; composing = false; queryNeedsRead = false;
        for (const filter of filters.querySelectorAll<HTMLButtonElement>("button")) filter.setAttribute("aria-pressed", String(filter.dataset.artifactKind === ""));
        serial++; pending = false; sessionId = deps.getState().activeSessionId; snapshot = undefined; revealedArtifact = undefined;
        bindings.text(status, ""); status.hidden = true; renderSnapshot();
        if (visible) void read();
      }
      if (continuationIdentity !== identity && snapshot) {
        if (continuation) snapshot.continuation = continuation; else delete snapshot.continuation;
        renderContext();
      }
      continuationIdentity = identity;
      panel.hidden = !sessionId; launcher.disabled = !sessionId; syncBusy();
    },
    showAll() {
      if (query || search.value || kind || snapshot?.offset || revealedArtifact || listRead) resetFilters();
      else if (visible) void read();
    },
    openArtifact(value: SessionArtifact) {
      showArtifact(value);
    },
    invalidateParameters(owner: string) {
      if (owner !== sessionId || !current(owner)) return;
      captureView?.invalidate(); for (const row of rows.values()) row.invalidateParameters();
      if (visible) void read(snapshot?.offset ?? 0);
    },
    setBusy(value: boolean) { busy = value; syncBusy(); },
    setVisible(value: boolean) {
      const opening = value && !visible;
      visible = value;
      if (opening) for (const row of rows.values()) row.resume();
      if (opening && !pending) void read(snapshot?.offset ?? 0);
      if (opening && capture.open) captureView?.update();
      if (!visible) {
        cancelSearchTimer(); cancelListRead(); revealRead?.abort(); revealRead = undefined;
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
    invalidateParameters(owner: string) { view?.invalidateParameters(owner); },
    setVisible(value: boolean) {
      if (!view) { view = createArtifactLibraryView(deps); view.setBusy(busy); view.render(); }
      view.setVisible(value);
    },
  };
}
window.LiveSmithFactories = window.LiveSmithFactories || {};
window.LiveSmithFactories.createArtifactLibrary = createArtifactLibrary;
