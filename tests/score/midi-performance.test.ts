import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import test from 'node:test';
import { parseMidi } from 'midi-file';
import { parseStandardMidi, parseStandardMidiWithEvents } from '../../src/attachments/midi.js';
import { cloneJsonValue } from '../../src/model/json-clone.js';
import { createHostAbortController } from '../../src/runtime/host.js';
import { applyMidiPerformanceEdits, MidiPerformanceError, parseMidiPerformance, performanceNotes,
  validateMidiPerformanceState, writeMidiPerformance, type MidiPerformanceState } from '../../src/score/midi-performance.js';
import { noteValues, portSourceBytes, routedEvents } from './support/port-source.js';
import { endTrack, event, meta, midiBytes, midiText, noteTrack } from '../attachments/support/midi-test-helpers.js';

function expressiveSource(): Uint8Array {
  return midiBytes({ division: 480, tracks: [
    [...midiText(0, 0x03, 'Conductor'), ...meta(0, 0x51, [7, 0xa1, 0x20]),
      ...meta(0, 0x58, [4, 2, 24, 8]), ...meta(0, 0x59, [0xff, 1]),
      ...meta(240, 0x51, [6, 0x1a, 0x80]), ...endTrack(720)],
    [...midiText(0, 0x03, 'Lead'), ...event(0, 0xc1, 39), ...event(0, 0xb1, 64, 127),
      ...event(0, 0xe1, 1, 65), ...event(0, 0xd1, 70), ...event(0, 0xa1, 60, 23),
      ...meta(0, 0x7f, [0, 128, 255]), ...meta(0, 0x09, [0, 128, 255]),
      ...event(0, 0xf0, 3, 1, 128, 247), ...event(0, 0xf7, 2, 4, 5),
      ...event(17, 0x91, 60, 109), ...event(462, 60, 0),
      ...event(1, 0xb1, 64, 0), ...endTrack(480)],
    [...endTrack(960)],
  ] });
}
function semantics(bytes: Uint8Array) {
  const parsed = parseMidi(bytes);
  return { header: parsed.header, tracks: parsed.tracks.map(track => {
    let tick = 0;
    return track.map(({ deltaTime, ...entry }) => {
      tick += deltaTime;
      const { running: _running, ...data } = entry as typeof entry & { running?: boolean };
      return { ...data, ...('data' in data ? { data: Array.from(data.data) } : {}), tick };
    });
  }) };
}
function eventsWithoutIdentity(state: MidiPerformanceState) {
  return state.tracks.map(track => track.events.map(({ id: _id, ...entry }) => entry));
}
function nonNotes(state: MidiPerformanceState) {
  return state.tracks.map(track => track.events.filter(entry => entry.kind !== 'channel' || (entry.status & 0xf0) !== 0x80 && (entry.status & 0xf0) !== 0x90)
    .filter(entry => entry.kind !== 'meta' || entry.metaType !== 0x2f));
}
const endTick = (state: MidiPerformanceState, index = 0) => state.tracks[index]!.events.find(entry => entry.kind === 'meta' && entry.metaType === 0x2f)!.tick;

