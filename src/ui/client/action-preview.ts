import type { AgentActionPreview, MidiActionPreview, MidiPreviewNote } from "../../agent/action-preview.js";
import type { AgentPlan } from "../../agent/actions.js";
import { actionDiffGroups } from "../action-diff.js";
import { formatUiMessage } from "../i18n/ui-message.js";
import { createLocaleBindings, type LocalizedText } from "./locale-bindings.js";
import { createMidiPianoRoll } from "./midi-piano-roll.js";
import { createParameterTable } from "./parameter-table.js";

let nextPreviewId = 0;
type MidiPreviewView = Omit<MidiActionPreview, "before" | "targetLabel"> & { before?: MidiActionPreview["before"]; targetLabel: LocalizedText };

export function createActionPreview() {
  const refreshers = new WeakMap<Element, () => void>();
  const t = (text: string, values?: Record<string, string>) => window.LiveSmithI18n?.t(text, values) ?? text;
  const number = (value: number) => new Intl.NumberFormat(document.documentElement.lang || undefined, { maximumSignificantDigits: 8 }).format(value);

  function render(preview: AgentActionPreview | MidiPreviewView) {
    const bindings = createLocaleBindings();
    const node = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: LocalizedText, className = "") => {
      const element = document.createElement(tag); element.className = className;
      if (text !== undefined) bindings.text(element, text);
      return element;
    };
    const card = node("article", undefined, "action-preview");
    card.dataset.previewKind = preview.kind;
    card.append(node("h3", () => t("Proposed changes")), node("p", preview.targetLabel));
    let refreshMidi: (() => void) | undefined;
    if (preview.kind === "midi-notes") {
      const before = preview.before;
      let selected: "before" | "after" = "after";
      const selectedNotes = () => selected === "before" && before ? before : preview.after;
      let low = 127, high = 0;
      for (const side of [before, preview.after]) for (const note of side?.notes ?? []) {
        low = Math.min(low, note.pitch); high = Math.max(high, note.pitch);
      }
      const pitchRange = low > high ? { low: 60, high: 71 } : { low, high };
      card.append(node("p", () => t("Clip beats {start}–{end}", {
        start: number(preview.range.start + 1), end: number(preview.range.end + 1),
      }), "preview-coordinate"));
      const sides = node("div", undefined, "midi-preview-switch");
      sides.setAttribute("role", "group");
      bindings.attribute(sides, "aria-label", () => t("Proposed changes"));
      const id = `action-preview-${++nextPreviewId}`;
      const sideLabel = (side: "before" | "after") => t(!before ? "Proposed notes" : side === "before" ? "Before" : "Proposed after");
      const buttons = (before ? ["before", "after"] as const : []).map((side) => {
        const button = node("button", () => t("{label} · {count} notes", {
          label: sideLabel(side), count: number((side === "before" ? before! : preview.after).totalNoteCount),
        }), "secondary");
        button.type = "button"; button.dataset.side = side; button.setAttribute("aria-controls", id);
        button.addEventListener("click", () => { selected = side; refreshMidi?.(); });
        sides.append(button); return button;
      });
      const pianoRoll = createMidiPianoRoll({ id, label: () => t("{label}: {count} notes. Clip beats {start} to {end}. {omitted} notes omitted from this preview.", {
        label: sideLabel(selected), count: number(selectedNotes().totalNoteCount),
        start: number(preview.range.start + 1), end: number(preview.range.end + 1), omitted: number(selectedNotes().omittedNoteCount),
      }) });
      const limits = node("p", undefined, "preview-limits");
      limits.setAttribute("role", "status");
      const empty = node("p", () => t("No notes."));
      const noteText = (note: MidiPreviewNote, format: (value: number) => string) => t("Pitch {pitch} · beat {beat} · length {length}", {
        pitch: String(note.pitch), beat: format(note.startTime + 1), length: format(note.duration),
      }) + (note.velocity === undefined ? t(" · velocity unreported") : t(" · velocity {velocity}", { velocity: format(note.velocity) })) +
        (note.muted ? t(" · muted") : "");
      refreshMidi = () => {
        const side = selectedNotes();
        const format = new Intl.NumberFormat(document.documentElement.lang || undefined, { maximumSignificantDigits: 8 }).format;
        for (const button of buttons) button.setAttribute("aria-pressed", String(button.dataset.side === selected));
        pianoRoll.update({ notes: side.notes.map((note) => ({ ...note, description: noteText(note, format) })), durationBeats: preview.range.end - preview.range.start, range: preview.range, pitchRange });
        limits.hidden = side.omittedNoteCount === 0;
        limits.textContent = side.omittedNoteCount ? t("{omitted} notes omitted; showing {shown} of {total}.", {
          omitted: number(side.omittedNoteCount), shown: number(side.notes.length), total: number(side.totalNoteCount),
        }) : "";
        empty.hidden = side.totalNoteCount !== 0;
      };
      if (before) card.append(sides);
      card.append(pianoRoll.element, limits, empty);
      refreshMidi();
    } else if (preview.kind === "device-parameters") {
      const table = createParameterTable();
      table.update(preview.parameters.map((parameter) => ({ index: parameter.index, name: parameter.name, before: parameter.before,
        after: parameter.after, min: parameter.minimum, max: parameter.maximum })), { before: "Before", after: "Proposed after" });
      card.append(table.element); refreshMidi = () => table.refreshLocale();
    } else {
      card.append(node("h4", preview.parameterName));
      card.append(node("p", `${preview.before} → ${preview.after}`, "parameter-preview-values"));
      card.append(node("p", () => t("Raw parameter values · range {minimum}–{maximum}", {
        minimum: String(preview.minimum), maximum: String(preview.maximum),
      }), "preview-coordinate"));
      if (preview.valueItems?.length) {
        const details = node("details");
        details.append(node("summary", () => t("Observed value labels")));
        const labels = node("ul");
        for (const item of preview.valueItems) labels.append(node("li", item.name || item.shortName));
        details.append(labels); card.append(details);
      }
    }
    refreshers.set(card, () => { if (bindings.refresh(card)) refreshMidi?.(); });
    return card;
  }

  return {
    renderAll(previews: readonly AgentActionPreview[] = [], plan?: AgentPlan) {
      if (!plan) return previews.map(render);
      const labels = actionDiffGroups(plan.actions, plan.targets, "summary").flatMap(group => group.rows);
      return plan.actions.flatMap((action, actionIndex) => {
        const observed = previews.find(preview => preview.actionIndex === actionIndex);
        const targetLabel = () => window.LiveSmithI18n?.format(labels[actionIndex]!) ?? formatUiMessage(labels[actionIndex]!);
        if (observed) {
          // Keep the actual observed name when the plan only refers to the current selection.
          const namedTrack = action.type === "create_midi_clip" && action.laneIndex === undefined &&
            (action.trackName || (action.trackRef && plan.targets?.[action.trackRef]?.trackName));
          return [render(observed.kind === "midi-notes" && namedTrack ? { ...observed, targetLabel } : observed)];
        }
        // Explicit writes remain reviewable even when the target will be created by an earlier action.
        if (action.type !== "create_midi_clip" && action.type !== "create_session_midi_clip" && action.type !== "replace_midi_clip_segment") return [];
        const start = action.type === "replace_midi_clip_segment" ? action.segmentStartTime : 0;
        const end = action.type === "replace_midi_clip_segment" ? start + action.segmentDurationBeats : action.durationBeats;
        return [render({ kind: "midi-notes", actionIndex, status: "proposed",
          targetLabel,
          range: { coordinate: "clip-beats", start, end },
          after: { notes: action.notes, totalNoteCount: action.notes.length, omittedNoteCount: 0 },
        })];
      });
    },
    refreshLocale(root: Element) {
      refreshers.get(root)?.();
      for (const card of root.querySelectorAll(".action-preview")) refreshers.get(card)?.();
    },
  };
}
