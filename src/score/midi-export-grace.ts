import Fraction from 'fraction.js';
import { child, childElements, childText } from './xml.js';
import { durationBeats } from './rhythm-time.js';
import { ScoreError, type NoteValue } from './types.js';
import type { ResolvedPlaybackNote } from './playback-note.js';
import type { IndexedScoreNote } from './index.js';
import { throwIfAborted } from '../runtime/host.js';

export interface GraceTimingNote {
  source: IndexedScoreNote; start: Fraction; end: Fraction; part: string;
}
export interface PlayedNote extends GraceTimingNote, ResolvedPlaybackNote {
  logicalId: string;
  /** Complete source segments applicable to this occurrence, including those outside a clipped run. */
  sourceNoteIds: ReadonlySet<string>;
  /** Every sounding tie boundary has one complete source connection. */
  sourceComplete: boolean;
  sourceAt: Fraction;
  traversal?: number; intervalIndex?:number; endIntervalIndex?:number; tieStart?: boolean; tieStop?: boolean;
  pass: number;
}
const fail = (message: string): never => { throw new ScoreError('unsupported-musicxml', message); };
export interface Insertion { at: Fraction; duration: Fraction }
type GraceGroupNote = Pick<GraceTimingNote, 'source' | 'start' | 'part'>;
function graceTimingLanes<T extends GraceGroupNote>(notes: readonly T[]): T[][] {
  const lanes = new Map<string, T[]>();
  for (const note of notes) {
    if (note.source.view.grace && note.source.view.cue) continue;
    const key = JSON.stringify([note.part, note.source.view.voice, note.source.view.staff]);
    const lane = lanes.get(key) ?? []; lane.push(note); lanes.set(key, lane);
  }
  return [...lanes.values()].map(lane => lane.sort((a, b) => a.start.compare(b.start)));
}
function* groupsInLane<T extends GraceGroupNote>(lane: readonly T[], signal?: AbortSignal): Generator<T[]> {
  for (let first = 0; first < lane.length; first++) {
    throwIfAborted(signal);
    const head = lane[first]!;
    if (!head.source.view.grace) continue;
    let last = first + 1;
    while (last < lane.length && lane[last]!.source.view.grace && lane[last]!.start.equals(head.start)) last++;
    yield lane.slice(first, last); first = last - 1;
  }
}
/** Consecutive grace notes share timing within their part, voice, staff and onset. */
export function graceTimingGroups<T extends GraceGroupNote>(notes: readonly T[]): T[][] {
  return graceTimingLanes(notes).flatMap(lane => [...groupsInLane(lane)]);
}
/** Timing declarations on any member apply to the complete grace group. */
export function graceGroupTiming(group: readonly Pick<GraceTimingNote, 'source'>[]) {
  const attribute = (name: string): Fraction | undefined => {
    const values = group.flatMap(note => {
      const grace = child(note.source.element, 'grace')!;
      if (!grace.hasAttribute(name)) return [];
      const value = new Fraction(grace.getAttribute(name)!);
      return [name === 'make-time' ? value.div(note.source.divisions) : value.div(100)];
    });
    if (values.some(value => !value.equals(values[0]!))) fail('A grace group contains conflicting playback timing values.');
    if (values.some(value => value.compare(0) < 0)) fail('Grace playback timing must be nonnegative.');
    return values[0];
  };
  const make = attribute('make-time'), before = attribute('steal-time-previous'), after = attribute('steal-time-following');
  if (make && (before || after)) fail('A grace group combines make-time and stolen-time playback.');
  return { make, before, after };
}
/** Shared make-time insertions for the actual played note occurrences. */
export function makeTimeInsertions(notes: readonly Pick<GraceTimingNote, 'source' | 'start' | 'part'>[], signal?: AbortSignal): Insertion[] {
  const result = new Map<string, Insertion>();
  for (const note of notes) {
    throwIfAborted(signal);
    if (!note.source.view.grace || note.source.view.cue) continue;
    const grace = child(note.source.element, 'grace')!;
    if (!grace.hasAttribute('make-time')) continue;
    const duration = new Fraction(grace.getAttribute('make-time')!).div(note.source.divisions);
    if (duration.compare(0) < 0) fail('Grace playback timing must be nonnegative.');
    const key = note.start.toFraction(), existing = result.get(key);
    if (existing && !existing.duration.equals(duration)) fail('Simultaneous grace groups request conflicting make-time durations.');
    if (!existing) result.set(key, { at: note.start, duration });
  }
  return [...result.values()].sort((a, b) => a.at.compare(b.at));
}
/** Resolve borrowing and grace durations before applying the shared make-time clock. */
export function prepareGraceTiming(notes: GraceTimingNote[], signal?: AbortSignal, clockNotes: readonly GraceGroupNote[] = notes) {
  const insertions = makeTimeInsertions(clockNotes, signal), made = new Map<GraceTimingNote, Fraction>();
  for (const lane of graceTimingLanes(notes)) {
    const starts = new Map<string, GraceTimingNote[]>(), ends = new Map<string, GraceTimingNote[]>();
    for (const note of lane) if (!note.source.view.grace) for (const [map, at] of [[starts, note.start], [ends, note.end]] as const) {
      const key = at.toFraction(), values = map.get(key) ?? []; values.push(note); map.set(key, values);
    }
    for (const group of groupsInLane(lane,signal)) {
      const at = group[0]!.start;
      const following = starts.get(at.toFraction()) ?? [];
      const previous = ends.get(at.toFraction()) ?? [];
      const { make, before, after } = graceGroupTiming(group);
      const mainDuration = (values: GraceTimingNote[]): Fraction => {
        if (!values.length) fail('Grace playback has no adjacent note from which to borrow time.');
        return values.reduce((minimum, value) => value.end.sub(value.start).compare(minimum) < 0 ? value.end.sub(value.start) : minimum, values[0]!.end.sub(values[0]!.start));
      };
      const previousTime = before ? mainDuration(previous).mul(before) : new Fraction(0);
      let followingTime = after ? mainDuration(following).mul(after) : new Fraction(0);
      if (!make && !before && !after) {
        followingTime = mainDuration(following).div(8);
        if (followingTime.compare(new Fraction(1, 2)) > 0) followingTime = new Fraction(1, 2);
      }
      const total = make ?? previousTime.add(followingTime);
      if (total.compare(0) <= 0) fail('Grace playback requires positive time.');
      for (const note of previous) if (before) note.end = note.end.sub(previousTime);
      for (const note of following) if (!make) note.start = note.start.add(followingTime);
      for (const note of [...previous, ...following]) if (note.end.compare(note.start) <= 0) fail('Grace borrowing leaves an adjacent note without positive duration.');
      const segments: GraceTimingNote[][] = [];
      for (const note of group) {
        if (segments.at(-1)?.[0]!.source.chordLeaderId === note.source.chordLeaderId) segments.at(-1)!.push(note);
        else segments.push([note]);
      }
      const weights = segments.map(segment => {
        const element = segment[0]!.source.element;
        return durationBeats({ value: (childText(element, 'type') ?? 'eighth') as NoteValue, dots: childElements(element, 'dot').length });
      });
      const weight = weights.reduce((sum, value) => sum.add(value), new Fraction(0));
      let cursor = at.sub(previousTime);
      for (let index = 0; index < segments.length; index++) {
        const length = total.mul(weights[index]!).div(weight);
        for (const note of segments[index]!) { note.start = cursor; note.end = cursor.add(length); if (make) made.set(note, at); }
        cursor = cursor.add(length);
      }
    }
  }
  return { insertions, made };
}

