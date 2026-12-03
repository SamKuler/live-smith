import Fraction from 'fraction.js';
import { contextAt, type indexMusicXml } from '../../../score/index.js';
import { durationBeats } from '../../../score/rhythm-time.js';
import { meterBeatType, noteViewPosition } from '../../../score/position-label.js';
export { noteViewPosition } from '../../../score/position-label.js';
import { requireTiedNotes, type ScoreTieIndex } from '../../../score/ties.js';
import { timeModificationRatio } from '../../../score/rhythm-tuplets.js';
import { child } from '../../../score/xml.js';
import { NOTE_VALUES, type ScoreIndex, type ScoreNote, type ScorePosition, type WrittenDuration } from '../../../score/types.js';

type Index = ReturnType<typeof indexMusicXml>;

type StaffPosition = Pick<ScorePosition, 'partId' | 'staff' | 'measureIndex'>;

export function inputVoice(index: ScoreIndex, target: StaffPosition, current?: ScorePosition): string {
  if (current?.partId === target.partId && current.staff === target.staff) return current.voice;
  const notes = index.notes.filter(note => note.partId === target.partId && note.staff === target.staff);
  const existing = notes.find(note => note.measureIndex === target.measureIndex) ?? notes[0];
  if (existing) return existing.voice;
  const occupied = new Set(index.notes.filter(note => note.partId === target.partId).map(note => note.voice));
  let voice = 1;
  while (occupied.has(String(voice))) voice++;
  return String(voice);
}

export function notePosition(index: Index, note: ScoreNote): ScorePosition {
  return noteViewPosition(index.view, note);
}

export function positionMeasure(index: Index, position: ScorePosition) {
  const measures = index.measures.filter(measure => measure.partId === position.partId);
  return measures[position.measureIndex] ?? (position.measureIndex === measures.length ? measures.at(-1) : undefined);
}

/** Mixed-denominator and unmetered measures use an explicit quarter-note unit. */
export function positionBeatType(index: Index, position: ScorePosition): number | undefined {
  return meterBeatType(positionMeasure(index, position)?.meterGroups);
}

export function positionContext(index: Index, position: ScorePosition) {
  const measure = positionMeasure(index, position);
  if (measure && position.measureIndex === measure.measureIndex && new Fraction(position.offset).equals(measure.span)) {
    const next = index.measures.find(value => value.partId === position.partId && value.measureIndex === position.measureIndex + 1);
    if (next) return contextAt(next, new Fraction(0), position.staff);
  }
  return measure ? contextAt(measure, position.measureIndex === measure.measureIndex ? new Fraction(position.offset) : measure.span, position.staff) : undefined;
}

export function retainsStaffPosition(previous: Index, next: Index, position: ScorePosition) {
  const before = positionContext(previous, position), after = positionContext(next, position);
  if (!before || !after || position.staff > after.staffCount || before.staffCount !== after.staffCount) return false;
  const previousMeasure = positionMeasure(previous, position), nextMeasure = positionMeasure(next, position);
  if (previousMeasure?.element.toString() === nextMeasure?.element.toString()) return true;
  for (const {view} of previous.notes.values()) {
    if (view.partId !== position.partId || view.staff !== position.staff) continue;
    const surviving = next.notes.get(view.id)?.view;
    if (surviving?.partId === position.partId && surviving.staff === position.staff) return true;
  }
  return false;
}

export function firstWritablePosition(index: Index, partId?: string, staff = 1): ScorePosition | undefined {
  for (const measure of index.measures) {
    if (partId && measure.partId !== partId) continue;
    if (measure.span.compare(0) <= 0) continue;
    const offsets = new Set(measure.contexts.map(context => context.at.toFraction()));
    for (const offset of offsets) {
      if (new Fraction(offset).compare(measure.span) >= 0 || contextAt(measure, new Fraction(offset), staff).staffCount < staff) continue;
      const target = { partId: measure.partId, measureIndex: measure.measureIndex, offset, staff };
      return { ...target, voice: inputVoice(index.view, target) };
    }
  }
  return undefined;
}

export function sustainStart(index: ScoreTieIndex, note: ScoreNote): Fraction {
  return requireTiedNotes(index, note.id).reduce((start, entry) => start.compare(entry.view.at) > 0 ? new Fraction(entry.view.at) : start, new Fraction(note.at));
}

/** Duration controls describe the complete uniquely connected sustain, in written units. */
export function selectionDuration(index: ScoreTieIndex, notes: readonly ScoreNote[]): WrittenDuration | undefined {
  try {
    const durations = notes.map(note => {
      if (note.grace) return undefined;
      const chain = requireTiedNotes(index, note.id);
      const values = chain.map(entry => {
        const modification = child(entry.element, 'time-modification');
        return { beats: new Fraction(entry.view.duration), ratio: timeModificationRatio(modification) };
      });
      if (values.some(value => !value.ratio.equals(values[0]!.ratio))) return undefined;
      const beats = values.reduce((sum, value) => sum.add(value.beats), new Fraction(0)).div(values[0]!.ratio);
      return NOTE_VALUES.flatMap(value => [0, 1, 2, 3].map(dots => ({ value, dots }))).find(duration => durationBeats(duration).equals(beats));
    });
    const first = durations[0];
    return first && durations.every(duration => duration?.value === first.value && duration.dots === first.dots) ? first : undefined;
  } catch { return undefined; }
}
