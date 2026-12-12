import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMidi } from 'midi-file';
import { parseScoreOwnerEdits } from '../../src/score/commands.js';
import { importScoreDocument } from '../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { importMidiScore } from '../../src/score/midi.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { appendScoreSource, exportScoreOwnerXml, importPortableScore, type ScoreOwnerDocument } from '../../src/score/project.js';
import { scoreWorkspaceState } from '../../src/score/workspace-state.js';
import { parseMidiPerformance } from '../../src/score/midi-performance.js';
import { addIndependentPart, gridCapture } from './support/recording-routes.js';
import { endTrack, event, midiBytes, noteTrack } from '../attachments/support/midi-test-helpers.js';

async function performance(pitch = 61) {
  const track = [...event(0, 0xc0, 12), ...event(0, 0x90, pitch, 95), ...event(480, 0x80, pitch, 63), ...endTrack(1440)];
  return (await importMidiScore(midiBytes({ tracks: [track, noteTrack({ channel: 2, pitch: pitch - 1 })] }), { title: 'Duo' })).document;
}

async function sends(owner: ScoreOwnerDocument, layoutId?: string) {
  const midi = parseMidi(await exportScoreMidi(owner, layoutId ? { layoutId } : {}));
  return midi.tracks.flatMap(track => {
    let tick = 0;
    return track.flatMap<(string | number)[]>(e => {
      tick += e.deltaTime;
      const beat = tick / midi.header.ticksPerBeat!;
      if (e.type === 'pitchBend') return [[beat, e.channel, e.type, e.value]];
      if (e.type === 'controller') return [[beat, e.channel, e.type, e.controllerType, e.value]];
      if (e.type === 'programChange') return [[beat, e.channel, e.type, e.programNumber]];
      if (e.type === 'noteOn') return [[beat, e.channel, e.type, e.noteNumber, e.velocity]];
      return [];
    });
  });
}

test('native event batches preserve bank selection before program and attack through MIDI, parts and portable notation', async () => {
  const score = await performance();
  score.layouts = [{ id: 'lead', name: 'Lead', partIds: ['P1'] }];
  const editor = await createScoreEditor(score);
  const { groupId, trackId, events } = editor.inspectMidiControls({});
  const target = { groupId, trackId, channel: 1 };
  const eventId = events[0]!.eventId;
  const accepted: [number, boolean][] = [];
  const work = { revisionAccepted: (revision: number, changed: boolean) => accepted.push([revision, changed]) };
  const before = editor.snapshot();
  const { document } = await editor.apply([
    { type: 'insert-midi-control', ...target, tick: 0, control: { kind: 'cc', controller: 0, value: 7 }, beforeEventId: eventId },
    { type: 'update-midi-control', ...target, eventId, tick: 0, control: { kind: 'program-change', value: 56 } },
    { type: 'insert-midi-control', ...target, tick: 157, control: { kind: 'pitch-bend', value: -4097 } },
  ], 0, work);
  assert.equal(document.xml, before.xml);
  assert.deepEqual(document.bindings, before.bindings);
  const expected = [[0, 0, 'controller', 0, 7], [0, 0, 'programChange', 56], [0, 0, 'noteOn', 61, 95], [157 / 480, 0, 'pitchBend', -4097]];
  assert.deepEqual((await sends(document)).filter(e => e[1] === 0), expected);
  assert.deepEqual(await sends(document, 'lead'), expected);
  const restored = await createScoreOwnerEditor(importPortableScore(importScoreDocument(exportScoreOwnerXml(document))));
  assert.deepEqual(restored.inspectMidiControls({}), editor.inspectMidiControls({}));
  await editor.undo(1, work);
  assert.deepEqual(editor.snapshot(), { ...before, revision: 2 });
  await editor.redo(2, work);
  assert.deepEqual(editor.snapshot(), { ...document, revision: 3 });
  assert.deepEqual(accepted, [[1, false], [2, false], [3, false]]);
  await editor.apply([{ type: 'update-midi-control', ...target, eventId, tick: 0, control: { kind: 'program-change', value: 56 } }], 3, work);
  assert.equal(editor.snapshot().revision, 3);
  await editor.undo(3);
  assert.deepEqual(editor.inspectMidiControls({}).events, events);
});

