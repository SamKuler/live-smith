import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMidi } from 'midi-file';
import { importClipScore } from '../../src/score/clip-source.js';
import { parseScoreEdits } from '../../src/score/commands.js';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { indexMusicXml } from '../../src/score/index.js';
import { projectLinkedClip } from '../../src/score/linked-clip-projection.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { parseMidiPerformance } from '../../src/score/midi-performance.js';
import { importMidiScore } from '../../src/score/midi.js';
import { projectScoreNotes, scorePerformanceIdentity } from '../../src/score/note-performance.js';
import { appendScoreSource } from '../../src/score/project.js';
import { appendOrderedNoteChild } from '../../src/score/score-xml-structure.js';
import { snapshotScoreDocument } from '../../src/score/snapshot.js';
import { child, childElements, parseMusicXml, serializeMusicXml } from '../../src/score/xml.js';
import { noteValues, portSourceBytes, routedEvents } from './support/port-source.js';

const attributes = '<attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>';
const xml = (...measures: string[]) => importScoreDocument(
  '<score-partwise version="4.0"><part-list><score-part id="P"><part-name>Part</part-name></score-part></part-list><part id="P">' +
    measures.map((music, index) => '<measure number="' + (index + 1) + '">' + (index ? '' : attributes) + music + '</measure>').join('') +
    '</part></score-partwise>',
);
const note = (id: string, musicalContent: string) => '<note id="' + id + '">' + musicalContent + '</note>';
const pitch = (step: string) => '<pitch><step>' + step + '</step><octave>4</octave></pitch>';
const duration = (value: number) => '<duration>' + value + '</duration>';
const sound = (edge: string, extra = '') => '<tie type="' + edge + '"' + extra + '/>';
const tied = (edge: string, extra = '') => '<notations><tied type="' + edge + '"' + extra + '/></notations>';
const setCue = (noteId: string, enabled = true) => ({ type: 'set-cue' as const, noteId, enabled });
const pitched = (document: { xml: string }) => [...indexMusicXml(parseMusicXml(document.xml)).notes.values()].filter(note => note.view.kind === 'pitched');
const performance = async (document: Parameters<typeof projectScoreNotes>[0]) => (await projectScoreNotes(document)).notes.map(note =>
  [note.pitch, note.start.toFraction(), note.end.toFraction(), note.velocity, note.releaseVelocity]);
const midiEvents = async (document: Parameters<typeof exportScoreMidi>[0]) => {
  const midi = parseMidi(await exportScoreMidi(document));
  const division = midi.header.ticksPerBeat!;
  return midi.tracks.flatMap(track => {
    let tick = 0;
    return track.map(event => { tick += event.deltaTime; return { event, beat: tick / division }; });
  });
};

test('the complete XML tie toggles from its tail in one revision and keeps neighboring chord and cue-size notes sounding', async () => {
  const initial = xml(
    note('head', pitch('C') + duration(16) + sound('start') + '<type size="full">whole</type>' + tied('start', ' placement="below" number="2"')) +
    note('chord', '<chord/>' + pitch('E') + duration(16)),
    note('tail', pitch('C') + duration(4) + sound('stop') + tied('stop', ' number="2"')) +
    note('small', pitch('G') + duration(4) + '<type size="cue">quarter</type>') +
    note('rest', '<rest/>' + duration(8)),
  );
  const editor = await createScoreEditor(initial);
  const originalPerformance = await performance(initial);
  assert.deepEqual(originalPerformance.map(value => value.slice(0, 3)), [[60, '0', '5'], [64, '0', '4'], [67, '5', '6']]);
  const edited = await editor.apply(parseScoreEdits([setCue('tail'), setCue('rest')]), 0);
  assert.equal(edited.document.revision, 1);
  assert.deepEqual(edited.selection, ['tail', 'rest']);
  assert.deepEqual(inspectScoreDocument(edited.document).notes.filter(note => note.cue).map(note => note.id), ['head', 'tail', 'rest']);
  assert.deepEqual(await performance(edited.document), originalPerformance.filter(value => value[0] !== 60));
  const events = await midiEvents(edited.document);
  assert.deepEqual(events.flatMap(({event}) => event.type === 'noteOn' ? [event.noteNumber] : []), [64, 67]);
  assert.equal(Math.max(...events.filter(({event}) => event.type === 'endOfTrack').map(value => value.beat)), 8);
  const head = pitched(edited.document).find(note => note.view.id === 'head')!.element;
  assert.equal(child(head, 'tie'), undefined);
  assert.equal(child(head, 'type')!.getAttribute('size'), 'full');
  assert.equal(child(child(head, 'notations')!, 'tied')!.getAttribute('placement'), 'below');
  assert.deepEqual(await editor.apply([setCue('head'), setCue('rest')], 1), { document: edited.document, selection: ['head', 'rest'] });
  const ordinary = await editor.undo(1);
  assert.deepEqual(await performance(ordinary), originalPerformance);
  assert.equal((await editor.apply([setCue('tail', false)], 2)).document.revision, 2);
  assert.equal(editor.canRedo, true);
  assert.equal((await editor.redo(2)).xml, edited.document.xml);
  const restored = (await editor.apply([setCue('head', false), setCue('rest', false)], 3)).document;
  assert.deepEqual(await performance(restored), originalPerformance);
  assert.deepEqual(pitched(restored).flatMap(note => childElements(note.element, 'tie').map(tie => [note.view.id, tie.getAttribute('type')])), [['head', 'start'], ['tail', 'stop']]);
});

