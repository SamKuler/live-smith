import Fraction from 'fraction.js';
import {ScoreError,type ScorePerformanceGroup} from './types.js';
import { finishPlayback } from './finish-playback.js';
import { instrument, routedInstrument,declaredInstrumentChannels,boundPartChannels,partInstruments } from './playback-instruments.js';
import { sourceStateCursor, sourceTimelineSteps,type SourceNoteState } from './midi-export-state.js';
import { notePositionInRun, playbackContext, playbackRuns, type PlaybackRun, type playbackNoteOccurrences } from './playback-clock.js';
import type { PlaybackItinerary } from './playback-traversal.js';
import type { Element } from '@xmldom/xmldom';
import type { IndexedScoreMeasure, IndexedScoreNote,indexMusicXml } from './index.js';
import { authoredAttackVelocity, playbackDynamics } from './playback-note.js';
import { playbackPasses } from './global-controls.js';
import { soundingPlaybackPoints } from './playback-control-specs.js';
import { child,childElements,childText } from './xml.js';
import type { Instrument, SourceEvent } from './midi-export.js';
import { measureKey, type MeasureTimeline } from './measure-timeline.js';

/** Instrument and dynamic changes in source time, shared by notation entry and tie playback validation. */
export function notePlaybackControls(measures: readonly IndexedScoreMeasure[], clock: MeasureTimeline, options: { part?: string; dynamics?: true; through?: Fraction; staves?:ReadonlySet<number> } = {}): SourceEvent[] {
  const changes: SourceEvent[] = [];
  for (const measure of measures) {
    const part = measure.partId;
    if (options.part !== undefined && part !== options.part) continue;
    for (const entry of measure.entries) {
      for (const {sound, direction, specs, at:local, pass} of soundingPlaybackPoints(measure,entry,clock)) {
        if (!sound || !options.dynamics && !specs.instruments.length) continue;
        const element = direction ?? sound, at = clock.at(measure,local);
        if (options.through && at.compare(options.through)>0) continue;
        const common = {element, part, measure:measure.measureIndex, at,
          intervalIndex:clock.intervalAt(measure,at) ?? (at.compare(0)<0 ? -1 : clock.intervals.length),
          pass:playbackPasses(pass)};
        const dynamics = sound.getAttribute('dynamics');
        if (options.dynamics && dynamics !== null) {
          const staff = direction && childText(direction,'staff');
          if (!staff || !options.staves || options.staves.has(Number(staff))) changes.push({...common,key:'dynamics',dynamics:playbackDynamics(dynamics),...(staff ? {staff:Number(staff)} : {})});
        }
        for (const patch of specs.instruments) changes.push({...common,key:'instrument',instrumentPatch:patch});
      }
    }
  }
  return changes.sort((a,b) => a.at.compare(b.at) || a.intervalIndex! - b.intervalIndex!);
}

/** Resolve only the instruments and staff dynamics that these occurrences actually read. */
export function scopedNoteStates(index:ReturnType<typeof indexMusicXml>,clock:MeasureTimeline,path:PlaybackItinerary,runs:PlaybackRun[],
  selected:ReturnType<typeof playbackNoteOccurrences>,groups:readonly ScorePerformanceGroup[]) {
  const byPart = new Map<string, typeof selected>(), states = new Map<typeof selected[number], SourceNoteState>();
  for (const visit of selected) {
    const visits = byPart.get(visit.part) ?? []; visits.push(visit); byPart.set(visit.part, visits);
  }
  const boundChannels = boundPartChannels(groups);
  for (const [part, visits] of byPart) {
    const declaration = visits[0]!.source.partDeclaration;
    const { channels } = declaredInstrumentChannels(declaration.parentNode as Element, boundChannels, false, new Set([part]));
    const through = visits.reduce((latest, visit) => {
      const attack = visit.start.sub(runs[visit.runIndex]!.cursor).add(runs[visit.runIndex]!.start);
      return attack.compare(latest) > 0 ? attack : latest;
    }, new Fraction(0));
    const definitions=childElements(declaration,'midi-instrument');
    const required=new Set(visits.map(({source})=>{
      const id=child(source.element,'instrument')?.getAttribute('id');
      if (id) return id;
      if (definitions.length>1) throw new ScoreError('invalid-edit','A part with multiple playback instruments requires explicit note instrument IDs.');
      return definitions[0]?.getAttribute('id')??part;
    }));
    const instruments=partInstruments(declaration,channels,routedInstrument,required);
    const controls=notePlaybackControls(index.measures,clock,{part,dynamics:true,through,staves:new Set(visits.map(v=>v.source.view.staff))})
      .filter(event=>!event.instrumentPatch || required.has(event.instrumentPatch.getAttribute('id')!));
    const byRun = new Map<number, typeof selected>();
    for (const visit of visits) {
      const entries = byRun.get(visit.runIndex) ?? []; entries.push(visit); byRun.set(visit.runIndex, entries);
    }
    for (const [runIndex, entries] of byRun) {
      const active = noteStatesInRun(clock, path, runs[runIndex]!, entries.map(v => v.source), controls, instruments,routedInstrument);
      for (const visit of entries) states.set(visit, active.get(visit.source.view.id)!);
    }
  }
  return states;
}

