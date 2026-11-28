import { midiBacking } from './support/performance.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { writeMidi, parseMidi, type MidiEvent } from 'midi-file';
import { importMidiScore } from '../../src/score/midi.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { snapshotScoreDocument } from '../../src/score/snapshot.js';
import { inspectScoreDocument } from '../../src/score/document.js';
import { performanceNotes, writeMidiPerformance } from '../../src/score/midi-performance.js';
import type { ScoreDocument } from '../../src/score/types.js';

const on = (pitch: number, deltaTime: number, velocity = 83): MidiEvent => ({ type: 'noteOn', channel: 0, deltaTime, noteNumber: pitch, velocity });
const off = (pitch: number, deltaTime: number): MidiEvent => ({ type: 'noteOff', channel: 0, deltaTime, noteNumber: pitch, velocity: 27 });
const end = (deltaTime = 0): MidiEvent => ({ type: 'endOfTrack', meta: true, deltaTime });
const file = (events: MidiEvent[], ppq = 480) => Uint8Array.from(writeMidi({ header: { format: 0, ticksPerBeat: ppq, numTracks: 1 }, tracks: [events] }));
const held = async () => (await importMidiScore(file([
  { type: 'trackName', meta: true, deltaTime: 0, text: 'Expressive' },
  { type: 'sysEx', deltaTime: 0, data: [0x7d, 1, 0xf7] },
  { type: 'controller', channel: 0, deltaTime: 0, controllerType: 64, value: 127 },
  on(60, 17), off(60, 2382), end(1441),
]), { title: 'Held', grid: '1/16' })).document;
const notes = (score: ScoreDocument) => inspectScoreDocument(score).notes.filter(note => note.kind === 'pitched');
const performance = (score: ScoreDocument) => performanceNotes(midiBacking(score).performance);
const bytes = (score: ScoreDocument) => parseMidi(writeMidiPerformance(midiBacking(score).performance));

test('a held off-grid note changes pitch across written segments without changing timing or other events', async () => {
  const initial = await held(), editor = await createScoreEditor(initial), source = performance(initial)[0]!;
  const result = (await editor.apply([{ type: 'set-pitch', noteId: notes(initial).at(-1)!.id, pitch: { step: 'D', octave: 4 } }], 0)).document;
  assert.ok(notes(result).length > 1);
  assert.ok(notes(result).every(note => note.midiPitch === 62));
  assert.deepEqual(performance(result), [{ ...source, pitch: 62 }]);
  const expected = structuredClone(midiBacking(initial).performance);
  for (const event of expected.tracks[0]!.events) if (event.id === source.onEventId || event.id === source.offEventId) {
    assert.equal(event.kind, 'channel'); if (event.kind === 'channel') event.data[0] = 62;
  }
  assert.deepEqual(midiBacking(result).performance, expected);
});

test('enharmonic spelling and annotations leave the full performance untouched', async () => {
  const initial = await held(), editor = await createScoreEditor(initial), noteId = notes(initial)[0]!.id;
  const result = (await editor.apply([
    { type: 'set-pitch', noteId, pitch: { step: 'B', alter: 1, octave: 3 } },
    { type: 'set-lyric', noteId, verse: '1', text: 'held' },
    { type: 'set-articulation', noteId, articulation: 'tenuto', enabled: true },
  ], 0)).document;
  assert.equal(result.revision, 1);
  assert.ok(notes(result).every(note => note.pitch?.step === 'B'));
  assert.deepEqual(midiBacking(result), midiBacking(initial));
  assert.deepEqual(bytes(result), bytes(initial));
});

