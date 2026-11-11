import assert from "node:assert/strict";
import test from "node:test";
import { interactiveMidiInput, finalizeInteractiveMidi } from "../../../src/app/tools/interactive-midi.js";
import { InteractiveMidiError, type InteractiveMidiErrorCode } from "../../../src/app/tools/interactive-midi-error.js";
import { parseMidiArtifact } from "../../../src/storage/midi-artifacts.js";
import { parseStandardMidi } from "../../../src/attachments/midi.js";
import { midiBytes, event, endTrack, meta, midiText, noteTrack } from "../../attachments/support/midi-test-helpers.js";

const admit = (bytes: Uint8Array) => interactiveMidiInput(parseMidiArtifact(bytes), bytes);
const rejects = (code: InteractiveMidiErrorCode, operation: () => unknown) => assert.throws(operation, error => error instanceof InteractiveMidiError && error.code === code);

test("source admission distinguishes unsupported expression, metadata, map layout and note identities", () => {
  const cases: Array<[InteractiveMidiErrorCode, number[]]> = [
    ["release_velocity", [...event(0, 0x90, 60, 90), ...event(480, 0x80, 60, 33), ...endTrack()]],
    ["note_pairing", [...event(0, 0x80, 61, 0), ...noteTrack()]],
    ["metadata", [...meta(0, 0x59, [0, 0]), ...noteTrack()]],
    ["metadata", [...meta(0, 0x7f, [1, 2]), ...noteTrack()]],
    ["track_name", [...midiText(0, 3, "First"), ...midiText(0, 3, "Second"), ...noteTrack()]],
    ["track_name", [...midiText(1, 3, "Late"), ...noteTrack()]],
    ["track_name", [...midiText(0, 3, "a".repeat(121)), ...noteTrack()]],
    ["track_name", [...midiText(0, 3, "a".repeat(5000)), ...noteTrack()]],
    ["timing_length", [...meta(0, 0x51, [7, 161, 32, 1]), ...noteTrack()]],
    ["timing_length", [...meta(0, 0x58, [7, 3, 24, 8, 1]), ...noteTrack()]],
  ];
  for (const [code, track] of cases) rejects(code, () => admit(midiBytes({ tracks: [track] })));
  rejects("timing_layout", () => admit(midiBytes({ tracks: [noteTrack(), [...meta(0, 0x51, [7, 161, 32]), ...endTrack()]] })));
});

test("note-on-zero releases and default explicit releases remain transformable", () => {
  for (const release of [[0x90, 60, 0], [0x80, 60, 0], [0x80, 60, 64]]) {
    const bytes = midiBytes({ division: 32767, tracks: [[...event(1, 0x90, 60, 90), ...event(1, ...release), ...endTrack()]] });
    const input = admit(bytes);
    const final = finalizeInteractiveMidi(input.snapshot, input.midiFile, true);
    const note = parseStandardMidi(final.bytes).tracks[0]!.notes[0]!;
    assert.equal(note.startTick, 1); assert.equal(note.durationTicks, 1); assert.equal(note.releaseVelocity, 0);
  }
});

test("channel projection rejects expanded capacity before execution, including a required conductor", () => {
  const allChannels = Array.from({ length: 16 }, (_, c) => [...event(0, 0x90 + c, 60, 90), ...event(1, 0x80 + c, 60, 0)]).flat();
  rejects("track_limit", () => admit(midiBytes({ tracks: [0, 1, 2].map(() => [...allChannels, ...endTrack()]) })));
  rejects("track_limit", () => admit(midiBytes({ tracks: [[...meta(0, 0x51, [7, 161, 32]), ...endTrack()], ...[0, 1].map(() => [...allChannels, ...endTrack()])] })));
});

test("global map preserves integer payloads, equal-tick order and zero metronome fields", () => {
  const bytes = midiBytes({ division: 1000, tracks: [[...meta(0, 0x58, [7, 3, 0, 0]), ...meta(0, 0x51, [7, 161, 33]),
    ...meta(1, 0x51, [9, 39, 192]), ...meta(0, 0x58, [3, 2, 24, 8]), ...noteTrack({ startTicks: 0, durationTicks: 1000 })]] });
  const input = admit(bytes);
  const final = finalizeInteractiveMidi(input.snapshot, input.midiFile, true);
  assert.deepEqual(parseStandardMidi(final.bytes).tracks[0]!.events, parseStandardMidi(bytes).tracks[0]!.events.filter(e => e.type === "tempo" || e.type === "time_signature"));
  const changed = JSON.parse(JSON.stringify(input.snapshot));
  changed.durationBeats = 0.0005;
  rejects("precision", () => finalizeInteractiveMidi(changed, input.midiFile, true));
  changed.durationBeats = 0;
  rejects("map_truncated", () => finalizeInteractiveMidi(changed, input.midiFile, true));
  changed.durationBeats = input.snapshot.durationBeats; changed.tracks[0].notes[0].duration = 0.0015;
  rejects("precision", () => finalizeInteractiveMidi(changed, input.midiFile, true));
});

test("empty source tracks and individual track tails normalize to output section, while name and channel projection remain stable", () => {
  const input = admit(midiBytes({ tracks: [[...midiText(0, 3, "Empty"), ...endTrack(960)],
    [...midiText(0, 3, "Keys"), ...event(1, 0x91, 60, 90), ...event(1, 0x81, 60, 0), ...endTrack(478)]] }));
  assert.deepEqual(input.snapshot.tracks.map(t => [t.name, t.channel]), [["Keys", 2]]);
  assert.equal(input.snapshot.durationBeats, 2);
  const final = finalizeInteractiveMidi(input.snapshot, input.midiFile, true);
  const parsed = parseStandardMidi(final.bytes);
  assert.equal(parsed.trackCount, 1); assert.equal(parsed.tracks[0]!.durationTicks, 960);
});
