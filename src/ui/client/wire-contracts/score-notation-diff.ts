import Fraction from "fraction.js";
import type { ScoreLayoutDiffValue, ScoreNotationDiffNativeAddress, ScoreNotationDiffRow } from "../../../score/notation-version-diff.js";
import { isLayoutDiffBoundary, isScoreDiffTarget } from "../../../score/version-diff-target.js";
import { ANNOTATION_OFFSETS, DYNAMIC_SYMBOLS } from "../../../score/annotation-types.js";
import { isScorePageOverrides } from "../../../score/layouts.js";
import { matchesMeterSymbol, MAX_METER_BEATS, MAX_METER_GROUPS, METER_BEAT_UNITS } from "../../../score/meter-scope.js";
import { MAX_MEASURE_SPACING_PERCENT, MAX_SCORE_BLANK_PAGES, MIN_MEASURE_SPACING_PERCENT, NOTE_VALUES, type ScorePosition } from "../../../score/types.js";
import { hasOnlyWireKeys, includes, isFiniteNumber, isSafeInteger, isWireRecord, isWireStorageId, isWireUiMessage } from "./primitives.js";

const natural = (value: unknown): value is number => isSafeInteger(value) && value >= 0;
const positive = (value: unknown): value is number => isFiniteNumber(value) && value > 0;
const text = (value: unknown): value is string => typeof value === "string";
const address = (value: unknown): value is string => text(value) && value.length > 0;
const optionalText = (value: unknown) => value === null || text(value);
const fraction = (value: unknown): value is string => text(value) && /^(?:0|-?[1-9]\d*)(?:\/[1-9]\d*)?$/u.test(value);
const signature = (value: unknown): value is string => text(value) && fraction(value) && !value.startsWith("-");
const partKeys = ["partId", "partIndex", "partName"] as const;
const measureKeys = [...partKeys, "measureIndex", "measureNumber", "repeatedMeasureNumber"] as const;
const addressKeys = [...measureKeys, "sourceId", "sourceIndex", "sourceName", "offset", "at", "staff", "voice"] as const;
const markKeys = ["kind", ...ANNOTATION_OFFSETS.map(([field]) => field)] as const;

