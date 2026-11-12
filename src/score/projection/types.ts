import type { MidiNotationTiming } from '../../attachments/midi-notation.js';

/** Performance data is projected for reading without changing its source timing. */
export interface ScoreProjectionInput {
  notes: readonly { pitch: number; startTime: number; duration: number }[];
  durationBeats: number;
  notationTiming?: MidiNotationTiming;
  sourceTrackIndex?: number;
}
