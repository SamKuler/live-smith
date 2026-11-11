import assert from 'node:assert/strict';
import test from 'node:test';
import { assertAuditionCapacity, createAuditionScore } from '../../../src/ui/client/midi-audition-timing.js';
import type { ToolMidiSnapshot } from '../../../src/tools/contracts.js';
const output = (notes = [{ pitch: 60, velocity: 100, startTime: .5, duration: 2 }]): ToolMidiSnapshot => ({ durationBeats: 4, tracks: [{ name: 'Piano', channel: 1, notes }] });
test('tempo integration preserves default before first event, equal-tick order and crossing notes', () => {
  const score = createAuditionScore(output(), { version: 1, ticksPerQuarterNote: 1000, globalEvents: [
    { type: 'tempo', tick: 1000, microsecondsPerQuarterNote: 750000 },
    { type: 'tempo', tick: 1000, microsecondsPerQuarterNote: 1000000 },
    { type: 'tempo', tick: 2000, microsecondsPerQuarterNote: 250000 },
  ] });
  assert.equal(score.notes[0]!.start, .25); assert.equal(score.notes[0]!.end, 1.625);
  assert.equal(score.duration, 2);
  for (const beat of [0, .5, 1, 1.9, 2, 3.7, 4]) assert.ok(Math.abs(score.beatAtSeconds(score.secondsAtBeat(beat)) - beat) < 1e-10);
});
test('voice admission counts release tails, looping wrap and speed without reducing MIDI limits', () => {
  const notes = Array.from({ length: 64 }, () => ({ pitch: 60, velocity: 100, startTime: 0, duration: .2 }));
  const score = createAuditionScore(output(notes));
  assert.doesNotThrow(() => assertAuditionCapacity(score, 1, true));
  assert.throws(() => assertAuditionCapacity(createAuditionScore(output([...notes, notes[0]!])), 1, false), /dense/);
  const tiny = createAuditionScore({ ...output([notes[0]!]), durationBeats: .001 });
  assert.throws(() => assertAuditionCapacity(tiny, 2, true), /dense/);
});
test('long valid MIDI only creates note and tempo events', () => {
  const score = createAuditionScore({ ...output(), durationBeats: 100000 });
  assert.equal(score.duration, 50000); assert.equal(score.notes.length, 1);
});
