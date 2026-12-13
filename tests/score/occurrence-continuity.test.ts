import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMidi, writeMidi } from 'midi-file';
import { importClipScore } from '../../src/score/clip-source.js';
import { importScoreDocument } from '../../src/score/document.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { importMidiScore } from '../../src/score/midi.js';
import { projectScoreNotes, type PerformanceOrigin } from '../../src/score/note-performance.js';
import { arrangeScore, projectFromLeaf, scoreOwnerView, type ScoreProjectV3 } from '../../src/score/project.js';

async function recording() {
  const { document } = await importMidiScore(Uint8Array.from(writeMidi({
    header: { format: 0, numTracks: 1, ticksPerBeat: 480 },
    tracks: [[
      { type: 'programChange', deltaTime: 0, channel: 5, programNumber: 19 },
      { type: 'controller', deltaTime: 0, channel: 5, controllerType: 64, value: 127 },
      { type: 'noteOn', deltaTime: 240, channel: 5, noteNumber: 60, velocity: 84 },
      { type: 'noteOn', deltaTime: 720, channel: 5, noteNumber: 60, velocity: 81 },
      { type: 'noteOff', deltaTime: 240, channel: 5, noteNumber: 60, velocity: 53 },
      { type: 'noteOff', deltaTime: 480, channel: 5, noteNumber: 60, velocity: 51 },
      { type: 'controller', deltaTime: 240, channel: 5, controllerType: 64, value: 0 },
      { type: 'pitchBend', deltaTime: 0, channel: 5, value: -500 },
      { type: 'endOfTrack', deltaTime: 0 },
    ]],
  })), { title: 'Piano' });
  return projectFromLeaf(document, { currentSourceId: 'take' });
}

const split = (project: ScoreProjectV3, at: string) => arrangeScore(project, [
  { type: 'split-occurrence', occurrenceId: project.occurrences[0]!.id, at },
]);

async function played(owner: Parameters<typeof exportScoreMidi>[0]) {
  const { header, tracks } = parseMidi(await exportScoreMidi(owner));
  return tracks.flatMap(track => {
    let tick = 0;
    return track.map(event => ({ event, at: (tick += event.deltaTime) / header.ticksPerBeat! }));
  });
}

test('splitting a recording retains its FIFO unisons, pedal, terminal controls and the owner of each attack', async () => {
  const project = await recording();
  const original = await exportScoreMidi(project), before = await projectScoreNotes(project);
  const divided = await split(project, '2'), [first, second] = divided.occurrences;
  assert.deepEqual(await exportScoreMidi(divided), original);
  const origins = new Map<string, PerformanceOrigin>();
  const { notes } = await projectScoreNotes(divided, { origins });
  assert.deepEqual(notes.map(({ id, start, end, velocity, releaseVelocity }) => [
    start.toFraction(), end.toFraction(), velocity, releaseVelocity, origins.get(id)!.visitId, origins.get(id)!.complete,
  ]), [['1/2', '5/2', 84, 53, first!.id, true], ['2', '7/2', 81, 51, first!.id, true]]);
  assert.deepEqual(notes, before.notes);
  const joined = await arrangeScore(divided, [{ type: 'join-occurrences', firstId: first!.id, secondId: second!.id }]);
  assert.deepEqual(await exportScoreMidi(joined), original);
  assert.deepEqual(await projectScoreNotes(joined), before);
  const copy = (owner: ScoreProjectV3) => arrangeScore(owner, [{ type: 'copy-project-range', start: '0', end: '4', at: '6' }]);
  assert.deepEqual(await exportScoreMidi(await copy(divided)), await exportScoreMidi(await copy(project)));
});

test('a fixed half-open window retains its end even when it matches the source duration', async () => {
  const project = await recording();
  Object.assign(project.occurrences[0]!, { sourceStart: '0', sourceEnd: '4' });
  const original = await exportScoreMidi(project);
  const divided = await split(project, '2'), [first, second] = divided.occurrences;
  assert.deepEqual(await exportScoreMidi(divided), original);
  const joined = await arrangeScore(divided, [{ type: 'join-occurrences', firstId: first!.id, secondId: second!.id }]);
  assert.deepEqual(await exportScoreMidi(joined), original);
});

test('a moved or copied suffix keeps the terminal pitch bend and recorded order on its original channel', async () => {
  const project = await recording(), divided = await split(project, '2');
  const moved = await arrangeScore(divided, [{ type: 'move-occurrence', occurrenceId: divided.occurrences[1]!.id, at: '6' }]);
  const copied = await arrangeScore(project, [{ type: 'copy-project-range', start: '2', end: '4', at: '6' }]);
  for (const owner of [moved, copied]) {
    const last = (await played(owner)).filter(({ at, event }) => at === 8 && 'channel' in event);
    assert.deepEqual(last.map(({ event }) => [event.type, 'channel' in event && event.channel, 'value' in event && event.value]),
      [['controller', 5, 0], ['pitchBend', 5, -500]]);
  }
});

test('a cropped repeat keeps each jump but carries a held pedal through a cut inside a visit', async () => {
  const project = await recording();
  Object.assign(project.occurrences[0]!, { at: '1/4', sourceStart: '1/4', sourceEnd: '15/4', repeatFrom: '1/4', playLength: '7' });
  const original = await exportScoreMidi(project), before = await projectScoreNotes(project);
  assert.deepEqual(before.notes.map(n => [n.start.toFraction(), n.end.toFraction()]), [
    ['1/2', '5/2'], ['2', '7/2'], ['4', '6'], ['11/2', '7'],
  ]);
  assert.equal(new Set(before.notes.map(n => n.id)).size, 4);
  for (const at of ['2', '15/4', '25/4']) {
    const divided = await split(project, at);
    assert.deepEqual(await exportScoreMidi(divided), original);
    assert.deepEqual(await projectScoreNotes(divided), before);
  }
});

