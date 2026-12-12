import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseMidi, writeMidi, type MidiEvent } from 'midi-file';
import { importClipScore } from '../../src/score/clip-source.js';
import { parseScoreEdits } from '../../src/score/commands.js';
import { importScoreDocument } from '../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { indexScoreView } from '../../src/score/index.js';
import { bookmarkTarget } from '../../src/score/xml-bookmarks.js';
import { parseMusicXml } from '../../src/score/xml.js';
import { projectLinkedClip } from '../../src/score/linked-clip-projection.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { importMidiScore } from '../../src/score/midi.js';
import { projectScoreNotes, scorePerformanceIdentity } from '../../src/score/note-performance.js';
import { exportScoreOwnerXml, importPortableScore, projectFromLeaf, type ScoreOwnerDocument } from '../../src/score/project.js';
import { projectNotation } from '../../src/score/project-notation.js';
import { snapshotScoreDocument } from '../../src/score/snapshot.js';
import type { ScoreDocument } from '../../src/score/types.js';

const guitar = readFileSync(new URL('./fixtures/alternate-guitar.musicxml', import.meta.url), 'utf8')
  .replaceAll('id="P"', 'id="P1"').replace('<sound tempo="90"/>', '<sound soft-pedal="yes"/>')
  .replace('id="lower"><pitch><step>E', 'id="lower"><pitch><step>G').replace('<fret>0', '<fret>3');
const unsetGuitar = guitar.replace('<staff-type>alternate</staff-type>', '');
const lower = { partId: 'P1', measureIndex: 0, offset: '0', staff: 2 };
const editRole = (role: 'regular' | 'alternate' | 'ossia' | null, position = lower) => ({ type: 'set-staff-role' as const, position, role });
const open = (owner: ScoreOwnerDocument) => importPortableScore(importScoreDocument(exportScoreOwnerXml(owner)));

async function performed(owner: ScoreOwnerDocument) {
  return (await projectScoreNotes(owner)).notes.map(note =>
    [note.pitch, note.start.toFraction(), note.end.toFraction(), scorePerformanceIdentity(note.id)?.noteId],
  );
}

function bindTake(take: ScoreDocument) {
  return snapshotScoreDocument({
    ...take, xml: importScoreDocument(unsetGuitar).xml,
    bindings: take.bindings.map((binding, index) => ({ ...binding, noteId: index === 0 ? 'upper' : 'lower' })),
  });
}

test('a formal role edit keeps both staves and the native tuning, with undo and redo', async () => {
  const original = importScoreDocument(unsetGuitar.replace('</staff-tuning>', '</staff-tuning><capo>1</capo>').replace('<fret>3', '<fret>2'));
  const editor = await createScoreEditor(original);
  const visible = indexScoreView(editor.documentView()).view.notes;
  const tuning = editor.staffTuningAt(lower);
  assert.deepEqual((await performed(original)).map(note => note.slice(0, 3)), [[64, '0', '1'], [67, '0', '1']]);
  const changed = (await editor.apply([editRole('alternate')], 0)).document;
  const { role, declaredHere, source, documentRevision } = editor.staffRoleAt(lower);
  assert.deepEqual({ role, declaredHere, source, documentRevision }, {
    role: 'alternate', declaredHere: true, source: { position: lower }, documentRevision: 1,
  });
  const adjustedTuning = editor.staffTuningAt(lower);
  assert.deepEqual(adjustedTuning.strings, tuning.strings);
  assert.deepEqual(adjustedTuning.capo, { value: 1, declaredHere: true });
  assert.deepEqual(indexScoreView(editor.documentView()).view.notes, visible);
  assert.deepEqual((await performed(changed)).map(note => note.slice(0, 3)), [[64, '0', '1']]);
  const endpoints = parseMidi(await exportScoreMidi(changed)).tracks.flatMap(track => track.flatMap(event =>
    event.type === 'noteOn' || event.type === 'noteOff' ? [[event.type, event.noteNumber]] : []));
  assert.deepEqual(endpoints, [['noteOn', 64], ['noteOff', 64]]);
  assert.equal((await editor.undo(1)).xml, original.xml);
  assert.deepEqual([editor.staffRoleAt(lower).role, editor.staffRoleAt(lower).declaredHere], ['regular', false]);
  assert.equal((await editor.redo(2)).xml, changed.xml);
  assert.equal((await createScoreOwnerEditor(open(changed))).staffRoleAt(lower).role, 'alternate');
});

