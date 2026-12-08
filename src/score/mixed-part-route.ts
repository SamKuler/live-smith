import { hasNativeInstrumentRoute } from './native-instrument-route.js';
import Fraction from 'fraction.js';
import type { IndexedScoreNote } from './index.js';
import type { Instrument } from './midi-export.js';
import { midiTrackPortAt, performanceNotes } from './midi-performance.js';
import { ScoreError, type ClipScoreSource, type ScorePerformanceGroup } from './types.js';
import { orderedClipNotes } from './clip-midi-export.js';
import { playbackBindingKey, type PlaybackControlScope } from './playback-bindings.js';
import { child } from './xml.js';

export interface PlaybackRoute { owner: string; track: string; port: number; channel: number }

type MidiGroup = Extract<ScorePerformanceGroup, {kind: 'midi'}>;
type MidiPart = MidiGroup['parts'][number];
const nativeTrack = (group: MidiGroup, part: MidiPart) => group.id + ':' + part.trackId;
const writtenTrack = (partId: string) => 'xml:' + partId;

export function automaticMidiChannel(port: number, used: ReadonlySet<string>): number | undefined {
  return Array.from({length:16}, (_, channel) => channel).find(channel => channel !== 9 && !used.has(`${port}:${channel}`));
}

export function usesMidiRecordingPort(native: boolean, declaration?: Instrument): boolean {
  return !native || declaration?.explicit === true;
}

export function midiPartRoute(group: MidiGroup, partId: string, at: Fraction, instrument?: Instrument, before = false): PlaybackRoute | undefined {
  const part = group.parts.find(item => item.partId === partId);
  return part && midiRoute(group, part, at, instrument,before);
}

function midiRoute(group: MidiGroup, part: MidiPart, at: Fraction, instrument?: Instrument, before = false): PlaybackRoute {
  const track = group.performance.tracks.find(item => item.id === part.trackId)!;
  const position = at.mul(group.performance.ticksPerQuarterNote);
  const tick = before ? position.ceil().valueOf()-1 : position.floor().valueOf();
  const port = midiTrackPortAt(track.events,tick);
  return { owner: group.id, track: nativeTrack(group, part), port, channel: instrument?.explicit ? instrument.channel : part.channel - 1 };
}

/** Allocate automatic destinations in the same order as the mixed SMF writer. */
export function mixedRouteAllocation(groups: readonly ScorePerformanceGroup[], defaults: ReadonlyMap<string, string>, used: Set<string>,
  fixedRoutes: Set<string>, hasClip: (id: string) => boolean, declaration: (partId: string, instrumentId?: string) => Instrument | undefined, projection = false) {
  for (const route of fixedRoutes) used.add(route);
  function allocate(port: number, preferred?: number, explicit = false) {
    if (projection) return 0;
    const channel = explicit ? preferred : automaticMidiChannel(port, used);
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
      route = { port: instrument.port, channel: allocate(instrument.port, instrument.channel, instrument.explicit || instrument.channel === 9), track: writtenTrack(partId), owner: writtenTrack(partId) };
      derived.set(key, route);
    }
    return route;
  }
  return { ...mixedPartRoutes(groups, defaults, id => clipRoutes.get(id), xmlRoute, declaration), xmlRoute, clipRoutes };
}

/** A native Clip can receive authored controls even when its recordings make no audible attacks. */
export function* activeDefaultClipGroups(groups: readonly ScorePerformanceGroup[],
  ordinaryRows: (groupId: string) => readonly ClipScoreSource[],
  plays: (groupId: string, sourceId: string) => boolean,
  controls: Iterable<PlaybackControlScope | undefined>,
  receivesControl: (groupId: string, control: PlaybackControlScope) => boolean): Generator<void, Set<string>> {
  const active = new Set<string>(), silent = new Set<string>();
  for (const group of groups) if (group.kind === 'clip' && !group.routing) {
    const rows = ordinaryRows(group.id);
    if (rows.some(row => plays(group.id, row.id))) active.add(group.id);
    else if (rows.length) silent.add(group.id);
  }
  let work = 0;
  for (const control of controls) {
    if (!silent.size) break;
    if (++work % 256 === 0) yield;
    if (!control) continue;
    for (const id of silent) if (receivesControl(id, control)) {
      active.add(id);
      silent.delete(id);
    }
  }
  return active;
}

/** Raw SMF pairing and Clip onset order decide when a part destination first reserves its channel. */
export function reservePartRecordings(groups: readonly ScorePerformanceGroup[],
  members: (groupId: string, sourceId: string) => readonly IndexedScoreNote[] | undefined,
  lookup: ReturnType<typeof mixedPartRoutes>['boundPartRoute'], includeMuted = false) {
  const routes = new Map<string, ReturnType<typeof lookup>>();
  for (const group of groups) {
    if (!group.routing) continue;
    const notes = group.kind === 'midi' ? performanceNotes(group.performance).map(n => ({ id: n.id, at: new Fraction(n.startTick, group.performance.ticksPerQuarterNote) })) :
      orderedClipNotes(group, includeMuted).map(n => ({ id: n.source.id, at: n.start }));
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
  xmlRoute: (partId: string, instrumentId?: string, resolved?: Instrument) => PlaybackRoute,
  declaration: (partId: string, instrumentId?: string) => Instrument | undefined) {
  const byId = new Map(groups.map(group => [group.id, group]));
  function partDestination(partId: string) {
    const id = defaults.get(partId), owner = id && byId.get(id);
    if (owner && !owner.routing) {
      if (owner.kind === 'midi') {
        const part = owner.parts.find(item => item.partId === partId);
        if (part) return {kind: 'midi' as const, track: nativeTrack(owner, part), group: owner, part};
      } else {
        const route = clipRoute(owner.id);
        if (route) return {kind: 'clip' as const, track: route.track, route};
      }
    }
    return {kind: 'xml' as const, track: writtenTrack(partId)};
  }
  function partRoute(partId: string, at: Fraction, instrumentId?: string, resolved?: Instrument, native = false, before = false) {
    const destination = partDestination(partId);
    if (destination.kind === 'midi' && usesMidiRecordingPort(native, native ? declaration(partId, instrumentId) : undefined))
      return midiRoute(destination.group, destination.part, at, resolved,before);
    if (destination.kind === 'clip' && !native) return resolved?.explicit ? {...destination.route, channel: resolved.channel} : destination.route;
    return xmlRoute(partId, instrumentId, resolved);
  }
  function boundPartRoute(notes: readonly IndexedScoreNote[], at: Fraction, before = false) {
    const values = notes.map(note => {
      const id = child(note.element, 'instrument')?.getAttribute('id') ?? undefined;
      const native = hasNativeInstrumentRoute(note.element);
      return partRoute(note.view.partId, at, id, native ? declaration(note.view.partId, id) : undefined, native,before);
    });
    if (!values.length || values.some(v => v.owner !== values[0]!.owner || v.track !== values[0]!.track ||
      v.port !== values[0]!.port || v.channel !== values[0]!.channel)) throw new ScoreError('unsupported-musicxml', 'A sustained note needs one destination instrument.');
    return { route: values[0]!, partId: notes[0]!.view.partId };
  }
  return {partRoute, boundPartRoute, partTrack: (partId: string) => partDestination(partId).track};
}
