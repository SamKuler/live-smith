import type Fraction from 'fraction.js';
import { createStorageId } from '../storage/id.js';
import { remapOccurrenceAnchors, type OccurrenceAnchorChange } from './occurrence-anchors.js';
import { joinedPlaybackIds, joinPlayback, occurrenceVisits, projectBeat, splitPlaybackIds, type OccurrencePlayback } from './occurrence-playback.js';
import { projectOccurrenceRanges } from './occurrence-range.js';
import { projectPlaybackRuns } from './project-midi-window.js';
import type { ScoreProjectOccurrence, ScoreProjectV3 } from './project.js';
import { rational } from './rhythm-time.js';
import { MAX_SCORE_EDIT_COMMANDS, ScoreError, type ScoreOccurrenceRangeEdit } from './types.js';

function place(item: ScoreProjectOccurrence, bounds: OccurrencePlayback, beat: Fraction, id: string, continuityId?: string): ScoreProjectOccurrence {
  const lane = item.laneId ?? item.id, at = beat.toFraction();
  if (at.length > 128) throw new ScoreError('invalid-edit', 'Choose an exact beat position.');
  return {
    ...bounds, id, sourceId: item.sourceId, ...(continuityId && { continuityId }),
    ...(lane !== id && { laneId: lane }),
    ...(at !== '0' && { at }),
  };
}

/** Joining the head of a split loop to another placement changes the default owner of its later attacks. */
function siblingPlaybackIds(items: ScoreProjectOccurrence[], second: ScoreProjectOccurrence) {
  const ids = new Map<string, (string | null)[]>();
  const visits = items.filter(o => o.continuityId === second.continuityId).flatMap(item => {
    const group = [...occurrenceVisits([item])];
    ids.set(item.id, group.map(v => v.playbackId ?? null));
    return group;
  });
  for (const { owner, first, id } of projectPlaybackRuns(visits)) {
    if (owner === second.id) ids.get(first.persistentId)![first.visit] = id;
  }
  return ids;
}

/** The source clocks stay fixed for an arrangement batch. Each command sees the preceding placements. */
export function occurrenceRangeEditor(project: ScoreProjectV3) {
  const ranges = projectOccurrenceRanges(project);
  let copies = 0;
  return (before: ScoreProjectV3, edit: ScoreOccurrenceRangeEdit) => {
    const items = before.occurrences;
    const changes: OccurrenceAnchorChange[] = [];
    function find(id: string) {
      const item = items.find(o => o.id === id);
      if (!item) throw new ScoreError('invalid-edit', 'Choose an occurrence in this score project.');
      return item;
    }
    function finish(occurrences: ScoreProjectOccurrence[]) {
      return remapOccurrenceAnchors(before, { ...before, occurrences }, changes, edit.type === 'copy-project-range');
    }

    if (edit.type === 'copy-project-range') {
      const start = projectBeat(edit.start), end = projectBeat(edit.end), at = projectBeat(edit.at);
      if (end.compare(start) <= 0) throw new ScoreError('invalid-edit', 'Choose a project range with a start before its end.');
      const additions: ScoreProjectOccurrence[] = [];
      const origins = new Map<string, string>();
      for (const item of items) {
        const bounds = ranges.slice(item, start, end, 'copy');
        if (!bounds) continue;
        // Successive copies can include copies from earlier commands in this same batch.
        if (++copies > MAX_SCORE_EDIT_COMMANDS) throw new ScoreError('invalid-edit', 'Copy fewer occurrences in one edit.');
        const left = rational(item.at ?? '0'), right = ranges.end(item);
        const entry = left.compare(start) < 0 ? start : left;
        const id = createStorageId('occurrence');
        const origin = item.continuityId;
        if (origin && !origins.has(origin)) origins.set(origin, id);
        additions.push(place(item, bounds, at.add(entry.sub(start)), id, origin && origins.get(origin)));
        changes.push({ from: item.id, to: id, start: entry, end: right.compare(end) > 0 ? end : right });
      }
      if (!additions.length) throw new ScoreError('invalid-edit', 'Choose a project range containing music.');
      return finish([...items, ...additions]);
    }

    if (edit.type === 'split-occurrence') {
      const item = find(edit.occurrenceId), at = projectBeat(edit.at);
      const start = rational(item.at ?? '0'), end = ranges.end(item);
      if (at.compare(start) <= 0 || at.compare(end) >= 0)
        throw new ScoreError('invalid-edit', 'Choose a split beat strictly inside the occurrence.');
      const origin = item.continuityId ?? item.id;
      const left = place(item, ranges.slice(item, start, at)!, start, item.id, origin);
      const right = place(item, ranges.slice(item, at, end)!, at, createStorageId('occurrence'), origin);
      const ids = splitPlaybackIds(item, at.sub(start));
      if (ids.left) left.playbackIds = ids.left;
      if (ids.right) right.playbackIds = ids.right;
      changes.push({ from: item.id, to: left.id, start, end: at }, { from: item.id, to: right.id, start: at, end });
      return finish(items.flatMap(o => o === item ? [left, right] : [o]));
    }

    const first = find(edit.firstId), second = find(edit.secondId);
    const needsEnd = first.sourceEnd === undefined || second.sourceEnd === undefined;
    const bounds = joinPlayback(first, second, needsEnd ? ranges.sourceEnd(first.sourceId) : undefined);
    if (!bounds) throw new ScoreError('invalid-edit', 'Choose adjacent, continuous windows of the same source on one staff.');
    const start = rational(first.at ?? '0'), at = rational(second.at ?? '0');
    const full = bounds.sourceStart === '0' && !bounds.playLength && bounds.naturalEnds?.length &&
      ranges.sourceEnd(first.sourceId).equals(bounds.sourceEnd!);
    const siblings = new Set([first.continuityId, second.continuityId].filter((id): id is string => !!id));
    const retained = items.filter(o => o !== second);
    const origin = retained.some(o => o !== first && o.continuityId && siblings.has(o.continuityId))
      ? first.continuityId ?? second.continuityId : undefined;
    const joined = place(first, full ? {} : bounds, start, first.id, origin);
    const ids = joinedPlaybackIds(first, second, bounds);
    if (ids) joined.playbackIds = ids;
    const later = origin && second.continuityId && second.continuityId !== first.continuityId
      ? siblingPlaybackIds(items, second) : undefined;
    changes.push({ from: first.id, to: first.id, start, end: at }, { from: second.id, to: first.id, start: at, end: ranges.end(second) });
    return finish(retained.map(o => {
      if (o === first) return joined;
      if (!origin || !o.continuityId || !siblings.has(o.continuityId)) return o;
      const playbackIds = later?.get(o.id);
      return { ...o, continuityId: origin, ...(playbackIds?.some(Boolean) && { playbackIds }) };
    }));
  };
}
