import type { ReviewDiffComment, ReviewDiffRow } from "../../score/review-version-diff.js";
import Fraction from "fraction.js";
import type { ScoreArtifactDiff, ScoreArtifactDiffLocation, ScoreArtifactDiffRequest, ScoreArtifactDiffLocationRequest } from "../../app/score/artifact-diff.js";
import type { ScoreDocumentInfoChangeGroup, ScoreSourceInfoSide, ScoreWorkInfoSide } from "../../score/document-info-version-diff.js";
import type { ScoreDiffNote, ScoreNoteDiffField, ScoreNoteDiffRow } from "../../score/note-version-diff.js";
import { SCORE_DOCUMENT_INFO_FIELDS } from "../../score/types.js";
import { createArtifactVersionComparison, type ArtifactComparisonInput } from "./artifact-version-comparison.js";
import { writtenPitchLabel } from "./score/labels.js";
import type { ScorePreviewHeading, ScorePreviewNavigation, createSavedScorePreview } from "./score/preview.js";
import { isScoreArtifactDiff, isScoreArtifactDiffLocation } from "./wire-contracts/score-artifact-diff.js";

import { notationDiffLabels } from "./score-notation-diff-labels.js";
import { sameJsonData } from "./wire-contracts/primitives.js";
import type { ScoreDiffTarget } from "../../score/version-diff-target.js";

const infoLabels = {
  title: "Title", subtitle: "Subtitle", composers: "Composers", lyricists: "Lyricists", copyright: "Copyright",
} as const;

type ScoreVersionPair = Pick<ScoreArtifactDiff, "sessionId" | "artifactRef" | "baseArtifactRef" | "version" | "baseVersion">;
type ReviewDiffAnchor = ReviewDiffComment['anchors'][number];

function reviewAttachmentChange(before: ReviewDiffAnchor, after: ReviewDiffAnchor) {
  if (before.sourceId !== after.sourceId) return 'Attached source changed';
  if (before.occurrenceId !== after.occurrenceId) return 'Attached occurrence changed';
  if (after.kind === 'note') {
    if (before.kind !== 'note') return 'Reattached to a note';
    if (before.noteId !== after.noteId || before.offset !== after.offset) return 'Attached note changed';
  } else if (after.kind === 'staff') {
    if (before.kind !== 'staff') return 'Reattached to a staff position';
    if (before.laneId !== after.laneId) return 'Attached project lane changed';
    if (before.partId !== after.partId || before.staff !== after.staff || before.at !== after.at || before.end !== after.end)
      return 'Reattached to a staff position';
  } else if (before.kind === 'detached' && before.last.partId !== after.last.partId) {
    return 'Last known part changed';
  }
}

