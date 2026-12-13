import assert from 'node:assert/strict';
import test from 'node:test';
import Fraction from 'fraction.js';
import { writeMidi } from 'midi-file';
import { importClipScore } from '../../src/score/clip-source.js';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { parseMidiPerformance, performanceNotes } from '../../src/score/midi-performance.js';
import { importMidiScore } from '../../src/score/midi.js';
import { joinPlayback, occurrencePlayback, occurrenceVisits, span } from '../../src/score/occurrence-playback.js';
import { projectOccurrenceRanges } from '../../src/score/occurrence-range.js';
import { appendScoreSource, projectFromLeaf, scoreOwnerView } from '../../src/score/project.js';
import { ScoreError } from '../../src/score/types.js';

function repeatedPhrase(alter = '') {
  return projectFromLeaf(importScoreDocument(`<score-partwise>
    <part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P">
    <measure number="0" implicit="yes"><attributes><divisions>2</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>
    <note><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration></note></measure>
    <measure number="1"><barline location="left"><repeat direction="forward"/></barline>
    <note><pitch><step>C</step>${alter}<octave>4</octave></pitch><duration>4</duration></note>
    <barline location="right"><repeat direction="backward"/></barline></measure>
    <measure number="2"><note><pitch><step>G</step><octave>4</octave></pitch><duration>4</duration></note></measure>
    </part></score-partwise>`));
}

test('a project range follows the performed pickup and repeat and keeps whole sources unbounded', async () => {
  const project = repeatedPhrase(), item = project.occurrences[0]!;
  item.at = '1/3';
  const ranges = projectOccurrenceRanges(project);
  const at = new Fraction('1/3'), end = ranges.end(item);
  assert.equal(end.toFraction(), '41/6');
  assert.equal(ranges.slice(item, new Fraction(0), at), undefined);
  assert.equal(ranges.slice(item, end, end.add(1)), undefined);
  assert.deepEqual(ranges.slice(item, new Fraction(0), end.add(1)), {});
  const crop = ranges.slice(item, at.add(2), at.add(5));
  assert.deepEqual(crop, { sourceStart: '2', sourceEnd: '5' });
  const midi = parseMidiPerformance(await exportScoreMidi({ ...project, occurrences: [{ ...item, ...crop, at: '0' }] }));
  const beat = (tick: number) => new Fraction(tick, midi.ticksPerQuarterNote).toFraction();
  assert.deepEqual(performanceNotes(midi).map(n => [n.pitch, beat(n.startTick), beat(n.endTick)]),
    [[60, '0', '1/2'], [60, '1/2', '5/2'], [67, '5/2', '3']]);
});

test('a microtonal phrase keeps the written repeat clock and pitch after cropping', () => {
  const project = repeatedPhrase('<alter>0.5</alter>'), item = project.occurrences[0]!;
  const ranges = projectOccurrenceRanges(project);
  const crop = ranges.slice(item, new Fraction('5/2'), new Fraction(8));
  assert.deepEqual(crop, { sourceStart: '5/2', sourceEnd: '13/2', naturalEnds: ['4'] });
  const view = scoreOwnerView({ ...project, occurrences: [{ ...item, ...crop }] });
  assert.deepEqual(inspectScoreDocument(view).notes.map(n => n.midiPitch), [60.5, 67]);
});

