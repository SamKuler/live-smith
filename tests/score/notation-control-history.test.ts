import assert from 'node:assert/strict';
import test from 'node:test';
import { createScoreDocument, importScoreDocument } from '../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { importScoreFile } from '../../src/score/files.js';
import { compressMusicXml } from '../../src/score/mxl-export.js';
import { exportScoreOwnerXml, importPortableScore, projectFromLeaf, type ScoreOwnerDocument } from '../../src/score/project.js';

const score = () => createScoreDocument({
  title: 'Duet', measures: 3, meter: { beats: 4, beatType: 4 },
  parts: [{ id: 'F', name: 'Flute', presetId: 'flute' }, { id: 'P', name: 'Keys', presetId: 'piano' }],
});
const position = { partId: 'P', measureIndex: 0, staff: 1, voice: '1', offset: '1' };
const point = (trackId: string, tick: number, value: number) => ({
  type: 'insert-midi-control', groupId: 'notation', trackId, channel: 1, tick, control: { kind: 'cc', controller: 11, value },
} as const);
const reopen = (owner: ScoreOwnerDocument) => importPortableScore(importScoreFile(
  compressMusicXml(Buffer.from(exportScoreOwnerXml(owner))), 'duet.mxl'));

test('structural time edits move part automation once and preserve the order of events at a cut', async () => {
  const editor = await createScoreEditor(score());
  const events = (part = 'P') => editor.inspectMidiControls({ groupId: 'notation', trackId: part }).events;
  await editor.apply([point('P', 959, 65), point('P', 960, 72), point('P', 1440, 80), point('P', 1920, 92), point('F', 1440, 75)], 0);
  const initial = events();
  await editor.apply([{ type: 'remove-time', position, scope: 'part', durationBeats: '1' }], 1);
  assert.deepEqual(events(), initial.map(e => ({ ...e, tick: Math.min(e.tick, 960) })));
  assert.equal(events('F')[0]!.tick, 1440);
  await editor.apply([{ type: 'insert-time', position, scope: 'voice', durationBeats: '1/2' }], 2);
  assert.deepEqual(events().map(e => e.tick), [959, 960, 960, 960]);
  await editor.apply([{ type: 'insert-measures', partId: 'P', staff: 1, beforeMeasureIndex: 0, count: 1 }], 3);
  assert.deepEqual(events().map(e => e.tick), [4799, 4800, 4800, 4800]);
  assert.equal(events('F')[0]!.tick, 5280);
  const saved = editor.snapshot();
  const restored = await createScoreOwnerEditor(reopen(saved));
  assert.deepEqual(restored.inspectMidiControls({ groupId: 'notation', trackId: 'P' }).events, events());
  await editor.apply([{ type: 'delete-part', partId: 'P' }], 4);
  assert.deepEqual(editor.snapshot().controlTracks?.map(t => t.partId), ['F']);
  assert.deepEqual((await editor.undo(5)).controlTracks, saved.controlTracks);
  assert.deepEqual((await editor.redo(6)).controlTracks?.map(t => t.partId), ['F']);
});

test('automation in the trailing silence extends the score after an insertion', async () => {
  const editor = await createScoreEditor(importScoreDocument(`<score-partwise>
    <part-list><score-part id="P"><part-name>Keys</part-name></score-part></part-list>
    <part id="P"><measure number="1">
      <attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice></note>
      <forward><duration>3</duration></forward>
    </measure></part></score-partwise>`));
  await editor.apply([point('P', 3500, 48), point('P', 3830, 85)], 0);
  await editor.apply([{ type: 'insert-time', position, scope: 'score', durationBeats: '1' }], 1);
  assert.deepEqual(editor.inspectMidiControls({}).events.map(e => e.tick), [4460, 4790]);
});

test('inserting a passage shifts automation only in the destination and undo restores both tracks', async () => {
  const editor = await createScoreEditor(score());
  const inserted = await editor.apply([{ type: 'insert-event', position: { ...position, offset: '0' },
    duration: { value: 'quarter', dots: 0 }, content: { kind: 'chord', notes: [{ kind: 'pitched', pitch: { step: 'C', octave: 4 } }] } }], 0);
  const { text } = editor.prepareClipboard(inserted.selection, inserted.selection[0]!, 1);
  const { document } = await editor.apply([point('P', 1440, 78), point('F', 1440, 82)], 1);
  const pasted = await editor.pasteClipboard(text, { ...position, insertion: { scope: 'part' } }, undefined, 2);
  const ticks = new Map(pasted.document.controlTracks!.map(track => [track.partId, track.events.map(e => e.tick)]));
  assert.deepEqual(ticks, new Map([['P', [2400]], ['F', [1440]]]));
  assert.deepEqual((await editor.undo(3)).controlTracks, document.controlTracks);
});

test('a native project source retains independent controller addresses after a full MXL round trip', async () => {
  const scope = { sourceId: 'duet' };
  const editor = await createScoreOwnerEditor(projectFromLeaf(score(), { currentSourceId: scope.sourceId }));
  const { document } = await editor.apply([point('P', 480, 95)], editor.revision, scope);
  const track = editor.inspectMidiControls({}, scope);
  const restored = await createScoreOwnerEditor(reopen(document));
  assert.deepEqual(restored.inspectMidiControls({}, scope), track);
  await restored.apply([{ type: 'remove-midi-control', groupId: track.groupId, trackId: track.trackId,
    eventId: track.events[0]!.eventId }], restored.revision, scope);
  assert.equal(restored.inspectMidiControls({}, scope).total, 0);
  await restored.undo(restored.revision);
  assert.deepEqual(restored.inspectMidiControls({}, scope), track);
});
