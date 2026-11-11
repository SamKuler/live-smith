/** Host-owned SMF timing, independent of an algorithm's note snapshot. Array order resolves equal ticks. */
export interface MidiFileSettings {
  version: 1;
  ticksPerQuarterNote: number;
  globalEvents: MidiGlobalEvent[];
}
export type MidiGlobalEvent = { tick: number } & (
  | { type: "tempo"; microsecondsPerQuarterNote: number }
  | { type: "time_signature"; numerator: number; denominatorPower: number; clocksPerMetronomeClick: number; thirtySecondNotesPerQuarter: number }
);

export function isMidiFileSettings(value: unknown): value is MidiFileSettings {
  const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
  const integer = (v: unknown, min: number, max: number) => typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;
  if (!record(value) || Object.keys(value).length !== 3 || value.version !== 1 ||
      !integer(value.ticksPerQuarterNote, 1, 32767) || !Array.isArray(value.globalEvents) || value.globalEvents.length > 200_000) return false;
  let previous = 0;
  return value.globalEvents.every(event => {
    if (!record(event) || !integer(event.tick, previous, 100_000 * Number(value.ticksPerQuarterNote))) return false;
    previous = event.tick as number;
    return event.type === "tempo" ? Object.keys(event).length === 3 && integer(event.microsecondsPerQuarterNote, 1, 0xffffff)
      : event.type === "time_signature" && Object.keys(event).length === 6 && integer(event.numerator, 1, 255) &&
        integer(event.denominatorPower, 0, 255) && integer(event.clocksPerMetronomeClick, 0, 255) && integer(event.thirtySecondNotesPerQuarter, 0, 255);
  });
}
