import Fraction from 'fraction.js';
import { yieldPlayback } from './playback-steps.js';
import { uiMessage } from '../i18n/ui-message.js';
import { comparePlaybackEvents, initialPlaybackState, isEnd, playbackStateKey, type PlaybackEvent, type PlaybackNote, type PlaybackTrack } from './source-playback.js';
import { ScoreError } from './types.js';

const channel = (point: PlaybackEvent) => point.event.kind === 'channel' ? point.port + ':' + (point.event.status & 15) : undefined;
const isControl = (point: PlaybackEvent, controller: number) => point.event.kind === 'channel' && (point.event.status & 0xf0) === 0xb0 && point.event.data[0] === controller;
const isBank = (point: PlaybackEvent) => isControl(point, 0) || isControl(point, 32);
const isProgram = (point: PlaybackEvent) => point.event.kind === 'channel' && (point.event.status & 0xf0) === 0xc0;
const down = (point: PlaybackEvent) => point.event.kind === 'channel' && point.event.data[1]! >= 64;

function effectiveState(points: readonly PlaybackEvent[]) {
  const state = new Map<string, PlaybackEvent>();
  for (const point of points) {
    const key = playbackStateKey(point.event, point.port);
    if (key) state.set(key, point);
  }
  return state;
}

export function playbackMapIndex(points: readonly PlaybackEvent[], at: Fraction): number {
  let low = 0, high = points.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (points[mid]!.at.compare(at) < 0) low = mid + 1;
    else high = mid;
  }
  return low;
}

export function windowPlaybackMap(points: PlaybackEvent[], start: Fraction, end: Fraction) {
  const first = playbackMapIndex(points, start), state = points[first - 1];
  const kept = points.slice(first, playbackMapIndex(points, end)).map(point => ({ ...point, at: point.at.sub(start) }));
  if (state && !kept[0]?.at.equals(0)) kept.unshift({ ...state, at: new Fraction(0) });
  return kept;
}

type WindowTrack = { id: string; onsets: PlaybackEvent[]; releases: PlaybackEvent[]; events: PlaybackEvent[]; notes: PlaybackNote[] };
type ChannelHistory = { prior: PlaybackEvent[]; present: PlaybackEvent[]; notes: PlaybackNote[]; outputs: Set<WindowTrack> };

export function playbackWindowSteps(projection: boolean) {
  // Each projected track set already reflects its visible part selection.
  const crops = projection ? new WeakMap<PlaybackTrack[], Map<string, PlaybackTrack[]>>() : undefined;
  let scanWork = 0;
  return function* (tracks: PlaybackTrack[], start: Fraction, end: Fraction, source: string) {
    const key = JSON.stringify([start.toFraction(), end.toFraction()]);
    const windows = crops?.get(tracks);
    const cached = windows?.get(key);
    if (cached) return cached;
    if (crops) {
      // One event scan finds the terminal traversal. The crop visits each note and event once.
      for (const track of tracks) scanWork += 2 * track.events.length + track.notes.length;
      if (scanWork > 400000) throw new ScoreError('unsupported-musicxml', 'Playback state resolution exceeds the 400000-step MIDI processing budget.');
    }
    const result = yield* cropPlaybackTracks(tracks, start, end, source);
    if (windows) windows.set(key, result);
    else crops?.set(tracks, new Map([[key, result]]));
    return result;
  };
}

export function createPlaybackWindowProjector(projection: boolean, signal?: AbortSignal) {
  const crop = playbackWindowSteps(projection);
  return (...args:Parameters<typeof crop>) => yieldPlayback(crop(...args),signal);
}