test('a rejected imported playback condition rolls back earlier changes in the same cue batch', async () => {
  const original = xml(note('before', pitch('E') + duration(4)) +
    note('attack', pitch('C') + duration(4) + sound('start', ' time-only="1"')) +
    note('ending', pitch('C') + duration(8) + sound('stop', ' time-only="1"')));
  const editor = await createScoreEditor(original);
  await assert.rejects(editor.apply([setCue('before'), setCue('ending')], 0), /Part P, measure 1, note attack/);
  assert.deepEqual(editor.snapshot(), original);
  assert.equal(editor.canUndo, false);
});

test('split, duration, inserted measures and paste retain the complete silent tie and permit sound recovery', async () => {
  const original = xml(note('hold', pitch('C') + duration(16) + sound('start')),
    note('end', pitch('C') + duration(4) + sound('stop')) + note('empty', '<rest/>' + duration(12)));
  const editor = await createScoreEditor(original);
  await editor.apply([setCue('hold')], 0);
  await editor.apply([{ type: 'split-event', noteId: 'end', offset: '1' }], 1);
  const inserted = await editor.apply([{ type: 'insert-measures', partId: 'P', staff: 1, beforeMeasureIndex: 1 }], 2);
  assertCueChain(inserted.document, '9');
  const shortened = await editor.apply([{ type: 'set-duration', noteIds: ['hold'], duration: { value: 'half', dots: 1 } }], 3);
  assertCueChain(shortened.document, '3');
  assert.deepEqual(await performance(shortened.document), []);
  const blank = createScoreDocument({ title: 'Paste', measures: 2, parts: [{ id: 'P1', name: 'Part', presetId: 'treble-staff' }], meter: { beats: 4, beatType: 4 } });
  const destination = await createScoreEditor(blank);
  const clipboard = editor.prepareClipboard(['hold'], 'hold', 4).text;
  const pasted = await destination.pasteClipboard(clipboard, {partId: 'P1', measureIndex: 0, offset: '2', voice: '1', staff: 1}, undefined, 0);
  assertCueChain(pasted.document, '5');
  let emitted = await midiEvents(pasted.document);
  assert.equal(emitted.some(({event}) => event.type === 'noteOn' || event.type === 'noteOff'), false);
  const renewed = (await destination.apply([setCue(pasted.selection.at(-1)!, false)], 1)).document;
  emitted = await midiEvents(renewed);
  assert.deepEqual(emitted.filter(({event}) => event.type === 'noteOn' || event.type === 'noteOff').map(value => [value.event.type, value.beat]), [['noteOn', 2], ['noteOff', 5]]);
});

function assertCueChain(document: { xml: string }, end: string): void {
  const notes = pitched(document);
  assert.ok(notes.length > 0);
  for (const [index, note] of notes.entries()) {
    assert.equal(note.view.cue, true);
    assert.deepEqual(childElements(note.element, 'tie'), []);
    const edges = childElements(note.element, 'notations').flatMap(container => childElements(container, 'tied').map(tie => tie.getAttribute('type')));
    assert.deepEqual(edges.sort(), [...(index < notes.length - 1 ? ['start'] : []), ...(index > 0 ? ['stop'] : [])]);
  }
  const last = notes.at(-1)!.view;
  assert.equal(Number(last.at) + Number(last.duration), Number(end));
}

test('SMF cue projection omits exactly its recorded endpoints and preserves exact velocity, port and controller events', async () => {
  const original = (await importMidiScore(portSourceBytes(), { title: 'MIDI cues', grid: '1/16' })).document;
  const before = structuredClone(original);
  const editor = await createScoreEditor(original), id = inspectScoreDocument(original).notes.find(note => note.midiPitch === 60)!.id;
  const baseline = parseMidiPerformance(await exportScoreMidi(original));
  const cue = (await editor.apply([setCue(id)], 0)).document;
  assert.deepEqual(cue.groups, before.groups);
  assert.deepEqual(cue.bindings, before.bindings);
  const encoded = parseMidiPerformance(await exportScoreMidi(cue));
  assert.deepEqual(noteValues(encoded), noteValues(baseline).filter(note => note.pitch === 67));
  const endpoints = new Set([0x80, 0x90]);
  const raw = (state: typeof baseline) => routedEvents(state).flat().filter(event => event.kind === 'channel' && !endpoints.has(event.status & 0xf0));
  assert.deepEqual(raw(encoded), raw(baseline));
  const recovered = (await editor.apply([setCue(id, false)], 1)).document;
  assert.deepEqual(noteValues(parseMidiPerformance(await exportScoreMidi(recovered))), noteValues(baseline));
});