test('identical tied unisons edit only the selected exact source identity', async () => {
  const initial = (await importMidiScore(file([on(60, 17), on(60, 0, 71), off(60, 2382), off(60, 0), end(1441)]), { title: 'Unisons', grid: '1/16' })).document;
  const source = performance(initial), selected = midiBacking(initial).bindings.find(binding => binding.sourceIds.includes(source[0]!.id))!;
  const result = (await (await createScoreEditor(initial)).apply([{ type: 'set-pitch', noteId: selected.noteId, pitch: { step: 'E', octave: 4 } }], 0)).document;
  assert.deepEqual(performance(result), [{ ...source[0]!, pitch: 64 }, source[1]!]);
  for (const note of notes(result)) {
    const binding = midiBacking(result).bindings.find(binding => binding.noteId === note.id)!;
    assert.equal(note.midiPitch, binding.sourceIds.includes(source[0]!.id) ? 64 : 60);
  }
});

test('new tied chords have one explicit performance identity and deletion removes that identity only', async () => {
  const initial = await held(), editor = await createScoreEditor(initial), before = new Set(notes(initial).map(note => note.id));
  const result = (await editor.apply([{ type: 'add-chord-note', noteId: notes(initial)[0]!.id, input: { kind: 'pitched', pitch: { step: 'E', octave: 4 } } }], 0)).document;
  const added = notes(result).filter(note => !before.has(note.id));
  assert.equal(added.length, notes(initial).length);
  const ids = new Set(added.flatMap(note => midiBacking(result).bindings.find(binding => binding.noteId === note.id)!.sourceIds));
  assert.equal(ids.size, 1); assert.equal(performance(result).length, 2);
  const created = performance(result).find(note => ids.has(note.id))!;
  assert.deepEqual([created.pitch, created.startTick, created.endTick, created.velocity, created.releaseVelocity], [64, 17, 2399, 83, 27]);
  const deleted = (await editor.apply(added.map(note => ({ type: 'delete-note' as const, noteId: note.id })), 1)).document;
  assert.deepEqual(performance(deleted), performance(initial));
  assert.deepEqual(bytes(deleted), bytes(initial));
  assert.ok(midiBacking(deleted).bindings.every(binding => !ids.has(binding.sourceIds[0]!)));
});

test('TAB chord input gives every new tied segment one source identity with the original expressive endpoints', async () => {
  const initial = await held();
  initial.xml = initial.xml.replace('</attributes>', '<staff-details><staff-lines>2</staff-lines><staff-tuning line="1"><tuning-step>B</tuning-step><tuning-octave>3</tuning-octave></staff-tuning><staff-tuning line="2"><tuning-step>E</tuning-step><tuning-octave>4</tuning-octave></staff-tuning></staff-details></attributes>');
  const editor = await createScoreEditor(initial), originalIds = new Set(notes(initial).map(note => note.id)), source = performance(initial)[0]!;
  const result = (await editor.apply([{ type: 'add-chord-note', noteId: notes(initial).at(-1)!.id, input: { kind: 'tab', string: 2, fret: 3 } }], 0)).document;
  const added = notes(result).filter(note => !originalIds.has(note.id));
  assert.equal(added.length, originalIds.size);
  assert.ok(added.every(note => note.midiPitch === 62 && note.tab?.string === 2 && note.tab.fret === 3));
  const identities = new Set(added.flatMap(note => midiBacking(result).bindings.find(binding => binding.noteId === note.id)!.sourceIds));
  assert.equal(identities.size, 1); assert.ok(!identities.has(source.id));
  const created = performance(result).find(note => identities.has(note.id))!;
  assert.deepEqual([created.startTick, created.endTick, created.velocity, created.releaseVelocity], [source.startTick, source.endTick, source.velocity, source.releaseVelocity]);
  assert.deepEqual(performance(result).find(note => note.id === source.id), source);
  assert.deepEqual(midiBacking(await editor.undo(1)), midiBacking(initial));
  assert.deepEqual(midiBacking(await editor.redo(2)), midiBacking(result));
});