function isPart(value: Record<string, unknown>) {
  return address(value.partId) && natural(value.partIndex) && text(value.partName);
}
function isMeasure(value: Record<string, unknown>) {
  return isPart(value) && natural(value.measureIndex) && text(value.measureNumber) && typeof value.repeatedMeasureNumber === "boolean";
}
function isNativeAddress(value: Record<string, unknown>): value is Record<string, unknown> & ScoreNotationDiffNativeAddress {
  return isMeasure(value) && (value.sourceId === undefined || isWireStorageId(value.sourceId)) && natural(value.sourceIndex) && text(value.sourceName) &&
    fraction(value.offset) && fraction(value.at) && (value.staff === null || natural(value.staff) && value.staff > 0) && optionalText(value.voice);
}
function isContent(value: unknown, staff: number | null) {
  if (!isWireRecord(value) || ANNOTATION_OFFSETS.some(([field]) => value[field] !== undefined && !isFiniteNumber(value[field]))) return false;
  switch (value.kind) {
    case "words":
    case "rehearsal": return hasOnlyWireKeys(value, [...markKeys, "text"]) && text(value.text);
    case "harmony": return hasOnlyWireKeys(value, [...markKeys, "symbols"]) && Array.isArray(value.symbols) && value.symbols.every(text);
    case "dynamics":
      return hasOnlyWireKeys(value, [...markKeys, "marks"]) && Array.isArray(value.marks) && value.marks.every(mark =>
        isWireRecord(mark) && (hasOnlyWireKeys(mark, ["symbol"]) && includes(DYNAMIC_SYMBOLS, mark.symbol) ||
          hasOnlyWireKeys(mark, ["text"]) && text(mark.text)));
    case "figured-bass":
      return hasOnlyWireKeys(value, [...markKeys, "figures", "duration", "parentheses", "visible"]) &&
        (value.duration === undefined || signature(value.duration) && !value.duration.startsWith("0")) &&
        (value.parentheses === undefined || typeof value.parentheses === "boolean") &&
        (value.visible === undefined || typeof value.visible === "boolean") &&
        Array.isArray(value.figures) && value.figures.length > 0 && value.figures.every(figure =>
          isWireRecord(figure) && hasOnlyWireKeys(figure, ["prefix", "number", "suffix", "extend"]) &&
          ["prefix", "number", "suffix"].every(key => figure[key] === undefined || text(figure[key])) &&
          (figure.extend === undefined || figure.extend === true || includes(["start", "continue", "stop"], figure.extend)));
    case "time-signature":
      return hasOnlyWireKeys(value, ["kind", "groups", "symbol", "pickup", "independentBarlines", "phase"]) &&
        Array.isArray(value.groups) && value.groups.length > 0 &&
        value.groups.every(group => isWireRecord(group) && hasOnlyWireKeys(group, ["beats", "beatType"]) &&
          natural(group.beats) && group.beats > 0 && natural(group.beatType) && group.beatType > 0 &&
          (staff === null || group.beats <= MAX_METER_BEATS && includes(METER_BEAT_UNITS, group.beatType))) &&
        (staff === null || value.groups.length <= MAX_METER_GROUPS) &&
        (value.symbol === undefined || includes(["common", "cut"], value.symbol) && (staff === null || matchesMeterSymbol(value.groups, value.symbol))) &&
        (value.pickup === undefined || staff === null && signature(value.pickup)) &&
        (value.independentBarlines === undefined || staff !== null && value.independentBarlines === true) &&
        (value.phase === undefined || value.independentBarlines === true && signature(value.phase) && value.phase !== "0");
    case "tempo":
      if (!hasOnlyWireKeys(value, [...markKeys, "beat", "perMinute"])) return false;
      if (value.beat === null) return value.perMinute === null;
      return isWireRecord(value.beat) && hasOnlyWireKeys(value.beat, ["value", "dots"]) &&
        includes(NOTE_VALUES, value.beat.value) && natural(value.beat.dots) && value.beat.dots <= 3 &&
        text(value.perMinute) && /^(?:\d+(?:\.\d*)?|\.\d+)$/u.test(value.perMinute.trim()) && positive(Number(value.perMinute));
    case "lyric":
      return hasOnlyWireKeys(value, [...markKeys, "verse", "name", "contentKind", "runs", "syllabics", "elisions", "extend"]) && text(value.verse) &&
        optionalText(value.name) && includes(["text", "extend", "humming", "laughing"], value.contentKind) && optionalText(value.extend) &&
        Array.isArray(value.runs) && value.runs.every((run, index) => isWireRecord(run) && hasOnlyWireKeys(run, ["index", "text", "syllableIndex"]) &&
          run.index === index && text(run.text) && natural(run.syllableIndex)) &&
        Array.isArray(value.syllabics) && value.syllabics.every(syllable => isWireRecord(syllable) &&
          hasOnlyWireKeys(syllable, ["syllableIndex", "value"]) && natural(syllable.syllableIndex) && optionalText(syllable.value)) &&
        Array.isArray(value.elisions) && value.elisions.every((elision, index) => isWireRecord(elision) &&
          hasOnlyWireKeys(elision, ["index", "text"]) && elision.index === index && text(elision.text));
    default: return false;
  }
}

function isAnnotation(value: unknown) {
  if (!isWireRecord(value) || !hasOnlyWireKeys(value, [...addressKeys, "target", "content", "placement", "attachment"]) ||
      !isNativeAddress(value) || !isScoreDiffTarget(value.target, isWireStorageId) || value.target.kind !== "annotation" ||
      value.target.sourceId !== value.sourceId || !isWireRecord(value.content) || value.content.kind !== value.target.annotationKind ||
      !isContent(value.content, value.staff) || value.placement !== null && !includes(["above", "below"], value.placement) ||
      !isWireRecord(value.attachment)) return false;
  const attached = value.attachment;
  if (value.content.kind === "time-signature" || value.content.kind === "harmony") return attached.kind === "staff" &&
    hasOnlyWireKeys(attached, ["kind"]) && (value.content.kind === "harmony" || value.voice === null && value.placement === null);
  const noteOnly = value.content.kind === "lyric" || value.content.kind === "figured-bass";
  if (attached.kind === "note") return (noteOnly || value.content.kind === "dynamics") &&
    hasOnlyWireKeys(attached, ["kind", "noteId"]) && address(attached.noteId);
  return attached.kind === "direction" && !noteOnly && hasOnlyWireKeys(attached, ["kind"]);
}

