import { uiMessage } from '../i18n/ui-message.js';
import { playbackLocation } from './playback-diagnostic.js';
import { TIE_EDGES, type SoundTiePair, type TieEdge } from './note-ties.js';
import { indexScoreTies, numberGeneratedTies, soundTieAtPass, tieNumber, type SoundTieBoundaries } from './ties.js';
import { applyGraceTiming } from './midi-export-grace.js';
import { playbackFine } from './playback-fine.js';
import Fraction from 'fraction.js';
import type { Document, Element } from '@xmldom/xmldom';
import { indexMusicXml, type IndexedScoreNote } from './index.js';
import { child } from './xml.js';
import { boundPartChannels, partInstruments } from './playback-instruments.js';
import { declaredInstrumentChannels } from './playback-routing.js';
import { measureKey, measureTimeline } from './measure-timeline.js';
import { notePlaybackControls, noteStatesInRun } from './note-playback-controls.js';
import {
  playbackRuns,
  playbackHasTail,
  playbackNoteOccurrences,
  occurrenceEdges,
} from './playback-clock.js';
import { playbackItinerary } from './playback-itinerary.js';
import { playbackNoteContext, resolvePlaybackNote } from './playback-note.js';
import { ScoreError, type ScorePerformanceGroup } from './types.js';

/** Compare the two attacks with the same instrument declarations, changes and pass conditions as score playback. */
export function validateTiePlaybackRoute(document: Document, spanId: string, groups: readonly ScorePerformanceGroup[]) {
  const index = indexMusicXml(document),
    span = index.annotations.annotations.find((a) => a.view.id === spanId)?.view;
  if (span?.kind !== 'tie') return;
  const start = index.notes.get(('noteId' in span.start && span.start.noteId) || '')!;
  const stop = index.notes.get(('noteId' in span.end && span.end.noteId) || '')!;
  if (start.view.cue && stop.view.cue) return;
  if (start.view.percussion || stop.view.percussion) finishGeneratedTies(index,[[start.element,stop.element]],groups);
  else validateTiePairs(index, [[start, stop]], groups);
}

type WrittenTiePair = readonly [start: IndexedScoreNote, stop: IndexedScoreNote];

export function validateRestoredSoundTies(document: Document, restored: readonly SoundTiePair[], groups: readonly ScorePerformanceGroup[]) {
  const index = indexMusicXml(document);
  const pairs = restored.map(([start, stop]): WrittenTiePair => [index.notes.get(start)!, index.notes.get(stop)!]);
  const drums = pairs.filter(([start,stop]) => start.view.percussion || stop.view.percussion);
  if (drums.length) finishGeneratedTies(index,drums.map(([start,stop]) => [start.element,stop.element]),groups);
  validateTiePairs(index, pairs.filter(([start,stop]) => !start.view.percussion && !stop.view.percussion), groups, true);
}

/** Keep native sustain membership when meter edits or timeline insertions split one source note into several. */
export function captureStructuralDrumTies(index:ReturnType<typeof indexMusicXml>) {
  const drums = [...index.notes.values()].filter(note => note.view.percussion);
  const source = indexScoreTies(drums).groups;
  return (after:ReturnType<typeof indexMusicXml>, segments:readonly {noteId:string;originalId:string}[], retimed = true):[Element,Element][] => {
    if (!source.size || !retimed && !segments.length) return [];
    const families = new Map(source), created = new Set<string>();
    for (const {originalId,noteId} of segments) {
      const group = families.get(originalId);
      if (group) { families.set(noteId,group); created.add(noteId); }
    }
    const members = new Map<readonly IndexedScoreNote[],IndexedScoreNote[]>();
    for (const [id,group] of families) {
      const note = after.notes.get(id);
      if (!note?.view.percussion) continue;
      const values = members.get(group) ?? [];
      values.push(note); members.set(group,values);
    }
    const changed = (note:IndexedScoreNote) => {
      const prior = index.notes.get(note.view.id)?.view;
      return created.has(note.view.id) || retimed && (prior?.at !== note.view.at || prior?.duration !== note.view.duration || prior?.measureIndex !== note.view.measureIndex);
    };
    const pairs:[Element,Element][] = [];
    for (const group of members.values()) {
      group.sort((a,b) => new Fraction(a.view.at).compare(b.view.at));
      for (let i=1;i<group.length;i++) {
        const start = group[i-1]!, stop = group[i]!;
        if ((changed(start) || changed(stop)) && tieNumber(start,'start') && tieNumber(stop,'stop') &&
            new Fraction(start.view.at).add(start.view.duration).equals(stop.view.at))
          pairs.push([start.element,stop.element]);
      }
    }
    return pairs;
  };
}

