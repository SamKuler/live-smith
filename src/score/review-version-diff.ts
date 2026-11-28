import { isDeepStrictEqual } from 'node:util';
import { yieldToHost } from '../runtime/host.js';
import type { ScoreOwnerDocument } from './project.js';
import { reviewAnchorIdentity, reviewProjection } from './review-comments.js';
import type { ReviewAnchor, ReviewComment, ReviewResolution } from './types.js';
import { versionDiffPage, type ScoreVersionDiffOptions } from './version-diff-sources.js';

interface ReviewDiffOrigin {
  sourceNumber: number;
  sourceName: string;
  native?: ReviewAnchor['last'];
  occurrenceNumber?: number;
  occurrenceAt?: string;
  laneNumber?: number;
}
export interface ReviewDiffComment extends Omit<ReviewComment,'resolution'> {
  resolution: ReviewResolution;
  anchors: (ReviewAnchor & { origin?: ReviewDiffOrigin })[];
}
export type ReviewDiffRow =
  | { kind: 'added'; after: ReviewDiffComment }
  | { kind: 'removed'; before: ReviewDiffComment }
  | { kind: 'modified'; before: ReviewDiffComment; after: ReviewDiffComment };
export interface ScoreReviewVersionDiff {
  scope: 'review-comments';
  offset: number;
  limit: number;
  total: number;
  nextOffset?: number;
  counts: Record<ReviewDiffRow['kind'] | 'unchanged', number>;
  rows: ReviewDiffRow[];
}

/** Describe each anchor in the source and occurrence order of this saved version. */
function presentReviewComments(owner: ScoreOwnerDocument) {
  const projections = new Map<string, ReturnType<typeof reviewProjection>>();
  return (comment: ReviewComment): ReviewDiffComment => {
    const resolution=comment.resolution??'open';
    if (owner.version !== 3) return {...comment,resolution};
    return { ...comment, resolution, anchors: comment.anchors.map(anchor => {
      if (anchor.kind === 'detached') return anchor;
      const laneId = anchor.kind === 'staff' ? anchor.laneId : undefined;
      const occurrence = owner.occurrences.find(item => laneId ? (item.laneId ?? item.id) === laneId : item.id === anchor.occurrenceId);
      const index = owner.sources.findIndex(source => source.id === (anchor.sourceId ?? occurrence?.sourceId));
      const source = owner.sources[index];
      if (!source) return anchor;
      let projection = projections.get(source.id);
      if (!projection) {
        projection = reviewProjection(owner, source.document.xml, source.id);
        projections.set(source.id, projection);
      }
      const origin: ReviewDiffOrigin = { sourceNumber: index + 1, sourceName: projection.sourceTitle };
      if (laneId) origin.laneNumber = [...new Set(owner.occurrences.map(item => item.laneId ?? item.id))].indexOf(laneId) + 1;
      else {
        origin.native = projection.lastLocation(anchor);
        if (occurrence) {
          origin.occurrenceNumber = owner.occurrences.indexOf(occurrence) + 1;
          origin.occurrenceAt = occurrence.at ?? '0';
        }
      }
      return { ...anchor, origin };
    }) };
  };
}

export async function compareReviewVersions(
  before: ScoreOwnerDocument, after: ScoreOwnerDocument, options: ScoreVersionDiffOptions = {},
): Promise<ScoreReviewVersionDiff> {
  type Change = { id: string; before?: ReviewComment; after?: ReviewComment };
  const page = versionDiffPage<Change>(options, (a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const firstSource = before.version === 3 ? before.sources[0]!.id : after.version === 3 ? after.sources[0]!.id : undefined;
  const content = (owner: ScoreOwnerDocument, comment: ReviewComment) => ({
    text: comment.text, resolution: comment.resolution??'open', anchors: comment.anchors.map(anchor => anchor.kind === 'detached' ? anchor :
      { ...reviewAnchorIdentity(anchor), ...(owner.version !== 3 && firstSource ? { sourceId: firstSource } : {}) }),
  });
  const counts = { added: 0, removed: 0, modified: 0, unchanged: 0 };
  const baseline = new Map(before.reviewComments?.map(comment => [comment.id, comment]));
  let work = 0;
  for (const current of after.reviewComments ?? []) {
    if (++work % 256 === 0) await yieldToHost(options.signal);
    const previous = baseline.get(current.id);
    baseline.delete(current.id);
    if (previous && isDeepStrictEqual(content(before, previous), content(after, current))) counts.unchanged++;
    else {
      counts[previous ? 'modified' : 'added']++;
      page.add({ id: current.id, ...(previous ? { before: previous } : {}), after: current });
    }
  }
  for (const previous of baseline.values()) {
    if (++work % 256 === 0) await yieldToHost(options.signal);
    counts.removed++;
    page.add({ id: previous.id, before: previous });
  }
  const presentBefore = presentReviewComments(before), presentAfter = presentReviewComments(after);
  return { scope: 'review-comments', counts, ...page.result<ReviewDiffRow>(change => {
    if (!change.before) return { kind: 'added', after: presentAfter(change.after!) };
    if (!change.after) return { kind: 'removed', before: presentBefore(change.before) };
    return { kind: 'modified', before: presentBefore(change.before), after: presentAfter(change.after) };
  }) };
}
