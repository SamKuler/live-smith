import assert from 'node:assert/strict';
import test from 'node:test';
import { createStaffScorePage, StaffScoreError, type StaffScoreEvent, type StaffScoreGrid, type StaffScoreMeasure } from '../../../src/ui/client/notation/score.js';
import type { MidiPianoRollData } from '../../../src/ui/client/midi-piano-roll.js';

const note = (pitch: number, startTime: number, duration: number) => ({ pitch, startTime, duration });
function page(data: MidiPianoRollData, grid: StaffScoreGrid = 'auto', startBeat = 0, barCount = 2) {
  return createStaffScorePage(data, { grid, startBeat, barCount });
}
function close(actual: number, expected: number) { assert.ok(Math.abs(actual - expected) < 1e-7, `${actual} != ${expected}`); }
function assertRhythm(data: ReturnType<typeof page>) {
  const values = { w: 4, h: 2, q: 1, '8': .5, '16': .25, '32': .125, '64': .0625 };
  for (const measure of data.measures) for (const { events: staff } of measure.voices) {
    let end = measure.startBeat;
    for (const event of staff) {
      close(event.startBeat, end);
      const ratio = event.tuplet ? event.tuplet.notesOccupied / event.tuplet.numNotes : 1;
      close(event.durationBeats, values[event.duration] * (2 - 2 ** -event.dots) * ratio);
      end += event.durationBeats;
    }
    close(end, measure.endBeat);
  }
}
function sounding(events: StaffScoreEvent[]) { return events.filter(event => event.pitches.length > 0); }
function staffEvents(measure: StaffScoreMeasure, clef: 'treble' | 'bass') { return measure.voices.filter(voice => voice.clef === clef).flatMap(voice => voice.events); }
function projectionWork(data: ReturnType<typeof page>): number {
  const events = data.measures.flatMap(measure => measure.voices.flatMap(voice => voice.events));
  return events.reduce((total, event) => total + 1 + event.pitches.length + event.pitches.filter(pitch => pitch.tieFromPrevious).length, 0)
    + data.measures.at(-1)!.voices.map(voice => voice.events)
      .reduce((total, staff) => total + (staff.at(-1)?.pitches.filter(pitch => pitch.tieToNext).length ?? 0), 0);
}
function timing(events: { tick: number; sourceTrackIndex: number; numerator: number; denominatorPower: number }[]) {
  return { ticksPerQuarterNote: 480, timeSignatures: events };
}

test('default 4/4 projection groups a chord, separates bass and fills all rests with legal durations', () => {
  const data = page({ durationBeats: 4, notes: [note(60, 0, 1), note(64, 0, 1), note(48, 1, 2)] });
  assert.equal(data.measures.length, 1); assert.equal(data.measures[0]!.numerator, 4); assert.equal(data.measures[0]!.denominator, 4);
  assert.deepEqual(sounding(staffEvents(data.measures[0]!, 'treble'))[0]!.pitches.map(pitch => pitch.pitch), [60, 64]);
  assert.deepEqual(sounding(staffEvents(data.measures[0]!, 'bass'))[0]!.pitches.map(pitch => pitch.pitch), [48]);
  assert.equal(data.usesTreble, true); assert.equal(data.usesBass, true);
  assert.equal(data.quantized, false); assert.equal(data.grid, '1/16'); assertRhythm(data);
});

test('source time signatures change real measure length and number', () => {
  const data = page({ durationBeats: 10, notes: [note(60, 0, 10)], notationTiming: timing([
    { tick: 0, sourceTrackIndex: 0, numerator: 3, denominatorPower: 2 },
    { tick: 2880, sourceTrackIndex: 0, numerator: 6, denominatorPower: 3 },
  ]) }, 'auto', 0, 4);
  assert.deepEqual(data.measures.map(measure => [measure.number, measure.startBeat, measure.endBeat, measure.numerator, measure.denominator]),
    [[1, 0, 3, 3, 4], [2, 3, 6, 3, 4], [3, 6, 9, 6, 8], [4, 9, 12, 6, 8]]);
  assertRhythm(data);
});

