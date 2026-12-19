import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ClipSlot, MidiClip, MidiTrack, Song, TakeLane, type Handle,
} from '@ableton-extensions/sdk';

import {
  captureScoreClip, readBoundScoreClip, ScoreClipBindingError,
  type ScoreClipBinding,
} from '../../src/live/score-binding.js';

import { scoreClipFixture as fixture } from './support/score-clip.test-harness.js';

function rejects(f: ReturnType<typeof fixture>, binding: ScoreClipBinding, code = 'clip-unavailable') {
  assert.throws(() => readBoundScoreClip(f.context, binding), error =>
    error instanceof ScoreClipBindingError && error.code === code && !error.message.includes('private'));
}

for (const kind of ['arrangement', 'session', 'take-lane'] as const) {
  test(`${kind} capture and read preserve source geometry and every note occurrence without writing`, () => {
    const f = fixture(kind);
    const { binding, snapshot } = captureScoreClip(f.context, f.clip);
    assert.deepEqual(snapshot, {
      clipName: 'Phrase', trackName: 'Lead',
      location: kind === 'arrangement' ? { kind, trackIndex: 0, clipIndex: 0 }
        : kind === 'session' ? { kind, trackIndex: 0, slotIndex: 0 }
          : { kind, trackIndex: 0, laneIndex: 0, laneName: 'First take', clipIndex: 0 },
      notes: f.notes, startTime: 16, endTime: 24, duration: 8,
      startMarker: -0.5, endMarker: 12, loopStart: 0.25, loopEnd: 4.25, looping: true,
    });
    assert.deepEqual(readBoundScoreClip(f.context, binding), snapshot);
    assert.equal(binding.clip, f.clip);
    assert.equal(binding.track, f.track);
    assert.deepEqual(f.resolutions.map(handle => handle.id), [5n, 5n]);
    assert.equal(f.setters(), 0);
  });
}

test('Session capture keeps the full Clip duration when the start time changes', () => {
  const f = fixture('session');
  const { startTime, endTime, duration: _duration, ...fields } = f.clipData;
  let start = startTime;
  const clip = f.object(MidiClip.prototype, {
    ...fields,
    dataModel: {
      getObjectCanonicalParent: () => f.slot.handle,
      getObjectIsOfClass: (handle: Handle, name: string) => handle.id === f.slot.handle.id && name === ClipSlot.className,
      clipGetStartTime: () => start, clipGetEndTime: () => endTime,
    },
  });
  f.slotData.clip = clip;
  const { binding, snapshot } = captureScoreClip(f.context, clip);
  assert.equal(snapshot.duration, endTime);
  start += 4;
  const updated = readBoundScoreClip(f.context, binding);
  assert.equal(updated.startTime, start);
  assert.equal(updated.duration, snapshot.duration);
});

test('note records and arrays are detached on every observation and retain optional field presence', () => {
  const f = fixture();
  const { binding, snapshot } = captureScoreClip(f.context, f.clip);
  assert.notEqual(snapshot.notes, f.notes);
  assert.notEqual(snapshot.notes[0], f.notes[0]);
  assert.equal(Object.hasOwn(snapshot.notes[1]!, 'velocity'), false);
  assert.equal(Object.hasOwn(snapshot.notes[2]!, 'velocity'), true);
  snapshot.notes[0]!.pitch = 71;
  snapshot.notes.splice(1, 1);
  assert.equal(f.notes[0]!.pitch, 60);
  assert.equal(f.notes.length, 3);
  const next = readBoundScoreClip(f.context, binding);
  f.notes[0]!.duration = 2;
  f.notes.push({ pitch: 64, startTime: 3, duration: 1 });
  assert.equal(next.notes[0]!.duration, 1.125);
  assert.equal(next.notes.length, 3);
  assert.equal(f.setters(), 0);
});

test('renames, note edits and loop geometry edits return fresh labels and values', () => {
  const f = fixture('take-lane');
  const { binding } = captureScoreClip(f.context, f.clip);
  f.trackData.name = 'Renamed Lead'; f.clipData.name = 'Renamed Phrase'; f.laneData.name = 'Renamed take';
  Object.assign(f.clipData, { startTime: 32, endTime: 44, duration: 12, startMarker: 1,
    endMarker: 13, loopStart: 2, loopEnd: 6, looping: false });
  f.notes[0]!.selected = false;
  f.notes[0]!.pitch = 62;
  const snapshot = readBoundScoreClip(f.context, binding);
  assert.deepEqual({ ...snapshot, notes: [] }, {
    clipName: 'Renamed Phrase', trackName: 'Renamed Lead',
    location: { kind: 'take-lane', trackIndex: 0, laneIndex: 0, laneName: 'Renamed take', clipIndex: 0 },
    notes: [], startTime: 32, endTime: 44, duration: 12, startMarker: 1, endMarker: 13,
    loopStart: 2, loopEnd: 6, looping: false,
  });
  assert.equal(snapshot.notes[0]!.pitch, 62);
  assert.equal(snapshot.notes[0]!.selected, false);
  assert.equal(f.setters(), 0);
});

test('the same SDK handles remain valid across distinct wrapper instances', () => {
  const f = fixture('session');
  const canonicalClip = f.object(MidiClip.prototype, { ...f.clipData });
  const { binding, snapshot } = captureScoreClip(f.context, f.clip);
  assert.equal(binding.clip, canonicalClip);
  const song = f.object(Song.prototype, { ...f.songData });
  const track = f.object(MidiTrack.prototype, { ...f.trackData });
  const slot = f.object(ClipSlot.prototype, { ...f.slotData, parent: track });
  const clip = f.object(MidiClip.prototype, { ...f.clipData, parent: slot });
  f.application.song = song;
  assert.deepEqual(readBoundScoreClip(f.context, binding), snapshot);
  assert.equal(binding.clip, clip);
  assert.equal(binding.track, track);
});

