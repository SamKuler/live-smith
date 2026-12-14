import { AttachmentProcessingError } from "../../attachments/contracts.js";
import { parseStandardMidi } from "../../attachments/midi.js";
import { MidiWriteError, writeStandardMidi } from "../../attachments/midi-writer.js";
import type { MidiFileSettings } from "../../attachments/midi-file-settings.js";
import { isToolMidiSnapshot, type ToolMidiSnapshot } from "../../tools/contracts.js";
import type { ParsedMidiArtifact } from "../../storage/midi-artifacts.js";
import { uiMessage } from "../../i18n/ui-message.js";
import { InteractiveMidiError } from "./interactive-midi-error.js";

export function validateInteractiveMidi(value: unknown, midiFile: MidiFileSettings, permanent = false): { snapshot: ToolMidiSnapshot; bytes: Uint8Array } {
  if (!isToolMidiSnapshot(value)) throw new InteractiveMidiError("output");
  if (permanent && !value.tracks.some(track => track.notes.length)) throw new InteractiveMidiError("empty");
  try {
    const invalidName = value.tracks.findIndex(track => !track.name.length || track.name.length > 120);
    if (invalidName !== -1) throw new InteractiveMidiError("output", uiMessage("Track {track} needs a name of 1–120 characters.", { track: invalidName + 1 }));
    const tracks = value.tracks;
    const bytes = writeStandardMidi({ tracks, durationBeats: value.durationBeats, midiFile });
    // Read the actual encoded ticks so preview and persistence have one timing authority.
    const encoded = parseStandardMidi(bytes, { purpose: "artifact" });
    const noteTracks = encoded.tracks.slice(midiFile.globalEvents.length ? 1 : 0);
    const snapshot: ToolMidiSnapshot = { durationBeats: encoded.durationBeats,
      tracks: noteTracks.map((track, index) => ({ name: track.name!, channel: value.tracks[index]!.channel,
        notes: track.notes.map(note => ({ pitch: note.pitch, velocity: note.velocity,
          startTime: note.startBeat, duration: note.durationBeats! })) })) };
    return { snapshot, bytes };
  } catch (error) {
    if (error instanceof MidiWriteError) throw new InteractiveMidiError("output", error.displayMessage);
    if (error instanceof AttachmentProcessingError) throw new InteractiveMidiError("output");
    throw error;
  }
}

/** Source timing is inherited by the host, independently of fields returned by generate(). */
export function finalizeInteractiveMidi(value: unknown, midiFile: MidiFileSettings, sourceInput: boolean): { snapshot: ToolMidiSnapshot; bytes: Uint8Array } {
  if (!isToolMidiSnapshot(value)) throw new InteractiveMidiError("output");
  const ppq = midiFile.ticksPerQuarterNote;
  if (sourceInput) {
    // Allow only floating point evaluation noise, never a fraction of a source tick.
    const exact = (beat: number) => {
      const tick = beat * ppq;
      return Number.isFinite(tick) && Math.abs(tick - Math.round(tick)) <= 8 * Number.EPSILON * Math.max(1, Math.abs(tick));
    };
    if (!exact(value.durationBeats) || value.tracks.some(track => track.notes.some(note => !exact(note.startTime) || !exact(note.duration)))) throw new InteractiveMidiError("precision");
  }
  if (midiFile.globalEvents.some(event => event.tick > Math.round(value.durationBeats * ppq))) throw new InteractiveMidiError("map_truncated");
  if (value.tracks.length + Number(midiFile.globalEvents.length > 0) > 32) throw new InteractiveMidiError("track_limit");
  // UTF-8 decoding consumes a leading BOM. Canonical names remain stable across Preview and Save.
  const normalized = { ...value, tracks: value.tracks.map((track, index) => ({
    ...track, name: track.name.replace(/^\uFEFF+/u, "") || `Track ${index + 1}`,
  })) };
  return validateInteractiveMidi(normalized, midiFile);
}

/** Inspect verified original bytes before projecting to the algorithm's note-only contract. */
export function interactiveMidiInput(parsed: ParsedMidiArtifact, bytes: Uint8Array): { snapshot: ToolMidiSnapshot; midiFile: MidiFileSettings } {
  const midi = parseStandardMidi(bytes, { purpose: "artifact" });
  const midiFile: MidiFileSettings = { version: 1, ticksPerQuarterNote: midi.ticksPerQuarterNote, globalEvents: [] };
  for (const track of midi.tracks) {
    let names = 0;
    for (const event of track.events) {
      switch (event.type) {
        case "note":
          if (event.releaseVelocity !== 0 && event.releaseVelocity !== 64) throw new InteractiveMidiError("release_velocity");
          break;
        case "tempo": case "time_signature":
          if (event.byteLength !== undefined) throw new InteractiveMidiError("timing_length");
          if (midi.format === 1 && track.index !== 0) throw new InteractiveMidiError("timing_layout");
          midiFile.globalEvents.push(event.type === "tempo"
            ? { type: event.type, tick: event.tick, microsecondsPerQuarterNote: event.microsecondsPerQuarterNote }
            : { type: event.type, tick: event.tick, numerator: event.numerator, denominatorPower: event.denominatorPower,
              clocksPerMetronomeClick: event.clocksPerMetronomeClick, thirtySecondNotesPerQuarter: event.thirtySecondNotesPerQuarter });
          break;
        case "text":
          if (event.textKind !== "track_name") throw new InteractiveMidiError("metadata");
          if (++names > 1 || event.tick !== 0 || event.truncated || event.text.length > 120) throw new InteractiveMidiError("track_name");
          break;
        case "control_change": case "pitch_bend": case "poly_pressure": case "channel_pressure": case "program_change": case "sysex":
          throw new InteractiveMidiError(event.type);
        case "unmatched_note_off": throw new InteractiveMidiError("note_pairing");
        default: throw new InteractiveMidiError("metadata");
      }
    }
    const ends = new Map<number, number>();
    for (const note of [...track.notes].sort((a, b) => a.startTick - b.startTick)) {
      const key = note.channel * 128 + note.pitch;
      if (note.startTick < (ends.get(key) ?? 0)) throw new InteractiveMidiError("note_pairing");
      ends.set(key, note.startTick + note.durationTicks!);
    }
  }
  if (parsed.parts.length + Number(midiFile.globalEvents.length > 0) > 32) throw new InteractiveMidiError("track_limit");
  const snapshot: ToolMidiSnapshot = { durationBeats: parsed.durationBeats, tracks: parsed.parts.map(part => ({
    name: part.sourceTrackName || `Track ${part.sourceTrackIndex + 1}`, channel: part.channel,
    notes: part.notes.map(note => ({ pitch: note.pitch, startTime: note.startTime, duration: note.duration, velocity: note.velocity ?? 100 })),
  })) };
  return { snapshot, midiFile };
}