test('endpoint routing upgrades only when needed, survives JSON and preserves release encoding and source controls', () => {
  const original = parseMidiPerformance(portSourceBytes()), note = performanceNotes(original)[0]!;
  const moved = applyMidiPerformanceEdits(original, [{ type: 'update-note', id: note.id, startTick: 840, endTick: 1080 }]);
  assert.equal(original.version, 1); assert.equal(moved.version, 2);
  assert.deepEqual(nonNotes(moved), nonNotes(original));
  const saved = cloneJsonValue(moved); validateMidiPerformanceState(saved);
  assert.deepEqual(saved, moved);
  const actual = parseMidiPerformance(writeMidiPerformance(saved));
  assert.deepEqual(noteValues(actual), noteValues(moved));
  assert.deepEqual(noteValues(actual).find(value => value.pitch === 60), { trackId: 'track-0', channel: 1, port: 3, pitch: 60, startTick: 840, endTick: 1080, velocity: 91, releaseVelocity: 37 });
  const shortened = applyMidiPerformanceEdits(moved, [{ type: 'update-note', id: note.id, endTick: 900, pitch: 62, velocity: 77 }]);
  assert.equal(shortened.version, 2);
  assert.deepEqual(performanceNotes(shortened).map(value => [value.pitch, value.port, value.velocity]), [[62, 3, 77], [67, 4, 82]]);
  assert.ok(shortened.tracks[0]!.events.every(value => value.kind !== 'channel' || value.notePort === undefined));
  const inserted = applyMidiPerformanceEdits(original, [{ type: 'insert-note', trackId: 'track-0', channel: 1, pitch: 62,
    startTick: 840, endTick: 1080, velocity: 70, noteOffEncoding: 'note-on-zero' }]);
  const bytes = writeMidiPerformance(inserted), decoded = parseMidiPerformance(bytes);
  assert.deepEqual(noteValues(decoded), noteValues(inserted));
  assert.ok(parseMidi(bytes).tracks[0]!.some(event => event.type === 'noteOff' && event.noteNumber === 62 && event.byte9));
  assert.deepEqual(eventsWithoutIdentity(parseMidiPerformance(writeMidiPerformance(original))), eventsWithoutIdentity(original));
});

test('endpoint routing is computed from final batch positions and future edits see only original port controls', () => {
  const initial = parseMidiPerformance(portSourceBytes()), id = performanceNotes(initial)[0]!.id;
  const whole = applyMidiPerformanceEdits(initial, [{ type: 'update-note', id, startTick: 1440, endTick: 1680 }]);
  assert.equal(whole.version, 1); assert.equal(performanceNotes(whole).find(note => note.id === id)!.port, 4);
  const batch = applyMidiPerformanceEdits(initial, [{ type: 'update-note', id, startTick: 1440, endTick: 1680 },
    { type: 'update-note', id, startTick: 0, endTick: 1080 }]);
  assert.equal(performanceNotes(batch).find(note => note.id === id)!.port, 3);
  let current = batch;
  for (let i = 0; i < 3; i++) {
    current = applyMidiPerformanceEdits(current, [{ type: 'update-note', id, startTick: 1440, endTick: 1680 }]);
    assert.equal(performanceNotes(current).find(note => note.id === id)!.port, 4);
    current = applyMidiPerformanceEdits(current, [{ type: 'update-note', id, startTick: 840, endTick: 1080 }]);
    assert.equal(performanceNotes(current).find(note => note.id === id)!.port, 3);
    assert.deepEqual(nonNotes(current), nonNotes(initial));
    assert.equal(current.tracks[0]!.events.length, initial.tracks[0]!.events.length);
  }
  const deleted = applyMidiPerformanceEdits(current, [{ type: 'delete-note', id }]);
  assert.deepEqual(nonNotes(deleted), nonNotes(initial));
  assert.deepEqual(noteValues(parseMidiPerformance(writeMidiPerformance(deleted))), noteValues(initial).filter(note => note.pitch !== 60));
});

test('retrigger ordering distinguishes ports and restores the original route before same-tick controls and SysEx', () => {
  const initial = parseMidiPerformance(midiBytes({ tracks: [[
    ...meta(0, 0x21, [3]), ...event(0, 0x90, 60, 90), ...event(240, 0x80, 60, 37),
    ...meta(720, 0x21, [4]), ...event(0, 0x90, 60, 80), ...event(120, 0x80, 60, 40),
    ...event(0, 0xb1, 7, 91), ...event(0, 0xf0, 3, 1, 2, 247), ...meta(0, 0x21, [255]), ...endTrack(0),
  ]] }));
  const [first, second] = performanceNotes(initial);
  const moved = applyMidiPerformanceEdits(initial, [{ type: 'update-note', id: first!.id, endTick: 960 }]);
  const events = moved.tracks[0]!.events;
  assert.ok(events.findIndex(event => event.id === second!.onEventId) < events.findIndex(event => event.id === first!.offEventId));
  assert.deepEqual(noteValues(parseMidiPerformance(writeMidiPerformance(moved))), noteValues(moved));
  const longer = applyMidiPerformanceEdits(moved, [{ type: 'update-note', id: first!.id, endTick: 1080 }]);
  const controls = (state: MidiPerformanceState) => routedEvents(state)[0]!.filter(event => event.kind === 'sysex' || event.kind === 'channel' && (event.status & 0xf0) === 0xb0 || event.kind === 'meta' && event.metaType === 0x2f);
  assert.deepEqual(controls(parseMidiPerformance(writeMidiPerformance(longer))), controls(initial));
});

