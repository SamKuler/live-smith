import { createNativeArtifactDragButton } from "./native-artifact-drag.js";
import { artifactKey, type ArtifactRef } from "../../agent/artifact-contracts.js";
import type { SessionArtifact } from "../../app/session/session-artifacts.js";
import { createLocaleBindings, type LocalizedText } from "./locale-bindings.js";
import { createMidiPreview, isScoreView } from "./midi-preview.js";
import type { PluginResultActions } from "./plugin-results.js";
import { isSessionArtifactDetail } from "./wire-contracts/artifacts.js";
import type { ParameterArtifactRead, ParameterArtifactCommand } from "../../app/parameters/contracts.js";
import { createParameterCandidates } from "./parameter-candidates.js";

interface Dependencies {
  getState(): { activeSessionId?: string; deletedArtifacts?: ArtifactRef[] };
  readArtifact(input: { sessionId: string; artifact: ArtifactRef }, signal?: AbortSignal): Promise<unknown>;
  transfer(kind: "export_artifact", input: { sessionId: string; artifact: ArtifactRef }): Promise<boolean>;
  openArtifact(artifact: SessionArtifact): void;
  resultActions: PluginResultActions;
  readDeviceParameters(input: ParameterArtifactRead, signal?: AbortSignal): Promise<unknown>;
  parameterCommand(input: ParameterArtifactCommand): Promise<boolean>;
}

