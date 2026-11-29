import Fraction from 'fraction.js';
import { ScoreError } from './types.js';
import { MAX_STANDARD_MIDI_EVENTS } from '../attachments/midi-limits.js';
import { child } from './xml.js';
import { playbackPasses } from './global-controls.js';
import type { IndexedScoreNote,indexMusicXml } from './index.js';
import type { MeasureTimeline } from './measure-timeline.js';
import { comparePlaybackPoints, playbackContains, type PlaybackPoint, type PlaybackVisit, type PlaybackItinerary } from './playback-traversal.js';

export interface PlaybackRun {
  start: Fraction; end: Fraction; cursor: Fraction; firstInterval: number; lastInterval: number;
  from: PlaybackPoint; to: PlaybackPoint; visits: PlaybackVisit[];
}

/** At a navigation entry a held note uses the instrument state at its first played beat. */
export function notePositionInRun(clock: MeasureTimeline, note: IndexedScoreNote, run: PlaybackRun) {
  const measure = clock.measureMap.get(JSON.stringify([note.view.partId,note.view.measureIndex]))!;
  const at = clock.at(measure,new Fraction(note.view.at)), intervalIndex = clock.intervalAt(measure,at)!;
  return at.compare(run.start) < 0 || at.equals(run.start) && intervalIndex < run.firstInterval
    ? { at: run.start, intervalIndex: run.firstInterval } : { at, intervalIndex };
}
export function playbackContext(run: PlaybackRun, point: PlaybackPoint) {
  let low = 0, high = run.visits.length;
  while (low < high) { const middle = (low + high) >>> 1; if (comparePlaybackPoints(run.visits[middle]!.from, point) <= 0) low = middle + 1; else high = middle; }
  return run.visits[Math.max(0, low - 1)]!.context;
}
/** A natural endpoint retains only the tail of the final source segment actually visited. */
export function playbackHasTail(itinerary: PlaybackItinerary, run: PlaybackRun): boolean {
  return itinerary.terminal.reason === 'end' && run.visits.at(-1)!.exit === 'end' && comparePlaybackPoints(run.to, itinerary.terminal.point) === 0;
}
/** Only an executed transfer breaks a physically continuous sustained event. */
export function playbackRuns(itinerary: PlaybackItinerary) {
  const runs: PlaybackRun[] = [];
  for (const visit of itinerary.visits) {
    const last = runs.at(-1);
    if (last && last.visits.at(-1)!.exit === 'next' && comparePlaybackPoints(last.to, visit.from) === 0) {
      last.to = visit.to; last.end = visit.to.at; last.lastInterval = visit.to.intervalIndex; last.visits.push(visit);
    } else runs.push({ start: visit.from.at, end: visit.to.at, cursor: visit.cursor, firstInterval: visit.from.intervalIndex, lastInterval: visit.to.intervalIndex, from: visit.from, to: visit.to, visits: [visit] });
  }
  return runs;
}
export function restoredPlaybackMaps<T extends { at: Fraction; key: string; pass?: number[] | undefined; intervalIndex?: number; part: string; measure: number; element?: import('@xmldom/xmldom').Element }>(maps: readonly T[], run: PlaybackRun, itinerary: PlaybackItinerary, clock: MeasureTimeline): T[] {
  const restored = new Map<string, { point: PlaybackPoint; values: T[] }>();
  for (const map of maps) {
    const measure = clock.measureMap.get(JSON.stringify([map.part, map.measure]))!, point = itinerary.point(measure, map.at, map.element);
    if (comparePlaybackPoints(point, run.from) >= 0 || !itinerary.applies(map.pass, point, playbackContext(run, point))) continue;
    const prior = restored.get(map.key), later = prior ? point.at.compare(prior.point.at) || point.phase - prior.point.phase : 1;
    if (later > 0) restored.set(map.key, { point, values: [map] }); else if (later === 0) prior!.values.push(map);
  }
  return [...restored.values()].flatMap(value => value.values);
}
export function notePlaybackPasses(note: IndexedScoreNote, selectedParts?: ReadonlySet<string>) {
  const condition = note.element.getAttribute('time-only');
  if (condition === null) return undefined;
  const strict = !selectedParts || selectedParts.has(note.view.partId) || !!child(note.element, 'grace')?.hasAttribute('make-time');
  return playbackPasses(condition, strict);
}

