import { Buffer } from 'node:buffer';
import type { MidiPerformanceGroup } from './types.js';
import type { PlaybackEvent, PlaybackTrack } from './source-playback.js';

/** Channel state crosses SMF tracks on the same port. Note pairs belong to their bound parts. */
export function recordedPartSelection(tracks: PlaybackTrack[], groupId: string, parts: MidiPerformanceGroup['parts'], visible: ReadonlySet<string>, restricted: ReadonlySet<string>) {
  const declaredTracks = new Set(parts.map(part => groupId+':'+part.trackId));
  const selectedTracks = new Set<string>(), nativeRoutes = new Map<string,string[]>();
  for (const track of tracks) {
    const selected = parts.filter(part => visible.has(part.partId) && groupId+':'+part.trackId === track.id);
    if (!selected.length) continue;
    selectedTracks.add(track.id);
    const trackPorts = new Set<number>(), channelPorts = new Map<number,Set<number>>();
    for (const {event,port} of track.events) {
      trackPorts.add(port);
      if (event.kind !== 'channel') continue;
      const channel = event.status & 15, ports = channelPorts.get(channel) ?? new Set<number>();
      ports.add(port); channelPorts.set(channel,ports);
    }
    for (const part of selected) {
      if (restricted.has(part.partId)) continue;
      const channel = part.channel-1, ports = channelPorts.get(channel) ?? trackPorts;
      nativeRoutes.set(part.partId,Array.from(ports,port => port+':'+channel));
    }
  }
  const endpoints = new Set(tracks.flatMap(track => track.notes.flatMap(note => [note.on, note.off])));
  const soundingParts = new Set<string>(), soundingRoutes = new Set<string>();
  function retain(partId: string, port: number, channel: number) {
    soundingParts.add(partId);
    soundingRoutes.add(port+':'+channel);
  }
  function retainNotes(track: PlaybackTrack) {
    for (const note of track.notes) {
      if (note.on.event.kind === 'channel') retain(note.partId,note.on.port,note.on.event.status & 15);
      if (note.off.event.kind === 'channel') retain(note.partId,note.off.port,note.off.event.status & 15);
    }
  }
  function addresses() {
    const routes = new Set(soundingRoutes);
    for (const [partId,native] of nativeRoutes) if (!soundingParts.has(partId)) for (const route of native) routes.add(route);
    return routes;
  }
  function controls(routes: ReadonlySet<string>) {
    const ports = new Set(Array.from(routes,route => Number(route.split(':',1)[0])));
    function addressed(point: PlaybackEvent) {
      const event = point.event;
      return event.kind === 'channel' ? routes.has(point.port+':'+(event.status & 15)) : event.kind === 'sysex' && ports.has(point.port);
    }
    return tracks.map((track): PlaybackTrack => {
      const shared = selectedTracks.has(track.id) || !declaredTracks.has(track.id) && selectedTracks.size > 0 &&
        (track.events.some(addressed) || track.events.every(point => point.event.kind === 'meta'));
      const events = track.events.filter(point => {
        const event = point.event;
        if (event.kind === 'channel') return !endpoints.has(point) && addressed(point);
        if (event.kind === 'meta') {
          if (event.metaType === 0x20) return routes.has(point.port + ':' + Buffer.from(event.dataBase64,'base64')[0]);
          if ([0x21,0x2f,0x51,0x58,0x54].includes(event.metaType)) return true;
        }
        const prefix = point.association?.channel;
        if (prefix != null) return routes.has(point.port + ':' + prefix);
        return event.kind === 'sysex' ? ports.has(point.port) : shared || event.metaType === 0x06 || event.metaType === 0x07;
      });
      return { id:track.id, events, notes:[] };
    });
  }
  function reservations(addressed = addresses()) {
    const routes = new Set(soundingRoutes);
    for (const track of tracks) for (const point of track.events) {
      if (point.event.kind !== 'channel' || endpoints.has(point)) continue;
      const key = point.port + ':' + (point.event.status & 15);
      if (addressed.has(key)) routes.add(key);
    }
    return routes;
  }
  return {tracks, retain, retainNotes, addresses, controls, reservations};
}
