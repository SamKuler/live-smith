import Fraction from 'fraction.js';
import type { Document } from '@xmldom/xmldom';
import { indexMusicXml } from './index.js';
import { measureTimeline, measureKey } from './measure-timeline.js';
import type { EditScope } from './layout-edit-scope.js';
import { assertLayoutEventMembers, transformTargetTime } from './event-transform-plan.js';
import { tiedNotes } from './ties.js';
import { entryRhythm } from './rhythm-tuplets.js';
import { checkDiscardedContent } from './score-xml-structure.js';
import { uiMessage } from '../i18n/ui-message.js';
import { rational } from './rhythm-time.js';
import type { RhythmEffect } from './rhythm-edit.js';
import type { TimeChange } from './time-map.js';
import {
  ScoreError,
  type ScoreEdit,
  type ScoreIntervalEdit,
  type ScoreInsertion,
  type ScorePosition,
} from './types.js';

type Entry = Extract<ScoreEdit, { type: 'insert-event' | 'set-duration' }>;
type Delete = Extract<ScoreEdit, { type: 'delete-events' }>;
type Command = ScoreIntervalEdit | Delete | (Entry & { insertion: ScoreInsertion });
export function isTimeEdit(edit: ScoreEdit): edit is Command {
  return (
    edit.type === 'insert-time' ||
    edit.type === 'remove-time' ||
    edit.type === 'delete-events' ||
    ((edit.type === 'insert-event' || edit.type === 'set-duration') && !!edit.insertion)
  );
}

