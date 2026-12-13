import Fraction from 'fraction.js';
import { child, childElements, childText } from './xml.js';
import { durationBeats } from './rhythm-time.js';
import { ScoreError, type NoteValue } from './types.js';
import type { ResolvedPlaybackNote } from './playback-note.js';
import type { IndexedScoreNote } from './index.js';
import { throwIfAborted } from '../runtime/cancellation.js';

export interface GraceTimingNote {
  source: IndexedScoreNote; start: Fraction; end: Fraction; part: string;
}
export interface PlayedNote extends GraceTimingNote, ResolvedPlaybackNote {
  /** A local timing failure follows its receiver during recording checks without emitting invalid endpoints. */
  timingIssue?: {at: Fraction; issue: ScoreError};
  logicalId: string;
  /** Native note whose release expression produced the performed endpoint. */
  releaseNoteId?: string;
  /** Complete source segments applicable to this occurrence, including those outside a clipped run. */
  sourceNoteIds: ReadonlySet<string>;
  /** Every sounding tie boundary has one complete source connection. */
  sourceComplete: boolean;
  /** Number of written attacks and continuations included in this played sound. */
  performedMembers?: number;
  cropped?: true;
  sourceAt: Fraction;
  traversal?: number; intervalIndex?:number; endIntervalIndex?:number; tieStart?: boolean; tieStop?: boolean;
  pass: number;
}
const unsupportedGrace = (message: string) => new ScoreError('unsupported-musicxml', message);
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
  const timing = readGraceGroupTiming(group);
  if ('diagnostic' in timing) throw timing.diagnostic;
  return timing;
}
function readGraceDuration(raw: string) {
  try { return new Fraction(raw); }
  catch (error) {
    if (!(error instanceof Error) || error.constructor !== Error) throw error;
    throw unsupportedGrace(error.message);
  }
}
type GraceDiagnostic = {diagnostic: ScoreError};
type GraceDeclarations = {make: Fraction | undefined; before: Fraction | undefined; after: Fraction | undefined};
function readGraceGroupTiming(group: readonly Pick<GraceTimingNote, 'source'>[]): GraceDeclarations | GraceDiagnostic {
  const attribute = (name: string): {value: Fraction | undefined} | GraceDiagnostic => {
    const values: Fraction[] = [];
    for (const note of group) {
      const grace = child(note.source.element, 'grace')!;
      if (!grace.hasAttribute(name)) continue;
      const raw = grace.getAttribute(name)!;
      let value: Fraction;
      try { value = readGraceDuration(raw); }
      catch (error) {
        if (!(error instanceof ScoreError)) throw error;
        return {diagnostic: error};
      }
      values.push(value.div(name === 'make-time' ? note.source.divisions : 100));
    }
    const head = values[0];
    if (head && values.some(value => !value.equals(head))) return {diagnostic: unsupportedGrace('A grace group contains conflicting playback timing values.')};
    if (head && head.compare(0) < 0) return {diagnostic: unsupportedGrace('Grace playback timing must be nonnegative.')};
    return {value: head};
  };
  const make = attribute('make-time');
  if ('diagnostic' in make) return make;
  const before = attribute('steal-time-previous');
  if ('diagnostic' in before) return before;
  const after = attribute('steal-time-following');
  if ('diagnostic' in after) return after;
  if (make.value && (before.value || after.value)) return {diagnostic: unsupportedGrace('A grace group combines make-time and stolen-time playback.')};
  return {make: make.value, before: before.value, after: after.value};
}
/** Shared make-time insertions for the actual played note occurrences. */
export function makeTimeInsertions(notes: readonly Pick<GraceTimingNote, 'source' | 'start' | 'part'>[], signal?: AbortSignal): Insertion[] {
  const result = new Map<string, Insertion>();
  for (const note of notes) {
    throwIfAborted(signal);
    if (!note.source.view.grace || note.source.view.cue) continue;
    const grace = child(note.source.element, 'grace')!;
    if (!grace.hasAttribute('make-time')) continue;
    const duration = readGraceDuration(grace.getAttribute('make-time')!).div(note.source.divisions);
    if (duration.compare(0) < 0) throw unsupportedGrace('Grace playback timing must be nonnegative.');
    const key = note.start.toFraction(), existing = result.get(key);
    if (existing && !existing.duration.equals(duration)) throw unsupportedGrace('Simultaneous grace groups request conflicting make-time durations.');
    if (!existing) result.set(key, { at: note.start, duration });
  }
  return [...result.values()].sort((a, b) => a.at.compare(b.at));
}
interface GracePlan {
  make: Fraction | undefined;
  previousTime: Fraction;
  followingTime: Fraction;
  segments: {notes: GraceTimingNote[]; start: Fraction; end: Fraction}[];
}
export function graceDonorDuration(notes: readonly Pick<GraceTimingNote, 'start' | 'end'>[]) {
  return notes.reduce((minimum, note) => {
    const duration = note.end.sub(note.start);
    return duration.compare(minimum) < 0 ? duration : minimum;
  }, notes[0]!.end.sub(notes[0]!.start));
}

