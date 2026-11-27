import { clipBacking } from './support/performance.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMidi } from 'midi-file';
import { importClipScore, type ClipSourceNote } from '../../src/score/clip-source.js';
import { inspectScoreDocument, scoreDocumentView } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { snapshotScoreDocument } from '../../src/score/snapshot.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import type { ScoreDocument } from '../../src/score/types.js';

const imported = async (notes: ClipSourceNote[], sourceEndBeat = 8) => (await importClipScore(notes, { title: 'Clip', sourceEndBeat, grid: '1/16' })).document;
const records = (score: ScoreDocument) => clipBacking(score).sources.map(({ id: _id, ...note }) => note);
const segment = (score: ScoreDocument, index = 0) => clipBacking(score).bindings.find(binding => binding.sourceIds[0] === clipBacking(score).sources[index]!.id)!.noteId;
const reopen = (score: ScoreDocument) => snapshotScoreDocument(JSON.parse(JSON.stringify(score)));
const boundNotes = (score: ScoreDocument, index: number) => {
  const ids = new Set(clipBacking(score).bindings.filter(binding => binding.sourceIds.includes(clipBacking(score).sources[index]!.id)).map(binding => binding.noteId));
  return inspectScoreDocument(score).notes.filter(note => ids.has(note.id));
};

test('negative Clip capture keeps source zero on a bar boundary and positive beats intact in MusicXML and SMF', async () => {
  const notes = [{ pitch: 60, startTime: -0.25, duration: 1.125 }, ...[1, 2, 4, 6].map((startTime, i) => ({ pitch: 62 + i, startTime, duration: 1 }))];
  const score = await imported(notes), view = inspectScoreDocument(score);
  assert.equal(clipBacking(score).sourceOrigin, '-4');
  assert.deepEqual(records(score), notes);
  assert.deepEqual(clipBacking(score).sources.map(source => source.id), notes.map((_, i) => `clip-note-${i + 1}`));
  assert.deepEqual(boundNotes(score, 0).map(note => [note.at, note.duration]), [['15/4', '1/4'], ['4', '1']]);
  for (let i = 1; i < notes.length; i++) {
    const position = notes[i]!.startTime + 4, segments = boundNotes(score, i);
    assert.deepEqual(segments.map(note => [note.at, note.duration]), [[String(position), '1']]);
    assert.equal(view.parts[0]!.measures[segments[0]!.measureIndex]!.at, String(Math.floor(position / 4) * 4));
    assert.deepEqual(clipBacking(score).endpointResiduals[i], { sourceId: `clip-note-${i + 1}`, startBeats: '0', endBeats: '0' });
  }
  assert.deepEqual(clipBacking(score).endpointResiduals[0], { sourceId: 'clip-note-1', startBeats: '0', endBeats: '-1/8' });
  const on = decoded(await exportScoreMidi(score)).filter(value => value.event.type === 'noteOn');
  const sourceZero = on[1]!.beat - notes[1]!.startTime;
  assert.equal(sourceZero, 4);
  assert.ok(view.parts[0]!.measures.some(measure => Number(measure.at) === sourceZero));
  assert.deepEqual(on.map(value => value.beat - sourceZero), notes.map(note => note.startTime));
  assert.deepEqual(reopen(score), score);
});

test('negative origin floors whole source bars while exact boundaries, zero, positive and empty sources retain their origin', async () => {
  for (const [startTime, origin] of [[-8.25, '-12'], [-4.000000000001, '-8'], [-4, '-4'], [0, '0'], [1.25, '0']] as const) {
    const note = { pitch: 60, startTime, duration: 1 }, score = await imported([note]);
    assert.equal(clipBacking(score).sourceOrigin, origin);
    assert.deepEqual(records(reopen(score)), [note]);
  }
  const empty = await imported([]);
  assert.equal(clipBacking(empty).sourceOrigin, '0');
  assert.deepEqual(inspectScoreDocument(empty).parts[0]!.measures.map(measure => [measure.at, measure.duration]), [['0', '4'], ['4', '4']]);
});

