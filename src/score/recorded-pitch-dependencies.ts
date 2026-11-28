import { isMidiKeyPressure } from './midi-performance.js';
import { isPercussionChannel } from './playback-routing.js';
import { comparePlaybackEvents, type PlaybackEvent, type PlaybackNote, type PlaybackTrack } from './source-playback.js';

/** SMF preserves ordering within a track. Across tracks, simultaneous pressure may reach either endpoint. */
function overlapsNote(times: readonly PlaybackEvent[], note: PlaybackNote, sameTrack: boolean) {
  let low = 0, high = times.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    const before = sameTrack ? comparePlaybackEvents(times[mid]!, note.on) <= 0 : times[mid]!.at.compare(note.on.at) < 0;
    if (before) low = mid + 1;
    else high = mid;
  }
  const first = times[low];
  return first && (sameTrack ? comparePlaybackEvents(first, note.off) < 0 : first.at.compare(note.off.at) <= 0);
}

export function retainPitchDependencies(tracks: readonly PlaybackTrack[]) {
  type TrackPoints = Map<string, PlaybackEvent[]>;
  const routes = new Map<number, Map<number, TrackPoints>>();
  for (const track of tracks) for (const point of track.events) {
    const event = point.event;
    if (event.kind !== 'channel' || !isMidiKeyPressure(event)) continue;
    const route = point.port * 16 + (event.status & 15), pitch = event.data[0]!;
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

  for (const track of tracks) for (const note of track.notes) {
    if (note.on.event.kind !== 'channel') continue;
    const channel = note.on.event.status & 15;
    if (isPercussionChannel(channel) || note.xml?.instrument.unpitched !== undefined) note.percussion = true;
    const keys = routes.get(note.on.port * 16 + channel);
    if (!keys) continue;
    const protectedKeys = new Set(note.pressureKeys);
    for (const [key, byTrack] of keys) for (const [id, times] of byTrack) {
      if (overlapsNote(times, note, id === track.id)) {
        protectedKeys.add(key);
        break;
      }
    }
    if (protectedKeys.size) note.pressureKeys = [...protectedKeys].sort((a,b) => a-b);
  }
}
