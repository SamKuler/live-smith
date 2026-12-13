import Fraction from "fraction.js";
import { formatBassFigures } from "../../score/figured-bass-input.js";
import { FULL_SCORE_LAYOUT_ID } from "../../score/layouts.js";
import type { ScoreNotationDiffTarget } from "../../score/version-diff-target.js";
import type { ScoreLayoutDiffMeasure, ScoreLayoutDiffPart, ScoreLayoutDiffPosition, ScoreLayoutDiffSide, ScoreLayoutDiffValue, ScoreNotationDiffAnnotation,
  ScoreNotationDiffAnnotationField, ScoreNotationDiffAttachment, ScoreNotationDiffNativeAddress,
  ScoreNotationDiffRow } from "../../score/notation-version-diff.js";
import type { ProjectTempoEvent } from "../../score/types.js";
import { formatScoreMessage, noteValueLabel, staffSpacesFromTenths } from "./score/labels.js";
import type { ScorePreviewHeading } from "./score/preview.js";

const annotationLabels = {
  words: "Text marking", rehearsal: "Rehearsal mark", dynamics: "Dynamics", lyric: "Lyrics", "figured-bass": "Figured bass", tempo: "Notated tempo",
  harmony: "Chord symbol", "time-signature": "Time signature",
};
const layoutLabels: Record<keyof ScoreLayoutDiffValue, string> = {
  layout: "Named layout", name: "Layout name", "member-mode": "Visible parts", member: "Visible parts", "part-selection": "Visible staves and voices",
  cover: "Cover page", blankPages: "Blank pages before music", page: "Page settings", paper: "Paper", orientation: "Orientation", top: "Top margin (mm)", right: "Right margin (mm)",
  bottom: "Bottom margin (mm)", left: "Left margin (mm)", staffSize: "Staff size (mm)", systemDistance: "System distance (mm)",
  "page-override": "Page override",
  "break-mode": "System and page breaks", break: "Layout break", "multi-measure-rests": "Combine silent measures",
  "rest-split": "Split before measure", "measure-spacing": "Measure spacing", "hidden-word": "Text visibility",
};
const changeLabels = { added: "Added", removed: "Removed", modified: "Modified" };
const annotationFields: Record<ScoreNotationDiffAnnotationField, string> = {
  content: "Marking content", position: "Position", attachment: "Attachment", placement: "Placement",
};

type Translate = (message: string, values?: Record<string, string>) => string;
type LayoutRow = Extract<ScoreNotationDiffRow, { category: "layout" }>;
type MeasureAddress = ScoreLayoutDiffMeasure | ScoreNotationDiffNativeAddress;

