import type { Clip } from "@ableton-extensions/sdk";

const geometryFields = ["endTime", "startMarker", "endMarker", "loopStart", "loopEnd", "looping"] as const;

// Session startTime follows playback. Its endTime already represents the full duration.
export function midiClipGeometryKey(
  clip: Pick<Clip<"1.0.0">, "startTime" | typeof geometryFields[number]>,
  location: "session" | "arrangement" | "take-lane" = "arrangement",
): string {
  const start = location === "session" ? null : clip.startTime;
  return JSON.stringify([start, ...geometryFields.map(field => clip[field])]);
}

interface ClipTiming {
  duration: number; startMarker: number; endMarker: number;
  looping: boolean; loopEnd: number;
}

/** Creation writes section-relative notes directly into the retained source timeline. */
export function midiClipHasAuthoringTiming(
  timing: ClipTiming,
  durationBeats: number,
  looping = timing.looping,
): boolean {
  return Math.abs(timing.duration - durationBeats) < 0.0001 &&
    midiClipMarkersCoverSection(timing, durationBeats, looping);
}

export function midiClipMarkersCoverSection(
  timing: ClipTiming, durationBeats: number, looping = timing.looping,
): boolean {
  return timing.startMarker === 0 &&
    (looping
      ? timing.loopEnd >= durationBeats
      : timing.endMarker >= durationBeats);
}
