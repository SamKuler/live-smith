import { tupletOwnsLayer } from './score-xml-structure.js';
import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import { rhythmPositionError } from './position-label.js';
import type { EditScope } from './layout-edit-scope.js';
import { assertLayoutEventMembers, resolveTransformSelection } from './event-transform-plan.js';
import { contextAt, type IndexedScoreNote, type indexMusicXml } from './index.js';
import { measureTimeline, type MeasureTimeline } from './measure-timeline.js';
import type { Change } from './rhythm-edit.js';
import { writtenNoteBeat } from './section-note-beats.js';
import { fretForPitch } from './note-input-pitch.js';
import { ratioFor } from './rhythm-tuplets.js';
import { child, childElements, directText, replaceText } from './xml.js';
import { NOTE_VALUES, ScoreError, type ScoreEventLane, type ScoreRhythmScale, type ScoreRetrograde } from './types.js';

function plainRhythmRest(note: Element) {
  if (Array.from(note.attributes).some(attr => attr.name !== 'id')) return false;
  return Array.from(note.childNodes).every(node => node.nodeType === 3 && !node.nodeValue?.trim() ||
    node.nodeType === 1 && node.namespaceURI === note.namespaceURI && ['rest', 'duration', 'voice', 'type', 'dot', 'staff'].includes(node.localName!) &&
    Array.from((node as Element).attributes).every(a => node.localName === 'rest' && a.name === 'measure') &&
    Array.from(node.childNodes).every(n => n.nodeType === 3));
}

// Cross-bar rest fragments are independent MusicXML events. A note-attached mark would return on the wrong fragment.
export function restNeedsSingleCarrier(element: Element, referenced: ReadonlySet<Element>, movedMarks: ReadonlyMap<Element,Element> | undefined) {
  function carriesData(el: Element): boolean {
    if (el.namespaceURI !== element.namespaceURI) return true;
    const name = el.localName!;
    if (name === 'notations' && movedMarks && childElements(el,'tuplet').some(mark => movedMarks.has(mark) && tupletOwnsLayer(mark))) return false;
    if (referenced.has(el)) return true;
    if (Array.from(el.attributes).some(attr => attr.namespaceURI !== 'http://www.w3.org/2000/xmlns/' &&
      !(el === element && attr.name === 'id' || name === 'rest' && attr.name === 'measure' || name === 'beam' && attr.name === 'number'))) return true;
    const fields = name === 'note' ? ['rest','duration','voice','type','dot','staff','time-modification','beam','notations'] :
      name === 'time-modification' ? ['actual-notes','normal-notes','normal-type','normal-dot'] : [];
    for (const node of Array.from(el.childNodes)) {
      if (node.nodeType === 3 || node.nodeType === 4) {
        if (node.nodeValue?.trim() && !['duration','voice','type','staff','actual-notes','normal-notes','normal-type','beam'].includes(name)) return true;
      } else if (node.nodeType === 1) {
        const nested = node as Element;
        // Tuplet endpoint subtrees move independently to their group's actual written boundary.
        if (name === 'notations' && nested.namespaceURI === el.namespaceURI && nested.localName === 'tuplet' && movedMarks?.has(nested)) continue;
        if (!fields.includes(nested.localName!) || carriesData(nested)) return true;
      } else return true;
    }
    return false;
  }
  return carriesData(element);
}

interface RhythmPassageRange { start: Fraction; end: Fraction; targetEnd: Fraction; lanes: ScoreEventLane[]; expandedCount?: number }

