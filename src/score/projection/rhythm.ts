import { meterBeatGroups } from '../rhythm-time.js';
export const NOTATION_EPSILON = 1e-7;
const EPSILON = NOTATION_EPSILON;
export class StaffScoreError extends Error {}
export interface StaffScorePitch {
  pitch: number;
  sourceIndices: number[];
  tieFromPrevious: boolean;
  tieToNext: boolean;
}
export interface StaffScoreEvent {
  startBeat: number;
  durationBeats: number;
  duration: 'w' | 'h' | 'q' | '8' | '16' | '32' | '64';
  dots: number;
  pitches: StaffScorePitch[];
  tuplet?: { groupId: string; numNotes: 3; notesOccupied: 2 };
}

export interface DisplayNote { pitch: number; start: number; end: number; index: number }
export interface NotationMeasureTiming { number: number; startBeat: number; endBeat: number; numerator: number; denominator: number }
const GRID_ERROR = 'The notation grid cannot represent this time signature boundary. Choose a finer straight grid.';
interface Interval { start: number; end: number; notes: DisplayNote[]; signature: string; tuplet?: StaffScoreEvent['tuplet'] }

function intervals(notes: DisplayNote[], start: number, end: number, quantum: number,
  triplet: boolean, id: string): Interval[] {
  const count = Math.round((end - start) / quantum);
  if (Math.abs(count * quantum - (end - start)) > EPSILON
      || Math.abs(start / quantum - Math.round(start / quantum)) > EPSILON
      || triplet && (Math.abs(start - Math.round(start)) > EPSILON || Math.abs(end - Math.round(end)) > EPSILON)) {
    throw new StaffScoreError(GRID_ERROR);
  }
  const boundaries = new Set([start, end]);
  for (const note of notes) for (const beat of [note.start, note.end]) {
    if (beat > start + EPSILON && beat < end - EPSILON) boundaries.add(beat);
  }
  const beats = [...boundaries].sort((a, b) => a - b);
  const regions: Interval[] = [];
  for (let index = 0; index < beats.length - 1; index += 1) {
    const beat = beats[index]!;
    const active = notes.filter(note => note.start <= beat + EPSILON && note.end > beat + EPSILON);
    regions.push({ start: beat, end: beats[index + 1]!, notes: active,
      signature: active.map(note => note.index).join(',') });
  }
  if (!triplet) return regions;
  const result: Interval[] = [];
  const append = (value: Interval) => {
    const previous = result.at(-1);
    if (previous && !previous.tuplet && !value.tuplet && previous.signature === value.signature) previous.end = value.end;
    else result.push(value);
  };
  let region = 0;
  for (let beat = start; beat < end - EPSILON; beat += 1) {
    while (regions[region]!.end <= beat + EPSILON) region += 1;
    if (regions[region]!.end >= beat + 1 - EPSILON) append({ ...regions[region]!, start: beat, end: beat + 1 });
    else for (let cell = 0; cell < 3; cell += 1) {
      const cellStart = beat + cell / 3;
      while (regions[region]!.end <= cellStart + EPSILON) region += 1;
      append({ ...regions[region]!, start: cellStart, end: beat + (cell + 1) / 3,
        tuplet: { groupId: `${id}:${beat}`, numNotes: 3, notesOccupied: 2 } });
    }
  }
  return result;
}

const durations: { duration: StaffScoreEvent['duration']; beats: number; dots: number }[] =
  ([['w', 4], ['h', 2], ['q', 1], ['8', .5], ['16', .25], ['32', .125], ['64', .0625]] as const)
    .flatMap(([duration, beats]) => [0, 1].map(dots => ({ duration, dots, beats: beats * (2 - 2 ** -dots) })))
    .sort((a, b) => b.beats - a.beats);

/** Display grouping policy for the supported score projection. */
function durationAt(start: number, end: number, measure: NotationMeasureTiming) {
  const local = start - measure.startBeat, remaining = end - start;
  const beat = 4 / measure.denominator;
  const compound = measure.numerator >= 6 && measure.numerator % 3 === 0;
  const group = measure.denominator === 4 && measure.numerator === 4 || compound
    ? meterBeatGroups([{ beats: measure.numerator, beatType: measure.denominator }])[0]!.valueOf() : undefined;
  const aligned = (unit: number) => Math.abs(local / unit - Math.round(local / unit)) < EPSILON;
  const untilNext = (unit: number) => (Math.floor(local / unit + EPSILON) + 1) * unit - local;
  let room = remaining;
  if (!aligned(beat)) room = Math.min(room, untilNext(beat));
  else if (group && !aligned(group)) room = Math.min(room, untilNext(group));
  else if (compound && group && remaining > group + EPSILON
      && Math.abs(remaining / group - Math.round(remaining / group)) > EPSILON) room = Math.min(room, untilNext(group));
  const exact = durations.find(value => Math.abs(value.beats - remaining) < EPSILON && value.beats <= room + EPSILON);
  if (exact) return exact;
  room = Math.min(room, group && untilNext(group) < remaining - EPSILON ? untilNext(group) : untilNext(beat));
  return durations.find(value => value.beats <= room + EPSILON);
}

export function eventsForVoice(notes: DisplayNote[], measure: NotationMeasureTiming,
  quantum: number, triplet: boolean, clef: string): StaffScoreEvent[] | null {
  const result: StaffScoreEvent[] = [];
  let work = 0;
  for (const interval of intervals(notes, measure.startBeat, measure.endBeat, quantum, triplet, `${measure.startBeat}:${clef}`)) {
    let start = interval.start;
    while (start < interval.end - EPSILON) {
      const value = interval.tuplet ? { duration: '8' as const, dots: 0, beats: 1 / 3 }
        : durationAt(start, interval.end, measure);
      if (!value) throw new StaffScoreError(GRID_ERROR);
      const end = start + value.beats;
      const pitches = [...new Set(interval.notes.map(note => note.pitch))].sort((a, b) => a - b).map(pitch => {
        const sources = interval.notes.filter(note => note.pitch === pitch);
        const onset = (beat: number) => notes.some(note => note.pitch === pitch && Math.abs(note.start - beat) < EPSILON);
        return { pitch, sourceIndices: sources.map(note => note.index),
          tieFromPrevious: sources.some(note => note.start < start - EPSILON) && !onset(start),
          tieToNext: sources.some(note => note.end > end + EPSILON) && !onset(end) };
      });
      work += 1 + pitches.length + pitches.filter(pitch => pitch.tieFromPrevious).length;
      if (work > 4096) return null;
      result.push({ startBeat: start, durationBeats: value.beats, duration: value.duration, dots: value.dots, pitches,
        ...(interval.tuplet ? { tuplet: interval.tuplet } : {}) });
      start = end;
    }
  }
  return result;
}
