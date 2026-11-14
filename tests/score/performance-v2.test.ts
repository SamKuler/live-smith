import assert from 'node:assert/strict';
import test from 'node:test';
import { createScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';

const initial = () => createScoreDocument({ title: 'Version', parts: [{ id: 'P1', name: 'Piano', clef: 'treble' }], measures: 1, meter: { beats: 4, beatType: 4 } });

test('a legacy score upgrades only on a changed transaction while its view remains version 1', async () => {
  const document = initial(), editor = await createScoreEditor(document);
  const id = inspectScoreDocument(document).notes[0]!.id;
  assert.equal((await editor.apply([], 0)).document.version, 1);
  const edited = (await editor.apply([{ type: 'set-lyric', noteId: id, verse: '1', text: 'la' }], 0)).document;
  assert.equal(edited.version, 2);
  assert.equal(editor.documentView().version, 1);
  assert.equal((await editor.undo(1)).version, 1);
  assert.equal((await editor.redo(2)).version, 2);
});

test('grouped Clip notes edit atomically and survive reload, undo and redo', async () => {
  const { importClipScore } = await import('../../src/score/clip-source.js');
  const { scorePerformanceView } = await import('../../src/score/performance-groups.js');
  const { snapshotScoreDocument } = await import('../../src/score/snapshot.js');
  const imported = await importClipScore([
    { pitch: 60, startTime: 0, duration: 1, velocity: 70, probability: 0.2 },
    { pitch: 64, startTime: 1, duration: 1, velocity: 99, muted: true },
  ], { title: 'Mixed', sourceEndBeat: 8, grid: '1/16' });
  const v2 = scorePerformanceView(imported.document), first = v2.groups[0]!;
  assert.equal(first.kind, 'clip'); if (first.kind !== 'clip') return;
  const split = first.sources[1]!.id;
  v2.groups.push({ ...first, id: 'second', sources: first.sources.filter(note => note.id === split), endpointResiduals: first.endpointResiduals.filter(value => value.sourceId === split) });
  first.sources = first.sources.filter(note => note.id !== split);
  first.endpointResiduals = first.endpointResiduals.filter(value => value.sourceId !== split);
  for (const binding of v2.bindings) if (binding.source.sourceId === split) binding.source.groupId = 'second';
  const initial = snapshotScoreDocument(v2), editor = await createScoreEditor(initial);
  const noteIds = inspectScoreDocument(initial).notes.filter(note => note.kind === 'pitched').map(note => note.id);
  assert.deepEqual((await editor.apply([{ type: 'set-pitch', noteId: noteIds[0]!, pitch: { step: 'C', octave: 4 } }], 0)).document, initial);
  assert.equal(editor.canUndo, false);
  const edited = (await editor.apply([{ type: 'transform-events', mode: 'move', noteIds, anchorNoteId: noteIds[0]!, target: { partId: 'P1', measureIndex: 1, offset: '0' } }], 0)).document;
  assert.equal(edited.version, 2); if (edited.version !== 2) return;
  assert.deepEqual(edited.groups.map(group => group.kind === 'clip' ? group.sources.map(note => [note.pitch, note.startTime, note.velocity, note.muted, note.probability]) : []), [[[60, 4, 70, undefined, 0.2]], [[64, 5, 99, true, undefined]]]);
  assert.deepEqual(snapshotScoreDocument(JSON.parse(JSON.stringify(edited))), edited);
  assert.deepEqual(await editor.undo(1), { ...initial, revision: 2 });
  assert.deepEqual(await editor.redo(2), { ...edited, revision: 3 });
  await assert.rejects(async () => await editor.apply([{ type: 'set-pitch', noteId: 'missing', pitch: { step: 'C', octave: 4 } }], 3));
  assert.deepEqual(editor.snapshot(), { ...edited, revision: 3 });
});

test('v2 rejects orphan sources and missing group references', async () => {
  const { importClipScore } = await import('../../src/score/clip-source.js');
  const { scorePerformanceView } = await import('../../src/score/performance-groups.js');
  const { snapshotScoreDocument } = await import('../../src/score/snapshot.js');
  const imported = await importClipScore([{ pitch: 60, startTime: 0, duration: 1 }], { title: 'Invalid' });
  const v2 = scorePerformanceView(imported.document);
  assert.throws(() => snapshotScoreDocument({ ...v2, bindings: [] }));
  assert.throws(() => snapshotScoreDocument({ ...v2, bindings: v2.bindings.map(value => ({ ...value, source: { ...value.source, groupId: 'missing' } })) }));
});

test('legacy v1 snapshot remains v1 through no-op, then undo restores that version', async () => {
  const { importClipScore } = await import('../../src/score/clip-source.js');
  const { snapshotScoreDocument } = await import('../../src/score/snapshot.js');
  const imported = await importClipScore([{ pitch: 60, startTime: 0, duration: 1, velocity: 64 }], { title: 'Legacy' });
  const legacy = JSON.parse(JSON.stringify(imported.document));
  assert.equal(legacy.version, 1);
  const original = snapshotScoreDocument(legacy), editor = await createScoreEditor(original);
  const note = inspectScoreDocument(original).notes.find(value => value.kind === 'pitched')!;
  assert.deepEqual((await editor.apply([{ type: 'set-pitch', noteId: note.id, pitch: note.pitch! }], 0)).document, original);
  assert.equal(editor.canUndo, false);
  const changed = (await editor.apply([{ type: 'set-pitch', noteId: note.id, pitch: { step: 'D', octave: 4 } }], 0)).document;
  assert.equal(changed.version, 2);
  assert.deepEqual(await editor.undo(1), { ...original, revision: 2 });
  assert.deepEqual(await editor.redo(2), { ...changed, revision: 3 });
});

test('a MIDI and Clip selection shares one edit and default creation follows the anchor group', async () => {
  const { importClipScore } = await import('../../src/score/clip-source.js');
  const { importMidiScore } = await import('../../src/score/midi.js');
  const { scorePerformanceView } = await import('../../src/score/performance-groups.js');
  const { snapshotScoreDocument } = await import('../../src/score/snapshot.js');
  const { performanceNotes } = await import('../../src/score/midi-performance.js');
  const { writeMidi } = await import('midi-file');
  const clip = await importClipScore([{ pitch: 60, startTime: 0, duration: 1, velocity: 66 }, { pitch: 64, startTime: 1, duration: 1 }], { title: 'Mixed', sourceEndBeat: 8, grid: '1/16' });
  const midiBytes = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [[
    { type: 'sysEx', deltaTime: 0, data: [0x7d, 4, 0xf7] },
    { type: 'controller', channel: 0, deltaTime: 0, controllerType: 64, value: 127 },
    { type: 'noteOff', channel: 0, deltaTime: 0, noteNumber: 77, velocity: 12 },
    { type: 'noteOn', channel: 0, deltaTime: 480, noteNumber: 64, velocity: 91 },
    { type: 'noteOff', channel: 0, deltaTime: 480, noteNumber: 64, velocity: 35 },
    { type: 'endOfTrack', deltaTime: 0 },
  ]] }));
  const midi = scorePerformanceView((await importMidiScore(midiBytes, { title: 'MIDI', grid: '1/16' })).document);
  const v2 = scorePerformanceView(clip.document), cg = v2.groups[0]!, mg = midi.groups[0]!;
  assert.equal(cg.kind, 'clip'); assert.equal(mg.kind, 'midi'); if (cg.kind !== 'clip' || mg.kind !== 'midi') return;
  const removed = cg.sources.find(value => value.pitch === 64)!.id;
  cg.sources = cg.sources.filter(value => value.id !== removed); cg.endpointResiduals = cg.endpointResiduals.filter(value => value.sourceId !== removed);
  const midiSource = performanceNotes(mg.performance)[0]!.id;
  for (const binding of v2.bindings) if (binding.source.sourceId === removed) binding.source = { groupId: mg.id, sourceId: midiSource };
  v2.groups.push(mg);
  const original = snapshotScoreDocument(v2), editor = await createScoreEditor(original);
  const notes = inspectScoreDocument(original).notes.filter(note => note.kind === 'pitched');
  const changed = (await editor.apply([{ type: 'transform-events', mode: 'move', noteIds: notes.map(note => note.id), anchorNoteId: notes[0]!.id,
    target: { partId: 'P1', measureIndex: 1, offset: '0' } }], 0)).document;
  assert.equal(changed.version, 2); if (changed.version !== 2) return;
  const movedMidi = changed.groups.find(group => group.kind === 'midi')!;
  assert.equal(movedMidi.kind, 'midi'); if (movedMidi.kind !== 'midi') return;
  assert.deepEqual(performanceNotes(movedMidi.performance).map(note => [note.pitch, note.startTick, note.endTick, note.velocity, note.releaseVelocity]), [[64, 2400, 2880, 91, 35]]);
  const { exportScoreMidi } = await import('../../src/score/midi-export.js');
  const { parseStandardMidiWithEvents } = await import('../../src/attachments/midi.js');
  const rendered = parseStandardMidiWithEvents(await exportScoreMidi(changed));
  assert.deepEqual(rendered.midi.tracks.flatMap(track => track.notes).map(note => [note.pitch, note.startBeat, note.velocity]).sort((a, b) => Number(a[0]) - Number(b[0])), [[60, 4, 66], [64, 5, 91]]);
  const rawTrack = rendered.tracks.find(track => track.some(event => event.kind === 'sysex'))!;
  assert.deepEqual(rawTrack.slice(0, 3).map(event => event.kind === 'sysex' ? ['sysex', event.status, [...event.data]] : event.kind === 'channel' ? ['channel', event.status, event.data] : ['meta']),
    [['sysex', 0xf0, [0x7d, 4, 0xf7]], ['channel', 0xb0, [64, 127]], ['channel', 0x80, [77, 12]]]);
  const zeroOff = structuredClone(changed), zeroGroup = zeroOff.groups.find(value => value.kind === 'midi')!;
  if (zeroGroup.kind !== 'midi') throw new Error('expected MIDI');
  const zeroNote = performanceNotes(zeroGroup.performance)[0]!;
  const offEvent = zeroGroup.performance.tracks.flatMap(track => track.events).find(event => event.id === zeroNote.offEventId)!;
  if (offEvent.kind !== 'channel') throw new Error('expected channel event');
  offEvent.status = 0x90; offEvent.data[1] = 0;
  const zeroRaw = parseStandardMidiWithEvents(await exportScoreMidi(snapshotScoreDocument(zeroOff)));
  assert.ok(zeroRaw.tracks.flat().some(event => event.kind === 'channel' && event.status === 0x90 && event.data[0] === 64 && event.data[1] === 0));
  const before = editor.snapshot();
  await assert.rejects(async () => await editor.apply([
    { type: 'set-pitch', noteId: notes[0]!.id, pitch: { step: 'D', octave: 4 } },
    { type: 'set-pitch', noteId: 'missing', pitch: { step: 'E', octave: 4 } },
  ], 1));
  assert.deepEqual(editor.snapshot(), before);
  const added = (await editor.apply([{ type: 'add-chord-note', noteId: notes[1]!.id, input: { kind: 'pitched', pitch: { step: 'G', octave: 4 } } }], 1)).document;
  assert.equal(added.version, 2); if (added.version !== 2) return;
  const group = added.groups.find(value => value.kind === 'midi')!; if (group.kind !== 'midi') return;
  assert.deepEqual(performanceNotes(group.performance).map(note => [note.pitch, note.velocity, note.releaseVelocity]), [[64, 91, 35], [67, 91, 35]]);
  assert.deepEqual(await editor.undo(2), { ...before, revision: 3 });
});

