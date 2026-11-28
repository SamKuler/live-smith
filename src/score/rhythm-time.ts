import { Decimal } from 'decimal.js';
import Fraction from 'fraction.js';
import { NOTE_VALUES, ScoreError, type NoteValue, type ScoreMeter, type WrittenDuration } from './types.js';

export function rational(value: string): Fraction {
  if (typeof value !== 'string' || value.length > 128 || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:\/\d+)?$/u.test(value)) throw new ScoreError('invalid-edit', 'Choose an exact beat position.');
  try { return new Fraction(value); } catch { throw new ScoreError('invalid-edit', 'Choose an exact beat position.'); }
}
export function durationBeats(duration: WrittenDuration): Fraction {
  const index = NOTE_VALUES.indexOf(duration.value);
  if (index < 0 || !Number.isInteger(duration.dots) || duration.dots < 0 || duration.dots > 3) throw new ScoreError('invalid-edit', 'Choose a note value and zero to three dots.');
  return new Fraction(32).div(2 ** index).mul(new Fraction(2).sub(new Fraction(1).div(2 ** duration.dots)));
}
/** Interpret a metronome's numeric value while preserving its authored text in the score. */
export function metronomeRates(beat: WrittenDuration, perMinute: string) {
  const written = new Fraction(perMinute.trim());
  return { written, quartersPerMinute: written.mul(durationBeats(beat)) };
}
/** Smallest undotted written value is a 1024th, or 1/256 of a quarter-note beat. */
export function onWrittenGrid(beats: Fraction): boolean {
  return beats.mul(256).divisible(1);
}
export function decimalText(value: Fraction): string {
  let denominator = value.d, places = 0;
  for (const factor of [2n, 5n]) { let count = 0; while (denominator % factor === 0n) { denominator /= factor; count++; } places = Math.max(places, count); }
  if (denominator !== 1n) throw new ScoreError('invalid-edit', 'The rhythm requires a common divisions value.');
  return value.toString(places);
}
export function numberText(value:number):string {
  return decimalText(new Fraction(new Decimal(value.toString()).toFixed()));
}
export function roundTick(value: Fraction): number {
  const rounded = value.add(new Fraction(1, 2)).floor();
  const result = Number(rounded.s * rounded.n);
  if (!Number.isSafeInteger(result)) throw new ScoreError('invalid-edit', 'The edited MIDI endpoint exceeds the supported tick range.');
  return result;
}

/** Beat groups shared by generated notation and exact document edits. */
export function meterBeatGroups(meter: readonly ScoreMeter[]): Fraction[] {
  return meter.flatMap(value => {
    if (value.beats > 4096) throw new ScoreError('invalid-edit', 'The meter exceeds the rhythm editing budget.');
    const beat = new Fraction(4, value.beatType);
    const counts = meter.length > 1 ? [value.beats]
      : value.beats >= 6 && value.beats % 3 === 0 ? Array.from({ length: value.beats / 3 }, () => 3)
      : value.beats === 4 && value.beatType === 4 ? [2, 2]
      : value.beats === 7 && value.beatType === 8 ? [2, 2, 3]
      : Array.from({ length: value.beats }, () => 1);
    if (counts.length > 4096) throw new ScoreError('invalid-edit', 'The meter exceeds the rhythm editing budget.');
    return counts.map(count => beat.mul(count));
  });
}
const spellings = NOTE_VALUES.flatMap(value => [0, 1].map(dots => ({ value, dots, beats: durationBeats({ value, dots }) }))).sort((a, b) => b.beats.compare(a.beats));
export function spellDuration(start: Fraction, end: Fraction, groups: readonly ScoreMeter[] | null, ratio = new Fraction(1)): { at: Fraction; beats: Fraction; value: NoteValue; dots: number }[] {
  const result = [], boundaries: Fraction[] = [];
  let boundary = new Fraction(0);
  if (groups) for (const group of meterBeatGroups(groups)) { boundary = boundary.add(group); boundaries.push(boundary); }
  const beat = groups?.[0] ? new Fraction(4, groups[0].beatType) : undefined;
  let cursor = start;
  while (cursor.compare(end) < 0) {
    if (result.length >= 4096) throw new ScoreError('invalid-edit', 'The edit creates too many written rhythm segments.');
    let room = end.sub(cursor);
    if (ratio.equals(1)) {
      const groupEnd = boundaries.find(value => value.compare(cursor) > 0);
      const atGroup = cursor.equals(0) || boundaries.some(value => value.equals(cursor));
      if (!atGroup && groupEnd) room = room.compare(groupEnd.sub(cursor)) > 0 ? groupEnd.sub(cursor) : room;
      if (beat && !cursor.div(beat).equals(cursor.div(beat).floor())) {
        const beatEnd = cursor.div(beat).floor().add(1).mul(beat);
        if (room.compare(beatEnd.sub(cursor)) > 0) room = beatEnd.sub(cursor);
      }
      const exact = spellings.find(value => value.beats.equals(room));
      if (!exact && groupEnd && room.compare(groupEnd.sub(cursor)) > 0) room = groupEnd.sub(cursor);
    }
    const value = spellings.find(value => value.beats.mul(ratio).compare(room) <= 0);
    if (!value) throw new ScoreError('unsupported-musicxml', 'This interval needs an explicit tuplet group or a finer note value.');
    const beats = value.beats.mul(ratio);
    result.push({ at: cursor, beats, value: value.value, dots: value.dots }); cursor = cursor.add(beats);
  }
  return result;
}