const score = (...bars: string[]) => importScoreDocument('<score-partwise xmlns:v="urn:vendor"><part-list><score-part id="P1"><part-name>Guitar</part-name></score-part></part-list>' +
  '<part id="P1">' + bars.map((bar, index) => `<measure number="${index + 1}">${bar}</measure>`).join('') + '</part></score-partwise>');
const attributes = (body: string) => '<attributes>' + body + '</attributes>';
const details = (body: string) => '<staff-details number="2">' + body + '</staff-details>';
const roleTag = (role: string) => '<staff-type>' + role + '</staff-type>';
const note = (id: string, staff: number, duration = 1) => `<note id="${id}"><pitch><step>${staff === 1 ? 'E' : 'G'}</step><octave>4</octave></pitch><duration>${duration}</duration><voice>${staff}</voice><staff>${staff}</staff></note>`;
const backup = (duration: number) => `<backup><duration>${duration}</duration></backup>`;
const forward = (duration: number) => `<forward><duration>${duration}</duration></forward>`;

test('same-beat declarations and precise inserts restore inheritance across voices and bars', async () => {
  const initial = score(
    attributes('<staves>2</staves>' + details(roleTag('alternate'))) + note('top1', 1) + note('top2', 1) + backup(2) +
      note('lower1', 2) + attributes(details(roleTag('editorial'))) + attributes(details(roleTag('cue'))) +
      attributes(details('<v:staff-type>alternate</v:staff-type>')) + note('lower2', 2),
    note('top3', 1) + backup(1) + note('lower3', 2),
  );
  const editor = await createScoreEditor(initial);
  const change = { ...lower, offset: '1' };
  const following = { ...lower, measureIndex: 1 };
  assert.equal(editor.staffRoleAt(lower).role, 'alternate');
  assert.deepEqual([editor.staffRoleAt(change).role, editor.staffRoleAt(change).declaredHere], ['cue', true]);
  assert.deepEqual([editor.staffRoleAt(following).role, editor.staffRoleAt(following).declaredHere], ['cue', false]);
  const ordinary = (await editor.apply([editRole('regular', change)], 0)).document;
  assert.equal(editor.staffRoleAt(change).role, 'regular');
  assert.deepEqual((await performed(ordinary)).filter(note => note[0] === 67).map(note => note.slice(1, 3)), [['1', '2'], ['2', '3']]);
  const cleared = (await editor.apply([editRole(null, change)], 1)).document;
  assert.deepEqual([editor.staffRoleAt(change).role, editor.staffRoleAt(change).declaredHere], ['alternate', false]);
  assert.equal(editor.staffRoleAt(following).role, 'alternate');
  assert.deepEqual((await performed(cleared)).map(note => note[0]), [64, 64, 64]);
  assert.deepEqual(indexScoreView({ xml: cleared.xml }).view.notes, indexScoreView({ xml: initial.xml }).view.notes);
  const insert = { ...lower, offset: '1/2' };
  await editor.apply([editRole('regular', insert)], 2);
  assert.deepEqual(editor.staffRoleAt({ ...insert, offset: '.5' }).position, insert);
  assert.deepEqual([editor.staffRoleAt(insert).role, editor.staffRoleAt(insert).declaredHere], ['regular', true]);
  assert.equal(editor.staffRoleAt(lower).role, 'alternate');
  assert.equal(editor.staffRoleAt(change).role, 'regular');
  assert.deepEqual(indexScoreView(editor.documentView()).view.notes, indexScoreView({ xml: initial.xml }).view.notes);
});