test('an unbound pitched event stays unbound through a move and its chord uses the default group', async () => {
  const { importClipScore } = await import('../../src/score/clip-source.js');
  const { scorePerformanceView } = await import('../../src/score/performance-groups.js');
  const { snapshotScoreDocument } = await import('../../src/score/snapshot.js');
  const imported = await importClipScore([{ pitch: 60, startTime: 0, duration: 1 }, { pitch: 64, startTime: 1, duration: 1 }], { title: 'Sparse', sourceEndBeat: 8, grid: '1/16' });
  const v2 = scorePerformanceView(imported.document), group = v2.groups[0]!;
  if (group.kind !== 'clip') throw new Error('expected Clip');
  const removed = group.sources.find(source => source.pitch === 64)!.id;
  group.sources = group.sources.filter(source => source.id !== removed); group.endpointResiduals = group.endpointResiduals.filter(value => value.sourceId !== removed);
  v2.bindings = v2.bindings.filter(binding => binding.source.sourceId !== removed);
  const original = snapshotScoreDocument(v2), editor = await createScoreEditor(original);
  const note = inspectScoreDocument(original).notes.find(value => value.midiPitch === 64)!;
  const moved = (await editor.apply([{ type: 'transform-events', mode: 'move', noteIds: [note.id], anchorNoteId: note.id, target: { partId: 'P1', measureIndex: 1, offset: '0' } }], 0)).document;
  if (moved.version !== 2) throw new Error('expected v2');
  assert.equal(moved.bindings.some(binding => binding.noteId === note.id), false);
  const chord = (await editor.apply([{ type: 'add-chord-note', noteId: note.id, input: { kind: 'pitched', pitch: { step: 'G', octave: 4 } } }], 1)).document;
  if (chord.version !== 2) throw new Error('expected v2');
  const added = inspectScoreDocument(chord).notes.find(value => value.midiPitch === 67)!;
  assert.equal(chord.bindings.find(binding => binding.noteId === added.id)?.source.groupId, group.id);
  assert.equal(chord.bindings.some(binding => binding.noteId === note.id), false);
  const result = chord.groups[0]!; if (result.kind !== 'clip') throw new Error('expected Clip');
  assert.deepEqual(result.sources.map(source => [source.pitch, source.startTime, source.velocity]), [[60, 0, undefined], [67, 4, 80]]);
  const { exportScoreMidi } = await import('../../src/score/midi-export.js');
  const { parseStandardMidi } = await import('../../src/attachments/midi.js');
  const exported = parseStandardMidi(await exportScoreMidi(chord));
  assert.deepEqual(exported.tracks.flatMap(track => track.notes).map(note => [note.pitch, note.startBeat]).sort((a, b) => a[0]! - b[0]!), [[60, 0], [64, 4], [67, 4]]);
});