test('tiny negative doubles keep exact source values and residuals through bar projection, reopen and pitch editing', async () => {
  const note = { pitch: 60, startTime: -1e-120, duration: 1 }, initial = await imported([note], 0);
  const sourceId = clipBacking(initial).sources[0]!.id, residual = `-1/1${'0'.repeat(120)}`;
  assert.equal(clipBacking(initial).sourceOrigin, '-4');
  assert.equal(clipBacking(initial).sourceEnd,`4${'9'.repeat(120)}/1${'0'.repeat(120)}`);
  assert.deepEqual(boundNotes(initial, 0).map(note => [note.at, note.duration]), [['4', '1']]);
  assert.deepEqual(clipBacking(initial).endpointResiduals, [{ sourceId, startBeats: residual, endBeats: residual }]);
  assert.deepEqual(reopen(initial), initial);
  const changed = (await (await createScoreEditor(reopen(initial))).apply([{ type: 'set-pitch', noteId: segment(initial), pitch: { step: 'D', octave: 4 } }], 0)).document;
  assert.deepEqual(clipBacking(changed).sources, [{ id: sourceId, ...note, pitch: 62 }]);
  assert.deepEqual(clipBacking(changed).endpointResiduals, clipBacking(initial).endpointResiduals);
  assert.deepEqual(reopen(changed), changed);
});

test('bar-aligned negative origins retain endpoint residuals through pitch, duration, undo and SMF export', async () => {
  const note: ClipSourceNote = { pitch: 60, startTime: -0.1, duration: 1.013, velocity: 91.5, muted: false, probability: 0, velocityDeviation: -3.25, releaseVelocity: 42.5, selected: true };
  const initial = await imported([note]), sourceId = clipBacking(initial).sources[0]!.id, editor = await createScoreEditor(reopen(initial));
  assert.equal(clipBacking(initial).sourceOrigin, '-4');
  assert.deepEqual(clipBacking(initial).endpointResiduals, [{ sourceId, startBeats: '-1/10', endBeats: '-87/1000' }]);
  const pitched = (await editor.apply([{ type: 'set-pitch', noteId: segment(initial), pitch: { step: 'D', octave: 4 } }], 0)).document;
  assert.deepEqual(clipBacking(pitched).sources, [{ id: sourceId, ...note, pitch: 62 }]);
  const longer = (await editor.apply([{ type: 'set-duration', noteIds: [segment(pitched)], duration: { value: 'half', dots: 0 } }], 1)).document;
  assert.deepEqual(records(longer), [{ ...note, pitch: 62, duration: 2.013 }]);
  assert.deepEqual(reopen(longer), longer);
  assert.deepEqual(clipBacking(await editor.undo(2)), clipBacking(pitched));
  assert.deepEqual(clipBacking(await editor.undo(3)), clipBacking(initial));
  const restored = await editor.redo(4);
  assert.deepEqual(clipBacking(restored), clipBacking(pitched));
  const events = decoded(await exportScoreMidi(restored)), on = events.find(value => value.event.type === 'noteOn')!, off = events.find(value => value.event.type === 'noteOff')!;
  assert.equal(on.beat, 3.9); assert.equal(off.beat, 4.913);
  assert.equal(on.event.type === 'noteOn' && on.event.noteNumber, 62);
});

test('persisted fractional origins retain their original XML, source coordinates, edit history and export zero', async () => {
  const legacy = await imported([{ pitch: 60, startTime: 0, duration: 1 }]);
  clipBacking(legacy).sourceOrigin = '-1/4'; clipBacking(legacy).sources[0]!.startTime = -0.25;
  const restored = reopen(legacy), editor = await createScoreEditor(restored);
  assert.deepEqual(restored, legacy);
  const changed = (await editor.apply([{ type: 'set-duration', noteIds: [segment(restored)], duration: { value: 'half', dots: 0 } }], 0)).document;
  assert.deepEqual(records(changed), [{ pitch: 60, startTime: -0.25, duration: 2 }]);
  assert.equal(clipBacking(changed).sourceOrigin, '-1/4');
  assert.equal(decoded(await exportScoreMidi(changed)).find(value => value.event.type === 'noteOn')!.beat, 0);
  assert.deepEqual(clipBacking(await editor.undo(1)), clipBacking(legacy));
});

