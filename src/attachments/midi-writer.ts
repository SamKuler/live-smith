import type { NoteDescription } from "@ableton-extensions/sdk";
import { Buffer } from "node:buffer";
import { formatUiMessage, uiMessage, type UiMessageDescriptor } from "../i18n/ui-message.js";
import { throwIfAborted } from "../runtime/host.js";
import { isMidiFileSettings, type MidiFileSettings } from "./midi-file-settings.js";
import { AttachmentProcessingError } from "./contracts.js";

export interface MidiWriteTrack {
  name: string;
  /** MIDI channels are numbered 1–16. */
  channel: number;
  notes: readonly Pick<NoteDescription, "pitch" | "startTime" | "duration" | "velocity">[];
}

interface NoteEvent { tick: number; pitch: number; velocity: number; off: boolean }

/** Only writer-owned messages and numeric positions can reach a tool author. */
export class MidiWriteError extends AttachmentProcessingError {
  constructor(readonly displayMessage: UiMessageDescriptor) {
    super("invalid_midi", formatUiMessage(displayMessage));
  }
}

/** Writes SMF format 1 at the supplied resolution. */
export function writeStandardMidi(input: {
  tracks: readonly MidiWriteTrack[];
  durationBeats: number;
  signal?: AbortSignal;
  midiFile: MidiFileSettings;
}): Uint8Array {
  throwIfAborted(input.signal);
  if (!Number.isFinite(input.durationBeats) || input.durationBeats <= 0 || input.durationBeats > 100_000) {
    throw invalid("MIDI durationBeats is {durationBeats}. Choose a positive length of at most 100000 beats.", { durationBeats: input.durationBeats });
  }
  if (!Array.isArray(input.tracks) || input.tracks.length < 1 || input.tracks.length > 32) {
    throw invalid("Choose 1–32 MIDI tracks.");
  }
  const midiFile = input.midiFile;
  if (!isMidiFileSettings(midiFile)) throw invalid("Invalid MIDI file timing settings.");
  const { ticksPerQuarterNote: ppq, globalEvents: globals } = midiFile;
  const trackCount = input.tracks.length + Number(globals.length > 0);
  if (trackCount > 32) throw invalid("MIDI output including its tempo map may contain at most 32 tracks.");
  const endTick = Math.round(input.durationBeats * ppq);
  if (globals.some(event => event.tick > endTick)) throw invalid("MIDI output must include its complete tempo map.");
  if (!endTick) throw invalid("MIDI durationBeats {durationBeats} rounds to zero ticks at {ppq} PPQN. Extend it to at least one tick.", { durationBeats: input.durationBeats, ppq });
  const header = Buffer.alloc(14);
  header.write("MThd"); header.writeUInt32BE(6, 4); header.writeUInt16BE(1, 8);
  header.writeUInt16BE(trackCount, 10); header.writeUInt16BE(ppq, 12);
  const chunks = [header];
  if (globals.length) {
    const body: number[] = [];
    let previous = 0;
    for (const event of globals) {
      body.push(...variableLength(event.tick - previous), 0xff);
      if (event.type === "tempo") {
        const tempo = event.microsecondsPerQuarterNote;
        body.push(0x51, 3, tempo >>> 16, tempo >>> 8 & 255, tempo & 255);
      } else body.push(0x58, 4, event.numerator, event.denominatorPower, event.clocksPerMetronomeClick, event.thirtySecondNotesPerQuarter);
      previous = event.tick;
    }
    body.push(...variableLength(endTick - previous), 0xff, 0x2f, 0);
    const chunk = Buffer.alloc(8);
    chunk.write("MTrk"); chunk.writeUInt32BE(body.length, 4);
    chunks.push(chunk, Buffer.from(body));
  }
  let noteCount = 0;
  for (const [trackIndex, track] of input.tracks.entries()) {
    const trackNumber = trackIndex + 1;
    if (typeof track.name !== "string" || Buffer.byteLength(track.name, "utf8") > 4096 || !Array.isArray(track.notes)) {
      throw invalid("MIDI track {track} requires a UTF-8 name of at most 4096 bytes and a notes array.", { track: trackNumber });
    }
    if (!Number.isInteger(track.channel) || track.channel < 1 || track.channel > 16) {
      throw invalid("MIDI track {track} has channel {channel}. Choose an integer from 1 to 16.", { track: trackNumber, channel: track.channel });
    }
    noteCount += track.notes.length;
    if (noteCount > 4096) throw invalid("MIDI tracks through track {track} contain {count} notes. A MIDI file may contain at most 4096 notes.", { track: trackNumber, count: noteCount });
    const events: NoteEvent[] = [];
    const pitchEnds = new Map<number, { end: number; index: number }>();
    const notes: MidiWriteTrack["notes"] = track.notes;
    const ordered = [...notes.entries()].sort(([, a], [, b]) => a.startTime - b.startTime || a.pitch - b.pitch);
    for (const [noteIndex, note] of ordered) {
      const velocity = note.velocity ?? 100;
      const location = { track: trackNumber, channel: track.channel, note: noteIndex + 1, pitch: note.pitch, start: note.startTime };
      if (!Number.isInteger(note.pitch) || note.pitch < 0 || note.pitch > 127) {
        throw invalid("Track {track}, channel {channel}, note {note} at beat {start} has pitch {pitch}. MIDI notes require an integer pitch of 0–127.", location);
      }
      if (!Number.isInteger(velocity) || velocity < 1 || velocity > 127) {
        throw invalid("Track {track}, channel {channel}, note {note} (pitch {pitch}, beat {start}) has velocity {velocity}. MIDI notes require an integer velocity of 1–127.", { ...location, velocity });
      }
      if (!Number.isFinite(note.startTime) || note.startTime < 0) {
        throw invalid("Track {track}, channel {channel}, note {note} (pitch {pitch}) starts at beat {start}. MIDI notes require a finite startTime of 0 or more.", location);
      }
      if (!Number.isFinite(note.duration) || note.duration <= 0) {
        throw invalid("Track {track}, channel {channel}, note {note} (pitch {pitch}, beat {start}) has duration {duration}. MIDI notes require a positive finite duration.", { ...location, duration: note.duration });
      }
      const start = Math.round(note.startTime * ppq);
      const end = Math.round((note.startTime + note.duration) * ppq);
      if (end <= start) {
        throw invalid("Track {track}, channel {channel}, note {note} (pitch {pitch}, beat {start}, duration {duration}) must span at least one tick at {ppq} PPQN.", { ...location, duration: note.duration, ppq });
      }
      if (end > endTick) {
        throw invalid("Track {track}, channel {channel}, note {note} (pitch {pitch}, beat {start}, duration {duration}) must fit inside {durationBeats} beats. Shorten the note or extend durationBeats.", { ...location, duration: note.duration, durationBeats: input.durationBeats });
      }
      const previous = pitchEnds.get(note.pitch);
      if (previous && start < previous.end) {
        const prior = notes[previous.index]!;
        throw invalid("Track {track}, channel {channel}, pitch {pitch}. Note {note} (beat {start}, duration {duration}) and note {previousNote} (beat {previousStart}, duration {previousDuration}) cannot overlap. Merge them or move one note.", {
          ...location, duration: note.duration, previousNote: previous.index + 1, previousStart: prior.startTime, previousDuration: prior.duration,
        });
      }
      pitchEnds.set(note.pitch, { end, index: noteIndex });
      events.push({ tick: start, pitch: note.pitch, velocity, off: false },
        { tick: end, pitch: note.pitch, velocity: 0, off: true });
    }
    events.sort((a, b) => a.tick - b.tick || Number(b.off) - Number(a.off) || a.pitch - b.pitch);
    const name = Buffer.from(track.name, "utf8");
    const body = [0, 0xff, 0x03, ...variableLength(name.length), ...name];
    let previousTick = 0;
    for (const event of events) {
      body.push(...variableLength(event.tick - previousTick), (event.off ? 0x80 : 0x90) | (track.channel - 1), event.pitch, event.velocity);
      previousTick = event.tick;
    }
    body.push(...variableLength(endTick - previousTick), 0xff, 0x2f, 0);
    const chunk = Buffer.alloc(8);
    chunk.write("MTrk"); chunk.writeUInt32BE(body.length, 4);
    chunks.push(chunk, Buffer.from(body));
  }
  return new Uint8Array(Buffer.concat(chunks));
}

function variableLength(value: number): number[] {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0x0fffffff) throw invalid("A MIDI event delta exceeds the Standard MIDI File limit.");
  const bytes = [value & 0x7f];
  for (let remaining = value >>> 7; remaining; remaining >>>= 7) bytes.unshift((remaining & 0x7f) | 0x80);
  return bytes;
}

function invalid(source: string, values: Record<string, number> = {}): MidiWriteError {
  const safeValues = Object.fromEntries(Object.entries(values).map(([key, value]) =>
    [key, Number.isFinite(value) ? value : typeof value === "number" ? String(value) : "?"]));
  return new MidiWriteError(uiMessage(source, safeValues));
}
