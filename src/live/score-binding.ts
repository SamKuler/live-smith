import {
  ClipSlot,
  MidiClip,
  TakeLane,
  Track,
  type ExtensionContext,
  type NoteDescription,
  type Handle,
  type Song,
} from '@ableton-extensions/sdk';

import { UiMessageError, uiMessage } from '../i18n/ui-message.js';

type Api = ExtensionContext<'1.0.0'>;
type Parent = Track<'1.0.0'> | ClipSlot<'1.0.0'> | TakeLane<'1.0.0'>;

export type ScoreClipLocation =
  | { kind: 'arrangement'; trackIndex: number; clipIndex: number }
  | { kind: 'session'; trackIndex: number; slotIndex: number }
  | { kind: 'take-lane'; trackIndex: number; laneIndex: number; laneName: string; clipIndex: number };

/** A detached observation in the SDK's original beat coordinates. */
export interface ScoreClipSnapshot {
  clipName: string;
  trackName: string;
  location: ScoreClipLocation;
  notes: NoteDescription[];
  startTime: number;
  endTime: number;
  duration: number;
  startMarker: number;
  endMarker: number;
  loopStart: number;
  loopEnd: number;
  looping: boolean;
}

export class ScoreClipBindingError extends UiMessageError {
  constructor(readonly code: 'set-changed' | 'clip-unavailable' | 'read-failed') {
    super(uiMessage(code === 'set-changed'
      ? 'The Live Set changed. Import the Clip from the current Set again.'
      : code === 'clip-unavailable'
        ? 'The source Clip or its location changed. Import the Clip again.'
        : 'The source Clip could not be read. Try again or import the Clip again.'));
    this.name = 'ScoreClipBindingError';
  }
}

/** Runtime identity belongs to the host; it stays outside score documents and browser state. */
class BoundScoreClip {
  #songId: Handle['id'];
  #track: Track<'1.0.0'>;
  #clip: MidiClip<'1.0.0'>;
  #parentId: Handle['id'];
  #setChanged = false;

  constructor(songId: Handle['id'], track: Track<'1.0.0'>, clip: MidiClip<'1.0.0'>, parent: Parent) {
    this.#songId = songId;
    this.#track = track;
    this.#clip = clip;
    this.#parentId = parent.handle.id;
  }

  /** Resolve fresh state with readBoundScoreClip before handing this target to preflight. */
  get clip(): MidiClip<'1.0.0'> { return this.#clip; }
  get track(): Track<'1.0.0'> { return this.#track; }

  read(context: Api): ScoreClipSnapshot {
    if (this.#setChanged) throw new ScoreClipBindingError('set-changed');
    const song = context.application.song;
    if (song.handle.id !== this.#songId) {
      this.#setChanged = true;
      throw new ScoreClipBindingError('set-changed');
    }
    const observation = observeClip(context, this.#clip, song);
    if (observation.track.handle.id !== this.#track.handle.id || observation.parent.handle.id !== this.#parentId) {
      throw new ScoreClipBindingError('clip-unavailable');
    }
    this.#track = observation.track;
    this.#clip = observation.clip;
    return observation.snapshot;
  }
}

export type ScoreClipBinding = BoundScoreClip;

/** Capture identity and source content in one synchronous host observation. */
export function captureScoreClip(context: Api, clip: MidiClip<'1.0.0'>): {
  binding: ScoreClipBinding;
  snapshot: ScoreClipSnapshot;
} {
  return readSafely(() => {
    const song = context.application.song;
    const { track, clip: resolvedClip, parent, snapshot } = observeClip(context, clip, song);
    return { binding: new BoundScoreClip(song.handle.id, track, resolvedClip, parent), snapshot };
  });
}

/** An observed Set change permanently retires this binding; a fresh import creates a new binding. */
export function readBoundScoreClip(context: Api, binding: ScoreClipBinding): ScoreClipSnapshot {
  return readSafely(() => binding.read(context));
}

function readSafely<T>(read: () => T): T {
  try { return read(); }
  catch (error) {
    if (error instanceof ScoreClipBindingError) throw error;
    throw new ScoreClipBindingError('read-failed');
  }
}

function observeClip(context: Api, target: MidiClip<'1.0.0'>, song: Song<'1.0.0'>) {
  let clip: MidiClip<'1.0.0'>;
  try { clip = context.getObjectFromHandle(target.handle, MidiClip); }
  catch { throw new ScoreClipBindingError('clip-unavailable'); }
  const parent = clip.parent;
  const track = parent instanceof Track ? parent
    : parent instanceof ClipSlot || parent instanceof TakeLane ? parent.parent : undefined;
  if (!(track instanceof Track)) throw new ScoreClipBindingError('clip-unavailable');
  const trackIndex = song.tracks.findIndex(candidate => candidate.handle.id === track.handle.id);
  if (trackIndex < 0) throw new ScoreClipBindingError('clip-unavailable');

  let location: ScoreClipLocation;
  if (parent instanceof Track) {
    const clipIndex = track.arrangementClips.findIndex(candidate => candidate.handle.id === clip.handle.id);
    if (clipIndex < 0) throw new ScoreClipBindingError('clip-unavailable');
    location = { kind: 'arrangement', trackIndex, clipIndex };
  } else if (parent instanceof ClipSlot) {
    const slotIndex = track.clipSlots.findIndex(candidate => candidate.handle.id === parent.handle.id);
    if (slotIndex < 0 || parent.clip?.handle.id !== clip.handle.id) throw new ScoreClipBindingError('clip-unavailable');
    location = { kind: 'session', trackIndex, slotIndex };
  } else if (parent instanceof TakeLane) {
    const laneIndex = track.takeLanes.findIndex(candidate => candidate.handle.id === parent.handle.id);
    const clipIndex = parent.clips.findIndex(candidate => candidate.handle.id === clip.handle.id);
    if (laneIndex < 0 || clipIndex < 0) throw new ScoreClipBindingError('clip-unavailable');
    location = { kind: 'take-lane', trackIndex, laneIndex, laneName: parent.name, clipIndex };
  } else {
    throw new ScoreClipBindingError('clip-unavailable');
  }

  const snapshot: ScoreClipSnapshot = {
    clipName: clip.name, trackName: track.name, location,
    notes: clip.notes.map(note => ({ ...note })),
    startTime: clip.startTime, endTime: clip.endTime, duration: clip.duration,
    startMarker: clip.startMarker, endMarker: clip.endMarker,
    loopStart: clip.loopStart, loopEnd: clip.loopEnd, looping: clip.looping,
  };
  return { track, clip, parent, snapshot };
}