test('versioned admission rejects misplaced, malformed and unpaired endpoint routes while accepting full-byte ports', () => {
  const initial = parseMidiPerformance(portSourceBytes()), id = performanceNotes(initial)[0]!.id;
  const good = applyMidiPerformanceEdits(initial, [{ type: 'update-note', id, endTick: 1080 }]);
  const invalid = [
    (state: MidiPerformanceState) => { state.version = 1; },
    ...[-1, 256, 1.5, NaN].map(port => (state: MidiPerformanceState) => { const off = state.tracks[0]!.events.find(event => event.kind === 'channel' && event.notePort !== undefined)!; if (off.kind === 'channel') off.notePort = port; }),
    (state: MidiPerformanceState) => { Object.assign(state.tracks[0]!.events[0]!, { notePort: 3 }); },
    (state: MidiPerformanceState) => { Object.assign(state.tracks[0]!.events.find(event => event.kind === 'channel' && event.status === 0xc0)!, { notePort: 3 }); },
    (state: MidiPerformanceState) => { state.tracks[0]!.events.splice(-1, 0, { id: 'unpaired', kind: 'channel', tick: 2000, status: 0x80, data: [70, 30], notePort: 4 }); },
  ];
  for (const corrupt of invalid) { const state = cloneJsonValue(good); corrupt(state); assert.throws(() => validateMidiPerformanceState(state)); }
  const high = parseMidiPerformance(midiBytes({ tracks: [[...meta(0, 0x21, [255]), ...event(0, 0x90, 60, 90), ...event(240, 0x80, 60, 37), ...meta(240, 0x21, [0]), ...endTrack(480)]] }));
  const extended = applyMidiPerformanceEdits(high, [{ type: 'update-note', id: performanceNotes(high)[0]!.id, endTick: 720 }]);
  validateMidiPerformanceState(extended);
  assert.equal(performanceNotes(parseMidiPerformance(writeMidiPerformance(extended)))[0]!.port, 255);
});

test('target onsets follow every same-tick prefix while original notes retain their earlier default route', () => {
  const initial = parseMidiPerformance(midiBytes({ tracks: [[
    ...event(0, 0x90, 60, 90), ...meta(0, 0x21, [3]), ...event(0, 0xc0, 24),
    ...meta(240, 0x21, [0]), ...event(0, 0x80, 60, 37), ...meta(0, 0x21, [4]), ...event(0, 0xc0, 40),
    ...meta(0, 0x21, [7]), ...event(0, 0xf0, 3, 1, 2, 247), ...endTrack(720),
  ]] }));
  const note = performanceNotes(initial)[0]!;
  const insert = (pitch: number, startTick: number, endTick: number) => ({ type: 'insert-note' as const, trackId: 'track-0', channel: 1, pitch, startTick, endTick, velocity: 80 });
  const added = applyMidiPerformanceEdits(initial, [insert(62, 0, 360), insert(64, 240, 480), { type: 'update-note', id: note.id, pitch: 61 }]);
  assert.deepEqual(noteValues(parseMidiPerformance(writeMidiPerformance(added))).map(value => [value.pitch, value.startTick, value.endTick, value.port]), [[61, 0, 240, 0], [62, 0, 360, 3], [64, 240, 480, 7]]);
  const moved = applyMidiPerformanceEdits(initial, [{ type: 'update-note', id: note.id, startTick: 240, endTick: 480 }]);
  assert.equal(noteValues(parseMidiPerformance(writeMidiPerformance(moved)))[0]!.port, 7);
  const controls = (state: MidiPerformanceState) => routedEvents(state)[0]!.filter(event => event.kind === 'sysex' || event.kind === 'channel' && event.status === 0xc0);
  assert.deepEqual(controls(parseMidiPerformance(writeMidiPerformance(added))), controls(initial));
});