test('a bound tail toggles one captured unison and linked projection preserves every original property', async () => {
  const first = { pitch: 60, startTime: 3.25, duration: 1.31, velocity: 91, releaseVelocity: 37, muted: false,
    selected: true, probability: 0.7, velocityDeviation: -9.25 };
  const original = (await importClipScore([first, { ...first, velocity: 80, selected: false }, { ...first, pitch: 64, muted: true }],
    { title: 'Captured', sourceEndBeat: 8, grid: '1/16' })).document;
  const before = structuredClone(original), group = before.groups[0]!;
  assert.equal(group.kind, 'clip');
  const ids = new Set(before.bindings.filter(binding => binding.source.sourceId === group.sources[0]!.id).map(binding => binding.noteId));
  const individual = inspectScoreDocument(original).notes.filter(note => ids.has(note.id));
  assert.ok(individual.length > 1);
  const tail = individual.at(-1)!, editor = await createScoreEditor(original);
  const cue = (await editor.apply([setCue(tail.id)], 0)).document;
  assert.deepEqual(inspectScoreDocument(cue).notes.filter(note => note.cue).map(note => note.id), individual.map(note => note.id));
  assert.deepEqual(cue.groups, before.groups);
  assert.deepEqual(cue.bindings, before.bindings);
  const beforeRows = (await projectScoreNotes(original)).notes;
  const kept = beforeRows.filter(row => scorePerformanceIdentity(row.id)?.noteId !== group.sources[0]!.id);
  assert.equal(kept.length, 2);
  assert.deepEqual((await projectScoreNotes(cue)).notes, kept);
  assert.deepEqual((await midiEvents(cue)).flatMap(({event, beat}) =>
    event.type === 'noteOn' || event.type === 'noteOff' ? [[event.type, beat, event.noteNumber, event.velocity]] : []),
    [['noteOn', 3.25, 60, 80], ['noteOff', 4.56, 60, 37]]);
  assert.deepEqual(await projectLinkedClip(cue, group.id, tail.partId), [{ ...group.sources[0]!, muted: true }, ...group.sources.slice(1)]);
  const restored = (await editor.apply([setCue(tail.id, false)], 1)).document;
  assert.deepEqual(await projectLinkedClip(restored, group.id, tail.partId), group.sources);
  assert.deepEqual(await performance(restored), await performance(original));
});

test('a partially cue-bound imported note diagnoses its exact segment in both performance and linked playback', async () => {
  const original = (await importClipScore([{ pitch: 60, startTime: 3, duration: 2 }], { title: 'Mixed cue', grid: '1/16' })).document;
  const parsed = parseMusicXml(original.xml), tail = [...indexMusicXml(parsed).notes.values()].filter(note => note.view.kind === 'pitched').at(-1)!;
  appendOrderedNoteChild(tail.element, 'cue');
  for (const tie of childElements(tail.element, 'tie')) tail.element.removeChild(tie);
  const mixed = snapshotScoreDocument({ ...original, xml: serializeMusicXml(parsed) }), group = structuredClone(mixed).groups[0]!;
  const diagnosis = (error: Error) => error.message.includes(tail.view.id) && error.message.includes('clip-note-1') && error.message.includes('both cue and ordinary');
  await assert.rejects(projectScoreNotes(mixed), diagnosis);
  await assert.rejects(exportScoreMidi(mixed), diagnosis);
  await assert.rejects(projectLinkedClip(mixed, group.id, tail.view.partId), diagnosis);
  const editor = await createScoreEditor(mixed);
  const reconciled = (await editor.apply([setCue(tail.view.id)], 0)).document;
  assert.deepEqual(await performance(reconciled), []);
  assert.equal((await projectLinkedClip(reconciled, group.id, tail.view.partId))[0]!.muted, true);
});

test('cue grace timing ignores default borrowing, explicit stealing and make-time while ordinary grace can borrow from a rest', async () => {
  for (const timing of ['', ' steal-time-following="25"', ' steal-time-previous="25"', ' make-time="2"']) {
    const original = xml(note('leading', '<rest/>' + duration(4)) +
      note('grace', '<grace' + timing + '/>' + pitch('F') + '<type>eighth</type>') +
      note('main', pitch('G') + duration(4)) + note('trailing', '<rest/>' + duration(8)));
    const editor = await createScoreEditor(original);
    const before = await performance(original);
    assert.deepEqual(before.map(value => value[0]), [65, 67]);
    const cue = (await editor.apply([setCue('grace')], 0)).document;
    assert.deepEqual(await performance(cue), [[67, '1', '2', 80, 64]]);
    const events = await midiEvents(cue);
    assert.deepEqual(events.filter(({event}) => event.type === 'noteOn' || event.type === 'noteOff').map(value => value.beat), [1, 2]);
    assert.deepEqual(await performance((await editor.apply([setCue('grace', false)], 1)).document), before);
  }
});

