import Fraction from 'fraction.js';
import { throwIfAborted } from '../runtime/host.js';
import { ScoreError } from './types.js';
import type { PlaybackTrack } from './source-playback.js';
import { orderedPlaybackSends } from './playback-send-order.js';

export { declaredInstrumentChannels } from './playback-instruments.js';

export const isPercussionChannel = (channel: number) => channel === 9;

export interface PlaybackLaneNote {
  start: Fraction; end: Fraction; pitch: number; port: number; channel: number;
  fixed: boolean; percussion: boolean;
}
export interface PlaybackLane { port: number; sourceChannel: number; channel: number }

/** Fixed recordings reserve their complete lifetimes; generated voices use dedicated copies of their physical route. */
export function allocatePlaybackLanes(notes: PlaybackLaneNote[], occupied: Set<string>, signal?: AbortSignal): PlaybackLane[] {
  const laneEnds = new Map<string, Fraction>(), extraLanes = new Map<string, number[]>();
  const fixed = new Map<string, { start: Fraction; end: Fraction }[]>(), result: PlaybackLane[] = [];
  const key = (port: number, channel: number, pitch: number) => `${port}:${channel}:${pitch}`;
  for (const note of notes) occupied.add(`${note.port}:${note.channel}`);
  for (const note of notes) if (note.fixed) {
    const route = key(note.port,note.channel,note.pitch), values = fixed.get(route) ?? [];
    values.push({start:note.start,end:note.end}); fixed.set(route,values);
  }
  for (const values of fixed.values()) {
    values.sort((a,b)=>a.start.compare(b.start));
    for (let i=1;i<values.length;i++) if(values[i-1]!.end.compare(values[i]!.end)>0) values[i]!.end=values[i-1]!.end;
  }
  const overlaps = (note: PlaybackLaneNote, channel: number) => {
    const route=key(note.port,channel,note.pitch), previous=laneEnds.get(route);
    if(previous && previous.compare(note.start)>0)return true;
    const values=fixed.get(route) ?? []; let low=0,high=values.length;
    while(low<high){const mid=(low+high)>>>1;if(values[mid]!.start.compare(note.end)<0)low=mid+1;else high=mid;}
    return low>0 && values[low-1]!.end.compare(note.start)>0;
  };
  for (const note of notes.filter(note=>!note.fixed).sort((a, b) => a.start.compare(b.start))) {
    throwIfAborted(signal);
    if (overlaps(note,note.channel)) {
      if (note.percussion || isPercussionChannel(note.channel)) throw new ScoreError('unsupported-musicxml', 'Overlapping percussion notes require independent MIDI device routes.');
      const laneKey = `${note.port}:${note.channel}`, lanes = extraLanes.get(laneKey) ?? [];
      let channel = lanes.find(channel => !overlaps(note,channel));
      if (channel === undefined) {
        channel = Array.from({ length: 16 }, (_, i) => i).find(value => value !== 9 && !occupied.has(`${note.port}:${value}`));
        if (channel === undefined) throw new ScoreError('unsupported-musicxml', 'Independent unison playback has exhausted MIDI channels.');
        occupied.add(`${note.port}:${channel}`); lanes.push(channel); extraLanes.set(laneKey, lanes);
        result.push({port:note.port,sourceChannel:note.channel,channel});
      }
      note.channel = channel;
    }
    laneEnds.set(key(note.port,note.channel,note.pitch), note.end);
  }
  return result;
}

/** Copy the complete physical control stream after author and recording state have been resolved. */
export function allocateTrackLanes(tracks: PlaybackTrack[], occupied = new Set<string>(), signal?: AbortSignal): void {
  for (const track of tracks) for (const point of track.events) if(point.event.kind==='channel') occupied.add(`${point.port}:${point.event.status&15}`);
  const entries=tracks.flatMap(track=>track.notes.flatMap(note=>note.on.event.kind==='channel' ? [{
    track,note,start:note.on.at,end:note.off.at,pitch:note.on.event.data[0]!,port:note.on.port,channel:note.on.event.status&15,
    fixed:!note.xml,percussion:note.xml?.source.view.kind==='unpitched',
  }] : []));
  const lanes=allocatePlaybackLanes(entries,occupied,signal);
  for (const entry of entries) for(const point of [entry.note.on,entry.note.off]) if(point.event.kind==='channel') {
    point.event={...point.event,status:(point.event.status&0xf0)|entry.channel};
  }
  if (!lanes.length) return;
  const original = [...orderedPlaybackSends(tracks)];
  for (const lane of lanes) {
    if(original.some(({point})=>point.port===lane.port && point.event.kind==='sysex')) throw new ScoreError('unsupported-musicxml','Independent unison playback cannot duplicate device-specific MIDI state on this port.');
    const output=entries.find(entry=>entry.port===lane.port && entry.channel===lane.channel)!.track;
    const stream = Symbol(), notes = new Set(entries.filter(entry=>entry.port===lane.port && entry.channel===lane.channel)
      .flatMap(entry=>[entry.note.on,entry.note.off]));
    for (const [order,send] of original.entries()) {
      const {point} = send;
      if (notes.has(point)) {
        point.laneStream = stream; point.order = order;
      } else if (point.port===lane.port && point.event.kind==='channel' &&
          (point.event.status&15)===lane.sourceChannel && ![0x80,0x90].includes(point.event.status&0xf0)) {
        output.events.push({...point,beforeAttack:undefined,laneStream:stream,order,copiedControl:point.copiedControl ?? {trackId:send.track.id,point},
          event:{...point.event,status:(point.event.status&0xf0)|lane.channel}});
      }
    }
  }
}