test('shared MIDI tracks are editable only in the full native source, never a layout or a project projection', async () => {
  const score = await performance();
  score.layouts = [{ id: 'lead', name: 'Lead', partIds: ['P1'] }];
  const owner = await createScoreEditor(score);
  const { groupId, trackId, events } = owner.inspectMidiControls({}, { layoutId: 'full-score' });
  const update = { type: 'update-midi-control', groupId, trackId, eventId: events[0]!.eventId, tick: 0, channel: 1,
    control: { kind: 'program-change', value: 127 } } as const;
  assert.equal(scoreWorkspaceState(owner).hasMidiTracks, true);
  assert.equal(scoreWorkspaceState(owner, undefined, undefined, 'lead').hasMidiTracks, undefined);
  assert.throws(() => owner.inspectMidiControls({}, { layoutId: 'lead' }));
  await assert.rejects(owner.apply([update], 0, { layoutId: 'lead' }));
  const shared = appendScoreSource(score, await performance(66));
  const overlapping = await createScoreOwnerEditor(shared);
  await sends(shared);
  const before = overlapping.snapshot();
  await assert.rejects(overlapping.apply([update], 0, { sourceId: shared.sources[1]!.id }), { code: 'unsupported-musicxml' });
  assert.deepEqual(overlapping.snapshot(), before);
  assert.equal(overlapping.canUndo, false);
  const project = appendScoreSource(score, score, { placement: { at: 4, shift: 0 } });
  const editor = await createScoreOwnerEditor(project);
  const [first, second] = project.sources;
  const scope = { sourceId: second!.id };
  assert.equal(scoreWorkspaceState(editor).hasMidiTracks, undefined);
  assert.equal(scoreWorkspaceState(editor, scope.sourceId).hasMidiTracks, true);
  assert.throws(() => editor.inspectMidiControls({}));
  await assert.rejects(editor.apply([update], 0));
  await assert.rejects(editor.apply([update], 0, { ...scope, layoutId: 'full-score' }));
  const result = await editor.apply([update], 0, scope);
  assert.equal(result.document.version, 3);
  assert.deepEqual(editor.inspectMidiControls({}, { sourceId: first!.id }).events, events);
  assert.equal(editor.inspectMidiControls({}, scope).events[0]!.control.value, 127);
  assert.deepEqual((await sends(result.document)).filter(e => e[2] === 'programChange').map(e => e[3]), [12, 127]);
  await editor.undo(1);
  assert.deepEqual(editor.inspectMidiControls({}, scope).events, events);
});

test('invalid, mixed or stale control edits leave the current draft and redo chain intact', async () => {
  const editor = await createScoreEditor(await performance());
  const { groupId, trackId, events } = editor.inspectMidiControls({});
  const add = { type: 'insert-midi-control', groupId, trackId, channel: 16, tick: 1, control: { kind: 'pitch-bend', value: 8191 } } as const;
  await editor.apply([add], 0);
  const before = await editor.undo(1);
  await assert.rejects(editor.apply([add], 0), { code: 'revision-conflict' });
  await assert.rejects(editor.apply([add, { type: 'remove-midi-control', groupId, trackId: 'unknown', eventId: events[0]!.eventId }], 2));
  await assert.rejects(editor.apply([add, { type: 'set-part-name', partId: 'P1', name: 'Test' }], 2));
  for (const change of [
    { tick: 1.1 }, { channel: 0 }, { channel: 17 }, { control: { kind: 'pitch-bend', value: -8193 } },
    { control: { kind: 'cc', value: 100, controller: 128 } }, { control: { kind: 'program-change', value: 128 } },
    { control: { kind: 'cc', value: 22 } }, { control: { kind: 'pitch-bend', value: 0, controller: 99 } },
  ]) assert.throws(() => parseScoreOwnerEdits([{ ...add, ...change }]), { code: 'invalid-edit' });
  assert.deepEqual(editor.snapshot(), before);
  await editor.redo(2);
  assert.equal(editor.inspectMidiControls({ channel: 16 }).events[0]!.control.value, 8191);
});

