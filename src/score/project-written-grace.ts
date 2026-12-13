import type { Document } from '@xmldom/xmldom';
import type Fraction from 'fraction.js';
import { uiMessage, type UiMessage } from '../i18n/ui-message.js';
import { indexMusicXml } from './index.js';
import { measureTimeline } from './measure-timeline.js';
import { graceDonorDuration, prepareGraceTiming, type GraceTimingNote, type GraceTimingRelation } from './midi-export-grace.js';
import { playbackNoteOccurrences } from './playback-clock.js';
import { playbackItinerary } from './playback-itinerary.js';
import type { ProjectNode } from './project-notation.js';
import type { writtenPlaybackClock } from './project-written-window.js';
import { decimalText } from './rhythm-time.js';
import { ScoreError } from './types.js';
import { child } from './xml.js';

type Clock = ReturnType<typeof writtenPlaybackClock>;
const key = (traversal: number, id: string) => JSON.stringify([traversal, id]);

function borrowedTimes(clock: Clock) {
  const groups = new Map<GraceTimingNote, GraceTimingRelation>();
  const { notes } = clock.writtenOccurrences(relation => {
    if (!('diagnostic' in relation)) for (const note of relation.group) groups.set(note, relation);
  });
  const times = new Map<string, GraceTimingRelation>();
  for (const note of notes) {
    const timing = groups.get(note);
    if (timing) times.set(key(note.runIndex, note.source.view.id), timing);
  }
  return times;
}

/** Percentages in standalone MusicXML refer to the adjacent printed fragment, even across a tie. */
export function projectWrittenGrace(xml: Document, nodes: ReadonlyMap<string, ProjectNode>,
  sourceClock: (id: string) => Clock, diagnostics: UiMessage[], rebarred: boolean) {
  const index = indexMusicXml(xml), clock = measureTimeline(index);
  const visits = playbackNoteOccurrences(index, clock, playbackItinerary(clock), [...index.notes.values()].filter(n => !n.alternate));
  const timings = new Map<string, ReturnType<typeof borrowedTimes>>();
  // The same donor can lend at its attack and again at its release. The second percentage
  // uses the remaining time after the corrected first loan.
  const corrected = new Map<GraceTimingNote, Fraction>();
  prepareGraceTiming(visits, undefined, undefined, new Set(), relation => {
    const { group } = relation, first = group[0]!.source.view, origin = nodes.get(first.id);
    if (!origin || !rebarred && origin.traversal === undefined) return;
    let source = timings.get(origin.sourceId);
    if (!source) {
      source = borrowedTimes(sourceClock(origin.sourceId));
      timings.set(origin.sourceId, source);
    }
    const native = source.get(key(origin.traversal ?? 0, origin.localId));
    if (!native || native.previousTime.equals(0) && native.followingTime.equals(0)) return;
    const unavailable = () => diagnostics.push(uiMessage(
      'Part {part}, measure {measure}: standalone MusicXML cannot preserve the borrowed grace time at this cut. The full project and MIDI retain it.',
      { part: index.view.parts.find(p => p.id === first.partId)!.name, measure: first.measureIndex + 1 }));
    if ('diagnostic' in relation || native.group.length !== group.length) {
      unavailable();
      return;
    }

    const patches = new Map<string, string>();
    for (const side of ['previous', 'following'] as const) {
      const desired = native[side === 'previous' ? 'previousTime' : 'followingTime'];
      if (desired.equals(0)) continue;
      const donors = relation[side];
      const observed = relation[side === 'previous' ? 'previousTime' : 'followingTime'];
      if (desired.equals(observed) && !donors.some(n => corrected.has(n))) continue;
      const duration = graceDonorDuration(donors.map(n => ({ start: corrected.get(n) ?? n.start, end: n.end })));
      if (duration.compare(desired) <= 0) {
        unavailable();
        return;
      }
      try { patches.set('steal-time-' + side, decimalText(desired.mul(100).div(duration))); }
      catch (error) {
        if (!(error instanceof ScoreError) || error.code !== 'invalid-edit') throw error;
        unavailable();
        return;
      }
    }
    const marks = group.map(note => child(note.source.element, 'grace')!);
    for (const [field, value] of patches) {
      const authored = marks.filter(mark => mark.hasAttribute(field));
      for (const mark of authored.length ? authored : [marks[0]!]) mark.setAttribute(field, value);
    }
    if (patches.has('steal-time-following')) {
      for (const note of relation.following) corrected.set(note, note.start.add(native.followingTime));
    }
  });
}