function isProjectTempo(value: unknown) {
  if (!isWireRecord(value) || !hasOnlyWireKeys(value, ["id", "at", "bpm", "ramp"]) ||
      !isWireStorageId(value.id) || !signature(value.at) || !positive(value.bpm)) return false;
  return value.ramp === undefined || isWireRecord(value.ramp) && hasOnlyWireKeys(value.ramp, ["endAt", "endBpm"]) &&
    signature(value.ramp.endAt) && new Fraction(value.ramp.endAt).compare(value.at) > 0 && positive(value.ramp.endBpm);
}

function isLayoutValue(field: keyof ScoreLayoutDiffValue, value: unknown) {
  switch (field) {
    case "layout": return value === null;
    case "name": return text(value);
    case "member-mode": return includes(["all", "selected"], value);
    case "member": return isWireRecord(value) && hasOnlyWireKeys(value, ["part", "included"]) &&
      isWireRecord(value.part) && hasOnlyWireKeys(value.part, partKeys) && isPart(value.part) &&
      (value.included === null || typeof value.included === "boolean");
    case "part-selection": return isWireRecord(value) && hasOnlyWireKeys(value, ["part", "staves"]) &&
      isWireRecord(value.part) && hasOnlyWireKeys(value.part, partKeys) && isPart(value.part) &&
      (value.staves === null || Array.isArray(value.staves) && value.staves.length > 0 && value.staves.every(row =>
        isWireRecord(row) && hasOnlyWireKeys(row, row.voices === undefined ? ["staff"] : ["staff", "voices"]) &&
        natural(row.staff) && row.staff > 0 && (row.voices === undefined || Array.isArray(row.voices) &&
          row.voices.length > 0 && row.voices.every(address))));
    case "page":
    case "cover":
    case "multi-measure-rests": return typeof value === "boolean";
    case "blankPages": return natural(value) && value <= MAX_SCORE_BLANK_PAGES;
    case "page-override": return value === null || isScorePageOverrides([value]);
    case "paper": return value === null || includes(["a4", "a3", "letter", "legal"], value);
    case "orientation": return value === null || includes(["portrait", "landscape"], value);
    case "staffSize": return value === null || positive(value);
    case "top":
    case "right":
    case "bottom":
    case "left":
    case "systemDistance": return value === null || isFiniteNumber(value) && value >= 0;
    case "break-mode": return includes(["inherited", "custom"], value);
    case "break":
    case "rest-split":
    case "measure-spacing": {
      if (!isWireRecord(value)) return false;
      const kindKey = field === "break" ? "kind" : field === "rest-split" ? "split" : "percent";
      const position = hasOnlyWireKeys(value, ["measure", kindKey]) && isWireRecord(value.measure) &&
          hasOnlyWireKeys(value.measure, measureKeys) && isMeasure(value.measure) ||
        hasOnlyWireKeys(value, ["positionLabel", kindKey]) && isWireUiMessage(value.positionLabel);
      if (!position) return false;
      if (field === "break") return value.kind === null || includes(["system", "page"], value.kind);
      if (field === "rest-split") return typeof value.split === "boolean";
      return value.percent === null || isSafeInteger(value.percent) &&
        value.percent >= MIN_MEASURE_SPACING_PERCENT && value.percent <= MAX_MEASURE_SPACING_PERCENT;
    }
    case "hidden-word": return value === null || isWireRecord(value) && hasOnlyWireKeys(value, ["address", "text", "hidden"]) &&
      isWireRecord(value.address) && hasOnlyWireKeys(value.address, addressKeys) && isNativeAddress(value.address) &&
      text(value.text) && typeof value.hidden === "boolean";
  }
}