test('a source jump, another lane or a silent project gap starts a separate Clip attack', async () => {
  const { document } = await importClipScore([{ pitch: 64, startTime: 0, duration: 4, velocity: 95 }],
    { title: 'Keys', sourceStartBeat: 0, sourceEndBeat: 4 });
  const divided = await split(projectFromLeaf(document, { playback: { current: { sourceStart: '0', sourceEnd: '4' } } }), '2');
  const [first, second] = divided.occurrences;
  for (const [left, right, expected] of [
    [{}, { sourceStart: '1', sourceEnd: '3' }, [['0', '2'], ['2', '4']]],
    [{}, { laneId: 'other' }, [['0', '2'], ['2', '4']]],
    [{}, { at: '3' }, [['0', '2'], ['3', '5']]],
    [{ playLength: '3' }, { at: '3' }, [['0', '2'], ['3', '5']]],
  ] as const) {
    const owner = { ...divided, occurrences: [{ ...first!, ...left }, { ...second!, ...right }] };
    const origins = new Map<string, PerformanceOrigin>();
    const { notes } = await projectScoreNotes(owner, { origins });
    assert.deepEqual(notes.map(n => [n.start.toFraction(), n.end.toFraction()]), expected);
    assert.ok(notes.every(n => !origins.get(n.id)!.complete));
    const events = parseMidi(await exportScoreMidi(owner)).tracks.flat();
    assert.equal(events.filter(e => e.type === 'noteOn').length, 2);
  }
});

test('a continuous score carries the written pedal, program and dynamics until an independent entry', async () => {
  const note = (step: string) => `<note><pitch><step>${step}</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>`;
  const source = importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Keys</part-name>
    <score-instrument id="I"><instrument-name>Piano</instrument-name></score-instrument>
    <midi-instrument id="I"><midi-channel>2</midi-channel><midi-program>2</midi-program></midi-instrument></score-part></part-list>
    <part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes>
    ${note('C')}<sound damper-pedal="yes" dynamics="20"><midi-instrument id="I"><midi-program>5</midi-program></midi-instrument></sound>
    ${note('D')}${note('E')}${note('F')}<sound damper-pedal="no"/>
    </measure></part></score-partwise>`);
  const divided = await split(projectFromLeaf(source), '2');
  const first = divided.occurrences[0]!;
  divided.occurrences.push({ id: 'again', sourceId: first.sourceId, laneId: first.id, at: '5', sourceStart: '0', sourceEnd: '1' });
  const view = scoreOwnerView(divided);
  assert.deepEqual(view.diagnostics ?? [], []);
  for (const owner of [divided, importScoreDocument(view.xml)]) {
    const events = await played(owner);
    assert.deepEqual(events.flatMap(({ event, at }) => event.type === 'controller' && event.controllerType === 64 ? [[at, event.value]] : []),
      [[1, 127], [4, 0]]);
    assert.deepEqual(events.flatMap(({ event, at }) => event.type === 'programChange' ? [[at, event.programNumber]] : []),
      [[0, 1], [1, 4], [5, 1]]);
    assert.deepEqual(events.flatMap(({ event, at }) => event.type === 'noteOn' ? [[at, event.velocity]] : []),
      [[0, 80], [1, 18], [2, 18], [3, 18], [5, 80]]);
  }
});

test('a split in a delayed pedal release keeps the written offset and the independent Clip duration', async () => {
  const source = (level: number) => importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Keys</part-name></score-part></part-list>
    <part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes>
    <sound damper-pedal="yes"/><note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>
    <sound damper-pedal="${level}"><offset>2</offset></sound></measure></part></score-partwise>`);
  const project = projectFromLeaf(source(40)), divided = await split(project, '5');
  assert.deepEqual(await projectScoreNotes(divided), await projectScoreNotes(project));
  assert.deepEqual(await exportScoreMidi(divided), await exportScoreMidi(project));
  const releases = async (owner: Parameters<typeof played>[0]) => (await played(owner))
    .flatMap(({ event, at }) => event.type === 'controller' && event.controllerType === 64 ? [[at, event.value]] : []);
  assert.deepEqual(await releases(importScoreDocument(scoreOwnerView(divided).xml)), [[0, 127], [6, 51]]);
  const cut = await split(project, '3');
  const moved = await arrangeScore(cut, [{ type: 'move-occurrence', occurrenceId: cut.occurrences[1]!.id, at: '7' }]);
  for (const owner of [moved, importScoreDocument(scoreOwnerView(moved).xml)]) {
    assert.deepEqual(await releases(owner), [[0, 127], [3, 0], [7, 127], [10, 51]]);
  }
  for (const [level, expected] of [
    [40, [[0, 127], [6, 51], [7, 127], [10, 51]]],
    [80, [[0, 127], [6, 102], [6, 0], [7, 127], [10, 102]]],
  ] as const) {
    const copy = await arrangeScore(projectFromLeaf(source(level)), [{ type: 'copy-project-range', start: '3', end: '6', at: '7' }]);
    assert.deepEqual(await releases(copy), expected);
    assert.deepEqual(await releases(importScoreDocument(scoreOwnerView(copy).xml)), expected);
  }
});