test('automatic TAB chords keep one string across source-bound segments and preserve expressive backing endpoints', async () => {
  const initial = (await importMidiScore(file([on(60, 17), on(61, 463, 71), off(61, 480), off(60, 1439), end(1441)]), { title: 'Held TAB', grid: '1/16' })).document;
  initial.xml = initial.xml.replace('<sign>G</sign>', '<sign>TAB</sign>').replace('</attributes>', '<staff-details><staff-lines>3</staff-lines><staff-tuning line="1"><tuning-step>G</tuning-step><tuning-octave>3</tuning-octave></staff-tuning><staff-tuning line="2"><tuning-step>C</tuning-step><tuning-alter>1</tuning-alter><tuning-octave>4</tuning-octave></staff-tuning><staff-tuning line="3"><tuning-step>C</tuning-step><tuning-octave>4</tuning-octave></staff-tuning></staff-details></attributes>');
  const original = performance(initial), source = original.find(note => note.pitch === 60)!, other = original.find(note => note.pitch === 61)!;
  const sourceId = midiBacking(initial).bindings.find(binding => binding.sourceIds.includes(source.id))!.noteId;
  const otherId = midiBacking(initial).bindings.find(binding => binding.sourceIds.includes(other.id))!.noteId;
  const editor = await createScoreEditor(initial);
  const prepared = (await editor.apply([{ type: 'set-tab', noteId: sourceId, string: 1, fret: 0 }, { type: 'set-tab', noteId: otherId, string: 2, fret: 0 }], 0)).document;
  const tabEditor = await createScoreEditor(prepared);
  await assert.rejects(tabEditor.apply([{ type: 'set-tab', noteId: sourceId, string: 2, fret: 5 }], 1), /already occupied/);
  assert.deepEqual(tabEditor.snapshot(), prepared);
  assert.equal(tabEditor.canUndo, false);
  const moved = (await tabEditor.apply([{ type: 'set-tab', noteId: sourceId, string: 3, fret: 12 }], 1)).document;
  assert.deepEqual(performance(moved), original.map(note => note.id === source.id ? { ...note, pitch: 67 } : note));
  assert.deepEqual(midiBacking(moved).bindings, midiBacking(prepared).bindings);
  assert.deepEqual(midiBacking(await tabEditor.undo(2)), midiBacking(prepared));
  assert.deepEqual(midiBacking(await tabEditor.redo(3)), midiBacking(moved));

  const oldIds = new Set(notes(prepared).map(note => note.id));
  const result = (await editor.apply([{ type: 'add-chord-note', noteId: sourceId, input: { kind: 'pitched', pitch: { step: 'G', octave: 4 } } }], 1)).document;
  const added = notes(result).filter(note => !oldIds.has(note.id));
  assert.ok(added.length > 1); assert.ok(added.every(note => note.tab?.string === 3 && note.tab.fret === 12));
  const identities = new Set(added.flatMap(note => midiBacking(result).bindings.find(binding => binding.noteId === note.id)!.sourceIds));
  assert.equal(identities.size, 1);
  const created = performance(result).find(note => identities.has(note.id))!;
  assert.deepEqual([created.pitch, created.startTick, created.endTick, created.velocity, created.releaseVelocity], [67, source.startTick, source.endTick, source.velocity, source.releaseVelocity]);
  assert.deepEqual(performance(result).filter(note => !identities.has(note.id)), original);
  assert.deepEqual(midiBacking(await editor.undo(2)), midiBacking(prepared)); assert.deepEqual(midiBacking(await editor.redo(3)), midiBacking(result));
});

test('delete-to-rest and subsequent rest entry allocate fresh mapped source identities', async () => {
  const initial = await held(), editor = await createScoreEditor(initial);
  const deleted = (await editor.apply([{ type: 'delete-note', noteId: notes(initial)[0]!.id }], 0)).document;
  assert.equal(performance(deleted).length, 0); assert.equal(notes(deleted).length, 0);
  const rest = inspectScoreDocument(deleted).notes[0]!;
  const result = (await editor.apply([{ type: 'set-pitch', noteId: rest.id, pitch: { step: 'G', octave: 4 } }], 1)).document;
  const created = performance(result)[0]!;
  assert.equal(performance(result).length, 1); assert.equal(created.pitch, 67);
  assert.equal(created.startTick, Number(rest.at) * 480); assert.equal(created.endTick, (Number(rest.at) + Number(rest.duration)) * 480);
  assert.equal(created.trackId, midiBacking(initial).parts[0]!.trackId); assert.equal(created.channel, midiBacking(initial).parts[0]!.channel);
  assert.notEqual(created.id, performance(initial)[0]!.id);
  assert.deepEqual(midiBacking(result).bindings.find(binding => binding.noteId === rest.id)!.sourceIds, [created.id]);
});