test('selected track meter takes priority, then conductor, then first source with a meter', () => {
  const notationTiming = timing([{ tick: 0, sourceTrackIndex: 3, numerator: 5, denominatorPower: 3 },
    { tick: 0, sourceTrackIndex: 0, numerator: 3, denominatorPower: 2 }]);
  assert.equal(page({ durationBeats: 4, notes: [], notationTiming, sourceTrackIndex: 3 }).measures[0]!.numerator, 5);
  assert.equal(page({ durationBeats: 4, notes: [], notationTiming, sourceTrackIndex: 2 }).measures[0]!.numerator, 3);
  assert.equal(page({ durationBeats: 4, notes: [], notationTiming: timing([notationTiming.timeSignatures[0]!]) }).measures[0]!.numerator, 5);
});

test('local track meter inherits prior conductor timing and later conductor changes remain effective', () => {
  const notationTiming = timing([
    { tick: 0, sourceTrackIndex: 0, numerator: 3, denominatorPower: 2 },
    { tick: 2880, sourceTrackIndex: 1, numerator: 5, denominatorPower: 2 },
    { tick: 5280, sourceTrackIndex: 0, numerator: 2, denominatorPower: 2 },
  ]);
  const data = page({ durationBeats: 13, notes: [], notationTiming, sourceTrackIndex: 1 }, 'auto', 0, 4);
  assert.deepEqual(data.measures.map(measure => [measure.startBeat, measure.endBeat, measure.numerator]),
    [[0, 3, 3], [3, 6, 3], [6, 11, 5], [11, 13, 2]]);
  assertRhythm(data);
});

test('local meter overrides conductor at equal ticks regardless of cross-track array order', () => {
  const local = { tick: 2880, sourceTrackIndex: 1, numerator: 5, denominatorPower: 2 };
  const conductor = { tick: 2880, sourceTrackIndex: 0, numerator: 4, denominatorPower: 2 };
  for (const simultaneous of [[local, conductor], [conductor, local], [{ ...conductor, denominatorPower: 7 }, local]]) {
    const data = page({ durationBeats: 11, notes: [], sourceTrackIndex: 1, notationTiming: timing([
      { tick: 0, sourceTrackIndex: 0, numerator: 3, denominatorPower: 2 }, ...simultaneous,
    ]) }, 'auto', 0, 3);
    assert.deepEqual(data.measures.map(measure => [measure.startBeat, measure.endBeat, measure.numerator]), [[0, 3, 3], [3, 6, 3], [6, 11, 5]]);
    assertRhythm(data);
  }
});

test('same tick meter events use their final source event and off-bar changes retain the partial measure', () => {
  const data = page({ durationBeats: 5, notes: [], notationTiming: timing([
    { tick: 960, sourceTrackIndex: 0, numerator: 5, denominatorPower: 2 },
    { tick: 960, sourceTrackIndex: 0, numerator: 3, denominatorPower: 2 },
  ]) });
  assert.deepEqual(data.measures.map(measure => [measure.startBeat, measure.endBeat, measure.numerator]), [[0, 2, 4], [2, 5, 3]]);
  assertRhythm(data);
});

test('sustains split at barlines and preserve partial ties on both page edges', () => {
  const source = { durationBeats: 12, notes: [note(60, 0, 12)] };
  const data = page(source, 'auto', 4, 1);
  const event = sounding(staffEvents(data.measures[0]!, 'treble'))[0]!;
  assert.equal(event.duration, 'w'); assert.equal(event.pitches[0]!.tieFromPrevious, true); assert.equal(event.pitches[0]!.tieToNext, true);
  assert.equal(data.previousStartBeat, 0); assert.equal(data.nextStartBeat, 8); assertRhythm(data);
});