test('an inherited imported role can be inspected and replaced through the native editor', async () => {
  const editor = await createScoreEditor(score(
    attributes('<staves>2</staves>' + details(roleTag('editorial'))) + note('editorial', 2),
    attributes(details(roleTag('ossia'))) + note('ossia', 2),
    attributes(details(roleTag('future-role'))) + note('unknown', 2),
    attributes(details('<staff-size>85</staff-size>')) + note('unknown-inherited', 2),
  ));
  const slot = (measureIndex: number) => editor.staffRoleAt({ ...lower, measureIndex });
  assert.deepEqual([slot(0).role, slot(1).role, slot(2).role, slot(3).role], ['editorial', 'ossia', null, null]);
  assert.deepEqual([slot(2).declaredHere, slot(3).declaredHere], [true, false]);
  await editor.apply([editRole(null, { ...lower, measureIndex: 2 })], 0);
  assert.equal(slot(3).role, 'ossia');
  await assert.rejects(editor.apply([editRole('regular'), editRole('alternate', { ...lower, staff: 1 })], 1), /preceding staff/);
  assert.equal(slot(0).role, 'editorial');
  assert.equal(editor.snapshot().revision, 1);
});

test('an edit on an exact sustain boundary uses the existing playback eligibility rules', async () => {
  const tied = (id: string, edge: string) => note(id, 2)
    .replace('<voice>', `<tie type="${edge}"/><voice>`)
    .replace('</note>', `<notations><tied type="${edge}"/></notations></note>`);
  const original = score(attributes('<staves>2</staves>') + tied('attack', 'start') + tied('release', 'stop'));
  const editor = await createScoreEditor(original);
  assert.deepEqual((await performed(original)).map(value => value.slice(0, 3)), [[67, '0', '2']]);
  const changed = (await editor.apply([editRole('alternate', { ...lower, offset: '1' })], 0)).document;
  await assert.rejects(projectScoreNotes(changed), /P1.*measure 1.*staff 2.*attack.*no contiguous stopping note/);
  const continuous = (await editor.apply([editRole('alternate')], 1)).document;
  assert.deepEqual(await performed(continuous), []);
  assert.equal(indexScoreView(editor.documentView()).view.notes.length, 2);
});

for (const role of ['alternate', 'ossia'] as const) test(`Clip-backed ${role} edits retain captured identities and re-emit exact endpoints when restored`, async () => {
  const captured = await importClipScore([
    { pitch: 64, startTime: 0.01, duration: 1, velocity: 91, releaseVelocity: 37 },
    { pitch: 67, startTime: 0.02, duration: 1, velocity: 72, releaseVelocity: 42 },
  ], { title: 'Clip take', grid: '1/16', sourceEndBeat: 2 });
  const take = bindTake(captured.document);
  const group = take.groups[0]!;
  assert.equal(group.kind, 'clip');
  const editor = await createScoreEditor(take);
  const originalPerformance = await performed(take);
  const changed = (await editor.apply([editRole(role)], 0)).document;
  assert.deepEqual(changed.bindings, take.bindings);
  assert.deepEqual(changed.groups, take.groups);
  assert.deepEqual(await performed(changed), [originalPerformance[0]]);
  assert.deepEqual(await projectLinkedClip(changed, group.id, lower.partId), [group.sources[0], { ...group.sources[1], muted: true }]);
  const restored = (await editor.apply([editRole('regular')], 1)).document;
  assert.deepEqual(await performed(restored), originalPerformance);
  assert.deepEqual(await projectLinkedClip(restored, group.id, lower.partId), group.sources);
});

