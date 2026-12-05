import { isMidiKeyPressure } from './midi-performance.js';
import { isPercussionChannel } from './playback-routing.js';
import { comparePlaybackEvents, type PlaybackEvent, type PlaybackNote, type PlaybackTrack } from './source-playback.js';

/** SMF preserves ordering within a track. Across tracks, simultaneous pressure may reach either endpoint. */
function pressureRange(times: readonly PlaybackEvent[], note: PlaybackNote, sameTrack: boolean) {
  function boundary(endpoint:PlaybackEvent, inclusive:boolean) {
    let low=0, high=times.length;
    while (low<high) {
      const mid=(low+high)>>>1, point=times[mid]!;
      const cmp=sameTrack ? comparePlaybackEvents(point,endpoint) : point.at.compare(endpoint.at);
      if (cmp<0 || inclusive && cmp===0) low=mid+1; else high=mid;
    }
    return low;
  }
  return {start:boundary(note.on,sameTrack), end:boundary(note.off,!sameTrack)};
}

type PressureReceiver = 'hidden' | 'selected' | 'complete';

/** A complete owner keeps its independent key stream. A hidden owner on that key needs interval selection. */
export function pressureReceiverScope() {
  const bySource=new Map<string,Map<number,PressureReceiver>>();
  function observe(source:string, port:number, channel:number, pitch:number, receiver:PressureReceiver) {
    const keys=bySource.get(source) ?? new Map<number,PressureReceiver>();
    const address=(port*16+channel)*128+pitch, prior=keys.get(address);
    if (!prior || receiver==='hidden' || receiver==='complete' && prior==='selected') keys.set(address,receiver);
    bySource.set(source,keys);
  }
  function filtered(source:string, route:number, pitch:number) {
    const receiver=bySource.get(source)?.get(route*128+pitch);
    return receiver==='hidden' || receiver==='selected';
  }
  return {observe,filtered};
}

function pressureByAddress(tracks:readonly PlaybackTrack[], filtered?:ReturnType<typeof pressureReceiverScope>['filtered']) {
  type TrackPoints = Map<string, PlaybackEvent[]>;
  const routes = new Map<number, Map<number, TrackPoints>>();
  for (const track of tracks) for (const point of track.events) {
    const event = point.event;
    if (event.kind !== 'channel' || !isMidiKeyPressure(event)) continue;
    const route = point.port * 16 + (event.status & 15), pitch = event.data[0]!;
    if (filtered && !filtered(point.source,route,pitch)) continue;
    const keys = routes.get(route) ?? new Map<number, TrackPoints>();
    const byTrack = keys.get(pitch) ?? new Map<string, PlaybackEvent[]>();
    const times = byTrack.get(track.id) ?? [];
    times.push(point);
    byTrack.set(track.id, times);
    keys.set(pitch, byTrack);
    routes.set(route, keys);
  }
  for (const keys of routes.values()) for (const byTrack of keys.values())
    for (const times of byTrack.values()) times.sort(comparePlaybackEvents);

  return routes;
}

export function retainPitchDependencies(tracks: readonly PlaybackTrack[]) {
  const routes=pressureByAddress(tracks);
  for (const track of tracks) for (const note of track.notes) {
    if (note.on.event.kind !== 'channel') continue;
    const channel = note.on.event.status & 15;
    if (isPercussionChannel(channel) || note.xml?.instrument.unpitched !== undefined) note.percussion = true;
    const keys = routes.get(note.on.port * 16 + channel);
    if (!keys) continue;
    const protectedKeys = new Set(note.pressureKeys);
    for (const [key, byTrack] of keys) for (const [id, times] of byTrack) {
      const range=pressureRange(times, note, id===track.id);
      if (range.start<range.end) {
        protectedKeys.add(key);
        break;
      }
    }
    if (protectedKeys.size) note.pressureKeys = [...protectedKeys].sort((a,b) => a-b);
  }
}

/** A polyphonic pressure message reaches the selected sounding key on its physical route. */
export function retainSelectedKeyPressure(tracks:readonly PlaybackTrack[], scope:ReturnType<typeof pressureReceiverScope>) {
  const routes=pressureByAddress(tracks,scope.filtered);
  if (!routes.size) return;
  const coverage=new Map<PlaybackEvent[],Int32Array>();
  for (const track of tracks) for (const note of track.notes) {
    const event=note.on.event;
    if (event.kind!=='channel') continue;
    const byTrack=routes.get(note.on.port*16+(event.status&15))?.get(event.data[0]!);
    if (!byTrack) continue;
    for (const [trackId,points] of byTrack) {
      const {start,end}=pressureRange(points,note,track.id===trackId);
      if (start>=end) continue;
      const edges=coverage.get(points) ?? new Int32Array(points.length+1);
      edges[start]!++; edges[end]!--; coverage.set(points,edges);
    }
  }
  const omitted=new Set<PlaybackEvent>();
  for (const keys of routes.values()) for (const tracks of keys.values()) for (const points of tracks.values()) {
    const edges=coverage.get(points); let active=0;
    for (const [i,point] of points.entries()) {
      active+=edges?.[i]??0;
      if (!active) omitted.add(point);
    }
  }
  for (const track of tracks) track.events=track.events.filter(point=>!omitted.has(point));
}
