import { validateWrittenFigures } from './figured-bass-rhythm.js';
import type { EditScope } from './layout-edit-scope.js';
import { assertLayoutEventMembers } from './event-transform-plan.js';
import { captureNotePlaybackReferences } from './note-playback.js';
import { fretForPitch } from './note-input-pitch.js';
import Fraction from 'fraction.js';
import { randomUUID } from 'node:crypto';
import type { Document, Element } from '@xmldom/xmldom';
import { indexMusicXml, contextAt, type IndexedScoreNote } from './index.js';
import { markedTuplets, timeModificationRatio, writeGroupCounts } from './rhythm-tuplets.js';
import { structuralTies } from './note-ties.js';
import { indexScoreTies } from './ties.js';
import { measureTimeline, measureKey } from './measure-timeline.js';
import {
  materializePartTime,
  connectSplitNote,
  setSplitDuration,
  type MeasureSegment,
} from './measure-structure.js';
import { extendScore, rewriteMeasures, type PlannedNote } from './rhythm-edit.js';
import { setPitch, setTab } from './operations.js';
import { resolveTransformPitch } from './event-transform-pitch.js';
import {
  continuation,
  migrateAttack,
  migrateEnd,
  checkDiscardedContent,
  cloneStructure,
  appendOrderedNoteChild,
} from './score-xml-structure.js';
import { measureDivisions, normalizeMeasureDivisions } from './rhythm-xml.js';
import { NOTATION_CONTROL_PPQ, type ScoreControlTrack } from './midi-control-types.js';
import { decimalText, onWrittenGrid, roundTick, spellDuration } from './rhythm-time.js';
import { appendElement, child, childElements, childText, replaceText } from './xml.js';
import { ScoreError, type ScoreInsertion, type ScorePosition } from './types.js';
import { uiMessage } from '../i18n/ui-message.js';
import { isClockMeter, measureTimes } from './meter-scope.js';
import { attributesAt, placeDeclaration } from './declaration-edit.js';
import { captureOffsets, restoreOffsets } from './insert-measures.js';

const newId = () => 'ls-note-' + randomUUID();
export interface TimeChange {
  at: Fraction;
  delta: Fraction;
  position: ScorePosition;
  scope: ScoreInsertion['scope'];
}
export function mappedBeat(change: TimeChange, beat: Fraction, release = false) {
  if (beat.compare(change.at) < 0 || (release && beat.equals(change.at))) return beat;
  const moved = beat.add(change.delta);
  return moved.compare(change.at) < 0 ? change.at : moved;
}
/** Include control events in the destination span even if the last bar has no notes. */
export function shiftControlTracks(tracks: ScoreControlTrack[] | undefined, change: TimeChange) {
  if (!tracks || change.scope === 'voice') return;
  const boundary = change.at.mul(NOTATION_CONTROL_PPQ);
  const start = boundary.ceil().valueOf(), cut = roundTick(boundary);
  const delta = roundTick(change.delta.mul(NOTATION_CONTROL_PPQ));
  let lastTick = 0;
  for (const track of tracks) {
    if (change.scope === 'part' && track.partId !== change.position.partId) continue;
    for (const event of track.events) {
      if (event.tick >= start) event.tick = Math.max(cut, event.tick + delta);
    }
    lastTick = Math.max(lastTick, track.events.at(-1)!.tick);
  }
  return new Fraction(lastTick, NOTATION_CONTROL_PPQ);
}

const located = (part: string, measure: number, reason: string) =>
  new ScoreError(
    'unsupported-musicxml',
    uiMessage('Part {part}, measure {measure}: {reason}', { part, measure: measure + 1, reason: uiMessage(reason) })
  );

