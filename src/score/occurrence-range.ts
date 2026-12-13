import type Fraction from 'fraction.js';
import { indexMusicXml } from './index.js';
import { measureTimeline } from './measure-timeline.js';
import { writtenProjectPlayback } from './midi-export-mixed.js';
import { fullPlayback, occurrencePlayback, slicePlayback, span, type OccurrencePlayback } from './occurrence-playback.js';
import { PlaybackBindingError } from './playback-bindings.js';
import { placedSourceNotation } from './project-source-tail.js';
import { writtenPlaybackClock } from './project-written-window.js';
import type { ScoreProjectOccurrence, ScoreProjectV3 } from './project.js';
import { rational } from './rhythm-time.js';
import { ScoreError, type ScoreDocument } from './types.js';
import { parseMusicXml } from './xml.js';

export function placedSourceClock(document: ScoreDocument) {
  const index = indexMusicXml(parseMusicXml(placedSourceNotation(document).xml, true));
  const written = measureTimeline(index);
  return { written, playback: writtenPlaybackClock(index, written) };
}

/** Project beats refer to performed time, including repeats, pickups and recorded releases. */
export function projectOccurrenceRanges(project: ScoreProjectV3) {
  const playback = writtenProjectPlayback(project);
  const writtenEnds = new Map<string, Fraction>();
  function sourceEnd(id: string): Fraction {
    const cached = writtenEnds.get(id);
    if (cached) return cached;
    try { return playback.sourceEnd(id); }
    catch (error) {
      // Like project notation, keep the written itinerary available for scores with MIDI diagnostics.
      if (!(error instanceof PlaybackBindingError) && !(error instanceof ScoreError && error.code === 'unsupported-musicxml')) throw error;
      const { document } = project.sources.find(source => source.id === id)!;
      const end = placedSourceClock(document).playback.end;
      writtenEnds.set(id, end);
      return end;
    }
  }

  function end(item: ScoreProjectOccurrence): Fraction {
    const duration = item.sourceStart === undefined ? sourceEnd(item.sourceId) : span(item);
    return rational(item.at ?? '0').add(duration);
  }

  function slice(item: ScoreProjectOccurrence, start: Fraction, stop: Fraction, mode: 'split' | 'copy' = 'split'): OccurrencePlayback | undefined {
    const at = rational(item.at ?? '0');
    const left = start.compare(at) > 0 ? start : at;
    if (stop.compare(left) <= 0) return;
    const terminal = end(item);
    const right = stop.compare(terminal) < 0 ? stop : terminal;
    if (right.compare(left) <= 0) return;
    if (left.equals(at) && right.equals(terminal))
      return occurrencePlayback(item.sourceStart, item.sourceEnd, item.playLength, item.repeatFrom, item.naturalEnds);
    const window = item.sourceStart === undefined ? fullPlayback(terminal.sub(at)) : item;
    const bounds = slicePlayback(window, left.sub(at), right.sub(left));
    // A linked copy keeps the gap in its project offsets. A split needs two playable references.
    if (!bounds && mode === 'split')
      throw new ScoreError('invalid-edit', 'Include part of the source window when selecting its silent tail.');
    return bounds;
  }

  return { sourceEnd, end, slice };
}
