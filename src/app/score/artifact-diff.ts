import { throwIfAborted } from '../../runtime/host.js';
import {
  compareScoreVersions, readNativeScoreDiffNote, type ScoreDiffNote, type ScoreVersionDiff,
} from '../../score/note-version-diff.js';
import { compareScoreNotationVersions, readNativeScoreDiffAnnotation,
  type ScoreNotationVersionDiff } from '../../score/notation-version-diff.js';
import { SCORE_LAYOUT_DIFF_POSITIONS, type ScoreNotationDiffTarget, type ScoreReviewDiffTarget } from '../../score/version-diff-target.js';
import { indexMusicXml } from '../../score/index.js';
import { FULL_SCORE_LAYOUT_ID } from '../../score/layouts.js';
import { projectNotation } from '../../score/project-notation.js';
import { projectTempoStartMarkId } from '../../score/project-tempo-notation.js';
import { publishedScoreView, scoreLayoutContext, scoreLayoutReads, scoreOwnerView, type ScoreOwnerDocument } from '../../score/project.js';
import type { ReviewCommentView, ScoreDocumentView, ScorePosition } from '../../score/types.js';
import { comparisonCanvasPosition } from '../../score/version-diff-sources.js';
import { parseMusicXml } from '../../score/xml.js';
import { compareReviewVersions, type ScoreReviewVersionDiff } from '../../score/review-version-diff.js';
import { readScoreArtifact, ScoreArtifactStorageError } from '../../storage/score-artifacts.js';

interface ScoreArtifactVersionPair {
  sessionId: string;
  artifactRef: string;
  baseArtifactRef: string;
  version: number;
  baseVersion: number;
}

export type ScoreArtifactDiff = ScoreArtifactVersionPair & (ScoreVersionDiff | ScoreNotationVersionDiff | ScoreReviewVersionDiff);

type DiffSide = 'before' | 'after';
interface ScoreReviewLocation extends ScoreArtifactVersionPair {
  side: DiffSide;
  target: ScoreReviewDiffTarget;
  comment: ReviewCommentView;
  sourceId?: string;
  document: ScoreDocumentView;
}
interface ScoreNoteDiffLocation extends ScoreArtifactVersionPair {
  side: DiffSide;
  note: ScoreDiffNote;
  document: ScoreDocumentView;
}
interface ScoreNotationDiffLocation extends ScoreArtifactVersionPair {
  side: DiffSide;
  target: ScoreNotationDiffTarget;
  document: ScoreDocumentView;
  position?: ScorePosition;
}
export type ScoreArtifactDiffLocation = ScoreNoteDiffLocation | ScoreNotationDiffLocation | ScoreReviewLocation;

interface ScoreArtifactPairRequest {
  sessionId: string;
  artifactRef: string;
  baseArtifactRef?: string;
}

export interface ScoreArtifactDiffRequest extends ScoreArtifactPairRequest {
  scope?: ScoreArtifactDiff['scope'];
  offset?: number;
  limit?: number;
}

type NoteLocationRequest = { side: DiffSide; sourceId?: string; noteId: string; target?: never };
type ReviewLocationRequest = { side: DiffSide; target: ScoreReviewDiffTarget; sourceId?: never; noteId?: never };
type NotationLocationRequest = { side: DiffSide; target: ScoreNotationDiffTarget; sourceId?: never; noteId?: never };
export type ScoreArtifactDiffLocationRequest = ScoreArtifactPairRequest & (NoteLocationRequest | NotationLocationRequest | ReviewLocationRequest);

interface ScoreArtifactReadContext {
  storageDirectory: string | undefined;
  signal: AbortSignal;
}

/** The caller owns active Session admission. Storage validates both immutable versions. */
async function readPair(input: ScoreArtifactPairRequest & ScoreArtifactReadContext) {
  const { storageDirectory, sessionId, artifactRef, signal } = input;
  throwIfAborted(signal);
  const read = (ref: string) => readScoreArtifact(storageDirectory, sessionId, ref, signal).catch((error: unknown) => {
    throwIfAborted(signal);
    // Filesystem errors can include the private backing path in their message.
    if (error instanceof Error && 'path' in error) throw new ScoreArtifactStorageError();
    throw error;
  });
  const after = await read(artifactRef);
  const version = after.artifact.version;
  const baseArtifactRef = input.baseArtifactRef ?? version.derivedFromId;
  if (!baseArtifactRef) throw new Error('This score version has no source version to compare.');
  if (baseArtifactRef === after.artifact.id) throw new Error('Choose a different score version to compare.');
  const before = await read(baseArtifactRef);
  throwIfAborted(signal);
  const baseVersion = before.artifact.version;
  if (baseVersion.groupId !== version.groupId || (input.baseArtifactRef === undefined && baseVersion.number >= version.number)) {
    throw new Error('Choose a score version from the same work.');
  }
  // Saving a revision keeps the score group, and source promotion preserves its starting score in slot zero.
  const pair: ScoreArtifactVersionPair = { sessionId, artifactRef: after.artifact.id,
    baseArtifactRef: before.artifact.id, version: version.number, baseVersion: baseVersion.number };
  return { pair, before: before.document, after: after.document };
}

type ArtifactReadInput = ScoreArtifactDiffRequest & ScoreArtifactReadContext;