/** Read the attack velocity of actual visits before resolving any instrument or endpoint routing. */
export function recordedVisitVelocities(index: ReturnType<typeof indexMusicXml>, clock: MeasureTimeline,
  path: PlaybackItinerary, runs: PlaybackRun[], selected: ReturnType<typeof playbackNoteOccurrences>) {
  const byPart = new Map<string, typeof selected>();
  for (const visit of selected) {
    const visits = byPart.get(visit.part) ?? [];
    visits.push(visit);
    byPart.set(visit.part, visits);
  }
  const result: { note: IndexedScoreNote; traversal: number; velocity?: number }[] = [];
  for (const [part, visits] of byPart) {
    const positions = visits.map(({source, runIndex}) => ({
      source, runIndex, ...notePositionInRun(clock, source, runs[runIndex]!),
    })).sort((a,b) => a.runIndex - b.runIndex || a.at.compare(b.at) || a.intervalIndex - b.intervalIndex);
    const through = positions.reduce((latest, position) => position.at.compare(latest) > 0 ? position.at : latest, new Fraction(0));
    const controls = notePlaybackControls(index.measures, clock, { part, through, dynamics: true, staves: new Set(visits.map(v => v.source.view.staff)) })
      .filter(event => event.dynamics !== undefined);
    let activeRun = -1, cursor: ReturnType<typeof sourceStateCursor> | undefined;
    for (const position of positions) {
      const {source, runIndex} = position;
      if (runIndex !== activeRun) {
        const run = runs[runIndex]!;
        cursor = sourceStateCursor(controls, [], event => {
          const point = path.point(clock.measureMap.get(measureKey(event.part, event.measure))!, event.at, event.element);
          return path.applies(event.pass, point, playbackContext(run, point));
        }, routedInstrument);
        activeRun = runIndex;
      }
      finishPlayback(cursor!.advance(position));
      const dynamic = cursor!.dynamicForStaff(source.view.staff);
      const velocity = authoredAttackVelocity(source, dynamic.sequence >= 0 ? dynamic.value : undefined);
      result.push({ note: source, traversal: runIndex, ...(velocity === undefined ? {} : { velocity }) });
    }
  }
  return result;
}

/** Physical channel reservation uses every effective instrument change in the participating parts. */
export function instrumentPatchesByPart(events: readonly SourceEvent[]) {
  const changes = new Map<string,Element[]>();
  for (const event of events) if (event.instrumentPatch) {
    const patches = changes.get(event.part) ?? [];
    patches.push(event.instrumentPatch);
    changes.set(event.part,patches);
  }
  return changes;
}

/** Resolve the selected written notes at their played positions for one traversal. */
export function noteStatesInRun(clock: MeasureTimeline, path: PlaybackItinerary, run: PlaybackRun,
  notes: IndexedScoreNote[], controls: SourceEvent[], instruments: Instrument[], readInstrument=instrument) {
  const point = (event: SourceEvent) => path.point(clock.measureMap.get(measureKey(event.part,event.measure))!,event.at,event.element);
  return finishPlayback(sourceTimelineSteps(controls,notes,instruments,event => {
    const at = point(event);
    return path.applies(event.pass,at,playbackContext(run,at));
  },readInstrument,() => [],note => notePositionInRun(clock,note,run),point)).notes;
}

export function sourceTieContexts(index: ReturnType<typeof indexMusicXml>, clock: MeasureTimeline, path: PlaybackItinerary,
  notes: readonly IndexedScoreNote[], inheritedChannel: number | undefined) {
  const { partDeclaration, view: { partId } } = notes[0]!;
  const fallback = inheritedChannel === undefined ? undefined : new Map([[partId, inheritedChannel]]);
  const {channels} = declaredInstrumentChannels(partDeclaration.parentNode as Element, fallback, false, new Set([partId]));
  const instruments = partInstruments(partDeclaration, channels, routedInstrument);
  const changes = notePlaybackControls(index.measures, clock, { part: partId, dynamics: true, staves: new Set(notes.map(note => note.view.staff)) });
  const points = notes.map(note => {
    const measure = clock.measureMap.get(measureKey(partId, note.view.measureIndex))!;
    const start = clock.at(measure, new Fraction(note.view.at));
    return {note, start, end: start.add(note.view.duration), point: path.point(measure, start, note.element)};
  });
  const pointByNote = new Map(points.map(point => [point.note, point]));
  const runs = playbackRuns(path);
  if (notes.length * runs.length > 400000) throw new ScoreError('invalid-edit', 'Playback state resolution exceeds the 400000-step MIDI processing budget.');
  const visits = runs.map(run => ({
    states: noteStatesInRun(clock, path, run, [...notes], changes, instruments, routedInstrument),
    applies(note: IndexedScoreNote, value: string | null) {
      const {point} = pointByNote.get(note)!;
      return path.applies(playbackPasses(value), point, playbackContext(run, point));
    },
  }));
  return {pointByNote, visits};
}