test('Clip capture keeps every optional field, duplicate occurrence, nested unison and negative or hidden source intact', async () => {
  const notes: ClipSourceNote[] = [
    { pitch: 60, startTime: -0.123456789012345, duration: 5.300000000000001, velocity: 90.25, muted: false, probability: 0, velocityDeviation: -12.5, releaseVelocity: 42.75, selected: true },
    { pitch: 60, startTime: 0.30000000000000004, duration: 0.1 },
    { pitch: 60, startTime: 0.30000000000000004, duration: 0.1, velocity: 0, muted: true, selected: false },
    { pitch: 67, startTime: 12.000000000001, duration: 0.5 },
  ];
  const before = structuredClone(notes), score = await imported(notes);
  assert.deepEqual(notes, before); assert.deepEqual(records(score), before);
  assert.equal(new Set(clipBacking(score).sources.map(note => note.id)).size, 4);
  assert.deepEqual(reopen(score), score);
  assert.deepEqual(Object.keys(scoreDocumentView(score)), ['format', 'version', 'revision', 'xml']);
  const editor = await createScoreEditor(score), changed = (await editor.apply([{ type: 'set-pitch', noteId: segment(score, 1), pitch: { step: 'D', octave: 4 } }], 0)).document;
  assert.deepEqual(records(changed), notes.map((note, i) => i === 1 ? { ...note, pitch: 62 } : note));
  assert.deepEqual(reopen(changed), changed); assert.deepEqual(clipBacking(await editor.undo(1)), clipBacking(score));
  assert.deepEqual(clipBacking(await editor.redo(2)), clipBacking(changed));
});

test('split, annotations and tied pitch edits preserve source doubles and one sustained identity', async () => {
  const initial = await imported([{ pitch: 60, startTime: 3.000000000001, duration: 5.000000000000002, selected: true }], 12);
  const editor = await createScoreEditor(initial), id = segment(initial);
  const split = (await editor.apply([{ type: 'split-event', noteId: id, offset: '1/2' }], 0)).document;
  assert.deepEqual(clipBacking(split).sources, clipBacking(initial).sources);
  const annotated = (await editor.apply([{ type: 'set-lyric', noteId: id, verse: '1', text: 'Sing' }, { type: 'set-articulation', noteId: id, articulation: 'accent', enabled: true }], 1)).document;
  assert.deepEqual(clipBacking(annotated).sources, clipBacking(initial).sources);
  const changed = (await editor.apply([{ type: 'set-pitch', noteId: id, pitch: { step: 'E', octave: 4 } }], 2)).document;
  assert.deepEqual(records(changed), [{ ...records(initial)[0]!, pitch: 64 }]);
  assert.ok(inspectScoreDocument(changed).notes.filter(note => note.kind === 'pitched').every(note => note.midiPitch === 64));
});

test('source endpoint residuals survive duration cycles, JSON reopen and deletion of the earliest note', async () => {
  const initial = await imported([{ pitch: 60, startTime: -0.1, duration: 1.0000000000000002 }, { pitch: 64, startTime: 2.123456789012345, duration: 1.0000000000000002 }]);
  let editor = await createScoreEditor(initial), id = segment(initial, 1);
  const extended = (await editor.apply([{ type: 'set-duration', noteIds: [id], duration: { value: 'half', dots: 0 } }], 0)).document;
  assert.equal(clipBacking(extended).sources[1]!.startTime, clipBacking(initial).sources[1]!.startTime);
  editor = await createScoreEditor(reopen(extended));
  const restored = (await editor.apply([{ type: 'set-duration', noteIds: [id], duration: { value: 'quarter', dots: 0 } }], 1)).document;
  assert.deepEqual(clipBacking(restored).sources, clipBacking(initial).sources);
  const deleted = (await editor.apply([{ type: 'delete-note', noteId: segment(restored) }], 2)).document;
  assert.equal(clipBacking(deleted).sourceOrigin, clipBacking(initial).sourceOrigin);
  assert.deepEqual(clipBacking(deleted).sources, [clipBacking(initial).sources[1]!]);
});