test('unsupported MIDI pitch and a later failing command roll back XML, performance and history together', async () => {
  const initial = await held(), editor = await createScoreEditor(initial), noteId = notes(initial)[0]!.id;
  await assert.rejects(async () => (await editor.apply([{ type: 'set-pitch', noteId, pitch: { step: 'C', alter: 0.5, octave: 4 } }], 0)).document, /integer|MIDI/u);
  assert.deepEqual(editor.snapshot(), initial); assert.equal(editor.canUndo, false);
  await assert.rejects(async () => (await editor.apply([
    { type: 'add-chord-note', noteId, input: { kind: 'pitched', pitch: { step: 'E', octave: 4 } } },
    { type: 'set-pitch', noteId: 'absent', pitch: { step: 'F', octave: 4 } },
  ], 0)).document, /selected note/u);
  assert.deepEqual(editor.snapshot(), initial); assert.equal(editor.canUndo, false);
});

test('undo and redo restore complete source state, with monotonic revisions, no-ops and stale rejection', async () => {
  const initial = await held(), editor = await createScoreEditor(initial), noteId = notes(initial)[0]!.id;
  assert.equal((await editor.apply([{ type: 'set-pitch', noteId, pitch: { step: 'C', octave: 4 } }], 0)).document.revision, 0);
  const edited = (await editor.apply([{ type: 'set-pitch', noteId, pitch: { step: 'D', octave: 4 } }], 0)).document;
  const undone = await editor.undo(1); assert.equal(undone.revision, 2); assert.deepEqual(midiBacking(undone), midiBacking(initial)); assert.deepEqual(bytes(undone), bytes(initial));
  await assert.rejects(async () => await editor.redo(1), /revision/u);
  const redone = await editor.redo(2); assert.equal(redone.revision, 3); assert.deepEqual(midiBacking(redone), midiBacking(edited)); assert.equal(redone.xml, edited.xml);
  await editor.undo(3);
  await editor.apply([{ type: 'set-lyric', noteId, verse: '1', text: 'new branch' }], 4);
  assert.equal(editor.canRedo, false);
});

test('input, returned snapshots, and restored history isolate nested backing objects', async () => {
  const initial = await held(), expected = structuredClone(initial), editor = await createScoreEditor(initial);
  midiBacking(initial).performance.tracks[0]!.events.length = 0;
  midiBacking(initial).bindings[0]!.sourceIds.length = 0;
  assert.deepEqual(editor.snapshot(), expected);
  const edited = (await editor.apply([{ type: 'set-pitch', noteId: notes(expected)[0]!.id, pitch: { step: 'D', octave: 4 } }], 0)).document;
  midiBacking(edited).parts[0]!.channel = 9; midiBacking(edited).performance.tracks.length = 0;
  const undone = await editor.undo(1); assert.deepEqual(midiBacking(undone), midiBacking(expected));
  midiBacking(undone).bindings.length = 0;
  assert.deepEqual(midiBacking(editor.snapshot()), midiBacking(expected));
  assert.equal(midiBacking(await editor.redo(2)).parts[0]!.channel, 1);
});

