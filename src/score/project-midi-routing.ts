import Fraction from 'fraction.js';
import { uiMessage } from '../i18n/ui-message.js';
import { comparePlaybackEvents, initialPlaybackState, playbackStateKey, type PlaybackEvent, type PlaybackNote, type PlaybackTrack } from './source-playback.js';
import { ScoreError } from './types.js';

interface SourceRoutes {
  tracks: PlaybackTrack[];
  fixedRoutes: Set<string>;
  declaredPorts: Set<number>;
}

/** A staff reuses its assigned instrument channels. All authored and backing routes reserve their physical address first. */
export function projectChannelAssignments(sources: Iterable<SourceRoutes>) {
  const reserved = new Set<string>(), assigned = new Map<string, { port: number; channel: number }>();
  for (const source of sources) for (const track of source.tracks) for (const point of track.events) if (point.event.kind === 'channel') {
    const route = point.port + ':' + (point.event.status & 15);
    if (source.fixedRoutes.has(route)) reserved.add(route);
  }
  return (lane: string, source: SourceRoutes, port: number, channel: number) => {
    const original = port + ':' + channel, key = JSON.stringify([lane, port, channel]);
    const known = assigned.get(key);
    if (known) return known;
    let chosen = { port, channel };
    if (!source.fixedRoutes.has(original) && reserved.has(original)) {
      const ports = source.declaredPorts.has(port) ? [port] : [port, ...Array.from({ length: 16 }, (_, i) => i).filter(i => i !== port)];
      let available: { port: number; channel: number } | undefined;
      for (const p of ports) {
        for (let c = 0; c < 16; c++) if (c !== 9 && !reserved.has(p + ':' + c)) { available = { port: p, channel: c }; break; }
        if (available) break;
      }
      if (!available) throw new ScoreError('unsupported-musicxml', 'The score project has exhausted its available MIDI channels.');
      chosen = available;
    }
    reserved.add(chosen.port + ':' + chosen.channel); assigned.set(key, chosen); return chosen;
  };
}

type RoutedPoint = { point: PlaybackEvent; output: PlaybackTrack; note?: PlaybackNote };
export interface RouteRegion { start: Fraction; end: Fraction; traversal: number; points: RoutedPoint[] }

function stateValue(point: PlaybackEvent) {
  return point.event.kind === 'channel' ? JSON.stringify(point.event.data) : undefined;
}

/** Compare overlapping explicit performances while their voices sound on the same address. */
function resolveOverlappingRoute(regions: RouteRegion[]) {
  if (regions.length < 2) return;
  const scheduled = regions.flatMap(region => region.points.map(entry => ({ region, ...entry })))
    .sort((a,b) => comparePlaybackEvents(a.point,b.point));
  const settings = new Map(regions.map(region => [region, new Map<string, PlaybackEvent>()]));
  const voices = new Set<RouteRegion>(), physical = new Map<string, PlaybackEvent>();
  const lifetimes = new Map(regions.map(region => [region, { down: new Set<PlaybackNote>(), sounding: new Set<PlaybackNote>(), sostenuto: new Set<PlaybackNote>(), damper: false, latch: false }]));
  for (let i = 0; i < scheduled.length;) {
    const at = scheduled[i]!.point.at;
    let j = i + 1; while (j < scheduled.length && scheduled[j]!.point.at.equals(at)) j++;
    const changed = new Set<string>(), attacks = new Map<RouteRegion, RoutedPoint>();
    for (const { region, point, output, note } of scheduled.slice(i,j)) {
      const event = point.event; if (event.kind !== 'channel') continue;
      const live = lifetimes.get(region)!, status = event.status & 0xf0;
      if (note && point === note.on) {
        live.down.add(note); live.sounding.add(note); attacks.set(region, { point, output });
      } else if (note && point === note.off) {
        live.down.delete(note);
        if (!live.damper && !live.sostenuto.has(note)) live.sounding.delete(note);
      } else if (status === 0xb0) {
        const [control, value] = event.data;
        if (control === 64) live.damper = value! >= 64;
        if (control === 66) {
          if (value! >= 64 && !live.latch) live.sostenuto = new Set(live.down);
          if (value! < 64) live.sostenuto.clear();
          live.latch = value! >= 64;
        }
        if (control === 120) { live.down.clear(); live.sounding.clear(); live.sostenuto.clear(); }
        if (control === 123) live.down.clear();
        if (control === 121) { live.damper = false; live.latch = false; live.sostenuto.clear(); }
        if (!live.damper) for (const held of live.sounding) if (!live.down.has(held) && !live.sostenuto.has(held)) live.sounding.delete(held);
      }
      if (live.sounding.size) voices.add(region); else voices.delete(region);
      const field = playbackStateKey(event,point.port);
      if (field) { settings.get(region)!.set(field,point); physical.set(field,point); changed.add(field); }
    }
    if (voices.size) for (const field of attacks.size ? physical.keys() : changed) {
      const current = physical.get(field)!, active = [...voices];
      const desired = active.map(region => settings.get(region)!.get(field) ?? initialPlaybackState(current));
      const first = desired[0], expected = first && stateValue(first);
      if (desired.some(value => !value || stateValue(value) !== expected) || changed.has(field) && expected !== stateValue(current)) {
        throw new ScoreError('unsupported-musicxml', uiMessage('The MIDI performances sharing {field} require different values at beat {beat}. Assign independent channels.', { field, beat: at.toFraction() }));
      }
      if (first && expected !== stateValue(current)) {
        const [region, attack] = attacks.entries().next().value!;
        const reset = { ...first, at, exact: false, traversal: region.traversal, intervalIndex: -1, order: -2, source: 'entry:' + field + ':' + at.toFraction() };
        attack.output.events.push(reset); region.points.push({ point: reset, output: attack.output }); physical.set(field,reset);
      }
    }
    i = j;
  }
}