test('new chord sources inherit performance with their own identity and no inherited selection', async () => {
  const initial = await imported([{ pitch: 60, startTime: 0.03, duration: 5.01, velocity: 89.25, muted: true, probability: 0.5, velocityDeviation: -3, releaseVelocity: 24.5, selected: true }]);
  const editor = await createScoreEditor(initial), changed = (await editor.apply([{ type: 'add-chord-note', noteId: segment(initial), input: { kind: 'pitched', pitch: { step: 'E', octave: 4 } } }], 0)).document;
  const { selected: _selected, ...source } = records(initial)[0]!;
  assert.deepEqual(records(changed), [records(initial)[0]!, { ...source, pitch: 64 }]);
  assert.notEqual(clipBacking(changed).sources[0]!.id, clipBacking(changed).sources[1]!.id);
  assert.deepEqual(clipBacking(await editor.undo(1)), clipBacking(initial));
});

test('batch failure preserves document and undo history; replacement and input are reversible', async () => {
  const initial = await imported([{ pitch: 60, startTime: 0.03, duration: 0.98 }]), editor = await createScoreEditor(initial), id = segment(initial);
  await assert.rejects(async () => await editor.apply([{ type: 'set-pitch', noteId: id, pitch: { step: 'D', octave: 4 } }, { type: 'set-pitch', noteId: id, pitch: { step: 'E', alter: 0.5, octave: 4 } }], 0));
  assert.deepEqual(editor.snapshot(), initial); assert.equal(editor.canUndo, false);
  const replaced = (await editor.apply([{ type: 'delete-note', noteId: id }, { type: 'set-pitch', noteId: id, pitch: { step: 'C', octave: 4 } }], 0)).document;
  assert.equal(replaced.xml, initial.xml); assert.equal(replaced.revision, 1);
  assert.deepEqual(records(replaced), [{ pitch: 60, startTime: 0, duration: 1, velocity: 80, releaseVelocity: 64 }]);
  assert.notEqual(clipBacking(replaced).sources[0]!.id, clipBacking(initial).sources[0]!.id);
  assert.deepEqual(clipBacking(await editor.undo(1)), clipBacking(initial));
});

test('admission rejects mixed backing, broken coverage, pitch, part and endpoint residuals', async () => {
  const initial = await imported([{ pitch: 60, startTime: 0.01, duration: 1 }]);
  const mutations: Array<(score: ScoreDocument) => void> = [
    score => { score.midi = {} as NonNullable<ScoreDocument['midi']>; },
    score => { clipBacking(score).sources.length = 0; },
    score => { clipBacking(score).bindings.pop(); },
    score => { clipBacking(score).sources[0]!.pitch = 61; },
    score => { clipBacking(score).partId = 'missing'; },
    score => { clipBacking(score).endpointResiduals[0]!.startBeats = '0'; },
    score => { clipBacking(score).endpointResiduals.push(clipBacking(score).endpointResiduals[0]!); },
  ];
  for (const mutation of mutations) { const bad = structuredClone(initial); mutation(bad); assert.throws(() => snapshotScoreDocument(bad)); }
  assert.deepEqual(reopen(initial), initial);
});

