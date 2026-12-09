import type { PlaybackRoute } from './mixed-part-route.js';
import { boundPartChannels } from './playback-instruments.js';
import { authoredAttackVelocity, noteVelocityValue } from './playback-note.js';
import { readNotePlayback } from './note-playback.js';
import { recordedVisitVelocities } from './note-playback-controls.js';
import { measureTimeline } from './measure-timeline.js';
import { playbackItinerary } from './playback-traversal.js';
import { playbackNoteOccurrences, playbackRuns } from './playback-clock.js';
import { child } from './xml.js';
import { uiMessage } from '../i18n/ui-message.js';
import type { IndexedScoreNote, indexMusicXml } from './index.js';
import { ScoreError, type ScoreDocument, type ScorePerformanceGroup, type SoundTieSource } from './types.js';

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

export function audibleHead(note: IndexedScoreNote, muted = false) {
  return note.view.kind === 'pitched' && !note.alternate && !note.view.cue &&
    !(readNotePlayback(note.element).muted ?? muted) && authoredAttackVelocity(note, undefined) !== 0;
}

/** Compare the same written heads on each played pass, including staff-local and inherited dynamics. */
export function activatedHeads(before: ReturnType<typeof indexMusicXml>, after: ReturnType<typeof indexMusicXml>,
  changes: ReadonlyMap<string, boolean>) {
  function playing(index: ReturnType<typeof indexMusicXml>) {
    const notes = [...changes].flatMap(([id, muted]) => {
      const note = index.notes.get(id);
      return note && audibleHead(note, muted) ? [note] : [];
    });
    const heard = new Map<string, Set<number>>();
    if (!notes.length) return heard;
    const clock = measureTimeline(index), path = playbackItinerary(clock), runs = playbackRuns(path);
    const visits = playbackNoteOccurrences(index, clock, path, notes);
    for (const {note, traversal, velocity} of recordedVisitVelocities(index, clock, path, runs, visits)) {
      if (velocity === 0) continue;
      const passes = heard.get(note.view.id) ?? new Set<number>();
      passes.add(traversal);
      heard.set(note.view.id, passes);
    }
    return heard;
  }
  const activated = new Set<string>();
  if (!changes.size) return activated;
  const original = playing(before);
  for (const [id, passes] of playing(after)) {
    if ([...passes].some(pass => !original.get(id)?.has(pass))) activated.add(id);
  }
  return activated;
}

type RecordingRoute = Pick<PlaybackRoute, 'owner'> & Partial<Pick<PlaybackRoute, 'track' | 'channel'>>;

/** A written head proves the instrument of a default capture through its actual source binding. */
export function recordedPartInstrumentIds(index: ReturnType<typeof indexMusicXml>, groups: readonly ScorePerformanceGroup[],
  defaults: ReadonlyMap<string, string>, routeForNote: (id: string) => RecordingRoute | undefined) {
  const byId = new Map(groups.map(group => [group.id, group]));
  const routes = new Map<string, { preferred: RecordingRoute; instrumentIds: Set<string> }>();
  for (const part of index.view.parts) {
    const group = byId.get(defaults.get(part.id) ?? '');
    if (!part.requiresNoteInstrument || !group || group.routing) continue;
    if (group.kind === 'clip') {
      routes.set(part.id, { preferred: { owner: group.id }, instrumentIds: new Set() });
    } else {
      const recordedPart = group.parts.find(recorded => recorded.partId === part.id);
      if (recordedPart) routes.set(part.id, {
        preferred: { owner: group.id, track: group.id + ':' + recordedPart.trackId, channel: recordedPart.channel - 1 },
        instrumentIds: new Set(),
      });
    }
  }
  if (!routes.size) return routes;
  for (const { view, alternate } of index.notes.values()) {
    const target = routes.get(view.partId), instrumentId = view.instrumentId;
    if (!target || !instrumentId || view.kind !== 'pitched' || alternate || view.cue || target.instrumentIds.has(instrumentId)) continue;
    const recorded = routeForNote(view.id), {preferred} = target;
    if (recorded?.owner === preferred.owner && (preferred.track === undefined ||
        recorded.track === preferred.track && recorded.channel === preferred.channel)) target.instrumentIds.add(instrumentId);
  }
  return routes;
}

export const playbackBindingKey = (groupId: string, sourceId: string): string => JSON.stringify([groupId, sourceId]);

export interface PlaybackControlScope { partId: string; staff?: number | undefined; instrumentId?: string | undefined }

export function receivesPlaybackControl(note: IndexedScoreNote, scope: PlaybackControlScope): boolean {
  if (note.alternate || note.view.partId !== scope.partId || scope.staff !== undefined && note.view.staff !== scope.staff) return false;
  const instrument = child(note.element, 'instrument')?.getAttribute('id');
  return !scope.instrumentId || !instrument || instrument === scope.instrumentId;
}

/** Index ordinary control scope by recording owner and part before checking staff and instrument. */
export function playbackControlMembers(bindings: ScoreDocument['bindings'], notes: ReadonlyMap<string, IndexedScoreNote>) {
  const byPart = new Map<string, { note: IndexedScoreNote; sourceId: string }[]>();
  const key = (groupId: string, partId: string) => JSON.stringify([groupId, partId]);
  for (const binding of bindings) {
    const note = notes.get(binding.noteId)!;
    if (note.alternate) continue;
    const location = key(binding.source.groupId, note.view.partId);
    const group = byPart.get(location), entry = { note, sourceId: binding.source.sourceId };
    if (group) group.push(entry);
    else byPart.set(location, [entry]);
  }
  return (groupId: string, partId: string) => byPart.get(key(groupId, partId));
}

/** Gather written fragments by their recording identity before resolving playback roles. */
export function playbackBindingMembers(bindings: ScoreDocument['bindings'], index: ReturnType<typeof indexMusicXml>) {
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
export function indexPlaybackBindings(bindings: ScoreDocument['bindings'], index: ReturnType<typeof indexMusicXml>): PlaybackBindings {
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
