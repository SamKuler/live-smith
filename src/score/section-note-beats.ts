import Fraction from 'fraction.js';
import type { IndexedScoreNote, indexMusicXml } from './index.js';
import { measureKey, type MeasureTimeline } from './measure-timeline.js';
import { playbackNoteOccurrences } from './playback-clock.js';
import { prepareGraceTiming } from './midi-export-grace.js';
import { writtenPlaybackClock } from './project-written-window.js';

export function writtenNoteBeat(clock: MeasureTimeline, note: IndexedScoreNote) {
  return clock.at(clock.measureMap.get(measureKey(note.view.partId,note.view.measureIndex))!,new Fraction(note.view.at));
}
/** One unexpanded head selects its first played visit; an unfolded head already identifies its own visit. */
export function sectionNoteBeats(index:ReturnType<typeof indexMusicXml>,clock:MeasureTimeline,
  time:ReturnType<typeof writtenPlaybackClock>): Map<string,Fraction> {
  const beats = new Map<string,Fraction>();
  if (!time.unfolds && !time.hasGrace) return beats;
  const played=playbackNoteOccurrences(index,clock,time.itinerary), made=prepareGraceTiming(played).made;
  for (const note of played) {
    if (beats.has(note.source.view.id)) continue;
    const insertion=made.get(note);
    const start=insertion ? note.start.add(time.mapTime(insertion,true).sub(insertion)) : time.mapTime(note.start);
    beats.set(note.source.view.id,start);
  }
  return beats;
}