test('recorded MIDI role edits preserve original event data, channels and unaffected control events', async () => {
  const track: MidiEvent[] = [
    { type: 'controller', deltaTime: 0, channel: 3, controllerType: 64, value: 100 },
    { type: 'noteOn', deltaTime: 1, channel: 3, noteNumber: 64, velocity: 91 },
    { type: 'noteOn', deltaTime: 1, channel: 3, noteNumber: 67, velocity: 72 },
    { type: 'noteOff', deltaTime: 99, channel: 3, noteNumber: 64, velocity: 37 },
    { type: 'noteOff', deltaTime: 1, channel: 3, noteNumber: 67, velocity: 42 },
    { type: 'endOfTrack', deltaTime: 0 },
  ];
  const input = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 100 }, tracks: [track] }));
  const take = bindTake((await importMidiScore(input, { title: 'MIDI take', grid: '1/16' })).document);
  const editor = await createScoreEditor(take);
  const changed = (await editor.apply([editRole('alternate')], 0)).document;
  assert.deepEqual(changed.groups, take.groups);
  assert.deepEqual(changed.bindings, take.bindings);
  const midi = parseMidi(await exportScoreMidi(changed));
  const selected = midi.tracks.flatMap(track => {
    let ticks = 0;
    return track.flatMap<(string | number)[]>(event => {
      const at = (ticks += event.deltaTime) / midi.header.ticksPerBeat!;
      if (event.type === 'controller') return [[event.type, event.channel, at, event.controllerType, event.value]];
      if (event.type === 'noteOn' || event.type === 'noteOff') return [[event.type, event.channel, at, event.noteNumber, event.velocity]];
      return [];
    });
  });
  assert.deepEqual(selected, [['controller', 3, 0, 64, 100], ['noteOn', 3, 0.01, 64, 91], ['noteOff', 3, 1.01, 64, 37]]);
});

test('displayed project positions resolve to a repeated native source and writes use its explicit ID', async () => {
  const original = score(attributes('<staves>2</staves>' + details(roleTag('regular'))) + note('top', 1, 2) + backup(2) + forward(1) + note('low', 2));
  const project = projectFromLeaf(original, { originals: { current: 'recording' } });
  const sourceId = project.sources[0]!.id;
  const first = project.occurrences[0]!;
  project.occurrences.push({ id: 'crop', sourceId, at: '2', sourceStart: '1', sourceEnd: '2' });
  const projection = projectNotation(project);
  const completePart = projection.displayId(first.id, lower.partId)!;
  const cropPart = projection.displayId('crop', lower.partId)!;
  project.layouts = [{ id: 'crop-layout', name: 'Crop', partIds: [cropPart] }];
  const editor = await createScoreOwnerEditor(project);
  const wholePosition = { ...lower, partId: completePart, offset: '1' };
  const cropPosition = { ...lower, partId: cropPart, measureIndex: 1 };
  const scope = { layoutId: 'crop-layout', pitchView: 'concert' as const };
  const prior = editor.staffRoleAt(cropPosition, scope);
  assert.equal(prior.pitchView, 'concert');
  assert.deepEqual(prior.source, { sourceId, position: { ...lower, offset: '1' } });
  assert.equal(prior.declaredHere, false);
  assert.throws(() => editor.staffRoleAt(wholePosition, scope), /visible score part/);
  await assert.rejects(editor.apply([editRole('alternate', wholePosition)], 0), /score source/);
  const changed = (await editor.apply([editRole('alternate', prior.source.position)], 0, { sourceId })).document;
  assert.equal(editor.staffRoleAt(wholePosition).role, 'alternate');
  assert.equal(editor.staffRoleAt(cropPosition, scope).role, 'alternate');
  assert.equal(editor.staffRoleAt(prior.source.position, { sourceId }).role, 'alternate');
  assert.deepEqual((await performed(changed)).map(note => note.slice(0, 3)), [[64, '0', '2'], [64, '2', '3']]);
  const reopened = open(changed);
  assert.equal(reopened.version, 3);
  assert.ok(changed.version === 3);
  assert.equal(changed.sources[0]!.originalId, 'recording');
  assert.equal(reopened.sources[0]!.id, sourceId);
  assert.equal((await createScoreOwnerEditor(reopened)).staffRoleAt(cropPosition, scope).role, 'alternate');
  await editor.undo(1);
  assert.equal(editor.staffRoleAt(cropPosition, scope).role, 'regular');
  await editor.redo(2);
  assert.equal(editor.staffRoleAt(cropPosition, scope).role, 'alternate');
});

