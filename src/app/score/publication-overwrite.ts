import { MidiClip, type ExtensionContext, type MidiTrack, type TakeLane } from '@ableton-extensions/sdk';
import { uiMessage, UiMessageError } from '../../i18n/ui-message.js';
import { midiClipHasAuthoringTiming } from '../../live/midi-clip-timing.js';
import { ArrangementRangeOccupiedError, overlappingArrangementClips } from '../../live/resolve.js';
import { captureScoreClip, readBoundScoreClip } from '../../live/score-binding.js';
import { deriveScoreClipEditAction, scoreClipSnapshotMatches, type ScoreClipEditContext } from '../../live/score-edit.js';
import { clipMusicMatches } from '../../score/clip-note-values.js';
import type { ScorePublicationPart } from '../../storage/score-live-project.js';

type Api = ExtensionContext<'1.0.0'>;
type Track = MidiTrack<'1.0.0'>;
type Lane = TakeLane<'1.0.0'>;

/** Bind a replacement to a single observed Clip for review and readback. */
export function preparePublicationOverwrite(context: Api, track: Track, lane: Lane | undefined,
  part: ScorePublicationPart & { startBeat: number }, assertCurrent: () => void) {
  const start = part.startBeat, end = start + part.durationBeats;
  const clips = () => lane?.clips ?? track.arrangementClips;
  const overlaps = overlappingArrangementClips(clips(), start, end);
  if (!overlaps.length) return;
  const clip = overlaps[0];
  if (overlaps.length !== 1 || !(clip instanceof MidiClip) || clip.startTime !== start || clip.endTime !== end)
    throw new ArrangementRangeOccupiedError(lane ?? track, start, end, overlaps);
  const { binding, snapshot: before } = captureScoreClip(context, clip);
  if (binding.clip.parent?.handle.id !== (lane ?? track).handle.id || binding.track.handle.id !== track.handle.id ||
      !midiClipHasAuthoringTiming(before, part.durationBeats) ||
      before.notes.some(note => note.startTime < 0 || note.startTime + note.duration > part.durationBeats + 1e-7)) {
    throw new UiMessageError(uiMessage('“{clip}” has a different playback range or notes outside the selection. Choose an empty range.', { clip: before.clipName }));
  }
  const clipId = String(clip.handle.id);
  const assertDestination = () => {
    assertCurrent();
    const current = readBoundScoreClip(context, binding);
    if (current.trackName !== before.trackName || current.location.trackIndex !== before.location.trackIndex ||
        current.clipName !== before.clipName || !scoreClipSnapshotMatches(current, before, before.notes) ||
        overlappingArrangementClips(clips(), start, end, binding.clip).length)
      throw new UiMessageError(uiMessage('The score or Live Set changed. Review the Arrangement Clip destination.'));
  };
  const unchanged = clipMusicMatches(before.notes, part.sources);
  // The two sequences have independent note identities. Only unchanged music can skip the setter.
  const sources = before.notes.map((note, i) => ({ ...note, id: 'before-' + i }));
  const candidateSources = unchanged ? sources : part.sources.map((note, i) => ({ ...note, id: 'after-' + i }));
  const entry: ScoreClipEditContext = { binding, sources, candidateSources, baseline: before, sourceRevision: 0, assertCurrent: assertDestination };
  const action = deriveScoreClipEditAction(part.targetId, 0, sources, candidateSources);
  return { entry, action, unchanged, clipId, before, assertDestination };
}