test('TAB edits use source identities and retain off-grid timing across tied segments', async () => {
  const initial = await held();
  initial.xml = initial.xml.replace('</attributes>', '<staff-details><staff-lines>6</staff-lines><staff-tuning line="6"><tuning-step>E</tuning-step><tuning-octave>4</tuning-octave></staff-tuning></staff-details></attributes>');
  const editor = await createScoreEditor(initial), source = performance(initial)[0]!;
  const result = (await editor.apply([{ type: 'set-tab', noteId: notes(initial).at(-1)!.id, string: 1, fret: 3 }], 0)).document;
  assert.ok(notes(result).every(note => note.midiPitch === 67 && note.tab?.string === 1 && note.tab.fret === 3));
  assert.deepEqual(performance(result), [{ ...source, pitch: 67 }]);
  assert.equal((await editor.apply([{ type: 'set-tab', noteId: notes(result)[0]!.id, string: 1, fret: 3 }], 1)).document.revision, 1);
  const undone = await editor.undo(1); assert.deepEqual(midiBacking(undone), midiBacking(initial)); assert.equal(undone.xml, initial.xml);
});

test('rest input uses its part channel while preserving all original track events', async () => {
  const initial = (await importMidiScore(file([
    { type: 'noteOn', channel: 5, deltaTime: 0, noteNumber: 60, velocity: 73 },
    { type: 'noteOff', channel: 5, deltaTime: 480, noteNumber: 60, velocity: 14 }, end(1440),
  ]), { title: 'Channel' })).document;
  const rest = inspectScoreDocument(initial).notes.find(note => note.kind === 'rest')!;
  const result = (await (await createScoreEditor(initial)).apply([{ type: 'set-pitch', noteId: rest.id, pitch: { step: 'G', octave: 4 } }], 0)).document;
  const originalIds = new Set(midiBacking(initial).performance.tracks[0]!.events.map(event => event.id));
  assert.deepEqual(midiBacking(result).performance.tracks[0]!.events.filter(event => originalIds.has(event.id)), midiBacking(initial).performance.tracks[0]!.events);
  const created = performance(result).find(note => note.pitch === 67)!;
  assert.equal(created.channel, 6); assert.equal(created.trackId, midiBacking(initial).parts[0]!.trackId);
  assert.deepEqual(midiBacking(result).bindings.filter(binding => binding.noteId === rest.id).map(binding => binding.sourceIds), [[created.id]]);
});

test('a pitch edit that would re-pair overlapping source events rolls back the whole score gesture', async () => {
  const initial = (await importMidiScore(file([on(60, 0), on(62, 17), off(62, 462), off(60, 1000), end(441)]), { title: 'Pairing', grid: '1/16' })).document;
  const selected = notes(initial).find(note => note.midiPitch === 62)!;
  const editor = await createScoreEditor(initial);
  await assert.rejects(async () => (await editor.apply([{ type: 'set-pitch', noteId: selected.id, pitch: { step: 'C', octave: 4 } }], 0)).document, /FIFO/u);
  assert.deepEqual(editor.snapshot(), initial); assert.equal(editor.canUndo, false);
});

test('deleting one tied unison preserves every segment and source event of its peer', async () => {
  const initial = (await importMidiScore(file([on(60, 17), on(60, 0, 71), off(60, 2382), off(60, 0), end(1441)]), { title: 'Unisons', grid: '1/16' })).document;
  const source = performance(initial), selected = midiBacking(initial).bindings.find(binding => binding.sourceIds.includes(source[0]!.id))!;
  const result = (await (await createScoreEditor(initial)).apply([{ type: 'delete-note', noteId: selected.noteId }], 0)).document;
  assert.deepEqual(performance(result), [source[1]!]);
  assert.ok(notes(result).length > 1);
  assert.ok(notes(result).every(note => midiBacking(result).bindings.find(binding => binding.noteId === note.id)!.sourceIds[0] === source[1]!.id));
});

test('documentView exposes the renderer document without sharing performance state', async () => {
  const initial = await held(), editor = await createScoreEditor(initial);
  const view = editor.documentView();
  assert.deepEqual(view, {
    format: initial.format, version: 1, revision: initial.revision, xml: initial.xml, pitchView: 'written',
    soundTieSources: Object.fromEntries(notes(initial).map(note => [note.id, 'recorded'])),
  });
  view.xml = '';
  assert.equal(editor.documentView().xml, initial.xml);
});