test('decimal source values retain exact doubles; unsupported precision and projection failures preserve input', async () => {
  for (const startTime of [1e-12, 0.30000000000000004, 52.434004144743085, 29.000012460164726]) {
    const score = await imported([{ pitch: 60, startTime, duration: 0.1 }], 60);
    const changed = (await (await createScoreEditor(score)).apply([{ type: 'set-pitch', noteId: segment(score), pitch: { step: 'D', octave: 4 } }], 0)).document;
    assert.equal(clipBacking(reopen(changed)).sources[0]!.startTime, startTime);
    assert.equal(clipBacking(reopen(changed)).sources[0]!.duration, 0.1);
  }
  for (const note of [{ pitch: 60, startTime: 1e-200, duration: 1 }, { pitch: 1, startTime: 0, duration: 1 }]) {
    const before = structuredClone(note); await assert.rejects(imported([note])); assert.deepEqual(note, before);
  }
});

function decoded(bytes: Uint8Array) {
  const midi = parseMidi(bytes), ppq = midi.header.ticksPerBeat!;
  return midi.tracks.flatMap(track => { let tick = 0; return track.map(event => { tick += event.deltaTime; return { event, beat: tick / ppq }; }); });
}
test('Clip SMF export uses source timing and fixed origin, rounds velocities, ignores probability and omits muted notes', async () => {
  const score = await imported([{ pitch: 60, startTime: -0.1, duration: 1.013, velocity: 91.5, releaseVelocity: 42.5, probability: 0 }, { pitch: 64, startTime: 0.21, duration: 1, muted: true }, { pitch: 67, startTime: 2.03, duration: 1 }]);
  const events = decoded(await exportScoreMidi(score)), on = events.filter(value => value.event.type === 'noteOn'), off = events.filter(value => value.event.type === 'noteOff');
  assert.deepEqual(on.map(value => value.event.type === 'noteOn' ? [value.event.noteNumber, value.event.velocity] : []), [[60, 92], [67, 100]]);
  assert.equal(on[0]!.beat - clipBacking(score).sources[0]!.startTime, 4);
  assert.ok(Math.abs(off[0]!.beat - on[0]!.beat - 1.013) <= 0.5 / 32760);
  assert.equal(off[0]!.event.type === 'noteOff' && off[0]!.event.velocity, 43);
  assert.deepEqual(reopen(score), score);
});

test('SMF rejects nested same-pitch source identities and tick collapse while preserving the Clip document', async () => {
  const score = await imported([{ pitch: 60, startTime: 0, duration: 4 }, { pitch: 60, startTime: 1, duration: 1 }]);
  await assert.rejects(exportScoreMidi(score), /overlap|pair|nested|identity/u); assert.deepEqual(reopen(score), score);
  const tiny = await imported([{ pitch: 60, startTime: 0, duration: 1e-12 }]);
  await assert.rejects(exportScoreMidi(tiny), /collaps/u);
  const duplicate = await imported([{ pitch: 60, startTime: 0, duration: 1, velocity: 70, releaseVelocity: 20 }, { pitch: 60, startTime: 0, duration: 1, velocity: 90, releaseVelocity: 40 }]);
  const events = decoded(await exportScoreMidi(duplicate));
  assert.deepEqual(events.filter(value => value.event.type === 'noteOff').map(value => value.event.type === 'noteOff' && value.event.velocity), [20, 40]);
});

