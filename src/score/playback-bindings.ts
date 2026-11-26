import { uiMessage } from '../i18n/ui-message.js';
import type { IndexedScoreNote, indexMusicXml } from './index.js';
import { ScoreError, type ScoreDocumentV2 } from './types.js';

interface PlaybackBinding {
  notes: IndexedScoreNote[];
  cue: boolean;
}
export type PlaybackBindings = ReadonlyMap<string, PlaybackBinding>;

export const playbackBindingKey = (groupId: string, sourceId: string): string => JSON.stringify([groupId, sourceId]);

/** A bound source has one playback state for its complete duration and retains its recorded data. */
export function indexPlaybackBindings(bindings: ScoreDocumentV2['bindings'], index: ReturnType<typeof indexMusicXml>): PlaybackBindings {
  const result = new Map<string, PlaybackBinding>();
  for (const { noteId, source } of bindings) {
    const key = playbackBindingKey(source.groupId, source.sourceId), note = index.notes.get(noteId)!;
    const previous = result.get(key);
    if (!previous) {
      result.set(key, { notes: [note], cue: note.view.cue });
      continue;
    }
    if (previous.cue !== note.view.cue) {
      const cue = (note.view.cue ? note : previous.notes[0]!).view;
      throw new ScoreError('invalid-edit', uiMessage('Part {part}, measure {measure}, note {note}: source note {source} has both cue and ordinary segments. Set cue playback on the complete note.', {
        part: cue.partId, measure: cue.measureIndex + 1, note: cue.id, source: source.sourceId,
      }));
    }
    previous.notes.push(note);
  }
  return result;
}