test('changing a returned playback map leaves later views and MIDI history intact', async () => {
  const initial = await held(), editor = await createScoreEditor(initial);
  const ids = notes(initial).map(note => note.id), head = ids[0]!;
  const { document: edited } = await editor.apply([{ type: 'set-note-velocity', noteId: head, velocity: 104 }], 0);
  const view = editor.documentView();
  assert.ok(view.noteVelocities && view.soundTieSources);
  Object.assign(view.noteVelocities, { [head]: 1 });
  Object.assign(view.soundTieSources, { [head]: 9 });

  const next = editor.documentView();
  assert.deepEqual(ids.map(id => [next.noteVelocities?.[id], next.soundTieSources?.[id]]), ids.map(() => [104, 'recorded']));
  assert.deepEqual(editor.snapshot(), edited);
  assert.deepEqual(await editor.undo(1), { ...initial, revision: 2 });
  assert.deepEqual(await editor.redo(2), { ...edited, revision: 3 });
});

test('one gesture restores inserted note IDs, allocation state and original MIDI bytes through undo and redo', async () => {
  const initial = await held(), editor = await createScoreEditor(initial), noteId = notes(initial)[0]!.id;
  const changed = (await editor.apply([
    { type: 'set-pitch', noteId, pitch: { step: 'D', octave: 4 } },
    { type: 'set-pitch', noteId, pitch: { step: 'F', octave: 4 } },
    { type: 'add-chord-note', noteId, input: { kind: 'pitched', pitch: { step: 'A', octave: 4 } } },
  ], 0)).document;
  assert.equal(changed.revision, 1); assert.equal(performance(changed).length, 2);
  assert.ok(notes(changed).every(note => note.midiPitch === 65 || note.midiPitch === 69));
  const undone = await editor.undo(1);
  assert.equal(editor.canUndo, false); assert.deepEqual(midiBacking(undone), midiBacking(initial)); assert.deepEqual(bytes(undone), bytes(initial));
  const redone = await editor.redo(2);
  assert.equal(redone.xml, changed.xml); assert.deepEqual(midiBacking(redone), midiBacking(changed)); assert.deepEqual(bytes(redone), bytes(changed));
});

test('an unsupported new MIDI chord pitch leaves no notation, event or allocation changes', async () => {
  const initial = await held(), editor = await createScoreEditor(initial);
  await assert.rejects(async () => (await editor.apply([{ type: 'add-chord-note', noteId: notes(initial)[0]!.id, input: { kind: 'pitched', pitch: { step: 'E', alter: 0.5, octave: 4 } } }], 0)).document, /integer|MIDI/u);
  assert.deepEqual(editor.snapshot(), initial); assert.equal(editor.canUndo, false);
});

test('a delete and re-entry commits a new performance pair even when the resulting XML is identical', async () => {
  const initial = (await importMidiScore(file([on(60, 17), off(60, 462), end(1441)]), { title: 'Replacement', grid: '1/16' })).document;
  const editor = await createScoreEditor(initial), noteId = notes(initial)[0]!.id;
  const result = (await editor.apply([{ type: 'delete-note', noteId }, { type: 'set-pitch', noteId, pitch: { step: 'C', octave: 4 } }], 0)).document;
  assert.equal(result.xml, initial.xml);
  assert.equal(result.revision, 1);
  const created = performance(result)[0]!;
  assert.deepEqual([created.startTick, created.endTick, created.velocity], [0, 480, 80]);
  assert.notEqual(created.id, performance(initial)[0]!.id);
  assert.deepEqual(midiBacking(await editor.undo(1)), midiBacking(initial));
});

test('a pitch gesture returning to its original notation and performance stays a no-op', async () => {
  const initial = await held(), editor = await createScoreEditor(initial), noteId = notes(initial)[0]!.id;
  const result = (await editor.apply([
    { type: 'set-pitch', noteId, pitch: { step: 'D', octave: 4 } },
    { type: 'set-pitch', noteId, pitch: { step: 'C', octave: 4 } },
  ], 0)).document;
  assert.deepEqual(result, initial); assert.equal(editor.canUndo, false);
});