test('a silent grace at a bound Clip note leaves the linked candidate eligible and keeps the original take', async () => {
  const original = (await importClipScore([{ pitch: 60, startTime: 0, duration: 1, velocity: 91 }], { title: 'Grace on clip' })).document;
  const editor = await createScoreEditor(original);
  const group = structuredClone(original).groups[0]!;
  assert.equal(group.kind, 'clip');
  const main = inspectScoreDocument(original).notes.find(note => note.kind === 'pitched')!;
  const withGrace = await editor.apply([{ type: 'insert-annotation', annotation: { kind: 'grace', noteId: main.id, pitch: { step: 'G', octave: 4 }, style: 'acciaccatura' } }], 0);
  const grace = inspectScoreDocument(withGrace.document).notes.find(note => note.grace)!;
  await assert.rejects(projectLinkedClip(withGrace.document, group.id, main.partId), /Grace timing/);
  const silent = (await editor.apply([setCue(grace.id)], 1)).document;
  assert.deepEqual(await projectLinkedClip(silent, group.id, main.partId), group.sources);
  assert.deepEqual(await performance(silent), await performance(original));
});

test('Clip-backed cue clipboard retains exact performance data and allocates a fresh identity', async () => {
  const original = (await importClipScore([{ pitch: 64, startTime: 0.125, duration: 0.75, velocity: 72.5,
    releaseVelocity: 36, probability: 0.2, selected: true }], { title: 'Capture', grid: '1/16' })).document;
  const source = await createScoreEditor(original), id = inspectScoreDocument(original).notes.find(note => note.kind === 'pitched')!.id;
  await source.apply([setCue(id)], 0);
  const text = source.prepareClipboard([id], id, 1).text;
  const destination = await createScoreEditor(xml(note('blank', '<rest/>' + duration(16))));
  const pasted = await destination.pasteClipboard(text, { partId: 'P', measureIndex: 0, offset: '2', staff: 1, voice: '1' }, undefined, 0);
  const group = structuredClone(pasted.document).groups[0]!;
  assert.equal(group.kind, 'clip');
  const saved = group.sources[0]!;
  assert.notEqual(saved.id, 'clip-note-1');
  assert.deepEqual([saved.velocity, saved.releaseVelocity, saved.probability], [72.5, 36, 0.2]);
  assert.equal(pitched(pasted.document)[0]!.view.cue, true);
  assert.deepEqual(await performance(pasted.document), []);
  const ordinary = (await destination.apply([setCue(pasted.selection[0]!, false)], 1)).document;
  assert.deepEqual(await performance(ordinary), [[64, '15/8', '21/8', 73, 36]]);
});

test('repeated project aliases apply the same cue edit once and conflicting cues roll back the complete source batch', async () => {
  const leaf = (await importClipScore([{ pitch: 60, startTime: 3, duration: 2 }], { title: 'Raw sustain' })).document;
  const other = xml(note('other', pitch('E') + duration(16)));
  const project = appendScoreSource(leaf, other);
  const original = project.occurrences[0]!;
  project.occurrences.push({ ...original, id: 'again', at: '16' });
  const editor = await createScoreOwnerEditor(project), view = inspectScoreDocument(editor.documentView());
  const notes = view.notes.filter(note => note.midiPitch === 60), first = notes[1]!, second = notes.at(-1)!;
  assert.equal(notes.length, 4);
  await assert.rejects(editor.apply([setCue(first.id), setCue(second.id, false)], 0), /same source item/);
  assert.deepEqual(editor.snapshot(), project);
  const result = await editor.apply([setCue(first.id), setCue(second.id)], 0);
  assert.equal(result.document.version, 3);
  assert.equal(result.document.revision, 1);
  assert.deepEqual(result.selection, [first.id, second.id]);
  assert.deepEqual(await performance(result.document), (await performance(project)).filter(note => note[0] !== 60));
  const source = result.document.sources.find(source => source.id === original.sourceId)!;
  assert.deepEqual(source.document.groups, project.sources[0]!.document.groups);
  assert.deepEqual(source.document.bindings, project.sources[0]!.document.bindings);
  assert.ok(inspectScoreDocument(editor.documentView(source.id)).notes.filter(note => note.midiPitch === 60).every(note => note.cue));
});

test('a written cue tie can be authored and removed while ties across cue states are rejected', async () => {
  const original = xml(note('a', pitch('C') + duration(4)) + note('b', pitch('C') + duration(4)) + note('r', '<rest/>' + duration(8)));
  const editor = await createScoreEditor(original), tie = { type: 'insert-annotation' as const,
    annotation: { kind: 'tie' as const, startNoteId: 'a', endNoteId: 'b' } };
  await editor.apply([setCue('a')], 0);
  await assert.rejects(editor.apply([tie], 1), /two cue notes or two ordinary notes/);
  await editor.apply([setCue('b')], 1);
  const connected = await editor.apply([tie], 2);
  assertCueChain(connected.document, '2');
  const disconnected = await editor.apply([{ type: 'delete-annotation', annotationId: connected.annotationSelection! }], 3);
  assert.deepEqual(pitched(disconnected.document).map(note => note.view.cue), [true, true]);
  const one = await editor.apply([setCue('b', false)], 4);
  assert.deepEqual(await performance(one.document), [[60, '1', '2', 80, 64]]);
});