/** Each source event keeps an ordinal independent of its written tie fragments. */
export function playbackNoteOccurrences(index: ReturnType<typeof indexMusicXml>, clock: MeasureTimeline, itinerary: PlaybackItinerary, notes:readonly IndexedScoreNote[]=[...index.notes.values()], selectedParts?: ReadonlySet<string>) {
  const ordinals = new Map<string, number>(); let count = 0;
  return playbackRuns(itinerary).flatMap((run, runIndex) => notes.flatMap(source => {
    const measure = clock.measureMap.get(JSON.stringify([source.view.partId, source.view.measureIndex]))!;
    const at = clock.at(measure, new Fraction(source.view.at)), end = at.add(source.view.duration), point = itinerary.point(measure, at, source.element);
    const context = playbackContext(run, point), pass = itinerary.pass(point, context);
    if (!itinerary.applies(notePlaybackPasses(source, selectedParts), point, context)) return [];
    if (source.view.grace ? !playbackContains(run, point) : end.compare(run.start) <= 0 || at.compare(run.end) >= 0) return [];
    if (++count > MAX_STANDARD_MIDI_EVENTS) throw new ScoreError('unsupported-musicxml', 'Expanded score exceeds the MIDI event processing budget.');
    const ordinal = ordinals.get(source.view.id) ?? 0; ordinals.set(source.view.id, ordinal + 1);
    return [{ source, start: run.cursor.add((at.compare(run.start) < 0 ? run.start : at).sub(run.start)), end: run.cursor.add((end.compare(run.end) > 0 ? run.end : end).sub(run.start)), part: source.view.partId, pass, ordinal, runIndex }];
  }));
}

/** Combine visit clipping, grace timing and authored offsets in the coordinates used by bound recordings. */
export function offsetPlaybackNote(note: {start: Fraction; end: Fraction}, timing: {start: Fraction; end: Fraction; attack: Fraction; release: Fraction},
  mapTime:(at:Fraction,endpoint?:boolean)=>Fraction) {
  const start=note.start.add(timing.attack), end=note.end.add(timing.release);
  return {start,end,startOffset:start.sub(mapTime(timing.start)),endOffset:end.sub(mapTime(timing.end,true))};
}

/** Source offsets and ties at entry/exit are clipped to the performed run. */
export function occurrenceEdges(source:IndexedScoreNote,start:Fraction,run:PlaybackRun,runIndex:number,final:boolean, strict = true) {
  const end=start.add(source.view.duration);
  function offset(name: 'attack' | 'release') {
    const raw = source.element.getAttribute(name);
    if (raw === null) return new Fraction(0);
    let amount: Fraction;
    try { amount = new Fraction(raw); }
    catch (error) {
      if (!(error instanceof Error) || error.constructor !== Error) throw error;
      if (strict) throw new ScoreError('unsupported-musicxml', error.message);
      return new Fraction(0);
    }
    return amount.div(source.divisions);
  }
  const attack = offset('attack'), release = offset('release');
  const shiftedStart=start.add(attack), shiftedEnd=end.add(release);
  return {
    ...(runIndex>0 && start.compare(run.start)<=0 ? {tieStop:false as const}:{}),
    ...(!final && end.compare(run.end)>=0 ? {tieStart:false as const}:{}),
    attack:runIndex>0 && shiftedStart.compare(run.start)<0 ? (start.compare(run.start)<0?new Fraction(0):run.start.sub(start)) :
      start.compare(run.start)<0 ? (shiftedStart.compare(run.start)>0?shiftedStart.sub(run.start):new Fraction(0)):attack,
    release:!final && end.compare(run.end)>=0 ? (shiftedEnd.compare(run.end)<0?shiftedEnd.sub(run.end):new Fraction(0)) :
      !final && shiftedEnd.compare(run.end)>0 ? run.end.sub(end):release,
  };
}