test('a multi-note gesture validates MIDI pairing after all pitch changes have been applied', async () => {
  const initial = (await importMidiScore(file([on(60, 0), on(62, 17), off(62, 462), off(60, 1000), end(441)]), { title: 'Transpose', grid: '1/16' })).document;
  const lower = notes(initial).find(note => note.midiPitch === 60)!, upper = notes(initial).find(note => note.midiPitch === 62)!;
  const editor = await createScoreEditor(initial);
  const result = (await editor.apply([
    { type: 'set-pitch', noteId: lower.id, pitch: { step: 'D', octave: 4 } },
    { type: 'set-pitch', noteId: upper.id, pitch: { step: 'E', octave: 4 } },
  ], 0)).document;
  assert.deepEqual(performance(result), performance(initial).map(note => ({ ...note, pitch: note.pitch + 2 })));
  assert.deepEqual(midiBacking(await editor.undo(1)), midiBacking(initial));
});

test('new triplet input rounds endpoints to source ticks and retains existing expressive timing', async () => {
  const initial = (await importMidiScore(file([on(60, 0), off(60, 33), end(367)], 100), { title: 'Triplets', grid: 'triplet' })).document;
  const rest = inspectScoreDocument(initial).notes.find(note => note.kind === 'rest' && note.at === '1/3')!;
  const result = (await (await createScoreEditor(initial)).apply([{ type: 'set-pitch', noteId: rest.id, pitch: { step: 'D', octave: 4 } }], 0)).document;
  const source = performance(initial)[0]!;
  assert.deepEqual(performance(result).find(note => note.id === source.id), source);
  const created = performance(result).find(note => note.id !== source.id)!;
  assert.deepEqual([created.startTick, created.endTick], [33, 67]);
});

test('rest input that rounds to zero source ticks rejects the complete gesture', async () => {
  const initial = (await importMidiScore(file([end(4)], 1), { title: 'Low resolution', grid: 'triplet' })).document;
  initial.xml = initial.xml.replace(/<divisions>[^<]+<\/divisions>/u, '<divisions>3</divisions>').replace(/<duration>[^<]+<\/duration>/u, '<duration>1</duration>');
  const rest = inspectScoreDocument(initial).notes[0]!, editor = await createScoreEditor(initial);
  assert.equal(rest.duration, '1/3');
  await assert.rejects(async () => (await editor.apply([
    { type: 'set-lyric', noteId: rest.id, verse: '1', text: 'input' },
    { type: 'set-pitch', noteId: rest.id, pitch: { step: 'D', octave: 4 } },
  ], 0)).document, /end tick/u);
  assert.deepEqual(editor.snapshot(), initial); assert.equal(editor.canUndo, false);
});

test('the editor rejects malformed document headers before accepting an editable snapshot', async () => {
  const initial = await held();
  for (const change of [{ format: 'midi' }, { version: 2 }, { revision: -1 }, { revision: 0.5 }, { revision: Number.MAX_SAFE_INTEGER + 1 }]) {
    await assert.rejects(async () => await createScoreEditor({ ...initial, ...change } as ScoreDocument), /score document/u);
  }
});

