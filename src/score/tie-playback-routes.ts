import { soundTieAtPass } from './ties.js';
import { applyGraceTiming } from './midi-export-grace.js';
import { playbackFine } from './playback-fine.js';
import Fraction from 'fraction.js';
import type { Document, Element } from '@xmldom/xmldom';
import { indexMusicXml } from './index.js';
import { child, childElements, childText } from './xml.js';
import { boundPartChannels, instrument, partInstruments } from './playback-instruments.js';
import { declaredInstrumentChannels } from './playback-routing.js';
import { sourceTimelineSteps } from './midi-export-state.js';
import { measureKey, measureTimeline } from './measure-timeline.js';
import { performancePosition } from './annotation-time.js';
import { playbackPasses } from './global-controls.js';
import {
  playbackContext,
  playbackRuns,
  playbackHasTail,
  playbackNoteOccurrences,
  occurrenceEdges,
} from './playback-clock.js';
import { playbackItinerary, type PlaybackPoint } from './playback-itinerary.js';
import { playbackNoteContext, isSoundingPlaybackNote, resolvePlaybackNote, playbackDynamics } from './playback-note.js';
import type { SourceEvent } from './midi-export.js';
import { ScoreError, type ScorePerformanceGroup } from './types.js';

/** Compare the two attacks with the same instrument declarations, changes and pass conditions as score playback. */
export function validateTiePlaybackRoute(document: Document, spanId: string, groups: readonly ScorePerformanceGroup[]) {
  const index = indexMusicXml(document),
    span = index.annotations.annotations.find((a) => a.view.id === spanId)?.view;
  if (span?.kind !== 'tie') return;
  const endpoints = [span.start, span.end].map((e) => index.notes.get(('noteId' in e && e.noteId) || '')!);
  const part = endpoints[0]!.view.partId,
    list = child(document.documentElement!, 'part-list')!;
  const { channels } = declaredInstrumentChannels(list, boundPartChannels(groups));
  const declaration = childElements(list, 'score-part').find((d) => d.getAttribute('id') === part)!;
  const instruments = partInstruments(declaration, channels);
  const clock = measureTimeline(index),
    changes: SourceEvent[] = [];
  for (const measure of index.measures)
    if (measure.partId === part)
      for (const entry of measure.entries) {
        if (entry.node.nodeType !== 1 || entry.node.namespaceURI !== measure.element.namespaceURI) continue;
        const element = entry.node as Element,
          direction = element.localName === 'direction' ? element : undefined;
        const sound = direction ? child(direction, 'sound') : element.localName === 'sound' ? element : undefined;
        if (!sound) continue;
        const at = clock.at(
          measure,
          performancePosition(sound, measure.start.add(entry.before), entry.divisions, direction)
        );
        const common = {
          element,
          part,
          measure: measure.measureIndex,
          at,
          intervalIndex: clock.intervalAt(measure, at) ?? (at.compare(0) < 0 ? -1 : clock.intervals.length),
          pass: playbackPasses(sound.getAttribute('time-only')),
        };
        const dynamics = sound.getAttribute('dynamics');
        if (dynamics !== null) {
          const staff = direction && childText(direction, 'staff');
          changes.push({
            ...common,
            key: 'dynamics',
            dynamics: playbackDynamics(dynamics),
            ...(staff ? { staff: Number(staff) } : {}),
          });
        }
        for (const patch of childElements(sound, 'midi-instrument'))
          changes.push({ ...common, key: 'instrument', instrumentPatch: patch });
      }
  changes.sort((a, b) => a.at.compare(b.at) || a.intervalIndex! - b.intervalIndex!);
  const path = playbackItinerary(clock),
    runs = playbackRuns(path),
    fine = playbackFine(index, clock, path, runs.at(-1));
  const hasGrace = index.view.notes.some((note) => note.grace);
  const occurrences = playbackNoteOccurrences(index, clock, path, hasGrace ? undefined : endpoints);
  const endpointIds = new Set(endpoints.map((n) => n.view.id));
  const visits = new Map<number, Map<string, (typeof occurrences)[number]>>();
  for (const occurrence of occurrences) {
    if (occurrence.runIndex === runs.length - 1)
      occurrence.end = fine?.ends.get(occurrence.source.view.id) ?? occurrence.end;
    if (!endpointIds.has(occurrence.source.view.id)) continue;
    const notes = visits.get(occurrence.runIndex) ?? new Map();
    notes.set(occurrence.source.view.id, occurrence);
    visits.set(occurrence.runIndex, notes);
  }
  if (hasGrace) applyGraceTiming(occurrences);
  const point = (event: SourceEvent): PlaybackPoint =>
    path.point(clock.measureMap.get(measureKey(part, event.measure))!, event.at, event.element);
  for (const [runIndex, notes] of visits) {
    const run = runs[runIndex]!,
      final = playbackHasTail(path, run);
    const steps = sourceTimelineSteps(
      changes,
      endpoints,
      instruments,
      (event) => path.applies(event.pass, point(event), playbackContext(run, point(event))),
      instrument,
      () => [],
      (note) => {
        const measure = clock.measureMap.get(measureKey(part, note.view.measureIndex))!,
          at = clock.at(measure, new Fraction(note.view.at)),
          intervalIndex = clock.intervalAt(measure, at)!;
        return at.compare(run.start) < 0 || (at.equals(run.start) && intervalIndex < run.firstInterval)
          ? { at: run.start, intervalIndex: run.firstInterval }
          : { at, intervalIndex };
      },
      point
    );
    let result = steps.next();
    while (!result.done) result = steps.next();
    const state = result.value;
    const active = endpoints.map((note, i) => {
      const occurrence = notes.get(note.view.id);
      if (!occurrence) return undefined;
      const sound = resolvePlaybackNote(playbackNoteContext(note, state.notes.get(note.view.id)!));
      if (!isSoundingPlaybackNote(sound)) return undefined;
      const edge = i === 0 ? 'start' : 'stop';
      const measure = clock.measureMap.get(measureKey(part, note.view.measureIndex))!,
        start = clock.at(measure, new Fraction(note.view.at));
      const offsets = occurrenceEdges(note, start, run, runIndex, final);
      if ((edge === 'start' ? offsets.tieStart : offsets.tieStop) === false || !soundTieAtPass(note, edge, occurrence.pass))
        return undefined;
      return { ...sound, at: i === 0 ? occurrence.end.add(offsets.release) : occurrence.start.add(offsets.attack) };
    });
    const [first, last] = active;
    if (!first && !last) continue;
    if (!first || !last || !first.at.equals(last.at))
      throw new ScoreError('invalid-edit', 'Both ends of a sounding tie must meet in the same playback visit.');
    if (first.port !== last.port || first.channel !== last.channel || first.pitch !== last.pitch)
      throw new ScoreError('invalid-edit', 'A sounding tie requires one MIDI port, channel and pitch.');
  }
}