test('standalone project notation restores the staff default at an independent source entry', async () => {
  const source = score(
    attributes('<staves>2</staves>' + details('<capo>0</capo>')) + note('first', 2),
    attributes(details(roleTag('editorial'))) + note('editorial', 2),
  );
  const project = projectFromLeaf(source);
  const first = project.occurrences[0]!;
  project.occurrences.push({ ...first, id: 'again', laneId: first.id, at: '2' });
  const editor = await createScoreOwnerEditor(project);
  const replayed = await createScoreEditor(importScoreDocument(editor.documentView().xml));
  const target = { ...lower, partId: projectNotation(project).displayId(first.id, lower.partId)!, measureIndex: 2 };
  const previous = { ...target, measureIndex: 1 };
  const native = editor.staffRoleAt(target);
  const rendered = replayed.staffRoleAt(target);
  assert.deepEqual([native.role, native.declaredHere], ['regular', false]);
  assert.equal(replayed.staffRoleAt(previous).role, 'editorial');
  assert.deepEqual([rendered.role, rendered.declaredHere], ['regular', true]);
});

test('role command admission accepts a bounded percentage only on an ossia', () => {
  const roles = [editRole('alternate'), editRole('regular'), editRole(null), editRole('ossia'),
    { ...editRole('ossia'), size: 50 }, { ...editRole('ossia'), size: 100 }];
  assert.deepEqual(parseScoreEdits(roles), roles);
  for (const wrong of [
    { ...editRole('regular'), size: 75 }, { ...editRole(null), size: 75 },
    ...[49, 101, 62.5].map(size => ({ ...editRole('ossia'), size })),
    { ...editRole('regular'), role: 'cue' },
    { type: 'set-staff-role', position: lower },
    { ...editRole('regular'), position: { ...lower, voice: '1' } },
  ]) assert.throws(() => parseScoreEdits([wrong]));
});

test('upper ossia leaves lower and other parts audible while suppressing its own pedal, including extracted notation', async () => {
  const original = importScoreDocument(unsetGuitar.replace('<staff>2</staff><sound', '<staff>1</staff><sound')
    .replace('</part-list>', '<score-part id="P2"><part-name>Flute</part-name></score-part></part-list>')
    .replace('</score-partwise>', '<part id="P2"><measure number="1">' + note('flute', 1) + '</measure></part></score-partwise>'));
  original.layouts = [{ id: 'solo', name: 'Ossia', partIds: ['P1'], partSelections: [{ partId: 'P1', staves: [{ staff: 1 }] }] }];
  const editor = await createScoreEditor(original);
  const upper = { ...lower, staff: 1 };
  const changed = (await editor.apply([editRole('ossia', upper)], 0)).document;
  assert.equal(editor.staffRoleAt(upper).size, 75);
  assert.deepEqual((await performed(changed)).map(event => event[3]).sort(), ['flute', 'lower']);
  const events = parseMidi(await exportScoreMidi(changed)).tracks.flat();
  assert.deepEqual(events.flatMap(event => event.type === 'noteOn' ? [event.noteNumber] : []).sort(), [64, 67]);
  assert.ok(!events.some(event => event.type === 'controller' && event.controllerType === 67));
  const extracted = importScoreDocument(exportScoreOwnerXml(changed, 'solo'));
  assert.deepEqual(indexScoreView(extracted).view.notes.map(note => note.id), ['upper']);
  assert.deepEqual(await performed(extracted), []);
  const revised = (await editor.apply([{ ...editRole('ossia', upper), size: 60 }], 1)).document;
  assert.equal((await createScoreOwnerEditor(open(revised))).staffRoleAt(upper).size, 60);
  assert.equal((await performed((await editor.apply([editRole('regular', upper)], 2)).document)).length, 3);
});