export function notationDiffLabels(t: Translate) {
  function sourcePart(address: ScoreNotationDiffNativeAddress, other?: ScoreNotationDiffNativeAddress) {
    const name = other && address.partId !== other.partId && address.partIndex === other.partIndex && address.partName === other.partName
      ? `${address.partName} (${address.partId})` : address.partName;
    const part = t("Part {number} · {name}", { number: String(address.partIndex + 1), name });
    if (address.sourceId === undefined) return part;
    return t("Source {number} · {name}", { number: String(address.sourceIndex + 1), name: address.sourceName || t("Untitled") }) + " / " + part;
  }
  function measureLabel(address: MeasureAddress, showOrdinal = Boolean(address.measureNumber && address.repeatedMeasureNumber)) {
    const index = String(address.measureIndex + 1);
    const label = address.measureNumber || index;
    return showOrdinal ? `${label} (#${index})` : label;
  }
  function measure(address: MeasureAddress, other?: MeasureAddress) {
    const label = measureLabel(address);
    if (other && address.measureIndex !== other.measureIndex &&
        (label === measureLabel(other) || measureLabel(address, false) === measureLabel(other, false))) {
      return measureLabel(address, true);
    }
    return label;
  }
  function nativePosition(address: ScoreNotationDiffNativeAddress, other?: ScoreNotationDiffNativeAddress) {
    const labels = [sourcePart(address, other), t("m. {measure} · beat {beat}", {
      measure: measure(address, other), beat: new Fraction(address.offset).add(1).toFraction(true),
    })];
    if (address.staff !== null) labels.push(t("staff {staff}", { staff: String(address.staff) }));
    if (address.voice) labels.push(t("voice {voice}", { voice: address.voice }));
    // A preceding duration change can move the source beat while this marking stays at its local address.
    if (other && address.at !== other.at && address.partId === other.partId &&
        address.measureIndex === other.measureIndex && address.offset === other.offset)
      labels.push(t("Source beat {beat}", { beat: new Fraction(address.at).add(1).toFraction(true) }));
    return labels.join(" · ");
  }
  function content(mark: ScoreNotationDiffAnnotation): string {
    const value = mark.content;
    const labels = [marking(mark)];
    if (value.kind !== "time-signature") {
      if (value.relativeX !== undefined) labels.push(t("Right (staff spaces)") + " " + staffSpacesFromTenths(value.relativeX));
      if (value.relativeY !== undefined) labels.push(t("Up (staff spaces)") + " " + staffSpacesFromTenths(value.relativeY));
    }
    return labels.join(" · ");
  }
  function marking(mark: ScoreNotationDiffAnnotation): string {
    const value = mark.content;
    switch (value.kind) {
      case "words":
      case "rehearsal": return value.text;
      case "harmony": return value.symbols.join(" · ");
      case "dynamics": return value.marks.map(mark => "symbol" in mark ? mark.symbol : mark.text).join(" · ");
      case "figured-bass": {
        const figures = formatBassFigures(value.figures);
        return [value.parentheses ? `(${figures})` : figures,
          ...(value.duration === undefined ? [] : [t("Length {beats} beats", { beats: value.duration })]),
          ...(value.visible === false ? [t("Hidden")] : []),
        ].join(" · ");
      }
      case "tempo": return value.beat === null ? t("Metronome mark") :
        `${t(noteValueLabel(value.beat.value))}${".".repeat(value.beat.dots)} = ${value.perMinute}`;
      case "time-signature": return [
        value.groups.map(group => `${group.beats}/${group.beatType}`).join(" + "),
        ...(value.symbol ? [t(value.symbol === "common" ? "Common time" : "Cut time")] : []),
        mark.staff === null ? t("All staves") : t("Independent barlines") + " " + t(value.independentBarlines ? "On" : "Off"),
        ...(value.pickup ? [t("Pickup length (quarter notes)") + " " + value.pickup] : []),
        ...(value.phase ? [t("Local bar offset {beats} beats", { beats: value.phase })] : []),
      ].join(" · ");
      case "lyric": {
        const syllabicLabels = { single: "Single syllable", begin: "First syllable", middle: "Middle syllable", end: "Last syllable" } as const;
        const extendLabels = { untyped: "Extend", start: "Start", continue: "Continue", stop: "Stop" } as const;
        const lyricType = { text: "", extend: "Extend", humming: "Humming", laughing: "Laughing" }[value.contentKind];
        const syllables = new Map<number, string[]>();
        for (const { syllableIndex, text } of value.runs) {
          const runs = syllables.get(syllableIndex) ?? [];
          runs.push(text); syllables.set(syllableIndex, runs);
        }
        const labels = new Map(value.syllabics.map(({ syllableIndex, value }) => [syllableIndex, value === null ? ""
          : Object.hasOwn(syllabicLabels, value) ? t(syllabicLabels[value]) : value]));
        const indices = new Set([...labels.keys(), ...syllables.keys(), ...value.elisions.keys()]);
        const segments = [...indices].sort((a, b) => a - b).map(index => {
          const runs = syllables.get(index), label = labels.get(index), elision = value.elisions[index]?.text ?? "";
          return (runs?.join(" / ") ?? "") + (label ? ` (${label})` : "") + elision;
        });
        const extend = value.extend === null ? "" : Object.hasOwn(extendLabels, value.extend) ? t(extendLabels[value.extend]) : value.extend;
        return [t("Verse {number}", { number: value.verse }), value.name === null ? "" : t("Lyric name {name}", { name: value.name }), lyricType && t(lyricType),
          segments.join(""), extend === "" ? "" : t("Lyric extension {type}", { type: extend })].filter(Boolean).join(" · ");
      }
    }
  }
  const attach = (value: ScoreNotationDiffAttachment) => value.kind === "note" ? t("Note {id}", { id: value.noteId }) :
    value.kind === "staff" ? t("Staff") : t("Score direction");
  const placement = (value: ScoreNotationDiffAnnotation["placement"]) => t(value === "above" ? "Above" : value === "below" ? "Below" : "Unspecified");
  function tempo(event: ProjectTempoEvent) {
    return [t("Project beat") + " " + new Fraction(event.at).toFraction(true), `${event.bpm} BPM`,
      ...(event.ramp ? [t("End beat") + " " + new Fraction(event.ramp.endAt).toFraction(true), `${event.ramp.endBpm} BPM`] : [])].join(" · ");
  }
  function layoutName(layout: ScoreLayoutDiffSide) {
    if (layout.target.layoutId === FULL_SCORE_LAYOUT_ID) return t("Full score");
    return layout.repeatedName || layout.name === t("Full score") ? t("Layout {number} · {name}", { number: String(layout.layoutIndex + 1), name: layout.name }) : layout.name;
  }
  function part(value: ScoreLayoutDiffPart) {
    return t("Part {number} · {name}", { number: String(value.partIndex + 1), name: value.partName });
  }
  function layoutMeasure(address: ScoreLayoutDiffMeasure) {
    return part(address) + " · " + t("m. {measure}", { measure: measure(address) });
  }
  function layoutPosition(value: ScoreLayoutDiffPosition) {
    return "measure" in value ? layoutMeasure(value.measure) : formatScoreMessage(value.positionLabel);
  }
  function pageLabel(row: Extract<LayoutRow, { field: "page-override" }>) {
    const pageNumber = (row.after.value ?? row.before.value!).pageNumber;
    return { pageNumber, context: t("Page {number}", { number: String(pageNumber) }) };
  }
  function paper(value: ScoreLayoutDiffValue["paper"]) {
    return value === null ? t("Use document page settings") : value === "letter" ? t("Letter") : value === "legal" ? t("Legal") : value.toUpperCase();
  }
  function orientation(value: ScoreLayoutDiffValue["orientation"]) {
    return t(value === null ? "Use document page settings" : value === "portrait" ? "Portrait" : "Landscape");
  }
  function layoutValue(row: Exclude<LayoutRow, { field: "layout" }>, side: "before" | "after"): string {
    switch (row.field) {
      case "name": return layoutName(row[side]);
      case "member-mode": return t(row[side].value === "all" ? "All parts" : "Selected parts");
      case "member": {
        const { part: member, included } = row[side].value;
        return part(member) + " · " + t(included === null ? "All parts" : included ? "Included" : "Excluded");
      }
      case "part-selection": {
        const { part: member, staves } = row[side].value;
        return [part(member), staves ? staves.map(({ staff, voices }) => [
          t("Staff {staff}", { staff: String(staff) }),
          ...(voices ? voices.map(voice => t("Voice {voice}", { voice })) : [t("All voices")]),
        ].join(" · ")).join(" / ") : t("All staves")].join(" · ");
      }
      case "page": return t(row[side].value ? "Layout page settings" : "Use document page settings");
      case "paper": return paper(row[side].value);
      case "orientation": return orientation(row[side].value);
      case "page-override": {
        const page = row[side].value, other = row[side === "before" ? "after" : "before"].value;
        if (!page) return t("Use layout defaults");
        const fields = [];
        if (page.paper !== other?.paper) fields.push(paper(page.paper));
        if (page.orientation !== other?.orientation) fields.push(orientation(page.orientation));
        for (const edge of ["top", "right", "bottom", "left"] as const) {
          if (page.margins[edge] !== other?.margins[edge]) fields.push(t(layoutLabels[edge]) + " " + page.margins[edge]);
        }
        return fields.join(" · ");
      }
      case "top": case "right": case "bottom": case "left": case "staffSize": case "systemDistance":
        return row[side].value === null ? t("Use document page settings") : String(row[side].value);
      case "break-mode": return t(row[side].value === "inherited" ? "Use document breaks" : "Set layout breaks");
      case "break": {
        const value = row[side].value;
        return layoutPosition(value) + " · " + t(value.kind === null ? "No break" : value.kind === "system" ? "System break" : "Page break");
      }
      case "blankPages": return String(row[side].value);
      case "cover": case "multi-measure-rests": return t(row[side].value ? "On" : "Off");
      case "rest-split": return layoutPosition(row[side].value) + " · " + t(row[side].value.split ? "Split" : "No split");
      case "measure-spacing": {
        const value = row[side].value;
        return layoutPosition(value) + " · " + (value.percent === null ? t("Unspecified") : value.percent + "%");
      }
      case "hidden-word": {
        const word = row[side].value;
        return word === null ? t("This version has no matching text.") :
          [nativePosition(word.address), word.text, t(word.hidden ? "Hidden" : "Visible")].join(" · ");
      }
    }
  }
  function heading(row: ScoreNotationDiffRow) {
    const status = t(changeLabels[row.kind]);
    if (row.category === "annotation") {
      const anchor = row.kind === "removed" ? row.before : row.after;
      return status + " · " + t(annotationLabels[anchor.content.kind]);
    }
    if (row.category === "project-tempo") return status + " · " + t("Project tempo");
    const anchor = row.kind === "removed" ? row.before : row.after;
    return [status, t(layoutLabels[row.field]), layoutName(anchor),
      ...(row.field === "page-override" ? [pageLabel(row).context] : [])].join(" · ");
  }
  function details(row: ScoreNotationDiffRow): (() => string)[] {
    if (row.category === "annotation") {
      if (row.kind !== "modified") {
        const mark = row.kind === "removed" ? row.before : row.after;
        if (mark.content.kind === "time-signature") return [() => nativePosition(mark), () => content(mark)];
        return [() => nativePosition(mark), () => [content(mark), attach(mark.attachment), placement(mark.placement)].join(" · ")];
      }
      const { before, after } = row;
      const values = (field: ScoreNotationDiffAnnotationField, mark: ScoreNotationDiffAnnotation, other: ScoreNotationDiffAnnotation) => {
        if (field === "content") return content(mark);
        if (field === "attachment") return attach(mark.attachment);
        if (field === "placement") return placement(mark.placement);
        return nativePosition(mark, other);
      };
      const changes = row.changed.map(field => () =>
        t(annotationFields[field]) + " · " + values(field, before, after) + " → " + values(field, after, before));
      return row.changed.includes("position") ? changes : [() => nativePosition(after, before), ...changes];
    }
    if (row.category === "project-tempo") return [() => row.kind === "modified" ? tempo(row.before) + " → " + tempo(row.after)
      : tempo(row.kind === "removed" ? row.before : row.after)];
    return row.field === "layout" ? [] : [() => layoutValue(row, "before") + " → " + layoutValue(row, "after")];
  }
  function location(row: ScoreNotationDiffRow, side: "before" | "after"): { target: ScoreNotationDiffTarget; label(): ScorePreviewHeading } | undefined {
    if (side === "before" && row.kind === "added" || side === "after" && row.kind === "removed") return;
    if (row.category === "annotation") {
      const mark = row.kind === "added" ? row.after : row.kind === "removed" ? row.before : row[side];
      const other = row.kind === "modified" ? row[side === "before" ? "after" : "before"] : undefined;
      return { target: mark.target, label: () => ({
        title: t(annotationLabels[mark.content.kind]),
        context: [mark.sourceId === undefined ? mark.sourceName : "", nativePosition(mark, other)].filter(Boolean).join(" · "),
      }) };
    }
    if (row.category === "project-tempo") {
      const event = row.kind === "added" ? row.after : row.kind === "removed" ? row.before : row[side];
      return { target: { kind: "project-tempo", eventId: event.id }, label: () => ({ title: t("Project tempo"), context: tempo(event) }) };
    }
    const layout = row.kind === "added" ? row.after : row.kind === "removed" ? row.before : row[side];
    return { target: layout.target, label: () => ({
      title: layoutName(layout),
      ...(row.field === "page-override" && pageLabel(row)),
      ...(row.field === "break" || row.field === "rest-split" || row.field === "measure-spacing"
        ? { context: layoutPosition(row[side].value) } : {}),
    }) };
  }
  return { heading, details, location };
}