test('offbeat sustains expose the next quarter boundary and tie the display fragments', () => {
  const data = page({ durationBeats: 4, notes: [note(60, .25, 3.75)] });
  const events = sounding(staffEvents(data.measures[0]!, 'treble'));
  assert.deepEqual(events.map(event => [event.startBeat, event.durationBeats]), [[.25, .75], [1, 1], [2, 2]]);
  assert.equal(events[0]!.pitches[0]!.tieToNext, true); assert.equal(events[1]!.pitches[0]!.tieFromPrevious, true);
  assertRhythm(data);
});

test('4/4 uses a half tied to a dotted quarter for 3.5 beats while keeping a direct dotted half for 3 beats', () => {
  const divided = page({ durationBeats: 4, notes: [note(60, 0, 3.5)] });
  const events = sounding(staffEvents(divided.measures[0]!, 'treble'));
  assert.deepEqual(events.map(event => [event.duration, event.dots, event.durationBeats]), [['h', 0, 2], ['q', 1, 1.5]]);
  assert.equal(events[0]!.pitches[0]!.tieToNext, true); assert.equal(events[1]!.pitches[0]!.tieFromPrevious, true);
  const direct = page({ durationBeats: 4, notes: [note(60, 0, 3)] });
  assert.deepEqual(sounding(staffEvents(direct.measures[0]!, 'treble')).map(event => [event.duration, event.dots]), [['h', 1]]);
  assertRhythm(divided); assertRhythm(direct);
});

test('3/4 and 6/8 full-bar notes retain direct dotted halves and 6/8 weak positions split at the compound group', () => {
  for (const [numerator, denominatorPower] of [[3, 2], [6, 3]]) {
    const data = page({ durationBeats: 6, notes: [note(60, 3, 3)], notationTiming: timing([
      { tick: 0, sourceTrackIndex: 0, numerator: numerator!, denominatorPower: denominatorPower! },
    ]) }, 'auto', 3, 1);
    assert.deepEqual(sounding(staffEvents(data.measures[0]!, 'treble')).map(event => [event.duration, event.dots]), [['h', 1]]);
    assertRhythm(data);
  }
  const compound = page({ durationBeats: 3, notes: [note(60, .5, 1.5)], notationTiming: timing([
    { tick: 0, sourceTrackIndex: 0, numerator: 6, denominatorPower: 3 },
  ]) });
  assert.deepEqual(sounding(staffEvents(compound.measures[0]!, 'treble')).map(event => [event.startBeat, event.durationBeats]), [[.5, 1], [1.5, .5]]);
  assertRhythm(compound);
  const groupedHalf = page({ durationBeats: 3, notes: [note(60, 0, 2)], notationTiming: timing([
    { tick: 0, sourceTrackIndex: 0, numerator: 6, denominatorPower: 3 },
  ]) });
  assert.deepEqual(sounding(staffEvents(groupedHalf.measures[0]!, 'treble')).map(event => [event.duration, event.dots, event.durationBeats]), [['q', 1, 1.5], ['8', 0, .5]]);
  assertRhythm(groupedHalf);
});

test('3/8 bar-relative timing keeps the second full measure as one dotted quarter', () => {
  const data = page({ durationBeats: 3, notes: [note(60, 1.5, 1.5)], notationTiming: timing([
    { tick: 0, sourceTrackIndex: 0, numerator: 3, denominatorPower: 3 },
  ]) }, 'auto', 1.5, 1);
  assert.equal(data.measures[0]!.startBeat, 1.5);
  assert.deepEqual(sounding(staffEvents(data.measures[0]!, 'treble')).map(event => [event.duration, event.dots, event.durationBeats]), [['q', 1, 1.5]]);
  assertRhythm(data);
});

