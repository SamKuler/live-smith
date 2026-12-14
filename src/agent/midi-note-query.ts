export const CLIP_NOTE_PAGE = 128;

const pitch = { type: "integer", minimum: 0, maximum: 127 };
export const midiNoteFilterSchema = {
  type: "object", additionalProperties: false,
  description: "Filter note onsets in source beats from startBeat (inclusive) to endBeat (exclusive). Pitch bounds are inclusive. Set both to the same MIDI pitch for one key.",
  properties: {
    startBeat: { type: "number", minimum: 0 }, endBeat: { type: "number", exclusiveMinimum: 0 },
    minPitch: pitch, maxPitch: pitch,
  },
};

export interface MidiNoteFilter {
  startBeat?: number;
  endBeat?: number;
  minPitch?: number;
  maxPitch?: number;
}

export function parseMidiNoteFilter(value: unknown): MidiNoteFilter {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(key => !Object.hasOwn(midiNoteFilterSchema.properties, key))) {
    throw new Error("Use a noteFilter object with startBeat, endBeat, minPitch or maxPitch.");
  }
  const filter = value as MidiNoteFilter;
  const { startBeat, endBeat, minPitch, maxPitch } = filter;
  if (startBeat !== undefined && (!Number.isFinite(startBeat) || startBeat < 0)) {
    throw new Error("noteFilter.startBeat must be a nonnegative beat.");
  }
  if (endBeat !== undefined && (!Number.isFinite(endBeat) || endBeat <= (startBeat ?? 0))) {
    throw new Error("noteFilter.endBeat must be greater than startBeat (default 0).");
  }
  for (const key of ["minPitch", "maxPitch"] as const) {
    const bound = filter[key];
    if (bound !== undefined && (!Number.isInteger(bound) || bound < pitch.minimum || bound > pitch.maximum)) {
      throw new Error(`noteFilter.${key} must be an integer from 0 to 127.`);
    }
  }
  if (minPitch !== undefined && maxPitch !== undefined && minPitch > maxPitch) {
    throw new Error("noteFilter.minPitch must be less than or equal to maxPitch.");
  }
  return filter;
}

export function matchingMidiNotes<T extends { startTime: number; pitch: number }>(
  notes: readonly T[], filter: MidiNoteFilter = {},
): { note: T; index: number }[] {
  const { startBeat, endBeat, minPitch, maxPitch } = filter;
  const matches: { note: T; index: number }[] = [];
  notes.forEach((note, index) => {
    if (startBeat !== undefined && note.startTime < startBeat || endBeat !== undefined && note.startTime >= endBeat ||
        minPitch !== undefined && note.pitch < minPitch || maxPitch !== undefined && note.pitch > maxPitch) return;
    matches.push({ note, index });
  });
  return matches;
}
