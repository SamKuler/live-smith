import { randomUUID } from 'node:crypto';
import Fraction from 'fraction.js';
import { finishPlayback } from './finish-playback.js';
import { DEFAULT_PLAYBACK_TEMPO } from './global-controls.js';
import { parseMusicXml } from './xml.js';
import { indexMusicXml } from './index.js';
import { materializeMidiPorts, performanceNotes } from './midi-performance.js';
import { midiTickGrid } from './midi-tick-grid.js';
import { localGroupBindings } from './performance-groups.js';
import { orderedPlaybackSends } from './playback-send-order.js';
import { playbackWindowSteps, playbackMapIndex } from './project-midi-window.js';
import { restoreProjectRouteEntries, type RouteRegion } from './project-midi-routing.js';
import { roundTick } from './rhythm-time.js';
import { authorMidiEvent, playbackTrackRouting, comparePlaybackEvents, initialPlaybackState, isEnd, rawPlaybackTracks, type PlaybackEvent, type PlaybackTrack } from './source-playback.js';
import { sourceSpans } from './source-spans.js';
import { ScoreError, type MidiPerformanceGroup, type ScoreDocument } from './types.js';

type Index = ReturnType<typeof indexMusicXml>;
type Bindings = ScoreDocument['bindings'];
type Recording = { group: MidiPerformanceGroup; tracks: PlaybackTrack[] };
const freshId = () => 'movement-' + randomUUID();
const outside = () => new ScoreError('invalid-edit', 'Include the full recorded note in the movement.');
const meta = (point: PlaybackEvent, type: number) => point.event.kind === 'meta' && point.event.metaType === type;

/** Preserve every recorded tick, including releases, when a fractional boundary requires a finer division. */
function finishRecording({ group, tracks }: Recording, original: Index, bindings: Bindings, result: Index, retained: Bindings) {
  const state = group.performance, ppq = state.ticksPerQuarterNote;
  const positions = tracks.flatMap(track => track.events.map(point => point.at));
  const grid = midiTickGrid(positions, new Fraction(0), ppq, positions);
  const output = tracks.map((track, i) => {
    const input = state.tracks[i]!;
    let end = 0;
    const routing = playbackTrackRouting();
    for (const point of track.events.sort(comparePlaybackEvents)) {
      const tick = grid.tick(point.at);
      end = Math.max(end, tick);
      if (isEnd(point.event)) continue;
      // Synthetic restores can reuse the underlying controller's event multiple times.
      const id = point.source === group.id ? point.event.id : freshId();
      routing.append(point, { ...point.event, tick, id });
    }
    const events = materializeMidiPorts(routing.finish());
    events.push({ ...input.events.at(-1)!, tick: end });
    return { id: input.id, events };
  });
  const performance = { ...state, ticksPerQuarterNote: grid.division, tracks: output };
  const before = sourceSpans(localGroupBindings(bindings, group.id), original);
  const after = sourceSpans(localGroupBindings(retained, group.id), result);
  const residuals = new Map(group.endpointResiduals.map(value => [value.sourceId, value]));
  const originalNotes = new Map(performanceNotes(state).map(note => [note.id, note]));
  const notes = performanceNotes(performance);
  if (notes.length !== after.size) throw outside();
  const endpointResiduals = notes.map(note => {
    const span = after.get(note.id), old = before.get(note.id)!, previous = originalNotes.get(note.id)!;
    if (!span || note.offEventId !== previous.offEventId) throw outside();
    const residual = residuals.get(note.id)!;
    // Keep sub-tick rounding history for future edits at surviving endpoints.
    function rebase(at: string, tick: number, oldAt: string, oldTick: number, saved: string) {
      const exact = new Fraction(oldAt).mul(ppq).add(saved).sub(oldTick).mul(grid.division).div(ppq).add(tick);
      return (roundTick(exact) === tick ? exact : new Fraction(tick)).sub(new Fraction(at).mul(grid.division)).toFraction();
    }
    return { sourceId: note.id,
      startTicks: rebase(span.start, note.startTick, old.start, previous.startTick, residual.startTicks),
      endTicks: rebase(span.end, note.endTick, old.end, previous.endTick, residual.endTicks) };
  });
  return { ...group, performance, endpointResiduals };
}

export function extractMidiRecording(group: MidiPerformanceGroup, bindings: Bindings, original: Index, retained: Bindings,
  result: Index, window: { start: Fraction; end: Fraction; naturalEnd: boolean }) {
  const raw = rawPlaybackTracks(group.id, group.performance);
  const keep = new Set(localGroupBindings(retained, group.id).map(value => value.sourceId));
  const { start, naturalEnd } = window;
  // The final engraving bar may contain padding or an expressive release beyond its written end.
  const end = naturalEnd ? raw.reduce((limit, track) => {
    const tail = track.events.at(-1)!.at;
    return tail.compare(limit) > 0 ? tail : limit;
  }, window.end) : window.end;
  const tracks = finishPlayback(playbackWindowSteps(false)(raw, { start, end, naturalEnd }, group.id));
  function entry(points: PlaybackEvent[]) {
    const first = playbackMapIndex(points, start);
    return points[first]?.at.equals(start) ? undefined : points[first - 1];
  }
  // A conductor can span tracks. Only the last global change before the cut is still effective.
  for (const type of [0x51, 0x58]) {
    const point = entry(raw.flatMap(track => track.events.filter(point => meta(point, type))).sort(comparePlaybackEvents));
    if (point) {
      const owner = raw.findIndex(track => track.events.includes(point));
      tracks[owner]!.events.push({ ...point, at:new Fraction(0), traversal:-1 });
    }
  }
  for (const [i, track] of tracks.entries()) {
    const original = raw[i]!.events;
    const omitted = new Set(track.notes.filter(note => !keep.has(note.sourceId)).flatMap(note => [note.on, note.off]));
    track.events = track.events.filter(point => !omitted.has(point) && !isEnd(point.event));
    // Playback windows resolve channel state. Native tracks also own their names, ports and key signatures.
    for (const type of [0x03, 0x04, 0x21, 0x59]) {
      const points = original.filter(point => meta(point, type));
      const first = entry(points);
      if (first) track.events.push({ ...first, at:new Fraction(0), traversal:-1 });
      if (type === 0x21) for (const point of points) {
        if (point.at.compare(start) >= 0 && (point.at.compare(end) < 0 || naturalEnd && point.at.equals(end)))
          track.events.push({ ...point, at: point.at.sub(start), traversal: 2 });
      }
    }
    const tail = original.at(-1)!;
    const stop = tail.at.compare(end) > 0 ? end : tail.at;
    track.events.push({ ...tail, at: stop.compare(start) < 0 ? new Fraction(0) : stop.sub(start) });
  }
  return finishRecording({ group, tracks }, original, bindings, result, retained);
}

