import {
  ClipSlot, DataModelObject, MidiClip, MidiTrack, Song, TakeLane,
  type Clip, type ExtensionContext, type Handle, type NoteDescription, type Track,
} from '@ableton-extensions/sdk';

type Kind = 'arrangement' | 'session' | 'take-lane';

export function scoreClipFixture(kind: Kind = 'arrangement') {
  let setters = 0;
  const objects = new Map<bigint, DataModelObject<'1.0.0'>>();
  function object<T extends DataModelObject<'1.0.0'>>(prototype: T, fields: Record<string, unknown>): T {
    const result = Object.create(prototype) as T;
    for (const key of Object.keys(fields)) {
      Object.defineProperty(result, key, {
        configurable: true,
        get: () => fields[key],
        set: () => { setters++; throw new Error('Unexpected host write'); },
      });
    }
    objects.set(result.handle.id, result);
    return result;
  }
  const songData = { handle: { id: 1n }, tracks: [] as Track<'1.0.0'>[] };
  const song = object(Song.prototype, songData);
  const trackData = {
    handle: { id: 2n }, parent: song, name: 'Lead',
    arrangementClips: [] as Clip<'1.0.0'>[], clipSlots: [] as ClipSlot<'1.0.0'>[],
    takeLanes: [] as TakeLane<'1.0.0'>[],
  };
  const track = object(MidiTrack.prototype, trackData);
  songData.tracks.push(track);
  const slotData = { handle: { id: 3n }, parent: track, clip: null as Clip<'1.0.0'> | null };
  const slot = object(ClipSlot.prototype, slotData);
  const laneData = { handle: { id: 4n }, parent: track, name: 'First take', clips: [] as Clip<'1.0.0'>[] };
  const lane = object(TakeLane.prototype, laneData);
  const notes: NoteDescription[] = [
    { pitch: 60, startTime: -0.25, duration: 1.125, velocity: 87.5, muted: true,
      probability: 0.5, velocityDeviation: -3.5, releaseVelocity: 17.5, selected: true },
    { pitch: 60, startTime: -0.25, duration: 1.125 },
    { pitch: 60, startTime: -0.25, duration: 1.125, velocity: undefined } as unknown as NoteDescription,
  ];
  const clipData = {
    handle: { id: 5n }, parent: (kind === 'arrangement' ? track : kind === 'session' ? slot : lane) as DataModelObject<'1.0.0'>,
    name: 'Phrase', notes, startTime: 16, endTime: 24, duration: 8,
    startMarker: -0.5, endMarker: 12, loopStart: 0.25, loopEnd: 4.25, looping: true,
  };
  const clip = object(MidiClip.prototype, clipData);
  trackData.clipSlots.push(slot);
  trackData.takeLanes.push(lane);
  if (kind === 'arrangement') trackData.arrangementClips.push(clip);
  if (kind === 'session') slotData.clip = clip;
  if (kind === 'take-lane') laneData.clips.push(clip);
  const application = { song };
  const resolutions: Handle[] = [];
  const context = {
    application,
    getObjectFromHandle: (handle: Handle, type: typeof DataModelObject) => {
      resolutions.push(handle);
      const value = objects.get(handle.id);
      if (!value || !(value instanceof type)) throw new Error('private host getter details');
      return value;
    },
  } as unknown as ExtensionContext<'1.0.0'>;
  return { context, application, object, objects, song, songData, track, trackData, slot, slotData,
    lane, laneData, clip, clipData, notes, resolutions, setters: () => setters };
}