test('a pre-existing program conflict does not block controls on another channel of the recording', async () => {
  const score = await performance();
  addIndependentPart(score, 'Aux', 1, 5);
  score.layouts = [{ id: 'solo', name: 'Second', partIds: ['P2'] }];
  await assert.rejects(sends(score), { code: 'unsupported-musicxml' });
  const editor = await createScoreEditor(score);
  const { groupId, trackId, events } = editor.inspectMidiControls({});
  const insert = { type: 'insert-midi-control', groupId, trackId, tick: 12, channel: 2,
    control: { kind: 'cc', controller: 1, value: 27 } } as const;
  const restore = (value: number) => ({ type: 'update-midi-control', groupId, trackId, tick: 0, channel: 1,
    eventId: events[0]!.eventId, control: { kind: 'program-change', value } } as const);
  const { document } = await editor.apply([insert], 0);
  await editor.undo(1);
  const batch = await editor.apply([restore(25), restore(12), insert], 2);
  assert.deepEqual(await sends(batch.document, 'solo'), await sends(document, 'solo'));
  assert.deepEqual((await sends(document, 'solo')).filter(e => e[2] === 'controller'), [[12 / 480, 1, 'controller', 1, 27]]);
});

test('a control-only channel still protects the written instrument when another device limits full MIDI export', async () => {
  const score = (await importMidiScore(midiBytes({ tracks: [noteTrack()] }), { title: 'Mixed' })).document;
  addIndependentPart(score, 'Aux', 2, 5);
  addIndependentPart(score, 'Elevation', 4, 12, true);
  const editor = await createScoreEditor(score);
  const { groupId, trackId } = editor.inspectMidiControls({});
  const conflict = { type: 'insert-midi-control', groupId, trackId, channel: 2, tick: 0, control: { kind: 'program-change', value: 27 } } as const;
  await assert.rejects(editor.apply([conflict], 0), { code: 'unsupported-musicxml' });
  assert.equal(editor.canUndo, false);
  const compatible = await editor.apply([{ ...conflict, channel: 3 }], 0);
  assert.equal(compatible.document.revision, 1);
});

test('a new exact CC tick cannot erase a short note on another channel when a device already limits export', async () => {
  const { owner } = await gridCapture(0.00002, false, false);
  const performance = parseMidiPerformance(midiBytes({ division: 18000, tracks: [[...event(0, 0xb6, 11, 55), ...endTrack(18000)]] }));
  owner.groups.push({ kind: 'midi', id: 'clock', performance, parts: [{partId:'Q',trackId:'track-0',channel:7}], endpointResiduals: [] });
  const insert = { type: 'insert-midi-control', groupId: 'clock', trackId: 'track-0', channel: 7, tick: 1,
    control: { kind: 'cc', controller: 1, value: 28 } } as const;
  await sends(owner);
  const clean = await createScoreEditor(owner);
  await assert.rejects(clean.apply([insert], 0), /collapses a positive note duration/);
  addIndependentPart(owner, 'Elevation', 4, 12, true);
  const editor = await createScoreEditor(owner);
  await assert.rejects(editor.apply([insert], 0), /collapses a positive note duration/);
  assert.equal(editor.canUndo, false);
  await editor.apply([{ ...insert, tick: 9000 }], 0);
  assert.equal(editor.revision, 1);
});
