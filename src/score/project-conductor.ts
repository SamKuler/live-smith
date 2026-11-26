import { playbackFine } from './playback-fine.js';
import Fraction from 'fraction.js';
import { child, parseMusicXml } from './xml.js';
import { indexMusicXml } from './index.js';
import { measureTimeline } from './measure-timeline.js';
import { globalControlsAt } from './global-controls.js';
import { validatePlaybackMaps } from './midi-export-maps.js';
import { preparePlaybackMaps, type SourceEvent, type TimedEvent } from './midi-export.js';
import { makeTimeClock, makeTimeInsertions } from './midi-export-grace.js';
import { playbackContext, playbackHasTail, playbackNoteOccurrences, playbackRuns, restoredPlaybackMaps } from './playback-clock.js';
import { playbackContains } from './playback-itinerary.js';
import { authorMidiEvent, projectSourceTrack, type PlaybackEvent, type PlaybackTrack } from './source-playback.js';
import type { ScoreDocumentV2 } from './types.js';

/** Retained sources can contribute global maps even after their notes have been removed from the arrangement. */
export async function retainedConductorTracks(document: ScoreDocumentV2, type: 0x51 | 0x58, signal?: AbortSignal): Promise<{tracks: PlaybackTrack[]; end: Fraction}> {
  const index = indexMusicXml(parseMusicXml(document.xml)), local = measureTimeline(index), events: SourceEvent[] = [];
  for (const measure of index.measures) for (const entry of measure.entries) {
    if (type === 0x58 && (measure.partId !== index.view.parts[0]?.id || entry.node.nodeName !== 'attributes')) continue;
    for (const control of globalControlsAt(measure, entry, type === 0x58)) {
      if ((control.key === 'tempo') !== (type === 0x51)) continue;
      events.push({ ...control, at: local.at(measure, control.at) });
    }
  }
  const { clock, maps, itinerary } = await preparePlaybackMaps(document, index, events, true, signal), runs = playbackRuns(itinerary);
  const hasInsertions = [...index.notes.values()].some(note => !note.view.cue && child(note.element, 'grace')?.hasAttribute('make-time'));
  const mapTime = makeTimeClock(hasInsertions ? makeTimeInsertions(playbackNoteOccurrences(index, clock, itinerary), signal) : []);
  const authored: PlaybackEvent[] = [], xmlEvents: TimedEvent[] = [];
  for (const [traversal, run] of runs.entries()) {
    const present = maps.filter(map => {
      const measure = clock.measureMap.get(JSON.stringify([map.part, map.measure]))!, point = itinerary.point(measure, map.at, map.element);
      return itinerary.applies(map.pass, point, playbackContext(run, point)) &&
        (clock.intervalAt(measure, map.at) === undefined ? playbackHasTail(itinerary, run) && map.at.compare(run.end) >= 0 : playbackContains(run, point));
    });
    const emit = (map: SourceEvent, at: Fraction) => {
      const measure = clock.measureMap.get(JSON.stringify([map.part, map.measure]))!;
      xmlEvents.push({ event: map.event!, sourceControl: map, part: map.part, at: mapTime(at,true), order: authored.length, traversal,
        phase: itinerary.point(measure, map.at, map.element).phase });
      authored.push({ event: authorMidiEvent(map.event!, 'project-map-' + authored.length), at: mapTime(at, true), exact: false, port: 0,
        order: authored.length, traversal, intervalIndex: run.firstInterval, source: 'xml:' + map.part });
    };
    for (const map of restoredPlaybackMaps(maps, run, itinerary, clock)) if (!present.some(value => value.key === map.key && value.at.equals(run.start))) emit(map, run.cursor);
    for (const map of present) emit(map, run.cursor.add(map.at.sub(run.start)));
  }
  await validatePlaybackMaps(xmlEvents, signal, clock);
  const fine = playbackFine(index,clock,itinerary,runs.at(-1));
  let end = mapTime(fine?.terminal ?? itinerary.terminal.cursor,true);
  if (fine) for(let i=authored.length-1;i>=0;i--) if (authored[i]!.at.compare(end)>0) authored.splice(i,1);
  const tracks: PlaybackTrack[] = [{ id: 'conductor', events: authored, notes: [] }];
  for (const group of document.groups) if (group.kind === 'midi' && !group.routing) for (const track of group.performance.tracks) {
    const id = group.id + ':' + track.id;
    const tail = new Fraction(track.events.at(-1)?.tick ?? 0, group.performance.ticksPerQuarterNote);
    if (itinerary.terminal.reason === 'end' && tail.compare(end) > 0) end = tail;
    const points = track.events.flatMap((event, order) => event.kind === 'meta' && event.metaType === type ? [{
      event, order, at: new Fraction(event.tick, group.performance.ticksPerQuarterNote), source: group.id, exact: true, port: 0, traversal: 0, intervalIndex: 0,
    }] : []);
    if (points.length && !(type===0x58 && document.meterPlayback)) tracks.push(await projectSourceTrack({ id, events: points, notes: [] }, { bindings: new Map(), clock, runs, itinerary, expressions: [], mapTime }, signal));
  }
  return { tracks:fine ? tracks.map(track=>({...track,events:track.events.filter(event=>event.at.compare(end)<=0)})) : tracks, end };
}
