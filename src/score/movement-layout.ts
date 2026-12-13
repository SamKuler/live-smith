import { isDeepStrictEqual } from 'node:util';
import type Fraction from 'fraction.js';
import { createStorageId } from '../storage/id.js';
import { indexMusicXml } from './index.js';
import { layoutTargetKey, zeroTimeSlots } from './layout-position.js';
import { layoutPartChoices } from './layout-selection.js';
import { migrateLayoutStaves } from './layout-selection-state.js';
import { layoutWordLookup } from './layout-words.js';
import { layoutBreakMeasures } from './layout-xml.js';
import { FULL_SCORE_LAYOUT_ID, layoutPartMeasures, mapLayoutTargets, namedScoreLayout, pruneLayouts } from './layouts.js';
import { measureKey, measureTimeline } from './measure-timeline.js';
import { rational } from './rhythm-time.js';
import type { ReviewAnchor, ReviewComment, ScoreDocument, ScoreLayoutTarget, StoredScoreLayout } from './types.js';
import { parseMusicXml } from './xml.js';

type Metadata = Pick<ScoreDocument, 'layouts' | 'reviewComments'>;

function metadata(layouts: StoredScoreLayout[], reviewComments: ReviewComment[]): Metadata {
  return { ...(layouts.length && { layouts }), ...(reviewComments.length && { reviewComments }) };
}

function retainedStaves(xml: string, layouts: StoredScoreLayout[]) {
  if (!layouts.some(layout => layout.partSelections)) return layouts;
  const parts = layoutPartChoices(xml);
  const removed = parts.flatMap(({ partId, staves }) => {
    const selected = layouts.flatMap(layout => layout.partSelections?.find(row => row.partId === partId)?.staves ?? []);
    const missing = selected.map(row => row.staff).filter(staff => !staves.some(row => row.staff === staff));
    return [...new Set(missing)].sort((a, b) => b - a).map(staff => ({ type: 'delete' as const, partId, staff }));
  });
  return removed.length ? migrateLayoutStaves(layouts, removed, parts.map(p => p.partId), id => id, t => t.partId) : layouts;
}

