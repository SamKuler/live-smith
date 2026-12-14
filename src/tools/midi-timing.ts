import { validate, type Schema } from "@cfworker/json-schema";
import { midiTempoPeriod, type MidiFileSettings, type MidiStartTiming } from "../attachments/midi-file-settings.js";

export const midiStartTimingProperties = {
  tempoBpm: { type: "number", minimum: 60_000_000 / 0xffffff, maximum: 60_000_000,
    description: "Starting tempo in quarter notes per minute. Omit to leave the tempo unspecified." },
  timeSignature: { type: "object", additionalProperties: false, required: ["numerator", "denominator"],
    description: "Starting meter. Omit to leave the meter unspecified.",
    properties: {
      numerator: { type: "integer", minimum: 1, maximum: 255 },
      denominator: { type: "integer", enum: [1, 2, 4, 8, 16, 32] },
    } },
} satisfies Record<keyof MidiStartTiming, Schema>;

export function parseMidiStartTiming({ tempoBpm, timeSignature }: Record<string, unknown>): MidiStartTiming {
  const timing: MidiStartTiming = {};
  if (tempoBpm !== undefined) {
    if (!validate(tempoBpm, midiStartTimingProperties.tempoBpm, "2020-12", {}).valid) {
      throw new Error("Choose a numeric tempoBpm that fits a MIDI tempo event.");
    }
    timing.tempoBpm = tempoBpm as number;
  }
  if (timeSignature !== undefined) {
    if (!validate(timeSignature, midiStartTimingProperties.timeSignature, "2020-12", {}).valid) {
      throw new Error("Provide timeSignature with numerator 1–255 and a power-of-two denominator from 1 to 32.");
    }
    timing.timeSignature = timeSignature as Required<MidiStartTiming>["timeSignature"];
  }
  return timing;
}

/** A new file gets a conductor only for explicitly authored timing. */
export function generatedMidiFile({ tempoBpm, timeSignature }: MidiStartTiming): MidiFileSettings {
  const file: MidiFileSettings = { version: 1, ticksPerQuarterNote: 960, globalEvents: [] };
  if (tempoBpm !== undefined) file.globalEvents.push({ type: "tempo", tick: 0, microsecondsPerQuarterNote: midiTempoPeriod(tempoBpm)! });
  if (timeSignature) file.globalEvents.push({ type: "time_signature", tick: 0, numerator: timeSignature.numerator,
    denominatorPower: Math.log2(timeSignature.denominator), clocksPerMetronomeClick: 24, thirtySecondNotesPerQuarter: 8 });
  return file;
}