test('compound grouping scales three-plus-one denominator units across supported meters', () => {
  for (const numerator of [6, 12]) for (const denominatorPower of [2, 3, 4, 5]) {
    const unit = 4 / 2 ** denominatorPower;
    const data = page({ durationBeats: numerator * unit, notes: [note(60, 0, 4 * unit)], notationTiming: timing([
      { tick: 0, sourceTrackIndex: 0, numerator, denominatorPower },
    ]) }, 'auto', 0, 1);
    const events = sounding(staffEvents(data.measures[0]!, 'treble'));
    assert.deepEqual(events.map(event => event.durationBeats), [3 * unit, unit]);
    assert.equal(events[0]!.pitches[0]!.tieToNext, true);
    assert.equal(events[1]!.pitches[0]!.tieFromPrevious, true);
    assert.ok(events.every(event => event.dots <= 1));
    assertRhythm(data);
  }
});

test('metrical splits tie a cross-bar sustain while preserving an equal-pitch new attack', () => {
  const data = page({ durationBeats: 8, notes: [note(60, 0, 4.5), note(60, 4.5, 1)] });
  const first = sounding(staffEvents(data.measures[0]!, 'treble'))[0]!, second = sounding(staffEvents(data.measures[1]!, 'treble'));
  assert.equal(first.pitches[0]!.tieToNext, true); assert.equal(second[0]!.pitches[0]!.tieFromPrevious, true);
  assert.equal(second[0]!.pitches[0]!.tieToNext, false); assert.equal(second[1]!.pitches[0]!.tieFromPrevious, false);
  assert.ok(data.measures.every(measure => measure.voices.flatMap(voice => voice.events).every(event => event.dots <= 1)));
  assertRhythm(data);
});

test('consecutive equal pitches preserve attacks and never become a tie', () => {
  const data = page({ durationBeats: 4, notes: [note(60, 0, 1), note(60, 1, 1)] });
  const events = sounding(staffEvents(data.measures[0]!, 'treble'));
  assert.equal(events.length, 2);
  assert.deepEqual(events.map(event => [event.pitches[0]!.sourceIndices, event.pitches[0]!.tieFromPrevious, event.pitches[0]!.tieToNext]),
    [[[0], false, false], [[1], false, false]]);
});

test('a sustained accompaniment stays one whole note beside an independent eighth-note melody', () => {
  const notes = [note(60, 0, 4), ...Array.from({ length: 8 }, (_, index) => note(72 + index, index / 2, .5))];
  const snapshot = JSON.stringify(notes);
  const data = page({ durationBeats: 4, notes });
  assert.equal(data.measures[0]!.voices.length, 2);
  const held = data.measures[0]!.voices.find(voice => voice.events.some(event => event.pitches.some(pitch => pitch.sourceIndices.includes(0))))!;
  assert.deepEqual(sounding(held.events).map(event => [event.duration, event.durationBeats]), [['w', 4]]);
  const melody = data.measures[0]!.voices.find(voice => voice.id !== held.id)!;
  assert.equal(sounding(melody.events).length, 8);
  assert.ok(data.measures[0]!.voices.every(voice => voice.events.every(event => event.pitches.every(pitch => !pitch.tieToNext && !pitch.tieFromPrevious))));
  assert.equal(JSON.stringify(notes), snapshot); assertRhythm(data);
});

test('stable voices continue near their previous pitch and keep independent rests and cross-bar ties', () => {
  const notes = [note(60, 0, 1), note(84, 0, 2), note(62, 2, 1), note(86, 2, 3)];
  const data = page({ durationBeats: 8, notes });
  const owner = (index: number) => data.measures[0]!.voices.find(voice => voice.events.some(event => event.pitches.some(pitch => pitch.sourceIndices.includes(index))))!.id;
  assert.equal(owner(0), owner(2)); assert.equal(owner(1), owner(3)); assert.notEqual(owner(0), owner(1));
  const upper = data.measures[0]!.voices.find(voice => voice.id === owner(3))!;
  assert.equal(sounding(upper.events).at(-1)!.pitches[0]!.tieToNext, true);
  const continued = data.measures[1]!.voices.find(voice => voice.id === upper.id)!;
  assert.equal(sounding(continued.events)[0]!.pitches[0]!.tieFromPrevious, true);
  const lower = data.measures[0]!.voices.find(voice => voice.id === owner(0))!;
  assert.ok(lower.events.some(event => event.startBeat === 1 && event.pitches.length === 0));
  assertRhythm(data);
});