export function extractMovementLayout(score: ScoreDocument, xml: string, first: number, last: number): Metadata {
  if (!score.layouts && !score.reviewComments) return {};
  const before = measureTimeline(indexMusicXml(parseMusicXml(score.xml, true)));
  const document = parseMusicXml(xml, true), index = indexMusicXml(document);
  const start = before.groups[first]!.start, end = before.groups[last]!.end;
  const inside = (at: Fraction) => at.compare(start) >= 0 && at.compare(end) < 0;

  // A cut can keep only some of the zero-time bars sharing a beat, including at the right edge.
  const zeros = new Map<string, ScoreLayoutTarget>();
  const after = measureTimeline(index), slots = zeroTimeSlots(after);
  const origins = new Map<string, number>();
  for (const bar of before.measureMap.values()) {
    if (before.groupIndex(bar) === first && !origins.has(bar.partId)) origins.set(bar.partId, bar.measureIndex);
  }
  for (const [bar, zero] of zeroTimeSlots(before)) {
    if (before.groupIndex(bar) < first || before.groupIndex(bar) > last) continue;
    const partId = bar.partId, measure = after.measureMap.get(measureKey(partId, bar.measureIndex - origins.get(partId)!))!;
    const key = layoutTargetKey({ kind: 'native', partId, at: before.start(bar).toFraction(), zero });
    zeros.set(key, { kind: 'native', partId, at: after.start(measure).toFraction(), zero: slots.get(measure)! });
  }
  const layouts = pruneLayouts(score.layouts ?? [], layoutPartMeasures(document.documentElement!), layoutWordLookup(() => index))
    .map(layout => mapLayoutTargets(layout, target => {
      if (target.zero) return zeros.get(layoutTargetKey(target));
      const at = rational(target.at);
      return inside(at) ? { ...target, at: at.sub(start).toFraction() } : undefined;
    }));

  function crop(anchor: ReviewAnchor): ReviewAnchor[] {
    if (anchor.kind === 'detached') return first === 0 ? [anchor] : [];
    if (anchor.kind === 'note') {
      const note = index.notes.get(anchor.noteId)?.view;
      return note ? [{ ...anchor, last: { ...anchor.last, measureIndex: note.measureIndex } }] : [];
    }
    const at = rational(anchor.at), bar = before.measureMap.get(measureKey(anchor.partId, anchor.last.measureIndex));
    // Keep the chosen physical bar when several possible point markers have the same beat.
    if (!anchor.end && bar && before.start(bar).add(anchor.last.offset).equals(at)) {
      if (before.groupIndex(bar) < first || before.groupIndex(bar) > last) return [];
      const measureIndex = bar.measureIndex - origins.get(bar.partId)!;
      return [{ ...anchor, at: at.sub(start).toFraction(), last: { ...anchor.last, measureIndex } }];
    }
    const stop = anchor.end && rational(anchor.end);
    const left = at.compare(start) < 0 ? start : at, right = stop && (stop.compare(end) > 0 ? end : stop);
    if (right ? left.compare(right) >= 0 : !inside(at)) return [];
    const local = left.sub(start), position = after.locate(anchor.partId, local);
    const lastAt = position.kind === 'measure'
      ? { ...anchor.last, measureIndex: position.measure.measureIndex, offset: position.offset.toFraction() } : anchor.last;
    return [{ ...anchor, last: lastAt, at: local.toFraction(), ...(right && { end: right.sub(start).toFraction() }) }];
  }
  const comments = (score.reviewComments ?? []).flatMap(comment => {
    const anchors = comment.anchors.flatMap(crop);
    return anchors.length ? [{ ...comment, anchors }] : [];
  });
  return metadata(retainedStaves(xml, layouts), comments);
}

/** Page settings belong to the destination layout. Measure settings belong to their music. */
function appendLayout(layouts: Map<string, StoredScoreLayout>, incoming: StoredScoreLayout) {
  const previous = layouts.get(incoming.id) ??
    (incoming.id === FULL_SCORE_LAYOUT_ID ? namedScoreLayout<{ target: ScoreLayoutTarget }>(undefined) : undefined);
  if (!previous || !isDeepStrictEqual(previous.partIds, incoming.partIds) || !isDeepStrictEqual(previous.partSelections, incoming.partSelections)) {
    const id = previous ? createStorageId('layout') : incoming.id;
    layouts.set(id, { ...incoming, id });
    return id;
  }
  if (incoming.breaks) previous.breaks = [...(previous.breaks ?? []), ...incoming.breaks];
  if (incoming.measureSpacing) previous.measureSpacing = [...(previous.measureSpacing ?? []), ...incoming.measureSpacing];
  if (incoming.hiddenWords) previous.hiddenWords = [...(previous.hiddenWords ?? []), ...incoming.hiddenWords];
  if (incoming.multiMeasureRests) previous.multiMeasureRests = {
    splitBefore: [...(previous.multiMeasureRests?.splitBefore ?? []), ...incoming.multiMeasureRests.splitBefore],
  };
  layouts.set(previous.id, previous);
  return previous.id;
}

