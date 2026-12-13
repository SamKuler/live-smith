import { FULL_SCORE_LAYOUT_ID } from './layouts.js';
import type { ScoreControlTrack, ScoreMidiControlQuery, ScoreMidiControlScope } from './midi-control-types.js';
import { hasMidiTracks, inspectMidiControls } from './midi-controls.js';
import { notationControlLayout } from './notation-control-tracks.js';
import { midiPortPrefix, type MidiPerformanceTrack } from './midi-performance.js';
import { editableScoreSource, type ScoreOwnerDocument } from './project.js';
import { ScoreError, type ScoreDocument } from './types.js';

export function hasOwnerMidiTracks(owner: ScoreOwnerDocument, sourceId?: string, layoutId?: string): boolean {
  if (layoutId !== undefined && layoutId !== FULL_SCORE_LAYOUT_ID) return false;
  if (owner.version === 3 && sourceId === undefined) return false;
  return hasMidiTracks(editableScoreSource(owner, sourceId));
}

export function inspectOwnerMidiControls(owner: ScoreOwnerDocument, query: ScoreMidiControlQuery, scope: ScoreMidiControlScope = {}) {
  if (scope.layoutId !== undefined && scope.sourceId !== undefined)
    throw new ScoreError('invalid-edit', 'Choose a score source or a score layout.');
  if (scope.layoutId !== undefined && scope.layoutId !== FULL_SCORE_LAYOUT_ID)
    throw new ScoreError('invalid-edit', 'Open the full score or its MIDI source to access MIDI events.');
  return inspectMidiControls(editableScoreSource(owner, scope.sourceId), query);
}

// A single controller can reach another track or a written part with no recorded notes.
export function midiControlImpact(previous: ScoreDocument, candidate: ScoreDocument) {
  const controlAddresses = new Set<string>();
  if (previous.controlTracks !== candidate.controlTracks) {
    // The physical destination of a written instrument is allocated per output layout.
    const { routes } = notationControlLayout(previous);
    const controlInstruments = new Map<string,Set<string>>();
    const record = (partId:string, channel:number) => {
      const instruments = controlInstruments.get(partId) ?? new Set<string>();
      instruments.add(routes.get(partId)!.get(channel)!.instrumentId);
      controlInstruments.set(partId,instruments);
    };
    const remaining = new Map<ScoreControlTrack['events'][number],string>();
    for (const track of previous.controlTracks ?? []) for (const event of track.events) remaining.set(event,track.partId);
    for (const track of candidate.controlTracks ?? []) for (const event of track.events) {
      if (!remaining.delete(event)) record(track.partId,event.channel);
    }
    for (const [event,partId] of remaining) record(partId,event.channel);
    return { controlAddresses, controlInstruments };
  }
  function recordChanged(track: MidiPerformanceTrack, other: MidiPerformanceTrack) {
    const unchanged = new Set(other.events);
    let port = 0;
    for (const event of track.events) {
      port = midiPortPrefix(event) ?? port;
      if (event.kind === 'channel' && !unchanged.has(event)) {
        controlAddresses.add(port + ':' + (event.status & 15));
        controlAddresses.add(port + ':sysex');
      }
    }
  }
  for (const [index, group] of candidate.groups.entries()) {
    const original = previous.groups[index]!;
    if (group === original || group.kind !== 'midi' || original.kind !== 'midi') continue;
    for (const [i, track] of group.performance.tracks.entries()) {
      const before = original.performance.tracks[i]!;
      if (track === before) continue;
      recordChanged(before, track);
      recordChanged(track, before);
    }
  }
  return { controlAddresses };
}