test('ossia sizes restore independent earlier and later declarations across exact role edits and a reopen', async () => {
  const initial = score(
    attributes('<staves>2</staves>' + details('<staff-size scaling="94">88</staff-size>')) + note('a', 2),
    attributes(details('<staff-lines>6</staff-lines><capo>2</capo>')) + note('b', 2),
    attributes(details(roleTag('regular'))) + note('c', 2),
    attributes(details('<staff-size>92</staff-size>')) + note('d', 2),
  );
  const start = { ...lower, measureIndex: 1 }, end = { ...lower, measureIndex: 2 };
  const editor = await createScoreEditor(initial);
  const changed = (await editor.apply([{ ...editRole('ossia', start), size: 67 }], 0)).document;
  const sizes = (document: ScoreOwnerDocument) => {
    assert.equal(document.version, 2);
    return indexScoreView(document).measures.map(m => m.contexts.at(-1)!.staffSetups.get(2)?.size);
  };
  assert.deepEqual(sizes(changed), [88, 67, 88, 92]);
  const xml = parseMusicXml(changed.xml);
  const fields = xml.getElementsByTagName('staff-details');
  assert.deepEqual(Array.from(fields[1]!.childNodes, node => node.nodeName), ['staff-type', 'staff-lines', 'capo', 'staff-size']);
  assert.equal(fields[2]!.getElementsByTagName('staff-size')[0]?.getAttribute('scaling'), '94');
  const reopened = await createScoreOwnerEditor(open(changed));
  const extended = (await reopened.apply([editRole(null, end)], reopened.revision)).document;
  assert.deepEqual(sizes(extended), [88, 67, 67, 92]);
  assert.equal(reopened.staffRoleAt(end).size, 67);
  assert.deepEqual(sizes((await reopened.apply([editRole('alternate', end)], reopened.revision)).document), [88, 67, 88, 92]);
  const restored = (await reopened.apply([editRole(null, start)], reopened.revision)).document;
  assert.deepEqual(sizes(restored), [88, 88, 88, 92]);
  assert.equal(restored.version, 2);
  assert.deepEqual(Array.from(parseMusicXml(restored.xml).getElementsByTagName('staff-size'), field => field.textContent), ['88', '92']);
});

test('extending ossia through a previous return keeps the original size and scaling at the new return', async () => {
  const editor = await createScoreEditor(score(
    attributes('<staves>2</staves>' + details(roleTag('regular') + '<staff-size scaling="93">89</staff-size>')) + note('a', 2),
    attributes(details(roleTag('regular'))) + note('b', 2),
    attributes(details(roleTag('regular'))) + note('c', 2),
  ));
  const middle = { ...lower, measureIndex: 1 };
  const updated = (await editor.apply([editRole('ossia'), editRole('regular'), editRole('ossia'),
    { ...editRole('ossia', middle), size: 64 }], 0)).document;
  assert.deepEqual(indexScoreView(updated).measures.map(m => m.contexts.at(-1)!.staffSetups.get(2)?.size), [75, 64, 89]);
  const endSize = parseMusicXml(updated.xml).getElementsByTagName('measure')[2]!.getElementsByTagName('staff-size')[0]!;
  assert.equal(endSize.getAttribute('scaling'), '93');
  const clear = (await editor.apply([editRole(null), editRole(null, middle)], 1)).document;
  assert.deepEqual(indexScoreView(clear).measures.map(m => m.contexts.at(-1)!.staffSetups.get(2)?.size), [89, 89, 89]);
  assert.deepEqual((await performed(clear)).map(value => value[3]), ['a', 'b', 'c']);
});

test('a repeated source beginning on an ossia restores both default sizes before its first playing attack', async () => {
  const source = score(attributes('<staves>2</staves>' + details(roleTag('ossia'))) + note('a', 2),
    attributes(details(roleTag('regular'))) + note('b', 2),
    attributes(details('<staff-size>88</staff-size>')) + note('c', 2),
    attributes(details(roleTag('ossia') + '<staff-size>66</staff-size>')) + note('d', 2));
  const project = projectFromLeaf(source);
  const first = project.occurrences[0]!;
  project.occurrences.push({ ...first, id: 'again', laneId: first.id, at: '4' });
  const written = importScoreDocument(projectNotation(project).view.xml);
  const sizes = [75, 100, 88, 66];
  assert.deepEqual(indexScoreView(written).measures.map(m => m.contexts.at(-1)!.staffSetups.get(2)?.size ?? 100), [...sizes, ...sizes]);
  for (const owner of [project, written]) assert.deepEqual((await performed(owner)).map(event => event[1]), ['1', '2', '5', '6']);
});