function planGraceTiming(group: readonly GraceTimingNote[], previous: readonly GraceTimingNote[],
  following: readonly GraceTimingNote[]): GracePlan | (GraceDiagnostic & Pick<GraceTimingRelation,'previous'|'following'>) {
  const timing = readGraceGroupTiming(group);
  if ('diagnostic' in timing) return {...timing,previous,following};
  const {make, before, after} = timing;
  const fail=(diagnostic:ScoreError)=>({diagnostic,previous:before?previous:[],following:after || (!make && !before)?following:[]});
  if ((before && !previous.length) || (!following.length && (after || (!make && !before))))
    return fail(unsupportedGrace('Grace playback has no adjacent note from which to borrow time.'));
  const previousTime = before ? graceDonorDuration(previous).mul(before) : new Fraction(0);
  let followingTime = after ? graceDonorDuration(following).mul(after) : new Fraction(0);
  if (!make && !before && !after) {
    followingTime = graceDonorDuration(following).div(8);
    if (followingTime.compare(new Fraction(1, 2)) > 0) followingTime = new Fraction(1, 2);
  }
  const total = make ?? previousTime.add(followingTime);
  if (total.compare(0) <= 0) return fail(unsupportedGrace('Grace playback requires positive time.'));
  if (previous.some(note => note.end.sub(previousTime).compare(note.start) <= 0) ||
      following.some(note => note.end.compare(note.start.add(followingTime)) <= 0))
    return fail(unsupportedGrace('Grace borrowing leaves an adjacent note without positive duration.'));
  const weighted: {notes: GraceTimingNote[]; weight: Fraction}[] = [];
  for (const note of group) {
    const last = weighted.at(-1);
    if (last?.notes[0]!.source.chordLeaderId === note.source.chordLeaderId) {
      last.notes.push(note);
      continue;
    }
    const element = note.source.element;
    const value = (childText(element, 'type') ?? 'eighth') as NoteValue;
    const dots = childElements(element, 'dot').length;
    let weight: Fraction;
    try { weight = durationBeats({value, dots}); }
    catch (diagnostic) {
      if (!(diagnostic instanceof ScoreError) || diagnostic.code !== 'invalid-edit') throw diagnostic;
      return fail(diagnostic);
    }
    weighted.push({notes: [note], weight});
  }
  const totalWeight = weighted.reduce((sum, segment) => sum.add(segment.weight), new Fraction(0));
  let cursor = group[0]!.start.sub(previousTime);
  const segments = weighted.map(({notes, weight}) => {
    const start = cursor;
    cursor = start.add(total.mul(weight).div(totalWeight));
    return {notes, start, end: cursor};
  });
  return {make, previousTime, followingTime, segments};
}

