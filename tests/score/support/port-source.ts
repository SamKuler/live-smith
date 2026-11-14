import { Buffer } from 'node:buffer';
import { writeMidi } from 'midi-file';
import { performanceNotes, type MidiPerformanceState } from '../../../src/score/midi-performance.js';
import { scorePerformanceView } from '../../../src/score/performance-groups.js';
import type { ScoreDocument } from '../../../src/score/types.js';

export function portSourceBytes(): Uint8Array {
  return Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [[
    { type: 'portPrefix', deltaTime: 0, port: 3 },
    { type: 'programChange', deltaTime: 0, channel: 0, programNumber: 24 },
    { type: 'controller', deltaTime: 0, channel: 0, controllerType: 7, value: 70 },
    { type: 'noteOn', deltaTime: 0, channel: 0, noteNumber: 60, velocity: 91 },
    { type: 'noteOff', deltaTime: 240, channel: 0, noteNumber: 60, velocity: 37 },
    { type: 'portPrefix', deltaTime: 720, port: 4 },
    { type: 'programChange', deltaTime: 0, channel: 0, programNumber: 40 },
    { type: 'controller', deltaTime: 0, channel: 0, controllerType: 7, value: 90 },
    { type: 'noteOn', deltaTime: 240, channel: 0, noteNumber: 67, velocity: 82 },
    { type: 'noteOff', deltaTime: 120, channel: 0, noteNumber: 67, velocity: 44 },
    { type: 'endOfTrack', deltaTime: 2520 },
  ]] }));
}

export function midiPerformance(document: ScoreDocument): MidiPerformanceState {
  const group = scorePerformanceView(document).groups.find(group => group.kind === 'midi');
  if (!group || group.kind !== 'midi') throw new Error('Missing MIDI source');
  return group.performance;
}

/** Decode the actual event stream independently of internal endpoint routing fields. */
export function routedEvents(state: MidiPerformanceState) {
  return state.tracks.map(track => {
    let port = 0;
    return track.events.map(({ id: _id, ...event }) => {
      if (event.kind === 'meta' && event.metaType === 0x21) port = Buffer.from(event.dataBase64, 'base64')[0]!;
      return { ...event, tick: event.tick * 480 / state.ticksPerQuarterNote, port };
    });
  });
}

export function noteValues(state: MidiPerformanceState) {
  return performanceNotes(state).map(({ id: _id, onEventId: _on, offEventId: _off, ...note }) => ({ ...note,
    startTick: note.startTick * 480 / state.ticksPerQuarterNote, endTick: note.endTick * 480 / state.ticksPerQuarterNote }));
}
