import type { ReviewDiffComment, ReviewDiffRow } from "../../../score/review-version-diff.js";
import type { ScoreArtifactDiff, ScoreArtifactDiffLocation } from "../../../app/score/artifact-diff.js";
import type { ScoreDocumentInfoChangeGroup, ScoreSourceInfoSide, ScoreWorkInfoSide } from "../../../score/document-info-version-diff.js";
import { isScoreDiffTarget } from "../../../score/version-diff-target.js";
import { isScoreNotationDiffPosition, isScoreNotationDiffRow } from "./score-notation-diff.js";
import type { ScoreDiffNote, ScoreDiffPitch, ScoreNoteDiffRow } from "../../../score/note-version-diff.js";
import { isScorePitchView, SCORE_DOCUMENT_INFO_FIELDS, WRITTEN_PITCH_STEPS, type ScoreDocumentInfoChanges } from "../../../score/types.js";
import { hasOnlyWireKeys, includes, isFiniteNumber, isSafeInteger, isWireRecord, isWireStorageId } from "./primitives.js";
import { isReviewAddress,isReviewComment,isReviewCommentView,isScoreDocumentView } from "./score-artifacts.js";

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
function isDiffComment(value:unknown):value is ReviewDiffComment {
  if(!isReviewComment(value))return false;
  return value.anchors.every(a=>{
    if(!('origin' in a))return !a.sourceId && !a.occurrenceId && !(a.kind==='staff'&&a.laneId);
    const origin=a.origin;
    if(!isWireRecord(origin)||!count(origin.sourceNumber)||origin.sourceNumber<1||typeof origin.sourceName!=='string')return false;
    if(a.kind==='staff'&&a.laneId)return origin.native===undefined&&count(origin.laneNumber)&&origin.laneNumber>0;
    if(!isReviewAddress(origin.native))return false;
    if(a.occurrenceId)return count(origin.occurrenceNumber)&&origin.occurrenceNumber>0&&fraction(origin.occurrenceAt);
    return origin.laneNumber===undefined&&origin.occurrenceNumber===undefined;
  });
}
function isReviewRow(value: unknown): value is ReviewDiffRow {
  if (!isWireRecord(value)) return false;
  if (value.kind === "added") return hasOnlyWireKeys(value, ["kind", "after"]) && isDiffComment(value.after);
  if (value.kind === "removed") return hasOnlyWireKeys(value, ["kind", "before"]) && isDiffComment(value.before);
  return value.kind === "modified" && hasOnlyWireKeys(value, ["kind", "before", "after"]) &&
    isDiffComment(value.before) && isDiffComment(value.after) && value.before.id === value.after.id;
}
export function isScoreArtifactDiff(value: unknown): value is ScoreArtifactDiff {
  if (!isWireRecord(value) || !isPair(value) || !hasOnlyWireKeys<ScoreArtifactDiff>(value, [...pairKeys, "scope", "counts", "offset", "limit", "total", "nextOffset", "rows", "documentInfoChanges"]) ||
      !count(value.offset) || !count(value.limit) || value.limit < 1 || value.limit > 256 || !count(value.total) ||
      !isWireRecord(value.counts) || !Array.isArray(value.rows) || value.rows.length !== Math.min(value.limit, Math.max(0, value.total - value.offset))) return false;
  if (value.scope !== "review-comments" && value.offset === 0
    ? !Array.isArray(value.documentInfoChanges) || !value.documentInfoChanges.every(isInfoGroup)
    : Object.hasOwn(value, "documentInfoChanges")) return false;
  const counts = value.counts;
  const keys = ["added", "removed", "modified"] as const;
  if (value.scope === "notated-notes") {
    const noteKeys = [...keys, "incomparable", "unchanged"] as const;
    if (!hasOnlyWireKeys(counts, noteKeys) || !noteKeys.every(key => count(counts[key])) ||
        !value.rows.every(isRow) || [...keys, "incomparable"].reduce((sum, key) => sum + Number(counts[key]), 0) !== value.total) return false;
  } else if (value.scope === "review-comments") {
    const reviewKeys = [...keys, "unchanged"] as const;
    if (!hasOnlyWireKeys(counts, reviewKeys) || !reviewKeys.every(key => count(counts[key])) ||
        !value.rows.every(isReviewRow) || keys.reduce((sum, key) => sum + Number(counts[key]), 0) !== value.total) return false;
  } else if (value.scope === "markings-tempo-layouts") {
    if (!hasOnlyWireKeys(counts, keys) || !keys.every(key => count(counts[key])) || !value.rows.every(isScoreNotationDiffRow) ||
        keys.reduce((sum, key) => sum + Number(counts[key]), 0) !== value.total) return false;
    const remaining = { added: Number(counts.added), removed: Number(counts.removed), modified: Number(counts.modified) };
    if (value.rows.some(row => --remaining[row.kind] < 0)) return false;
  } else return false;
  return value.nextOffset === (value.offset + value.limit < value.total ? value.offset + value.limit : undefined);
}
export function isScoreArtifactDiffLocation(value: unknown): value is ScoreArtifactDiffLocation {
  if (!isWireRecord(value) || !isPair(value) || value.side !== "before" && value.side !== "after" || !isScoreDocumentView(value.document)) return false;
  if (value.target === undefined) return hasOnlyWireKeys<ScoreArtifactDiffLocation>(value, [...pairKeys, "side", "note", "document"]) &&
    isNote(value.note) && (value.document.pitchView === undefined || value.document.pitchView === value.note.pitchView);
  if (!isScoreDiffTarget(value.target, isWireStorageId)) return false;
  if (value.target.kind === "review-comment")
    return hasOnlyWireKeys<ScoreArtifactDiffLocation>(value, [...pairKeys, "side", "target", "comment", "sourceId", "document"]) &&
      isReviewCommentView(value.comment) && value.comment.id === value.target.commentId &&
      (value.sourceId === undefined || isWireStorageId(value.sourceId));
  if (!hasOnlyWireKeys<ScoreArtifactDiffLocation>(value, [...pairKeys, "side", "target", "document", "position"])) return false;
  if (value.target.kind === "layout") {
    const { boundary } = value.target;
    return boundary ? isScoreNotationDiffPosition(value.position) && value.position.partId === boundary.partId &&
      value.position.measureIndex === boundary.measureIndex && value.position.offset === "0" : value.position === undefined;
  }
  return value.target.kind === "project-tempo" && value.position === undefined || isScoreNotationDiffPosition(value.position);
}
