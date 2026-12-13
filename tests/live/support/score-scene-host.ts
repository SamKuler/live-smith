import { AudioTrack, ClipSlot, MidiClip, MidiTrack, Scene, type NoteDescription, type Track } from '@ableton-extensions/sdk';
import { scoreClipFixture } from './score-clip.test-harness.js';

export function scoreSceneHost(firstId = 10n) {
  const host = scoreClipFixture('session');
  let next = firstId;
  const handle = () => ({id: next++});
  const writes = {scene: 0, sceneName: 0, create: [] as number[], name: 0, notes: 0};
  const failures = {
    loseSceneReturn: false,
    rejectSceneName: false,
    loseClipReturn: undefined as number | undefined,
    rejectNotes: undefined as number | undefined,
    loseNotes: undefined as number | undefined,
  };

  function addSlot(track: Track<'1.0.0'>) {
    const row = {handle: handle(), parent: track, clip: null as MidiClip<'1.0.0'> | null};
    const slot = host.object(ClipSlot.prototype, row);
    track.clipSlots.push(slot);
    if (!(track instanceof MidiTrack)) return;
    Object.defineProperty(slot, 'createMidiClip', {value: async (duration: number) => {
      const index = writes.create.push(duration) - 1;
      if (row.clip) throw Error('Slot occupied');
      const data = {handle: handle(), parent: slot, name: 'Clip', notes: [] as NoteDescription[],
        startTime: 0, endTime: duration, duration, startMarker: 0, endMarker: duration, loopStart: 0, loopEnd: duration, looping: true};
      const clip = host.object(MidiClip.prototype, data);
      Object.defineProperties(clip, {
        name: {get: () => data.name, set: (name: string) => { writes.name++; data.name = name; }},
        notes: {get: () => data.notes, set: (notes: NoteDescription[]) => {
          writes.notes++;
          if (failures.rejectNotes === index) throw Error('Notes rejected');
          data.notes = [...notes];
          if (failures.loseNotes === index) throw Error('Note acknowledgement lost');
        }},
      });
      row.clip = clip;
      if (failures.loseClipReturn === index) throw Error('Clip acknowledgement lost');
      return clip;
    }});
  }

  Object.defineProperty(host.track, 'devices', {value: [{name: 'Wavetable'}]});
  const audio = host.object(AudioTrack.prototype, {handle: handle(), parent: host.song, name: 'Vocals',
    devices: [{name: 'Echo'}], clipSlots: [], arrangementClips: [], takeLanes: []});
  const bass = host.object(MidiTrack.prototype, {handle: handle(), parent: host.song, name: 'Bass',
    devices: [{name: 'Operator'}], clipSlots: [], arrangementClips: [], takeLanes: []});
  host.songData.tracks.push(audio, bass);
  addSlot(audio);
  addSlot(bass);

  function scene(name: string) {
    const data = {handle: handle(), parent: host.song, name, tempo: 125, signatureNumerator: 4, signatureDenominator: 4};
    const created = host.object(Scene.prototype, data);
    Object.defineProperty(created, 'name', {get: () => data.name, set: (value: string) => {
      writes.sceneName++;
      if (failures.rejectSceneName) throw Error('Scene name rejected');
      data.name = value;
    }});
    return created;
  }
  const scenes = [scene('Verse')];
  Object.defineProperties(host.song, {
    tempo: {value: 125}, scenes: {value: scenes}, cuePoints: {value: []},
    gridQuantization: {value: 6}, gridIsTriplet: {value: false}, scaleMode: {value: false},
    rootNote: {value: 0}, scaleName: {value: 'Major'}, scaleIntervals: {value: [0, 2, 4, 5, 7, 9, 11]},
    returnTracks: {value: []}, mainTrack: {value: undefined},
    createScene: {value: async (index: number) => {
      writes.scene++;
      if (index !== -1 && index !== scenes.length) throw Error('Expected Scene append');
      const created = scene('');
      scenes.push(created);
      for (const track of host.song.tracks) addSlot(track);
      if (failures.loseSceneReturn) throw Error('Scene acknowledgement lost');
      return created;
    }},
  });
  Object.assign(host.context, {withinTransaction: (work: () => void) => work()});
  return {...host, audio, bass, writes, failures};
}
