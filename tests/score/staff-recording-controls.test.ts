import assert from 'node:assert/strict';
import test from 'node:test';
import { importClipScore } from '../../src/score/clip-source.js';
import { inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { importMidiScore } from '../../src/score/midi.js';
import type { ScoreDocument } from '../../src/score/types.js';
import { event, meta, midiBytes, endTrack } from '../attachments/support/midi-test-helpers.js';
import { channelEvents } from './support/recording-routes.js';

const split = { type: 'split-staves' as const, upperStaff: 1, lowerStaff: 2, splitPitch: 53 };
const clip = async (...pitches: number[]) => (await importClipScore(
  pitches.map(pitch => ({ pitch, startTime: 0, duration: 1, velocity: 81 })), { title: 'Keys', sourceEndBeat: 4 })).document;

async function withPedal(document: ScoreDocument, staff: 1 | 2 | null, sound = '') {
  const seed = await createScoreEditor(document);
  const { document: pair } = await seed.apply([{ type: 'add-staff', partId: 'P1', referenceStaff: 1, side: 'below' }], 0);
  const mark = '<direction><direction-type><pedal type="start"/></direction-type>' +
    (staff ? '<staff>' + staff + '</staff>' : '') + sound + '</direction>';
  const editor = await createScoreEditor({ ...pair, xml: pair.xml.replace('</attributes>', '</attributes>' + mark) });
  const before = editor.snapshot();
  const low = inspectScoreDocument(before).notes.find(n => n.midiPitch === 48)!;
  return { editor, before, move: { ...split, noteIds: [low.id] } };
}

test('moving a recorded head cannot remove a source pedal or pick up a destination pedal', async () => {
  for (const staff of [1, 2] as const) {
    const { editor, before, move } = await withPedal(await clip(48), staff, '<sound damper-pedal="yes"/>');
    const original = await channelEvents(before);
    assert.deepEqual(original.filter(e => e[3] === 'controller'), staff === 1 ? [[0, 0, 0, 'controller', 64, 127]] : []);
    await assert.rejects(editor.apply([move], before.revision), { code: 'invalid-edit' });
    assert.deepEqual(editor.snapshot(), before);
    assert.equal(editor.canUndo, false);
  }
});

test('a peer on the same Clip keeps a staff pedal until the last receiving head moves', async () => {
  const { editor, before, move } = await withPedal(await clip(48, 55), 1);
  const original = await channelEvents(before);
  assert.deepEqual(original.filter(e => e[3] === 'controller'), [[0, 0, 0, 'controller', 64, 127]]);
  const { document, selection } = await editor.apply([move], before.revision);
  assert.deepEqual(inspectScoreDocument(document).notes.filter(n => n.pitch).map(n => [n.midiPitch, n.staff]).sort(), [[48, 2], [55, 1]]);
  assert.deepEqual(await channelEvents(document), original);
  await assert.rejects(editor.apply([{ type: 'merge-staves', noteIds: selection!, staff: 2 }], document.revision), { code: 'invalid-edit' });
  assert.deepEqual(editor.snapshot(), document);
  const restored = await editor.undo(document.revision);
  assert.deepEqual(restored, { ...before, revision: document.revision + 1 });
});

test('the second MIDI port still needs its inherited pedal when a peer remains on the first port', async () => {
  const { document } = await importMidiScore(midiBytes({ tracks: [[
    ...meta(0, 0x21, [5]), ...event(0, 0x91, 55, 93), ...event(480, 0x81, 55, 24),
    ...meta(0, 0x21, [8]), ...event(0, 0x91, 48, 81), ...event(480, 0x81, 48, 32), ...endTrack(960),
  ]] }), { title: 'Keys', grid: '1/16' });
  const { editor, before, move } = await withPedal(document, 1);
  const original = await channelEvents(before);
  assert.deepEqual(original.filter(e => e[3] === 'controller'), [[0, 5, 1, 'controller', 64, 127], [1, 8, 1, 'controller', 64, 127]]);
  await assert.rejects(editor.apply([move], before.revision), { code: 'invalid-edit' });
  assert.deepEqual(await channelEvents(editor.snapshot()), original);

  const global = await withPedal(document, null);
  const moved = await global.editor.apply([global.move], global.before.revision);
  assert.deepEqual(await channelEvents(moved.document), original);
});