export function planRhythmPassage(index: ReturnType<typeof indexMusicXml>, edit: (ScoreRhythmScale | ScoreRetrograde) & {layoutScope?:EditScope},
  peers?: (id: string) => readonly string[] | undefined, onRange?: (range: RhythmPassageRange, clock: MeasureTimeline) => void) {
  const { selected, events, tuplets } = resolveTransformSelection(index, edit.noteIds, edit.noteIds[0]!, peers, undefined, true);
  assertLayoutEventMembers(edit.layoutScope,index,selected);
  const clock = measureTimeline(index), reverse = edit.type === 'retrograde-events';
  const factor = new Fraction(reverse ? 1 : edit.factor === 'double' ? 2 : '1/2');
  const shared = (note: IndexedScoreNote) => writtenNoteBeat(clock, note);
  function sharedBounds(notes: readonly IndexedScoreNote[]) {
    let start = shared(notes[0]!), end = start;
    for (const note of notes) {
      const at = shared(note), through = at.add(note.view.duration);
      if (at.compare(start) < 0) start = at;
      if (through.compare(end) > 0) end = through;
    }
    return {start, end};
  }
  const members = events.flat(), {start, end} = sharedBounds(members);
  const map = (at: Fraction) => start.add(at.sub(start).mul(factor));
  const targetEnd = map(end), through = end.compare(targetEnd) > 0 ? end : targetEnd;
  const lane = ({ view }: IndexedScoreNote) => JSON.stringify([view.partId, view.staff, view.voice]);
  const lanes = new Map(members.map(note => [lane(note), note.view]));
  const range = { start, end, targetEnd, lanes: [...lanes.values()].map(({ partId, staff, voice }) => ({ partId, staff, voice })) };
  if (onRange) {
    const requested = new Set(edit.noteIds);
    const expanded = events.some(event => !event.some(note => requested.has(note.view.id)));
    onRange({...range, ...(expanded ? {expandedCount: events.length} : {})}, clock);
  }
  function conflict(note: IndexedScoreNote, message: string): never {
    return rhythmPositionError(index, note, message);
  }
  for (const { view } of index.annotations.annotations) {
    if (view.kind === 'grace' && view.noteId && selected.has(view.noteId))
      conflict(index.notes.get(view.noteId)!, 'Resolve the attached grace notes in {part}, staff {staff}, voice {voice}, {position}.');
  }
  if (!reverse) for (const note of index.notes.values()) {
    if (note.view.grace || selected.has(note.view.id) || !lanes.has(lane(note))) continue;
    const at = shared(note);
    if (at.compare(through) >= 0 || at.add(note.view.duration).compare(start) <= 0) continue;
    if (note.view.kind === 'rest' && plainRhythmRest(note.element)) continue;
    conflict(note, 'The passage meets another event in {part}, staff {staff}, voice {voice}, {position}.');
  }
  if (!reverse) for (const partId of new Set(members.map(note => note.view.partId))) {
    const coverage = index.measures.filter(bar => bar.partId === partId).reduce((total, bar) => {
      const barStart = clock.start(bar), barEnd = barStart.add(bar.span);
      const left = barStart.compare(start) > 0 ? barStart : start, right = barEnd.compare(through) < 0 ? barEnd : through;
      return left.compare(right) < 0 ? total.add(right.sub(left)) : total;
    }, new Fraction(0));
    if (!coverage.equals(through.sub(start))) conflict(members.find(note => note.view.partId === partId)!,
      'Add measures for the scaled passage in {part}, staff {staff}, voice {voice}, {position}.');
  }
  const axis = start.add(end);
  function locateSpan(note: IndexedScoreNote, left: Fraction, right: Fraction) {
    const partId = note.view.partId, target = clock.locate(partId, left), finish = clock.locate(partId, right, 'end');
    if (target.kind === 'measure' && finish.kind === 'measure') {
      const local = { start: target.measure.start.add(target.offset), end: finish.measure.start.add(finish.offset) };
      if (local.end.sub(local.start).equals(right.sub(left))) return local;
    }
    return conflict(note, 'Add measures for the passage in {part}, staff {staff}, voice {voice}, {position}.');
  }
  function reflectedSpan(notes: readonly IndexedScoreNote[]) {
    const bounds = sharedBounds(notes);
    return locateSpan(notes[0]!, axis.sub(bounds.end), axis.sub(bounds.start));
  }
  const chordAttacks = new Map<string, Fraction>();
  const changes: Change[] = events.map(originals => {
    const root = originals[0]!, last = originals.at(-1)!, { partId, staff, voice, kind } = root.view;
    const from = shared(root), to = shared(last).add(last.view.duration);
    const before = { start: new Fraction(root.view.at), end: new Fraction(last.view.at).add(last.view.duration) };
    const left = reverse ? axis.sub(to) : map(from), right = reverse ? axis.sub(from) : map(to);
    const after = locateSpan(root, left, right);
    const retime = (at: Fraction) => after.start.add(at.sub(before.start).mul(factor));
    if (reverse) {
      if (!before.end.sub(before.start).equals(to.sub(from)))
        conflict(root, 'Add measures for the passage in {part}, staff {staff}, voice {voice}, {position}.');
      for (const note of originals) {
        const onset = retime(new Fraction(note.view.at)), previous = chordAttacks.get(note.chordLeaderId);
        if (previous && !previous.equals(onset))
          conflict(note, 'The reversed chord has different attack times in {part}, staff {staff}, voice {voice}, {position}.');
        chordAttacks.set(note.chordLeaderId, onset);
      }
    }
    const tuplet = tuplets.get(root.view.id);
    return {
      originals, source: 'retain', before, after, partId, staff, voice, kind, ratio: ratioFor(tuplet), ...(tuplet ? { tuplet } : {}), retime,
      transform: { shared: { start: left, end: right }, root, tuplets, lanes: new Map(originals.map(n => [n.view.id, n.view])) }
    };
  });
  if (reverse) {
    const targets = new Map<string, {start: Fraction; end: Fraction}[]>();
    for (const change of changes) for (const note of change.originals) {
      const key = lane(note), intervals = targets.get(key) ?? [];
      intervals.push({start: change.retime!(new Fraction(note.view.at)), end: change.retime!(new Fraction(note.view.at).add(note.view.duration))});
      targets.set(key, intervals);
    }
    for (const note of index.notes.values()) {
      if (note.view.grace || selected.has(note.view.id) || note.view.kind === 'rest' && plainRhythmRest(note.element)) continue;
      const at = new Fraction(note.view.at), through = at.add(note.view.duration);
      if (targets.get(lane(note))?.some(span => span.start.compare(through) < 0 && at.compare(span.end) < 0))
        conflict(note, 'The passage meets another event in {part}, staff {staff}, voice {voice}, {position}.');
    }
  }
  for (const { view } of index.annotations.annotations) {
    if (view.kind !== 'octave-shift') continue;
    const spanStart = new Fraction(view.endpoints[0]!.at), spanEnd = new Fraction(view.endpoints.at(-1)!.at);
    for (const change of changes) for (const member of change.originals) {
      if (!member.view.pitch || member.view.partId !== view.position.partId ||
        member.view.staff !== (view.position.staff ?? 1) || view.position.voice && member.view.voice !== view.position.voice) continue;
      const oldStart = new Fraction(member.view.at), oldEnd = oldStart.add(member.view.duration);
      const newStart = change.retime!(oldStart), newEnd = change.retime!(oldEnd);
      const coverage = (start: Fraction, end: Fraction) => {
        const left = spanStart.compare(start) > 0 ? spanStart : start, right = spanEnd.compare(end) < 0 ? spanEnd : end;
        if (left.compare(right) >= 0) return '';
        const duration = end.sub(start);
        return [left.sub(start).div(duration), right.sub(start).div(duration)].map(f => f.toFraction()).join(':');
      };
      if (coverage(oldStart, oldEnd) !== coverage(newStart, newEnd)) conflict(member, 'The octave line changes the edited note in {part}, staff {staff}, voice {voice}, {position}.');
    }
  }
  return { ...range, changes, ...(reverse ? { reflectedSpan } : {}) };
}

