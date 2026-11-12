import assert from 'node:assert/strict';
import test from 'node:test';
import {
  GUITAR_MAX_FRET,
  GUITAR_OPEN_PITCHES,
  mapGuitarNotes,
  type GuitarMappedNote,
  type GuitarSourceNote,
} from '../../../src/ui/client/guitar-note-mapping.js';

function note(pitch: number, startTime = 0, duration = 1): GuitarSourceNote {
  return { pitch, startTime, duration };
}

function position(mapped: GuitarMappedNote): { string: number; fret: number } {
  assert.ok('position' in mapped, `Pitch ${mapped.note.pitch} must have a position`);
  assert.equal(GUITAR_OPEN_PITCHES[mapped.position.string - 1]! + mapped.position.fret, mapped.note.pitch);
  return mapped.position;
}

test('the six standard open strings map to a complete open chord', () => {
  const notes = GUITAR_OPEN_PITCHES.map(pitch => note(pitch));
  assert.deepEqual(mapGuitarNotes(notes).map(position), notes.map((_, index) => ({ string: index + 1, fret: 0 })));
});

test('matching reassigns an open high E to preserve a constrained high note', () => {
  const mapped = mapGuitarNotes([note(64), note(88)]);
  assert.deepEqual(mapped.map(position), [{ string: 6, fret: 24 }, { string: 1, fret: 24 }]);
});

test('a close F major voicing wins over the same strings with a wide fret spread', () => {
  const mapped = mapGuitarNotes([note(65), note(69), note(72)]);
  assert.deepEqual(mapped.map(position), [{ string: 3, fret: 10 }, { string: 2, fret: 10 }, { string: 1, fret: 8 }]);
});

test('held fretted notes participate in the next chord span until their exact end', () => {
  const mapped = mapGuitarNotes([note(69, 0, 2), note(65, 1), note(72, 1), note(65, 2), note(72, 2)]);
  assert.deepEqual(position(mapped[0]!), { string: 1, fret: 5 });
  assert.deepEqual(mapped.slice(1, 3).map(position), [{ string: 3, fret: 10 }, { string: 2, fret: 13 }]);
  assert.deepEqual(mapped.slice(3).map(position), [{ string: 2, fret: 6 }, { string: 1, fret: 8 }]);
});

test('held open strings occupy their string while leaving the fretted span free', () => {
  const mapped = mapGuitarNotes([note(64, 0, 2), note(65, 1), note(72, 1)]);
  assert.deepEqual(position(mapped[0]!), { string: 1, fret: 0 });
  assert.deepEqual(mapped.slice(1).map(position), [{ string: 4, fret: 15 }, { string: 2, fret: 13 }]);
});

test('sustained notes occupy strings until their exact end time', () => {
  const mapped = mapGuitarNotes([note(40, 0, 2), note(40, 1, 1), note(40, 2, 1)]);
  assert.deepEqual(position(mapped[0]!), { string: 6, fret: 0 });
  assert.deepEqual(mapped[1], { note: note(40, 1, 1), index: 1, reason: 'strings' });
  assert.deepEqual(position(mapped[2]!), { string: 6, fret: 0 });
});

test('range boundaries retain every original note including unrepresentable pitches', () => {
  const notes = [note(39), note(40, 1), note(88, 2), note(89, 3)];
  const mapped = mapGuitarNotes(notes);
  assert.deepEqual(mapped.filter(item => 'reason' in item).map(item => item.reason), ['range', 'range']);
  assert.deepEqual(position(mapped[1]!), { string: 6, fret: 0 });
  assert.deepEqual(position(mapped[2]!), { string: 1, fret: GUITAR_MAX_FRET });
  assert.deepEqual(mapped.map(item => item.note), notes);
  assert.deepEqual(mapped.map(item => item.index), [0, 1, 2, 3]);
});

test('seven repeated notes use six different strings and retain the overflow reason', () => {
  const notes = Array.from({ length: 7 }, () => note(64));
  const mapped = mapGuitarNotes(notes);
  const positions = mapped.filter(item => 'position' in item).map(position);
  assert.equal(positions.length, 6);
  assert.equal(new Set(positions.map(item => item.string)).size, 6);
  assert.deepEqual(mapped[6], { note: notes[6], index: 6, reason: 'strings' });
  assert.deepEqual(mapGuitarNotes(notes), mapped);
});

test('canonical onset ordering gives the same fingering after input permutation', () => {
  const notes = [note(64, 0, 2), note(88), note(67, 2), note(71, 2), note(64, 2, 2)];
  const original = mapGuitarNotes(notes);
  const reversed = mapGuitarNotes([...notes].reverse());
  for (const item of original) {
    const matching = reversed.find(candidate => candidate.note === item.note)!;
    if ('position' in item) assert.deepEqual(position(matching), item.position);
    else assert.ok('reason' in matching && matching.reason === item.reason);
  }
});

test('mapping preserves frozen input notes and handles an empty score', () => {
  const notes = Object.freeze([Object.freeze(note(64, 1, 2)), Object.freeze(note(40, 0, 3))]);
  const mapped = mapGuitarNotes(notes);
  assert.deepEqual(mapped.map(item => item.index), [0, 1]);
  assert.equal(mapped[0]!.note, notes[0]);
  assert.equal(mapped[1]!.note, notes[1]);
  assert.deepEqual(notes, [note(64, 1, 2), note(40, 0, 3)]);
  assert.deepEqual(mapGuitarNotes([]), []);
});

test('4096 simultaneous notes complete bounded matching and preserve all outcomes', () => {
  for (const pitchAt of [() => 64, (index: number) => 40 + index % 49]) {
    const notes = Array.from({ length: 4096 }, (_, index) => note(pitchAt(index), 0, 1 + index / 4096));
    const mapped = mapGuitarNotes(notes);
    assert.equal(mapped.length, 4096);
    assert.equal(mapped.filter(item => 'position' in item).length, 6);
    assert.equal(mapped.filter(item => 'reason' in item && item.reason === 'strings').length, 4090);
    for (const item of mapped) assert.equal(item.note, notes[item.index]);
  }
});
