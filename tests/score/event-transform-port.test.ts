import assert from 'node:assert/strict';
import test from 'node:test';
import { parseScoreEdits } from '../../src/score/commands.js';
import { inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { importMidiScore } from '../../src/score/midi.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { parseMidiPerformance } from '../../src/score/midi-performance.js';
import { snapshotScoreDocument } from '../../src/score/snapshot.js';
import { midiPerformance, noteValues, portSourceBytes, routedEvents } from './support/port-source.js';

for (const [offset, start, port] of [['3', 1440, 4], ['7/4', 840, 3], ['2', 960, 4], ['3/2', 720, 3]] as const) {
  for (const mode of ['move', 'copy'] as const) test(`${mode} MIDI note to ${offset} retains its destination route through note-off`, async () => {
    const initial = (await importMidiScore(portSourceBytes(), { title: 'Ports', grid: '1/16' })).document;
    const source = inspectScoreDocument(initial).notes.find(note => note.midiPitch === 60)!;
    const editor = await createScoreEditor(initial), before = parseMidiPerformance(await exportScoreMidi(initial));
    const result = (await editor.apply(parseScoreEdits([{ type: 'transform-events', mode, noteIds: [source.id], anchorNoteId: source.id,
      target: { partId: source.partId, measureIndex: 0, offset } }]), 0)).document;
    const output = parseMidiPerformance(await exportScoreMidi(result));
    const moved = noteValues(output).find(note => note.pitch === 60 && note.startTick === start)!;
    assert.deepEqual(moved, { trackId: 'track-0', port, channel: 1, pitch: 60, startTick: start, endTick: start + 240, velocity: 91, releaseVelocity: 37 });
    const channelControls = (state: typeof output) => routedEvents(state).flat().filter(event => event.kind === 'channel' && (event.status & 0xf0) !== 0x80 && (event.status & 0xf0) !== 0x90);
    assert.deepEqual(channelControls(output), channelControls(before));
    assert.deepEqual(noteValues(output).filter(note => note.pitch === 67), noteValues(before).filter(note => note.pitch === 67));
    const sourceControls = (state: typeof output) => state.tracks.flatMap(track => track.events.filter(event => event.kind !== 'channel'));
    assert.deepEqual(sourceControls(midiPerformance(result)), sourceControls(midiPerformance(initial)));
    if (mode === 'copy') assert.deepEqual(noteValues(output).find(note => note.pitch === 60 && note.startTick === 0), noteValues(before).find(note => note.pitch === 60));
    const { revision: _beforeRevision, ...original } = initial;
    const { revision: _undoRevision, ...restored } = await editor.undo(result.revision);
    assert.deepEqual(restored, original);
    assert.deepEqual(routedEvents(parseMidiPerformance(await exportScoreMidi(editor.snapshot()))), routedEvents(before));
    assert.deepEqual(routedEvents(parseMidiPerformance(await exportScoreMidi(await editor.redo(editor.snapshot().revision)))), routedEvents(output));
  });
}

const transform = (id: string, partId: string, sharedAt: string, mode = 'move') => ({ type: 'transform-events', mode,
  noteIds: [id], anchorNoteId: id, target: { partId, sharedAt } });

test('continuous moves, copying, deletion and reopening preserve route history without retaining temporary prefixes', async () => {
  const initial = (await importMidiScore(portSourceBytes(), { title: 'Ports', grid: '1/16' })).document;
  const note = inspectScoreDocument(initial).notes.find(note => note.midiPitch === 60)!;
  let editor = await createScoreEditor(initial);
  const crossing = (await editor.apply(parseScoreEdits([transform(note.id, note.partId, '7/4')]), 0)).document;
  assert.equal(midiPerformance(crossing).version, 2);
  const reopened = snapshotScoreDocument(JSON.parse(JSON.stringify(crossing)));
  assert.deepEqual(reopened, crossing); editor = await createScoreEditor(reopened);
  const controls = midiPerformance(initial).tracks[0]!.events.filter(event => event.kind !== 'channel');
  const snapshots = [reopened];
  for (const [at, port] of [['2', 4], ['3/2', 3], ['3', 4], ['7/4', 3]] as const) {
    const result = (await editor.apply(parseScoreEdits([transform(note.id, note.partId, at)]), editor.snapshot().revision)).document;
    assert.equal(noteValues(parseMidiPerformance(await exportScoreMidi(result))).find(value => value.pitch === 60)!.port, port);
    assert.equal(midiPerformance(result).version, 2);
    assert.deepEqual(midiPerformance(result).tracks[0]!.events.filter(event => event.kind !== 'channel'), controls);
    assert.equal(midiPerformance(result).tracks[0]!.events.length, midiPerformance(initial).tracks[0]!.events.length);
    snapshots.push(result);
  }
  const copied = await editor.apply(parseScoreEdits([transform(note.id, note.partId, '3', 'copy')]), editor.snapshot().revision);
  const copy = inspectScoreDocument(copied.document).notes.find(value => value.midiPitch === 60 && value.id !== note.id)!;
  snapshots.push(copied.document);
  const movedCopy = (await editor.apply(parseScoreEdits([transform(copy.id, copy.partId, '1/2')]), copied.document.revision)).document;
  snapshots.push(movedCopy);
  assert.deepEqual(noteValues(parseMidiPerformance(await exportScoreMidi(movedCopy))).filter(value => value.pitch === 60).map(value => [value.startTick, value.port]), [[240, 3], [840, 3]]);
  snapshots.push((await editor.apply([{ type: 'delete-note', noteId: copy.id }], movedCopy.revision)).document);
  const content = (document: typeof initial) => { const { revision: _revision, ...rest } = document; return rest; };
  for (const expected of snapshots.slice(0, -1).reverse()) {
    const restored = await editor.undo(editor.snapshot().revision);
    assert.deepEqual(content(restored), content(expected));
    assert.deepEqual(routedEvents(parseMidiPerformance(await exportScoreMidi(restored))), routedEvents(parseMidiPerformance(await exportScoreMidi(expected))));
  }
  for (const expected of snapshots.slice(1)) assert.deepEqual(content(await editor.redo(editor.snapshot().revision)), content(expected));
});

for (const scenario of ['insert-move', 'move-insert', 'insert-insert-move', 'move-insert-return', 'insert-return-origin'] as const) {
  test(`${scenario} resolves final routing using stable transaction pairs`, async () => {
    const initial = (await importMidiScore(portSourceBytes(), { title: 'Ports', grid: '1/16' })).document;
    const note = inspectScoreDocument(initial).notes.find(note => note.midiPitch === 60)!;
    const insert = { type: 'insert-measures', partId: note.partId, staff: 1, beforeMeasureIndex: 0, count: 1 };
    const move = (at: string) => transform(note.id, note.partId, at);
    const commands = scenario === 'insert-move' ? [insert, move('23/4')]
      : scenario === 'move-insert' ? [move('7/4'), insert]
        : scenario === 'insert-insert-move' ? [insert, insert, move('39/4')]
          : scenario === 'move-insert-return' ? [move('3'), insert, move('4')] : [insert, move('0')];
    const editor = await createScoreEditor(initial), result = (await editor.apply(parseScoreEdits(commands), 0)).document;
    const noteOut = noteValues(parseMidiPerformance(await exportScoreMidi(result))).find(value => value.pitch === 60)!;
    const start = scenario === 'insert-insert-move' ? 4680 : scenario === 'move-insert-return' ? 1920 : scenario === 'insert-return-origin' ? 0 : 2760;
    assert.deepEqual([noteOut.startTick, noteOut.endTick, noteOut.port, noteOut.velocity, noteOut.releaseVelocity], [start, start + 240, scenario === 'insert-return-origin' ? 0 : 3, 91, 37]);
    assert.equal(midiPerformance(result).version, scenario === 'move-insert-return' || scenario === 'insert-return-origin' ? 1 : 2);
    assert.deepEqual(await editor.undo(result.revision), { ...initial, revision: 2 });
    assert.deepEqual(await editor.redo(2), { ...result, revision: 3 });
  });
}

test('structural shifts of existing v2 notes keep their paired port across repeated insertions and later moves', async () => {
  const initial = (await importMidiScore(portSourceBytes(), { title: 'Ports', grid: '1/16' })).document;
  const note = inspectScoreDocument(initial).notes.find(note => note.midiPitch === 60)!;
  const editor = await createScoreEditor(initial);
  await editor.apply(parseScoreEdits([transform(note.id, note.partId, '7/4')]), 0);
  for (let i = 1; i <= 2; i++) {
    const result = (await editor.apply([{ type: 'insert-measures', partId: note.partId, staff: 1, beforeMeasureIndex: 0, count: 1 }], editor.snapshot().revision)).document;
    assert.equal(midiPerformance(result).version, 2);
    const played = noteValues(parseMidiPerformance(await exportScoreMidi(result))).find(value => value.pitch === 60)!;
    assert.deepEqual([played.startTick, played.endTick, played.port], [840 + 1920 * i, 1080 + 1920 * i, 3]);
  }
  const moved = (await editor.apply(parseScoreEdits([transform(note.id, note.partId, '11')]), editor.snapshot().revision)).document;
  assert.equal(noteValues(parseMidiPerformance(await exportScoreMidi(moved))).find(value => value.pitch === 60)!.port, 4);
});

test('clipboard fragments from v2 sources use destination controls and remain editable after pasting', async () => {
  const initial = (await importMidiScore(portSourceBytes(), { title: 'Ports', grid: '1/16' })).document;
  const note = inspectScoreDocument(initial).notes.find(note => note.midiPitch === 60)!;
  const editor = await createScoreEditor(initial);
  await editor.apply(parseScoreEdits([transform(note.id, note.partId, '7/4')]), 0);
  const text = editor.prepareClipboard([note.id], note.id, 1).text;
  const pasted = await editor.pasteClipboard(text, { partId: note.partId, measureIndex: 0, offset: '3', voice: '1', staff: 1 }, undefined, 1);
  const played = noteValues(parseMidiPerformance(await exportScoreMidi(pasted.document))).filter(value => value.pitch === 60);
  assert.deepEqual(played.map(value => [value.startTick, value.endTick, value.port, value.releaseVelocity]), [[840, 1080, 3, 37], [1440, 1680, 4, 37]]);
  const id = pasted.selection[0]!;
  const moved = (await editor.apply(parseScoreEdits([transform(id, note.partId, '1/2')]), 2)).document;
  assert.deepEqual(noteValues(parseMidiPerformance(await exportScoreMidi(moved))).filter(value => value.pitch === 60).map(value => [value.startTick, value.port]), [[240, 3], [840, 3]]);
});

test('a copy following structural insertion sends note-off before the same-port same-tick retrigger', async () => {
  const initial = (await importMidiScore(portSourceBytes(), { title: 'Ports', grid: '1/16' })).document;
  const note = inspectScoreDocument(initial).notes.find(note => note.midiPitch === 60)!;
  const result = (await (await createScoreEditor(initial)).apply(parseScoreEdits([
    { type: 'insert-measures', partId: note.partId, staff: 1, beforeMeasureIndex: 0, count: 1 },
    { ...transform(note.id, note.partId, '6', 'copy'), pitch: { basis: 'sounding', chromatic: 7, diatonic: 4 } },
  ]), 0)).document;
  const events = routedEvents(parseMidiPerformance(await exportScoreMidi(result))).flat();
  assert.deepEqual(events.filter(event => event.tick === 3120 && event.kind === 'channel' && event.data[0] === 67).map(event => event.kind === 'channel' ? [event.status & 0xf0, event.port] : []), [[0x80, 4], [0x90, 4]]);
});
