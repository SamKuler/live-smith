import { uiMessage, UiMessageError } from "../../i18n/ui-message.js";

/** Fixed localizable messages with numeric diagnostics for generated MIDI. */
export const interactiveMidiMessages = {
  control_change: "This MIDI contains controller events. Choose a MIDI with notes and a tempo map only.",
  pitch_bend: "This MIDI contains pitch bend. Choose a MIDI with notes and a tempo map only.",
  poly_pressure: "This MIDI contains polyphonic pressure. Choose a MIDI with notes and a tempo map only.",
  channel_pressure: "This MIDI contains channel pressure. Choose a MIDI with notes and a tempo map only.",
  program_change: "This MIDI contains program changes. Choose a MIDI with notes and a tempo map only.",
  sysex: "This MIDI contains SysEx events. Choose a MIDI with notes and a tempo map only.",
  metadata: "This MIDI contains metadata that the tool cannot preserve. Export a notes-only copy with its tempo map.",
  timing_layout: "This MIDI has tempo or meter events outside its conductor track. Export a MIDI with a single global tempo map.",
  timing_length: "This MIDI has a malformed tempo or meter event. Repair the source MIDI before running the tool.",
  release_velocity: "This MIDI contains expressive release velocities. Choose a MIDI with default note releases.",
  note_pairing: "This MIDI contains overlapping same-pitch notes or unmatched note releases. Resolve those notes before running the tool.",
  track_name: "This MIDI has changing, repeated or oversized track names. Use one track name of at most 120 characters at the start of each track.",
  track_limit: "This MIDI expands beyond 32 tracks after channel separation and the tempo track. Choose fewer source parts.",
  precision: "The output timing cannot be represented at the source MIDI resolution. Use whole source ticks for note positions and lengths.",
  map_truncated: "The output ends before the inherited tempo map. Extend the output to include every tempo and meter event.",
  empty: "A saved MIDI artifact must contain at least one note.",
  output: "The output has invalid MIDI notes or timing. Check note ranges, section length and same-pitch overlaps.",
} as const;
export type InteractiveMidiErrorCode = keyof typeof interactiveMidiMessages;
export class InteractiveMidiError extends UiMessageError {
  constructor(readonly code: InteractiveMidiErrorCode, displayMessage = uiMessage(interactiveMidiMessages[code])) {
    super(displayMessage);
    this.name = "InteractiveMidiError";
  }
}
