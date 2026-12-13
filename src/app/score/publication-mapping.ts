import { MidiTrack, type ExtensionContext, type Track } from '@ableton-extensions/sdk';
import { uiMessage, UiMessageError } from '../../i18n/ui-message.js';
import type { ScoreMappedDestination } from '../../ui/score-state.js';

export type ObservedTrack = ScoreMappedDestination & {trackId: string};

export function matchedPublicationTrack(all: readonly Track<'1.0.0'>[], observed: ObservedTrack) {
  const track = all[observed.trackIndex];
  return track instanceof MidiTrack && String(track.handle.id) === observed.trackId && track.name === observed.trackName
    ? track : undefined;
}

export function prepareMappedTracks(context: ExtensionContext<'1.0.0'>, tracks: ObservedTrack[], partCount: number, changed: () => UiMessageError) {
  if (tracks.length !== partCount || new Set(tracks.map(t => t.trackId)).size !== partCount)
    throw new UiMessageError(uiMessage('Choose a different MIDI track for each part.'));
  const preview = tracks.map(({trackIndex, trackName, partLabel}) => ({trackIndex, trackName, ...(partLabel && {partLabel})}));
  function selectedTrack(index: number, all = context.application.song.tracks) {
    const track = matchedPublicationTrack(all, tracks[index]!);
    if (!track) throw changed();
    return track;
  }
  function selectedTracks() {
    const all = context.application.song.tracks;
    return tracks.map((_, i) => selectedTrack(i, all));
  }
  return {preview, selectedTrack, selectedTracks};
}