/** Crop paired endpoints after resolving the source's passes, expression and real clock. */
function* cropPlaybackTracks(tracks: PlaybackTrack[], start: Fraction, end: Fraction, source: string) {
  const span = end.sub(start);
  let lastTraversal = 0, work = 0;
  for (const track of tracks) for (const point of track.events) {
    if (++work % 256 === 0) yield;
    lastTraversal = Math.max(lastTraversal, point.traversal);
  }
  const terminal = lastTraversal + 3;
  const routes = new Map<string, ChannelHistory>(), opaquePorts = new Set<number>();
  const routeFor = (route: string) => {
    let history = routes.get(route);
    if (!history) { history = { prior: [], present: [], notes: [], outputs: new Set() }; routes.set(route, history); }
    return history;
  };
  const reject = (reason: string): never => {
    throw new ScoreError('unsupported-musicxml', uiMessage('Source {source}, beat {beat}: {reason}',
      { source, beat: start.toFraction(), reason: uiMessage(reason) }));
  };
  function copy(point: PlaybackEvent, at: Fraction, traversal = point.traversal + 2) {
    return { ...point, at: at.sub(start), traversal };
  }
  const outputs: WindowTrack[] = [];
  for (const track of tracks) {
    const origins = new Map<PlaybackEvent, PlaybackEvent>();
    const output: WindowTrack = { id: track.id, onsets: [], releases: [], events: [], notes: [] };
    const paired = new Set<PlaybackEvent>();
    for (const note of track.notes) {
      if (++work % 256 === 0) yield;
      paired.add(note.on); paired.add(note.off);
      const history = routeFor(channel(note.on)!); history.notes.push(note);
      if (note.off.at.compare(start) <= 0 || note.on.at.compare(end) >= 0) continue;
      history.outputs.add(output);
      const clippedOn = note.on.at.compare(start) < 0, clippedOff = note.off.at.compare(end) >= 0;
      const on = copy(note.on, clippedOn ? start : note.on.at, clippedOn ? 1 : undefined);
      const off = copy(note.off, clippedOff ? end : note.off.at, clippedOff ? terminal - 1 : undefined);
      origins.set(on, note.on); origins.set(off, note.off);
      if (clippedOn) output.onsets.push(on);
      else output.events.push(on);
      if (clippedOff) output.releases.push(off);
      else output.events.push(off);
      output.notes.push({ ...note, on, off, ...(clippedOn || note.off.at.compare(end) > 0 ? {clipped:true as const} : {}) });
    }
    for (const point of track.events) {
      if (++work % 256 === 0) yield;
      if (paired.has(point) || isEnd(point.event) || point.at.compare(end) >= 0) continue;
      const before = point.at.compare(start) < 0;
      if (point.event.kind === 'sysex' && before) opaquePorts.add(point.port);
      const route = channel(point);
      if (route) {
        const history = routeFor(route);
        if (playbackStateKey(point.event, point.port)) (before ? history.prior : history.present).push(point);
        if (!before) history.outputs.add(output);
      }
      if (!before && !(point.event.kind === 'meta' && point.event.metaType === 0x21)) output.events.push(copy(point, point.at));
    }
    // Preserve original attack/release chronology even when several points collapse onto one crop boundary.
    for (const points of [output.onsets, output.releases]) {
      points.sort((a,b) => comparePlaybackEvents(origins.get(a)!, origins.get(b)!));
      for (const [i, point] of points.entries()) {
        point.order = i; point.intervalIndex = 0; output.events.push(point);
      }
    }
    outputs.push(output);
  }
  for (const [route, history] of routes) {
    history.prior.sort(comparePlaybackEvents);
    const entry = effectiveState(history.prior);
    for (const value of entry.values()) {
      if (!(isControl(value,64) || isControl(value,66)) || !down(value)) continue;
      const number = isControl(value,64) ? 64 : 66;
      const lastLift = history.prior.findLastIndex(point => isControl(point,number) && !down(point));
      const beginning = history.prior.find((point,i) => i > lastLift && isControl(point,number) && down(point))!;
      if (number === 66 && history.notes.some(note => comparePlaybackEvents(note.on,beginning)<0 && comparePlaybackEvents(note.off,beginning)>0)) {
        reject('The MIDI window starts while the sostenuto pedal is holding a previous capture.');
      }
      if (number === 64 && history.notes.some(note => note.off.at.compare(start) <= 0 && comparePlaybackEvents(note.off,beginning)>0)) {
        reject('The MIDI window starts with released notes held by the sustain pedal.');
      }
    }
    if (!history.outputs.size) continue;
    const port = Number(route.split(':', 1)[0]);
    if (opaquePorts.has(port)) reject('The MIDI window cannot restore earlier device-specific messages on this port.');
    const output = history.outputs.values().next().value!;
    if (entry.size && history.outputs.size > 1) reject('MIDI tracks share channel state at the window entry. Assign independent channels.');
    if (history.prior.some(point => [6, 38, 96, 97, 98, 99, 100, 101, 120, 121, 123].some(controller => isControl(point, controller)))) {
      reject('The MIDI window cannot restore earlier parameter selection or channel-mode commands.');
    }
    const bank = [0,0]; let active = '0:0:0';
    const patches: { point: PlaybackEvent; patch: string }[] = [];
    for (const point of history.prior) {
      if (point.event.kind !== 'channel') continue;
      if (isBank(point)) bank[Number(isControl(point,32))] = point.event.data[1]!;
      if (isProgram(point)) {
        active = bank.join(':') + ':' + point.event.data[0];
        patches.push({ point, patch:active });
      }
    }
    if (patches.length && history.notes.some(note => {
      if (note.on.at.compare(start)>=0 || note.off.at.compare(start)<=0) return false;
      let low=0, high=patches.length;
      while (low<high) { const mid=(low+high)>>>1; if (comparePlaybackEvents(patches[mid]!.point,note.on)<0) low=mid+1; else high=mid; }
      return (patches[low-1]?.patch ?? '0:0:0') !== active;
    })) reject('The MIDI window starts after a program change while notes still sound with an earlier patch.');
    const values = new Set(entry.values());
    const program = [...entry.values()].find(isProgram);
    if (program) for (const value of effectiveState(history.prior.filter(point => isBank(point) && comparePlaybackEvents(point, program) < 0)).values()) values.add(value);
    for (const [order, point] of [...values].sort(comparePlaybackEvents).entries()) {
      output.events.push({ ...copy(point, start, 0), source: 'window-entry:' + route, intervalIndex: 0, order,
        ...(point.writtenPedal ? {writtenPedal:{...point.writtenPedal,origin:'entry'}} : {}) });
    }
    const outgoing = effectiveState([...history.prior, ...history.present.sort(comparePlaybackEvents)]);
    for (const point of outgoing.values()) if ((isControl(point,64) || isControl(point,66)) && down(point)) {
      output.events.push({ ...copy(initialPlaybackState(point)!, end, terminal), source: 'window-end:' + route, intervalIndex: 0, order: 0,
        ...(point.writtenPedal ? {writtenPedal:{...point.writtenPedal,origin:'exit'}} : {}) });
    }
  }
  return outputs.map(({ id, events, notes }): PlaybackTrack => {
    events.push({ event: { id: 'window-end', kind: 'meta', tick: 0, metaType: 0x2f, dataBase64: '' },
      at: span, order: 0, intervalIndex: 0, traversal: terminal, port: 0, exact: false, source: 'window-end' });
    return { id, notes, events: events.sort(comparePlaybackEvents) };
  });
}
