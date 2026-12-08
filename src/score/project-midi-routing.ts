import Fraction from 'fraction.js';
import { uiMessage } from '../i18n/ui-message.js';
import { channelStateField, MidiChannelState } from './midi-channel-state.js';
import { orderedPlaybackSends } from './playback-send-order.js';
import { PlaybackEntry } from './project-midi-window.js';
import { initialPlaybackState, playbackPatchField, playbackStateKey, restorePlaybackPatch, type PlaybackEvent, type PlaybackNote, type PlaybackTrack } from './source-playback.js';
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

function entryControl(point: PlaybackEvent, region: RouteRegion, at: Fraction, key: string): PlaybackEvent {
  return { ...point, beforeAttack:undefined, copiedControl:undefined, laneStream:undefined, at, exact:false,
    traversal:region.traversal, intervalIndex:-1, order:-2, source:'entry:' + key + ':' + at.toFraction() };
}

const samePatch = (a: MidiChannelState<PlaybackEvent>, b: MidiChannelState<PlaybackEvent>) =>
  a.activePatch === b.activePatch && a.pendingBank === b.pendingBank;

function incompatible(field: string, at: Fraction): never {
  throw new ScoreError('unsupported-musicxml', uiMessage('The MIDI performances sharing {field} require different values at beat {beat}. Assign independent channels.', { field, beat: at.toFraction() }));
}

