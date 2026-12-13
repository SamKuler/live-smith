import { POSITIONABLE_ANNOTATION_KINDS } from './annotation-types.js';
import type { ScoreLayoutMeasureRef, ScoreLayoutRead } from './types.js';

export const SCORE_NOTATION_DIFF_ANNOTATIONS = [...POSITIONABLE_ANNOTATION_KINDS, 'time-signature'] as const;
export type ScoreNotationDiffAnnotationKind = typeof SCORE_NOTATION_DIFF_ANNOTATIONS[number];
export const SCORE_LAYOUT_DIFF_POSITIONS = {
  break:'breaks', 'rest-split':'splitBefore', 'measure-spacing':'measureSpacing',
} as const satisfies Record<string,keyof ScoreLayoutRead['positions']>;
export function isLayoutDiffBoundary(value:unknown):value is keyof typeof SCORE_LAYOUT_DIFF_POSITIONS {
  return typeof value === 'string' && Object.hasOwn(SCORE_LAYOUT_DIFF_POSITIONS,value);
}

export interface ScoreNotationDiffAnnotationTarget {
  kind: 'annotation';
  sourceId?: string;
  annotationKind: ScoreNotationDiffAnnotationKind;
  /** Time signatures index native declarations. Other markings index annotations. */
  ordinal: number;
}
export type ScoreNotationDiffTarget = ScoreNotationDiffAnnotationTarget
  | { kind: 'project-tempo'; eventId: string }
  | { kind: 'layout'; layoutId: string; boundary?: ScoreLayoutMeasureRef & { kind: keyof typeof SCORE_LAYOUT_DIFF_POSITIONS } };

export type ScoreReviewDiffTarget = { kind: 'review-comment'; commentId: string };
export type ScoreDiffTarget = ScoreNotationDiffTarget | ScoreReviewDiffTarget;

export function isScoreNotationDiffAnnotationKind(value: unknown): value is ScoreNotationDiffAnnotationKind {
  return SCORE_NOTATION_DIFF_ANNOTATIONS.some(kind => kind === value);
}

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const only = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).every(key => keys.includes(key));
const ordinal = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export function isScoreDiffTarget(value: unknown, isStorageId: (value: unknown) => boolean): value is ScoreDiffTarget {
  if (!record(value)) return false;
  if (value.kind === 'review-comment') return only(value, ['kind', 'commentId']) && isStorageId(value.commentId);
  if (value.kind === 'annotation') return only(value, ['kind', 'sourceId', 'annotationKind', 'ordinal']) &&
    (value.sourceId === undefined || isStorageId(value.sourceId)) && isScoreNotationDiffAnnotationKind(value.annotationKind) && ordinal(value.ordinal);
  if (value.kind === 'project-tempo') return only(value, ['kind', 'eventId']) && isStorageId(value.eventId);
  if (value.kind !== 'layout' || !only(value, ['kind', 'layoutId', 'boundary']) || !isStorageId(value.layoutId)) return false;
  const boundary = value.boundary;
  return boundary === undefined || record(boundary) && only(boundary, ['kind', 'partId', 'measureIndex']) &&
    isLayoutDiffBoundary(boundary.kind) && typeof boundary.partId === 'string' && boundary.partId.length > 0 &&
    ordinal(boundary.measureIndex);
}
