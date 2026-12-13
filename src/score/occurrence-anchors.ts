import Fraction from 'fraction.js';
import { isDeepStrictEqual } from 'node:util';
import { layoutTargetKey, zeroTimeSlots } from './layout-position.js';
import { occurrenceVisits, type OccurrenceVisit } from './occurrence-playback.js';
import type { ScoreProjectOccurrence, ScoreProjectV3 } from './project.js';
import { placedSourceClock } from './occurrence-range.js';
import { projectNotation } from './project-notation.js';
import { passesAt } from './project-layout-position.js';
import { reviewAnchorIdentity, reviewProjection, snapshotReviewComments } from './review-comments.js';
import { ScoreError, type ReviewAnchor, type ScoreDocument, type ScoreLayoutTarget, type StoredScoreLayout } from './types.js';

export interface OccurrenceAnchorChange {
  from: string;
  to: string;
  /** Half-open interval in the original project's performed beats. */
  start: Fraction;
  end: Fraction;
}

type PlacedTarget = Extract<ScoreLayoutTarget, { occurrenceId: string }>;
const beat = (visit: OccurrenceVisit) => new Fraction(visit.at ?? '0');
const origin = (visit: OccurrenceVisit) => new Fraction(visit.sourceStart ?? '0');

function sourcePositions(document: ScoreDocument) {
  const { written, playback } = placedSourceClock(document);
  const clock = { written, runs: playback.runs };
  const zeros = new Map([...zeroTimeSlots(written)].map(([bar, zero]) => [
    layoutTargetKey({ kind: 'native', partId: bar.partId, at: written.start(bar).toFraction(), zero }), bar,
  ]));

  function performed(target: PlacedTarget) {
    const at = new Fraction(target.at);
    if (target.kind === 'visit-space' && target.role !== 'async') return { local: at, terminal: false };
    const zero = target.zero;
    const row = zero && zeros.get(layoutTargetKey({ kind: 'native', partId: target.partId, at: target.at, zero }));
    if (zero && !row) return;
    const traversal = passesAt(clock, at, row, !!zero)[target.writtenPass ?? 0];
    if (traversal === undefined) return;
    const run = playback.runs[traversal]!;
    const local = playback.performedBeat(run.cursor.add(at.sub(run.start)), true);
    // A terminal zero-time bar closes its own run. The next run starts on the same beat.
    return { local, terminal: !!zero && at.equals(run.end) };
  }

  function locate(visit: OccurrenceVisit, target: PlacedTarget) {
    const position = performed(target);
    if (!position) return;
    const { local, terminal } = position, start = origin(visit);
    if (local.compare(start) < 0 || terminal && local.equals(start)) return;
    const padding = target.kind === 'visit-space' && target.role !== 'async';
    if (!padding && visit.sourceEnd && (local.compare(visit.sourceEnd) > 0 || !terminal && local.equals(visit.sourceEnd))) return;
    return { at: beat(visit).add(local).sub(start), terminal };
  }
  return { locate, end: playback.end };
}

type VisitIndex = Map<string, OccurrenceVisit[]>;

function projectedReviews(project: ScoreProjectV3, placements: VisitIndex) {
  // Unrelated lanes can still overlap until a later edit in the same arrangement transaction.
  const occurrences = project.occurrences.filter(o => placements.has(o.id));
  const sources = project.sources.filter(s => s.id === occurrences[0]!.sourceId);
  const { format, version, revision, title } = project;
  const scoped = { format, version, revision, title, sources, occurrences };
  const notation = projectNotation(scoped, 'native-pitch');
  const { markers } = reviewProjection(scoped, notation.view.xml, undefined, notation);
  return { notation, markers, visits: new Map(notation.visits.map(v => [v.id, v])) };
}

/** Placement comments follow every matching visit. The written projection clips staff ranges at each cut. */
function remapReviews(before: ScoreProjectV3, after: ScoreProjectV3, groups: Map<string, OccurrenceAnchorChange[]>,
  priorVisits: VisitIndex, nextVisits: VisitIndex) {
  let old: ReturnType<typeof projectedReviews> | undefined, next: ReturnType<typeof projectedReviews> | undefined;
  function split(anchor: ReviewAnchor, destinations: OccurrenceAnchorChange[]) {
    const { notation, markers, visits } = next ??= projectedReviews(after, nextVisits);
    const visible = destinations.map(c => {
      const target = { ...anchor, occurrenceId: c.to };
      return { target, rows: markers(target) };
    }).filter(c => c.rows.length);
    if (!visible.length) return [anchor];
    if (visible.length === 1 || anchor.kind !== 'note') return visible.map(c => c.target);

    // A cut through a sustain creates two fragments of one visit. Later loop visits may
    // have entered mid-note already, so prefer the marked offset only within the same visit.
    const chosen = new Map<string, ReviewAnchor>();
    const prior = priorVisits.get(anchor.occurrenceId!)!, offset = new Fraction(anchor.offset);
    for (const { target, rows } of visible) for (const { noteId } of rows) {
      const node = notation.sourceNode(noteId!)!, visit = visits.get(node.occurrenceId)!;
      const original = prior.findLast(v => beat(v).compare(beat(visit)) <= 0)!;
      const key = JSON.stringify([original.visit, node.traversal]);
      if (!chosen.has(key) || notation.displayNoteAt(node.occurrenceId, node.traversal, anchor.noteId, offset) === noteId) {
        chosen.set(key, target);
      }
    }
    const selected = new Set(chosen.values());
    const retained = visible.filter(c => selected.has(c.target));
    if (retained.reduce((count, c) => count + c.rows.length, 0) > chosen.size) {
      throw new ScoreError('invalid-edit', 'Splitting here would change which note visits carry a review comment. Choose another beat or adjust the comment first.');
    }
    return retained.map(c => c.target);
  }

  function remapComment(anchors: ReviewAnchor[]) {
    const merged = new Map<string, { target: ReviewAnchor; originals: Map<string, ReviewAnchor> }>();
    const mapped = anchors.flatMap(anchor => {
      const from = anchor.occurrenceId, destinations = from && groups.get(from);
      if (!from || !destinations) return [anchor];
      if (destinations.length > 1) return split(anchor, destinations);
      const target = { ...anchor, occurrenceId: destinations[0]!.to };
      const key = JSON.stringify(reviewAnchorIdentity(target)), prior = merged.get(key);
      if (prior) {
        prior.originals.set(from, anchor);
        return [];
      }
      merged.set(key, { target, originals: new Map([[from, anchor]]) });
      return [target];
    });
    for (const { target, originals } of merged.values()) {
      if (originals.size === groups.size) continue;
      const original = originals.values().next().value!;
      const count = (old ??= projectedReviews(before, priorVisits)).markers(original).length;
      if ((next ??= projectedReviews(after, nextVisits)).markers(target).length > count) {
        throw new ScoreError('invalid-edit', 'Joining these occurrences would extend a review comment to another visit. Adjust the comment targets first.');
      }
    }
    return mapped;
  }
  return snapshotReviewComments(before.reviewComments!.map(comment => ({ ...comment, anchors: remapComment(comment.anchors) })));
}