test('cropped project notation preserves both the active ossia size and the return to an independent normal size', () => {
  for (const size of [undefined, 60]) {
    const source = score(
      attributes('<staves>2</staves>' + details('<staff-size scaling="91">88</staff-size>')) + note('a', 2),
      attributes(details(roleTag('ossia') + (size ? '<staff-size>60</staff-size>' : ''))) + note('b', 2),
      note('c', 2), attributes(details(roleTag('regular'))) + note('d', 2), note('e', 2),
    );
    const sizes = (document: { xml: string }) => indexScoreView(document).measures.map(m => m.contexts.at(-1)!.staffSetups.get(2)?.size);
    const expected = [88, size ?? 75, size ?? 75, 88, 88];
    assert.deepEqual(sizes(source), expected);
    for (const start of [2, 4]) {
      const current = { sourceStart: String(start), sourceEnd: '5' };
      const project = projectFromLeaf(source, { playback: { current } });
      const projection = projectNotation(project).view;
      const portable = importScoreDocument(exportScoreOwnerXml(project));
      assert.deepEqual(sizes(projection), expected.slice(start));
      assert.deepEqual(sizes(portable), expected.slice(start));
      const reopened = importPortableScore(portable);
      assert.equal(reopened.version, 3);
      assert.deepEqual(sizes(projectNotation(reopened).view), expected.slice(start));
    }
  }
});

test('a part-wide instrument change during an ossia reaches the next playing attack', async () => {
  const editor = await createScoreEditor(score(note('a', 1), note('b', 1), note('c', 1)));
  const position = { ...lower, staff: 1, measureIndex: 1 };
  const changed = (await editor.apply([
    editRole('ossia', position), { type: 'set-instrument-change', position, presetId: 'violin' },
    editRole('regular', { ...position, measureIndex: 2 }),
  ], 0)).document;
  assert.equal(editor.staffRoleAt(position).instrumentChange?.presetId, 'violin');
  const events = parseMidi(await exportScoreMidi(changed)).tracks.flat();
  assert.deepEqual(events.flatMap(event => event.type === 'noteOn' ? [event.noteNumber] :
    event.type === 'programChange' ? [event.programNumber] : []), [0, 64, 40, 64]);
});

test('adding a regular staff above an ossia inherits its tuning and normal size without its silent override', async () => {
  const editor = await createScoreEditor(importScoreDocument(unsetGuitar.replace('</staff-tuning>',
    '</staff-tuning><staff-size>86</staff-size>')));
  const changed = (await editor.apply([{ ...editRole('ossia'), size: 62 },
    { type: 'add-staff', partId: 'P1', referenceStaff: 2, side: 'above' }], 0)).document;
  const setup = indexScoreView(changed).measures[0]!.contexts.at(-1)!.staffSetups;
  assert.equal(setup.get(2)?.role, 'regular');
  assert.equal(setup.get(2)?.size, 86);
  assert.deepEqual(setup.get(2)?.raw, setup.get(3)?.raw);
  assert.equal(setup.get(3)?.role, 'ossia');
  assert.equal(setup.get(3)?.size, 62);
  assert.deepEqual((await performed(changed)).map(event => event[3]), ['upper']);
});