test('four overlapping rhythmic voices per staff are supported and a fifth returns controlled feedback', () => {
  const notes = Array.from({ length: 5 }, (_, index) => note(60 + index, 0, 1 - index / 8));
  const supported = page({ durationBeats: 4, notes: notes.slice(0, 4) });
  assert.equal(supported.measures[0]!.voices.length, 4); assertRhythm(supported);
  assert.throws(() => page({ durationBeats: 4, notes }), /more than four independent voices/);
});

test('voice IDs are unique across clefs and stable across pages and input ordering', () => {
  const notes = [note(60, 0, 8), note(76, 0, 1), note(78, 4, 1), note(48, 0, 8), note(52, 0, 1), note(54, 4, 1)];
  const first = page({ durationBeats: 8, notes }, 'auto', 0, 1), next = page({ durationBeats: 8, notes }, 'auto', 4, 1);
  const ids = first.measures[0]!.voices.map(voice => voice.id);
  assert.equal(new Set(ids).size, 4);
  assert.deepEqual(next.measures[0]!.voices.map(voice => [voice.id, voice.clef]), first.measures[0]!.voices.map(voice => [voice.id, voice.clef]));
  const ownership = (data: ReturnType<typeof page>) => data.measures[0]!.voices.flatMap(voice => sounding(voice.events)
    .flatMap(event => event.pitches.map(pitch => [pitch.pitch, voice.id]))).sort((a, b) => a[0]! - b[0]!);
  assert.deepEqual(ownership(page({ durationBeats: 8, notes: [...notes].reverse() }, 'auto', 0, 1)), ownership(first));
  assertRhythm(first); assertRhythm(next);
});

test('overlapping equal pitches with different rhythms remain in independent voices and retain source indices', () => {
  const data = page({ durationBeats: 4, notes: [note(60, 0, 1), note(60, 0, 2)] });
  const events = sounding(staffEvents(data.measures[0]!, 'treble'));
  assert.equal(data.measures[0]!.voices.length, 2);
  assert.deepEqual(events.map(event => [event.durationBeats, event.pitches[0]!.sourceIndices]), [[2, [1]], [1, [0]]]);
  assert.ok(events.every(event => !event.pitches[0]!.tieToNext && !event.pitches[0]!.tieFromPrevious));
  assertRhythm(data);
});

test('explicit quantization changes only display timing and marks the page', () => {
  const notes = Object.freeze([Object.freeze(note(60, .11, .19))]);
  const data = page({ durationBeats: 4, notes }, '1/16');
  const event = sounding(staffEvents(data.measures[0]!, 'treble'))[0]!;
  close(event.startBeat, 0); close(event.durationBeats, .25); assert.equal(data.quantized, true);
  assert.deepEqual(notes, [note(60, .11, .19)]); assertRhythm(data);
});

test('default and focused pages locate the displayed first note after quantization crosses a barline', () => {
  const source = { durationBeats: 8, notes: [note(60, 3.99, .25)] };
  const projected = createStaffScorePage(source, { grid: 'auto', barCount: 1 });
  assert.equal(projected.firstNoteBeat, 4); assert.equal(projected.measures[0]!.startBeat, 4);
  assert.equal(sounding(staffEvents(projected.measures[0]!, 'treble'))[0]!.startBeat, 4);
  const focused = createStaffScorePage(source, { grid: 'auto', barCount: 1, startBeat: undefined });
  assert.equal(sounding(staffEvents(focused.measures[0]!, 'treble')).length, 1);
  const introduction = createStaffScorePage(source, { grid: 'auto', barCount: 1, startBeat: 0 });
  assert.equal(introduction.measures[0]!.startBeat, 0); assert.equal(sounding(staffEvents(introduction.measures[0]!, 'treble')).length, 0);
  const explicitFocus = createStaffScorePage(source, { grid: 'auto', barCount: 1, startBeat: introduction.firstNoteBeat! });
  assert.equal(sounding(staffEvents(explicitFocus.measures[0]!, 'treble')).length, 1);
  assert.deepEqual(source.notes, [note(60, 3.99, .25)]); assertRhythm(projected); assertRhythm(introduction);
});