test('zero-time measures at a repeat exit belong to the visits that crossed their barlines', () => {
  const words = (text: string) => `<direction><direction-type><words>${text}</words></direction-type></direction>`;
  const project = projectFromLeaf(importScoreDocument(`<score-partwise>
    <part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P">
    <measure number="1"><attributes><divisions>1</divisions><time><senza-misura/></time></attributes>
    <barline location="left"><repeat direction="forward"/></barline><forward><duration>4</duration></forward></measure>
    <measure number="2">${words('rit.')}</measure>
    <measure number="3"><forward><duration>4</duration></forward></measure>
    <measure number="4">${words('caesura')}<barline location="right"><repeat direction="backward"/></barline></measure>
    <measure number="5">${words('attacca')}</measure></part></score-partwise>`));
  const item = project.occurrences[0]!, ranges = projectOccurrenceRanges(project);
  function marks(start: number, end: number) {
    const crop = ranges.slice(item, new Fraction(start), new Fraction(end));
    const view = scoreOwnerView({ ...project, occurrences: [{ ...item, ...crop }] });
    return inspectScoreDocument(view).annotations.flatMap(a => a.kind === 'words' ? [[a.position.measureIndex, a.text]] : []);
  }
  assert.deepEqual(marks(0, 4), []);
  assert.deepEqual(marks(4, 8), [[0, 'rit.'], [2, 'caesura']]);
  assert.deepEqual(marks(12, 16), [[0, 'rit.'], [2, 'caesura'], [3, 'attacca']]);
});

function takeWithTerminalControls() {
  return importMidiScore(Uint8Array.from(writeMidi({
    header: { format: 0, numTracks: 1, ticksPerBeat: 480 },
    tracks: [[
      { type: 'noteOn', channel: 2, deltaTime: 17, noteNumber: 60, velocity: 92 },
      { type: 'noteOff', channel: 2, deltaTime: 462, noteNumber: 60, velocity: 25 },
      { type: 'controller', channel: 2, deltaTime: 222, controllerType: 64, value: 0 },
      { type: 'pitchBend', channel: 2, deltaTime: 0, value: -500 },
      { type: 'endOfTrack', deltaTime: 0 },
    ]],
  })), { title: 'Keys' });
}

test('one range clips to each recording end independently of notation padding and the Clip origin', async () => {
  const midi = await takeWithTerminalControls();
  const clip = await importClipScore([{ pitch: 64, startTime: 0, duration: 1 }],
    { title: 'Guitar', sourceStartBeat: -2, sourceEndBeat: 1.5 });
  const project = appendScoreSource(midi.document, clip.document);
  const added = project.occurrences.pop()!;
  const ranges = projectOccurrenceRanges(project);
  // A retained source can be placed and copied in the same arrangement batch.
  project.occurrences.push({ ...added, at: '1/3' });
  assert.deepEqual(project.occurrences.map(item => ranges.end(item).toFraction()), ['701/480', '35/6']);
  assert.deepEqual(project.occurrences.map(item => ranges.slice(item, new Fraction(1), new Fraction(6))), [
    { sourceStart: '1', sourceEnd: '701/480', naturalEnds: ['221/480'] },
    { sourceStart: '2/3', sourceEnd: '11/2', naturalEnds: ['29/6'] },
  ]);
});

test('cutting inside or between loop visits preserves the restart point, partial final visit and exact seam', () => {
  const project = repeatedPhrase(), ranges = projectOccurrenceRanges(project);
  const playback = { sourceStart: '2', sourceEnd: '5', playLength: '10', repeatFrom: '1/2' };
  const item = { ...project.occurrences[0]!, at: '1/3', ...playback };
  const at = new Fraction(item.at), end = ranges.end(item);
  assert.deepEqual(ranges.slice(item, at, end), playback);
  const middle = ranges.slice(item, at.add('11/3'), end)!;
  const visits = [...occurrenceVisits([{ id: 'copy', sourceId: item.sourceId, ...middle }])];
  assert.deepEqual(visits.map(visit => [visit.at ?? '0', visit.sourceStart, visit.sourceEnd]),
    [['0', '7/6', '5'], ['23/6', '1/2', '3']]);
  for (const position of ['1/3', '3', '11/3', '15/2', '35/4']) {
    const cut = at.add(position);
    const left = ranges.slice(item, at, cut)!, right = ranges.slice(item, cut, end)!;
    assert.equal(span(left).toFraction(), position);
    assert.deepEqual(joinPlayback({ id: item.id, sourceId: item.sourceId, at: item.at, ...left },
      { id: 'right', sourceId: item.sourceId, laneId: item.id, at: cut.toFraction(), ...right }), playback);
  }
});

