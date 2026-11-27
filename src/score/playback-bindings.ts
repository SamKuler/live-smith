import { uiMessage } from '../i18n/ui-message.js';
import type { IndexedScoreNote, indexMusicXml } from './index.js';
import { ScoreError, type ScoreDocumentV2 } from './types.js';

/** Written fragments of a captured note can disagree about its playback role. */
export class PlaybackBindingError extends ScoreError {
  constructor(message: ReturnType<typeof uiMessage>) { super('invalid-edit',message); }
}

interface PlaybackBinding {
  notes: IndexedScoreNote[];
  cue: boolean;
  alternate: boolean;
}
export type PlaybackBindings = ReadonlyMap<string, PlaybackBinding>;

export const playbackBindingKey = (groupId: string, sourceId: string): string => JSON.stringify([groupId, sourceId]);

/** A bound source has one playback state for its complete duration and retains its recorded data. */
export function indexPlaybackBindings(bindings: ScoreDocumentV2['bindings'], index: ReturnType<typeof indexMusicXml>): PlaybackBindings {
  const groups = new Map<string,{ notes: IndexedScoreNote[]; sourceId: string }>();
  for (const {noteId, source} of bindings) {
    const key = playbackBindingKey(source.groupId, source.sourceId);
    const group = groups.get(key) ?? { notes:[], sourceId:source.sourceId };
    group.notes.push(index.notes.get(noteId)!);
    groups.set(key, group);
  }
  const result = new Map<string,PlaybackBinding>();
  for (const [key, {notes, sourceId}] of groups) {
    const {alternate, view} = notes[0]!;
    const mixed = notes.find(note => note.alternate !== alternate);
    if (mixed) {
      throw new PlaybackBindingError(uiMessage('Part {part}, measure {measure}, staff {staff}, note {note}: source note {source} spans alternate and playing staves.', {
        part:mixed.view.partId, measure:mixed.view.measureIndex + 1, staff:mixed.view.staff, note:mixed.view.id, source:sourceId,
      }));
    }
    if (!alternate && notes.some(note => note.view.cue !== view.cue)) {
      const cue = notes.find(note => note.view.cue)!.view;
      throw new PlaybackBindingError(uiMessage('Part {part}, measure {measure}, note {note}: source note {source} has both cue and ordinary segments. Set cue playback on the complete note.', {
        part:cue.partId, measure:cue.measureIndex + 1, note:cue.id, source:sourceId,
      }));
    }
    result.set(key,{notes, alternate, cue:view.cue});
  }
  return result;
}