test('copying a cue chord keeps cue before chord and preserves an independently marked member', async () => {
  const source = await createScoreEditor(xml(note('cue', '<cue/>' + pitch('C') + duration(4)) + note('space', '<rest/>' + duration(12))));
  const chord = await source.apply([{ type: 'add-chord-note', noteId: 'cue', input: { kind: 'pitched', pitch: { step: 'E', octave: 4 } } }], 0);
  const member = pitched(chord.document).find(note => note.view.id !== 'cue')!;
  assert.equal(member.view.cue, true);
  const clipboard = source.prepareClipboard(['cue', member.view.id], 'cue', 1).text;
  const target = await createScoreEditor(xml(note('empty', '<rest/>' + duration(16))));
  const paste = await target.pasteClipboard(clipboard, { partId: 'P', measureIndex: 0, offset: '0', staff: 1, voice: '1' }, undefined, 0);
  const [head, other] = pitched(paste.document);
  assert.deepEqual([head!.view.cue, head!.view.chord, other!.view.cue, other!.view.chord], [true, false, true, true]);
  assert.deepEqual(childElements(other!.element).slice(0, 3).map(element => element.localName), ['cue', 'chord', 'pitch']);
  const restored = await target.apply([setCue(other!.view.id, false)], 1);
  assert.deepEqual(await performance(restored.document), [[64, '0', '1', 80, 64]]);
});

test('cue grace remains written at the clipped project entry without inserting performance time', async () => {
  const leaf = xml(note('prelude', '<rest/>' + duration(4)) +
    note('grace', '<grace make-time="2"/><cue/>' + pitch('F') + '<type>eighth</type>') +
    note('main', pitch('C') + duration(4)) + note('space', '<rest/>' + duration(8)));
  const project = appendScoreSource(leaf, leaf);
  project.occurrences = [{ ...project.occurrences[0]!, sourceStart: '1', sourceEnd: '2' }];
  const editor = await createScoreOwnerEditor(project);
  const notes = inspectScoreDocument(editor.documentView()).notes;
  assert.deepEqual(notes.map(note => [note.midiPitch, note.grace, note.cue, note.duration]), [[65, true, true, '0'], [60, false, false, '1']]);
  assert.deepEqual(await performance(project), [[60, '0', '1', 80, 64]]);
});

test('a cue-only captured score retains its silent tail in the projected Clip and decoded SMF', async () => {
  const original = (await importClipScore([{ pitch: 60, startTime: 0, duration: 1, velocity: 0 }], { title: 'Silent take', sourceEndBeat: 5.75 })).document;
  const editor = await createScoreEditor(original), id = inspectScoreDocument(original).notes.find(note => note.kind === 'pitched')!.id;
  const cue = (await editor.apply([setCue(id)], 0)).document;
  assert.deepEqual(await performance(cue), []);
  assert.equal((await projectScoreNotes(cue)).end.toFraction(), '23/4');
  const events = await midiEvents(cue);
  assert.equal(events.some(({event}) => event.type === 'noteOn' || event.type === 'noteOff'), false);
  assert.equal(Math.max(...events.filter(({event}) => event.type === 'endOfTrack').map(value => value.beat)), 5.75);
});

test('inserting a measure preserves a mixed grace chord at its ordinary member’s original donor', async () => {
  const original = xml(note('donor', pitch('C') + duration(16)),
    note('cue', '<grace make-time="2"/><cue/>' + pitch('G') + '<type>eighth</type>') +
    note('ordinary', '<grace steal-time-previous="25"/><chord/>' + pitch('E') + '<type>eighth</type>') +
    note('main', pitch('D') + duration(4)) + note('rest', '<rest/>' + duration(12)));
  const editor = await createScoreEditor(original);
  const base = await performance(original);
  assert.deepEqual(base.map(value => value.slice(0, 3)), [[60, '0', '3'], [64, '3', '4'], [62, '4', '5']]);
  const next = await editor.apply([{ type: 'insert-measures', partId: 'P', staff: 1, beforeMeasureIndex: 1 }], 0);
  const grace = inspectScoreDocument(next.document).notes.filter(note => note.grace);
  assert.deepEqual(grace.map(note => [note.id, note.measureIndex, note.chord, note.cue]), [['cue', 0, false, true], ['ordinary', 0, true, false]]);
  assert.deepEqual((await performance(next.document)).map(value => value.slice(0, 3)), [[60, '0', '3'], [64, '3', '4'], [62, '8', '9']]);
});

