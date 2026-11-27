import Fraction from "fraction.js";
import type { ScoreArtifactDiff, ScoreArtifactDiffLocation, ScoreArtifactDiffRequest, ScoreArtifactDiffLocationRequest } from "../../app/score/artifact-diff.js";
import type { ScoreSourceInfoSide, ScoreWorkInfoSide } from "../../score/document-info-version-diff.js";
import type { ScoreDiffNote, ScoreNoteDiffField } from "../../score/note-version-diff.js";
import { SCORE_DOCUMENT_INFO_FIELDS } from "../../score/types.js";
import { createArtifactVersionComparison, type ArtifactComparisonInput } from "./artifact-version-comparison.js";
import { writtenPitchLabel } from "./score/labels.js";
import type { createSavedScorePreview } from "./score/preview.js";
import { isScoreArtifactDiff, isScoreArtifactDiffLocation } from "./wire-contracts/score-artifact-diff.js";

const infoLabels = {
  title: "Title", subtitle: "Subtitle", composers: "Composers", lyricists: "Lyricists", copyright: "Copyright",
} as const;

type ScoreVersionPair = Pick<ScoreArtifactDiff, "sessionId" | "artifactRef" | "baseArtifactRef" | "version" | "baseVersion">;

export function createScoreArtifactDiffView(input: ArtifactComparisonInput & {
  read(request: ScoreArtifactDiffRequest, signal?: AbortSignal): Promise<unknown>;
  locate(request: ScoreArtifactDiffLocationRequest, signal?: AbortSignal): Promise<unknown>;
  preview: ReturnType<typeof createSavedScorePreview>;
}) {
  let artifact = input.artifact;
  let locationRead: AbortController | undefined, trigger: HTMLButtonElement | undefined;
  const panel = createArtifactVersionComparison({ ...input, isResult: isScoreArtifactDiff, render, onCancel: cancelLocation, clearOnClose: true,
    read: ({ sessionId, artifactRef, baseArtifactRef, offset }, signal) => {
      const useParent = offset === undefined && baseArtifactRef === artifact.version?.derivedFromId;
      return input.read({ sessionId, artifactRef, ...(useParent ? {} : { baseArtifactRef }),
        ...(offset === undefined ? {} : { offset }), limit: 8 }, signal);
    } });
  const { t, node, bindings, content } = panel;
  function cancelLocation() {
    locationRead?.abort(); locationRead = undefined;
    const focusReturn = input.preview.element.contains(document.activeElement);
    if (input.preview.restoreCurrent() && focusReturn && panel.summary.isConnected) panel.summary.focus({ preventScroll: true });
    trigger = undefined;
    const status = content.lastElementChild?.querySelector<HTMLParagraphElement>("[role=status]");
    if (status) status.hidden = true;
  }
  function source(note: ScoreDiffNote, other?: ScoreDiffNote) {
    const name = other && note.partId !== other.partId && note.partIndex === other.partIndex && note.partName === other.partName
      ? `${note.partName} (${note.partId})` : note.partName;
    const part = t("Part {number} · {name}", { number: String(note.partIndex + 1), name });
    return note.sourceId === undefined ? part :
      t("Source {number} · {name}", { number: String(note.sourceIndex + 1), name: note.sourceName }) + " / " + part;
  }
  const pitchMode = (note: ScoreDiffNote) => t(note.pitchView === "concert" ? "Concert pitch" : "Written pitch");
  function pitch(note: ScoreDiffNote) {
    const p = note.pitch;
    return p.kind === "pitched" ? writtenPitchLabel(p) : [t("Unpitched"), [p.displayStep, p.displayOctave].join("")].filter(Boolean).join(" ");
  }
  function position(note: ScoreDiffNote) {
    const index = String(note.measureIndex + 1), number = note.measureNumber || index;
    return t("m. {measure} · beat {beat} · staff {staff}, voice {voice}", {
      measure: number === index ? number : `${number} (#${index})`, beat: new Fraction(note.offset).add(1).toFraction(true),
      staff: String(note.staff), voice: note.voice });
  }
  const duration = (note: ScoreDiffNote) => note.grace ? t("Grace note") : t("{duration} beats", { duration: note.duration });
  async function locate(pair: ScoreVersionPair, side: ScoreArtifactDiffLocation["side"], note: ScoreDiffNote,
    button: HTMLButtonElement, status: HTMLParagraphElement) {
    cancelLocation();
    const attempt = new window.AbortController(); locationRead = attempt; trigger = button;
    status.hidden = false; bindings.text(status, () => t("Reading score location…"));
    const active = () => locationRead === attempt && input.isCurrent() && panel.element.open && button.isConnected;
    try {
      const result = await input.locate({ sessionId: pair.sessionId, artifactRef: pair.artifactRef, baseArtifactRef: pair.baseArtifactRef, side,
        ...(note.sourceId === undefined ? {} : { sourceId: note.sourceId }), noteId: note.noteId }, attempt.signal);
      if (!active()) return;
      if (!isScoreArtifactDiffLocation(result) || result.sessionId !== pair.sessionId || result.artifactRef !== pair.artifactRef ||
          result.baseArtifactRef !== pair.baseArtifactRef || result.version !== pair.version || result.baseVersion !== pair.baseVersion ||
          result.side !== side || result.note.noteId !== note.noteId || result.note.sourceId !== note.sourceId)
        throw new Error("This note is unavailable in the selected score version.");
      const version = side === "before" ? pair.baseVersion : pair.version;
      status.hidden = true;
      await input.preview.showComparisonLocation(result, () => [
        t(side === "before" ? "Baseline v{version}" : "Current v{version}", { version: String(version) }),
        result.note.sourceId === undefined ? result.note.sourceName : "", source(result.note), pitchMode(result.note), position(result.note),
      ].filter(Boolean).join(" · "), () => {
        const previous = trigger;
        cancelLocation();
        (previous?.isConnected && panel.element.open ? previous : panel.summary).focus();
      });
    } catch (error) {
      if (active()) {
        bindings.text(status, () => t(error instanceof Error ? error.message : "This note is unavailable in the selected score version."));
        status.hidden = false;
      }
    } finally { if (locationRead === attempt) locationRead = undefined; }
  }
  function renderInformation(groups: ScoreArtifactDiff["documentInfoChanges"], baseVersion: number, version: number) {
    if (!groups?.length) return;
    const info = node("div", "artifact-score-info");
    info.append(node("h4", "", () => t("Score information")));
    function sideView(side: ScoreSourceInfoSide | ScoreWorkInfoSide, before: boolean) {
      const column = node("div", "artifact-score-info-side");
      column.append(node("p", "artifact-score-info-side-heading", () => {
        const versionLabel = t(before ? "Baseline v{version}" : "Current v{version}", { version: String(before ? baseVersion : version) });
        const owner = "kind" in side ? t(side.kind === "leaf" ? "Score" : "Project") :
          t("Source {number} · {name}", { number: String(side.index + 1), name: side.title || t("Untitled") });
        return versionLabel + " · " + owner;
      }));
      const fields = node("dl", "artifact-score-info-fields");
      for (const field of SCORE_DOCUMENT_INFO_FIELDS) {
        const value = side.fields[field];
        if (value === undefined) continue;
        const row = node("div", ""), fieldValue = node("dd", "artifact-score-info-value");
        row.append(node("dt", "", () => t(infoLabels[field])), fieldValue);
        if (!value.length) {
          const empty = node("span", "artifact-score-info-empty", () => t("No value"));
          empty.setAttribute("role", "note");
          fieldValue.append(empty);
        } else if (Array.isArray(value)) {
          const people = node("ul", "");
          for (const name of value) people.append(node("li", "", name));
          fieldValue.append(people);
        } else bindings.text(fieldValue, value);
        fields.append(row);
      }
      if (fields.childElementCount) column.append(fields);
      return column;
    }
    for (const group of groups) {
      const section = node("div", "artifact-score-info-group");
      if (!group.before || !group.after) section.append(node("p", "field-hint", () => t(group.before
        ? "Source only in the baseline version" : "Source only in the current version")));
      const sides = node("div", "artifact-score-info-sides");
      if (group.before) sides.append(sideView(group.before, true));
      if (group.after) sides.append(sideView(group.after, false));
      section.append(sides); info.append(section);
    }
    content.append(info);
  }
  function render(result: ScoreArtifactDiff, request: { offset?: number; baseArtifactRef: string }) {
    const { sessionId, artifactRef, baseArtifactRef, baseVersion, version, offset, limit, total, counts,
      rows: changes, nextOffset, documentInfoChanges } = result;
    if (offset !== (request.offset ?? 0) || version !== artifact.version?.number ||
        baseVersion !== artifact.versions?.find(entry => entry.id === request.baseArtifactRef)?.number)
      throw new Error("Version differences are unavailable.");
    const focusLost = content.contains(document.activeElement);
    cancelLocation();
    let notes = content.lastElementChild;
    if (!notes) {
      content.replaceChildren(node("p", "artifact-diff-overview", () => t("Baseline v{base} → current v{version}", {
        base: String(baseVersion), version: String(version) })));
      renderInformation(documentInfoChanges, baseVersion, version);
      notes = node("div", "artifact-score-note-page");
      content.append(notes);
    }
    notes.replaceChildren();
    const pair: ScoreVersionPair = { sessionId, artifactRef, baseArtifactRef, baseVersion, version };
    notes.append(node("p", "field-hint", () => t("Notated notes · {added} added, {removed} removed, {modified} modified, {incomparable} incomparable, {unchanged} unchanged", {
      added: String(counts.added), removed: String(counts.removed), modified: String(counts.modified),
      incomparable: String(counts.incomparable), unchanged: String(counts.unchanged) })));
    if (!total) notes.append(node("p", "field-hint", () => t("No changes in notated pitch, duration, or position.")));
    const locationStatus = node("p", "field-hint"); locationStatus.setAttribute("role", "status"); locationStatus.hidden = true;
    const rows = node("ul", "artifact-score-changes");
    for (const row of changes) {
      const li = node("li", "artifact-score-change"), details = node("div", "artifact-score-change-fields");
      const actions = node("div", "artifact-score-change-actions");
      const anchor = row.kind === "removed" ? row.before : row.after;
      details.append(node("strong", "", () => source(anchor) + " · " + position(anchor)));
      const link = (side: ScoreArtifactDiffLocation["side"], note: ScoreDiffNote) => {
        const base = side === "before", number = String(base ? baseVersion : version);
        const button = node("button", "secondary action-tooltip", `v${number}`); button.type = "button";
        const name = () => t(base ? "View baseline version v{version}" : "View current version v{version}", { version: number });
        bindings.attribute(button, "aria-label", name); bindings.attribute(button, "data-tooltip", name);
        button.addEventListener("click", () => { void locate(pair, side, note, button, locationStatus); }); actions.append(button);
      };
      if (row.kind === "added" || row.kind === "removed") {
        details.append(node("span", "", () => [t(row.kind === "added" ? "Added note" : "Removed note"),
          pitch(anchor), pitchMode(anchor), duration(anchor)].join(" · ")));
        link(row.kind === "added" ? "after" : "before", anchor);
      } else {
        const fieldValue = (field: ScoreNoteDiffField, note: ScoreDiffNote, other: ScoreDiffNote) => {
          if (field === "pitch") return row.before.pitchView === row.after.pitchView ? pitch(note) : pitch(note) + " (" + pitchMode(note) + ")";
          if (field === "duration") return duration(note);
          return source(note, other) + " · " + position(note) + " · " + t("Source beat {beat}", { beat: new Fraction(note.at).add(1).toFraction(true) });
        };
        for (const field of row.changed) {
          if (field === "pitch" && !row.pitchComparable) continue;
          details.append(node("span", "", () => [field === "pitch" ? (row.before.pitchView === row.after.pitchView ? pitchMode(row.after) : t("Pitch")) : t(field === "duration" ? "Note duration" : "Position"),
            fieldValue(field, row.before, row.after) + " → " + fieldValue(field, row.after, row.before)].join(" · ")));
        }
        if (!row.pitchComparable) details.append(node("span", "", () => t("Pitch representations cannot be aligned.") + " " +
          [row.before, row.after].map(note => pitch(note) + " (" + pitchMode(note) + ")").join(" → ")));
        link("before", row.before); link("after", row.after);
      }
      li.append(details, actions); rows.append(li);
    }
    if (rows.childElementCount) notes.append(rows);
    notes.append(locationStatus);
    if (offset > 0 || nextOffset !== undefined) {
      const pages = node("div", "artifact-page-controls");
      const page = (label: string, offset: number | undefined) => {
        const button = node("button", "secondary", () => t(label)); button.type = "button"; button.disabled = offset === undefined;
        button.addEventListener("click", () => { if (offset !== undefined) panel.page(offset); }); return button;
      };
      const first = String(offset + 1), last = String(offset + changes.length);
      pages.append(page("Previous page", offset ? Math.max(0, offset - limit) : undefined),
        node("span", "field-hint", () => t("{first}–{last} of {total}", { first, last, total: String(total) })),
        page("Next page", nextOffset)); notes.append(pages);
    }
    if (focusLost) panel.summary.focus();
  }
  return { element: panel.element, resume: panel.resume, dispose: panel.dispose,
    update(value: typeof artifact) { artifact = value; panel.update(value); } };
}
