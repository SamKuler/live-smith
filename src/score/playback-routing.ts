import type { Element } from '@xmldom/xmldom';
import { childElements, childText } from './xml.js';
import Fraction from 'fraction.js';
import { throwIfAborted } from '../runtime/host.js';
import { instrumentPort } from './playback-instruments.js';
import { ScoreError } from './types.js';
import { comparePlaybackEvents, type PlaybackTrack } from './source-playback.js';

/** Reserve explicit channels before assigning the remaining MusicXML instrument declarations. */
export function declaredInstrumentChannels(list: Element, bound = new Map<string, number>(), physical = true, visible?: ReadonlySet<string>, changes?: ReadonlyMap<string,Element[]>) {
  const parts = childElements(list, 'score-part').filter(part => !visible || visible.has(part.getAttribute('id')!)), occupied = new Set<string>();
  const bodies=new Map(childElements(list.parentNode as Element,'part').map(part=>[part.getAttribute('id'),part]));
  for (const part of parts) {
    const body=bodies.get(part.getAttribute('id'));
    const patches = changes ? changes.get(part.getAttribute('id')!) ?? [] : Array.from(body?.getElementsByTagNameNS(body.namespaceURI,'midi-instrument')??[]);
    const definitions=[...childElements(part,'midi-instrument'),...patches];
    for (const definition of definitions) {
      const channel = childText(definition, 'midi-channel');
      if (channel !== undefined) occupied.add(`${instrumentPort(part)}:${Number(channel) - 1}`);
    }
  }
  const channels = new Map<Element, number>();
  let logicalChannel = 16;
  for (const part of parts) {
    const definitions = childElements(part, 'midi-instrument'), fallback = bound.get(part.getAttribute('id')!), port = instrumentPort(part);
    for (const definition of definitions.length ? definitions : [part]) {
      const explicit = childText(definition, 'midi-channel');
      const channel = explicit !== undefined ? Number(explicit) - 1 : fallback ?? (physical ? Array.from({ length: 16 }, (_, i) => i).find(i => i !== 9 && !occupied.has(`${port}:${i}`)) : logicalChannel++);
      if (channel !== undefined) { channels.set(definition, channel); occupied.add(`${port}:${channel}`); }
    }
  }
  return { channels, occupied };
}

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
      if (note.percussion || note.channel === 9) throw new ScoreError('unsupported-musicxml', 'Overlapping percussion notes require independent MIDI device routes.');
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
  const original=tracks.flatMap(track=>track.events).sort(comparePlaybackEvents);
  for (const point of original) if(point.event.kind==='channel') occupied.add(`${point.port}:${point.event.status&15}`);
  const entries=tracks.flatMap(track=>track.notes.flatMap(note=>note.on.event.kind==='channel' ? [{
    track,note,start:note.on.at,end:note.off.at,pitch:note.on.event.data[0]!,port:note.on.port,channel:note.on.event.status&15,
    fixed:!note.xml,percussion:note.xml?.source.view.kind==='unpitched',
  }] : []));
  const lanes=allocatePlaybackLanes(entries,occupied,signal);
  for (const entry of entries) for(const point of [entry.note.on,entry.note.off]) if(point.event.kind==='channel') {
    point.event={...point.event,status:(point.event.status&0xf0)|entry.channel};
  }
  for (const lane of lanes) {
    if(original.some(point=>point.port===lane.port && point.event.kind==='sysex')) throw new ScoreError('unsupported-musicxml','Independent unison playback cannot duplicate device-specific MIDI state on this port.');
    const output=entries.find(entry=>entry.port===lane.port && entry.channel===lane.channel)!.track;
    for (const point of original) if(point.port===lane.port && point.event.kind==='channel' &&
        (point.event.status&15)===lane.sourceChannel && ![0x80,0x90].includes(point.event.status&0xf0)) {
      output.events.push({...point,source:`lane:${lane.port}:${lane.channel}:${point.source}`,
        event:{...point.event,status:(point.event.status&0xf0)|lane.channel}});
    }
  }
}