export interface GraceTimingRelation {
  group: readonly GraceTimingNote[];
  previous: readonly GraceTimingNote[];
  following: readonly GraceTimingNote[];
  previousTime: Fraction;
  followingTime: Fraction;
}

export type GraceTimingObservation = GraceTimingRelation | (Pick<GraceTimingRelation,'group'|'previous'|'following'> & GraceDiagnostic);

/** Resolve borrowing and grace durations before applying the shared make-time clock. */
export function prepareGraceTiming(notes: GraceTimingNote[], signal?: AbortSignal, clockNotes: readonly GraceGroupNote[] = notes,
  selectedParts?: ReadonlySet<string>, observe?: (relation:GraceTimingObservation)=>void) {
  const insertions = makeTimeInsertions(clockNotes, signal), made = new Map<GraceTimingNote, Fraction>();
  const omitted = new Set<GraceTimingNote>();
  for (const lane of graceTimingLanes(notes)) {
    const starts = new Map<string, GraceTimingNote[]>(), ends = new Map<string, GraceTimingNote[]>();
    for (const note of lane) if (!note.source.view.grace) for (const [map, at] of [[starts, note.start], [ends, note.end]] as const) {
      const key = at.toFraction(), values = map.get(key) ?? []; values.push(note); map.set(key, values);
    }
    for (const group of groupsInLane(lane,signal)) {
      const at = group[0]!.start;
      const following = starts.get(at.toFraction()) ?? [];
      const previous = ends.get(at.toFraction()) ?? [];
      const plan = planGraceTiming(group, previous, following);
      if ('diagnostic' in plan) {
        observe?.({group,...plan});
        const shared = group.some(note => child(note.source.element, 'grace')!.hasAttribute('make-time'));
        if (!selectedParts || selectedParts.has(group[0]!.part) || shared) throw plan.diagnostic;
        for (const note of group) omitted.add(note);
        continue;
      }
      const {make, previousTime, followingTime, segments} = plan;
      observe?.({group, previous:previousTime.compare(0)>0?previous:[], following:followingTime.compare(0)>0?following:[], previousTime, followingTime});
      for (const note of previous) note.end = note.end.sub(previousTime);
      for (const note of following) if (!make) note.start = note.start.add(followingTime);
      for (const {notes, start, end} of segments) for (const note of notes) {
        note.start = start;
        note.end = end;
        if (make) made.set(note, at);
      }
    }
  }
  return { insertions, made, omitted };
}

/** Grace timing works in score beats before one shared make-time transformation. */
export function applyGraceTiming(notes: GraceTimingNote[], signal?: AbortSignal, clockNotes?: readonly GraceGroupNote[],
  selectedParts?: ReadonlySet<string>, observe?: (relation:GraceTimingObservation)=>void) {
  const { insertions, made, omitted } = prepareGraceTiming(notes, signal, clockNotes, selectedParts, observe);
  const map = makeTimeClock(insertions);
  for (const note of notes) {
    if (omitted.has(note)) continue;
    if (made.has(note)) {
      // Made-time notes occupy the inserted interval and exclude its own shift.
      const at = made.get(note)!, shift = map(at, true).sub(at);
      note.start = note.start.add(shift); note.end = note.end.add(shift);
    } else { note.start = map(note.start); note.end = map(note.end, true); }
  }
  return {mapTime: map, omitted};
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
  function mapTime(at: Fraction, endpoint = false): Fraction { return at.add(shiftAt(at, endpoint)); }
  // A performed point inside inserted time belongs to the insertion's single written beat.
  mapTime.inverse = (time: Fraction): Fraction => {
    let low = 0, high = insertions.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (insertions[middle]!.at.add(shifts[middle + 1]!).compare(time) <= 0) low = middle + 1;
      else high = middle;
    }
    const beat = time.sub(shifts[low]!);
    const next = insertions[low];
    return next && beat.compare(next.at) > 0 ? next.at : beat;
  };
  return mapTime;
}
