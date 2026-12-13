import { isWireStorageId } from './primitives.js';
import type { ReviewAnchor,ReviewCommentView } from '../../../score/types.js';
import type { ScoreArtifactSummary } from '../../../storage/score-artifacts.js';
import type { ReviewDiffComment } from '../../../score/review-version-diff.js';
import { isScorePitchView, isReviewResolution, MIN_MEASURE_SPACING_PERCENT, MAX_MEASURE_SPACING_PERCENT, type ScoreDocumentView } from '../../../score/types.js';
import { isScoreFrontMatter, isScorePageOverrides } from '../../../score/layouts.js';
import { MAX_SCORE_XML_CHARACTERS } from '../../../score/xml.js';

const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown, minimum = 0): value is number => Number.isSafeInteger(value) && Number(value) >= minimum;
const text = (value: unknown, maximum: number): value is string => typeof value === 'string' && value.length <= maximum;

const fraction=(v:unknown):v is string=> typeof v==='string' && v.length<=128 && /^(?:0|[1-9]\d*)(?:\/[1-9]\d*)?$/u.test(v);
const position=(v:unknown)=>object(v)&&typeof v.partId==='string'&&!!v.partId&&integer(v.staff,1)&&integer(v.measureIndex)&&fraction(v.offset);
export function isReviewAddress(v:unknown){return position(v)&&object(v)&&typeof v.partName==='string';}
function validText(v:unknown){return typeof v==='string'&&!!v.trim()&&Array.from(v).length<=2048;}
export function isReviewCommentView(v:unknown):v is ReviewCommentView {
  return object(v)&&isWireStorageId(v.id)&&validText(v.text)&&isReviewResolution(v.resolution)&&integer(v.segments,1)&&integer(v.detached)&&Number(v.detached)<=Number(v.segments)&&typeof v.related==='boolean'&&isReviewAddress(v.last)&&
    Array.isArray(v.sourceIds)&&v.sourceIds.every(isWireStorageId)&&Array.isArray(v.markers)&&v.markers.every(m=>object(m)&&position(m.position)&&
      (m.noteId===undefined||typeof m.noteId==='string'&&!!m.noteId)&&(m.end===undefined||position(m.end)));
}
function isAnchor(v:unknown):v is ReviewAnchor {
  return object(v)&&isReviewAddress(v.last)&&(v.sourceId===undefined||isWireStorageId(v.sourceId))&&(v.occurrenceId===undefined||isWireStorageId(v.occurrenceId))&&
    (v.kind==='detached'||v.kind==='note'&&typeof v.noteId==='string'&&fraction(v.offset)||
    v.kind==='staff'&&typeof v.partId==='string'&&integer(v.staff,1)&&fraction(v.at)&&(v.end===undefined||fraction(v.end))&&(v.laneId===undefined||isWireStorageId(v.laneId)));
}
export function isReviewComment(v:unknown):v is ReviewDiffComment{
  return object(v)&&isWireStorageId(v.id)&&validText(v.text)&&isReviewResolution(v.resolution)&&Array.isArray(v.anchors)&&!!v.anchors.length&&v.anchors.every(isAnchor);
}
export function isScoreDocumentView(value: unknown): value is ScoreDocumentView {
  if (!object(value)) return false;
  const hasPitchView = Object.hasOwn(value, 'pitchView');
  if (Object.hasOwn(value, 'frontMatter') && !isScoreFrontMatter(value.frontMatter)) return false;
  if (Object.hasOwn(value, 'pageOverrides') && !isScorePageOverrides(value.pageOverrides)) return false;
  if (Object.hasOwn(value, 'measureSpacing') && !(Array.isArray(value.measureSpacing) && value.measureSpacing.every(row =>
    object(row) && Object.keys(row).length === 3 && typeof row.partId === 'string' && row.partId.length > 0 && integer(row.measureIndex) &&
    integer(row.percent, MIN_MEASURE_SPACING_PERCENT) && row.percent <= MAX_MEASURE_SPACING_PERCENT))) return false;
  return Object.keys(value).every(k=>['format','version','revision','xml','pitchView','reviewCommentViews','frontMatter','pageOverrides','measureSpacing'].includes(k)) && (value.reviewCommentViews===undefined||Array.isArray(value.reviewCommentViews)&&value.reviewCommentViews.every(isReviewCommentView)) && (!hasPitchView || isScorePitchView(value.pitchView)) &&
    value.format === 'musicxml' && value.version === 1 &&
    integer(value.revision) && text(value.xml, MAX_SCORE_XML_CHARACTERS) && value.xml.length > 0;
}

export function isScoreArtifactSummary(value: unknown): value is ScoreArtifactSummary {
  return object(value) && text(value.title, 1024) && integer(value.partCount, 1) && integer(value.measureCount) &&
    integer(value.noteCount) && integer(value.documentRevision) && (value.original === undefined || object(value.original) &&
      text(value.original.name, 1024) && text(value.original.mediaType, 256) && integer(value.original.byteLength, 1) &&
      typeof value.original.sha256 === 'string' && /^[a-f0-9]{64}$/u.test(value.original.sha256));
}

export function isScoreArtifactPreview(value: unknown, requireDocument = false): value is ScoreArtifactSummary & { document?: ScoreDocumentView } {
  return isScoreArtifactSummary(value) && object(value) && (value.document === undefined ? !requireDocument :
    isScoreDocumentView(value.document) && value.document.revision === value.documentRevision);
}