export function readScoreArtifactDiff(input: ArtifactReadInput & { scope?: 'notated-notes' }): Promise<ScoreArtifactVersionPair & ScoreVersionDiff>;
export function readScoreArtifactDiff(input: ArtifactReadInput & { scope: 'markings-tempo-layouts' }): Promise<ScoreArtifactVersionPair & ScoreNotationVersionDiff>;
export function readScoreArtifactDiff(input: ArtifactReadInput & { scope: 'review-comments' }): Promise<ScoreArtifactVersionPair & ScoreReviewVersionDiff>;
export function readScoreArtifactDiff(input: ArtifactReadInput): Promise<ScoreArtifactDiff>;
export async function readScoreArtifactDiff(input: ArtifactReadInput): Promise<ScoreArtifactDiff> {
  const { pair, before, after } = await readPair(input);
  const { scope, offset, limit, signal } = input;
  const compare = scope === 'markings-tempo-layouts' ? compareScoreNotationVersions :
    scope === 'review-comments' ? compareReviewVersions : compareScoreVersions;
  const diff = await compare(before, after, {
    ...(offset === undefined ? {} : { offset }),
    ...(limit === undefined ? {} : { limit }),
    signal,
  });
  throwIfAborted(signal);
  return { ...pair, ...diff };
}

function previewDocument(view: ScoreDocumentView): ScoreDocumentView {
  const { format, version, revision, xml, pitchView, frontMatter, measureSpacing } = view;
  return { format, version, revision, xml, ...(pitchView === undefined ? {} : { pitchView }),
    ...(frontMatter && { frontMatter }), ...(measureSpacing && { measureSpacing }) };
}

function notationLocation(owner: ScoreOwnerDocument, target: ScoreNotationDiffTarget, other: ScoreOwnerDocument) {
  if (target.kind === 'annotation') {
    const position = readNativeScoreDiffAnnotation(owner, target);
    if (position) return { document: previewDocument(scoreOwnerView(owner, target.sourceId)), position };
    return;
  }
  if (target.kind === 'project-tempo') {
    if (owner.version !== 3) return;
    const event = owner.timing?.tempo?.find(event => event.id === target.eventId);
    if (!event) return;
    const projection = projectNotation(owner);
    const document = previewDocument(projection.view);
    const markId = projectTempoStartMarkId(event.id);
    if (projection.timingGlyphs[markId] !== event.id) return { document };
    const index = indexMusicXml(parseMusicXml(document.xml, true));
    const mark = index.annotations.annotations.find(entry => entry.view.id === markId)?.view;
    if (mark?.kind !== 'tempo' || !mark.value || mark.value.beat.value !== 'quarter' || mark.value.beat.dots || Number(mark.value.perMinute) !== event.bpm)
      return { document };
    const { partId, measureIndex } = mark.position;
    const measure = index.measures.find(measure => measure.partId === partId && measure.measureIndex === measureIndex)!;
    return { document, position: comparisonCanvasPosition(measure, mark.position) };
  }
  if (!owner.layouts?.some(layout => layout.id === target.layoutId) &&
      (target.layoutId !== FULL_SCORE_LAYOUT_ID || target.boundary || !other.layouts?.some(layout => layout.id === FULL_SCORE_LAYOUT_ID))) return;
  const { project, view } = scoreLayoutContext(owner, target.layoutId);
  const document = previewDocument(view);
  const { boundary } = target;
  if (!boundary) return { document };
  const { partId, measureIndex } = boundary;
  const { positions } = scoreLayoutReads(owner, project).find(item => item.layout.id === target.layoutId)!;
  const rows = positions[SCORE_LAYOUT_DIFF_POSITIONS[boundary.kind]];
  if (!rows?.some(position => position.partId === partId && position.measureIndex === measureIndex)) return;
  const measure = indexMusicXml(parseMusicXml(document.xml, true)).measures
    .find(measure => measure.partId === partId && measure.measureIndex === measureIndex);
  if (!measure) return;
  return { document, position: comparisonCanvasPosition(measure, { partId, measureIndex, offset: '0', staff: null, voice: null }) };
}

type LocationReadInput = ScoreArtifactDiffLocationRequest & ScoreArtifactReadContext;

export function readScoreArtifactDiffLocation(input: LocationReadInput & NoteLocationRequest): Promise<ScoreNoteDiffLocation>;
export function readScoreArtifactDiffLocation(input: LocationReadInput & NotationLocationRequest): Promise<ScoreNotationDiffLocation>;
export function readScoreArtifactDiffLocation(input: LocationReadInput & ReviewLocationRequest): Promise<ScoreReviewLocation>;
export function readScoreArtifactDiffLocation(input: LocationReadInput): Promise<ScoreArtifactDiffLocation>;
export async function readScoreArtifactDiffLocation(input: LocationReadInput): Promise<ScoreArtifactDiffLocation> {
  const { pair, before, after } = await readPair(input);
  const { side, signal } = input;
  const owner = side === 'before' ? before : after;
  if (input.target?.kind === 'review-comment') {
    const { target } = input;
    const document = publishedScoreView(owner);
    const comment = document.reviewCommentViews?.find(item => item.id === target.commentId);
    if (!comment) throw new Error('This review comment is unavailable in the selected version.');
    if (!comment.markers.length) for (const sourceId of comment.sourceIds) {
      const source = publishedScoreView(owner, sourceId);
      const candidate = source.reviewCommentViews?.find(item => item.id === target.commentId);
      if (candidate?.markers.length) return { ...pair, side, target, comment: candidate, document: source, sourceId };
    }
    return { ...pair, side, target, comment, document };
  }
  if (input.target) {
    const result = notationLocation(owner, input.target, side === 'before' ? after : before);
    throwIfAborted(signal);
    if (!result) throw new Error('This location is unavailable in the selected score version.');
    return { ...pair, side, target: input.target, ...result };
  }
  const { sourceId, noteId } = input;
  const note = readNativeScoreDiffNote(owner, sourceId, noteId);
  if (!note) throw new Error('This note is unavailable in the selected score version.');
  const document = scoreOwnerView(owner, sourceId);
  throwIfAborted(signal);
  return { ...pair, side, note, document };
}