function remapLayout(layout: StoredScoreLayout, move: (t: ScoreLayoutTarget) => ScoreLayoutTarget | undefined, copy: boolean) {
  function rows<T extends { target: ScoreLayoutTarget }>(items: readonly T[]) {
    const mapped = new Map<string, T>();
    if (copy) for (const row of items) mapped.set(layoutTargetKey(row.target), row);
    for (const row of items) {
      const target = move(row.target);
      if (!target) continue;
      const key = layoutTargetKey(target), next = { ...row, target };
      const prior = mapped.get(key);
      if (prior && !isDeepStrictEqual(prior, next)) {
        throw new ScoreError('invalid-edit', 'Joining these occurrences would merge distinct layout settings. Adjust the layout positions first.');
      }
      mapped.set(key, next);
    }
    return [...mapped.values()];
  }
  const { breaks, measureSpacing, multiMeasureRests } = layout;
  return {
    ...layout,
    ...(breaks && { breaks: rows(breaks) }),
    ...(measureSpacing && { measureSpacing: rows(measureSpacing) }),
    ...(multiMeasureRests && { multiMeasureRests: { splitBefore: rows(multiMeasureRests.splitBefore) } }),
  };
}

export function remapOccurrenceAnchors(before: ScoreProjectV3, after: ScoreProjectV3,
  changes: readonly OccurrenceAnchorChange[], copy: boolean): ScoreProjectV3 {
  if (!before.layouts && (copy || !before.reviewComments)) return after;
  const groups = new Map<string, OccurrenceAnchorChange[]>();
  for (const change of changes) {
    const values = groups.get(change.from) ?? [];
    values.push(change);
    groups.set(change.from, values);
  }
  function indexed(occurrences: ScoreProjectOccurrence[]) {
    return new Map(occurrences.map(item => [item.id, [...occurrenceVisits([item])]]));
  }
  const old = indexed(before.occurrences.filter(o => groups.has(o.id)));
  const ids = new Set(changes.map(c => c.to));
  const next = indexed(after.occurrences.filter(o => ids.has(o.id)));
  const sources = new Map<string, ReturnType<typeof sourcePositions>>();
  function source(id: string) {
    const sourceId = old.get(id)![0]!.sourceId;
    let positions = sources.get(sourceId);
    if (!positions) {
      positions = sourcePositions(before.sources.find(s => s.id === sourceId)!.document);
      sources.set(sourceId, positions);
    }
    return positions;
  }

  function move(target: ScoreLayoutTarget): ScoreLayoutTarget | undefined {
    if (!('occurrenceId' in target)) return copy ? undefined : target;
    const destinations = groups.get(target.occurrenceId);
    if (!destinations) return copy ? undefined : target;
    const visit = old.get(target.occurrenceId)![target.visit ?? 0];
    const position = visit && source(target.occurrenceId).locate(visit, target);
    const change = position && destinations.find(({ start, end }) => position.terminal
      ? start.compare(position.at) < 0 && end.compare(position.at) >= 0
      : start.compare(position.at) <= 0 && end.compare(position.at) > 0);
    // Keep dormant positions on their surviving owner, even if no current window plays them.
    if (!change || !position) return copy ? undefined : { ...target, occurrenceId: destinations[0]!.to };
    const visits = next.get(change.to)!;
    const placed = copy ? beat(visits[0]!).add(position.at.sub(change.start)) : position.at;
    const destination = visits.findLast(v => position.terminal ? beat(v).compare(placed) < 0 : beat(v).compare(placed) <= 0)!;
    const { visit: _, ...point } = target;
    const owner = { occurrenceId: change.to, ...(destination.visit && { visit: destination.visit }) };
    if (point.kind === 'visit-space' && point.role !== 'async') {
      const role = origin(destination).compare(source(target.occurrenceId).end) >= 0 ? 'silent' : 'trailing';
      return { ...point, ...owner, role };
    }
    return { ...point, ...owner };
  }

  return {
    ...after,
    ...(before.layouts && { layouts: before.layouts.map(layout => remapLayout(layout, move, copy)) }),
    ...(!copy && before.reviewComments && remapReviews(before, after, groups, old, next)),
  };
}
