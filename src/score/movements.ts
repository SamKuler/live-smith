import { applyNativeScoreDocumentInfo, normalizeScoreDocumentInfoChanges } from './document-info.js';
import { indexMusicXml } from './index.js';
import { measureExcerptChoices, measureExcerptXml } from './measure-excerpt.js';
import { measureTimeline } from './measure-timeline.js';
import { extractMovementControls, joinMovementControls } from './movement-controls.js';
import { joinMovementXml } from './movement-join.js';
import { extractMovementLayout, joinMovementLayout } from './movement-layout.js';
import { extractMovementPerformance, joinMovementPerformance } from './movement-performance.js';
import { hasNotationControlTracks } from './notation-control-tracks.js';
import { editableScoreSource, type ScoreOwnerDocument } from './project.js';
import { snapshotScoreDocument } from './snapshot.js';
import { ScoreError, type ScoreDocument } from './types.js';
import { parseMusicXml, serializeMusicXml } from './xml.js';

export function movementSources(owner: ScoreOwnerDocument) {
  function choice(score: ScoreDocument) {
    const { title, bars } = measureExcerptChoices(score.xml, []);
    return { title, bars };
  }
  return owner.version === 3
    ? owner.sources.map(({ id, document }) => ({ sourceId: id, ...choice(document) }))
    : [choice(owner)];
}

/** Only comments anchored in the source itself travel with an independent copy. */
export function movementScore(owner: ScoreOwnerDocument, sourceId?: string): ScoreDocument {
  const score = editableScoreSource(owner, sourceId);
  if (owner.version !== 3 || !owner.reviewComments) return score;
  const reviewComments = owner.reviewComments.flatMap(comment => {
    const anchors = comment.anchors.filter(anchor => anchor.sourceId === sourceId && !anchor.occurrenceId)
      .map(({ sourceId: _source, ...anchor }) => anchor);
    return anchors.length ? [{ ...comment, anchors }] : [];
  });
  return reviewComments.length ? { ...score, reviewComments } : score;
}

function independentScore(score: Omit<ScoreDocument, 'format' | 'version' | 'revision'>, title: string) {
  const document = parseMusicXml(score.xml);
  applyNativeScoreDocumentInfo(document.documentElement!, normalizeScoreDocumentInfoChanges({ title }));
  return snapshotScoreDocument({ ...score, format: 'musicxml', version: 2, revision: 0, xml: serializeMusicXml(document) });
}

/** Native written measures, before any occurrence windows or part layout filters. */
export function extractMovement(score: ScoreDocument, first: number, last: number, title: string) {
  const index = indexMusicXml(parseMusicXml(score.xml)), clock = measureTimeline(index);
  if (first === 0 && last === clock.groups.length - 1) return independentScore(score, title);
  const xml = measureExcerptXml(score.xml, { first, last, partIds: index.view.parts.map(part => part.id) });
  const start = clock.groups[first]!.start, end = clock.groups[last]!.end;
  const controlTracks = extractMovementControls(score, start, end);
  return independentScore({
    xml,
    ...extractMovementPerformance(score, xml, start, end),
    ...extractMovementLayout(score, xml, first, last),
    ...(controlTracks && { controlTracks }),
  }, title);
}

export function joinMovements(left: ScoreDocument, right: ScoreDocument, title: string) {
  const { xml, partIds, ids } = joinMovementXml(left.xml, right.xml);
  const offset = measureTimeline(indexMusicXml(parseMusicXml(left.xml))).scoreEnd;
  const performance = joinMovementPerformance(left, right, offset, partIds, ids, xml);
  const controlTracks = joinMovementControls(left, right, offset, partIds);
  if (controlTracks && !hasNotationControlTracks(performance.groups))
    throw new ScoreError('invalid-edit', 'Join scores with the same MIDI control routing.');
  return independentScore({
    xml, ...performance,
    ...joinMovementLayout(left, right, xml, offset, partIds, ids),
    ...(controlTracks && { controlTracks }),
  }, title);
}