test('temporary output routes restore at the endpoint so reimported files keep the destination route between events', () => {
  const source = parseMidiPerformance(portSourceBytes()), id = performanceNotes(source)[0]!.id;
  const moved = applyMidiPerformanceEdits(source, [{ type: 'update-note', id, startTick: 840, endTick: 1080 }]);
  const imported = parseMidiPerformance(writeMidiPerformance(moved));
  const continued = applyMidiPerformanceEdits(imported, [{ type: 'insert-note', trackId: 'track-0', channel: 1, pitch: 62, startTick: 1140, endTick: 1180, velocity: 80 }]);
  assert.equal(noteValues(parseMidiPerformance(writeMidiPerformance(continued))).find(note => note.pitch === 62)!.port, 4);
  assert.deepEqual(noteValues(imported), noteValues(moved));
});

test('raw collector keeps every source event, payload and ordinal while preserving the legacy projection', () => {
  const bytes = expressiveSource();
  const collected = parseStandardMidiWithEvents(bytes, { purpose: 'artifact' });
  assert.deepEqual(collected.midi, parseStandardMidi(bytes, { purpose: 'artifact' }));
  assert.equal(collected.tracks[1]!.length, collected.midi.tracks[1]!.eventCount);
  assert.deepEqual(collected.tracks[1]!.map(entry => entry.index), Array.from({ length: 14 }, (_, index) => index));
  assert.deepEqual(collected.tracks[1]!.slice(-4).map(entry => [entry.kind, entry.tick]), [
    ['channel', 17], ['channel', 479], ['channel', 480], ['meta', 960],
  ]);
  const on = collected.tracks[1]![10]!, off = collected.tracks[1]![11]!;
  assert.deepEqual(on, { kind: 'channel', index: 10, tick: 17, status: 0x91, data: [60, 109] });
  assert.deepEqual(off, { kind: 'channel', index: 11, tick: 479, status: 0x91, data: [60, 0] });
  const sysex = collected.tracks[1]![8]!;
  assert.deepEqual(sysex, { kind: 'sysex', index: 8, tick: 0, status: 0xf0, data: Uint8Array.from([1, 128, 247]) });
  bytes.fill(0);
  assert.deepEqual(sysex.data, Uint8Array.from([1, 128, 247]));
});

test('performance state is JSON cloneable and the mature writer preserves complete source semantics', () => {
  const bytes = expressiveSource(), state = parseMidiPerformance(bytes);
  assert.deepEqual(cloneJsonValue(state), state);
  assert.equal(state.format, 1);
  assert.equal(state.tracks.length, 3);
  assert.deepEqual(semantics(writeMidiPerformance(state)), semantics(bytes));
  assert.deepEqual(eventsWithoutIdentity(parseMidiPerformance(writeMidiPerformance(state))), eventsWithoutIdentity(state));
  assert.deepEqual(performanceNotes(state), [{ id: 'track-1-event-10', trackId: 'track-1', onEventId: 'track-1-event-10',
    offEventId: 'track-1-event-11', channel: 2, port: 0, pitch: 60, startTick: 17, endTick: 479, velocity: 109, releaseVelocity: 64 }]);
});

test('raw meta and SysEx payloads retain independent bytes when a Buffer input is reused', () => {
  const bytes = Buffer.from(expressiveSource());
  const collected = parseStandardMidiWithEvents(bytes, { purpose: 'artifact' });
  const payloads = collected.tracks.flat().flatMap(entry => entry.kind === 'channel' ? [] : [entry.data]);
  const expected = payloads.map(payload => [...payload]);
  bytes.fill(0);
  assert.deepEqual(payloads.map(payload => [...payload]), expected);
});