/** Compare overlapping explicit performances while their voices sound on the same address. */
function resolveOverlappingRoute(regions: RouteRegion[], order: (a: RoutedPoint,b: RoutedPoint) => number, route: string) {
  if (regions.length < 2) return;
  const scheduled = regions.flatMap(region => region.points.map(entry => ({ region, ...entry })))
    .sort(order);
  const settings = new Map(regions.map(region => [region, new Map<string, PlaybackEvent>()]));
  const patches = new Map(regions.map(region => [region,new MidiChannelState<PlaybackEvent>()]));
  const receiver = new MidiChannelState<PlaybackEvent>();
  const voices = new Set<RouteRegion>(), physical = new Map<string, PlaybackEvent>();
  const lifetimes = new Map(regions.map(region => [region, { down: new Set<PlaybackNote>(), sounding: new Set<PlaybackNote>(), sostenuto: new Set<PlaybackNote>(), damper: false, latch: false }]));
  for (let i = 0; i < scheduled.length;) {
    const at = scheduled[i]!.point.at;
    let j = i + 1; while (j < scheduled.length && scheduled[j]!.point.at.equals(at)) j++;
    const changed = new Set<string>(), attacks = new Map<PlaybackTrack,RouteRegion>();
    const entry = new PlaybackEntry(scheduled[i]!.output);
    let patchChanged = false;
    for (const { region, point, output, note } of scheduled.slice(i,j)) {
      const event = point.event; if (event.kind !== 'channel') continue;
      entry.observe(output,point);
      const live = lifetimes.get(region)!, status = event.status & 0xf0;
      if (note && point === note.on) {
        live.down.add(note); live.sounding.add(note); attacks.set(output,region);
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
      if (playbackPatchField(point) !== undefined) {
        patches.get(region)!.write(event,point);
        receiver.write(event,point);
        patchChanged = true;
        continue;
      }
      const field = playbackStateKey(event,point.port);
      if (field) { settings.get(region)!.set(field,point); physical.set(field,point); changed.add(field); }
    }
    if (voices.size && (attacks.size || patchChanged)) {
      const desired = patches.get(voices.values().next().value!)!;
      if ([...voices].some(region => !samePatch(patches.get(region)!,desired)) || patchChanged && !samePatch(receiver,desired)) {
        incompatible(route,at);
      }
      if (!samePatch(receiver,desired)) {
        const changes = restorePlaybackPatch(receiver,desired);
        for (const output of entry.outputs(changes,() => incompatible(route,at))) for (const control of changes) {
          const region = attacks.get(output)!, reset = entryControl(control,region,at,route);
          output.events.push(reset); region.points.push({point:reset,output});
          receiver.write(reset.event,reset);
        }
      }
    }
    if (voices.size) for (const field of attacks.size ? physical.keys() : changed) {
      const current = physical.get(field)!, active = [...voices];
      const desired = active.map(region => settings.get(region)!.get(field) ?? initialPlaybackState(current));
      const first = desired[0], expected = first && stateValue(first);
      if (desired.some(value => !value || stateValue(value) !== expected) || changed.has(field) && expected !== stateValue(current)) {
        incompatible(field,at);
      }
      if (first && expected !== stateValue(current)) {
        for (const [output,region] of attacks) {
          const reset = entryControl(first,region,at,field);
          output.events.push(reset); region.points.push({point:reset,output}); physical.set(field,reset);
        }
      }
    }
    i = j;
  }
}

/** MIDI tracks share channel state on a port. Restore state at physical re-entry, including across separate notation staves. */
export function restoreProjectRouteEntries(routes: Map<string, RouteRegion[]>) {
  const outputs = new Set<PlaybackTrack>();
  for (const regions of routes.values()) if (regions.length > 1) {
    for (const region of regions) for (const {output} of region.points) outputs.add(output);
  }
  const sends = new Map<PlaybackEvent,number>();
  for (const {point} of orderedPlaybackSends(outputs)) sends.set(point,sends.size);
  // A synthetic entry is sent before the recorded points that share its beat.
  const order = (a: RoutedPoint,b: RoutedPoint) => a.point.at.compare(b.point.at) || (sends.get(a.point) ?? -1) - (sends.get(b.point) ?? -1);
  for (const [route, regions] of routes) {
    if (regions.length < 2) continue;
    if (route.endsWith(':sysex')) throw new ScoreError('unsupported-musicxml', 'Repeating this source on one MIDI staff cannot restore its device-specific messages.');
    let group: RouteRegion[] = [], through = new Fraction(0);
    const state = new Map<string, RoutedPoint>();
    let patch = new MidiChannelState<PlaybackEvent>();
    let previousEnd = new Fraction(0);
    function finishGroup() {
      resolveOverlappingRoute(group,order,route);
      const region = group[0]!, points = group.flatMap(item => item.points).sort(order);
      const entry = new PlaybackEntry(points[0]!.output);
      for (const {point,output} of points) {
        if (!point.at.equals(region.start)) break;
        entry.observe(output,point);
      }
      const immediate = entry.immediate();
      const next = new MidiChannelState<PlaybackEvent>();
      const changes = restorePlaybackPatch(patch,next,immediate);
      patch = next;
      for (const [key, { point: last, output }] of state) {
        const pedal = last.event.kind === 'channel' && (last.event.status & 0xf0) === 0xb0 &&
          [64, 66].includes(last.event.data[0]!) && last.event.data[1]! >= 64;
        if (!pedal && last.event.kind === 'channel' && immediate.has(channelStateField(last.event)!)) continue;
        const reset = initialPlaybackState(last);
        if (!reset) throw new ScoreError('unsupported-musicxml', uiMessage('The source needs an explicit MIDI entry value for {field} to repeat on this staff.', { field: key }));
        if (stateValue(reset) !== stateValue(last)) {
          if (pedal) output.events.push(entryControl(reset,region,previousEnd,route));
          else changes.push(reset);
        }
      }
      for (const output of entry.outputs(changes,() => incompatible(route,region.start))) {
        for (const control of changes) output.events.push(entryControl(control,region,region.start,route));
      }
      state.clear();
      for (const entry of points) {
        if (playbackPatchField(entry.point) !== undefined) patch.write(entry.point.event,entry.point);
        else {
          const key = playbackStateKey(entry.point.event,entry.point.port);
          if (key) state.set(key,entry);
        }
      }
      previousEnd = through;
    }
    for (const region of regions) {
      if (group.length && region.start.compare(through) >= 0) { finishGroup(); group = []; }
      group.push(region); if (region.end.compare(through)>0) through = region.end;
    }
    finishGroup();
  }
}
