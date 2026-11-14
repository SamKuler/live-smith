import Fraction from 'fraction.js';
import { contextAt, type indexMusicXml } from '../../../score/index.js';
import { durationBeats } from '../../../score/rhythm-time.js';
import { requireTiedNotes, type ScoreTieIndex } from '../../../score/ties.js';
import { child, childText } from '../../../score/xml.js';
import { NOTE_VALUES, type ScoreNote, type ScorePosition, type WrittenDuration } from '../../../score/types.js';

type Index = ReturnType<typeof indexMusicXml>;

export function notePosition(index: Index, note: ScoreNote): ScorePosition {
  const measure = index.view.parts.find(part => part.id === note.partId)!.measures[note.measureIndex]!;
  return { partId: note.partId, measureIndex: note.measureIndex, offset: new Fraction(note.at).sub(measure.at).toFraction(), voice: note.voice, staff: note.staff };
}

export function positionMeasure(index: Index, position: ScorePosition) {
  const measures = index.measures.filter(measure => measure.partId === position.partId);
  return measures[position.measureIndex] ?? (position.measureIndex === measures.length ? measures.at(-1) : undefined);
}

/** Mixed-denominator and unmetered measures use an explicit quarter-note unit. */
export function positionBeatType(index: Index, position: ScorePosition): number | undefined {
  const groups = positionMeasure(index, position)?.meterGroups;
  return groups?.length && groups.every(group => group.beatType === groups[0]!.beatType) ? groups[0]!.beatType : undefined;
}

export function positionContext(index: Index, position: ScorePosition) {
  const measure = positionMeasure(index, position);
  if (measure && position.measureIndex === measure.measureIndex && new Fraction(position.offset).equals(measure.span)) {
    const next = index.measures.find(value => value.partId === position.partId && value.measureIndex === position.measureIndex + 1);
    if (next) return contextAt(next, new Fraction(0), position.staff);
  }
  return measure ? contextAt(measure, position.measureIndex === measure.measureIndex ? new Fraction(position.offset) : measure.span, position.staff) : undefined;
}

export function firstWritablePosition(index: Index, partId?: string): ScorePosition | undefined {
  for (const measure of index.measures) {
    if (partId && measure.partId !== partId) continue;
    if (measure.span.compare(0) <= 0) continue;
    const offsets = new Set(measure.contexts.map(context => context.at.toFraction()));
    for (const offset of offsets) {
      if (new Fraction(offset).compare(measure.span) >= 0 || contextAt(measure, new Fraction(offset), 1).staffCount === 0) continue;
      return { partId: measure.partId, measureIndex: measure.measureIndex, offset, staff: 1, voice: '1' };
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
        return { beats: new Fraction(entry.view.duration), ratio: modification ? new Fraction(childText(modification, 'normal-notes')!).div(childText(modification, 'actual-notes')!) : new Fraction(1) };
      });
      if (values.some(value => !value.ratio.equals(values[0]!.ratio))) return undefined;
      const beats = values.reduce((sum, value) => sum.add(value.beats), new Fraction(0)).div(values[0]!.ratio);
      return NOTE_VALUES.flatMap(value => [0, 1, 2, 3].map(dots => ({ value, dots }))).find(duration => durationBeats(duration).equals(beats));
    });
    const first = durations[0];
    return first && durations.every(duration => duration?.value === first.value && duration.dots === first.dots) ? first : undefined;
  } catch { return undefined; }
}