test('an unbound tied unison stays independent from a source-bound unison', async () => {
  const { importClipScore } = await import('../../src/score/clip-source.js');
  const { scorePerformanceView } = await import('../../src/score/performance-groups.js');
  const { snapshotScoreDocument } = await import('../../src/score/snapshot.js');
  const imported = await importClipScore([{ pitch: 60, startTime: 0, duration: 5 }, { pitch: 60, startTime: 0, duration: 5, velocity: 90 }], { title: 'Unisons', sourceEndBeat: 12, grid: '1/16' });
  const v2 = scorePerformanceView(imported.document), group = v2.groups[0]!;
  if (group.kind !== 'clip') throw new Error('expected Clip');
  const unboundId = group.sources[1]!.id, boundId = group.sources[0]!.id;
  const unboundSegments = v2.bindings.filter(binding => binding.source.sourceId === unboundId).map(binding => binding.noteId);
  const boundSegments = v2.bindings.filter(binding => binding.source.sourceId === boundId).map(binding => binding.noteId);
  group.sources = group.sources.filter(source => source.id !== unboundId);
  group.endpointResiduals = group.endpointResiduals.filter(value => value.sourceId !== unboundId);
  v2.bindings = v2.bindings.filter(binding => binding.source.sourceId !== unboundId);
  const editor = await createScoreEditor(snapshotScoreDocument(v2));
  const changed = (await editor.apply([{ type: 'set-pitch', noteId: unboundSegments.at(-1)!, pitch: { step: 'D', octave: 4 } }], 0)).document;
  const notes = new Map(inspectScoreDocument(changed).notes.map(note => [note.id, note]));
  assert.ok(unboundSegments.every(id => notes.get(id)?.midiPitch === 62));
  assert.ok(boundSegments.every(id => notes.get(id)?.midiPitch === 60));
  if (changed.version !== 2 || changed.groups[0]?.kind !== 'clip') throw new Error('expected Clip');
  assert.equal(changed.groups[0].sources[0]!.pitch, 60);
});

