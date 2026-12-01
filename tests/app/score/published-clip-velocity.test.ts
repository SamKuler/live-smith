import assert from 'node:assert/strict';
import test from 'node:test';
import { writeMidi } from 'midi-file';
import { importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { exportScoreMidi } from '../../../src/score/midi-export.js';
import { parseMidiPerformance } from '../../../src/score/midi-performance.js';
import { projectScoreNotes } from '../../../src/score/note-performance.js';
import { projectFromLeaf } from '../../../src/score/project.js';
import { readScoreDraft } from '../../../src/storage/score-drafts.js';
import { playedNote, score } from '../../live/support/score-publication-host.js';
import { publicationScore, publicationWindow, publishForReadback } from './support/publication-window.js';

const twoNotes = score(playedNote('first', 4) + playedNote('second', 5));

test('a simultaneous triad identifies the edited chord tones after Live reorders them', async t => {
  const tone = (id: string, step: string) => playedNote(id, 4).replace('<pitch>', '<chord/><pitch>').replace('<step>C', '<step>' + step);
  const h = await publicationWindow(t, score(playedNote('root', 4) + tone('third', 'E') + tone('fifth', 'G')));
  const target = await publishForReadback(h, 'P2');
  const notes = h.created[0]!.notes;
  notes.find(n => n.pitch === 64)!.velocity = 52;
  notes.find(n => n.pitch === 67)!.releaseVelocity = 11;
  notes.reverse();

  await h.call('live_reload', {targetId: target.targetId});
  const doc = (await readScoreDraft(h.dir, h.session.id, h.params().draftId)).document;
  const played = await projectScoreNotes(doc, {parts: new Set(['P2'])});
  assert.deepEqual(new Map(played.notes.map(n => [n.pitch, [n.velocity, n.releaseVelocity]])),
    new Map([[60, [80, 64]], [64, [52, 64]], [67, [80, 11]]]));
  const baseline = (await h.ledger())!.targets[0]!.baseline;
  assert.deepEqual(baseline.sources.map(n => [n.id, n.pitch]), target.baseline.sources.map(n => [n.id, n.pitch]));
});

test('an independent repitch can share the readback with a chord-tone velocity edit', async t => {
  const tone = (id: string, step: string) => playedNote(id, 4).replace('<pitch>', '<chord/><pitch>').replace('<step>C', '<step>' + step);
  const long = playedNote('last', 5).replace('<duration>1', '<duration>2').replace('quarter', 'half');
  const h = await publicationWindow(t, score(playedNote('root', 4) + tone('third', 'E') + tone('fifth', 'G') + long));
  const target = await publishForReadback(h, 'P2'), revision = h.params().expectedRevision;
  const notes = h.created[0]!.notes;
  notes.find(n => n.pitch === 64)!.velocity = 53;
  notes.find(n => n.pitch === 72)!.pitch = 74;
  notes.reverse();
  await h.call('live_reload', {targetId: target.targetId});
  const read = async () => {
    const {document} = await readScoreDraft(h.dir, h.session.id, h.params().draftId);
    return (await projectScoreNotes(document, {parts: new Set(['P2'])})).notes.map(n => [n.pitch, n.velocity]).sort((a,b) => a[0]!-b[0]!);
  };
  assert.deepEqual(await read(), [[60, 80], [64, 53], [67, 80], [74, 80]]);
  assert.equal(h.params().expectedRevision, revision + 1);
  const baseline = (await h.ledger())!.targets[0]!.baseline;
  assert.deepEqual(baseline.snapshot.notes, notes);
  await h.call('history', {direction:'undo'});
  assert.deepEqual(await read(), [[60, 80], [64, 80], [67, 80], [72, 80]]);
});

for (const retained of ['velocity', 'releaseVelocity'] as const)
test('swapped beats retain their ' + retained + ' evidence when the other endpoint changes', async t => {
  const lyric = (id: string, word: string) => playedNote(id,4).replace('</note>', '<lyric><text>'+word+'</text></lyric></note>');
  const h = await publicationWindow(t, score(lyric('a','one') + lyric('b','two')));
  const type = retained === 'velocity' ? 'set-note-velocity' : 'set-note-release-velocity';
  await h.call('edit', {edits:[{type, noteId:'a', [retained]:48}, {type, noteId:'b', [retained]:96}]});
  const target = await publishForReadback(h, 'P2');
  const read = () => readScoreDraft(h.dir, h.session.id, h.params().draftId);
  const prior = await read(), ledger = await h.ledger(), writes = {...h.writes};
  const notes = h.created[0]!.notes, [first, second] = notes;
  [first!.startTime, second!.startTime] = [second!.startTime, first!.startTime];
  async function expectConflict() {
    const observed = notes.map(n => ({...n}));
    await assert.rejects(h.call('live_reload', {targetId:target.targetId}), /cannot be matched/);
    assert.deepEqual(await read(), prior);
    assert.deepEqual(await h.ledger(), ledger);
    assert.deepEqual(notes, observed);
    assert.deepEqual(h.writes, writes);
  }
  await expectConflict();
  first![retained === 'velocity' ? 'releaseVelocity' : 'velocity'] = 23;
  await expectConflict();
});

test('same-pitch notes in a reordered Clip retain their source IDs and the simultaneous voice keeps its own lane', async t => {
  const upper = (id: string) => playedNote(id, 4).replace('<type>', '<voice>1</voice><type>');
  const lower = playedNote('lower', 4).replace('<type>', '<voice>2</voice><type>');
  const h = await publicationWindow(t, score(upper('first') + upper('second') + '<backup><duration>2</duration></backup>' + lower));
  await publishForReadback(h, 'P2');
  const [target, peer] = (await h.ledger())!.targets;
  assert.equal(target!.baseline.sources.length, 2);
  assert.equal(peer!.baseline.sources.length, 1);
  const writes = {...h.writes};
  const remote = h.created[0]!.notes;
  remote.find(n => n.startTime === 0)!.velocity = 127;
  remote.find(n => n.startTime === 1)!.releaseVelocity = 7;
  remote.reverse();
  await h.call('live_reload', {targetId: target!.targetId});
  const owner = (await readScoreDraft(h.dir, h.session.id, h.params().draftId)).document;
  const {notes} = await projectScoreNotes(owner, {parts: new Set(['P2'])});
  const velocities = new Map(notes.map(n => [n.id, [n.velocity, n.releaseVelocity]]));
  for (const row of target!.baseline.sources)
    assert.deepEqual(velocities.get(row.id), row.startTime === 0 ? [127, 64] : [80, 7]);
  assert.deepEqual(velocities.get(peer!.baseline.sources[0]!.id), [80, 64]);
  const targets = (await h.ledger())!.targets;
  assert.deepEqual(targets[0]!.baseline.sources.map(n => n.id), target!.baseline.sources.map(n => n.id));
  assert.deepEqual(targets[1], peer);
  assert.deepEqual(h.writes, writes);
});

test('a published source merges pitch and velocities on ties in one undo step', async t => {
  const tied = score(playedNote('head', 4).replace('<type>', '<tie type="start"/><type>') +
    playedNote('tail', 4).replace('<type>', '<tie type="stop"/><type>') + playedNote('second', 5));
  const h = await publicationWindow(t, tied);
  await h.window.importFile('Other.musicxml', Buffer.from(twoNotes), h.params());
  const sourceId = h.window.snapshot().workspace.sources![0]!.id;
  const target = await publishForReadback(h, 'P2', sourceId);
  const writes = {...h.writes};
  await h.call('edit', {sourceId, edits: [{type: 'set-note-velocity', noteId: 'second', velocity: 119}]});

  const read = async () => (await readScoreDraft(h.dir, h.session.id, h.params().draftId)).document;
  async function performed() {
    const owner = await read();
    assert.equal(owner.version, 3);
    const source = owner.sources.find(s => s.id === sourceId)!;
    return (await projectScoreNotes(source.document, {parts: new Set(['P2'])})).notes.map(n =>
      [n.pitch, n.velocity, n.releaseVelocity, n.start.toFraction(), n.end.toFraction()]);
  }
  const local = await performed();
  const revision = h.params().expectedRevision;
  const remote = h.created[0]!.notes;
  Object.assign(remote[0]!, {pitch: 62, velocity: 1, releaseVelocity: 0});
  remote[1]!.releaseVelocity = 127;
  remote.reverse();
  await h.call('live_reload', {targetId: target.targetId});

  const merged = [[62, 1, 0, '0', '2'], [72, 119, 127, '2', '3']];
  assert.deepEqual(await performed(), merged);
  assert.equal(h.params().expectedRevision, revision + 1);
  const baseline = (await h.ledger())!.targets[0]!.baseline;
  assert.deepEqual(baseline.sources.map(n => [n.id, n.pitch, n.velocity, n.releaseVelocity]), [
    [target.baseline.sources[0]!.id, 62, 1, 0], [target.baseline.sources[1]!.id, 72, 80, 127],
  ]);
  await h.call('history', {direction: 'undo'});
  assert.deepEqual(await performed(), local);
  await h.call('history', {direction: 'redo'});
  assert.deepEqual(await performed(), merged);
  assert.deepEqual(h.writes, writes);
});

for (const field of ['velocity', 'releaseVelocity'] as const) {
  test('conflicting ' + field + ' on the second note preserves the entire draft and Clip baseline', async t => {
    const h = await publicationWindow(t, twoNotes);
    const target = await publishForReadback(h, 'P2');
    const edit = field === 'velocity'
      ? {type: 'set-note-velocity', noteId: 'second', velocity: 101}
      : {type: 'set-note-release-velocity', noteId: 'second', releaseVelocity: 101};
    await h.call('edit', {edits: [edit]});
    const read = () => readScoreDraft(h.dir, h.session.id, h.params().draftId);
    const prior = await read(), ledger = await h.ledger(), writes = {...h.writes};
    const notes = h.created[0]!.notes;
    Object.assign(notes[0]!, {pitch: 63, velocity: 55});
    notes[1]![field] = 36;
    const observed = notes.map(n => ({...n}));

    await assert.rejects(h.call('live_reload', {targetId: target.targetId}), /velocity/i);
    assert.deepEqual(await read(), prior);
    assert.deepEqual(await h.ledger(), ledger);
    assert.deepEqual(notes, observed);
    assert.deepEqual(h.writes, writes);
  });
}

test('matching local velocities confirm omitted Live defaults and keep the redo gesture', async t => {
  const h = await publicationWindow(t, twoNotes);
  const target = await publishForReadback(h, 'P2'), writes = {...h.writes};
  await h.call('edit', {edits: [
    {type: 'set-note-velocity', noteId: 'first', velocity: 100},
    {type: 'set-note-release-velocity', noteId: 'first', releaseVelocity: 0},
  ]});
  await h.call('edit', {edits: [{type: 'set-note-velocity', noteId: 'second', velocity: 41}]});
  await h.call('history', {direction: 'undo'});
  const prior = await readScoreDraft(h.dir, h.session.id, h.params().draftId);
  const row = h.created[0]!.notes[0]!;
  delete row.velocity;
  row.releaseVelocity = 0;
  await h.call('live_reload', {targetId: target.targetId});
  const accepted = (await h.ledger())!.targets[0]!.baseline;
  assert.deepEqual(accepted.snapshot.notes[0], row);
  const source = accepted.sources[0]!;
  assert.equal(source.velocity, undefined);
  assert.equal(source.releaseVelocity, 0);
  assert.deepEqual(await readScoreDraft(h.dir, h.session.id, h.params().draftId), prior);
  await h.call('history', {direction: 'redo'});
  const after = (await readScoreDraft(h.dir, h.session.id, h.params().draftId)).document;
  assert.equal((await projectScoreNotes(after, {parts: new Set(['P2'])})).notes[1]!.velocity, 41);
  assert.deepEqual(h.writes, writes);
});

test('velocity-only readback on a recorded drum preserves polyphonic pressure and exported event times', async t => {
  const input = Uint8Array.from(writeMidi({header: {format: 0, numTracks: 1, ticksPerBeat: 96}, tracks: [[
    {type: 'sysEx', data: [0x7e, 0x7f, 9, 1, 0xf7], deltaTime: 0},
    {type: 'noteOn', channel: 9, noteNumber: 36, velocity: 90, deltaTime: 0},
    {type: 'noteAftertouch', channel: 9, noteNumber: 36, amount: 77, deltaTime: 24},
    {type: 'noteOff', channel: 9, noteNumber: 36, velocity: 63, deltaTime: 72},
    {type: 'endOfTrack', deltaTime: 0},
  ]]}));
  const h = await publicationWindow(t, input);
  const part = inspectScoreDocument(h.window.snapshot().workspace.document).parts[0]!.id;
  const target = await publishForReadback(h, part), writes = {...h.writes};
  async function events() {
    const owner = (await readScoreDraft(h.dir, h.session.id, h.params().draftId)).document;
    const midi = parseMidiPerformance(await exportScoreMidi(owner));
    return midi.tracks.flatMap(track => track.events.filter(e => e.kind === 'channel')
      .map(e => [e.tick / midi.ticksPerQuarterNote, e.status, ...e.data]));
  }
  const prior = await events();
  const row = h.created[0]!.notes[0]!;
  Object.assign(row, {velocity: 97, releaseVelocity: 18});
  await h.call('live_reload', {targetId: target.targetId});
  assert.deepEqual(await events(), [[0, 0x99, 36, 97], [.25, 0xa9, 36, 77], [1, 0x89, 36, 18]]);
  await h.call('history', {direction: 'undo'});
  assert.deepEqual(await events(), prior);
  assert.deepEqual(h.writes, writes);
});

test('unrepresentable Live velocities preserve the actual Clip and the last confirmed score and baseline', async t => {
  const h = await publicationWindow(t, twoNotes);
  const target = await publishForReadback(h, 'P2');
  const read = () => readScoreDraft(h.dir, h.session.id, h.params().draftId);
  const prior = await read(), ledger = await h.ledger(), writes = {...h.writes};
  const notes = h.created[0]!.notes, original = {...notes[1]!};
  notes[0]!.velocity = 81;
  for (const [field, value] of [['velocity', 0], ['velocity', 65.5], ['releaseVelocity', 63.25], ['releaseVelocity', 128]] as const) {
    notes[1] = {...original, [field]: value};
    await assert.rejects(h.call('live_reload', {targetId: target.targetId}), /whole-number/);
    assert.deepEqual(await read(), prior);
    assert.deepEqual(await h.ledger(), ledger);
    assert.equal(notes[1]![field], value);
  }
  assert.deepEqual(h.writes, writes);
});

for (const situation of ['repeat', 'crop', 'linked Clip'] as const)
test('a velocity edit leaves the score and linked baselines intact across a ' + situation, async t => {
  const cropped = projectFromLeaf(importScoreDocument(score(playedNote('long', 4)
    .replace('<duration>1', '<duration>4').replace('quarter', 'whole'))));
  Object.assign(cropped.occurrences[0]!, {sourceStart: '1', sourceEnd: '3'});
  const input = situation === 'repeat' ? publicationScore : situation === 'crop' ? cropped : twoNotes;
  const h = await publicationWindow(t, input);
  if (situation === 'linked Clip') {
    await h.window.importFile('Other.musicxml', Buffer.from(twoNotes), h.params());
    await publishForReadback(h, 'P2', h.window.snapshot().workspace.sources![0]!.id);
  }
  const part = inspectScoreDocument(h.window.snapshot().workspace.document).parts[1]!.id;
  const target = await publishForReadback(h, part);
  const read = () => readScoreDraft(h.dir, h.session.id, h.params().draftId);
  const prior = await read(), ledger = await h.ledger(), writes = {...h.writes};
  const notes = h.created.at(-1)!.notes;
  notes[0]!.releaseVelocity = 13;
  await assert.rejects(h.call('live_reload', {targetId: target.targetId}),
    situation === 'repeat' ? /playback visits/ : situation === 'crop' ? /part of the original/ : /another linked Clip/);
  assert.deepEqual(await read(), prior);
  assert.deepEqual(await h.ledger(), ledger);
  assert.equal(notes[0]!.releaseVelocity, 13);
  assert.deepEqual(h.writes, writes);
});