/** Native pitch, staff role and the authored TAB position travel with each written member. */
export function checkRhythmContext(original: IndexedScoreNote, target: ReturnType<typeof contextAt>) {
  if (original.view.kind === 'rest') return;
  const string = original.declaredString;
  const oldOpen = string === undefined ? undefined : original.tuning?.[string - 1];
  const newOpen = string === undefined ? undefined : target.tuning?.[string - 1];
  const fret = newOpen === undefined ? undefined : fretForPitch(newOpen, original.view.midiPitch!);
  const incompatibleString = string !== undefined && (newOpen === undefined ? oldOpen !== undefined :
    fret === undefined || original.view.tab !== undefined && original.view.tab.fret !== fret);
  if (original.transpose !== target.transpose || original.transposeDiatonic !== target.transposeDiatonic ||
    original.alternate !== target.alternate || (original.unsupportedPlayback === 'doubling') !== !!target.doubling || (original.clef === 'TAB') !== (target.clef === 'TAB') ||
    (original.clef === 'percussion') !== (target.clef === 'percussion') ||
    incompatibleString)
    throw new ScoreError('invalid-edit', 'The edited passage crosses an incompatible pitch or staff context.');
}

/** Scale each explicitly written tuplet unit, preserving independent actual and normal values and dots. */
export function scaleTupletUnits(note: Element, factor: ScoreRhythmScale['factor']) {
  const units = [child(child(note, 'time-modification') ?? note, 'normal-type'), ...childElements(note, 'notations')
    .flatMap(n => childElements(n, 'tuplet')).flatMap(mark => [...childElements(mark, 'tuplet-actual'), ...childElements(mark, 'tuplet-normal')])
    .map(side => child(side, 'tuplet-type'))];
  for (const unit of units) if (unit) {
    const position = NOTE_VALUES.findIndex(value => value === directText(unit).trim());
    const next = NOTE_VALUES[position + (factor === 'double' ? -1 : 1)];
    if (position < 0 || !next) throw new ScoreError('invalid-edit', 'The scaled tuplet unit exceeds the supported written durations.');
    replaceText(unit, next);
  }
}