test('mixed export distinguishes projected meters from XML authored meter changes', async () => {
  const { importClipScore } = await import('../../src/score/clip-source.js');
  const { importMidiScore } = await import('../../src/score/midi.js');
  const { scorePerformanceView } = await import('../../src/score/performance-groups.js');
  const { snapshotScoreDocument } = await import('../../src/score/snapshot.js');
  const { exportScoreMidi } = await import('../../src/score/midi-export.js');
  const { parseStandardMidi } = await import('../../src/attachments/midi.js');
  const { writeMidi } = await import('midi-file');
  const clip = await importClipScore([{ pitch: 60, startTime: 0, duration: 1 }], { title: 'Projected', sourceEndBeat: 8 });
  const midi = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [[
    { type: 'timeSignature', deltaTime: 0, numerator: 3, denominator: 4, metronome: 24, thirtyseconds: 8 },
    { type: 'endOfTrack', deltaTime: 1920 },
  ]] }));
  const original = clip.document, grouped = scorePerformanceView(original), other = scorePerformanceView((await importMidiScore(midi, { title: 'Meter' })).document);
  assert.equal(original.version, 1); assert.equal(grouped.meterProjections?.[0]?.changes[0]?.numerator, 4);
  grouped.groups.push(other.groups[0]!);
  const validated = snapshotScoreDocument(grouped);
  const output = parseStandardMidi(await exportScoreMidi(validated));
  assert.ok(output.tracks.flatMap(track => track.events).some(event => event.type === 'time_signature' && event.numerator === 3));
  const plainMidi = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [[
    { type: 'noteOn', channel: 0, deltaTime: 0, noteNumber: 60, velocity: 80 },
    { type: 'noteOff', channel: 0, deltaTime: 480, noteNumber: 60, velocity: 64 },
    { type: 'endOfTrack', deltaTime: 1440 },
  ]] }));
  const fromMidi = scorePerformanceView((await importMidiScore(plainMidi, { title: 'No meter meta' })).document);
  assert.equal(fromMidi.meterProjections?.[0]?.changes[0]?.numerator, 4);
  fromMidi.groups.push({ ...other.groups[0]!, id: 'other-midi' });
  const midiOutput = parseStandardMidi(await exportScoreMidi(snapshotScoreDocument(fromMidi)));
  assert.ok(midiOutput.tracks.flatMap(track => track.events).some(event => event.type === 'time_signature' && event.numerator === 3));
  const native = structuredClone(grouped); delete native.meterProjections;
  await assert.rejects(exportScoreMidi(snapshotScoreDocument(native)), /conflicting effective tempo or meter/u);
  const changed = structuredClone(grouped);
  changed.xml = changed.xml.replace('<beats>4</beats>', '<beats>2</beats>');
  await assert.rejects(exportScoreMidi(snapshotScoreDocument(changed)), /conflicting effective tempo or meter/u);
  const laterChange = structuredClone(grouped);
  laterChange.xml = laterChange.xml.replace('<measure number="2">', '<measure number="2"><attributes><time><beats>2</beats><beat-type>4</beat-type></time></attributes>');
  assert.notEqual(laterChange.xml, grouped.xml);
  await assert.rejects(exportScoreMidi(snapshotScoreDocument(laterChange)), /conflicting effective tempo or meter/u);
  const editor = await createScoreEditor(original), id = inspectScoreDocument(original).notes.find(note => note.kind === 'pitched')!.id;
  assert.equal((await editor.apply([{ type: 'set-pitch', noteId: id, pitch: { step: 'C', octave: 4 } }], 0)).document.version, 1);
  const edited = (await editor.apply([{ type: 'set-pitch', noteId: id, pitch: { step: 'D', octave: 4 } }], 0)).document;
  assert.equal(edited.version, 2); if (edited.version !== 2) throw new Error('expected v2');
  assert.deepEqual(edited.meterProjections, scorePerformanceView(original).meterProjections);
  assert.deepEqual(await editor.undo(1), { ...original, revision: 2 });
  assert.deepEqual(await editor.redo(2), { ...edited, revision: 3 });
});

