import assert from 'node:assert/strict';
import test from 'node:test';
import { writeMidi } from 'midi-file';
import { importClipScore } from '../../src/score/clip-source.js';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { importMidiScore } from '../../src/score/midi.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { applyMidiPerformanceEditsWithResult, parseMidiPerformance, performanceNotes } from '../../src/score/midi-performance.js';
import { scorePerformanceView } from '../../src/score/performance-groups.js';
import { snapshotScoreDocument } from '../../src/score/snapshot.js';

test('mixed export retains the saved integer MIDI endpoints after triplet editing', async () => {
  const bytes = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 100 }, tracks: [[
    { type: 'noteOn', channel: 0, noteNumber: 60, velocity: 80, deltaTime: 0 },
    { type: 'noteOff', channel: 0, noteNumber: 60, velocity: 64, deltaTime: 33 },
    { type: 'endOfTrack', deltaTime: 367 },
  ]] }));
  const original = (await importMidiScore(bytes, { title: 'Triplet', grid: 'triplet' })).document;
  const rest = inspectScoreDocument(original).notes.find(note => note.kind === 'rest' && note.at === '1/3')!;
  const edited = createScoreEditor(original).apply([{ type: 'set-pitch', noteId: rest.id, pitch: { step: 'D', octave: 4 } }], 0).document;
  const notes = (state: ReturnType<typeof parseMidiPerformance>) => performanceNotes(state).map(note => [note.pitch, note.startTick / state.ticksPerQuarterNote, note.endTick / state.ticksPerQuarterNote]);
  const single = notes(parseMidiPerformance(await exportScoreMidi(edited)));
  const mixed = scorePerformanceView(edited); mixed.groups.push({ id: 'empty', kind: 'clip', sources: [], sourceOrigin: '0', endpointResiduals: [] });
  assert.deepEqual(notes(parseMidiPerformance(await exportScoreMidi(mixed))), single);
  assert.deepEqual(single, [[60, 0, 0.33], [62, 0.33, 0.67]]);
});

test('mixed export retains XML percussion routing alongside another source', async () => {
  const xml = '<score-partwise><part-list><score-part id="P1"><part-name>Drums</part-name><midi-instrument id="I1"><midi-channel>10</midi-channel><midi-program>1</midi-program><midi-unpitched>39</midi-unpitched></midi-instrument></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note><unpitched><display-step>C</display-step><display-octave>4</display-octave></unpitched><duration>1</duration><type>quarter</type></note></measure></part></score-partwise>';
  const doc = importScoreDocument(xml), mixed = scorePerformanceView(doc);
  mixed.groups.push({ id: 'empty', kind: 'clip', sources: [], sourceOrigin: '0', endpointResiduals: [] });
  const actual = performanceNotes(parseMidiPerformance(await exportScoreMidi(mixed))).map(note => [note.channel, note.pitch]);
  assert.deepEqual(actual, [[10, 38]]);
});

for (const kind of ['clip', 'midi'] as const) test(`${kind} default creates a complete source for an unbound multi-segment chord`, async () => {
  const clips = [{ pitch: 60, startTime: 0, duration: 1 }, { pitch: 64, startTime: 1, duration: 5 }];
  let score;
  if (kind === 'clip') score = scorePerformanceView((await importClipScore(clips, { title: 'Ties', sourceEndBeat: 8 })).document);
  else {
    const bytes = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [[
      { type: 'noteOn', channel: 0, noteNumber: 60, velocity: 80, deltaTime: 0 },
      { type: 'noteOff', channel: 0, noteNumber: 60, velocity: 64, deltaTime: 480 },
      { type: 'noteOn', channel: 0, noteNumber: 64, velocity: 80, deltaTime: 0 },
      { type: 'noteOff', channel: 0, noteNumber: 64, velocity: 64, deltaTime: 2400 },
      { type: 'endOfTrack', deltaTime: 960 },
    ]] }));
    score = scorePerformanceView((await importMidiScore(bytes, { title: 'Ties' })).document);
  }
  const group = score.groups[0]!, unboundId = group.kind === 'clip' ? group.sources.find(note => note.pitch === 64)!.id : performanceNotes(group.performance).find(note => note.pitch === 64)!.id;
  if (group.kind === 'clip') {
    group.sources = group.sources.filter(note => note.id !== unboundId);
    group.endpointResiduals = group.endpointResiduals.filter(value => value.sourceId !== unboundId);
  } else {
    group.performance = applyMidiPerformanceEditsWithResult(group.performance, [{ type: 'delete-note', id: unboundId }]).state;
    group.endpointResiduals = group.endpointResiduals.filter(value => value.sourceId !== unboundId);
  }
  score.bindings = score.bindings.filter(binding => binding.source.sourceId !== unboundId);
  const initial = snapshotScoreDocument(score), notes = inspectScoreDocument(initial).notes.filter(note => note.midiPitch === 64);
  assert.ok(notes.length > 1);
  const editor = createScoreEditor(initial), edited = editor.apply([{ type: 'add-chord-note', noteId: notes[0]!.id, input: { kind: 'pitched', pitch: { step: 'G', octave: 4 } } }], 0).document;
  if (edited.version !== 2) throw new Error('expected v2');
  const output = edited.groups[0]!;
  if (output.kind === 'clip') {
    const added = output.sources.find(note => note.pitch === 67)!; assert.deepEqual([added.startTime, added.duration], [1, 5]);
  } else {
    const added = performanceNotes(output.performance).find(note => note.pitch === 67)!; assert.deepEqual([added.startTick, added.endTick], [480, 2880]);
  }
  assert.deepEqual(editor.undo(1), { ...initial, revision: 2 });
  assert.deepEqual(editor.redo(2), { ...edited, revision: 3 });
});

