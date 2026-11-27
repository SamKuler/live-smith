import Fraction from "fraction.js";
import type { ScoreArtifactDiff, ScoreArtifactDiffLocation, ScoreArtifactDiffRequest, ScoreArtifactDiffLocationRequest } from "../../app/score/artifact-diff.js";
import type { ScoreDiffNote, ScoreNoteDiffField } from "../../score/note-version-diff.js";
import { createArtifactVersionComparison, type ArtifactComparisonInput } from "./artifact-version-comparison.js";
import { writtenPitchLabel } from "./score/labels.js";
import type { createSavedScorePreview } from "./score/preview.js";
import { isScoreArtifactDiff, isScoreArtifactDiffLocation } from "./wire-contracts/score-artifact-diff.js";

export function createScoreArtifactDiffView(input: ArtifactComparisonInput & {
  read(request: ScoreArtifactDiffRequest, signal?: AbortSignal): Promise<unknown>;
  locate(request: ScoreArtifactDiffLocationRequest, signal?: AbortSignal): Promise<unknown>;
  preview: ReturnType<typeof createSavedScorePreview>;
}) {
  let artifact = input.artifact;
  let locationRead: AbortController | undefined, trigger: HTMLButtonElement | undefined;
  let locationStatus: HTMLParagraphElement | undefined;
  const panel = createArtifactVersionComparison({ ...input, isResult: isScoreArtifactDiff, render, onCancel: cancelLocation,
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
    if (locationStatus) locationStatus.hidden = true;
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
  async function locate(pair: ScoreArtifactDiff, side: ScoreArtifactDiffLocation["side"], note: ScoreDiffNote, button: HTMLButtonElement) {
    cancelLocation();
    const attempt = new window.AbortController(); locationRead = attempt; trigger = button;
    const status = locationStatus!;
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
  function render(result: ScoreArtifactDiff, request: { offset?: number; baseArtifactRef: string }) {
    if (result.offset !== (request.offset ?? 0) || result.version !== artifact.version?.number ||
        result.baseVersion !== artifact.versions?.find(version => version.id === request.baseArtifactRef)?.number)
      throw new Error("Version differences are unavailable.");
    const focusLost = content.contains(document.activeElement);
    cancelLocation(); content.replaceChildren();
    content.append(node("p", "artifact-diff-overview", () => t("Baseline v{base} → current v{version}", {
      base: String(result.baseVersion), version: String(result.version) })));
    const counts = result.counts;
    content.append(node("p", "field-hint", () => t("Notated notes · {added} added, {removed} removed, {modified} modified, {incomparable} incomparable, {unchanged} unchanged", {
      added: String(counts.added), removed: String(counts.removed), modified: String(counts.modified),
      incomparable: String(counts.incomparable), unchanged: String(counts.unchanged) })));
    if (!result.total) content.append(node("p", "field-hint", () => t("No changes in notated pitch, duration, or position.")));
    const rows = node("ul", "artifact-score-changes");
    for (const row of result.rows) {
      const li = node("li", "artifact-score-change"), details = node("div", "artifact-score-change-fields");
      const actions = node("div", "artifact-score-change-actions");
      const anchor = row.kind === "removed" ? row.before : row.after;
      details.append(node("strong", "", () => source(anchor) + " · " + position(anchor)));
      const link = (side: ScoreArtifactDiffLocation["side"], note: ScoreDiffNote) => {
        const base = side === "before", version = String(base ? result.baseVersion : result.version);
        const button = node("button", "secondary action-tooltip", `v${version}`); button.type = "button";
        const name = () => t(base ? "View baseline version v{version}" : "View current version v{version}", { version });
        bindings.attribute(button, "aria-label", name); bindings.attribute(button, "data-tooltip", name);
        button.addEventListener("click", () => { void locate(result, side, note, button); }); actions.append(button);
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
    if (rows.childElementCount) content.append(rows);
    locationStatus = node("p", "field-hint"); locationStatus.setAttribute("role", "status"); locationStatus.hidden = true;
    content.append(locationStatus);
    if (result.offset > 0 || result.nextOffset !== undefined) {
      const pages = node("div", "artifact-page-controls");
      const page = (label: string, offset: number | undefined) => {
        const button = node("button", "secondary", () => t(label)); button.type = "button"; button.disabled = offset === undefined;
        button.addEventListener("click", () => { if (offset !== undefined) panel.page(offset); }); return button;
      };
      pages.append(page("Previous page", result.offset ? Math.max(0, result.offset - result.limit) : undefined),
        node("span", "field-hint", () => t("{first}–{last} of {total}", { first: String(result.offset + 1), last: String(result.offset + result.rows.length), total: String(result.total) })),
        page("Next page", result.nextOffset)); content.append(pages);
    }
    if (focusLost) panel.summary.focus();
  }
  return { element: panel.element, resume: panel.resume, dispose: panel.dispose,
    update(value: typeof artifact) { artifact = value; panel.update(value); } };
}