test('raw meta serialization retains extended known metadata and complete non-UTF8 text beyond extraction limits', () => {
  const payload = Array.from({ length: 9000 }, (_, index) => index % 256);
  const bytes = midiBytes({ tracks: [[...meta(0, 0x51, [7, 0xa1, 0x20, 123]),
    ...meta(0, 0x58, [4, 2, 24, 0]), ...meta(0, 0x01, payload), ...noteTrack()]] });
  const state = parseMidiPerformance(bytes);
  assert.equal(parseStandardMidi(bytes).metadataTruncated, true);
  const text = state.tracks[0]!.events[2]!;
  assert.equal(text.kind, 'meta');
  assert.deepEqual('dataBase64' in text && [...Buffer.from(text.dataBase64, 'base64')], payload);
  const output = writeMidiPerformance(state);
  assert.deepEqual(eventsWithoutIdentity(parseMidiPerformance(output)), eventsWithoutIdentity(state));
  assert.deepEqual(output, bytes);
});

test('pitch, precise start/end, velocity, channel and cross-track edits preserve all other events atomically', () => {
  const state = parseMidiPerformance(expressiveSource()), original = cloneJsonValue(state);
  const id = performanceNotes(state)[0]!.id;
  const next = applyMidiPerformanceEdits(state, [{ type: 'update-note', id, pitch: 67, channel: 10,
    startTick: 29, endTick: 1103, velocity: 73, trackId: 'track-2' }]);
  assert.deepEqual(state, original);
  assert.deepEqual(nonNotes(next), nonNotes(state));
  assert.deepEqual(performanceNotes(next), [{ ...performanceNotes(state)[0]!, pitch: 67, channel: 10,
    startTick: 29, endTick: 1103, velocity: 73, trackId: 'track-2' }]);
  assert.equal(endTick(next, 1), 960);
  assert.equal(endTick(next, 2), 1103);
  const encoded = parseMidi(writeMidiPerformance(next));
  assert.equal(encoded.header.numTracks, 3);
  assert.equal(encoded.tracks[2]!.find(entry => entry.type === 'noteOff')?.byte9, true);
  assert.deepEqual(performanceNotes(parseMidiPerformance(writeMidiPerformance(next))).map(({ id: _id, onEventId: _on, offEventId: _off, ...note }) => note),
    [{ trackId: 'track-2', pitch: 67, channel: 10, port: 0, startTick: 29, endTick: 1103, velocity: 73, releaseVelocity: 64 }]);
});

test('format 0 remains one multi-channel track through batch insertion and deletion, including an empty result', () => {
  const state = parseMidiPerformance(midiBytes({ format: 0, tracks: [noteTrack({ startTicks: 17, durationTicks: 462 })] }));
  const originalNote = performanceNotes(state)[0]!;
  const next = applyMidiPerformanceEdits(state, [
    { type: 'insert-note', trackId: 'track-0', pitch: 60, channel: 3, startTick: 25, endTick: 700, velocity: 91, releaseVelocity: 42 },
    { type: 'delete-note', id: originalNote.id },
  ]);
  assert.equal(next.format, 0);
  const inserted = performanceNotes(next)[0]!;
  assert.equal(inserted.id, 'inserted-1-on');
  assert.equal(inserted.offEventId, 'inserted-1-off');
  assert.deepEqual([inserted.channel, inserted.startTick, inserted.endTick, inserted.releaseVelocity], [3, 25, 700, 42]);
  assert.deepEqual(parseMidi(writeMidiPerformance(next)).header, { format: 0, numTracks: 1, ticksPerBeat: 480 });
  const empty = applyMidiPerformanceEdits(next, [{ type: 'delete-note', id: inserted.id }]);
  assert.deepEqual(performanceNotes(parseMidiPerformance(writeMidiPerformance(empty))), []);
  assert.equal(endTick(empty), 700);
  const reinsertion = applyMidiPerformanceEdits(empty, [{ type: 'insert-note', trackId: 'track-0', pitch: 62, channel: 1,
    startTick: 20, endTick: 200, velocity: 100 }]);
  assert.equal(performanceNotes(reinsertion)[0]!.id, 'inserted-2-on');
});

