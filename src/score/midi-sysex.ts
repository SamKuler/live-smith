import { Buffer } from 'node:buffer';
import { midiPortPrefix, type MidiPerformanceEvent, type MidiPerformanceTrack } from './midi-performance.js';
import { ScoreError } from './types.js';

interface SendPosition { track: MidiPerformanceTrack; index: number; event: MidiPerformanceEvent }

/** Tracks on one port can interleave at a shared tick. Only a single track establishes a definite order. */
export function checkSplitSysEx(tracks: readonly MidiPerformanceTrack[], placed: ReadonlySet<string>) {
  if (!placed.size) return;
  const byPort = new Map<number, SendPosition[]>();
  for (const track of tracks) {
    let port = 0;
    for (const [index,event] of track.events.entries()) {
      port = midiPortPrefix(event) ?? port;
      if (event.kind !== 'sysex' && !placed.has(event.id)) continue;
      const positions = byPort.get(port) ?? [];
      positions.push({track,index,event});
      byPort.set(port, positions);
    }
  }
  for (const positions of byPort.values()) {
    positions.sort((a,b) => a.event.tick - b.event.tick);
    const sends = positions.filter(point => point.event.kind === 'channel');
    if (!sends.length) continue;
    let start: SendPosition | undefined, next = 0;
    for (const point of positions) {
      const {event} = point;
      if (event.kind !== 'sysex') continue;
      if (event.status === 0xf7) {
        if (!start) continue; // Standalone escape.
        while (next < sends.length && sends[next]!.event.tick < start.event.tick) next++;
        for (let i = next; i < sends.length && sends[i]!.event.tick <= event.tick; i++) {
          const send = sends[i]!;
          if (send.track === start.track && send.index < start.index || send.track === point.track && send.index > point.index) continue;
          throw new ScoreError('invalid-edit', 'Choose a position outside the split SysEx message on this MIDI port.');
        }
      }
      start = Buffer.from(event.dataBase64, 'base64').at(-1) === 0xf7 ? undefined : point;
    }
  }
}