/** MIDI tool previews and explicit sound presentations retain their own lifecycle. */
export function createChatArtifactPreviews(deps: Dependencies) {
  const rows = new Map<string, ReturnType<typeof createRow>>();
  const comparisons = new Map<string, ReturnType<typeof createParameterCandidates>>();
  let sessionId: string | undefined;
  let deleted = new Set<string>();
  let busy = false;
  const t = (text: string, values?: Record<string, string>) => window.LiveSmithI18n?.t(text, values) ?? text;
  function createRow(owner: string, ref: ArtifactRef) {
    const bindings = createLocaleBindings();
    const node = <T extends keyof HTMLElementTagNameMap>(tag: T, className: string, text?: LocalizedText) => {
      const element = document.createElement(tag); element.className = className;
      if (text !== undefined) bindings.text(element, text);
      return element;
    };
    const root = node("section", "plugin-result-file chat-midi-preview");
    root.dataset.artifactId = ref.id;
    const title = node("h4", "plugin-result-title", () => t("Saved MIDI"));
    const status = node("p", "field-hint", () => t("Loading MIDI preview…")); status.setAttribute("role", "status");
    const retry = node("button", "secondary", () => t("Retry preview")); retry.type = "button"; retry.hidden = true;
    const metadata = node("div", "");
    const partLabel = node("label", "chat-artifact-part");
    partLabel.append(node("span", "", () => t("Preview part")));
    const part = node("select", ""); partLabel.append(part); partLabel.hidden = true;
    metadata.append(status, retry, partLabel);
    const roll = createMidiPreview({ id: `chat-midi-${owner}-${ref.id}`, label: () => t("Saved MIDI note preview"), title: () => artifact?.label ?? t("Saved MIDI"),
      heading: title, metadata,
      onViewChange() { renderNotes(); } });
    const preview = roll.content; preview.classList.add("chat-artifact-notes");
    preview.hidden = roll.displayControls.hidden = true;
    const controls = node("div", "artifact-actions"); controls.hidden = true;
    let artifact: SessionArtifact | undefined;
    let controller: AbortController | undefined;
    let transferring = false;
    let disposed = false;
    let suspended = false;
    const deletedRef = () => deleted.has(artifactKey(ref));
    const current = () => !disposed && !suspended && !deletedRef() && owner === deps.getState().activeSessionId;
    const button = (text: string, run: () => void) => {
      const value = node("button", "secondary", () => t(text)); value.type = "button";
      value.addEventListener("click", () => { if (current()) run(); }); controls.append(value); return value;
    };
    const add = button("Import into Live", () => {
      if (busy || !artifact) return;
      deps.resultActions.openMidiImport({ sessionId: owner, artifacts: [{ artifactRef: ref.id, label: artifact.label }],
        ...(part.value ? { initialPartId: part.value } : {}),
        onComplete(completed) {
          if (!current()) return;
          status.hidden = false; bindings.text(status, () => t(completed ? "MIDI import finished. Review the Session result." : "MIDI import did not complete. Review the Session result before retrying."));
          if (add.isConnected) add.focus();
        },
      });
    });
    const download = button("Export MIDI", () => { void exportFile(); });
    const drag = createNativeArtifactDragButton(() => current() ? { sessionId: owner, artifact: ref } : undefined);
    if (drag) controls.append(drag);
    button("Open artifact", () => { if (artifact) deps.openArtifact(artifact); });
    function syncBusy() { add.disabled = busy; download.disabled = transferring; if (drag) drag.disabled = transferring; }
    async function exportFile() {
      if (transferring) return;
      transferring = true; syncBusy();
      try {
        const completed = await deps.transfer("export_artifact", { sessionId: owner, artifact: ref });
        if (current()) { status.hidden = false; bindings.text(status, () => t(completed ? "File download opened." : "The file transfer did not complete. Try again.")); }
      } catch { if (current()) { status.hidden = false; bindings.text(status, () => t("The file transfer did not complete. Try again.")); } }
      finally { transferring = false; syncBusy(); }
    }
    function renderNotes(reset = false) {
      if (!artifact?.midi) return;
      const midi = artifact.midi;
      part.options[0]!.disabled = isScoreView(roll.view);
      if (isScoreView(roll.view) && midi.parts.length > 1 && !part.value) { part.value = midi.parts[0]!.id; reset = true; }
      const selected = midi.parts.find((entry) => entry.id === part.value) ?? (midi.parts.length === 1 ? midi.parts[0] : undefined);
      roll.update({ notes: selected ? midi.notes.filter((note) => note.partId === selected.id) : midi.notes,
        durationBeats: selected?.durationBeats ?? midi.durationBeats,
        ...(midi.notationTiming ? { notationTiming: midi.notationTiming } : {}),
        ...(selected ? { sourceTrackIndex: selected.sourceTrackIndex } : {}) }, reset);
    }
    async function load() {
      if (!current() || controller) return;
      const attempt = new window.AbortController(); controller = attempt;
      status.hidden = false; bindings.text(status, () => t("Loading MIDI preview…")); retry.hidden = true;
      try {
        const result = await deps.readArtifact({ sessionId: owner, artifact: ref }, attempt.signal);
        if (!current() || controller !== attempt) return;
        if (!isSessionArtifactDetail(result) || result.sessionId !== owner || artifactKey(result.artifact.ref) !== artifactKey(ref) ||
            !result.artifact.midi) throw new Error("Unavailable artifact");
        const saved = result.artifact; artifact = saved;
        bindings.text(title, () => `${saved.label}${saved.version ? ` · v${saved.version.number}` : ""}`);
        part.replaceChildren();
        const all = node("option", "", () => t("All source parts")); all.value = ""; part.append(all);
        for (const entry of artifact.midi?.parts ?? []) {
          const option = node("option", "", () => `${entry.sourceTrackName || `${t("Track")} ${entry.sourceTrackIndex + 1}`} · ${t("Channel")} ${entry.channel}`);
          option.value = entry.id; part.append(option);
        }
        partLabel.hidden = !artifact.midi || artifact.midi.parts.length <= 1;
        preview.hidden = roll.displayControls.hidden = controls.hidden = false; status.hidden = true; renderNotes(true); syncBusy();
      } catch {
        if (!current() || controller !== attempt) return;
        status.hidden = false; bindings.text(status, () => t("MIDI preview is unavailable. Retry or open Artifacts.")); retry.hidden = false;
      } finally { if (controller === attempt) controller = undefined; }
    }
    part.addEventListener("change", () => renderNotes(true));
    retry.addEventListener("click", () => { void load(); });
    root.append(roll.element, controls);
    // History may contain many results. Read only cards that approach the viewport.
    const observer = typeof window.IntersectionObserver === "function" ? new window.IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) { observer!.disconnect(); void load(); }
    }, { rootMargin: "200px" }) : undefined;
    function showDeleted() {
      const hadFocus = root.contains(document.activeElement) && document.activeElement !== status;
      controller?.abort(); controller = undefined; observer?.disconnect(); artifact = undefined;
      preview.hidden = roll.displayControls.hidden = partLabel.hidden = controls.hidden = retry.hidden = true;
      status.hidden = false; bindings.text(status, () => t("Deleted artifact"));
      if (hadFocus) { status.tabIndex = -1; status.focus({ preventScroll: true }); }
    }
    const observe = () => { if (deletedRef()) showDeleted(); else if (observer) observer.observe(root); else void load(); };
    observe();
    return { element: root, syncBusy,
      refreshAvailability() { if (deletedRef()) showDeleted(); },
      refreshLocale() { if (bindings.refresh(root)) renderNotes(); },
      suspend() { suspended = true; controller?.abort(); controller = undefined; observer?.disconnect(); },
      resume() { if (!suspended || disposed) return; suspended = false; if (!artifact) observe(); },
      dispose() { disposed = true; controller?.abort(); observer?.disconnect(); roll.dispose(); },
    };
  }
  return {
    sync(owner: string | undefined, refs: readonly ArtifactRef[], presentationIds: readonly string[]) {
      if (sessionId !== owner) { for (const row of [...rows.values(), ...comparisons.values()]) row.dispose(); rows.clear(); comparisons.clear(); sessionId = owner; }
      deleted = new Set((deps.getState().deletedArtifacts ?? []).map(artifactKey));
      const present = new Set(refs.filter((ref) => ref.kind === "midi" || ref.kind === "device-parameters").map(artifactKey));
      for (const [key, row] of rows) if (!present.has(key)) { row.dispose(); rows.delete(key); }
      for (const [key, row] of comparisons) if (!presentationIds.includes(key)) { row.dispose(); comparisons.delete(key); }
      for (const row of rows.values()) row.refreshAvailability();
      for (const row of [...rows.values(), ...comparisons.values()]) row.refreshLocale();
    },
    render(ref: ArtifactRef) {
      if (!sessionId || ref.kind !== "midi") return undefined;
      const key = artifactKey(ref); let row = rows.get(key);
      if (!row) { row = createRow(sessionId, ref); rows.set(key, row); }
      return row.element;
    },
    renderParameters(key: string, refs: readonly ArtifactRef[]) {
      if (!sessionId || !refs.length) return undefined;
      const available = refs.filter(ref => !deleted.has(artifactKey(ref)));
      let group = comparisons.get(key);
      if (!group) { group = createParameterCandidates(deps, sessionId, key, available); comparisons.set(key, group); group.setBusy(busy); }
      else group.setReferences(available);
      return group.element;
    },
    setBusy(value: boolean) { busy = value; for (const row of rows.values()) row.syncBusy(); for (const group of comparisons.values()) group.setBusy(value); },
    invalidateParameters(owner: string) { if (owner === sessionId) for (const row of comparisons.values()) row.invalidateParameters(); },
    suspend() { for (const row of [...rows.values(), ...comparisons.values()]) row.suspend(); },
    resume() { for (const row of [...rows.values(), ...comparisons.values()]) row.resume(); },
    dispose() { for (const row of [...rows.values(), ...comparisons.values()]) row.dispose(); rows.clear(); comparisons.clear(); },
  };
}
window.LiveSmithFactories ??= {};
window.LiveSmithFactories.createChatArtifactPreviews = createChatArtifactPreviews;
