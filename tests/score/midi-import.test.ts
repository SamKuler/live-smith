import { midiGroup } from './support/performance.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { writeMidi, parseMidi, type MidiEvent } from 'midi-file';
import { importMidiScore } from '../../src/score/midi.js';
import { inspectScoreDocument } from '../../src/score/document.js';
import { performanceNotes, writeMidiPerformance } from '../../src/score/midi-performance.js';

const on = (pitch: number, deltaTime: number, channel = 0): MidiEvent => ({ type: 'noteOn', channel, deltaTime, noteNumber: pitch, velocity: 83 });
const off = (pitch: number, deltaTime: number, channel = 0): MidiEvent => ({ type: 'noteOff', channel, deltaTime, noteNumber: pitch, velocity: 27 });
const end = (deltaTime = 0): MidiEvent => ({ type: 'endOfTrack', meta: true, deltaTime });
const file = (tracks: MidiEvent[][], format: 0 | 1 | 2 = 1, ppq = 480) => Uint8Array.from(writeMidi({ header: { format, ticksPerBeat: ppq, numTracks: tracks.length }, tracks }));

test('MIDI score import keeps expressive timing and all source events independent from notation alignment', async () => {
  const bytes = file([[{ type: 'controller', channel: 0, deltaTime: 0, controllerType: 64, value: 127 }, on(60, 17), off(60, 462), end(481)]]);
  const score = await importMidiScore(bytes, { title: 'Timing', grid: '1/16' });
  const view = inspectScoreDocument(score.document), note = view.notes.find(note => note.kind === 'pitched')!;
  assert.equal(note.at, '0'); assert.equal(note.duration, '1'); assert.equal(score.quantized, true);
  assert.deepEqual(performanceNotes(midiGroup(score.document).performance).map(note => [note.startTick, note.endTick, note.velocity, note.releaseVelocity]), [[17, 479, 83, 27]]);
  assert.deepEqual(parseMidi(writeMidiPerformance(midiGroup(score.document).performance)), parseMidi(bytes));
  assert.deepEqual(score.document.bindings.find(binding => binding.noteId === note.id)!.source.sourceId, performanceNotes(midiGroup(score.document).performance)[0]!.id);
});

test('one sustained MIDI note binds every written segment across measures to the same performance identity', async () => {
  const score = await importMidiScore(file([[on(60, 0), off(60, 5 * 480), end(3 * 480)]]), { title: 'Held' });
  const notes = inspectScoreDocument(score.document).notes.filter(note => note.kind === 'pitched');
  assert.ok(notes.length > 1);
  const identities = new Set(notes.flatMap(note => score.document.bindings.find(binding => binding.noteId === note.id)!.source.sourceId));
  assert.equal(identities.size, 1); assert.equal(performanceNotes(midiGroup(score.document).performance).length, 1);
});

test('format zero keeps separate channel score parts and an unchanged single performance track', async () => {
  const score = await importMidiScore(file([[on(60, 0, 0), on(64, 0, 1), off(60, 480, 0), off(64, 0, 1), end()]], 0), { title: 'Channels' });
  assert.equal(inspectScoreDocument(score.document).parts.length, 2);
  assert.deepEqual(midiGroup(score.document).parts.map(part => [part.trackId, part.channel]), [['track-0', 1], ['track-0', 2]]);
  assert.equal(midiGroup(score.document).performance.format, 0); assert.equal(midiGroup(score.document).performance.tracks.length, 1);
  assert.equal(parseMidi(writeMidiPerformance(midiGroup(score.document).performance)).header.format, 0);
});

test('identical source unisons retain two independently bound score notes', async () => {
  const score = await importMidiScore(file([[on(60, 0), on(60, 0), off(60, 480), off(60, 0), end()]]), { title: 'Unison' });
  const notes = inspectScoreDocument(score.document).notes.filter(note => note.kind === 'pitched');
  assert.equal(notes.length, 2);
  assert.equal(new Set(notes.map(note => note.id)).size, 2);
  assert.equal(new Set(notes.flatMap(note => score.document.bindings.find(binding => binding.noteId === note.id)!.source.sourceId)).size, 2);
});

test('conductor, empty tracks and trailing time remain in the source while notation uses the source meter', async () => {
  const bytes = file([[{ type: 'timeSignature', meta: true, deltaTime: 0, numerator: 3, denominator: 4, metronome: 24, thirtyseconds: 8 }, end(6 * 480)], [on(64, 0), off(64, 3 * 480), end(3 * 480)], [end(6 * 480)]]);
  const score = await importMidiScore(bytes, { title: 'Three' });
  const view = inspectScoreDocument(score.document);
  assert.deepEqual(view.parts[0]!.measures.map(measure => measure.duration), ['3', '3']);
  assert.equal(midiGroup(score.document).performance.tracks.length, 3);
  assert.deepEqual(parseMidi(writeMidiPerformance(midiGroup(score.document).performance)), parseMidi(bytes));
});

test('an empty MIDI can start an editable score without inventing performance notes', async () => {
  const score = await importMidiScore(file([[end()]], 0), { title: 'Empty' });
  assert.ok(inspectScoreDocument(score.document).notes.every(note => note.kind === 'rest'));
  assert.equal(performanceNotes(midiGroup(score.document).performance).length, 0);
  assert.equal(midiGroup(score.document).parts.length, 1);
});
