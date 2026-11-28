import { boundPartChannels } from './playback-instruments.js';
import { noteVelocityValue } from './playback-note.js';
import { uiMessage } from '../i18n/ui-message.js';
import type { IndexedScoreNote, indexMusicXml } from './index.js';
import { ScoreError, type ScoreDocumentV2, type ScorePerformanceGroup, type SoundTieSource } from './types.js';

/** Written fragments of a captured note can disagree about its playback role. */
export class PlaybackBindingError extends ScoreError {
  constructor(message: ReturnType<typeof uiMessage>) { super('invalid-edit',message); }
}

export interface PlaybackBinding {
  notes: IndexedScoreNote[];
  cue: boolean;
  alternate: boolean;
}
/** Only a uniform, positive attack on a playing binding supersedes the capture. */
export function linkedAttackVelocity(binding: PlaybackBinding): number | undefined {
  if (binding.alternate || binding.cue) return undefined;
  const value = noteVelocityValue(binding.notes);
  return typeof value === 'number' && value > 0 ? value : undefined;
}
export type PlaybackBindings = ReadonlyMap<string, PlaybackBinding>;

export const playbackBindingKey = (groupId: string, sourceId: string): string => JSON.stringify([groupId, sourceId]);

/** Gather written fragments by their recording identity before resolving playback roles. */
export function playbackBindingMembers(bindings: ScoreDocumentV2['bindings'], index: ReturnType<typeof indexMusicXml>) {
  const groups = new Map<string,{ notes: IndexedScoreNote[]; sourceId: string }>();
  for (const {noteId, source} of bindings) {
    const key = playbackBindingKey(source.groupId, source.sourceId);
    const group = groups.get(key) ?? { notes:[], sourceId:source.sourceId };
    group.notes.push(index.notes.get(noteId)!);
    groups.set(key, group);
  }
  return groups;
}

/** A bound source has one playback state for its complete duration and retains its recorded data. */
export function indexPlaybackBindings(bindings: ScoreDocumentV2['bindings'], index: ReturnType<typeof indexMusicXml>): PlaybackBindings {
  return new Map([...playbackBindingMembers(bindings,index)].map(([key,{notes,sourceId}])=>[key,playbackBinding(notes,sourceId)]));
}

export function playbackBinding(notes: IndexedScoreNote[], sourceId: string): PlaybackBinding {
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
  return {notes, alternate, cue:view.cue};
}

/** A recording owns its bound heads; other heads use the native part's channel fallback. */
export function soundTieSourceReader(bindings: {has(id:string):boolean}, groups:readonly ScorePerformanceGroup[]) {
  const channels = boundPartChannels(groups);
  return (id: string, partId: string): SoundTieSource | undefined =>
    bindings.has(id) ? 'recorded' : channels.get(partId);
}
