/** Source SMF meter events in tick order; array order resolves equal ticks within a track. */
export interface MidiNotationTiming {
  ticksPerQuarterNote: number;
  timeSignatures: {
    tick: number;
    sourceTrackIndex: number;
    numerator: number;
    denominatorPower: number;
  }[];
}

export function isMidiNotationTiming(value: unknown): value is MidiNotationTiming {
  const record = (entry: unknown): entry is Record<string, unknown> => entry !== null && typeof entry === "object" && !Array.isArray(entry);
  const integer = (entry: unknown, minimum: number, maximum: number): entry is number =>
    typeof entry === "number" && Number.isSafeInteger(entry) && entry >= minimum && entry <= maximum;
  if (!record(value) || !integer(value.ticksPerQuarterNote, 1, 32767) ||
      !Array.isArray(value.timeSignatures) || value.timeSignatures.length > 200_000) return false;
  const ticksPerQuarterNote = value.ticksPerQuarterNote;
  let previousTick = 0;
  return value.timeSignatures.every(event => {
    if (!record(event) || !integer(event.tick, previousTick, 100_000 * ticksPerQuarterNote) ||
        !integer(event.sourceTrackIndex, 0, 31) || !integer(event.numerator, 1, 255) ||
        !integer(event.denominatorPower, 0, 255)) return false;
    previousTick = event.tick;
    return true;
  });
}
