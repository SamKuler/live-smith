import Fraction from 'fraction.js';
import type { MeasureTimeline } from './measure-timeline.js';
import type { PlaybackItinerary } from './playback-traversal.js';
import { playbackNoteOccurrences, type PlaybackRun } from './playback-clock.js';
import { scopedNoteStates } from './note-playback-controls.js';
import { playbackNoteContext, hasPlaybackPitch } from './playback-note.js';
import { child, childElements, childText } from './xml.js';
import type { indexMusicXml, IndexedScoreNote } from './index.js';
import { boundPartChannels, declaredInstrumentChannels, instrumentPort, partInstruments, routedInstrument } from './playback-instruments.js';
import { eventPorts, performanceNotes } from './midi-performance.js';
import { playbackBindingMembers, playbackBindingKey } from './playback-bindings.js';
import { mixedPartRoutes, mixedRouteAllocation, reservePartRecordings, type PlaybackRoute } from './mixed-part-route.js';
import type { transactionPerformance } from './performance-groups.js';
import type { ScorePerformanceGroup } from './types.js';

export interface RoutedPeer { route: PlaybackRoute; noteIds: string[] }
export type RoutingSnapshot = () => ReturnType<typeof transactionPerformance>;

/** Read receiving tracks and first-use channel reservations without projecting unrelated MIDI expressions. */
export function rhythmRouteTable(index: ReturnType<typeof indexMusicXml>, groups: readonly ScorePerformanceGroup[], defaults: ReadonlyMap<string, string>,
  auto: boolean, current: RoutingSnapshot | undefined, clock: MeasureTimeline, path: PlaybackItinerary, runs: PlaybackRun[]) {
  const first = index.measures[0]!.element;
  const list = childElements(first.ownerDocument!.documentElement!, 'part-list')[0]!;
  const declarations = new Map(childElements(list, 'score-part').map(part => [part.getAttribute('id')!, part]));
  const channels = boundPartChannels(groups);
  function declared(partId: string, id?: string) {
    const part = declarations.get(partId)!, defs = childElements(part, 'midi-instrument');
    if (!id && defs.length > 1) return;
    const wanted = id ?? defs[0]?.getAttribute('id') ?? partId;
    const assignments = declaredInstrumentChannels(list, channels, false, new Set([partId]));
    return partInstruments(part, assignments.channels, routedInstrument, new Set([wanted]))[0];
  }
  if (!auto || !current) {
    const { partRoute, boundPartRoute } = mixedPartRoutes(groups, defaults, () => undefined, (part, id, resolved) => {
      const instrument = resolved ?? declared(part, id)!;
      return { owner: 'xml:' + part, track: 'xml:' + part, port: instrument.port, channel: instrument.channel };
    });
    return {
      partRoute, recorded: (_id: string, routed: boolean, notes: readonly IndexedScoreNote[], at: Fraction, raw: PlaybackRoute | undefined) =>
        routed ? boundPartRoute(notes, at).route : raw!, peers: new Map<string, RoutedPeer>()
    };
  }
  const snapshot = current(), bindings = playbackBindingMembers(snapshot.bindings, index);
  const addressed = new Map(snapshot.bindings.map(b => [b.noteId, playbackBindingKey(b.source.groupId, b.source.sourceId)]));
  // Reserve addresses from playing fragments. Selected sources and peers whose address changes
  // resolve their complete binding in rhythmVisits.
  function routingMembers(groupId: string, sourceId: string) {
    return bindings.get(playbackBindingKey(groupId, sourceId))!.notes.filter(note => !note.alternate && !note.view.cue);
  }
  const used = new Set<string>(), fixed = new Set<string>();
  const activeClip = new Set<string>();
  for (const group of snapshot.groups) {
    if (group.routing) continue;
    if (group.kind === 'clip') {
      if (group.sources.some(source => !source.muted && routingMembers(group.id, source.id).length > 0)) activeClip.add(group.id);
    } else {
      const excluded = new Set(performanceNotes(group.performance).flatMap(n => bindings.get(playbackBindingKey(group.id, n.id))?.notes.every(note => note.alternate) ? [n.onEventId, n.offEventId] : []));
      for (const track of group.performance.tracks) {
        const ports = eventPorts(track.events);
        for (const e of track.events) if (e.kind === 'channel' && !excluded.has(e.id)) used.add(ports.get(e.id) + ':' + (e.status & 15));
      }
    }
  }
  for (const part of declarations.values()) for (const def of childElements(part, 'midi-instrument')) {
    const channel = childText(def, 'midi-channel');
    if (channel !== undefined) fixed.add(instrumentPort(part) + ':' + (Number(channel) - 1));
  }
  // A channel patch can reserve a further physical address only on an audible native occurrence.
  const changed = new Map<string, Set<string>>();
  for (const bar of index.measures) for (const patch of Array.from(bar.element.getElementsByTagNameNS(bar.element.namespaceURI, 'midi-instrument'))) {
    if (!child(patch, 'midi-channel') || patch.parentNode?.localName !== 'sound') continue;
    const ids = changed.get(bar.partId) ?? new Set(); ids.add(patch.getAttribute('id')!); changed.set(bar.partId, ids);
  }
  const candidates = [...index.notes.values()].filter(n => {
    if (addressed.has(n.view.id) || n.alternate || !hasPlaybackPitch(n)) return false;
    const ids = changed.get(n.view.partId), instrument = child(n.element, 'instrument')?.getAttribute('id');
    return !!ids && (!instrument || ids.has(instrument));
  });
  if (candidates.length) {
    const visits = playbackNoteOccurrences(index, clock, path, candidates), states = scopedNoteStates(index, clock, path, runs, visits, groups);
    for (const [visit, state] of states) {
      const { instrument, velocity, pitch } = playbackNoteContext(visit.source, state);
      if (instrument.explicit && velocity && pitch !== undefined) fixed.add(instrument.port + ':' + instrument.channel);
    }
  }
  const allocation = mixedRouteAllocation(snapshot.groups, defaults, used, fixed, id => activeClip.has(id), declared);
  const peers = reservePartRecordings(snapshot.groups, routingMembers, allocation.boundPartRoute);
  const receivers = new Map([...peers].map(([id, value]) => [id, { route: value.route, noteIds: bindings.get(id)!.notes.map(n => n.view.id) }]));
  for (const group of snapshot.groups) if (group.kind === 'clip' && allocation.clipRoutes.has(group.id)) {
    const route = allocation.clipRoutes.get(group.id)!;
    for (const note of group.sources) if (!note.muted) {
      const key = playbackBindingKey(group.id, note.id), binding = bindings.get(key);
      if (binding) receivers.set(key, { route, noteIds: binding.notes.map(n => n.view.id) });
    }
  }
  return {
    partRoute: allocation.partRoute, recorded: (id: string, routed: boolean, notes: readonly IndexedScoreNote[], _at: Fraction, raw: PlaybackRoute | undefined) =>
      routed ? peers.get(addressed.get(notes[0]!.view.id)!)!.route : raw ?? allocation.clipRoutes.get(id)!,
    peers: receivers
  };
}