/** Project one physical interval through the existing measure clocks and keep written segment identities. */
export function mapScoreTime(document: Document, change: TimeChange, layoutScope?:EditScope, controlEnd?: Fraction) {
  let index = indexMusicXml(document),
    clock = measureTimeline(index);
  const end = clock.scoreEnd;
  if (change.delta.s < 0n && change.at.sub(change.delta).compare(end) > 0)
    throw new ScoreError('invalid-edit', 'Choose a time interval inside the score.');
  const parts = index.view.parts.filter((p) => change.scope === 'score' || p.id === change.position.partId);
  const lane = (part: string, staff: number, voice: string) =>
    change.scope === 'score' ||
    (part === change.position.partId &&
      (change.scope === 'part' || (staff === change.position.staff && voice === change.position.voice)));
  const measure =
    clock.measureMap.get(measureKey(change.position.partId, change.position.measureIndex)) ??
    index.measures.filter((m) => m.partId === change.position.partId).at(-1);
  if (
    !measure ||
    change.position.staff >
      contextAt(measure, new Fraction(change.position.offset), change.position.staff).staffCount
  )
    throw new ScoreError('invalid-edit', 'Choose an existing measure, voice and staff.');
  const participating = new Set(parts.map(part => part.id));
  const playbackReferences = captureNotePlaybackReferences(document.documentElement!,
    index.measures.filter(measure => participating.has(measure.partId)).map(measure => measure.element));
  const segments: MeasureSegment[] = [];
  for (const part of parts) segments.push(...materializePartTime(newId, document, part.id, end));
  index = indexMusicXml(document);
  clock = measureTimeline(index);
  const oldNotes = new Set(index.notes.keys());
  for (const m of index.measures.filter((m) => parts.some((p) => p.id === m.partId)))
    for (const entry of m.entries) {
      const at = clock.start(m).add(entry.before);
      if (
        entry.node.nodeType === 1 &&
        entry.node.namespaceURI !== m.element.namespaceURI &&
        !mappedBeat(change, at).equals(at)
      )
        throw located(m.partId, m.measureIndex, 'An imported element has no time or voice ownership.');
    }
  const offsets = captureOffsets(index.measures, clock);
  const moveMark = (owner: Element, partId: string) => {
    if (change.scope === 'score') return true;
    if (
      partId !== change.position.partId ||
      child(owner, 'sound')?.hasAttribute('tempo') ||
      owner.hasAttribute('tempo') ||
      childElements(owner, 'direction-type').some((t) => child(t, 'metronome'))
    )
      return false;
    if (change.scope === 'part') return true;
    return (
      childText(owner, 'voice') === change.position.voice &&
      Number(childText(owner, 'staff') ?? '1') === change.position.staff
    );
  };
  const marks = offsets.filter((m) => moveMark(m.owner, m.partId));
  const meters =
    change.scope === 'score'
      ? index.measures.flatMap(m => measureTimes(m).flatMap(({element,offset}) => {
          if (!element.hasAttribute('id') && !isClockMeter(element)) return [];
          const at = clock.start(m).add(offset), moved = mappedBeat(change, at);
          return !at.equals(0) && !moved.equals(at) ? [{ partId: m.partId, node: element, at: moved }] : [];
        }))
      : [];
  const ties = indexScoreTies(index.notes.values());
  // A tie junction belongs to both segments. The unselected staff fixes its position.
  const fixedStarts = new Set<string>(), fixedStops = new Set<string>(), movingJunctions = new Set<string>();
  for (const group of new Set(ties.groups.values())) {
    const ordered = [...group].sort((a, b) => new Fraction(a.view.at).compare(b.view.at));
    for (let i = 1; i < ordered.length; i++) {
      const left = ordered[i - 1]!.view, right = ordered[i]!.view;
      const moveLeft = lane(left.partId, left.staff, left.voice), moveRight = lane(right.partId, right.staff, right.voice);
      if (moveLeft && moveRight) movingJunctions.add(left.id);
      else if (moveLeft) fixedStops.add(left.id);
      else if (moveRight) fixedStarts.add(right.id);
    }
  }
  const removing = change.delta.compare(0) < 0;
  function mappedInterval({view,element}: IndexedScoreNote) {
    const at = new Fraction(view.at), oldEnd = at.add(view.duration);
    const start = fixedStarts.has(view.id) ? at : mappedBeat(change, at);
    const stop = fixedStops.has(view.id) ? oldEnd : mappedBeat(change, oldEnd, !view.grace && !movingJunctions.has(view.id));
    if (change.scope === 'voice' && ties.ambiguous.has(view.id) && structuralTies(element).length && (!start.equals(at) || !stop.equals(oldEnd)))
      throw located(view.partId, view.measureIndex, 'The shifted tie shares its boundary with another tie in this voice.');
    if (stop.compare(start) < 0 || stop.equals(start) && !removing && !view.grace)
      throw located(view.partId, view.measureIndex, 'The cross-staff tie needs more time on the selected staff.');
    return {at, oldEnd, start, stop};
  }
  let through = change.delta.s > 0n ? change.at.add(change.delta) : change.at;
  if (controlEnd && controlEnd.compare(through) > 0) through = controlEnd;
  const moved = layoutScope && new Set<string>();
  for (const n of index.notes.values())
    if (lane(n.view.partId, n.view.staff, n.view.voice)) {
      const {at,oldEnd,start,stop} = mappedInterval(n);
      if (moved && (!at.equals(start) || !oldEnd.equals(stop))) moved.add(n.view.id);
      if (stop.compare(through) > 0) through = stop;
    }
  if (moved) assertLayoutEventMembers(layoutScope,index,moved);
  for (const mark of marks)
    for (const beat of [mark.notation, mark.sound, mark.listening, mark.standalone])
      if (beat && mappedBeat(change, beat).compare(through) > 0) through = mappedBeat(change, beat);
  for (const m of meters) if (m.at.compare(through) > 0) through = m.at;
  if (through.compare(end) > 0)
    segments.push(
      ...extendScore(document, change.position.partId, change.position.staff, through, through.sub(end))
    );
  index = indexMusicXml(document);
  const affected = index.measures.filter(
    (m) => parts.some((p) => p.id === m.partId) && m.start.add(m.span).compare(change.at) >= 0
  );
  const common = affected.reduce(
    (units, m) => units.lcm(measureDivisions(m, [change.at, change.delta])),
    new Fraction(1)
  );
  for (const m of affected) normalizeMeasureDivisions(m, common);
  index = indexMusicXml(document);
  const notes = [...index.notes.values()],
    plans: PlannedNote[] = [],
    removed = new Set<string>();
  const touched = new Set<(typeof index.measures)[number]>();
  const tuplets = markedTuplets(notes);
  const cutEnd = change.at.sub(change.delta);
  for (const group of tuplets.values()) {
    const { canReshape, unit, actual, normal } = group.view;
    if (!canReshape || !unit) continue;
    // A moving bracket retains its original local notation when its observed span changes.
    const changesSpan = group.notes.some(({ view }) => {
      if (!lane(view.partId, view.staff, view.voice)) return false;
      const start = new Fraction(view.at), end = start.add(view.duration);
      return end.compare(change.at) > 0 && (removing ? start.compare(cutEnd) < 0 : start.compare(change.at) <= 0);
    });
    if (changesSpan) writeGroupCounts(group.start, actual, normal, unit);
  }
  const retired = new Set<string>();
  for (const n of notes) {
    if (!lane(n.view.partId, n.view.staff, n.view.voice)) continue;
    const original = index.measures.find(
      (m) => m.partId === n.view.partId && m.measureIndex === n.view.measureIndex
    )!;
    const {at, oldEnd, start, stop} = mappedInterval(n);
    if (!oldNotes.has(n.view.id) && n.view.kind === 'rest') {
      removed.add(n.view.id);
      touched.add(original);
      continue;
    }
    if (at.equals(start) && oldEnd.equals(stop)) continue;
    removed.add(n.view.id);
    touched.add(original);
    if (start.equals(stop) && !n.view.grace) {
      retired.add(n.view.id);
      continue;
    }
    const tm = child(n.element, 'time-modification'),
      ratio = timeModificationRatio(tm);
    let element = n.element,
      first = true;
    for (const m of index.measures.filter(
      (m) =>
        m.partId === n.view.partId &&
        m.start.compare(stop) <= (n.view.grace ? 0 : -1) &&
        m.start.add(m.span).compare(start) > 0
    )) {
      const left = start.compare(m.start) < 0 ? m.start : start,
        right = stop.compare(m.start.add(m.span)) < 0 ? stop : m.start.add(m.span);
      const whole = left.equals(start) && right.equals(stop) && right.sub(left).equals(n.view.duration);
      const beats = right.sub(left),
        writtenLength = beats.div(ratio);
      const explicit = onWrittenGrid(writtenLength);
      const spelling =
        whole || !explicit
          ? [{ at: left.sub(m.start), beats }]
          : spellDuration(new Fraction(0), beats, null, ratio).map((value) => ({
              ...value,
              at: left.sub(m.start).add(value.at),
            }));
      for (const value of spelling) {
        if (!first) {
          const tail = continuation(element, newId);
          for (const attr of [
            'time-only',
            'dynamics',
            'end-dynamics',
            'pizzicato',
          ])
            if (element.hasAttribute(attr)) tail.setAttribute(attr, element.getAttribute(attr)!);
          migrateEnd(element, tail);
          connectSplitNote(element, tail);
          segments.push({ originalId: n.view.id, noteId: tail.getAttribute('id')! });
          element = tail;
        }
        if (!whole && !('value' in value)) setSplitDuration(element, value.beats, common);
        const context = contextAt(m, value.at, n.view.staff);
        if (context.staffCount < n.view.staff)
          throw located(m.partId, m.measureIndex, 'The destination staff is missing.');
        if (n.view.pitch)
          setPitch(
            element,
            resolveTransformPitch({
              root: {
                pitch: n.view.pitch,
                transpose: n.transpose,
                transposeDiatonic: n.transposeDiatonic,
              },
              originalPitch: n.view.pitch,
              originalTransposeDiatonic: n.transposeDiatonic,
              rootTarget: context,
              target: context,
            }).pitch
          );
        if (n.view.tab && n.view.midiPitch !== undefined) {
          const fret = fretForPitch(context.tuning?.[n.view.tab.string - 1], n.view.midiPitch);
          if (fret === undefined)
            throw located(m.partId, m.measureIndex, 'The destination tuning cannot play this note on its string.');
          if (fret !== n.view.tab.fret) setTab(element, n.view.tab.string, fret);
        }
        plans.push({
          element,
          writtenFrom: n.element,
          measure: m,
          at: m.start.add(value.at),
          duration: value.beats,
          voice: n.view.voice,
          staff: n.view.staff,
          group: n.chordLeaderId,
          leader: !n.view.chord,
          ...('value' in value ? { written: { value: value.value, dots: value.dots } } : {}),
          ...(first ? { anchor: n.element } : {}),
        });
        first = false;
        touched.add(m);
      }
    }
  }
  if (change.delta.compare(0) > 0) {
    // A new slot inside a tuplet inherits its written ratio, including when a boundary moves to the new slot.
    for (const n of notes.filter(
      (n) =>
        lane(n.view.partId, n.view.staff, n.view.voice) &&
        !n.view.chord &&
        !n.view.grace &&
        change.at.equals(n.view.at)
    )) {
      const template = child(n.element, 'time-modification');
      if (!template || structuralTies(n.element).some(tie => tie.getAttribute('type') === 'stop')) continue;
      const ratio = timeModificationRatio(template);
      let root: Element | undefined;
      for (const m of index.measures.filter(
        (m) =>
          m.partId === n.view.partId &&
          m.start.compare(change.at.add(change.delta)) < 0 &&
          m.start.add(m.span).compare(change.at) > 0
      )) {
        const start = m.start.compare(change.at) > 0 ? m.start : change.at,
          end =
            m.start.add(m.span).compare(change.at.add(change.delta)) < 0
              ? m.start.add(m.span)
              : change.at.add(change.delta);
        for (const value of spellDuration(new Fraction(0), end.sub(start), null, ratio)) {
          const rest = document.createElementNS(n.element.namespaceURI, n.element.tagName);
          rest.setAttribute('id', newId());
          appendElement(rest, 'rest');
          rest.appendChild(cloneStructure(template));
          root ??= rest;
          plans.push({
            element: rest,
            measure: m,
            at: start.add(value.at),
            duration: value.beats,
            written: { value: value.value, dots: value.dots },
            voice: n.view.voice,
            staff: n.view.staff,
            group: rest.getAttribute('id')!,
            leader: true,
          });
          touched.add(m);
        }
      }
      if (root)
        for (const mark of childElements(n.element, 'notations')
          .flatMap((el) => childElements(el, 'tuplet'))
          .filter((t) => t.getAttribute('type') === 'start'))
          (child(root, 'notations') ?? appendOrderedNoteChild(root, 'notations')).appendChild(mark);
    }
  }
  for (const group of new Set(ties.groups.values())) {
    if (!group.some((n) => retired.has(n.view.id))) continue;
    const ordered = [...group].sort((a, b) => new Fraction(a.view.at).compare(b.view.at)),
      kept = ordered.filter((n) => !retired.has(n.view.id));
    if (!kept.length) continue;
    for (const [edge, type] of [
      [0, 'stop'],
      [-1, 'start'],
    ] as const) {
      const old = ordered.at(edge)!,
        surviving = kept.at(edge)!;
      if (old === surviving) continue;
      assertLayoutEventMembers(layoutScope,index,[surviving.view.id]);
      const lastPiece =
        edge === -1
          ? plans
              .filter(
                (p) =>
                  p.anchor === surviving.element ||
                  segments.some(
                    (s) => s.originalId === surviving.view.id && s.noteId === p.element.getAttribute('id')
                  )
              )
              .at(-1)?.element
          : undefined;
      const element = lastPiece ?? surviving.element;
      if (edge === -1) migrateEnd(old.element, element);
      else
        migrateAttack(old.element, element, () => {
          throw located(
            old.view.partId,
            old.view.measureIndex,
            'The surviving attack already has a different marking at this position.'
          );
        });
      const tieNodes = [
        ...childElements(element, 'tie'),
        ...childElements(element, 'notations').flatMap((e) => childElements(e, 'tied')),
      ];
      for (const mark of tieNodes.filter((t) => t.getAttribute('type') === type))
        mark.parentNode!.removeChild(mark);
    }
  }
  for (const group of tuplets.values()) {
    const members = group.notes.filter((n) => !retired.has(n.view.id));
    if (!members.length || members.length === group.notes.length) continue;
    for (const [edge, mark] of [
      [0, group.start],
      [-1, group.stop],
    ] as const) {
      const original = group.notes.at(edge)!,
        remaining = members.at(edge)!;
      if (!mark || !retired.has(original.view.id)) continue;
      assertLayoutEventMembers(layoutScope,index,[remaining.view.id]);
      const last = edge === -1 ? segments.filter((s) => s.originalId === remaining.view.id).at(-1) : undefined;
      const carrier = last
        ? plans.find((p) => p.element.getAttribute('id') === last.noteId)!.element
        : remaining.element;
      (child(carrier, 'notations') ?? appendOrderedNoteChild(carrier, 'notations')).appendChild(mark);
    }
  }
  for (const id of retired) {
    const n = index.notes.get(id)!;
    try {
      checkDiscardedContent(n.element);
    } catch {
      throw located(n.view.partId, n.view.measureIndex, 'Imported note data would be removed.');
    }
  }
  playbackReferences.protectDeletion([...retired].flatMap(id => childElements(index.notes.get(id)!.element, 'play')));
  // Include the other heads if only some durations of an existing chord were clipped.
  const groups = new Set(notes.filter((n) => removed.has(n.view.id)).map((n) => n.chordLeaderId));
  for (const n of notes)
    if (groups.has(n.chordLeaderId) && !removed.has(n.view.id)) {
      const m = index.measures.find((m) => m.partId === n.view.partId && m.measureIndex === n.view.measureIndex)!;
      plans.push({
        element: n.element,
        measure: m,
        at: new Fraction(n.view.at),
        duration: new Fraction(n.view.duration),
        voice: n.view.voice,
        staff: n.view.staff,
        group: n.chordLeaderId,
        leader: !n.view.chord,
        anchor: n.element,
      });
      removed.add(n.view.id);
      touched.add(m);
    }
  const changedFigures = new Set<Element>();
  for (const { view, element, note } of index.annotations.annotations) {
    if (view.kind !== 'figured-bass' || retired.has(view.noteId)) continue;
    const {partId, staff, voice} = note!.view;
    if (!lane(partId, staff, voice) || !ties.groups.get(view.noteId)?.some(n => n.view.measureIndex === note!.view.measureIndex && removed.has(n.view.id))) continue;
    changedFigures.add(note!.element);
    if (!view.duration) continue;
    const {at, oldEnd, start, stop} = mappedInterval(note!);
    const left = new Fraction(view.at), right = left.add(view.duration);
    const from = left.equals(at) ? start : mappedBeat(change, left);
    const to = right.equals(oldEnd) ? stop : mappedBeat(change, right);
    if (to.compare(from) <= 0) throw new ScoreError('invalid-edit', 'Keep the figures within the duration of this note.');
    replaceText(child(element, 'duration')!, decimalText(to.sub(from).mul(common)));
  }
  const checkCarrier=layoutScope && ((_group:string,id:string)=>{
    if (index.notes.has(id)) assertLayoutEventMembers(layoutScope,index,[id]);
  });
  rewriteMeasures([...touched].sort((a, b) => a.measureIndex - b.measureIndex), plans, removed, common, notes, checkCarrier);
  if (changedFigures.size) {
    for (const plan of plans) changedFigures.add(plan.element);
    validateWrittenFigures(indexMusicXml(document), changedFigures);
  }
  if (change.scope === 'voice') {
    const writtenTies = plans.filter(plan => structuralTies(plan.element).length);
    if (writtenTies.length) {
      const updated = indexScoreTies(indexMusicXml(document).notes.values());
      for (const plan of writtenTies) {
        const id = plan.element.getAttribute('id')!;
        if (updated.ambiguous.has(id) && !ties.ambiguous.has(id))
          throw located(plan.measure.partId, plan.measure.measureIndex, 'The shifted tie shares its boundary with another tie in this voice.');
      }
    }
  }
  restoreOffsets(document, marks, (beat) => mappedBeat(change, beat), true);
  for (const meter of meters) {
    const current = indexMusicXml(document),
      dest = measureTimeline(current).locate(meter.partId, meter.at);
    if (dest.kind !== 'measure')
      throw located(meter.partId, measure.measureIndex, 'The meter needs a concrete measure.');
    placeDeclaration(
      attributesAt(
        dest.measure,
        dest.offset,
        current.measures.find((m) => m.partId === meter.partId && m.measureIndex === dest.measure.measureIndex + 1)
      ),
      meter.node
    );
  }
  playbackReferences.restore();
  return segments;
}
