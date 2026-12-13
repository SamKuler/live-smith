import assert from 'node:assert/strict';
import test from 'node:test';
import { importClipScore } from '../../src/score/clip-source.js';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { midiControlImpact } from '../../src/score/midi-control-scope.js';
import { applyMidiControlEdits, hasMidiTracks, inspectMidiControls } from '../../src/score/midi-controls.js';
import { snapshotScoreDocument } from '../../src/score/snapshot.js';
import { ScoreError } from '../../src/score/types.js';
import { routedPitchedXml } from './support/pitched-instrument-input.js';
import { channelEvents } from './support/recording-routes.js';

function score() {
  return importScoreDocument(`<score-partwise><part-list>
    <score-part id="winds"><part-name>Winds</part-name>
      <score-instrument id="fl"><instrument-name>Flute</instrument-name></score-instrument>
      <score-instrument id="cl"><instrument-name>Clarinet</instrument-name></score-instrument>
      <midi-device port="4"/>
      <midi-instrument id="fl"><midi-program>74</midi-program></midi-instrument>
      <midi-instrument id="cl"><midi-channel>1</midi-channel></midi-instrument>
    </score-part>
    <score-part id="solo"><part-name>Solo</part-name></score-part>
    </part-list>
    <part id="winds"><measure number="1"><forward><duration>4</duration></forward></measure></part>
    <part id="solo"><measure number="1"><forward><duration>3</duration></forward></measure></part>
    </score-partwise>`);
}

const winds = { groupId: 'notation', trackId: 'winds' };
const solo = { groupId: 'notation', trackId: 'solo' };
const insert = { type: 'insert-midi-control', ...winds, tick: 960, channel: 2, control: { kind: 'cc', controller: 11, value: 75 } } as const;
const patch = { ...insert, ...solo, channel: 1, control: { kind: 'program-change', value: 42 } } as const;

test('notation tracks follow part declarations, share the written end and exist on disk only while populated', () => {
  const original = score();
  assert.equal(hasMidiTracks(original), true);
  const view = inspectMidiControls(original, {});
  assert.deepEqual(view.tracks, [
    { ...winds, notation: true, index: 1, name: 'Winds', ticksPerQuarterNote: 960, endTick: 3840, channels: [2, 1] },
    { ...solo, notation: true, index: 2, name: 'Solo', ticksPerQuarterNote: 960, endTick: 3840, channels: [1] },
  ]);
  const { document, midiControlSelection } = applyMidiControlEdits(original, [{ ...patch, tick: 3840 }]);
  assert.ok(midiControlSelection);
  assert.equal(original.controlTracks, undefined);
  assert.deepEqual(document.controlTracks, [{ partId: 'solo', events: [
    { eventId: midiControlSelection, tick: 3840, channel: 1, control: patch.control },
  ] }]);
  const read = inspectMidiControls(document, {});
  assert.equal(read.trackId, 'solo');
  read.events[0]!.control.value = 0;
  assert.equal(inspectMidiControls(document, solo).events[0]!.control.value, 42);
  const cleared = applyMidiControlEdits(document, [{ ...solo, type: 'remove-midi-control', eventId: midiControlSelection }]).document;
  assert.deepEqual(cleared, original);
  assert.deepEqual(midiControlImpact(document, cleared).controlInstruments, new Map([['solo',new Set(['solo'])]]));
  assert.equal(hasMidiTracks(cleared), true);
});

test('part tracks preserve event identity, order and filtered focus across moves and reopens', () => {
  const initial = applyMidiControlEdits(score(), [patch, insert, { ...insert, tick: 32 },
    { ...insert, tick: 1543, control: { kind: 'pitch-bend', value: -8192 } }]).document;
  const [first, second, bend] = inspectMidiControls(initial, winds).events;
  const move = { ...insert, type: 'update-midi-control', eventId: bend!.eventId,
    beforeEventId: second!.eventId, control: { kind: 'pitch-bend', value: 8191 } } as const;
  const { document, midiControlSelection } = applyMidiControlEdits(initial, [move]);
  assert.equal(midiControlSelection, bend!.eventId);
  assert.deepEqual(midiControlImpact(initial, document).controlInstruments, new Map([['winds',new Set(['fl'])]]));
  const reopened = snapshotScoreDocument(document);
  const points = inspectMidiControls(reopened, winds).events;
  assert.deepEqual(points.map(point => [point.eventId, point.port, point.tick, point.control.value]), [
    [first!.eventId, 3, 32, 75], [bend!.eventId, 3, 960, 8191], [second!.eventId, 3, 960, 75],
  ]);
  const page = inspectMidiControls(reopened, { ...winds, kind: 'cc', controller: 11, limit: 1, focusEventId: second!.eventId });
  assert.equal(page.total, 2);
  assert.equal(page.offset, 1);
  assert.deepEqual(page.events, [points[2]]);
  assert.equal(applyMidiControlEdits(document, [move]).document, document);
  assert.deepEqual(inspectMidiControls(initial, solo), inspectMidiControls(reopened, solo));
});

test('invalid targets, cross-part anchors and out-of-range ticks reject the entire control batch', async () => {
  const { document, midiControlSelection } = applyMidiControlEdits(score(), [patch]);
  const before = inspectMidiControls(document, solo);
  assert.ok(midiControlSelection);
  for (const edit of [{ ...insert, channel: 3 }, { ...insert, tick: 3841 }, { ...insert, groupId: 'midi' },
    { ...insert, trackId: 'other' }, { ...insert, beforeEventId: midiControlSelection },
    { ...winds, type: 'remove-midi-control' as const, eventId: midiControlSelection }]) {
    assert.throws(() => applyMidiControlEdits(document, [patch, edit]), ScoreError);
  }
  assert.deepEqual(inspectMidiControls(document, solo), before);
  const captured = (await importClipScore([{ pitch: 60, startTime: 0, duration: 1 }], { title: 'Lead' })).document;
  assert.equal(hasMidiTracks(captured), false);
  assert.throws(() => inspectMidiControls(captured, {}), ScoreError);
  assert.throws(() => applyMidiControlEdits(captured, [{ ...patch, trackId: 'P1' }]), ScoreError);
});

