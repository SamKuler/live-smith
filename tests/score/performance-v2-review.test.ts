import { Buffer } from 'node:buffer';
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
  const edited = (await (await createScoreEditor(original)).apply([{ type: 'set-pitch', noteId: rest.id, pitch: { step: 'D', octave: 4 } }], 0)).document;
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
  const editor = await createScoreEditor(initial), edited = (await editor.apply([{ type: 'add-chord-note', noteId: notes[0]!.id, input: { kind: 'pitched', pitch: { step: 'G', octave: 4 } } }], 0)).document;
  if (edited.version !== 2) throw new Error('expected v2');
  const output = edited.groups[0]!;
  if (output.kind === 'clip') {
    const added = output.sources.find(note => note.pitch === 67)!; assert.deepEqual([added.startTime, added.duration], [1, 5]);
  } else {
    const added = performanceNotes(output.performance).find(note => note.pitch === 67)!; assert.deepEqual([added.startTick, added.endTick], [480, 2880]);
  }
  assert.deepEqual(await editor.undo(1), { ...initial, revision: 2 });
  assert.deepEqual(await editor.redo(2), { ...edited, revision: 3 });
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
  const conflicting=await make(0), before=JSON.stringify(conflicting);
  await assert.rejects(exportScoreMidi(conflicting), /percussion.*independent MIDI device routes/u);
  assert.equal(JSON.stringify(conflicting),before);
});

test('declared drum controls reach bound routes even without unbound XML drum notes', async () => {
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
  const programmed = parseMidiPerformance(await exportScoreMidi(await make(0, 25)));
  assert.ok(programmed.tracks.flatMap(track => track.events).some(event => event.kind === 'channel' && event.status === 0xc9 && event.data[0] === 24));
  const pedalled = parseMidiPerformance(await exportScoreMidi(await make(0, 1, true)));
  assert.ok(pedalled.tracks.flatMap(track => track.events).some(event => event.kind === 'channel' && event.status === 0xb9 && event.data[0] === 64 && event.data[1] === 127));
  const compatible = parseMidiPerformance(await exportScoreMidi(await make(0, 1)));
  assert.deepEqual(performanceNotes(compatible).map(note => [note.channel, note.pitch]), [[10, 38], [1, 60]]);
  const separate = parseMidiPerformance(await exportScoreMidi(await make(1, 25)));
  assert.ok(separate.tracks.flatMap(track => track.events).some(event => event.kind === 'channel' && event.status === 0xc9 && event.data[0] === 24));
});

const routingScore = (body: string) => importScoreDocument(`<score-partwise><part-list><score-part id="P1"><part-name>Piano</part-name><score-instrument id="I1"><instrument-name>Piano</instrument-name></score-instrument><midi-instrument id="I1"><midi-program>1</midi-program></midi-instrument></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>${body}</measure></part></score-partwise>`);
const playedRoutingNote = (pitch: string, duration: number, voice: number) => `<note><pitch><step>${pitch}</step><octave>4</octave></pitch><duration>${duration}</duration><voice>${voice}</voice></note>`;
function emptyGrouped(score: ReturnType<typeof importScoreDocument>) { const grouped = scorePerformanceView(score); grouped.groups.push({ id: 'empty', kind: 'clip', sources: [], sourceOrigin: '0', endpointResiduals: [] }); return grouped; }
test('grouped unbound notes and program changes use the same resolved occurrence channel', async () => {
  const score = routingScore(playedRoutingNote('C', 1, 1) + '<sound><midi-instrument id="I1"><midi-channel>2</midi-channel><midi-program>5</midi-program></midi-instrument></sound>' + playedRoutingNote('D', 1, 1));
  for (const document of [score, emptyGrouped(score)]) {
    const state = parseMidiPerformance(await exportScoreMidi(document));
    assert.deepEqual(performanceNotes(state).map(note => [note.pitch, note.channel]), [[60, 1], [62, 2]]);
    assert.ok(state.tracks.flatMap(track => track.events).some(event => event.kind === 'channel' && event.status === 0xc1 && event.data[0] === 4));
  }
});
test('grouped independent unison voices share the existing rational lane allocator', async () => {
  const score = routingScore(playedRoutingNote('C', 2, 1) + '<backup><duration>2</duration></backup>' + playedRoutingNote('C', 1, 2));
  for (const document of [score, emptyGrouped(score)]) {
    const state = parseMidiPerformance(await exportScoreMidi(document)), played = performanceNotes(state);
    assert.equal(new Set(played.map(note => note.channel)).size, 2);
    assert.deepEqual(played.map(note => [note.startTick / state.ticksPerQuarterNote, note.endTick / state.ticksPerQuarterNote]).sort((a,b)=>a[1]!-b[1]!), [[0, 1], [0, 2]]);
  }
  const fixed = importScoreDocument(score.xml.replace('<midi-program>1</midi-program>', '<midi-channel>1</midi-channel><midi-program>1</midi-program>'));
  for (const document of [fixed, emptyGrouped(fixed)]) {
    const state=parseMidiPerformance(await exportScoreMidi(document)),notes=performanceNotes(state);
    assert.equal(new Set(notes.map(note=>note.channel)).size,2);
    assert.deepEqual(notes.map(note=>[note.startTick/state.ticksPerQuarterNote,note.endTick/state.ticksPerQuarterNote]).sort((a,b)=>a[1]!-b[1]!),[[0,1],[0,2]]);
    for(const note of notes) assert.ok(state.tracks.flatMap(track=>track.events).some(event=>event.kind==='channel'&&event.status===(0xc0|note.channel-1)&&event.data[0]===0&&event.tick===0));
  }
});
test('explicit initial programs on a shared route conflict in both pure and grouped playback', async () => {
  const part = (id: string, program: number) => `<score-part id="${id}"><part-name>${id}</part-name><midi-instrument id="I${id}"><midi-channel>1</midi-channel><midi-program>${program}</midi-program></midi-instrument></score-part>`;
  const body = (id: string, pitch: string) => `<part id="${id}"><measure number="1"><attributes><divisions>1</divisions></attributes>${playedRoutingNote(pitch, 1, 1)}</measure></part>`;
  const score = importScoreDocument(`<score-partwise><part-list>${part('P1', 1)}${part('P2', 5)}</part-list>${body('P1', 'C')}${body('P2', 'D')}</score-partwise>`);
  for (const document of [score, emptyGrouped(score)]) await assert.rejects(exportScoreMidi(document), error => { assert.match((error as Error).message, /P1.*P2.*shared MIDI channel state.*port 1, channel 1/u); return true; });
});