test('ripple edits retain visual ties through a silent sustain and restore its new endpoints after uncued playback', async () => {
  const initial = xml(note('head', pitch('C') + duration(16) + sound('start')),
    note('tail', pitch('C') + duration(4) + sound('stop')) + note('rest', '<rest/>' + duration(12)));
  const editor = await createScoreEditor(initial);
  await editor.apply([setCue('tail')], 0);
  const position = { partId: 'P', voice: '1', staff: 1, measureIndex: 0, offset: '3' };
  const longer = await editor.apply([{ type: 'insert-time', position, durationBeats: '1', scope: 'voice' }], 1);
  assertCueChain(longer.document, '6');
  const shorter = await editor.apply([{ type: 'remove-time', position, durationBeats: '1/2', scope: 'voice' }], 2);
  assert.deepEqual(await performance(shorter.document), []);
  const played = await editor.apply([setCue('head', false)], 3);
  assert.deepEqual(await performance(played.document), [[60, '0', '11/2', 80, 64]]);
});

test('restoring cue ties checks the actual MIDI route and rolls back the entire batch', async () => {
  const instruments = '<score-instrument id="I1"><instrument-name>One</instrument-name></score-instrument>' +
    '<score-instrument id="I2"><instrument-name>Two</instrument-name></score-instrument>' +
    '<midi-instrument id="I1"><midi-channel>1</midi-channel></midi-instrument>' +
    '<midi-instrument id="I2"><midi-channel>2</midi-channel></midi-instrument>';
  for (const importedSoundOnly of [false, true]) {
    const initial = xml(note('a', pitch('C') + duration(4) + (importedSoundOnly ? sound('start') : '') + '<instrument id="I1"/>') +
      note('b', pitch('C') + duration(4) + (importedSoundOnly ? sound('stop') : '') + '<instrument id="I2"/>') +
      note('rest', '<rest/>' + duration(8)));
    const source = importScoreDocument(initial.xml.replace('</part-name>', '</part-name>' + instruments));
    const editor = await createScoreEditor(source);
    const cue = await editor.apply(importedSoundOnly ? [setCue('b')] : [setCue('a'), setCue('b'),
      { type: 'insert-annotation', annotation: { kind: 'tie', startNoteId: 'a', endNoteId: 'b' } }], 0);
    assert.deepEqual(await performance(cue.document), []);
    await assert.rejects(editor.apply([setCue('rest'), setCue('b', false)], 1),
      /measure 1, note a.*MIDI port, channel and pitch/);
    assert.deepEqual(editor.snapshot(), cue.document);
    assert.equal(editor.canRedo, false);
  }
});

test('cropped written occurrences preserve the interior cue ties and strip only the open edges', async () => {
  const source = xml(note('a', '<cue/>' + pitch('C') + duration(16) + tied('start')),
    note('b', '<cue/>' + pitch('C') + duration(8) + tied('stop')) + note('r', '<rest/>' + duration(8)));
  const project = appendScoreSource(source, source);
  project.occurrences = [{ ...project.occurrences[0]!, sourceStart: '1', sourceEnd: '6' }];
  assertCueChain((await createScoreOwnerEditor(project)).documentView(), '5');

  project.occurrences = [{ ...project.occurrences[0]!, sourceStart: '1', sourceEnd: '4' }];
  assertCueChain((await createScoreOwnerEditor(project)).documentView(), '3');
});

test('cropped tied cue unisons retain separate complete visual chains by source binding', async () => {
  const leaf = (await importClipScore([
    { pitch: 60, startTime: 3, duration: 2, velocity: 91 },
    { pitch: 60, startTime: 3, duration: 2, velocity: 88 },
  ], { title: 'Parallel takes', grid: '1/16' })).document;
  const editor = await createScoreEditor(leaf), leaves = inspectScoreDocument(leaf).notes.filter(note => note.midiPitch === 60 && note.measureIndex === 1);
  assert.equal(leaves.length, 2);
  const marked = (await editor.apply(leaves.map(note => setCue(note.id)), 0)).document;
  const project = appendScoreSource(marked, marked);
  project.occurrences = [{ ...project.occurrences[0]!, sourceStart: '7/2', sourceEnd: '5' }];
  const notes = pitched((await createScoreOwnerEditor(project)).documentView());
  const edges = notes.map(note => [note.view.at, note.view.duration, childElements(note.element, 'tie').length,
    childElements(note.element, 'notations').flatMap(container => childElements(container, 'tied').map(tie => tie.getAttribute('type')))]);
  assert.deepEqual(edges, [['0', '1/2', 0, ['start']], ['0', '1/2', 0, ['start']], ['1/2', '1', 0, ['stop']], ['1/2', '1', 0, ['stop']]]);
});