test('auto preserves genuine 32nd notes and chooses a coarser exact grid for straight 16ths', () => {
  const fine = page({ durationBeats: 4, notes: [note(60, .125, .125)] });
  assert.equal(fine.grid, '1/32'); assert.equal(fine.quantized, false);
  const event = sounding(staffEvents(fine.measures[0]!, 'treble'))[0]!;
  close(event.startBeat, .125); close(event.durationBeats, .125); assert.equal(event.duration, '32'); assertRhythm(fine);
  assert.equal(page({ durationBeats: 4, notes: [note(60, .25, .25)] }).grid, '1/16');
});

test('auto recognizes eighth triplets as a real tuplet group with exact quarter-beat total', () => {
  const data = page({ durationBeats: 4, notes: [0, 1, 2].map(index => note(60 + index, index / 3, 1 / 3)) });
  assert.equal(data.grid, 'triplet'); assert.equal(data.quantized, false);
  const events = sounding(staffEvents(data.measures[0]!, 'treble'));
  assert.equal(events.length, 3);
  assert.equal(new Set(events.map(event => event.tuplet!.groupId)).size, 1);
  assert.ok(events.every(event => event.duration === '8' && event.tuplet?.numNotes === 3 && event.tuplet.notesOccupied === 2));
  close(events.reduce((total, event) => total + event.durationBeats, 0), 1); assertRhythm(data);
});

test('triplet mode combines complete sustained beats and rests into ordinary durations', () => {
  const data = page({ durationBeats: 8, notes: [note(60, 0, 4)] }, 'triplet');
  assert.deepEqual(staffEvents(data.measures[0]!, 'treble').map(event => [event.duration, event.tuplet, event.pitches.length]), [['w', undefined, 1]]);
  assert.deepEqual(staffEvents(data.measures[1]!, 'treble').map(event => [event.duration, event.tuplet, event.pitches.length]), [['w', undefined, 0]]);
  assertRhythm(data);
});

test('a held quarter stays intact while a second voice contains a triplet and a repeated-pitch attack', () => {
  const data = page({ durationBeats: 4, notes: [note(60, 0, 1), note(64, 1 / 3, 1 / 3), note(60, 2 / 3, 1 / 3)] }, 'triplet');
  const voices = data.measures[0]!.voices;
  const sustained = voices.find(voice => voice.events.some(event => event.pitches.some(pitch => pitch.sourceIndices.includes(0))))!;
  assert.deepEqual(sounding(sustained.events).map(event => [event.duration, event.durationBeats, event.tuplet]), [['q', 1, undefined]]);
  const melody = voices.find(voice => voice.id !== sustained.id)!;
  assert.equal(melody.events.filter(event => event.tuplet).length, 3);
  assert.deepEqual(sounding(melody.events).map(event => event.pitches[0]!.sourceIndices), [[1], [2]]);
  assert.ok(voices.every(voice => voice.events.every(event => event.pitches.every(pitch => !pitch.tieFromPrevious && !pitch.tieToNext))));
  assertRhythm(data);
});

test('large empty introductions use arithmetic measure location and finite page navigation', () => {
  const source = { durationBeats: 100008, notes: [note(60, 100000, 1)] };
  const first = page(source, 'auto', 0, 2);
  assert.equal(first.measures.length, 2); assert.equal(first.firstNoteBeat, 100000); assert.equal(first.nextStartBeat, 8);
  const focused = page(source, 'auto', first.firstNoteBeat!, 2);
  assert.deepEqual(focused.measures.map(measure => [measure.number, measure.startBeat]), [[25001, 100000], [25002, 100004]]);
  assert.equal(focused.previousStartBeat, 99992); assert.equal(focused.nextStartBeat, null); assertRhythm(focused);
});