test('role writes preserve imported XML payload and bookmark ownership', async () => {
  const position = { ...lower, offset: '1' };
  const start = attributes('<staves>2</staves>');
  const scoreWithBookmark = score(start + note('before', 2) +
    '<bookmark id="destination" element="pitch"/>' + note('after', 2));
  const editor = await createScoreEditor(scoreWithBookmark);
  const inserted = (await editor.apply([editRole('alternate', position)], 0)).document;
  const insertedXml = parseMusicXml(inserted.xml);
  assert.equal(bookmarkTarget(insertedXml.getElementById('destination')!)?.parentNode, insertedXml.getElementById('after'));

  const imported = score('<bookmark id="role-target" element="staff-type"/>' +
    attributes('<staves>2</staves>' + details('<staff-type xml:id="role"><!--retained-->regular<v:payload/></staff-type>')) + note('tone', 2));
  const importedEditor = await createScoreEditor(imported);
  const adjusted = (await importedEditor.apply([editRole('alternate')], 0)).document;
  const adjustedXml = parseMusicXml(adjusted.xml);
  const roleField = bookmarkTarget(adjustedXml.getElementById('role-target')!)!;
  assert.equal(roleField.getAttribute('xml:id'), 'role');
  assert.equal(roleField.getElementsByTagNameNS('urn:vendor', 'payload').length, 1);
  assert.equal(Array.from(roleField.childNodes).find(node => node.nodeType === 8)?.nodeValue, 'retained');
  await assert.rejects(importedEditor.apply([editRole(null)], 1), /Move the MusicXML reference/);
  assert.deepEqual(importedEditor.snapshot(), adjusted);
});

const link = (element: string, position = 1) =>
  `<link xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="https://example.com/annotation" element="${element}" position="${position}"/>`;

test('a standalone link retains its note pitch anchor when an exact role declaration is inserted', async () => {
  const original = score(attributes('<staves>2</staves>') + note('before', 2) + link('pitch') + note('after', 2));
  const editor = await createScoreEditor(original);
  const assertAnchor = (document: ScoreDocument) => {
    const xml = parseMusicXml(document.xml);
    const target = bookmarkTarget(xml.getElementsByTagName('link')[0]!);
    assert.equal(target?.localName, 'pitch');
    assert.equal(target?.parentNode, xml.getElementById('after'));
  };
  assertAnchor(original);
  assertAnchor((await editor.apply([editRole('alternate', { ...lower, offset: '1' })], 0)).document);
  assertAnchor(await editor.undo(1));
  assertAnchor(await editor.redo(2));
});

test('clearing a staff type referenced by a standalone link leaves the batch and its redo history untouched', async () => {
  const original = score(link('staff-type') + attributes('<staves>2</staves>' + details(roleTag('alternate'))) + note('tone', 2));
  const editor = await createScoreEditor(original);
  const later = { ...lower, offset: '1' };
  await editor.apply([editRole('regular', later)], 0);
  const restored = await editor.undo(1);
  assert.equal(editor.canRedo, true);
  await assert.rejects(editor.apply([editRole('regular', { ...lower, staff: 1 }), editRole(null)], 2), /Move the MusicXML reference/);
  assert.deepEqual(editor.snapshot(), restored);
  assert.equal(editor.canUndo, false);
  assert.equal(editor.canRedo, true);
  const xml = parseMusicXml(editor.snapshot().xml);
  assert.equal(bookmarkTarget(xml.getElementsByTagName('link')[0]!), xml.getElementsByTagName('staff-type')[0]!);
});

test('clearing an earlier unlinked staff type keeps a later ordinal link on the same staff', async () => {
  const original = score(link('staff-type', 2) + attributes('<staves>2</staves><staff-details>' +
    roleTag('regular') + '</staff-details>' + details(roleTag('alternate'))) + note('tone', 2));
  const editor = await createScoreEditor(original);
  const xml = parseMusicXml((await editor.apply([editRole(null, { ...lower, staff: 1 })], 0)).document.xml);
  const target = bookmarkTarget(xml.getElementsByTagName('link')[0]!);
  assert.ok(target === xml.getElementsByTagName('staff-type')[0], 'link resolves to the surviving staff-type element');
  assert.equal(target?.textContent, 'alternate');
  assert.equal(editor.staffRoleAt(lower).role, 'alternate');
});
