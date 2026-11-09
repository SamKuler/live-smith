import { writeStandardMidi } from "../../attachments/midi-writer.js";
import { isToolMidiSnapshot, type ToolMidiSnapshot } from "../../tools/contracts.js";
import type { ParsedMidiArtifact } from "../../storage/midi-artifacts.js";
import { parseMidiArtifactAuthoringArguments } from "../midi/midi-artifact-authoring.js";

export function validateInteractiveMidi(value: unknown, permanent = false): { snapshot: ToolMidiSnapshot; bytes: Uint8Array } {
  if (!isToolMidiSnapshot(value)) throw new Error("Return note-only MIDI with durationBeats and named tracks containing channel and notes.");
  const { tracks } = parseMidiArtifactAuthoringArguments({ label: "Tool output", tracks: value.tracks });
  if (permanent && !tracks.some(track => track.notes.length)) throw new Error("A saved MIDI artifact must contain at least one note.");
  const bytes = writeStandardMidi({ tracks, durationBeats: value.durationBeats });
  return { snapshot: JSON.parse(JSON.stringify(value)) as ToolMidiSnapshot, bytes };
}

export function interactiveMidiInput(parsed: ParsedMidiArtifact): ToolMidiSnapshot {
  return { durationBeats: parsed.durationBeats, tracks: parsed.parts.map(part => ({
    name: part.sourceTrackName || `Track ${part.sourceTrackIndex + 1}`, channel: part.channel,
    notes: part.notes.map(note => ({ pitch: note.pitch, startTime: note.startTime, duration: note.duration, velocity: note.velocity ?? 100 })),
  })) };
}