test('the author can move both endpoints of a cue tie while preserving visual identities', async () => {
  const source = xml(note('a', '<cue/>' + pitch('C') + duration(4)) + note('b', '<cue/>' + pitch('C') + duration(4)) +
    note('c', '<cue/>' + pitch('C') + duration(4)) + note('rest', '<rest/>' + duration(4)));
  const editor = await createScoreEditor(source);
  const joined = await editor.apply([{ type: 'insert-annotation', annotation: { kind: 'tie', startNoteId: 'a', endNoteId: 'b' } }], 0);
  const tie = inspectScoreDocument(joined.document).annotations.find(annotation => annotation.kind === 'tie')!;
  assert.ok('startEndpointId' in tie);
  assert.deepEqual(tie.editableFields, ['startNoteId', 'endNoteId']);
  const placed = await editor.apply([{ type: 'update-annotation', annotationId: tie.id,
    change: { kind: 'tie', startNoteId: 'b', endNoteId: 'c' } }], 1);
  const moved = inspectScoreDocument(placed.document).annotations.find(annotation => annotation.kind === 'tie')!;
  assert.ok('startEndpointId' in moved);
  assert.deepEqual([moved.startEndpointId, moved.endEndpointId], [tie.startEndpointId, tie.endEndpointId]);
  assert.deepEqual(await performance(placed.document), []);
  const restored = await editor.apply([setCue('c', false)], 2);
  assert.deepEqual(await performance(restored.document), [[60, '1', '3', 80, 64]]);
});

test('overwriting a principal retires an attached silent make-time grace and undo restores the original', async () => {
  const principal = note('main', pitch('C') + duration(8)) + note('rest', '<rest/>' + duration(8));
  const cue = xml(note('grace', '<grace make-time="1"/><cue/>' + pitch('F')) + principal);
  const command = { type: 'insert-event' as const, placement: 'overwrite' as const,
    position: { partId: 'P', staff: 1, voice: '1', measureIndex: 0, offset: '0' },
    content: { kind: 'chord' as const, notes: [{ kind: 'pitched' as const, pitch: { step: 'D' as const, octave: 4 } }] },
    duration: { value: 'half' as const, dots: 0 } };
  const editor = await createScoreEditor(cue), result = await editor.apply([command], 0);
  assert.deepEqual(inspectScoreDocument(result.document).notes.filter(note => note.grace), []);
  assert.deepEqual(await performance(result.document), [[62, '0', '2', 80, 64]]);
  assert.equal((await editor.undo(1)).xml, cue.xml);
  const ordinary = await createScoreEditor(xml(note('grace', '<grace make-time="1"/>' + pitch('F')) + principal));
  await assert.rejects(ordinary.apply([command], 0), /explicit playback time/);
});

test('a cue-only capture group releases its MIDI channel while audible groups retain shared authored controllers', async () => {
  const notes = Array.from({ length: 16 }, (_, index) => ({ pitch: 45 + index, startTime: index, duration: 1, velocity: 80 }));
  const original = (await importClipScore(notes, { title: 'Capture lanes', grid: '1/16' })).document;
  const document = structuredClone(original);
  const base = document.groups[0]!;
  assert.equal(base.kind, 'clip');
  const groupFor = new Map(base.sources.map((source, index) => [source.id, 'capture-' + index]));
  const groups = base.sources.map(source => ({ ...base, id: groupFor.get(source.id)!, sources: [source],
    endpointResiduals: base.endpointResiduals.filter(residual => residual.sourceId === source.id) }));
  const bindings = document.bindings.map(binding => ({ ...binding, source: { ...binding.source, groupId: groupFor.get(binding.source.sourceId)! } }));
  const defaults = [{ ...document.defaults[0]!, groupId: groups[0]!.id }];
  const raw = parseMusicXml(original.xml);
  const measure = indexMusicXml(raw).measures[0]!.element;
  const pedal = raw.createElement('sound');
  pedal.setAttribute('damper-pedal', 'yes');
  measure.insertBefore(pedal, child(measure, 'note')!);
  const { meterProjections: _previous, ...retained } = document;
  const editor = await createScoreEditor({ ...retained, xml: serializeMusicXml(raw), groups, bindings, defaults });
  const id = bindings.find(binding => binding.source.groupId === groups[0]!.id)!.noteId;
  const result = await editor.apply([setCue(id)], 0);
  assert.deepEqual(result.document.groups, groups);
  const events = await midiEvents(result.document);
  const attacks = events.flatMap(({event}) => event.type === 'noteOn' ? [event] : []);
  assert.deepEqual(attacks.map(event => event.noteNumber), notes.slice(1).map(note => note.pitch));
  const pedalChannels = events.flatMap(({event, beat}) => event.type === 'controller' && beat === 0 && event.controllerType === 64 && event.value === 127 ? [event.channel] : []);
  assert.deepEqual(new Set(pedalChannels), new Set(attacks.map(note => note.channel)));
});

test('ordinary cue recovery requires both tie ends in the same playback visit and at the same performed boundary', async () => {
  const left = '<barline location="left"><repeat direction="forward"/></barline>';
  const right = '<barline location="right"><repeat direction="backward"/></barline>';
  const head = note('a', '<cue/>' + pitch('C') + duration(4) + tied('start'));
  const tail = note('b', '<cue/>' + pitch('C') + duration(4) + tied('stop'));
  const rest = note('r', '<rest/>' + duration(8));
  for (const initial of [
    xml(head + tail.replace('id="b"', 'id="b" attack="1"') + rest),
    xml(left + head + tail.replace('id="b"', 'id="b" time-only="2"') + rest + right),
  ]) {
    const editor = await createScoreEditor(initial);
    await assert.rejects(editor.apply([setCue('a', false)], 0), /measure 1, note a.*same playback visit/);
    assert.deepEqual(editor.snapshot(), initial);
  }
});

