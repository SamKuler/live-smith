import Fraction from 'fraction.js';
import type { IndexedScoreNote } from './index.js';
import type { Instrument } from './midi-export.js';
import { midiTrackPortAt, performanceNotes } from './midi-performance.js';
import { ScoreError, type ScorePerformanceGroup } from './types.js';
import { orderedClipNotes } from './clip-midi-export.js';
import { playbackBindingKey } from './playback-bindings.js';
import { child } from './xml.js';

export interface PlaybackRoute { owner: string; track: string; port: number; channel: number }

export function midiPartRoute(group: Extract<ScorePerformanceGroup, { kind: 'midi' }>, partId: string, at: Fraction, instrument?: Instrument): PlaybackRoute | undefined {
  const part = group.parts.find(item => item.partId === partId);
  if (!part) return;
  const track = group.performance.tracks.find(item => item.id === part.trackId)!;
  const port = midiTrackPortAt(track.events, at.mul(group.performance.ticksPerQuarterNote).floor().valueOf());
  return { owner: group.id, track: group.id + ':' + part.trackId, port, channel: instrument?.explicit ? instrument.channel : part.channel - 1 };
}

/** Allocate automatic destinations in the same order as the mixed SMF writer. */
export function mixedRouteAllocation(groups: readonly ScorePerformanceGroup[], defaults: ReadonlyMap<string, string>, used: Set<string>,
  fixedRoutes: Set<string>, hasClip: (id: string) => boolean, declaration: (partId: string, instrumentId?: string) => Instrument | undefined, projection = false) {
  for (const route of fixedRoutes) used.add(route);
  function allocate(port: number, preferred?: number, explicit = false) {
    if (projection) return 0;
    const channel = explicit ? preferred : Array.from({ length: 16 }, (_, n) => n).find(n => n !== 9 && !used.has(port + ':' + n));
    if (channel === undefined) throw new ScoreError('unsupported-musicxml', 'Mixed MIDI export has exhausted available channels.');
    used.add(port + ':' + channel); if (explicit) fixedRoutes.add(port + ':' + channel); return channel;
  }
  const clipRoutes = new Map<string, PlaybackRoute>(), derived = new Map<string, PlaybackRoute>();
  for (const group of groups) if (group.kind === 'clip' && !group.routing && hasClip(group.id))
    clipRoutes.set(group.id, { port: 0, channel: allocate(0), track: group.id + ':clip', owner: group.id });
  function xmlRoute(partId: string, instrumentId?: string, resolved?: Instrument) {
    const instrument = resolved ?? declaration(partId, instrumentId);
    if (!instrument) throw new ScoreError('unsupported-musicxml', 'Choose an unambiguous destination instrument for MIDI playback.');
    const key = JSON.stringify([partId, instrument.id, instrument.port, instrument.channel]);
    let route = derived.get(key);
    if (!route) {
      route = { port: instrument.port, channel: allocate(instrument.port, instrument.channel, instrument.explicit || instrument.channel === 9), track: 'xml:' + partId, owner: 'xml:' + partId };
      derived.set(key, route);
    }
    return route;
  }
  return { ...mixedPartRoutes(groups, defaults, id => clipRoutes.get(id), xmlRoute), xmlRoute, clipRoutes };
}

/** Raw SMF pairing and Clip onset order decide when a part destination first reserves its channel. */
export function reservePartRecordings(groups: readonly ScorePerformanceGroup[],
  members: (groupId: string, sourceId: string) => readonly IndexedScoreNote[] | undefined,
  lookup: ReturnType<typeof mixedPartRoutes>['boundPartRoute']) {
  const routes = new Map<string, ReturnType<typeof lookup>>();
  for (const group of groups) {
    if (!group.routing) continue;
    const notes = group.kind === 'midi' ? performanceNotes(group.performance).map(n => ({ id: n.id, at: new Fraction(n.startTick, group.performance.ticksPerQuarterNote) })) :
      orderedClipNotes(group).map(n => ({ id: n.source.id, at: n.start }));
    for (const note of notes) {
      const selected = members(group.id, note.id);
      if (selected?.length) routes.set(playbackBindingKey(group.id, note.id), lookup(selected, note.at));
    }
  }
  return routes;
}

/** Part-routed sources use the receiving part's default recording or its native instrument. */
export function mixedPartRoutes(groups: readonly ScorePerformanceGroup[], defaults: ReadonlyMap<string, string>,
  clipRoute: (groupId: string) => PlaybackRoute | undefined,
  xmlRoute: (partId: string, instrumentId?: string, resolved?: Instrument) => PlaybackRoute) {
  const byId = new Map(groups.map(group => [group.id, group]));
  function partRoute(partId: string, at: Fraction, instrumentId?: string, resolved?: Instrument) {
    const id = defaults.get(partId), owner = id && byId.get(id);
    if (owner && !owner.routing) {
      if (owner.kind === 'midi') {
        const route = midiPartRoute(owner, partId, at, resolved);
        if (route) return route;
      } else {
        const route = clipRoute(owner.id);
        if (route) return resolved?.explicit ? { ...route, channel: resolved.channel } : route;
      }
    }
    return xmlRoute(partId, instrumentId, resolved);
  }
  function boundPartRoute(notes: readonly IndexedScoreNote[], at: Fraction) {
    const values = notes.map(note => partRoute(note.view.partId, at, child(note.element, 'instrument')?.getAttribute('id') ?? undefined));
    if (!values.length || values.some(v => v.owner !== values[0]!.owner || v.track !== values[0]!.track ||
      v.port !== values[0]!.port || v.channel !== values[0]!.channel)) throw new ScoreError('unsupported-musicxml', 'A sustained note needs one destination instrument.');
    return { route: values[0]!, partId: notes[0]!.view.partId };
  }
  return { partRoute, boundPartRoute };
}