for (const kind of ['arrangement', 'session', 'take-lane'] as const) {
  test(`${kind} same-name clip replacement and deleted handles reject the binding`, () => {
    const f = fixture(kind);
    const { binding } = captureScoreClip(f.context, f.clip);
    const replacement = f.object(MidiClip.prototype, { ...f.clipData, handle: { id: 6n } });
    if (kind === 'arrangement') f.trackData.arrangementClips = [replacement];
    if (kind === 'session') f.slotData.clip = replacement;
    if (kind === 'take-lane') f.laneData.clips = [replacement];
    rejects(f, binding);
    f.objects.delete(f.clip.handle.id);
    rejects(f, binding);
  });

  test(`${kind} parent migration rejects the old binding even with real destination membership`, () => {
    const f = fixture(kind);
    const { binding } = captureScoreClip(f.context, f.clip);
    const otherTrack = f.object(MidiTrack.prototype, { ...f.trackData, handle: { id: 7n } });
    f.songData.tracks.push(otherTrack);
    if (kind === 'arrangement') { f.clipData.parent = otherTrack; f.trackData.arrangementClips = []; }
    if (kind === 'session') {
      const otherSlot = f.object(ClipSlot.prototype, { ...f.slotData, handle: { id: 8n } });
      f.trackData.clipSlots.push(otherSlot); f.clipData.parent = otherSlot;
      f.slotData.clip = null;
    }
    if (kind === 'take-lane') {
      const otherLane = f.object(TakeLane.prototype, { ...f.laneData, handle: { id: 8n } });
      f.trackData.takeLanes.push(otherLane); f.clipData.parent = otherLane;
      f.laneData.clips = [];
    }
    rejects(f, binding);
  });
}

for (const kind of ['session', 'take-lane'] as const) {
  test(`${kind} parent container replacement and track migration reject the binding`, () => {
    const f = fixture(kind);
    const { binding } = captureScoreClip(f.context, f.clip);
    if (kind === 'session') f.trackData.clipSlots = [f.object(ClipSlot.prototype, { ...f.slotData, handle: { id: 8n } })];
    else f.trackData.takeLanes = [f.object(TakeLane.prototype, { ...f.laneData, handle: { id: 8n } })];
    rejects(f, binding);
    const otherTrack = f.object(MidiTrack.prototype, {
      ...f.trackData, handle: { id: 9n }, clipSlots: [f.slot], takeLanes: [f.lane],
    });
    f.songData.tracks.push(otherTrack);
    if (kind === 'session') f.slotData.parent = otherTrack;
    else f.laneData.parent = otherTrack;
    rejects(f, binding);
  });
}

test('Track deletion and same-name replacement reject the binding', () => {
  const f = fixture();
  const { binding } = captureScoreClip(f.context, f.clip);
  f.songData.tracks = [];
  rejects(f, binding);
  f.songData.tracks = [f.object(MidiTrack.prototype, { ...f.trackData, handle: { id: 9n } })];
  rejects(f, binding);
});

test('an observed Set replacement permanently invalidates the binding when the original Song returns', () => {
  const f = fixture();
  const { binding } = captureScoreClip(f.context, f.clip);
  f.application.song = f.object(Song.prototype, { ...f.songData, handle: { id: 10n } });
  rejects(f, binding, 'set-changed');
  f.application.song = f.song;
  rejects(f, binding, 'set-changed');
  assert.deepEqual(captureScoreClip(f.context, f.clip).snapshot.notes, f.notes);
});

test('unrelated tracks and clips and index changes preserve exact source identity', () => {
  const f = fixture();
  const { binding } = captureScoreClip(f.context, f.clip);
  const otherTrack = f.object(MidiTrack.prototype, { ...f.trackData, handle: { id: 9n }, arrangementClips: [] });
  const otherClip = f.object(MidiClip.prototype, { ...f.clipData, handle: { id: 10n } });
  f.songData.tracks.unshift(otherTrack);
  f.trackData.arrangementClips.unshift(otherClip);
  assert.deepEqual(readBoundScoreClip(f.context, binding).location, { kind: 'arrangement', trackIndex: 1, clipIndex: 1 });
});

test('capture refuses stale membership and unresolved handles with controlled domain errors', () => {
  const f = fixture();
  f.trackData.arrangementClips = [];
  assert.throws(() => captureScoreClip(f.context, f.clip), error =>
    error instanceof ScoreClipBindingError && error.code === 'clip-unavailable');
  f.objects.delete(f.clip.handle.id);
  assert.throws(() => captureScoreClip(f.context, f.clip), error =>
    error instanceof ScoreClipBindingError && error.code === 'clip-unavailable' && !error.message.includes('private'));
});

test('getter failures are sanitized and retryable, and restored membership can be observed again', () => {
  const f = fixture();
  const { binding, snapshot } = captureScoreClip(f.context, f.clip);
  Object.defineProperty(f.clip, 'notes', { configurable: true, get: () => { throw new Error('private host getter details'); } });
  rejects(f, binding, 'read-failed');
  assert.throws(() => captureScoreClip(f.context, f.clip), error =>
    error instanceof ScoreClipBindingError && error.code === 'read-failed' && !error.message.includes('private'));
  Object.defineProperty(f.clip, 'notes', { configurable: true, get: () => f.notes });
  f.trackData.arrangementClips = [];
  rejects(f, binding);
  f.trackData.arrangementClips = [f.clip];
  assert.deepEqual(readBoundScoreClip(f.context, binding), snapshot);
  assert.equal(f.setters(), 0);
});