test('a trailing silence follows its source window and cannot become a standalone source reference', () => {
  const project = repeatedPhrase(), ranges = projectOccurrenceRanges(project);
  const playback = { sourceStart: '2', sourceEnd: '4', playLength: '5' };
  const item = { ...project.occurrences[0]!, ...playback };
  const left = ranges.slice(item, new Fraction(0), new Fraction(1));
  const right = ranges.slice(item, new Fraction(1), new Fraction(7));
  assert.deepEqual(right, { sourceStart: '3', sourceEnd: '4', playLength: '4' });
  assert.deepEqual(joinPlayback({ id: item.id, sourceId: item.sourceId, ...left },
    { id: 'right', sourceId: item.sourceId, laneId: item.id, at: '1', ...right }), playback);
  assert.throws(() => ranges.slice(item, new Fraction(2), new Fraction(5)),
    (error: unknown) => error instanceof ScoreError && error.code === 'invalid-edit');
  assert.equal(ranges.slice(item, new Fraction(2), new Fraction(5), 'copy'), undefined);
});

test('whole sources can join each other or a contiguous partial visit against their performed duration', () => {
  const project = repeatedPhrase(), ranges = projectOccurrenceRanges(project);
  const first = project.occurrences[0]!, end = ranges.sourceEnd(first.sourceId);
  const next = { id: 'next', laneId: first.id, sourceId: first.sourceId, at: end.toFraction() };
  assert.deepEqual(joinPlayback(first, next, end),
    { sourceStart: '0', sourceEnd: '13/2', repeatFrom: '0', playLength: '13', naturalEnds: ['13/2', '13'] });
  assert.deepEqual(joinPlayback(first, { ...next, sourceStart: '1', sourceEnd: '3' }, end),
    { sourceStart: '0', sourceEnd: '13/2', repeatFrom: '1', playLength: '17/2', naturalEnds: ['13/2'] });
  assert.deepEqual(joinPlayback({ ...first, sourceStart: '2', sourceEnd: '13/2' }, { ...next, at: '9/2' }, end),
    { sourceStart: '2', sourceEnd: '13/2', repeatFrom: '0', playLength: '11', naturalEnds: ['11'] });
});

test('terminal controls follow distinct, ordered visit ends through a partial final loop', () => {
  const loop = (ends: unknown) => occurrencePlayback('1', '3', '6', '0', ends);
  const playback = loop(['4/2', '12/2']);
  assert.deepEqual(playback.naturalEnds, ['2', '6']);
  const visits = [...occurrenceVisits([{ id: 'theme', sourceId: 'music', ...playback }])];
  assert.deepEqual(visits.map(v => [v.at ?? '0', v.sourceEnd, !!v.naturalEnd]),
    [['0', '3', true], ['2', '3', false], ['5', '1', true]]);
  for (const ends of [['1'], ['3'], ['7'], ['2', '4/2'], ['6', '5'], [2], '2'])
    assert.throws(() => loop(ends), ScoreError);
  assert.throws(() => occurrencePlayback('1', '3', '6', undefined, ['2']), ScoreError);
});

test('joining requires adjacent placements on the same staff and a representable source path', () => {
  const first = { id: 'a', sourceId: 'take', sourceStart: '0', sourceEnd: '1' };
  const next = { id: 'b', laneId: 'a', sourceId: 'take', sourceStart: '1', sourceEnd: '2', at: '1' };
  assert.deepEqual(joinPlayback(first, next), { sourceStart: '0', sourceEnd: '2' });
  for (const change of [{ laneId: 'other' }, { sourceId: 'other' }, { at: '2' }, { sourceStart: '3/2' }])
    assert.equal(joinPlayback(first, { ...next, ...change }), undefined);
  const loop = { ...first, repeatFrom: '0', playLength: '1024' };
  assert.equal(joinPlayback(loop, { ...next, at: '1024', sourceStart: '0', sourceEnd: '1' }), undefined);
  assert.equal(joinPlayback({ ...first, repeatFrom: '0', playLength: '3/2' },
    { ...next, at: '3/2', sourceStart: '3/4', sourceEnd: '1' }), undefined);
});