test('4096 simultaneous source notes retain every source index in a bounded chord projection', () => {
  const notes = Array.from({ length: 4096 }, (_, index) => note(36 + index % 60, 0, 1));
  const snapshot = JSON.stringify(notes);
  const data = page({ durationBeats: 4, notes });
  const sources = data.measures.flatMap(measure => measure.voices.flatMap(voice => voice.events)
    .flatMap(event => event.pitches.flatMap(pitch => pitch.sourceIndices)));
  assert.equal(sources.length, notes.length); assert.equal(new Set(sources).size, notes.length);
  assert.equal(JSON.stringify(notes), snapshot); assertRhythm(data);
});

test('unsupported meter precision produces explicit display errors while long sparse measures stay bounded', () => {
  assert.throws(() => page({ durationBeats: 4, notes: [], notationTiming: timing([
    { tick: 0, sourceTrackIndex: 0, numerator: 4, denominatorPower: 7 },
  ]) }), StaffScoreError);
  assert.throws(() => page({ durationBeats: 4, notes: [], notationTiming: timing([
    { tick: 0, sourceTrackIndex: 0, numerator: 3, denominatorPower: 3 },
  ]) }, 'triplet'), /notation grid cannot represent/);
  const sparse = page({ durationBeats: 2040, notes: [], notationTiming: timing([
    { tick: 0, sourceTrackIndex: 0, numerator: 255, denominatorPower: 0 },
  ]) }, '1/32');
  assert.equal(sparse.measures.length, 2); assert.ok(projectionWork(sparse) <= 4096); assertRhythm(sparse);
});

test('an overcomplex 32-track shape returns controlled feedback while a selected ordinary part retains all source duration', () => {
  const notes = Array.from({ length: 32 }, (_, sourceTrackIndex) => Array.from({ length: 65 }, (_, index) => {
    const startTime = sourceTrackIndex === 0 ? 0 : ((index * 2 + sourceTrackIndex * 5) % 128) / 8;
    return { pitch: 36 + index, startTime, duration: 16 - startTime, sourceTrackIndex };
  })).flat();
  assert.throws(() => page({ durationBeats: 16, notes }), /more than four independent voices/);
  const selected = notes.filter(note => note.sourceTrackIndex === 0);
  const original = JSON.stringify(selected);
  const projected = page({ durationBeats: 16, notes: selected }, 'auto', 0, 4);
  assert.equal(projected.measures.length, 4); assert.ok(projectionWork(projected) <= 4096); assertRhythm(projected);
  const covered = Array<number>(selected.length).fill(0);
  for (const measure of projected.measures) for (const event of measure.voices.flatMap(voice => voice.events)) {
    for (const pitch of event.pitches) for (const index of pitch.sourceIndices) covered[index]! += event.durationBeats;
  }
  for (const [index, note] of selected.entries()) close(covered[index]!, note.duration);
  assert.equal(JSON.stringify(selected), original);
});

test('uneven chord density uses the same page boundaries in forward, reverse and direct navigation', () => {
  const notes = [50, 20, 30, 28].flatMap((count, bar) => Array.from({ length: 32 }, (_, onset) =>
    Array.from({ length: count }, (_, pitch) => note(36 + pitch, bar * 4 + onset / 8, .125))).flat());
  const source = { durationBeats: 16, notes };
  const first = page(source, 'auto', 0, 4), second = page(source, 'auto', first.nextStartBeat!, 4);
  assert.deepEqual([first, second].map(value => value.measures.map(measure => measure.startBeat)), [[0, 4, 8], [12]]);
  assert.equal(second.previousStartBeat, 0); assert.equal(second.nextStartBeat, null);
  assert.equal(page(source, 'auto', second.previousStartBeat!, 4).nextStartBeat, 12);
  assert.equal(page(source, 'auto', 5, 4).measures[0]!.startBeat, 0);
  for (const projected of [first, second]) { assert.ok(projectionWork(projected) <= 4096); assertRhythm(projected); }
});

