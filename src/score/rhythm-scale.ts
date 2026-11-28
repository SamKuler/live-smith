import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import { rhythmScaleError } from './position-label.js';
import { resolveTransformSelection } from './event-transform-plan.js';
import { contextAt, type IndexedScoreNote, type indexMusicXml } from './index.js';
import { measureTimeline, type MeasureTimeline } from './measure-timeline.js';
import type { Change } from './rhythm-edit.js';
import { writtenNoteBeat } from './section-note-beats.js';
import { fretForPitch } from './note-input-pitch.js';
import { ratioFor } from './rhythm-tuplets.js';
import { child, childElements, directText, replaceText } from './xml.js';
import { NOTE_VALUES, ScoreError, type ScoreEventLane, type ScoreRhythmScale } from './types.js';

function plainRest(note: Element) {
  if (Array.from(note.attributes).some(attr => attr.name !== 'id')) return false;
  return Array.from(note.childNodes).every(node => node.nodeType === 3 && !node.nodeValue?.trim() ||
    node.nodeType === 1 && !node.namespaceURI && ['rest', 'duration', 'voice', 'type', 'dot', 'staff'].includes(node.localName!) &&
    Array.from((node as Element).attributes).every(a => node.localName === 'rest' && a.name === 'measure') &&
    Array.from(node.childNodes).every(n => n.nodeType === 3));
}

interface RhythmScaleRange { start: Fraction; end: Fraction; targetEnd: Fraction; lanes: ScoreEventLane[] }

export function planRhythmScale(index: ReturnType<typeof indexMusicXml>, edit: ScoreRhythmScale,
  peers?: (id: string) => readonly string[] | undefined, onRange?: (range: RhythmScaleRange, clock: MeasureTimeline) => void) {
  const { selected, events, tuplets } = resolveTransformSelection(index, edit.noteIds, edit.noteIds[0]!, peers, undefined, true);
  const clock = measureTimeline(index), factor = new Fraction(edit.factor === 'double' ? 2 : '1/2');
  const shared = (note: IndexedScoreNote) => writtenNoteBeat(clock, note);
  const members = events.flat(), first = members[0]!;
  const start = members.reduce((at, n) => at.compare(shared(n)) < 0 ? at : shared(n), shared(first));
  const end = members.reduce((at, n) => at.compare(shared(n).add(n.view.duration)) > 0 ? at : shared(n).add(n.view.duration), start);
  const map = (at: Fraction) => start.add(at.sub(start).mul(factor));
  const targetEnd = map(end), through = end.compare(targetEnd) > 0 ? end : targetEnd;
  const lane = ({ view }: IndexedScoreNote) => JSON.stringify([view.partId, view.staff, view.voice]);
  const lanes = new Map(members.map(note => [lane(note), note.view]));
  const range = { start, end, targetEnd, lanes: [...lanes.values()].map(({ partId, staff, voice }) => ({ partId, staff, voice })) };
  onRange?.(range, clock);
  function conflict(note: IndexedScoreNote, message: string): never {
    return rhythmScaleError(index, note, message);
  }
  for (const { view } of index.annotations.annotations) {
    if (view.kind === 'grace' && view.noteId && selected.has(view.noteId))
      conflict(index.notes.get(view.noteId)!, 'Resolve the attached grace notes in {part}, staff {staff}, voice {voice}, {position}.');
  }
  for (const note of index.notes.values()) {
    if (note.view.grace || selected.has(note.view.id) || !lanes.has(lane(note))) continue;
    const at = shared(note);
    if (at.compare(through) >= 0 || at.add(note.view.duration).compare(start) <= 0) continue;
    if (note.view.kind === 'rest' && plainRest(note.element)) continue;
    conflict(note, 'The passage meets another event in {part}, staff {staff}, voice {voice}, {position}.');
  }
  for (const partId of new Set(members.map(note => note.view.partId))) {
    const coverage = index.measures.filter(bar => bar.partId === partId).reduce((total, bar) => {
      const barStart = clock.start(bar), barEnd = barStart.add(bar.span);
      const left = barStart.compare(start) > 0 ? barStart : start, right = barEnd.compare(through) < 0 ? barEnd : through;
      return left.compare(right) < 0 ? total.add(right.sub(left)) : total;
    }, new Fraction(0));
    if (!coverage.equals(through.sub(start))) conflict(members.find(note => note.view.partId === partId)!,
      'Add measures for the scaled passage in {part}, staff {staff}, voice {voice}, {position}.');
  }
  const changes: Change[] = events.map(originals => {
    const root = originals[0]!, last = originals.at(-1)!, { partId, staff, voice, kind } = root.view;
    const from = shared(root), to = shared(last).add(last.view.duration);
    const before = { start: new Fraction(root.view.at), end: new Fraction(last.view.at).add(last.view.duration) };
    const left = map(from), right = map(to), target = clock.locate(partId, left), finish = clock.locate(partId, right, 'end');
    if (target.kind !== 'measure' || finish.kind !== 'measure')
      return conflict(root, 'Add measures for the scaled passage in {part}, staff {staff}, voice {voice}, {position}.');
    const after = { start: target.measure.start.add(target.offset), end: finish.measure.start.add(finish.offset) };
    const retime = (at: Fraction) => after.start.add(at.sub(before.start).mul(factor));
    const tuplet = tuplets.get(root.view.id);
    return {
      originals, source: 'retain', before, after, partId, staff, voice, kind, ratio: ratioFor(tuplet), ...(tuplet ? { tuplet } : {}), retime,
      transform: { shared: { start: left, end: right }, root, tuplets, lanes: new Map(originals.map(n => [n.view.id, n.view])) }
    };
  });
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
      if (coverage(oldStart, oldEnd) !== coverage(newStart, newEnd)) conflict(member, 'The octave line changes the scaled note in {part}, staff {staff}, voice {voice}, {position}.');
    }
  }
  return { ...range, changes };
}

/** Native pitch, staff role and the authored TAB position travel with each written member. */
export function checkScaledContext(original: IndexedScoreNote, target: ReturnType<typeof contextAt>) {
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
    throw new ScoreError('invalid-edit', 'The scaled passage crosses an incompatible pitch or staff context.');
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