test('rest insertion, TAB edits and cross-measure durations use the same source transaction', async () => {
  const empty = await imported([]);
  empty.xml = empty.xml.replace('</attributes>', '<staff-details><staff-lines>2</staff-lines><staff-tuning line="1"><tuning-step>B</tuning-step><tuning-octave>3</tuning-octave></staff-tuning><staff-tuning line="2"><tuning-step>E</tuning-step><tuning-octave>4</tuning-octave></staff-tuning></staff-details></attributes>');
  const editor = await createScoreEditor(empty);
  const inserted = (await editor.apply([{ type: 'insert-event', position: { partId: 'P1', measureIndex: 0, offset: '3', voice: '1', staff: 1 }, duration: { value: 'half', dots: 0 }, content: { kind: 'chord', notes: [{ kind: 'pitched', pitch: { step: 'C', octave: 4 } }, { kind: 'tab', string: 1, fret: 3 }] } }], 0)).document;
  assert.deepEqual(records(inserted).map(note => [note.pitch, note.startTime, note.duration, note.velocity]), [[60, 3, 2, 80], [67, 3, 2, 80]]);
  assert.equal(clipBacking(inserted).bindings.filter(binding => binding.sourceIds[0] === clipBacking(inserted).sources[0]!.id).length, 2);
  await assert.rejects(editor.apply([{ type: 'set-tab', noteId: segment(inserted), string: 1, fret: 5 }], 1), /already occupied/);
  assert.deepEqual(editor.snapshot(), inserted);
  const changed = (await editor.apply([{ type: 'set-tab', noteId: segment(inserted), string: 2, fret: 10 }], 1)).document;
  assert.deepEqual(clipBacking(changed), {
    ...clipBacking(inserted),
    sources: [{ ...clipBacking(inserted).sources[0]!, pitch: 69 }, clipBacking(inserted).sources[1]!],
  });
  const duration = (await editor.apply([{ type: 'set-duration', noteIds: clipBacking(changed).bindings.filter(binding => binding.sourceIds[0] === clipBacking(changed).sources[0]!.id).map(binding => binding.noteId), duration: { value: 'whole', dots: 0 } }], 2)).document;
  assert.equal(records(duration)[0]!.duration, 4); assert.equal(records(duration)[1]!.duration, 2);
  assert.deepEqual(reopen(duration), duration); assert.deepEqual(clipBacking(await editor.undo(3)), clipBacking(changed));
});

test('split at a large source offset preserves the original duration instead of subtracting double endpoints', async () => {
  const initial = await imported([{ pitch: 60, startTime: 100, duration: 0.1 }], 101), editor = await createScoreEditor(initial);
  const result = (await editor.apply([{ type: 'split-event', noteId: segment(initial), offset: '1/8' }], 0)).document;
  assert.equal(Object.is(records(result)[0]!.duration, 0.1), true);
  assert.deepEqual(clipBacking(reopen(result)).sources, clipBacking(initial).sources);
});

test('bounded high-precision residuals use the same correctly rounded conversion on reopen and editing', async () => {
  const initial = await imported([{ pitch: 60, startTime: 1, duration: 1 }]);
  const denominator = 9007199254740992n * 10n ** 40n;
  const residual = `${10n ** 40n + 1n}/${denominator}`;
  clipBacking(initial).sources[0]!.startTime = 1.0000000000000002;
  clipBacking(initial).endpointResiduals[0]!.startBeats = residual;
  clipBacking(initial).endpointResiduals[0]!.endBeats = residual;
  const restored = reopen(initial), editor = await createScoreEditor(restored);
  const extended = (await editor.apply([{ type: 'set-duration', noteIds: [segment(restored)], duration: { value: 'half', dots: 0 } }], 0)).document;
  assert.equal(records(extended)[0]!.startTime, 1.0000000000000002);
  assert.equal(records(extended)[0]!.duration, 2); assert.deepEqual(reopen(extended), extended);
  const bad = structuredClone(initial); clipBacking(bad).endpointResiduals[0]!.startBeats = `1/${'9'.repeat(128)}`;
  await assert.rejects(async () => await createScoreEditor(bad));
});

test('Clip admission rejects broken sustained ties and a disconnected source binding', async () => {
  const initial = await imported([{ pitch: 60, startTime: 0, duration: 5 }]);
  const broken = structuredClone(initial); broken.xml = broken.xml.replace(/<tie\b[^>]*\/>/gu, '').replace(/<tied\b[^>]*\/>/gu, '');
  assert.throws(() => snapshotScoreDocument(broken), /continuous|sustain|tie/u);
  const missing = structuredClone(initial), id = segment(missing);
  clipBacking(missing).bindings.find(binding => binding.noteId === id)!.sourceIds = [];
  assert.throws(() => snapshotScoreDocument(missing));
});

