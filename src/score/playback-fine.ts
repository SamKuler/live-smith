import Fraction from 'fraction.js';
import { uiMessage } from '../i18n/ui-message.js';
import type { indexMusicXml } from './index.js';
import { measureKey, type MeasureTimeline } from './measure-timeline.js';
import { notePlaybackPasses, playbackContext, type PlaybackRun } from './playback-clock.js';
import { playbackLocation } from './playback-diagnostic.js';
import { playbackContains, type PlaybackFine, type PlaybackItinerary } from './playback-itinerary.js';
import { ScoreError } from './types.js';

/** A numeric Fine sets the duration of its final authored event; the written navigation point stays at its original position. */
export function playbackFine(index: ReturnType<typeof indexMusicXml>, clock: MeasureTimeline, itinerary: PlaybackItinerary, last: PlaybackRun | undefined, selectedParts?: ReadonlySet<string>) {
  const markers = itinerary.terminal.fine;
  if (!markers?.length) return undefined;
  const boundary = itinerary.terminal.point, nativeEnd = itinerary.terminal.cursor;
  type FineVoice = {partId: string; voice: string; staff: number};
  const matchesVoice = (marker: PlaybackFine, note: FineVoice) => note.partId === marker.measure.partId &&
    (!marker.voice || marker.voice === note.voice) && (marker.staff === undefined || marker.staff === note.staff);
  const final = new Map<string, FineVoice & {at: Fraction; stop: Fraction}>();
  if (last) for (const note of index.notes.values()) {
    if (note.view.grace) continue;
    const measure = clock.measureMap.get(measureKey(note.view.partId,note.view.measureIndex))!;
    const at = clock.at(measure,new Fraction(note.view.at)), point = itinerary.point(measure,at,note.element);
    if (!playbackContains(last,point)) continue;
    const stop = at.add(note.view.duration);
    const isFineTarget = selectedParts && stop.compare(boundary.at) >= 0 && markers.some(marker => matchesVoice(marker, note.view));
    if (!itinerary.applies(notePlaybackPasses(note, isFineTarget ? undefined : selectedParts),point,playbackContext(last,point))) continue;
    final.set(note.view.id,{ at, stop:stop.compare(boundary.at)>0 ? boundary.at : stop, partId:note.view.partId, voice:note.view.voice, staff:note.view.staff });
  }
  const reject = (marker: PlaybackFine, reason = uiMessage('This Fine duration ({value}) is not yet supported. Export MusicXML to preserve it.', { value:marker.value })): never => {
    throw new ScoreError('unsupported-musicxml',uiMessage('Part {part}, measure {measure}, beat offset {beat}: {reason}{other}',{
      ...playbackLocation(marker.measure), beat:boundary.at.sub(clock.start(marker.measure)).toFraction(), reason, other:'',
    }));
  };
  const ends = new Map<string,Fraction>();
  const native = (source:Fraction) => source.sub(boundary.at).add(nativeEnd);
  for (const marker of markers) {
    if (!/^\+?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(marker.value)) reject(marker);
    const duration = new Fraction(marker.value).div(marker.divisions);
    if (duration.compare(0)<=0) reject(marker);
    const eligible = [...final].filter(([, note]) => note.stop.equals(boundary.at) && matchesVoice(marker, note));
    if (!eligible.length) reject(marker);
    if (eligible.some(([,note])=>!note.at.equals(eligible[0]![1].at))) {
      reject(marker,uiMessage('Fine duration {value} needs an unambiguous final note or rest in this voice.', { value:marker.value }));
    }
    for (const [id,note] of eligible) {
      const end = native(note.at).add(duration);
      if (ends.has(id) && !ends.get(id)!.equals(end)) reject(marker,uiMessage('Conflicting Fine durations apply to the same final event.'));
      ends.set(id,end);
    }
  }
  let terminal = new Fraction(0);
  for (const [id,note] of final) {
    const end = ends.get(id) ?? native(note.stop);
    if (end.compare(terminal)>0) terminal=end;
  }
  const finalNotes = [...final].filter(([,note]) => note.stop.equals(boundary.at));
  const onset = native(finalNotes[0]![1].at);
  const unified = finalNotes.every(([id,note])=>native(note.at).equals(onset) && (ends.get(id) ?? nativeEnd).equals(terminal));
  return { ends, terminal, ...(unified ? { shift:{ onset, nativeEnd } } : {}) };
}