/** Validate mapped drum connections and reserve each audible occurrence before fixing written tie numbers. */
export function finishGeneratedTies(index:ReturnType<typeof indexMusicXml>, pairs:readonly [Element,Element][], groups:readonly ScorePerformanceGroup[]) {
  if (!pairs.length) return;
  const byPart = new Map<string,WrittenTiePair[]>(), sound:SoundTieBoundaries = new Map();
  for (const [a,b] of pairs) {
    const first = index.notes.get(a.getAttribute('id')!)!, last = index.notes.get(b.getAttribute('id')!)!;
    if (!first.view.percussion && !last.view.percussion) continue;
    const existing = byPart.get(first.view.partId) ?? [];
    existing.push([first,last]); byPart.set(first.view.partId,existing);
  }
  for (const drumPairs of byPart.values()) validateTiePairs(index,drumPairs,groups,true,sound);
  numberGeneratedTies(index.notes,pairs,sound);
}

function validateTiePairs(index: ReturnType<typeof indexMusicXml>, pairs: readonly WrittenTiePair[], groups: readonly ScorePerformanceGroup[], locate = false, sound?:SoundTieBoundaries) {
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
  const voices = new Set(endpoints.map(note => note.view.voice));
  if (sound) for (const candidate of index.notes.values()) {
    if (!edges.has(candidate) && !candidate.alternate && candidate.view.partId === part && voices.has(candidate.view.voice) && child(candidate.element,'tie'))
      endpoints.push(candidate);
  }
  const declaration = endpoints[0]!.partDeclaration;
  const list = declaration.parentNode as Element;
  // An edit compares instrument identities. SMF channel allocation belongs to export.
  const { channels } = declaredInstrumentChannels(list, boundPartChannels(groups), false);
  const instruments = partInstruments(declaration, channels);
  const clock = measureTimeline(index), changes = notePlaybackControls(index.measures,clock,{part,dynamics:true});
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
    if (sound) throw new ScoreError('invalid-edit',uiMessage('Part {part}, measure {measure}, offset {offset}: {reason}', {
      ...playbackLocation(measure),offset:new Fraction(note.view.at).sub(measure.start).toFraction(),reason:uiMessage(reason),
    }));
    throw new ScoreError('invalid-edit', uiMessage('Part {part}, measure {measure}, note {note}: {reason}', {
      ...playbackLocation(measure), note: note.view.id, reason: uiMessage(reason),
    }));
  }
  for (const [runIndex, notes] of visits) {
    const run = runs[runIndex]!,
      final = playbackHasTail(path, run);
    const visitPairs = new Set([...notes.values()].flatMap(occurrence => edges.get(occurrence.source) ?? []));
    if (!visitPairs.size) continue;
    const visitEndpoints = [...notes.values()].map(occurrence => occurrence.source);
    const states = noteStatesInRun(clock,path,run,visitEndpoints,changes,instruments);
    const active = (note: IndexedScoreNote, edge: TieEdge, validate = true) => {
      const occurrence = notes.get(note.view.id);
      if (!occurrence || !soundTieAtPass(note,edge,occurrence.pass)) return undefined;
      const context = playbackNoteContext(note, states.get(note.view.id)!);
      const sound = validate ? resolvePlaybackNote(context) : context;
      if (sound.pitch === undefined || sound.velocity === 0) return undefined;
      const measure = clock.measureMap.get(measureKey(part, note.view.measureIndex))!,
        start = clock.at(measure, new Fraction(note.view.at));
      const offsets = occurrenceEdges(note, start, run, runIndex, final);
      if ((edge === 'start' ? offsets.tieStart : offsets.tieStop) === false)
        return undefined;
      return { ...sound, at: edge === 'start' ? occurrence.end.add(offsets.release) : occurrence.start.add(offsets.attack) };
    };
    if (sound) for (const note of visitEndpoints) for (const edge of TIE_EDGES) {
      const value = active(note,edge,false);
      if (!value) continue;
      const reservation = sound.get(note.element) ?? {};
      (reservation[edge] ??= new Set()).add(JSON.stringify(['midi',part,note.view.voice,runIndex,value.at.toFraction(),value.port,value.channel,value.pitch]));
      sound.set(note.element,reservation);
    }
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
        fail(sound ? stop : start, 'Both ends of a sounding tie must meet in the same playback visit.');
      if (first.port !== last.port || first.channel !== last.channel || first.pitch !== last.pitch) {
        if (sound) {
          const stopBar = clock.measureMap.get(measureKey(part,stop.view.measureIndex))!;
          const origin = states.get(stop.view.id)?.routeOrigin;
          const location = origin && first.instrument.id === last.instrument.id ? clock.locate(part,origin.at) : undefined;
          const bar = location?.kind === 'measure' ? location.measure : stopBar;
          const offset = location?.kind === 'measure' ? location.offset : new Fraction(stop.view.at).sub(stopBar.start);
          const route = (value:typeof first) => value.channel < 16 ? [value.port+1,value.channel+1,value.pitch].join('/') :
            uiMessage('port {port}, automatic channel, key {pitch}',{port:value.port+1,pitch:value.pitch!});
          throw new ScoreError('invalid-edit',uiMessage('Part {part}, measure {measure}, offset {offset}: the percussion tie changes MIDI route from {from} to {to}.', {
            ...playbackLocation(bar),offset:offset.toFraction(),
            from:route(first),to:route(last),
          }));
        }
        fail(start, 'A sounding tie requires one MIDI port, channel and pitch.');
      }
    }
  }
}