export function joinMovementLayout(left: ScoreDocument, right: ScoreDocument, xml: string, offset: Fraction,
  partIds: Map<string, string>, ids: Map<string, string>): Metadata {
  if (!left.layouts && !right.layouts && !left.reviewComments && !right.reviewComments) return {};
  const document = parseMusicXml(xml, true), index = indexMusicXml(document), clock = measureTimeline(index);
  const lengths = layoutPartMeasures(parseMusicXml(left.xml, true).documentElement!);
  const part = (id: string) => partIds.get(id) ?? id;
  const identity = (id: string) => ids.get(id) ?? id;
  const shift = (at: string) => offset.add(at).toFraction();

  // Only the shared boundary can change the slot count of a zero-time bar.
  const counts = new Map<string, number>(), slots = zeroTimeSlots(clock);
  for (const [bar, slot] of slots) if (clock.start(bar).equals(offset)) counts.set(bar.partId, slot.count);
  function move(target: ScoreLayoutTarget, second: boolean): ScoreLayoutTarget {
    const next = second ? { ...target, partId: part(target.partId), at: shift(target.at) } : target;
    if (!next.zero || next.at !== offset.toFraction()) return next;
    const count = counts.get(next.partId);
    if (!count || count <= next.zero.count) return next;
    const ordinal = next.zero.ordinal + (second ? count - next.zero.count : 0);
    return { ...next, zero: { ordinal, count } };
  }
  const layouts = new Map((left.layouts ?? []).map(layout => [layout.id, mapLayoutTargets(layout, t => move(t, false))]));
  const firstBreaks = new Set([...layouts.values()].filter(l => l.breaks).map(l => l.id)), secondBreaks = new Set<string>();
  for (const layout of right.layouts ?? []) {
    const incoming = mapLayoutTargets(layout, t => move(t, true));
    if (incoming.partIds) incoming.partIds = incoming.partIds.map(part);
    if (incoming.partSelections) incoming.partSelections = incoming.partSelections.map(row => ({ ...row, partId: part(row.partId) }));
    if (incoming.hiddenWords) incoming.hiddenWords = incoming.hiddenWords.map(ref => ({ annotationId: identity(ref.annotationId) }));
    const id = appendLayout(layouts, incoming);
    if (incoming.breaks) secondBreaks.add(id);
  }
  // An explicit list replaces all MusicXML breaks. Carry the other side's inherited
  // marks and the opening system of the appended movement into that list.
  for (const layout of layouts.values()) {
    if (!layout.breaks) continue;
    const explicit = new Set(layout.breaks.map(row => layoutTargetKey(row.target)));
    const inherited = layoutBreakMeasures(document.documentElement!, {
      id: layout.id, name: layout.name, partIds: layout.partIds ?? [...lengths.keys()],
    });
    for (const [key, kind] of inherited) {
      const bar = clock.measureMap.get(key)!, boundary = lengths.get(bar.partId)!;
      if (bar.measureIndex < boundary && firstBreaks.has(layout.id)) continue;
      if (bar.measureIndex > boundary && secondBreaks.has(layout.id)) continue;
      const zero = slots.get(bar);
      const target: ScoreLayoutTarget = { kind: 'native', partId: bar.partId, at: clock.start(bar).toFraction(), ...(zero && { zero }) };
      if (!explicit.has(layoutTargetKey(target))) layout.breaks.push({ kind, target });
    }
  }
  const comments = [...(left.reviewComments ?? [])], used = new Set(comments.map(c => c.id));
  for (const comment of right.reviewComments ?? []) {
    let id = comment.id;
    while (used.has(id)) id = createStorageId('comment');
    used.add(id);
    const anchors = comment.anchors.map((anchor): ReviewAnchor => {
      if (anchor.kind === 'detached') return anchor;
      if (anchor.kind === 'note') {
        const noteId = identity(anchor.noteId), { partId, measureIndex } = index.notes.get(noteId)!.view;
        return { ...anchor, noteId, last: { ...anchor.last, partId, measureIndex } };
      }
      const partId = part(anchor.partId);
      const last = { ...anchor.last, partId, measureIndex: anchor.last.measureIndex + lengths.get(partId)! };
      return { ...anchor, last, partId, at: shift(anchor.at), ...(anchor.end && { end: shift(anchor.end) }) };
    });
    comments.push({ ...comment, id, anchors });
  }
  return metadata([...layouts.values()], comments);
}
