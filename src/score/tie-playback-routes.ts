import { uiMessage } from '../i18n/ui-message.js';
import { playbackLocation } from './playback-diagnostic.js';
import type { SoundTiePair, TieEdge } from './note-ties.js';
import { soundTieAtPass } from './ties.js';
import { applyGraceTiming } from './midi-export-grace.js';
import { playbackFine } from './playback-fine.js';
import Fraction from 'fraction.js';
import type { Document, Element } from '@xmldom/xmldom';
import { indexMusicXml, type IndexedScoreNote } from './index.js';
import { child, childElements, childText } from './xml.js';
import { boundPartChannels, instrument, partInstruments } from './playback-instruments.js';
import { declaredInstrumentChannels } from './playback-routing.js';
import { sourceTimelineSteps } from './midi-export-state.js';
import { measureKey, measureTimeline } from './measure-timeline.js';
import { alternateControlStaff } from './playback-control-specs.js';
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
  const start = index.notes.get(('noteId' in span.start && span.start.noteId) || '')!;
  const stop = index.notes.get(('noteId' in span.end && span.end.noteId) || '')!;
  if (start.view.cue && stop.view.cue) return;
  validateTiePairs(index, [[start, stop]], groups);
}

type WrittenTiePair = readonly [start: IndexedScoreNote, stop: IndexedScoreNote];

export function validateRestoredSoundTies(document: Document, restored: readonly SoundTiePair[], groups: readonly ScorePerformanceGroup[]) {
  const index = indexMusicXml(document);
  const pairs = restored.map(([start, stop]): WrittenTiePair => [index.notes.get(start)!, index.notes.get(stop)!]);
  validateTiePairs(index, pairs, groups, true);
}

function validateTiePairs(index: ReturnType<typeof indexMusicXml>, pairs: readonly WrittenTiePair[], groups: readonly ScorePerformanceGroup[], locate = false) {
  const edges = new Map<IndexedScoreNote, WrittenTiePair[]>();
  for (const pair of pairs) for (const note of pair) {
    if (note.alternate) continue;
    const related = edges.get(note) ?? [];
    related.push(pair);
    edges.set(note, related);
  }
  const endpoints = [...edges.keys()];
  if (!endpoints.length) return;
  const part = endpoints[0]!.view.partId;
  const document = endpoints[0]!.element.ownerDocument!;
  const list = child(document.documentElement!, 'part-list')!;
  // An edit compares instrument identities. SMF channel allocation belongs to export.
  const { channels } = declaredInstrumentChannels(list, boundPartChannels(groups), false);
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
        if (alternateControlStaff(clock, measure, at, direction)) continue;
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
  const eligible = [...index.notes.values()].filter(note => !note.alternate);
  const hasGrace = eligible.some(note => note.view.grace && !note.view.cue);
  const occurrences = playbackNoteOccurrences(index, clock, path, hasGrace ? eligible : endpoints);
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
  function fail(note: IndexedScoreNote, reason: string): never {
    if (!locate) throw new ScoreError('invalid-edit', reason);
    const measure = clock.measureMap.get(measureKey(part, note.view.measureIndex))!;
    throw new ScoreError('invalid-edit', uiMessage('Part {part}, measure {measure}, note {note}: {reason}', {
      ...playbackLocation(measure), note: note.view.id, reason: uiMessage(reason),
    }));
  }
  const point = (event: SourceEvent): PlaybackPoint =>
    path.point(clock.measureMap.get(measureKey(part, event.measure))!, event.at, event.element);
  for (const [runIndex, notes] of visits) {
    const run = runs[runIndex]!,
      final = playbackHasTail(path, run);
    const visitPairs = new Set([...notes.values()].flatMap(occurrence => edges.get(occurrence.source)!));
    const visitEndpoints = [...new Set([...visitPairs].flat())].filter(note => !note.alternate);
    const steps = sourceTimelineSteps(
      changes,
      visitEndpoints,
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
    const active = (note: IndexedScoreNote, edge: TieEdge) => {
      const occurrence = notes.get(note.view.id);
      if (!occurrence) return undefined;
      const sound = resolvePlaybackNote(playbackNoteContext(note, state.notes.get(note.view.id)!));
      if (!isSoundingPlaybackNote(sound)) return undefined;
      const measure = clock.measureMap.get(measureKey(part, note.view.measureIndex))!,
        start = clock.at(measure, new Fraction(note.view.at));
      const offsets = occurrenceEdges(note, start, run, runIndex, final);
      if ((edge === 'start' ? offsets.tieStart : offsets.tieStop) === false || !soundTieAtPass(note, edge, occurrence.pass))
        return undefined;
      return { ...sound, at: edge === 'start' ? occurrence.end.add(offsets.release) : occurrence.start.add(offsets.attack) };
    };
    for (const [start, stop] of visitPairs) {
      const first = active(start, 'start'), last = active(stop, 'stop');
      if (!first && !last) continue;
      if (start.alternate || stop.alternate) {
        const {partId, measureIndex, staff, id} = (start.alternate ? start : stop).view;
        throw new ScoreError('invalid-edit', uiMessage('Part {part}, measure {measure}, staff {staff}, note {note}: {reason}', {
          part:partId, measure:measureIndex + 1, staff, note:id, reason:uiMessage('Both ends of a sounding tie must meet in the same playback visit.'),
        }));
      }
      if (!first || !last || !first.at.equals(last.at))
        fail(start, 'Both ends of a sounding tie must meet in the same playback visit.');
      if (first.port !== last.port || first.channel !== last.channel || first.pitch !== last.pitch)
        fail(start, 'A sounding tie requires one MIDI port, channel and pitch.');
    }
  }
}
