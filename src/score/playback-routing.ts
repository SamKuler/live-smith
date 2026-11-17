import type { Element } from '@xmldom/xmldom';
import { childElements, childText } from './xml.js';
import Fraction from 'fraction.js';
import type { MidiEvent } from 'midi-file';
import { throwIfAborted } from '../runtime/host.js';
import type { PlayedNote } from './midi-export-grace.js';
import type { TimedEvent } from './midi-export.js';
import { ScoreError } from './types.js';

/** Reserve explicit channels before assigning the remaining MusicXML instrument declarations. */
export function declaredInstrumentChannels(list: Element, bound = new Map<string, number>()) {
  const parts = childElements(list, 'score-part'), occupied = new Set<number>();
  for (const part of parts) for (const definition of childElements(part, 'midi-instrument')) {
    const channel = childText(definition, 'midi-channel');
    if (channel !== undefined) occupied.add(Number(channel) - 1);
  }
  const channels = new Map<Element, number>();
  for (const part of parts) {
    const definitions = childElements(part, 'midi-instrument'), fallback = bound.get(part.getAttribute('id')!);
    for (const definition of definitions.length ? definitions : [part]) {
      const explicit = childText(definition, 'midi-channel');
      const channel = explicit !== undefined ? Number(explicit) - 1 : fallback ?? Array.from({ length: 16 }, (_, i) => i).find(i => i !== 9 && !occupied.has(i));
      if (channel !== undefined) { channels.set(definition, channel); occupied.add(channel); }
    }
  }
  return { channels, occupied };
}

/** Allocate independent note lifetimes after their actual instrument routes are resolved. */
export function allocatePlaybackLanes<T extends TimedEvent>(notes: PlayedNote[], controls: T[], occupied: Set<string>, signal?: AbortSignal): void {
  const laneEnds = new Map<string, Fraction>(), extraLanes = new Map<string, number[]>();
  for (const value of controls) if ('channel' in value.event) occupied.add(`${value.port ?? 0}:${value.event.channel}`);
  for (const note of notes) occupied.add(`${note.port}:${note.channel}`);
  for (const note of [...notes].sort((a, b) => a.start.compare(b.start))) {
    throwIfAborted(signal);
    const key = JSON.stringify([note.port, note.channel, note.pitch]), end = laneEnds.get(key);
    const collision = end && end.compare(note.start) > 0;
    if (collision) {
      if (note.instrument.explicit) throw new ScoreError('unsupported-musicxml', 'Overlapping unison notes on an explicit MIDI channel have ambiguous independent note lifetimes.');
      const laneKey = JSON.stringify([note.part, note.port, note.channel]), lanes = extraLanes.get(laneKey) ?? [];
      let channel = lanes.find(channel => !laneEnds.has(JSON.stringify([note.port, channel, note.pitch])) || laneEnds.get(JSON.stringify([note.port, channel, note.pitch]))!.compare(note.start) <= 0);
      if (channel === undefined) {
        channel = Array.from({ length: 16 }, (_, i) => i).find(value => value !== 9 && !occupied.has(`${note.port}:${value}`));
        if (channel === undefined) throw new ScoreError('unsupported-musicxml', 'Independent unison playback has exhausted MIDI channels.');
        occupied.add(`${note.port}:${channel}`); lanes.push(channel); extraLanes.set(laneKey, lanes);
        for (const event of controls.filter(value => value.part === note.part && (value.port ?? note.port) === note.port && 'channel' in value.event && value.event.channel === note.channel && value.event.type !== 'noteOn' && value.event.type !== 'noteOff')) {
          controls.push({ ...event, event: { ...event.event, channel } as MidiEvent });
        }
      }
      note.channel = channel;
    }
    laneEnds.set(JSON.stringify([note.port, note.channel, note.pitch]), note.end);
  }
}