test('a new chord inherits optional absence and removed source identities are never reallocated', async () => {
  const initial = await imported([{ pitch: 60, startTime: 0.01, duration: 1 }]), editor = await createScoreEditor(initial);
  const chord = (await editor.apply([{ type: 'add-chord-note', noteId: segment(initial), input: { kind: 'pitched', pitch: { step: 'E', octave: 4 } } }], 0)).document;
  assert.deepEqual(records(chord)[1], { pitch: 64, startTime: 0.01, duration: 1 });
  const removed = (await editor.apply([{ type: 'delete-note', noteId: segment(chord, 1) }], 1)).document;
  const recreated = (await (await createScoreEditor(reopen(removed))).apply([{ type: 'add-chord-note', noteId: segment(removed), input: { kind: 'pitched', pitch: { step: 'E', octave: 4 } } }], 2)).document;
  assert.notEqual(clipBacking(recreated).sources[1]!.id, clipBacking(chord).sources[1]!.id);
});

test('MIDI conversion rejects unsupported velocity values and deterministically pairs chronological unisons', async () => {
  for (const velocity of [0, -1, 127.1]) {
    const score = await imported([{ pitch: 60, startTime: 0, duration: 1, velocity }]);
    await assert.rejects(exportScoreMidi(score), /velocit/u); assert.equal(records(score)[0]!.velocity, velocity);
  }
  const score = await imported([{ pitch: 60, startTime: 1, duration: 2, velocity: 90, releaseVelocity: 30 }, { pitch: 60, startTime: 0, duration: 2, velocity: 70, releaseVelocity: 10 }]);
  const events = decoded(await exportScoreMidi(score)), active: { start: number; velocity: number }[] = [], pairs: number[][] = [];
  for (const { event, beat } of events) {
    if (event.type === 'noteOn') active.push({ start: beat, velocity: event.velocity });
    if (event.type === 'noteOff') { const start = active.shift()!; pairs.push([start.start, beat, start.velocity, event.velocity]); }
  }
  assert.deepEqual(pairs, [[0, 2, 70, 10], [1, 3, 90, 30]]);
});

test('fully identical occurrences remain separate through edit, snapshot isolation and no-op history', async () => {
  const note: ClipSourceNote = { pitch: 60, startTime: 0.3, duration: 0.1 };
  const initial = await imported([note, { ...note }]), editor = await createScoreEditor(initial);
  const copy = editor.snapshot(); clipBacking(copy).sources[0]!.velocity = 99;
  assert.deepEqual(editor.snapshot(), initial);
  const unchanged = (await editor.apply([{ type: 'set-pitch', noteId: segment(initial), pitch: { step: 'D', octave: 4 } }, { type: 'set-pitch', noteId: segment(initial), pitch: { step: 'C', octave: 4 } }], 0)).document;
  assert.deepEqual(unchanged, initial); assert.equal(editor.canUndo, false);
  const changed = (await editor.apply([{ type: 'set-pitch', noteId: segment(initial, 1), pitch: { step: 'E', octave: 4 } }], 0)).document;
  assert.deepEqual(records(changed), [note, { ...note, pitch: 64 }]);
  const isolated = reopen(changed); clipBacking(isolated).endpointResiduals[0]!.startBeats = '0';
  assert.deepEqual(editor.snapshot(), changed);
});

test('empty Clip source, capture cancellation and unsupported density retain their inputs', async () => {
  const empty = await imported([]), editor = await createScoreEditor(empty), rest = inspectScoreDocument(empty).notes[0]!;
  const split = (await editor.apply([{ type: 'split-event', noteId: rest.id, offset: '1' }], 0)).document;
  assert.deepEqual(clipBacking(split).sources, []); assert.deepEqual(reopen(split), split);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(importClipScore([], { title: 'Cancelled', signal: controller.signal }));
  const dense = Array.from({ length: 9 }, (_, i) => ({ pitch: 72, startTime: i / 4, duration: 8 - i / 2 }));
  const before = structuredClone(dense); await assert.rejects(imported(dense), /voice|dense/u); assert.deepEqual(dense, before);
});