/** MIDI tracks share channel state on a port. Restore state at physical re-entry, including across separate notation staves. */
export function restoreProjectRouteEntries(routes: Map<string, RouteRegion[]>) {
  for (const [route, regions] of routes) {
    if (regions.length < 2) continue;
    if (route.endsWith(':sysex')) throw new ScoreError('unsupported-musicxml', 'Repeating this source on one MIDI staff cannot restore its device-specific messages.');
    let group: RouteRegion[] = [], through = new Fraction(0);
    for (const region of regions) {
      if (region.start.compare(through) >= 0) { resolveOverlappingRoute(group); group = []; }
      group.push(region); if (region.end.compare(through)>0) through = region.end;
    }
    resolveOverlappingRoute(group);
    const state = new Map<string, RoutedPoint>();
    let previousEnd = new Fraction(0);
    for (const region of regions) {
      region.points.sort((a,b) => comparePlaybackEvents(a.point, b.point));
      if (previousEnd.compare(region.start) <= 0 && state.size) {
        const immediate = new Set<string>();
        for (const { point } of region.points) {
          if (!point.at.equals(region.start)) break;
          if (point.event.kind === 'channel' && (point.event.status & 0xf0) === 0x90 && point.event.data[1]) break;
          const key = playbackStateKey(point.event, point.port); if (key) immediate.add(key);
        }
        for (const [key, { point: last, output }] of state) {
          const pedal = last.event.kind === 'channel' && (last.event.status & 0xf0) === 0xb0 &&
            [64, 66].includes(last.event.data[0]!) && last.event.data[1]! >= 64;
          if (!pedal && immediate.has(key)) continue;
          const reset = initialPlaybackState(last);
          if (!reset) throw new ScoreError('unsupported-musicxml', uiMessage('The source needs an explicit MIDI entry value for {field} to repeat on this staff.', { field: key }));
          if (stateValue(reset) !== stateValue(last)) {
            const target = pedal ? output : region.points[0]!.output;
            const at = pedal ? previousEnd : region.start;
            target.events.push({ ...reset, at, exact: false, traversal: region.traversal, intervalIndex: -1, order: -2, source: 'entry:' + route + ':' + at.toFraction() });
          }
        }
        state.clear();
      }
      for (const entry of region.points) {
        const key = playbackStateKey(entry.point.event, entry.point.port);
        if (key && (!state.has(key) || state.get(key)!.point.at.compare(entry.point.at) <= 0)) state.set(key, entry);
      }
      if (region.end.compare(previousEnd) > 0) previousEnd = region.end;
    }
  }
}