test('mixed tempo compares effective intervals and preserves same-track same-tick order', async () => {
  const { importClipScore } = await import('../../src/score/clip-source.js');
  const { importMidiScore } = await import('../../src/score/midi.js');
  const { scorePerformanceView } = await import('../../src/score/performance-groups.js');
  const { snapshotScoreDocument } = await import('../../src/score/snapshot.js');
  const { exportScoreMidi } = await import('../../src/score/midi-export.js');
  const { parseStandardMidiWithEvents } = await import('../../src/attachments/midi.js');
  const { writeMidi } = await import('midi-file');
  const clip = await importClipScore([{ pitch: 60, startTime: 0, duration: 2 }], { title: 'Tempo', sourceEndBeat: 8 });
  const group = async (id: string, tempos: { tick: number; tempo: number }[]) => {
    let prior = 0;
    const events = tempos.map(({ tick, tempo }) => { const event = { type: 'setTempo' as const, deltaTime: tick - prior, microsecondsPerBeat: tempo }; prior = tick; return event; });
    const bytes = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [[...events, { type: 'endOfTrack', deltaTime: 1920 - prior }]] }));
    const group = scorePerformanceView((await importMidiScore(bytes, { title: id })).document).groups[0]!;
    return { ...group, id };
  };
  const score = scorePerformanceView(clip.document);
  score.groups.push(await group('a', [{ tick: 0, tempo: 500000 }]));
  score.groups.push(await group('b', [{ tick: 480, tempo: 600000 }]));
  await assert.rejects(exportScoreMidi(snapshotScoreDocument(score)), /conflicting effective tempo or meter/u);
  score.groups[1] = await group('a', [{ tick: 0, tempo: 500000 }, { tick: 0, tempo: 600000 }]);
  score.groups[2] = await group('b', [{ tick: 0, tempo: 600000 }]);
  const raw = parseStandardMidiWithEvents(await exportScoreMidi(snapshotScoreDocument(score)));
  const tempoTrack = raw.tracks.find(track => track.filter(event => event.kind === 'meta' && event.metaType === 0x51).length === 2)!;
  const values = tempoTrack.filter(event => event.kind === 'meta' && event.metaType === 0x51).map(event => event.kind === 'meta' ? [...event.data] : []);
  assert.deepEqual(values, [[7, 161, 32], [9, 39, 192]]);
});