test('percussion channel conflicts are scoped by MIDI port and actual notes', async () => {
  const xml = '<score-partwise><part-list><score-part id="P1"><part-name>Drums</part-name><midi-instrument id="I1"><midi-channel>10</midi-channel><midi-program>1</midi-program><midi-unpitched>39</midi-unpitched></midi-instrument></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note><unpitched><display-step>C</display-step><display-octave>4</display-octave></unpitched><duration>1</duration><type>quarter</type></note><backup><duration>1</duration></backup><note id="tone"><pitch><step>D</step><octave>2</octave></pitch><duration>1</duration><voice>2</voice><type>quarter</type></note></measure></part></score-partwise>';
  const make = async (port: number, pitch = 38) => {
    const bytes = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [[
      { type: 'portPrefix', port, deltaTime: 0 },
      { type: 'noteOn', channel: 9, noteNumber: pitch, velocity: 80, deltaTime: 0 },
      { type: 'noteOff', channel: 9, noteNumber: pitch, velocity: 64, deltaTime: 480 },
      { type: 'endOfTrack', deltaTime: 0 },
    ]] }));
    const score = scorePerformanceView(importScoreDocument(pitch === 41 ? xml.replace('<step>D</step><octave>2</octave>', '<step>F</step><octave>2</octave>') : xml));
    const group = scorePerformanceView((await importMidiScore(bytes, { title: 'Drum source' })).document).groups[0]!;
    if (group.kind !== 'midi') throw new Error('expected MIDI');
    score.groups.push(group); score.bindings.push({ noteId: 'tone', source: { groupId: group.id, sourceId: performanceNotes(group.performance)[0]!.id } });
    return snapshotScoreDocument(score);
  };
  const separate = parseMidiPerformance(await exportScoreMidi(await make(1)));
  assert.deepEqual(performanceNotes(separate).map(note => [note.channel, note.pitch]), [[10, 38], [10, 38]]);
  const compatible = parseMidiPerformance(await exportScoreMidi(await make(0, 41)));
  assert.deepEqual(performanceNotes(compatible).map(note => [note.channel, note.pitch]), [[10, 41], [10, 38]]);
  await assert.rejects(exportScoreMidi(await make(0)), /ambiguous|conflict/u);
});

test('drum-channel controls participate in source conflicts even without XML drum notes', async () => {
  const xml = '<score-partwise><part-list><score-part id="P1"><part-name>Mixed</part-name><midi-instrument id="melody"><midi-channel>1</midi-channel><midi-program>1</midi-program></midi-instrument><midi-instrument id="drums"><midi-channel>10</midi-channel><midi-program>25</midi-program></midi-instrument></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note id="melody-note"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><instrument id="melody"/><voice>1</voice><type>quarter</type></note><backup><duration>1</duration></backup><note id="tone"><pitch><step>D</step><octave>2</octave></pitch><duration>1</duration><instrument id="drums"/><voice>2</voice><type>quarter</type></note></measure></part></score-partwise>';
  const make = async (port: number, program: number, pedal = false) => {
    const bytes = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [[
      { type: 'portPrefix', port, deltaTime: 0 },
      { type: 'noteOn', channel: 9, noteNumber: 38, velocity: 80, deltaTime: 0 },
      { type: 'noteOff', channel: 9, noteNumber: 38, velocity: 64, deltaTime: 480 },
      { type: 'endOfTrack', deltaTime: 0 },
    ]] }));
    const markup = xml.replace('<midi-program>25</midi-program>', `<midi-program>${program}</midi-program>`).replace('</attributes>', `</attributes>${pedal ? '<direction><sound damper-pedal="yes"/></direction>' : ''}`);
    const score = scorePerformanceView(importScoreDocument(markup));
    const group = scorePerformanceView((await importMidiScore(bytes, { title: 'Source' })).document).groups[0]!;
    if (group.kind !== 'midi') throw new Error('expected MIDI');
    score.groups.push(group); score.bindings.push({ noteId: 'tone', source: { groupId: group.id, sourceId: performanceNotes(group.performance)[0]!.id } });
    return snapshotScoreDocument(score);
  };
  await assert.rejects(exportScoreMidi(await make(0, 25)), /independent control state/u);
  await assert.rejects(exportScoreMidi(await make(0, 1, true)), /independent control state/u);
  const compatible = parseMidiPerformance(await exportScoreMidi(await make(0, 1)));
  assert.deepEqual(performanceNotes(compatible).map(note => [note.channel, note.pitch]), [[10, 38], [1, 60]]);
  const separate = parseMidiPerformance(await exportScoreMidi(await make(1, 25)));
  assert.ok(separate.tracks.flatMap(track => track.events).some(event => event.kind === 'channel' && event.status === 0xc9 && event.data[0] === 24));
});