export function applyTimeEdit(
  document: Document,
  edit: Command & {layoutScope?:EditScope},
  source: {
    peers(id: string): string[] | undefined;
    mapTime(document: Document, change: TimeChange, layoutScope?:EditScope): void;
    apply(document: Document, edit: (Entry | { type: 'delete-note'; noteId: string }) & {layoutScope?:EditScope}): RhythmEffect;
  }
) {
  const index = indexMusicXml(document),
    clock = measureTimeline(index),
    notes = [...index.notes.values()];
  function position(partId: string, at: Fraction, staff: number, voice: string): ScorePosition {
    const current = measureTimeline(indexMusicXml(document)),
      where = current.locate(partId, at);
    if (where.kind === 'measure')
      return { partId, staff, voice, measureIndex: where.measure.measureIndex, offset: where.offset.toFraction() };
    if (where.before && where.start.equals(at))
      return { partId, staff, voice, measureIndex: where.before.measureIndex + 1, offset: '0' };
    throw new ScoreError('invalid-edit', 'Choose a beat inside the score.');
  }
  function shift(at: Fraction, delta: Fraction, anchor: ScorePosition, scope: ScoreInsertion['scope']) {
    if (delta.equals(0)) return;
    source.mapTime(document, { at, delta, scope, position: anchor },edit.layoutScope);
  }
  const feedback = (cursor?: ScorePosition): RhythmEffect => ({
    removedNoteIds: [],
    sustains: [],
    selection: [],
    ...(cursor ? { cursor } : {}),
  });
  if (edit.type === 'insert-time' || edit.type === 'remove-time') {
    const at = transformTargetTime(index, edit.position),
      length = rational(edit.durationBeats);
    if (length.compare(0) <= 0) throw new ScoreError('invalid-edit', 'Choose a positive time interval.');
    shift(at, edit.type === 'insert-time' ? length : length.neg(), edit.position, edit.scope);
    return feedback(position(edit.position.partId, at, edit.position.staff, edit.position.voice));
  }
  if (edit.type === 'insert-event') {
    const at = transformTargetTime(index, edit.position),
      bar = clock.measureMap.get(measureKey(edit.position.partId, edit.position.measureIndex));
    const local = bar ? bar.start.add(edit.position.offset) : at;
    const { end } = entryRhythm(
      notes,
      edit.position.partId,
      edit.position.voice,
      local,
      edit.duration,
      edit.position.staff
    );
    shift(at, end.sub(local), edit.position, edit.insertion.scope);
    return source.apply(document, {
      ...edit,
      position: position(edit.position.partId, at, edit.position.staff, edit.position.voice),
      placement: 'overwrite',
    });
  }
  const selected = new Set<string>(),
    events = new Map<
      string,
      { start: Fraction; end: Fraction; ids: string[]; full: boolean; position: ScorePosition }
    >();
  function select(id: string) {
    if (selected.has(id)) return;
    const n = index.notes.get(id);
    if (!n) throw new ScoreError('missing-note', 'The selected note is no longer in this score.');
    const peers = (source.peers(id)?.map((p) => index.notes.get(p)!) ?? tiedNotes(n, notes)).sort((a, b) =>
      new Fraction(a.view.at).compare(b.view.at)
    );
    const root = peers[0]!,
      tail = peers.at(-1)!,
      m = clock.measureMap.get(measureKey(root.view.partId, root.view.measureIndex))!;
    const start = clock.at(m, new Fraction(root.view.at)),
      end = clock
        .at(clock.measureMap.get(measureKey(tail.view.partId, tail.view.measureIndex))!, new Fraction(tail.view.at))
        .add(tail.view.duration);
    const event = events.get(root.chordLeaderId) ?? {
      start,
      end,
      ids: [],
      full: true,
      position: {
        partId: m.partId,
        measureIndex: m.measureIndex,
        offset: new Fraction(root.view.at).sub(m.start).toFraction(),
        staff: root.view.staff,
        voice: root.view.voice,
      },
    };
    event.ids.push(root.view.id);
    if (end.compare(event.end) > 0) event.end = end;
    events.set(root.chordLeaderId, event);
    for (const p of peers) selected.add(p.view.id);
  }
  for (const id of edit.noteIds) select(id);
  for (const [leader, event] of events)
    for (const member of notes.filter((n) => n.chordLeaderId === leader && !selected.has(n.view.id))) {
      if (edit.type === 'set-duration') select(member.view.id);
      else event.full = false;
    }
  assertLayoutEventMembers(edit.layoutScope,index,selected);
  const ordered = [...events.values()].sort((a, b) => b.start.compare(a.start));
  if (edit.type === 'delete-events') {
    for (const id of selected) {
      const n = index.notes.get(id)!;
      try {
        checkDiscardedContent(n.element);
      } catch {
        throw new ScoreError(
          'unsupported-musicxml',
          uiMessage('Part {part}, measure {measure}: {reason}', {
            part: n.view.partId,
            measure: n.view.measureIndex + 1,
            reason: uiMessage('Imported note data would be removed.'),
          })
        );
      }
    }
    for (const event of ordered)
      for (const id of event.ids) source.apply(document, { type: 'delete-note', noteId: id, ...(edit.layoutScope && {layoutScope:edit.layoutScope}) });
    if (edit.insertion) {
      const scope = edit.insertion.scope;
      const lanes = new Map<string, typeof ordered>();
      for (const e of ordered.filter((e) => e.full)) {
        const key = JSON.stringify(
          scope === 'score'
            ? []
            : scope === 'part'
              ? [e.position.partId]
              : [e.position.partId, e.position.staff, e.position.voice]
        );
        const list = lanes.get(key) ?? [];
        list.push(e);
        lanes.set(key, list);
      }
      for (const list of lanes.values()) {
        const merged: typeof ordered = [];
        for (const e of list.reverse()) {
          const last = merged.at(-1);
          if (last && last.end.compare(e.start) >= 0) {
            if (e.end.compare(last.end) > 0) last.end = e.end;
          } else merged.push({ ...e });
        }
        for (const e of merged.reverse()) shift(e.start, e.start.sub(e.end), e.position, scope);
      }
    }
    return feedback(ordered.at(-1)?.position);
  }
  const selection: string[] = [];
  let cursor: ScorePosition | undefined;
  const simultaneous = new Map<string, (typeof ordered)[number]>();
  for (const event of ordered) {
    const p = event.position,
      scope = edit.insertion.scope;
    const key = JSON.stringify([
      scope === 'score' ? null : p.partId,
      scope === 'voice' ? p.staff : null,
      scope === 'voice' ? p.voice : null,
      event.start.toFraction(),
      event.end.toFraction(),
    ]);
    const existing = simultaneous.get(key);
    if (existing) existing.ids.push(...event.ids);
    else simultaneous.set(key, event);
  }
  for (const e of simultaneous.values()) {
    const root = index.notes.get(e.ids[0]!)!.view,
      local = new Fraction(root.at);
    const { end } = entryRhythm(
      notes,
      root.partId,
      root.voice,
      local,
      edit.duration,
      root.staff
    );
    const delta = end.sub(local).sub(e.end.sub(e.start)),
      scope = edit.insertion.scope;
    if (delta.compare(0) > 0) shift(e.end, delta, e.position, scope);
    const changed = source.apply(document, { ...edit, noteIds: e.ids });
    if (delta.compare(0) < 0) shift(e.end.add(delta), delta, e.position, scope);
    selection.push(...changed.selection);
    cursor = changed.cursor;
  }
  return { ...feedback(cursor), selection };
}
