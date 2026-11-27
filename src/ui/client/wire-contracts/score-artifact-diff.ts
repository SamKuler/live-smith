import type { ScoreArtifactDiff, ScoreArtifactDiffLocation } from "../../../app/score/artifact-diff.js";
import type { ScoreDocumentInfoChangeGroup, ScoreSourceInfoSide, ScoreWorkInfoSide } from "../../../score/document-info-version-diff.js";
import type { ScoreDiffNote, ScoreDiffPitch, ScoreNoteDiffRow } from "../../../score/note-version-diff.js";
import { isScorePitchView, SCORE_DOCUMENT_INFO_FIELDS, WRITTEN_PITCH_STEPS, type ScoreDocumentInfoChanges } from "../../../score/types.js";
import { hasOnlyWireKeys, includes, isFiniteNumber, isSafeInteger, isWireRecord, isWireStorageId } from "./primitives.js";
import { isScoreDocumentView } from "./score-artifacts.js";

const count = (value: unknown): value is number => isSafeInteger(value) && value >= 0;
const address = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const fraction = (value: unknown): value is string => typeof value === "string" && /^(?:0|[1-9]\d*)(?:\/[1-9]\d*)?$/u.test(value);
const pairKeys = ["sessionId", "artifactRef", "baseArtifactRef", "version", "baseVersion"] as const;
function isPair(value: Record<string, unknown>) {
  return isWireStorageId(value.sessionId) && isWireStorageId(value.artifactRef) && isWireStorageId(value.baseArtifactRef) &&
    value.baseArtifactRef !== value.artifactRef && count(value.version) && value.version > 0 && count(value.baseVersion) && value.baseVersion > 0;
}
function isPitch(value: unknown): value is ScoreDiffPitch {
  if (!isWireRecord(value)) return false;
  if (value.kind === "unpitched") return hasOnlyWireKeys<ScoreDiffPitch>(value, ["kind", "displayStep", "displayOctave"]) &&
    (value.displayStep === undefined || typeof value.displayStep === "string") && (value.displayOctave === undefined || typeof value.displayOctave === "string");
  return value.kind === "pitched" && hasOnlyWireKeys<ScoreDiffPitch>(value, ["kind", "step", "octave", "alter"]) &&
    includes(WRITTEN_PITCH_STEPS, value.step) && count(value.octave) && value.octave <= 9 && (value.alter === undefined || isFiniteNumber(value.alter));
}
function isNote(value: unknown): value is ScoreDiffNote {
  return isWireRecord(value) && hasOnlyWireKeys<ScoreDiffNote>(value, ["sourceId", "sourceName", "sourceIndex", "partId", "partName", "partIndex",
    "noteId", "measureIndex", "measureNumber", "offset", "at", "staff", "voice", "duration", "grace", "pitch", "pitchView"]) &&
    (value.sourceId === undefined || address(value.sourceId)) && typeof value.sourceName === "string" && count(value.sourceIndex) &&
    address(value.partId) && typeof value.partName === "string" && count(value.partIndex) && address(value.noteId) &&
    count(value.measureIndex) && typeof value.measureNumber === "string" && fraction(value.offset) && fraction(value.at) &&
    count(value.staff) && value.staff > 0 && typeof value.voice === "string" && fraction(value.duration) &&
    typeof value.grace === "boolean" && isPitch(value.pitch) && isScorePitchView(value.pitchView);
}
function isRow(value: unknown): value is ScoreNoteDiffRow {
  if (!isWireRecord(value)) return false;
  if (value.kind === "added") return hasOnlyWireKeys<ScoreNoteDiffRow>(value, ["kind", "after"]) && isNote(value.after);
  if (value.kind === "removed") return hasOnlyWireKeys<ScoreNoteDiffRow>(value, ["kind", "before"]) && isNote(value.before);
  return (value.kind === "modified" || value.kind === "incomparable") &&
    hasOnlyWireKeys<ScoreNoteDiffRow>(value, ["kind", "before", "after", "changed", "pitchComparable"]) &&
    isNote(value.before) && isNote(value.after) && value.before.noteId === value.after.noteId &&
    Array.isArray(value.changed) && value.changed.length <= 3 && new Set(value.changed).size === value.changed.length &&
    value.changed.every(field => includes(["pitch", "duration", "position"], field)) && typeof value.pitchComparable === "boolean" &&
    (value.kind === "modified" ? value.changed.length > 0 : !value.pitchComparable && value.changed.length === 0);
}
function isInfoFields(value: unknown): value is ScoreDocumentInfoChanges {
  return isWireRecord(value) && hasOnlyWireKeys<ScoreDocumentInfoChanges>(value, SCORE_DOCUMENT_INFO_FIELDS) &&
    Object.entries(value).every(([field, entry]) => field === "composers" || field === "lyricists"
      ? Array.isArray(entry) && entry.every(name => typeof name === "string")
      : typeof entry === "string");
}
function sameInfoFields(before: ScoreDocumentInfoChanges, after: ScoreDocumentInfoChanges) {
  const keys = Object.keys(before);
  return keys.length > 0 && keys.length === Object.keys(after).length && keys.every(key => Object.hasOwn(after, key));
}
function isWorkInfoSide(value: unknown): value is ScoreWorkInfoSide {
  return isWireRecord(value) && hasOnlyWireKeys<ScoreWorkInfoSide>(value, ["kind", "fields"]) &&
    (value.kind === "leaf" || value.kind === "project") && isInfoFields(value.fields);
}
function isSourceInfoSide(value: unknown): value is ScoreSourceInfoSide {
  return isWireRecord(value) && hasOnlyWireKeys<ScoreSourceInfoSide>(value, ["index", "title", "fields"]) &&
    count(value.index) && typeof value.title === "string" && isInfoFields(value.fields);
}
function isInfoGroup(value: unknown): value is ScoreDocumentInfoChangeGroup {
  if (!isWireRecord(value)) return false;
  if (value.kind === "work") return hasOnlyWireKeys(value, ["kind", "before", "after"]) &&
    isWorkInfoSide(value.before) && isWorkInfoSide(value.after) && sameInfoFields(value.before.fields, value.after.fields);
  if (value.kind !== "source" || !hasOnlyWireKeys(value, ["kind", "sourceId", "before", "after"]) || !isWireStorageId(value.sourceId)) return false;
  if (value.before === undefined) return isSourceInfoSide(value.after);
  if (value.after === undefined) return isSourceInfoSide(value.before);
  return isSourceInfoSide(value.before) && isSourceInfoSide(value.after) && sameInfoFields(value.before.fields, value.after.fields);
}
export function isScoreArtifactDiff(value: unknown): value is ScoreArtifactDiff {
  if (!isWireRecord(value) || !isPair(value) || !hasOnlyWireKeys<ScoreArtifactDiff>(value, [...pairKeys, "scope", "counts", "offset", "limit", "total", "nextOffset", "rows", "documentInfoChanges"]) ||
      value.scope !== "notated-notes" || !count(value.offset) || !count(value.limit) || value.limit < 1 || value.limit > 256 || !count(value.total) ||
      !isWireRecord(value.counts) || !Array.isArray(value.rows) || value.rows.length !== Math.min(value.limit, Math.max(0, value.total - value.offset)) ||
      !value.rows.every(isRow)) return false;
  if (value.offset === 0
    ? !Array.isArray(value.documentInfoChanges) || !value.documentInfoChanges.every(isInfoGroup)
    : Object.hasOwn(value, "documentInfoChanges")) return false;
  const counts = value.counts, keys = ["added", "removed", "modified", "incomparable", "unchanged"] as const;
  if (!hasOnlyWireKeys(counts, keys) || !keys.every(key => count(counts[key]))) return false;
  return keys.slice(0, 4).reduce((sum, key) => sum + Number(counts[key]), 0) === value.total &&
    value.nextOffset === (value.offset + value.limit < value.total ? value.offset + value.limit : undefined);
}
export function isScoreArtifactDiffLocation(value: unknown): value is ScoreArtifactDiffLocation {
  return isWireRecord(value) && isPair(value) && hasOnlyWireKeys<ScoreArtifactDiffLocation>(value, [...pairKeys, "side", "note", "document"]) &&
    (value.side === "before" || value.side === "after") && isNote(value.note) && isScoreDocumentView(value.document) &&
    (value.document.pitchView === undefined || value.document.pitchView === value.note.pitchView);
}