/** Grace timing works in score beats before one shared make-time transformation. */
export function applyGraceTiming(notes: GraceTimingNote[], signal?: AbortSignal, clockNotes?: readonly GraceGroupNote[]): (at: Fraction, endpoint?: boolean) => Fraction {
  const { insertions, made } = prepareGraceTiming(notes, signal, clockNotes);
  const map = makeTimeClock(insertions);
  for (const note of notes) {
    if (made.has(note)) {
      // Made-time notes occupy the inserted interval and exclude its own shift.
      const at = made.get(note)!, shift = map(at, true).sub(at);
      note.start = note.start.add(shift); note.end = note.end.add(shift);
    } else { note.start = map(note.start); note.end = map(note.end, true); }
  }
  return map;
}

export function makeTimeClock(insertions: readonly Insertion[]) {
  const shifts: Fraction[] = [new Fraction(0)];
  for (const insertion of insertions) shifts.push(shifts.at(-1)!.add(insertion.duration));
  const shiftAt = (at: Fraction, endpoint = false): Fraction => {
    let low = 0, high = insertions.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2), compare = insertions[middle]!.at.compare(at);
      if (compare < 0 || !endpoint && compare === 0) low = middle + 1; else high = middle;
    }
    return shifts[low]!;
  };
  return (at: Fraction, endpoint = false): Fraction => at.add(shiftAt(at, endpoint));
}
