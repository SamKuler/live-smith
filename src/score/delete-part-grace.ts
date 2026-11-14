import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import { uiMessage } from '../i18n/ui-message.js';
import { performancePosition } from './annotation-time.js';
import type { indexMusicXml, IndexedScoreMeasure } from './index.js';
import { playbackMeasures } from './midi-export-repeat.js';
import { globalControlsAt, playbackPasses } from './global-controls.js';
import { measureTimeline } from './measure-timeline.js';
import { playbackClock } from './playback-clock.js';
import { localPlaybackControlSpecs } from './playback-control-specs.js';
import { makeTimeInsertions, prepareGraceTiming, type GraceTimingNote } from './midi-export-grace.js';
import { child } from './xml.js';
import { ScoreError } from './types.js';

/** Check shared insertions against surviving playback and the complete score clock. */
export function assertRetainedGraceTime(index: ReturnType<typeof indexMusicXml>, partId: string, excluded: ReadonlySet<string>, playedParts: ReadonlySet<string> | undefined): void {
  const notes = [...index.notes.values()].filter(note => !excluded.has(note.view.id) && (!playedParts || playedParts.has(note.view.partId)));
  if (!notes.some(note => note.view.partId === partId && child(note.element, 'grace')?.hasAttribute('make-time'))) return;
  const { spans, measureMap } = measureTimeline(index), itinerary = playbackMeasures(index.measures, spans.length);
  const notesByMeasure = new Map<number, typeof notes>();
  for (const note of notes) { const group = notesByMeasure.get(note.view.measureIndex) ?? []; group.push(note); notesByMeasure.set(note.view.measureIndex, group); }
  const measuresByNumber = new Map<number, IndexedScoreMeasure[]>();
  for (const measure of index.measures) { const group = measuresByNumber.get(measure.measureIndex) ?? []; group.push(measure); measuresByNumber.set(measure.measureIndex, group); }
  const played: GraceTimingNote[] = [];
  let end = new Fraction(0);
  for (const occurrence of playbackClock(itinerary, spans)) {
    for (const note of notesByMeasure.get(occurrence.index) ?? []) {
      const only = playbackPasses(note.element.getAttribute('time-only'));
      if (only && !only.includes(occurrence.pass)) continue;
      const measure = measureMap.get(JSON.stringify([note.view.partId, occurrence.index]))!;
      const at = occurrence.cursor.add(new Fraction(note.view.at).sub(measure.start));
      played.push({ source: note, start: at, end: at.add(note.view.duration), part: note.view.partId });
    }
    end = occurrence.cursor.add(spans[occurrence.index]!);
  }
  const insertions = makeTimeInsertions(played), retained = makeTimeInsertions(played.filter(note => note.part !== partId));
  const missing = insertions.filter(value => value.duration.compare(0) > 0 && !retained.some(other => other.at.equals(value.at) && other.duration.equals(value.duration)));
  const conflict = (at: Fraction): never => {
    const origin = played.find(note => note.part === partId && note.start.equals(at) && child(note.source.element, 'grace')?.hasAttribute('make-time'))!;
    throw new ScoreError('invalid-edit', uiMessage('The grace timing in part {part}, measure {measure} changes the score playback timeline and needs an independent time edit.', { part: partId, measure: origin.source.view.measureIndex + 1 }));
  };
  for (const value of missing) if (end.compare(value.at) > 0) conflict(value.at);
  if (!missing.length) return;
  const laneKey = (note: GraceTimingNote) => JSON.stringify([note.part, note.source.view.voice, note.source.view.staff]);
  const affectedLanes = new Set(played.filter(note => note.part !== partId && note.source.view.grace && missing.some(value => value.at.equals(note.start))).map(laneKey));
  const surviving = played.filter(note => note.part !== partId && affectedLanes.has(laneKey(note)));
  const { made } = prepareGraceTiming(surviving);
  for (const value of missing) for (const note of surviving) {
    if (note.source.view.kind === 'rest' || child(note.source.element, 'cue')) continue;
    const madeAt = made.get(note);
    if (madeAt ? madeAt.compare(value.at) > 0 : note.start.compare(value.at) >= 0 || note.end.compare(value.at) > 0) conflict(value.at);
  }
  // Controls can have sound offsets beyond the last measure and therefore beyond the final clock.
  for (const occurrence of playbackClock(itinerary, spans)) for (const measure of measuresByNumber.get(occurrence.index) ?? []) for (const entry of measure.entries) {
    if (entry.node.nodeType !== 1) continue;
    const element = entry.node as Element;
    if (element.namespaceURI !== measure.element.namespaceURI || !['direction', 'sound'].includes(element.localName!)) continue;
    const direction = element.localName === 'direction' ? element : undefined, sound = direction ? child(direction, 'sound') : element;
    const at = occurrence.cursor.add(performancePosition(sound ?? element, measure.start.add(entry.before), entry.divisions, direction).sub(measure.start));
    const affected = missing.find(value => at.compare(value.at) > 0);
    if (!affected) continue;
    const global = globalControlsAt(measure, entry);
    if (global.some(value => !value.pass || value.pass.includes(occurrence.pass))) conflict(affected.at);
    if (measure.partId === partId || playedParts && !playedParts.has(measure.partId)) continue;
    const local = localPlaybackControlSpecs(direction, sound);
    if (!local.pedals.length && !local.instruments.length) continue;
    const passes = playbackPasses(sound?.getAttribute('time-only') ?? null);
    if (!passes || passes.includes(occurrence.pass)) conflict(affected.at);
  }
}
