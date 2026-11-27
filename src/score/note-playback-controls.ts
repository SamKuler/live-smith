import { finishPlayback } from './finish-playback.js';
import { instrument } from './playback-instruments.js';
import { sourceTimelineSteps } from './midi-export-state.js';
import { notePositionInRun, playbackContext, type PlaybackRun } from './playback-clock.js';
import type { PlaybackItinerary } from './playback-traversal.js';
import type { Element } from '@xmldom/xmldom';
import type { IndexedScoreMeasure, IndexedScoreNote } from './index.js';
import { playbackDynamics } from './playback-note.js';
import { playbackPasses } from './global-controls.js';
import { soundingPlaybackPoints } from './playback-control-specs.js';
import { childText } from './xml.js';
import type { Instrument, SourceEvent } from './midi-export.js';
import { measureKey, type MeasureTimeline } from './measure-timeline.js';

/** Instrument and dynamic changes in source time, shared by notation entry and tie playback validation. */
export function notePlaybackControls(measures: readonly IndexedScoreMeasure[], clock: MeasureTimeline, options: { part?: string; dynamics?: true } = {}): SourceEvent[] {
  const changes: SourceEvent[] = [];
  for (const measure of measures) {
    const part = measure.partId;
    if (options.part !== undefined && part !== options.part) continue;
    for (const entry of measure.entries) {
      for (const {sound, direction, specs, at:local, pass} of soundingPlaybackPoints(measure,entry,clock)) {
        if (!sound || !options.dynamics && !specs.instruments.length) continue;
        const element = direction ?? sound, at = clock.at(measure,local);
        const common = {element, part, measure:measure.measureIndex, at,
          intervalIndex:clock.intervalAt(measure,at) ?? (at.compare(0)<0 ? -1 : clock.intervals.length),
          pass:playbackPasses(pass)};
        const dynamics = sound.getAttribute('dynamics');
        if (options.dynamics && dynamics !== null) {
          const staff = direction && childText(direction,'staff');
          changes.push({...common,key:'dynamics',dynamics:playbackDynamics(dynamics),...(staff ? {staff:Number(staff)} : {})});
        }
        for (const patch of specs.instruments) changes.push({...common,key:'instrument',instrumentPatch:patch});
      }
    }
  }
  return changes.sort((a,b) => a.at.compare(b.at) || a.intervalIndex! - b.intervalIndex!);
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
  notes: IndexedScoreNote[], controls: SourceEvent[], instruments: Instrument[]) {
  const point = (event: SourceEvent) => path.point(clock.measureMap.get(measureKey(event.part,event.measure))!,event.at,event.element);
  return finishPlayback(sourceTimelineSteps(controls,notes,instruments,event => {
    const at = point(event);
    return path.applies(event.pass,at,playbackContext(run,at));
  },instrument,() => [],note => notePositionInRun(clock,note,run),point)).notes;
}