test('a cue-only native or routed Clip retains independent authored CC64 start and end in decoded SMF', async () => {
  const initial = (await importClipScore([{ pitch: 60, startTime: 0, duration: 2, velocity: 75 }], { title: 'Pedal', grid: '1/16' })).document;
  const raw = parseMusicXml(initial.xml), measure = indexMusicXml(raw).measures[0]!.element;
  const down = raw.createElement('sound'), up = raw.createElement('sound');
  down.setAttribute('damper-pedal', 'yes');
  up.setAttribute('damper-pedal', 'no');
  measure.insertBefore(down, child(measure, 'note')!);
  measure.appendChild(up);
  const leaf = structuredClone({ ...initial, xml: serializeMusicXml(raw) });
  const id = inspectScoreDocument(leaf).notes.find(note => note.midiPitch === 60)!.id;
  for (const document of [leaf, { ...leaf, groups: leaf.groups.map(group => ({ ...group, routing: 'part' as const })) }]) {
    const editor = await createScoreEditor(document);
    const baseline = await midiEvents(document);
    const pedal = (events: typeof baseline) => events.flatMap(({ event, beat }) =>
      event.type === 'controller' && event.controllerType === 64 ? [[beat, event.channel, event.value]] : []);
    assert.deepEqual(pedal(baseline), [[0, 0, 127], [4, 0, 0]]);
    const muted = (await editor.apply([setCue(id)], 0)).document;
    assert.deepEqual(muted.groups, document.groups);
    const emitted = await midiEvents(muted);
    assert.equal(emitted.some(({ event }) => event.type === 'noteOn' || event.type === 'noteOff'), false);
    assert.deepEqual(pedal(emitted), pedal(baseline));
  }
});

test('logical tie editing and restoration work in a score larger than physical SMF channel capacity', async () => {
  const ids = Array.from({ length: 16 }, (_, index) => 'P' + (index + 1));
  const declarations = ids.map(id => '<score-part id="' + id + '"><part-name>' + id + '</part-name></score-part>').join('');
  const parts = ids.map((id, index) => '<part id="' + id + '"><measure number="1">' + attributes +
    (index === 15 ? note('head', pitch('C') + duration(4) + sound('start')) + note('tail', pitch('C') + duration(4) + sound('stop')) :
      '<note><rest/><duration>16</duration></note>') + '</measure></part>').join('');
  const initial = importScoreDocument('<score-partwise><part-list>' + declarations + '</part-list>' + parts + '</score-partwise>');
  const editor = await createScoreEditor(initial);
  const before = await performance(initial);
  assert.deepEqual(before, [[60, '0', '2', 80, 64]]);
  const cue = (await editor.apply([setCue('tail')], 0)).document;
  assert.deepEqual(await performance(cue), []);
  const restored = (await editor.apply([setCue('tail', false)], 1)).document;
  assert.deepEqual(await performance(restored), before);
  const span = inspectScoreDocument(restored).annotations.find(annotation => annotation.kind === 'tie')!;
  await editor.apply([{ type: 'delete-annotation', annotationId: span.id }], 2);
  const linked = await editor.apply([{ type: 'insert-annotation', annotation: { kind: 'tie', startNoteId: 'head', endNoteId: 'tail' } }], 3);
  assert.deepEqual(await performance(linked.document), before);
});

test('a conditional imported tie exposes and moves its safe endpoint without changing the conditional side', async () => {
  const document = xml(
    note('a', pitch('C') + duration(4) + sound('start', ' time-only="1"') + tied('start')) +
    note('alt-head', '<chord/>' + pitch('C') + duration(4)) +
    note('b', pitch('C') + duration(4) + sound('stop') + tied('stop')) +
    note('c', '<chord/>' + pitch('C') + duration(4)) +
    note('r', '<rest/>' + duration(8))
  );
  const editor = await createScoreEditor(document);
  const tie = inspectScoreDocument(document).annotations.find(annotation => annotation.kind === 'tie')!;
  assert.deepEqual(tie.editableFields, ['endNoteId']);
  await assert.rejects(editor.apply([{ type: 'update-annotation', annotationId: tie.id,
    change: { kind: 'tie', startNoteId: 'alt-head' } }], 0), /independent playback conditions/);
  assert.deepEqual(editor.snapshot(), document);
  const result = await editor.apply([{ type: 'update-annotation', annotationId: tie.id,
    change: { kind: 'tie', endNoteId: 'c' } }], 0);
  const moved = inspectScoreDocument(result.document).annotations.find(annotation => annotation.kind === 'tie')!;
  assert.ok('end' in moved);
  assert.deepEqual(moved.end, { noteId: 'c' });
  const marks = new Map(pitched(result.document).map(note => [note.view.id, child(note.element, 'tie')]));
  assert.equal(marks.get('a')?.getAttribute('time-only'), '1');
  assert.equal(marks.get('b'), undefined);
  assert.equal(marks.get('c')?.getAttribute('type'), 'stop');
});