test('rescheduled and inserted note-offs precede same-tick retriggers while original controller order remains intact', () => {
  const state = parseMidiPerformance(midiBytes({ tracks: [[...event(0, 0x90, 60, 80), ...event(80, 0x80, 60, 20),
    ...event(20, 0xb0, 1, 10), ...event(0, 0x90, 60, 90), ...event(0, 0xb0, 1, 20), ...event(100, 0x80, 60, 30), ...endTrack(40)]] }));
  const first = performanceNotes(state)[0]!, second = performanceNotes(state)[1]!;
  const next = applyMidiPerformanceEdits(state, [{ type: 'update-note', id: first.id, endTick: 100 },
    { type: 'insert-note', trackId: 'track-0', pitch: 60, channel: 1, startTick: 200, endTick: 300, velocity: 110 }]);
  assert.deepEqual(performanceNotes(next).map(note => [note.id, note.startTick, note.endTick]), [
    [first.id, 0, 100], [second.id, 100, 200], ['inserted-1-on', 200, 300],
  ]);
  assert.deepEqual(nonNotes(next), nonNotes(state));
  const events = next.tracks[0]!.events, offIndex = events.findIndex(entry => entry.id === first.offEventId);
  assert.equal(events[offIndex + 1]!.id, second.onEventId);
  assert.deepEqual(performanceNotes(parseMidiPerformance(writeMidiPerformance(next))).map(note => [note.startTick, note.endTick]), [[0, 100], [100, 200], [200, 300]]);
});

test('overlapping unisons keep FIFO identities independently across channels and tracks', () => {
  const state = parseMidiPerformance(midiBytes({ tracks: [[
    ...event(0, 0x90, 60, 80), ...event(0, 0x91, 60, 90), ...event(50, 0x90, 60, 100),
    ...event(50, 0x80, 60, 11), ...event(10, 0x81, 60, 22), ...event(40, 0x80, 60, 33), ...endTrack(50),
  ], noteTrack({ pitch: 60, durationTicks: 150 })] }));
  const notes = performanceNotes(state);
  assert.deepEqual(notes.map(note => [note.trackId, note.channel, note.startTick, note.endTick, note.releaseVelocity]), [
    ['track-0', 1, 0, 100, 11], ['track-0', 2, 0, 110, 22], ['track-0', 1, 50, 150, 33], ['track-1', 1, 0, 150, 64],
  ]);
  const edited = applyMidiPerformanceEdits(state, [{ type: 'update-note', id: notes[0]!.id, pitch: 62 },
    { type: 'update-note', id: notes[2]!.id, endTick: 180 }]);
  assert.deepEqual(performanceNotes(edited).map(note => [note.id, note.offEventId]), notes.map(note => [note.id, note.offEventId]));
  assert.deepEqual(eventsWithoutIdentity(parseMidiPerformance(writeMidiPerformance(edited))), eventsWithoutIdentity(edited));
});

test('a batch that would exchange overlapping FIFO note identities rejects without mutating its input', () => {
  const state = parseMidiPerformance(midiBytes({ tracks: [[...event(0, 0x90, 60, 80), ...event(50, 0x90, 60, 100),
    ...event(50, 0x80, 60, 20), ...event(50, 0x80, 60, 30), ...endTrack(50)]] }));
  const snapshot = cloneJsonValue(state), first = performanceNotes(state)[0]!;
  assert.throws(() => applyMidiPerformanceEdits(state, [{ type: 'insert-note', trackId: 'track-0', pitch: 65, channel: 1,
    startTick: 5, endTick: 35, velocity: 90 }, { type: 'update-note', id: first.id, endTick: 175 }]), /FIFO note-off pairing/u);
  assert.deepEqual(state, snapshot);
  const second = performanceNotes(state)[1]!;
  const batch = applyMidiPerformanceEdits(state, [{ type: 'update-note', id: first.id, endTick: 175 },
    { type: 'update-note', id: second.id, endTick: 190 }]);
  assert.deepEqual(performanceNotes(batch).map(note => [note.id, note.offEventId, note.endTick]), [
    [first.id, first.offEventId, 175], [second.id, second.offEventId, 190],
  ]);
});