function isLayout(value: unknown, field: keyof ScoreLayoutDiffValue) {
  if (!isWireRecord(value) || !hasOnlyWireKeys(value, ["target", "layoutIndex", "name", "repeatedName", "value"]) ||
      !isScoreDiffTarget(value.target, isWireStorageId) || value.target.kind !== "layout" ||
      !natural(value.layoutIndex) || typeof value.repeatedName !== "boolean" || !address(value.name) || !isLayoutValue(field, value.value)) return false;
  const { boundary } = value.target;
  if (!isLayoutDiffBoundary(field) || !isWireRecord(value.value) || !isWireRecord(value.value.measure)) return boundary === undefined;
  const present = field === "break" ? value.value.kind !== null : field === "rest-split" ? value.value.split : value.value.percent !== null;
  return present ? boundary?.kind === field && boundary.partId === value.value.measure.partId && boundary.measureIndex === value.value.measure.measureIndex
    : boundary === undefined;
}

export function isScoreNotationDiffRow(value: unknown): value is ScoreNotationDiffRow {
  if (!isWireRecord(value) || !includes(["added", "removed", "modified"], value.kind)) return false;
  const modified = value.kind === "modified";
  const keys = modified ? ["category", "kind", "before", "after"] : ["category", "kind", value.kind === "added" ? "after" : "before"];
  const row = value;
  function sides(validate: (side: unknown) => boolean) {
    return (row.kind === "added" || validate(row.before)) && (row.kind === "removed" || validate(row.after));
  }
  switch (value.category) {
    case "annotation":
      return hasOnlyWireKeys(value, modified ? [...keys, "changed"] : keys) && sides(isAnnotation) && (!modified ||
        isWireRecord(value.before) && isWireRecord(value.before.target) && isWireRecord(value.after) && isWireRecord(value.after.target) &&
        value.before.target.annotationKind === value.after.target.annotationKind &&
        Array.isArray(value.changed) && value.changed.length > 0 && value.changed.length <= 4 && new Set(value.changed).size === value.changed.length &&
        value.changed.every(field => includes(["content", "position", "attachment", "placement"], field)));
    case "project-tempo":
      return hasOnlyWireKeys(value, keys) && sides(isProjectTempo) && (!modified ||
        isWireRecord(value.before) && isWireRecord(value.after) && value.before.id === value.after.id);
    case "layout": {
      if (!includes(["layout", "name", "member-mode", "member", "part-selection", "page", "paper", "orientation", "top", "right", "bottom", "left", "staffSize",
        "systemDistance", "page-override", "cover", "blankPages", "break-mode", "break", "multi-measure-rests", "rest-split", "measure-spacing", "hidden-word"] as const, value.field) ||
        modified === (value.field === "layout") || !hasOnlyWireKeys(value, [...keys, "field"])) return false;
      const { field } = value;
      const hidden = (side: Record<string, unknown>) => isWireRecord(side.value) && side.value.hidden === true;
      return sides(side => isLayout(side, field)) && (!modified ||
        isWireRecord(value.before) && isWireRecord(value.before.target) && isWireRecord(value.after) && isWireRecord(value.after.target) &&
        value.before.target.layoutId === value.after.target.layoutId &&
        (field !== "page-override" || samePhysicalPage(value.before.value, value.after.value)) &&
        (field !== "hidden-word" || hidden(value.before) !== hidden(value.after)));
    }
    default: return false;
  }
}

function samePhysicalPage(before: unknown, after: unknown) {
  if (before === null || after === null) return before !== after;
  return isWireRecord(before) && isWireRecord(after) && before.pageNumber === after.pageNumber;
}

export function isScoreNotationDiffPosition(value: unknown): value is ScorePosition {
  return isWireRecord(value) && hasOnlyWireKeys<ScorePosition>(value, ["partId", "measureIndex", "offset", "staff", "voice"]) &&
    address(value.partId) && natural(value.measureIndex) && fraction(value.offset) && natural(value.staff) && value.staff > 0 && text(value.voice);
}
