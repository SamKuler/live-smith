import Fraction from 'fraction.js';
import {ScoreError,type ScorePerformanceGroup} from './types.js';
import { finishPlayback } from './finish-playback.js';
import { instrument, routedInstrument,declaredInstrumentChannels,boundPartChannels,partInstruments } from './playback-instruments.js';
import { sourceTimelineSteps,type SourceNoteState } from './midi-export-state.js';
import { notePositionInRun, playbackContext, type PlaybackRun, type playbackNoteOccurrences } from './playback-clock.js';
import type { PlaybackItinerary } from './playback-traversal.js';
import type { Element } from '@xmldom/xmldom';
import type { IndexedScoreMeasure, IndexedScoreNote,indexMusicXml } from './index.js';
import { playbackDynamics } from './playback-note.js';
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