test('canonical page blocks retain measure numbering and reverse navigation through meter changes', () => {
  const source = { durationBeats: 26, notes: [note(60, 0, 26)], notationTiming: timing([
    { tick: 0, sourceTrackIndex: 0, numerator: 3, denominatorPower: 2 },
    { tick: 2880, sourceTrackIndex: 0, numerator: 5, denominatorPower: 2 },
  ]) };
  const first = page(source, 'auto', 0, 4), second = page(source, 'auto', first.nextStartBeat!, 4);
  assert.deepEqual(first.measures.map(measure => measure.startBeat), [0, 3, 6, 11]);
  assert.deepEqual(second.measures.map(measure => [measure.number, measure.startBeat]), [[5, 16], [6, 21]]);
  assert.equal(second.previousStartBeat, 0); assert.equal(second.nextStartBeat, null);
  assert.equal(page(source, 'auto', 21, 4).measures[0]!.startBeat, 16); assertRhythm(first); assertRhythm(second);
});

test('a single 4096-note bar with two rhythmic voices exceeding the engraving budget returns a density error', () => {
  const notes = Array.from({ length: 32 }, (_, onset) => Array.from({ length: 128 }, (_, pitch) =>
    note(pitch, onset / 8, .125))).flat();
  assert.throws(() => page({ durationBeats: 4, notes }, 'auto', 0, 4), /notation page is too dense/);
});

test('empty input produces a readable rest measure and auto uses finer grid for a 1/32 meter', () => {
  const empty = page({ durationBeats: 0, notes: [] });
  assert.equal(empty.firstNoteBeat, null); assert.equal(empty.usesTreble, true); assert.equal(empty.usesBass, false);
  assert.equal(staffEvents(empty.measures[0]!, 'treble')[0]!.pitches.length, 0); assertRhythm(empty);
  const tiny = page({ durationBeats: .125, notes: [], notationTiming: timing([
    { tick: 0, sourceTrackIndex: 0, numerator: 1, denominatorPower: 5 },
  ]) });
  assert.equal(tiny.grid, '1/32'); assert.equal(tiny.measures.length, 1); assert.equal(tiny.nextStartBeat, null); assertRhythm(tiny);
  const odd = page({ durationBeats: .375, notes: [], notationTiming: timing([
    { tick: 0, sourceTrackIndex: 0, numerator: 3, denominatorPower: 5 },
  ]) });
  assert.equal(odd.grid, '1/32'); assert.equal(odd.measures.length, 1); assertRhythm(odd);
});

test('TAB assigns up to six independent rhythms to one staff while staff keeps its four-voice clef limit', () => {
  const data = { durationBeats:4, notes:[40,45,50,55,59].map((pitch,index)=>note(pitch,0,4-index*.5)) };
  assert.throws(()=>createStaffScorePage(data,{grid:'auto',barCount:8}),StaffScoreError);
  const tab = createStaffScorePage(data,{view:'guitar-tab',grid:'auto',barCount:8});
  assert.equal(tab.measures[0]!.voices.length,5);
  assert.equal(tab.usesBass,false);
  for (const source of data.notes) {
    const events = tab.measures.flatMap(measure=>measure.voices.flatMap(voice=>voice.events)).filter(event=>event.pitches.some(pitch=>pitch.pitch===source.pitch));
    close(events.reduce((sum,event)=>sum+event.durationBeats,0),source.duration);
  }
  const six = {...data,notes:[...data.notes,note(64,0,1.25)]};
  assert.equal(createStaffScorePage(six,{view:'guitar-tab',grid:'auto',barCount:8}).measures[0]!.voices.length,6);
  assert.throws(()=>createStaffScorePage({...six,notes:[...six.notes,note(67,0,.75)]},{view:'guitar-tab',grid:'auto',barCount:8}),StaffScoreError);
});