function recordings(score: ScoreDocument, shift: Fraction) {
  return score.groups.flatMap((group): Recording[] => {
    if (group.kind !== 'midi') return [];
    const tracks = rawPlaybackTracks(group.id, group.performance);
    for (const track of tracks) for (const point of track.events) point.at = point.at.add(shift);
    return [{group, tracks}];
  });
}

function restoreReceivers(left: Recording[], right: Recording[], offset: Fraction) {
  const routes = new Map<string, RouteRegion[]>();
  for (const [index, recordings] of [left, right].entries()) {
    const start = index ? offset : new Fraction(0);
    const regions = new Map<string, RouteRegion>();
    for (const { group, tracks } of recordings) if (!group.routing) for (const output of tracks) {
      for (const point of output.events) {
        if (point.event.kind !== 'channel') continue;
        const route = point.port + ':' + (point.event.status & 15);
        let region = regions.get(route);
        if (!region) {
          region = { start, end: offset, traversal: 0, points: [] };
          regions.set(route, region);
          const entries = routes.get(route) ?? [];
          entries.push(region); routes.set(route, entries);
        }
        region.points.push({ point, output });
      }
    }
  }
  restoreProjectRouteEntries(routes);
  // A receiver left behind still needs a pedal lift, even when the next movement
  // sends every attack to another port or channel.
  const outgoing = left.flatMap(entry => entry.group.routing ? [] : entry.tracks);
  const pedals = new Map<string, { track: PlaybackTrack; point: PlaybackEvent }>();
  for (const { track, point } of orderedPlaybackSends(outgoing)) {
    const event = point.event;
    if (event.kind !== 'channel' || (event.status & 0xf0) !== 0xb0 || ![64, 66].includes(event.data[0]!)) continue;
    const key = [point.port, event.status, event.data[0]].join(':');
    if (event.data[1]! >= 64) pedals.set(key, { track, point });
    else pedals.delete(key);
  }
  for (const { track, point } of pedals.values()) {
    track.events.push({ ...initialPlaybackState(point)!, at:offset, source:'movement-pedal', traversal:1 });
  }
}

/** Raw conductor maps must remain one chronological stream when both movements provide them. */
function joinConductor(left: Recording[], right: Recording[], offset: Fraction) {
  for (const type of [0x51, 0x58]) {
    const owner = left.find(item => item.tracks.some(track => track.events.some(point => meta(point,type))));
    if (!owner) continue;
    const destination = owner.tracks[0]!;
    const points: PlaybackEvent[] = [];
    for (const { tracks } of right) for (const track of tracks) {
      track.events = track.events.filter(point => {
        if (!meta(point, type)) return true;
        points.push({ ...point, event: { ...point.event, id: freshId() } });
        return false;
      });
    }
    if (!points.some(point => point.at.equals(offset))) {
      const event = type === 0x51
        ? authorMidiEvent({ type:'setTempo', deltaTime:0, microsecondsPerBeat: DEFAULT_PLAYBACK_TEMPO }, freshId())
        : authorMidiEvent({ type:'timeSignature', deltaTime:0, numerator:4, denominator:4, metronome:24, thirtyseconds:8 }, freshId());
      points.push({ at:offset, event, order:0, traversal:0, intervalIndex:0, port:0, source:owner.group.id, exact:true });
    }
    destination.events.push(...points);
  }
}

export function joinMidiRecordings(left: ScoreDocument, right: ScoreDocument, original: Index, retained: Bindings, result: Index,
  offset: Fraction, partIds: Map<string, string>) {
  const first = recordings(left, new Fraction(0)), second = recordings(right, offset);
  const preceding = new Map(first.map(({group}) => [group.id, group]));
  if (first.length) {
    restoreReceivers(first, second, offset);
    joinConductor(first, second, offset);
    let initial: Index | undefined;
    for (const entry of first) {
      // Only appended conductor or pedal events can change a preceding track.
      if (entry.tracks.every((track, i) => track.events.length === entry.group.performance.tracks[i]!.events.length)) continue;
      initial ??= indexMusicXml(parseMusicXml(left.xml));
      preceding.set(entry.group.id, finishRecording(entry, initial, left.bindings, result, left.bindings));
    }
  }
  return { left: preceding, right: new Map(second.map(entry => {
    const shifted = finishRecording(entry, original, right.bindings, result, retained);
    return [entry.group.id, { ...shifted, parts: shifted.parts.map(part => ({ ...part, partId: partIds.get(part.partId)! })) }];
  })) };
}