test('the editor rejects malformed MIDI state and broken source references at admission', async () => {
  const initial = await held();
  const mutations: Array<(score: ScoreDocument) => void> = [
    score => { midiBacking(score).performance.version = 3 as 1; },
    score => { midiBacking(score).performance.ticksPerQuarterNote = 0; },
    score => { midiBacking(score).performance.nextNoteId = 0; },
    score => { midiBacking(score).performance.tracks[0]!.events[1]!.id = midiBacking(score).performance.tracks[0]!.events[0]!.id; },
    score => { midiBacking(score).performance.tracks[0]!.events[0]!.tick = -1; },
    score => { midiBacking(score).performance.tracks[0]!.events.pop(); },
    score => { const event = midiBacking(score).performance.tracks[0]!.events.find(event => event.kind === 'channel')!; if (event.kind === 'channel') event.data[0] = 200; },
    score => { const event = midiBacking(score).performance.tracks[0]!.events.find(event => event.kind === 'sysex')!; if (event.kind === 'sysex') event.dataBase64 = '%invalid'; },
    score => { midiBacking(score).bindings[0]!.sourceIds = ['absent']; },
    score => { midiBacking(score).bindings[0]!.noteId = 'absent'; },
    score => { midiBacking(score).bindings.push(midiBacking(score).bindings[0]!); },
    score => { midiBacking(score).bindings[0]!.sourceIds = []; },
    score => { midiBacking(score).parts[0]!.trackId = 'absent'; },
    score => { midiBacking(score).parts[0]!.channel = 9; },
    score => { midiBacking(score).parts.length = 0; },
    score => { const event = midiBacking(score).performance.tracks[0]!.events.find(event => event.kind === 'channel' && (event.status & 0xf0) === 0x90)!; if (event.kind === 'channel') event.data[0] = 64; },
  ];
  for (const mutate of mutations) {
    const corrupted = structuredClone(initial); mutate(corrupted);
    await assert.rejects(async () => await createScoreEditor(corrupted));
  }
});

test('revision exhaustion rejects a changed gesture without publishing unsafe state or history', async () => {
  const initial = await held(); initial.revision = Number.MAX_SAFE_INTEGER;
  const editor = await createScoreEditor(initial), noteId = notes(initial)[0]!.id;
  await assert.rejects(async () => (await editor.apply([{ type: 'set-pitch', noteId, pitch: { step: 'D', octave: 4 } }], initial.revision)).document, /revision/u);
  assert.deepEqual(editor.snapshot(), initial); assert.equal(editor.canUndo, false);
  assert.equal((await editor.apply([], initial.revision)).document.revision, initial.revision);
});

test('restored allocation cursors never reuse an existing performance identity', async () => {
  const initial = await held(), firstEditor = await createScoreEditor(initial), noteId = notes(initial)[0]!.id;
  const restored = (await firstEditor.apply([{ type: 'add-chord-note', noteId, input: { kind: 'pitched', pitch: { step: 'E', octave: 4 } } }], 0)).document;
  midiBacking(restored).performance.nextNoteId = 1;
  const result = (await (await createScoreEditor(restored)).apply([{ type: 'add-chord-note', noteId, input: { kind: 'pitched', pitch: { step: 'G', octave: 4 } } }], 1)).document;
  const before = performance(restored), after = performance(result);
  assert.equal(after.length, 3); assert.equal(new Set(after.map(note => note.id)).size, 3);
  for (const source of before) assert.deepEqual(after.find(note => note.id === source.id), source);
});

test('admission rejects merged unison bindings while distinct sources remain independently editable and reloadable', async () => {
  const initial = (await importMidiScore(file([on(60, 17), on(60, 0, 71), off(60, 2382), off(60, 0), end(1441)]), { title: 'Unisons', grid: '1/16' })).document;
  const sources = performance(initial), corrupted = structuredClone(initial);
  const merged = midiBacking(corrupted).bindings.find(binding => binding.sourceIds[0] === sources[0]!.id)!;
  merged.sourceIds.push(sources[1]!.id);
  assert.throws(() => snapshotScoreDocument(corrupted), /exactly one/u);
  await assert.rejects(async () => await createScoreEditor(corrupted), /exactly one/u);

  const selected = midiBacking(initial).bindings.find(binding => binding.sourceIds[0] === sources[1]!.id)!;
  const result = (await (await createScoreEditor(initial)).apply([{ type: 'set-pitch', noteId: selected.noteId, pitch: { step: 'E', octave: 4 } }], 0)).document;
  assert.deepEqual(performance(result), [sources[0]!, { ...sources[1]!, pitch: 64 }]);
  assert.deepEqual(snapshotScoreDocument(result), result);
  assert.deepEqual((await createScoreEditor(result)).snapshot(), result);
});