export function createScoreArtifactDiffView(input: ArtifactComparisonInput & {
  read(request: ScoreArtifactDiffRequest, signal?: AbortSignal): Promise<unknown>;
  locate(request: ScoreArtifactDiffLocationRequest, signal?: AbortSignal): Promise<unknown>;
  preview: ReturnType<typeof createSavedScorePreview>;
}) {
  let artifact = input.artifact, scope: ScoreArtifactDiff["scope"] = "notated-notes";
  let comparisonNavigation: ScorePreviewNavigation | undefined;
  const panel = createArtifactVersionComparison({ ...input, isResult: isScoreArtifactDiff, render, onCancel: cancelLocation, clearOnClose: true,
    read: ({ sessionId, artifactRef, baseArtifactRef, offset }, signal) => {
      const useParent = offset === undefined && baseArtifactRef === artifact.version?.derivedFromId;
      return input.read({ sessionId, artifactRef, ...(useParent ? {} : { baseArtifactRef }),
        ...(offset === undefined ? {} : { offset }), ...(scope === "notated-notes" ? {} : { scope }), limit: 8 }, signal);
    } });
  const { t, node, bindings, content } = panel;
  const notation = notationDiffLabels(t);
  const scopeField = node("label", "artifact-version-field artifact-diff-scope");
  const scopeSelect = node("select", "");
  scopeSelect.name = "score-difference-scope";
  for (const [value, label] of [["notated-notes", "Notes"], ["markings-tempo-layouts", "Markings, tempo, and layouts"], ["review-comments", "Review comments"]] as const) {
    const option = node("option", "", () => t(label)); option.value = value; scopeSelect.append(option);
  }
  scopeField.append(node("span", "", () => t("Show")), scopeSelect);
  panel.summary.nextElementSibling!.after(scopeField);
  scopeSelect.addEventListener("change", () => {
    const next = scopeSelect.value;
    if ((next === "notated-notes" || next === "markings-tempo-layouts" || next === "review-comments") && next !== scope) {
      scope = next;
      panel.reset();
    }
  });

  function cancelLocation() {
    const navigation=comparisonNavigation;
    comparisonNavigation=undefined;
    const focusReturn = input.preview.element.contains(document.activeElement);
    if (navigation && input.preview.restoreCurrent(navigation) && focusReturn && panel.summary.isConnected) panel.summary.focus({ preventScroll: true });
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
  type LocationTarget = { note: ScoreDiffNote } | { target: ScoreDiffTarget; label(): ScorePreviewHeading };
  function unavailable(location: LocationTarget) {
    return "note" in location ? "This note is unavailable in the selected score version." : "This location is unavailable in the selected score version.";
  }
  async function readLocation(pair: ScoreVersionPair, side: ScoreArtifactDiffLocation["side"], location: LocationTarget, signal: AbortSignal) {
    const versionPair = { sessionId: pair.sessionId, artifactRef: pair.artifactRef, baseArtifactRef: pair.baseArtifactRef, side };
    const request: ScoreArtifactDiffLocationRequest = "note" in location
      ? { ...versionPair, ...(location.note.sourceId === undefined ? {} : { sourceId: location.note.sourceId }), noteId: location.note.noteId }
      : { ...versionPair, target: location.target };
    const result = await input.locate(request, signal);
    if (isScoreArtifactDiffLocation(result) && result.sessionId === pair.sessionId && result.artifactRef === pair.artifactRef &&
        result.baseArtifactRef === pair.baseArtifactRef && result.version === pair.version && result.baseVersion === pair.baseVersion && result.side === side) {
      if ("target" in location && "target" in result && sameJsonData(location.target, result.target)) return { result, label: location.label };
      if ("note" in location && "note" in result && result.note.noteId === location.note.noteId && result.note.sourceId === location.note.sourceId) {
        const { note } = result;
        return { result, label: () => ({ title: [note.sourceId === undefined ? note.sourceName : "", source(note), pitchMode(note), position(note)].filter(Boolean).join(" · ") }) };
      }
    }
    throw new Error(unavailable(location));
  }
  async function locate(pair: ScoreVersionPair, side: ScoreArtifactDiffLocation["side"], location: LocationTarget,
    button: HTMLButtonElement, status: HTMLParagraphElement) {
    cancelLocation();
    const attempt=comparisonNavigation=input.preview.beginNavigation();
    const hideStatus=()=>{status.hidden=true;};
    attempt.signal.addEventListener('abort',hideStatus,{once:true});
    status.hidden = false; bindings.text(status, () => t("note" in location ? "Reading score location…" : "Reading comparison location…"));
    const active = () => attempt.current() && input.isCurrent() && panel.element.open && button.isConnected;
    try {
      const { result, label } = await readLocation(pair, side, location, attempt.signal);
      if (!active()) return;
      const version = side === "before" ? pair.baseVersion : pair.version;
      status.hidden = true;
      await input.preview.showComparisonLocation(result, () => {
        const heading = label();
        const versionLabel = t(side === "before" ? "Baseline v{version}" : "Current v{version}", { version: String(version) });
        return { ...heading, title: versionLabel + " · " + heading.title };
      }, () => {
        cancelLocation();
        (button.isConnected && panel.element.open ? button : panel.summary).focus();
      }, attempt, async (comment, signal) => {
        const target = { kind: 'review-comment' as const, commentId: comment.id };
        return (await readLocation(pair, side, { target, label }, signal)).result.document;
      });
    } catch (error) {
      if (active()) {
        bindings.text(status, () => t(error instanceof Error ? error.message : unavailable(location)));
        status.hidden = false;
      }
    } finally { attempt.signal.removeEventListener('abort',hideStatus);attempt.finish(); }
  }
  function renderInformation(groups: ScoreDocumentInfoChangeGroup[] | undefined, baseVersion: number, version: number) {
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
  function reviewAddress(anchor:ReviewDiffAnchor):string {
    const parts:string[]=[],origin=anchor.origin;
    if(origin){
      parts.push(t('Source {number} · {name}',{number:String(origin.sourceNumber),name:origin.sourceName}));
      if(origin.laneNumber)parts.push(t('Project lane {number}',{number:String(origin.laneNumber)}));
      else if(origin.occurrenceNumber)parts.push(t('Occurrence {number} · project beat {beat}',{number:String(origin.occurrenceNumber),beat:new Fraction(origin.occurrenceAt!).add(1).toFraction()}));
      else parts.push(t('All occurrences'));
    }
    const position=origin?.native??anchor.last;
    parts.push(position.partName,t('Staff')+' '+position.staff,t('Measure')+' '+(position.measureIndex+1),t('Beat')+' '+new Fraction(position.offset).add(1).toFraction());
    if(anchor.kind==='note'&&!new Fraction(anchor.offset).equals(0))parts.push(t('Note offset {offset} (quarter notes)',{offset:anchor.offset}));
    if(anchor.kind==='staff'&&anchor.end)parts.push(t('Length {beats} beats',{beats:new Fraction(anchor.end).sub(anchor.at).toFraction()}));
    if(anchor.kind==='detached')parts.push(t('Needs reattachment'));
    return parts.filter(Boolean).join(' · ');
  }
  function renderReview(row: ReviewDiffRow, pair: ScoreVersionPair, status: HTMLParagraphElement) {
    const section = node("section", "artifact-score-info-sides");
    for (const side of ["before", "after"] as const) {
      const comment = side === "before" ? ("before" in row ? row.before : undefined) : ("after" in row ? row.after : undefined);
      if (!comment) continue;
      const body = node("div", "artifact-score-info-side");
      const addresses=node('ul','');
      for(const [i,anchor] of comment.anchors.entries()){
        const prior=side==='after' && row.kind==='modified'?row.before.anchors[i]:undefined;
        addresses.append(node('li','',()=>{
          const address=reviewAddress(anchor);
          const change=prior && reviewAddress(prior)===address ? reviewAttachmentChange(prior,anchor) : undefined;
          return change ? address+' · '+t(change) : address;
        }));
      }
      const button = node("button", "secondary", () => t(side === "before" ? "Show baseline location" : "Show current location"));
      button.type = "button";
      const target = { kind: "review-comment" as const, commentId: comment.id };
      button.addEventListener("click", () => { void locate(pair, side, { target, label: () => ({ title: t("Review comments") }) }, button, status); });
      body.append(node("p", "", comment.text), node("p", "field-hint", () => t(comment.resolution==='resolved'?'Resolved':'Open')), addresses, button);
      section.append(body);
    }
    return section;
  }
  function render(result: ScoreArtifactDiff, request: { offset?: number; baseArtifactRef: string }) {
    const { sessionId, artifactRef, baseArtifactRef, baseVersion, version, offset, limit, total, counts, nextOffset } = result;
    if (result.scope !== scope || result.scope !== "notated-notes" && limit !== 8 ||
        offset !== (request.offset ?? 0) || version !== artifact.version?.number ||
        baseVersion !== artifact.versions?.find(entry => entry.id === request.baseArtifactRef)?.number)
      throw new Error("Version differences are unavailable.");
    const focusLost = content.contains(document.activeElement);
    cancelLocation();
    let notes = content.lastElementChild;
    if (!notes) {
      content.replaceChildren(node("p", "artifact-diff-overview", () => t("Baseline v{base} → current v{version}", {
        base: String(baseVersion), version: String(version) })));
      if (result.scope !== "review-comments") renderInformation(result.documentInfoChanges, baseVersion, version);
      notes = node("div", "artifact-score-note-page");
      content.append(notes);
    }
    notes.replaceChildren();
    const pair: ScoreVersionPair = { sessionId, artifactRef, baseArtifactRef, baseVersion, version };
    const countsText = { added: String(counts.added), removed: String(counts.removed), modified: String(counts.modified) };
    notes.append(node("p", "field-hint", () => result.scope === "notated-notes"
      ? t("Notated notes · {added} added, {removed} removed, {modified} modified, {incomparable} incomparable, {unchanged} unchanged", {
        ...countsText, incomparable: String(result.counts.incomparable), unchanged: String(result.counts.unchanged) })
      : result.scope === "review-comments" ? t("Review comments") + " · " + t("{added} added, {removed} removed, {modified} modified", countsText)
      : t("Markings, tempo, and layouts · {added} added, {removed} removed, {modified} modified", countsText)));
    if (!total && result.scope !== "review-comments") notes.append(node("p", "field-hint", () => t(result.scope === "notated-notes"
      ? "No changes in notated pitch, duration, or position." : "No changes in markings, tempo, or named layouts.")));
    const locationStatus = node("p", "field-hint"); locationStatus.setAttribute("role", "status"); locationStatus.hidden = true;
    const rows = node("ul", "artifact-score-changes");
    if (result.scope === "review-comments") {
      for (const row of result.rows) notes.append(renderReview(row, pair, locationStatus));
    } else for (const row of result.rows) {
      const li = node("li", "artifact-score-change"), details = node("div", "artifact-score-change-fields");
      const actions = node("div", "artifact-score-change-actions");
      const link = (side: ScoreArtifactDiffLocation["side"], location: LocationTarget) => {
        const base = side === "before", number = String(base ? baseVersion : version);
        const button = node("button", "secondary action-tooltip", `v${number}`); button.type = "button";
        const name = () => t(base ? "View baseline version v{version}" : "View current version v{version}", { version: number });
        bindings.attribute(button, "aria-label", name); bindings.attribute(button, "data-tooltip", name);
        button.addEventListener("click", () => { void locate(pair, side, location, button, locationStatus); }); actions.append(button);
      };
      if ("category" in row) {
        details.classList.add("artifact-score-notation-values");
        details.append(node("strong", "", () => notation.heading(row)));
        for (const detail of notation.details(row)) details.append(node("span", "", detail));
        for (const side of ["before", "after"] as const) {
          const location = notation.location(row, side);
          if (location) link(side, location);
        }
      } else renderNote(row, details, link);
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
      const first = String(offset + 1), last = String(offset + result.rows.length);
      pages.append(page("Previous page", offset ? Math.max(0, offset - limit) : undefined),
        node("span", "field-hint", () => t("{first}–{last} of {total}", { first, last, total: String(total) })),
        page("Next page", nextOffset)); notes.append(pages);
    }
    if (focusLost) panel.summary.focus();
  }
  function renderNote(row: ScoreNoteDiffRow, details: HTMLElement, link: (side: ScoreArtifactDiffLocation["side"], location: LocationTarget) => void) {
    const anchor = row.kind === "removed" ? row.before : row.after;
    details.append(node("strong", "", () => source(anchor) + " · " + position(anchor)));
    if (row.kind === "added" || row.kind === "removed") {
      details.append(node("span", "", () => [t(row.kind === "added" ? "Added note" : "Removed note"),
        pitch(anchor), pitchMode(anchor), duration(anchor)].join(" · ")));
      link(row.kind === "added" ? "after" : "before", { note: anchor });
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
      link("before", { note: row.before }); link("after", { note: row.after });
    }
  }
  return { element: panel.element, resume: panel.resume, dispose: panel.dispose,
    update(value: typeof artifact) { artifact = value; panel.update(value); } };
}