test('saved tracks require declared parts, ordered source ticks, unique identities, valid controls and active channels', () => {
  const document = applyMidiControlEdits(score(), [insert]).document;
  const [track] = document.controlTracks!, [event] = track!.events;
  const bad = (controlTracks: unknown) => assert.throws(() => snapshotScoreDocument({ ...document, controlTracks }), ScoreError);
  bad([{ ...track, partId: 'unknown' }]);
  bad([track, { ...track, events: [{ ...event, eventId: 'duplicate-track' }] }]);
  bad([track, { partId: 'solo', events: [{ ...event, channel: 1 }] }]);
  bad([{ ...track, events: [event, { ...event, tick: 959, eventId: 'earlier' }] }]);
  for (const change of [{ tick: -1 }, { tick: 3841 }, { tick: 0.5 }, { channel: 8 }, { eventId: '' },
    { control: { kind: 'program-change', value: 128 } }, { control: { kind: 'cc', value: 127 } },
    { control: { kind: 'pitch-bend', value: -8193 } }, { port: 4 }]) {
    bad([{ ...track, events: [{ ...event, ...change }] }]);
  }
});

test('a pasted Clip keeps the original part controller when a second instrument claims its channel', async () => {
  const editor = await createScoreEditor(createScoreDocument({ title: 'Lead', parts: [{ id: 'solo', presetId: 'flute' }],
    measures: 2, meter: { beats: 4, beatType: 4 } }));
  const target = { partId: 'solo', measureIndex: 0, staff: 1, voice: '1', offset: '1' };
  const { midiControlSelection } = await editor.apply([{ ...insert, ...solo, channel: 1 }], 0);
  assert.ok(midiControlSelection);
  const { document } = await importClipScore([{ pitch: 72, startTime: 0, duration: 1 }], { title: 'Clip' });
  const clip = await createScoreEditor(document), id = inspectScoreDocument(document).notes.find(note => note.kind === 'pitched')!.id;
  await editor.pasteClipboard(clip.prepareClipboard([id], id, 0).text, target, undefined, 1);
  const clarinet = await createScoreEditor(importScoreDocument(routedPitchedXml));
  await editor.pasteClipboard(clarinet.prepareClipboard(['cl-two'], 'cl-two', 0).text, { ...target, offset: '2' }, undefined, 2);
  const page = editor.inspectMidiControls(solo);
  assert.deepEqual(page.events, [{ eventId: midiControlSelection, tick: 960, port: 0, channel: 2, control: insert.control }]);
  const output = await channelEvents(editor.snapshot());
  assert.deepEqual(output.filter(e => e[3] === 'controller' || e[3] === 'noteOn'), [
    [1, 0, 1, 'controller', 11, 75], [1, 0, 1, 'noteOn', 72, 100], [2, 0, 0, 'noteOn', 69, 80],
  ]);
  await editor.apply([{ ...solo, type: 'remove-midi-control', eventId: midiControlSelection }], 3);
  assert.equal(editor.inspectMidiControls(solo).total, 0);
  assert.deepEqual(await channelEvents(editor.snapshot()), output.filter(e => e[3] !== 'controller'));
});

test('the editor offers MIDI events only when at least one written part has an addressable measure', async () => {
  const empty = importScoreDocument('<score-partwise><part-list><score-part id="V"><part-name>V</part-name></score-part></part-list><part id="V"/></score-partwise>');
  const editor = await createScoreEditor(empty);
  assert.equal(editor.hasMidiTracks(), false);
  assert.throws(() => editor.inspectMidiControls({}), ScoreError);
});

test('a part layout remains editable and exportable alongside an ambiguous multi-port receiver and an empty part', async () => {
  const document = importScoreDocument(`<score-partwise><part-list>
    <score-part id="solo"><part-name>Solo</part-name></score-part>
    <score-part id="winds"><part-name>Winds</part-name>
      <score-instrument id="a"><instrument-name>Flute</instrument-name></score-instrument>
      <score-instrument id="b"><instrument-name>Clarinet</instrument-name></score-instrument>
      <midi-device id="a" port="1"/><midi-device id="b" port="2"/>
      <midi-instrument id="a"><midi-channel>1</midi-channel></midi-instrument>
      <midi-instrument id="b"><midi-channel>1</midi-channel></midi-instrument>
    </score-part>
    <score-part id="empty"><part-name>Empty</part-name></score-part></part-list>
    <part id="solo"><measure number="1"><forward><duration>4</duration></forward></measure></part>
    <part id="winds"><measure number="1"><forward><duration>4</duration></forward></measure></part>
    <part id="empty"/>
    </score-partwise>`);
  document.layouts = [{ id: 'lead', name: 'Lead', partIds: ['solo'] }];
  const editor = await createScoreEditor(document);
  assert.deepEqual(editor.inspectMidiControls(solo).tracks.map(track => track.trackId), ['solo']);
  for (const trackId of ['empty', 'winds']) await assert.rejects(editor.apply([{ ...patch, trackId }], 0), ScoreError);
  const { document: edited } = await editor.apply([patch], 0);
  assert.ok((await channelEvents(edited, 'lead')).some(([beat, port, channel, type, value]) =>
    beat === 1 && port === 0 && channel === 0 && type === 'programChange' && value === 42));
});