test('unbound destination notes query the physical source position after a port change', async () => {
  const bytes = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [[
    { type: 'noteOn', deltaTime: 0, channel: 0, noteNumber: 60, velocity: 90 }, { type: 'noteOff', deltaTime: 480, channel: 0, noteNumber: 60, velocity: 40 },
    { type: 'portPrefix', deltaTime: 0, port: 3 }, { type: 'noteOn', deltaTime: 480, channel: 0, noteNumber: 62, velocity: 80 }, { type: 'noteOff', deltaTime: 480, channel: 0, noteNumber: 62, velocity: 40 }, { type: 'endOfTrack', deltaTime: 480 },
  ]] }));
  const score = scorePerformanceView((await importMidiScore(bytes, { title: 'Dynamic port' })).document), group = score.groups[0]!;
  if (group.kind !== 'midi') throw new Error('Expected MIDI source');
  const removed = performanceNotes(group.performance).find(note => note.pitch === 62)!;
  group.performance = applyMidiPerformanceEditsWithResult(group.performance, [{ type: 'delete-note', id: removed.id }]).state;
  group.endpointResiduals = group.endpointResiduals.filter(value => value.sourceId !== removed.id); score.bindings = score.bindings.filter(value => value.source.sourceId !== removed.id);
  const state = parseMidiPerformance(await exportScoreMidi(snapshotScoreDocument(score))), actual: number[][] = [];
  for (const track of state.tracks) { let port = 0; for (const event of track.events) {
    if (event.kind === 'meta' && event.metaType === 0x21) port = Buffer.from(event.dataBase64, 'base64')[0]!;
    if (event.kind === 'channel' && (event.status & 0xf0) === 0x90 && event.data[1]! > 0) actual.push([event.data[0]!, event.tick / state.ticksPerQuarterNote, port]);
  } }
  assert.deepEqual(actual, [[60, 0, 0], [62, 2, 3]]);
});


test('an explicit XML initial program also conflicts with an independent raw source on that route', async () => {
  const bytes = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 100 }, tracks: [[
    { type: 'programChange', deltaTime: 0, channel: 0, programNumber: 24 }, { type: 'noteOn', deltaTime: 0, channel: 0, noteNumber: 60, velocity: 90 },
    { type: 'noteOff', deltaTime: 100, channel: 0, noteNumber: 60, velocity: 40 }, { type: 'endOfTrack', deltaTime: 300 },
  ]] }));
  const score = scorePerformanceView((await importMidiScore(bytes, { title: 'Source program' })).document);
  score.xml = importScoreDocument(score.xml.replace('</part-list>', '<score-part id="P2"><part-name>Second</part-name><midi-instrument id="I2"><midi-channel>1</midi-channel><midi-program>5</midi-program></midi-instrument></score-part></part-list>').replace('</score-partwise>', `<part id="P2"><measure number="1"><attributes><divisions>1</divisions></attributes>${playedRoutingNote('D', 1, 1)}</measure></part></score-partwise>`)).xml;
  await assert.rejects(exportScoreMidi(score), /independent control state/u);
});