test('invalid commands leave source state unchanged and no-op batches retain the original state', () => {
  const state = parseMidiPerformance(midiBytes({ tracks: [noteTrack()] })), snapshot = cloneJsonValue(state);
  const id = performanceNotes(state)[0]!.id;
  assert.equal(applyMidiPerformanceEdits(state, []), state);
  assert.equal(applyMidiPerformanceEdits(state, [{ type: 'update-note', id, pitch: 60, startTick: 0, endTick: 480, velocity: 96, channel: 1, trackId: 'track-0' }]), state);
  for (const edit of [{ type: 'update-note', id, pitch: 128 }, { type: 'update-note', id, channel: 0 },
    { type: 'update-note', id, startTick: -1 }, { type: 'update-note', id, startTick: 0.5 },
    { type: 'update-note', id, endTick: 0 }, { type: 'update-note', id, velocity: 0 },
    { type: 'update-note', id, trackId: 'missing' }, { type: 'delete-note', id: 'missing' }] as const) {
    assert.throws(() => applyMidiPerformanceEdits(state, [edit]), MidiPerformanceError);
    assert.deepEqual(state, snapshot);
  }
});

test('format 2, SMPTE, unfinished and zero-length notes retain strict source admission boundaries', () => {
  assert.throws(() => parseMidiPerformance(midiBytes({ format: 2, tracks: [noteTrack(), noteTrack()] })), /independent sequences/u);
  assert.throws(() => parseMidiPerformance(midiBytes({ division: 0xe728, tracks: [noteTrack()] })), /SMPTE/u);
  assert.throws(() => parseMidiPerformance(midiBytes({ tracks: [[...event(0, 0x90, 60, 90), ...endTrack(100)]] })), /matching note-off/u);
  assert.throws(() => parseMidiPerformance(midiBytes({ tracks: [noteTrack({ durationTicks: 0 })] })), /positive duration/u);
  const aborted = createHostAbortController(); aborted.abort();
  assert.throws(() => parseMidiPerformance(expressiveSource(), { signal: aborted.signal }), error => error instanceof Error && error.name === 'AbortError');
  const state = parseMidiPerformance(expressiveSource());
  assert.throws(() => writeMidiPerformance(state, { signal: aborted.signal }), error => error instanceof Error && error.name === 'AbortError');
});

test('original unmatched note-offs survive unrelated edits and cannot steal an inserted note identity', () => {
  const state = parseMidiPerformance(midiBytes({ tracks: [[...event(20, 0x80, 62, 9), ...event(10, 0x90, 60, 90),
    ...event(70, 0x80, 60, 15), ...endTrack(10)]] }));
  const id = performanceNotes(state)[0]!.id;
  const edited = applyMidiPerformanceEdits(state, [{ type: 'update-note', id, velocity: 70 }]);
  assert.deepEqual(edited.tracks[0]!.events[0], state.tracks[0]!.events[0]);
  assert.throws(() => applyMidiPerformanceEdits(state, [{ type: 'insert-note', trackId: 'track-0', pitch: 62, channel: 1,
    startTick: 0, endTick: 50, velocity: 80 }]), /FIFO note-off pairing/u);
});

test('source event identities remain stable through JSON reload and additional immutable batches', () => {
  const source = parseMidiPerformance(expressiveSource()), note = performanceNotes(source)[0]!;
  const pitched = applyMidiPerformanceEdits(source, [{ type: 'update-note', id: note.id, pitch: 62 }]);
  const restored: MidiPerformanceState = cloneJsonValue(pitched);
  const timed = applyMidiPerformanceEdits(restored, [{ type: 'update-note', id: note.id, startTick: 21, endTick: 483 }]);
  assert.equal(performanceNotes(timed)[0]!.offEventId, note.offEventId);
  const before = source.tracks[1]!.events.find(entry => entry.id === note.onEventId)!;
  assert.equal(before.kind === 'channel' && before.data[0], 60);
  assert.equal(performanceNotes(pitched)[0]!.startTick, 17);
  assert.equal(performanceNotes(timed)[0]!.startTick, 21);
  assert.deepEqual(nonNotes(timed), nonNotes(source));
});