test('multiple empty source groups export a valid silent MIDI file', async () => {
  const { importClipScore } = await import('../../src/score/clip-source.js');
  const { scorePerformanceView } = await import('../../src/score/performance-groups.js');
  const { exportScoreMidi } = await import('../../src/score/midi-export.js');
  const { parseStandardMidi } = await import('../../src/attachments/midi.js');
  const score = scorePerformanceView((await importClipScore([], { title: 'Empty', sourceEndBeat: 4 })).document);
  score.groups.push({ ...score.groups[0]!, id: 'empty-second' });
  const midi = parseStandardMidi(await exportScoreMidi(score));
  assert.equal(midi.noteCount, 0); assert.ok(midi.trackCount >= 1);
});

test('single source export retains authored meter and tempo while preserving original MIDI when maps are projected', async () => {
  const { importClipScore } = await import('../../src/score/clip-source.js');
  const { importMidiScore } = await import('../../src/score/midi.js');
  const { scorePerformanceView } = await import('../../src/score/performance-groups.js');
  const { snapshotScoreDocument } = await import('../../src/score/snapshot.js');
  const { exportScoreMidi } = await import('../../src/score/midi-export.js');
  const { parseStandardMidiWithEvents } = await import('../../src/attachments/midi.js');
  const { writeMidi } = await import('midi-file');
  const bytes = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 100 }, tracks: [[
    { type: 'controller', channel: 0, deltaTime: 0, controllerType: 64, value: 127 },
    { type: 'noteOn', channel: 0, deltaTime: 0, noteNumber: 60, velocity: 90 },
    { type: 'noteOff', channel: 0, deltaTime: 100, noteNumber: 60, velocity: 40 },
    { type: 'endOfTrack', deltaTime: 0 },
  ]] }));
  const midi = scorePerformanceView((await importMidiScore(bytes, { title: 'Source' })).document);
  assert.deepEqual(await exportScoreMidi(snapshotScoreDocument(midi)), bytes);
  const clip = scorePerformanceView((await importClipScore([{ pitch: 60, startTime: 0, duration: 1 }], { title: 'Source' })).document);
  for (const score of [midi, clip]) {
    delete score.meterProjections;
    score.defaults = [];
    score.xml = score.xml.replace('<beats>4</beats>', '<beats>3</beats>')
      .replace('</attributes>', '</attributes><direction><sound tempo="90"/></direction>');
    const result = parseStandardMidiWithEvents(await exportScoreMidi(snapshotScoreDocument(score)));
    const events = result.tracks.flat();
    assert.ok(events.some(event => event.kind === 'meta' && event.metaType === 0x58 && event.data[0] === 3 && event.data[1] === 2));
    assert.ok(events.some(event => event.kind === 'meta' && event.metaType === 0x51 && Buffer.from(event.data).readUIntBE(0, 3) === 666667));
  }
});

test('single imported MIDI group keeps all original tracks without allocating XML channels', async () => {
  const { importMidiScore } = await import('../../src/score/midi.js');
  const { scorePerformanceView } = await import('../../src/score/performance-groups.js');
  const { exportScoreMidi } = await import('../../src/score/midi-export.js');
  const { writeMidi } = await import('midi-file');
  const tracks = Array.from({ length: 16 }, (_, i) => [
    { type: 'noteOn' as const, channel: 0, deltaTime: 0, noteNumber: 48 + i, velocity: 90 },
    { type: 'noteOff' as const, channel: 0, deltaTime: 480, noteNumber: 48 + i, velocity: 64 },
    { type: 'endOfTrack' as const, deltaTime: 0 },
  ]);
  const bytes = Uint8Array.from(writeMidi({ header: { format: 1, numTracks: tracks.length, ticksPerBeat: 480 }, tracks }));
  const document = (await importMidiScore(bytes, { title: 'Tracks' })).document;
  assert.deepEqual(await exportScoreMidi(scorePerformanceView(document)), await exportScoreMidi(document));
});
