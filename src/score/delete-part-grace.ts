import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import { uiMessage } from '../i18n/ui-message.js';
import type { indexMusicXml } from './index.js';
import { playbackContains, playbackItinerary } from './playback-itinerary.js';
import { globalControlsAt, playbackPasses } from './global-controls.js';
import { measureTimeline } from './measure-timeline.js';
import { playbackContext, playbackHasTail, playbackRuns, playbackNoteOccurrences } from './playback-clock.js';
import { alternateControlStaff, localPlaybackPoints } from './playback-control-specs.js';
import { makeTimeInsertions, prepareGraceTiming, type GraceTimingNote } from './midi-export-grace.js';
import { child } from './xml.js';
import { ScoreError } from './types.js';

/** Check shared insertions against surviving playback and the complete score clock. */
export function assertRetainedGraceTime(index: ReturnType<typeof indexMusicXml>, partId: string, excluded: ReadonlySet<string>, playedParts: ReadonlySet<string> | undefined, staff?: number): void {
  const notes = [...index.notes.values()].filter(note => !note.alternate && !excluded.has(note.view.id) && (!playedParts || playedParts.has(note.view.partId)));
  const removed = (note: typeof notes[number]) => note.view.partId === partId && (staff === undefined || note.view.staff === staff);
  if (!notes.some(note => removed(note) && !note.view.cue && child(note.element, 'grace')?.hasAttribute('make-time'))) return;
  const clock=measureTimeline(index),itinerary=playbackItinerary(clock);
  const played=playbackNoteOccurrences(index,clock,itinerary,notes);
  const runs=playbackRuns(itinerary);
  const end=itinerary.terminal.cursor;
  const insertions = makeTimeInsertions(played), retained = makeTimeInsertions(played.filter(note => !removed(note.source)));
  const missing = insertions.filter(value => value.duration.compare(0) > 0 && !retained.some(other => other.at.equals(value.at) && other.duration.equals(value.duration)));
  const conflict = (at: Fraction): never => {
    const origin = played.find(note => removed(note.source) && !note.source.view.cue && note.start.equals(at) && child(note.source.element, 'grace')?.hasAttribute('make-time'))!;
    throw new ScoreError('invalid-edit', uiMessage('The grace timing in part {part}, measure {measure} changes the score playback timeline and needs an independent time edit.', { part: partId, measure: origin.source.view.measureIndex + 1 }));
  };
  for (const value of missing) if (end.compare(value.at) > 0) conflict(value.at);
  if (!missing.length) return;
  const laneKey = (note: GraceTimingNote) => JSON.stringify([note.part, note.source.view.voice, note.source.view.staff]);
  const affectedLanes = new Set(played.filter(note => !removed(note.source) && note.source.view.grace && !note.source.view.cue && missing.some(value => value.at.equals(note.start))).map(laneKey));
  const surviving = played.filter(note => !removed(note.source) && affectedLanes.has(laneKey(note)));
  const { made } = prepareGraceTiming(surviving);
  for (const value of missing) for (const note of surviving) {
    if (note.source.view.kind === 'rest' || note.source.view.cue) continue;
    const madeAt = made.get(note);
    if (madeAt ? madeAt.compare(value.at) > 0 : note.start.compare(value.at) >= 0 || note.end.compare(value.at) > 0) conflict(value.at);
  }
  // Controls can have sound offsets beyond the last measure and therefore beyond the final clock.
  for (const occurrence of runs) for (const measure of index.measures) for (const entry of measure.entries) {
    if (entry.node.nodeType !== 1) continue;
    const element = entry.node as Element;
    if (element.namespaceURI !== measure.element.namespaceURI || !['direction', 'sound'].includes(element.localName!)) continue;
    const controls = globalControlsAt(measure, entry).map(control => ({at:clock.at(measure, control.at), pass:control.pass}));
    if ((measure.partId !== partId || staff !== undefined) && (!playedParts || playedParts.has(measure.partId))) {
      for (const control of localPlaybackPoints(element, clock.start(measure).add(entry.before), entry.divisions)) {
        if ((!control.specs.pedals.length && !control.specs.instruments.length) || alternateControlStaff(clock,measure,control.at,control.direction)) continue;
        controls.push({at:control.at, pass:playbackPasses(control.pass)});
      }
    }
    for (const {at:shared, pass} of controls) {
      const interval=clock.intervalAt(measure,shared);
      const point=itinerary.point(measure,shared,element),context=playbackContext(occurrence,point);
      if (interval===undefined ? !playbackHasTail(itinerary,occurrence)||shared.compare(occurrence.end)<0 : !playbackContains(occurrence,point)) continue;
      const at=occurrence.cursor.add(shared.sub(occurrence.start));
      const affected=missing.find(value => at.compare(value.at)>0);
      if (affected && itinerary.applies(pass,point,context)) conflict(affected.at);
    }
  }
}
