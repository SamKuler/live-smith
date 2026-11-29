import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser } from '@xmldom/xmldom';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import type { ScoreEdit } from '../../src/score/types.js';
import { annotatedScore } from './support/musicxml.js';

const parsed = (source: string) => new DOMParser().parseFromString(source, 'application/xml');
const element = (source: string, id: string) => parsed(source).getElementById(id)!;
const score = (content: string, attributes = '<divisions>3</divisions>') => importScoreDocument(`<score-partwise version="4.0" xmlns:custom="urn:score-fixture"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes>${attributes}</attributes>${content}</measure></part></score-partwise>`);
const note = (id: string, step: string, duration: number, extra = '', chord = false) => `<note id="${id}">${chord ? '<chord/>' : ''}<pitch><step>${step}</step><octave>4</octave></pitch><duration>${duration}</duration><voice>1</voice>${extra}</note>`;
const times = (xml: string) => inspectScoreDocument(importScoreDocument(xml)).notes.map(value => [value.id, value.at, value.duration, value.voice]);

test('TAB rest input and chord input preserve rhythm and history with distinct strings', async () => {
  const initial = createScoreDocument({ title: 'Guitar', parts: [{ id: 'P1', name: 'Guitar', presetId: 'guitar-tab' }], measures: 1, meter: { beats: 4, beatType: 4 } });
  const original = inspectScoreDocument(initial).notes[0]!, editor = await createScoreEditor(initial);
  await editor.apply([{ type: 'set-tab', noteId: original.id, string: 1, fret: 3 }], 0);
  const result = (await editor.apply([{ type: 'add-chord-note', noteId: original.id, input: { kind: 'tab', string: 2, fret: 3 } }], 1)).document;
  const notes = inspectScoreDocument(result).notes;
  assert.deepEqual(notes.map(note => [note.midiPitch, note.tab, note.at, note.duration]), [
    [67, { string: 1, fret: 3 }, original.at, original.duration], [62, { string: 2, fret: 3 }, original.at, original.duration],
  ]);
  assert.notEqual(notes[0]!.id, notes[1]!.id);
  const before = editor.snapshot();
  await assert.rejects(editor.apply([{ type: 'set-tab', noteId: original.id, string: 2, fret: 5 }], 2), /already occupied/);
  assert.deepEqual(editor.snapshot(), before);
  assert.equal(editor.canUndo, true);
  assert.equal(editor.canRedo, false);
  await assert.rejects(async () => (await editor.apply([{ type: 'add-chord-note', noteId: original.id, input: { kind: 'tab', string: 1, fret: 5 } }], 2)).document, /string/i);
  assert.deepEqual(editor.snapshot(), before);
  await assert.rejects(async () => (await editor.apply([{ type: 'add-chord-note', noteId: original.id, input: { kind: 'tab', string: 7, fret: 0 } }], 2)).document, /tuning/i);
  await assert.rejects(async () => (await editor.apply([{ type: 'add-chord-note', noteId: original.id, input: { kind: 'tab', string: 3, fret: 100 } }], 2)).document, /pitch/i);
  assert.deepEqual(editor.snapshot(), before);
  const undo = await editor.undo(2); assert.equal(inspectScoreDocument(undo).notes.length, 1);
  assert.equal((await editor.redo(3)).xml, result.xml);
});

test('pitched input on TAB creates visible fingering using available strings without changing authored positions', async () => {
  const initial = createScoreDocument({ title: 'Guitar', parts: [{ id: 'P1', name: 'Guitar', presetId: 'guitar-tab' }], measures: 1, meter: { beats: 4, beatType: 4 } });
  const id = inspectScoreDocument(initial).notes[0]!.id, editor = await createScoreEditor(initial);
  const entered = (await editor.apply([{ type: 'set-pitch', noteId: id, pitch: { step: 'G', octave: 4 } }], 0)).document;
  assert.deepEqual(inspectScoreDocument(entered).notes[0]!.tab, { string: 1, fret: 3 });
  const result = (await editor.apply([{ type: 'add-chord-note', noteId: id, input: { kind: 'pitched', pitch: { step: 'D', octave: 4 } } }], 1)).document;
  assert.deepEqual(inspectScoreDocument(result).notes.map(note => [note.midiPitch, note.tab]), [[67, { string: 1, fret: 3 }], [62, { string: 2, fret: 3 }]]);
  const untuned = importScoreDocument(initial.xml.replace(/<staff-details>.*?<\/staff-details>/u, ''));
  await assert.rejects(async () => (await (await createScoreEditor(untuned)).apply([{ type: 'set-pitch', noteId: id, pitch: { step: 'E', octave: 4 } }], 0)).document, /tuning/i);
});

test('inserting a written TAB pitch keeps the requested string and enharmonic spelling', async () => {
  const initial = createScoreDocument({ title: 'Guitar', parts: [{ id: 'P1', name: 'Guitar', presetId: 'guitar-tab' }], measures: 1, meter: { beats: 4, beatType: 4 } });
  const editor = await createScoreEditor(initial);
  const pitch = { step: 'D', alter: -1, octave: 4 } as const;
  const entry: Extract<ScoreEdit, { type: 'insert-event' }> = {
    type: 'insert-event',
    position: { partId: 'P1', measureIndex: 0, offset: '0', voice: '1', staff: 1 },
    duration: { value: 'quarter', dots: 0 },
    content: { kind: 'chord', notes: [{ kind: 'pitched', pitch, string: 4 }] },
  };
  const result = await editor.apply([entry], 0);
  const inserted = inspectScoreDocument(result.document).notes.find(note => note.id === result.selection[0])!;
  assert.deepEqual([inserted.pitch, inserted.midiPitch, inserted.tab], [pitch, 61, { string: 4, fret: 11 }]);

  const conflicting: typeof entry = { ...entry, position: { ...entry.position, voice: '2' }, content: {
    kind: 'chord', notes: [{ kind: 'pitched', pitch: { ...pitch, alter: 0 }, string: 4 }],
  } };
  await assert.rejects(editor.apply([conflicting], 1), /playable, distinct strings/);
  assert.deepEqual(editor.snapshot(), result.document);
});

test('explicit TAB chords derive each tied segment from its effective tuning and transpose', async () => {
  const tuning = (step: string) => `<staff-details><staff-lines>2</staff-lines><staff-tuning line="1"><tuning-step>${step}</tuning-step><tuning-octave>3</tuning-octave></staff-tuning><staff-tuning line="2"><tuning-step>E</tuning-step><tuning-octave>4</tuning-octave></staff-tuning></staff-details>`;
  const initial = score(note('start', 'E', 3, '<tie type="start"/><notations><technical><string>1</string><fret>0</fret></technical><tied type="start"/></notations>') +
    `<attributes>${tuning('A')}<transpose><chromatic>-12</chromatic></transpose></attributes>` +
    note('end', 'E', 3, '<tie type="stop"/><notations><technical><string>1</string><fret>0</fret></technical><tied type="stop"/></notations>').replace('<octave>4</octave>', '<octave>5</octave>'), `<divisions>3</divisions><clef><sign>TAB</sign></clef>${tuning('B')}`);
  const editor = await createScoreEditor(initial);
  const result = (await editor.apply([{ type: 'add-chord-note', noteId: 'start', input: { kind: 'tab', string: 2, fret: 3 } }], 0)).document;
  const added = inspectScoreDocument(result).notes.filter(note => !['start', 'end'].includes(note.id));
  assert.deepEqual(added.map(note => [note.midiPitch, note.pitch?.octave, note.tab, note.duration]), [[62, 4, { string: 2, fret: 3 }, '1'], [62, 5, { string: 2, fret: 5 }, '1']]);
  assert.equal(element(result.xml, added[0]!.id).getElementsByTagName('tie')[0]!.getAttribute('type'), 'start');
  assert.equal(element(result.xml, added[1]!.id).getElementsByTagName('tied')[0]!.getAttribute('type'), 'stop');
});

test('known tuning on an ordinary staff leaves pitched rest and chord input in staff notation', async () => {
  const initial = createScoreDocument({ title: 'Guitar', parts: [{ id: 'P1', name: 'Guitar', presetId: 'guitar-tab' }], measures: 1, meter: { beats: 4, beatType: 4 } });
  initial.xml = initial.xml.replace('<sign>TAB</sign>', '<sign>G</sign>');
  const id = inspectScoreDocument(initial).notes[0]!.id, editor = await createScoreEditor(initial);
  const result = (await editor.apply([{ type: 'set-pitch', noteId: id, pitch: { step: 'C', octave: 4 } }, { type: 'add-chord-note', noteId: id, input: { kind: 'pitched', pitch: { step: 'E', octave: 4 } } }], 0)).document;
  assert.deepEqual(inspectScoreDocument(result).notes.map(note => [note.midiPitch, note.tab]), [[60, undefined], [64, undefined]]);
});

const sustainedTab = (blockEarlierString = false) => {
  const tuning = (low: string) => `<staff-details><staff-lines>3</staff-lines><staff-tuning line="1"><tuning-step>${low}</tuning-step><tuning-octave>3</tuning-octave></staff-tuning><staff-tuning line="2"><tuning-step>B</tuning-step><tuning-octave>3</tuning-octave></staff-tuning><staff-tuning line="3"><tuning-step>E</tuning-step><tuning-octave>4</tuning-octave></staff-tuning></staff-details>`;
  const technical = (string: number) => `<technical><string>${string}</string><fret>0</fret></technical>`;
  const source = (id: string, tie: string) => note(id, 'E', 1, `<tie type="${tie}"/><notations>${technical(1)}<tied type="${tie}"/></notations>`);
  const other = (id: string, step: string, string: number) => note(id, step, 1, `<notations>${technical(string)}</notations>`).replace('<voice>1</voice>', '<voice>2</voice>').replace('<octave>4</octave>', '<octave>3</octave>');
  return score(source('start', 'start') + `<attributes>${tuning('F')}</attributes>` + source('end', 'stop') +
    '<backup><duration>2</duration></backup>' + (blockEarlierString ? other('earlier', 'G', 3) : '<forward><duration>1</duration></forward>') +
    other('later', 'B', 2) + other('adjacent', 'F', 3),
  `<divisions>1</divisions><clef><sign>TAB</sign></clef>${tuning('G')}`);
};

test('automatic TAB chords choose a common free string across the entire tie and use each segment tuning', async () => {
  const initial = sustainedTab(), editor = await createScoreEditor(initial);
  const result = (await editor.apply([{ type: 'add-chord-note', noteId: 'start', input: { kind: 'pitched', pitch: { step: 'G', octave: 4 } } }], 0)).document;
  const oldIds = new Set(inspectScoreDocument(initial).notes.map(note => note.id));
  const notes = inspectScoreDocument(result).notes;
  assert.deepEqual(notes.filter(note => !oldIds.has(note.id)).map(note => [note.at, note.midiPitch, note.tab]), [
    ['0', 67, { string: 3, fret: 12 }], ['1', 67, { string: 3, fret: 14 }],
  ]);
  assert.deepEqual(notes.filter(note => oldIds.has(note.id)), inspectScoreDocument(initial).notes);
  assert.equal((await editor.undo(1)).xml, initial.xml); assert.equal((await editor.redo(2)).xml, result.xml);
});

test('TAB fingering checks later tied segments and preserves adjacent notes and history', async () => {
  const initial = sustainedTab(true), editor = await createScoreEditor(initial);
  const fingering = (string: number, fret: number): ScoreEdit => ({ type: 'set-tab', noteId: 'start', string, fret });
  await assert.rejects(editor.apply([fingering(2, 8)], 0), /already occupied/);
  assert.deepEqual(editor.snapshot(), initial);
  assert.equal(editor.canUndo, false);

  const { document } = await editor.apply([fingering(1, 3)], 0);
  const after = inspectScoreDocument(document).notes;
  assert.deepEqual(after.filter(note => note.id === 'start' || note.id === 'end').map(note =>
    [note.id, note.at, note.duration, note.midiPitch, note.tab]), [
    ['start', '0', '1', 67, { string: 1, fret: 3 }], ['end', '1', '1', 67, { string: 1, fret: 3 }],
  ]);
  assert.equal((await editor.undo(1)).xml, initial.xml);
  await assert.rejects(editor.apply([fingering(2, 8)], 2), /already occupied/);
  assert.equal(editor.canRedo, true);
  assert.equal((await editor.redo(2)).xml, document.xml);

  const adjacent = sustainedTab(), adjacentEditor = await createScoreEditor(adjacent);
  const moved = (await adjacentEditor.apply([{ type: 'set-tab', noteId: 'end', string: 3, fret: 14 }], 0)).document;
  const movedNotes = inspectScoreDocument(moved).notes;
  assert.deepEqual(movedNotes.map(note => [note.id, note.at, note.duration, note.midiPitch, note.tab]), [
    ['start', '0', '1', 67, { string: 3, fret: 12 }], ['end', '1', '1', 67, { string: 3, fret: 14 }],
    ['later', '1', '1', 59, { string: 2, fret: 0 }], ['adjacent', '2', '1', 53, { string: 3, fret: 0 }],
  ]);
  assert.equal((await adjacentEditor.undo(1)).xml, adjacent.xml);
  assert.deepEqual(inspectScoreDocument(await adjacentEditor.redo(2)).notes, movedNotes);
});

test('TAB fingering checks sustained voices on the same staff and part', async () => {
  const tab = (string: number) => `<notations><technical><string>${string}</string><fret>0</fret></technical></notations>`;
  const attributes = '<divisions>1</divisions><staves>2</staves><staff-details number="1"><staff-lines>3</staff-lines><staff-tuning line="1"><tuning-step>G</tuning-step><tuning-octave>3</tuning-octave></staff-tuning><staff-tuning line="2"><tuning-step>B</tuning-step><tuning-octave>3</tuning-octave></staff-tuning><staff-tuning line="3"><tuning-step>E</tuning-step><tuning-octave>4</tuning-octave></staff-tuning></staff-details>';
  const leaf = score('<forward><duration>1</duration></forward>' + note('target', 'E', 1, tab(1)) +
    '<backup><duration>2</duration></backup>' + note('overlap', 'B', 2, tab(2)).replace('<voice>1</voice>', '<voice>2</voice>').replace('<octave>4</octave>', '<octave>3</octave>') +
    '<backup><duration>2</duration></backup>' + note('other-staff', 'G', 2, '<staff>2</staff>' + tab(3)), attributes);
  const initial = importScoreDocument(leaf.xml.replace('</part-list>', '<score-part id="P2"><part-name>Other guitar</part-name></score-part></part-list>')
    .replace('</score-partwise>', `<part id="P2"><measure number="1"><attributes>${attributes}</attributes>${note('other-part', 'G', 2, tab(3))}</measure></part></score-partwise>`));
  const editor = await createScoreEditor(initial);
  const fingering = (string: number, fret: number): ScoreEdit => ({ type: 'set-tab', noteId: 'target', string, fret });
  await assert.rejects(editor.apply([fingering(2, 3)], 0), /already occupied/);
  assert.deepEqual(editor.snapshot(), initial);

  const { document } = await editor.apply([fingering(3, 14)], 0);
  const notes = inspectScoreDocument(document).notes;
  assert.deepEqual(notes.find(note => note.id === 'target')?.tab, { string: 3, fret: 14 });
  assert.deepEqual(notes.filter(note => note.id !== 'target'), inspectScoreDocument(initial).notes.filter(note => note.id !== 'target'));
});

test('TAB fingering checks string use within a grace chord', async () => {
  const initial = createScoreDocument({ title: 'Grace TAB', parts: [{ id: 'P1', name: 'Guitar', presetId: 'guitar-tab' }], measures: 1, meter: { beats: 4, beatType: 4 } });
  const xml = parsed(initial.xml), measure = xml.getElementsByTagName('measure').item(0)!;
  const tab = (string: number) => `<notations><technical><string>${string}</string><fret>0</fret></technical></notations>`;
  const grace = (id: string, step: string, octave: number, string: number, chord = false) =>
    `<note id="${id}"><grace/>${chord ? '<chord/>' : ''}<pitch><step>${step}</step><octave>${octave}</octave></pitch><voice>1</voice>${tab(string)}</note>`;
  const input = parsed(`<measure>${grace('grace', 'E', 4, 1)}${grace('member', 'B', 3, 2, true)}${grace('independent', 'G', 3, 3)}${note('regular', 'G', 1, tab(3))}</measure>`);
  measure.removeChild(measure.getElementsByTagName('note').item(0)!);
  for (const value of Array.from(input.getElementsByTagName('note'))) measure.appendChild(xml.importNode(value, true));
  const editor = await createScoreEditor(importScoreDocument(xml.toString()));
  const fingering = (string: number, fret: number): ScoreEdit => ({ type: 'set-tab', noteId: 'grace', string, fret });
  await assert.rejects(editor.apply([fingering(2, 5)], 0), /already occupied/);
  const { document } = await editor.apply([fingering(3, 9)], 0);
  assert.deepEqual(inspectScoreDocument(document).notes.find(note => note.id === 'grace')?.tab, { string: 3, fret: 9 });
});

test('existing TAB string overlap permits fret edits and a no-op retains redo history', async () => {
  const initial = createScoreDocument({ title: 'Imported TAB', parts: [{ id: 'P1', name: 'Guitar', presetId: 'guitar-tab' }], measures: 1, meter: { beats: 4, beatType: 4 } });
  const technical = (fret: number) => `<notations><technical><string>1</string><fret>${fret}</fret></technical></notations>`;
  const xml = parsed(initial.xml), measure = xml.getElementsByTagName('measure').item(0)!;
  const input = parsed(`<measure>${note('first', 'E', 1, technical(0))}${note('second', 'G', 1, technical(3), true)}</measure>`);
  measure.removeChild(measure.getElementsByTagName('note').item(0)!);
  for (const value of Array.from(input.getElementsByTagName('note'))) measure.appendChild(xml.importNode(value, true));
  const editor = await createScoreEditor(importScoreDocument(xml.toString()));
  const fingering = (fret: number): ScoreEdit => ({ type: 'set-tab', noteId: 'first', string: 1, fret });
  const { document } = await editor.apply([fingering(1)], 0);
  assert.deepEqual(inspectScoreDocument(document).notes.map(note => [note.id, note.midiPitch, note.tab]), [
    ['first', 65, { string: 1, fret: 1 }], ['second', 67, { string: 1, fret: 3 }],
  ]);
  const undone = await editor.undo(1);
  assert.deepEqual((await editor.apply([fingering(0)], 2)).document, undone);
  assert.equal(editor.canRedo, true);
});

test('chord input keeps a written flat and validates the requested string throughout a tie', async () => {
  const initial = sustainedTab(), editor = await createScoreEditor(initial);
  const pitch = { step: 'D', alter: -1, octave: 4 } as const;
  const chord = (string: number) => ({
    type: 'add-chord-note' as const, noteId: 'start', input: { kind: 'pitched' as const, pitch, string },
  });
  await assert.rejects(editor.apply([chord(2)], 0), /already occupied/);
  await assert.rejects(editor.apply([chord(4)], 0), /tuning/);
  assert.deepEqual(editor.snapshot(), initial);

  const { document } = await editor.apply([chord(3)], 0);
  const oldIds = new Set(inspectScoreDocument(initial).notes.map(note => note.id));
  const added = inspectScoreDocument(document).notes.filter(note => !oldIds.has(note.id));
  assert.deepEqual(added.map(note => [note.pitch, note.midiPitch, note.tab]), [
    [pitch, 61, { string: 3, fret: 6 }], [pitch, 61, { string: 3, fret: 8 }],
  ]);
});

test('automatic TAB chords reject atomically when each segment is playable but no string spans the tie', async () => {
  const initial = sustainedTab(true), editor = await createScoreEditor(initial);
  await assert.rejects(async () => (await editor.apply([
    { type: 'set-lyric', noteId: 'start', verse: '1', text: 'discarded' },
    { type: 'add-chord-note', noteId: 'start', input: { kind: 'pitched', pitch: { step: 'G', octave: 4 } } },
  ], 0)).document, /available string/i);
  assert.deepEqual(editor.snapshot(), initial); assert.equal(editor.canUndo, false); assert.equal(editor.canRedo, false);
});

test('new score rests become pitches with the same identity, rhythm and revision history', async () => {
  const initial = createScoreDocument({ title: 'Piano', parts: [{ id: 'P1', name: 'Piano', presetId: 'treble-staff' }], measures: 2, meter: { beats: 6, beatType: 8 } });
  const original = inspectScoreDocument(initial).notes;
  const editor = await createScoreEditor(initial);
  await editor.apply([{ type: 'set-pitch', noteId: original[0]!.id, pitch: { step: 'C', octave: 4 } }], 0);
  const changed = inspectScoreDocument(editor.snapshot()).notes;
  assert.deepEqual(changed.map(({ id, at, duration, voice, staff }) => ({ id, at, duration, voice, staff })), original.map(({ id, at, duration, voice, staff }) => ({ id, at, duration, voice, staff })));
  assert.equal(changed[0]!.kind, 'pitched');
  assert.equal(changed[1]!.kind, 'rest');
  assert.equal(element(editor.snapshot().xml, original[0]!.id).getElementsByTagName('rest').length, 0);
  await editor.undo(1);
  assert.equal(editor.snapshot().xml, initial.xml);
});

test('rest pitch conversion keeps rest-valid marks and unrelated metadata', async () => {
  const initial = score('<note id="rest" dynamics="72"><rest><display-step>B</display-step><display-octave>4</display-octave></rest><duration>3</duration><voice>2</voice><type>quarter</type><staff>2</staff><notations><fermata type="upright"/></notations><custom:keep>retained</custom:keep></note>');
  const editor = await createScoreEditor(initial);
  await editor.apply([{ type: 'set-pitch', noteId: 'rest', pitch: { step: 'F', alter: 1, octave: 5 } }], 0);
  const changed = element(editor.snapshot().xml, 'rest');
  assert.equal(changed.getAttribute('dynamics'), '72');
  assert.equal(changed.getElementsByTagName('fermata').length, 1);
  assert.equal(changed.getElementsByTagNameNS('urn:score-fixture', 'keep')[0]!.textContent, 'retained');
  assert.deepEqual(inspectScoreDocument(editor.snapshot()).notes[0]!.pitch, { step: 'F', alter: 1, octave: 5 });
});

test('adding chord notes keeps the source annotations and creates unique stable note identities', async () => {
  const editor = await createScoreEditor(importScoreDocument(annotatedScore));
  const source = element(editor.snapshot().xml, 'melody').toString();
  await editor.apply([{ type: 'add-chord-note', noteId: 'melody', input: { kind: 'pitched', pitch: { step: 'B', octave: 4 } } }, { type: 'set-lyric', noteId: 'melody', verse: '2', text: 'second' }, { type: 'add-chord-note', noteId: 'chord', input: { kind: 'pitched', pitch: { step: 'D', octave: 5 } } }], 0);
  const snapshot = editor.snapshot(), notes = inspectScoreDocument(snapshot).notes;
  const added = notes.filter(value => !['melody', 'chord', 'next', 'bass', 'rest'].includes(value.id));
  assert.equal(added.length, 2);
  assert.equal(new Set(notes.map(value => value.id)).size, notes.length);
  assert.ok(added.every(value => value.chord && value.at === '0' && value.duration === '1/3' && value.voice === '1'));
  for (const value of added) {
    const changed = element(snapshot.xml, value.id);
    assert.equal(changed.getElementsByTagName('lyric').length, 0);
    assert.ok(value.tab);
    assert.equal(changed.getElementsByTagName('fingering').length, 0);
    assert.equal(changed.getElementsByTagName('slur').length, 0);
    assert.equal(changed.getElementsByTagNameNS('urn:score-fixture', 'keep').length, 0);
    assert.equal(changed.getElementsByTagName('actual-notes')[0]!.textContent, '3');
  }
  const original = element(snapshot.xml, 'melody');
  original.removeChild(original.getElementsByTagName('lyric')[1]!);
  assert.equal(original.toString(), source);
  assert.deepEqual(inspectScoreDocument(importScoreDocument(snapshot.xml)).notes, notes);
});

const tied = () => importScoreDocument(`<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions></attributes>${note('start', 'C', 4, '<tie type="start"/><type>whole</type><notations><tied id="tie-mark-start" type="start" number="2"/><fermata/></notations>')}</measure><measure number="2">${note('end', 'C', 4, '<tie type="stop"/><type>whole</type><notations><tied id="tie-mark-end" type="stop" number="2"/></notations>')}</measure></part></score-partwise>`);

test('new chord pitches propagate through ties and later pitch edits follow the new sustained sound', async () => {
  const editor = await createScoreEditor(tied());
  await editor.apply([{ type: 'add-chord-note', noteId: 'end', input: { kind: 'pitched', pitch: { step: 'E', octave: 4 } } }], 0);
  const added = inspectScoreDocument(editor.snapshot()).notes.filter(value => !['start', 'end'].includes(value.id));
  assert.equal(added.length, 2);
  assert.deepEqual(added.map(value => [value.at, value.duration, value.midiPitch]).sort(), [['0', '4', 64], ['4', '4', 64]]);
  for (const value of added) {
    const changed = element(editor.snapshot().xml, value.id);
    assert.equal(changed.getElementsByTagName('tie').length, 1);
    assert.equal(changed.getElementsByTagName('tied')[0]!.getAttribute('number'), '2');
    const span = inspectScoreDocument(editor.snapshot()).annotations.find(mark => mark.kind === 'tie' && mark.endpoints.some(endpoint => endpoint.noteId === value.id));
    assert.ok(span?.kind === 'tie');
    assert.deepEqual(new Set(span.endpoints.map(endpoint => endpoint.noteId)),new Set(added.map(note => note.id)));
    assert.ok(span.endpoints.every(endpoint => !['tie-mark-start','tie-mark-end'].includes(endpoint.id)));
    assert.equal(changed.getElementsByTagName('fermata').length, 0);
  }
  await editor.apply([{ type: 'set-pitch', noteId: added[0]!.id, pitch: { step: 'F', octave: 4 } }], 1);
  assert.deepEqual(inspectScoreDocument(editor.snapshot()).notes.map(value => value.midiPitch), [60, 65, 60, 65]);
});

test('duplicate sounding chord pitches reject atomic batches even with a different written spelling', async () => {
  const initial = score(note('source', 'C', 3, '<type>quarter</type>'));
  const editor = await createScoreEditor(initial);
  await assert.rejects(async () => (await editor.apply([{ type: 'add-chord-note', noteId: 'source', input: { kind: 'pitched', pitch: { step: 'E', octave: 4 } } }, { type: 'add-chord-note', noteId: 'source', input: { kind: 'pitched', pitch: { step: 'F', alter: -1, octave: 4 } } }], 0)).document, /pitch|unison|duplicate/i);
  assert.deepEqual(editor.snapshot(), initial);
  assert.equal(editor.canUndo, false);
});

test('duplicate sounding pitch comparison keeps decimal alterations and staff transpositions exact', async () => {
  const member = '<note id="member"><chord/><pitch><step>C</step><alter>0.3</alter><octave>4</octave></pitch><duration>3</duration><voice>1</voice><staff>2</staff></note>';
  const initial = score(note('root', 'C', 3) + member, '<divisions>3</divisions><transpose number="1"><chromatic>0.2</chromatic></transpose>');
  const editor = await createScoreEditor(initial);
  await assert.rejects(async () => (await editor.apply([{ type: 'add-chord-note', noteId: 'root', input: { kind: 'pitched', pitch: { step: 'C', alter: 0.1, octave: 4 } } }], 0)).document, /pitch/i);
  assert.deepEqual(editor.snapshot(), initial);
});

for (const rootDuration of [3, 6]) {
  test(`deleting a chord root of duration ${rootDuration} preserves every subsequent onset and voice`, async () => {
    const initial = score(note('root', 'C', rootDuration) + note('member', 'E', 3, '<notations><articulations><accent/></articulations></notations>', true) + note('following', 'G', 3) + `<forward><duration>3</duration><voice>1</voice></forward><backup><duration>${rootDuration + 6}</duration></backup><note id="bass"><pitch><step>C</step><octave>3</octave></pitch><duration>12</duration><voice>2</voice></note>`);
    const editor = await createScoreEditor(initial);
    await editor.apply([{ type: 'delete-note', noteId: 'root' }], 0);
    assert.deepEqual(times(editor.snapshot().xml), times(initial.xml).filter(value => value[0] !== 'root'));
    assert.equal(inspectScoreDocument(editor.snapshot()).notes.find(value => value.id === 'member')!.chord, false);
    assert.equal(element(editor.snapshot().xml, 'member').getElementsByTagName('accent').length, 1);
    await editor.undo(1);
    assert.equal(editor.snapshot().xml, initial.xml);
    await editor.redo(2);
    assert.deepEqual(times(editor.snapshot().xml), times(initial.xml).filter(value => value[0] !== 'root'));
  });
}

test('deleting a chord member keeps its root and other annotations unchanged', async () => {
  const initial = importScoreDocument(annotatedScore), editor = await createScoreEditor(initial);
  const root = element(initial.xml, 'melody').toString();
  await editor.apply([{ type: 'delete-note', noteId: 'chord' }], 0);
  assert.deepEqual(times(editor.snapshot().xml), times(initial.xml).filter(value => value[0] !== 'chord'));
  assert.equal(element(editor.snapshot().xml, 'melody').toString(), root);
});

test('deleting the final sustained sound replaces all tie segments by rests with their original identity', async () => {
  const initial = tied(), editor = await createScoreEditor(initial);
  await editor.apply([{ type: 'delete-note', noteId: 'end' }], 0);
  const snapshot = editor.snapshot();
  assert.deepEqual(times(snapshot.xml), times(initial.xml));
  assert.ok(inspectScoreDocument(snapshot).notes.every(value => value.kind === 'rest'));
  const document = parsed(snapshot.xml);
  assert.equal(document.getElementsByTagName('tie').length + document.getElementsByTagName('tied').length, 0);
  assert.equal(document.getElementsByTagName('fermata').length, 1);
  await editor.apply([{ type: 'delete-note', noteId: 'end' }], 1);
  assert.deepEqual(editor.snapshot(), snapshot);
  await editor.undo(1);
  assert.equal(editor.snapshot().xml, initial.xml);
});

test('deleting a newly added sustained chord sound removes its complete chain', async () => {
  const editor = await createScoreEditor(tied());
  await editor.apply([{ type: 'add-chord-note', noteId: 'start', input: { kind: 'pitched', pitch: { step: 'E', octave: 4 } } }], 0);
  const added = inspectScoreDocument(editor.snapshot()).notes.find(value => value.id !== 'start' && value.id !== 'end')!;
  await editor.apply([{ type: 'delete-note', noteId: added.id }], 1);
  assert.deepEqual(inspectScoreDocument(editor.snapshot()).notes.map(value => value.id), ['start', 'end']);
  assert.deepEqual(inspectScoreDocument(editor.snapshot()).notes.map(value => value.midiPitch), [60, 60]);
});

test('failed note input batches and stale revisions leave XML and undo state untouched', async () => {
  const initial = score('<note id="rest"><rest/><duration>3</duration><voice>1</voice></note>'), editor = await createScoreEditor(initial);
  await assert.rejects(async () => (await editor.apply([{ type: 'set-pitch', noteId: 'rest', pitch: { step: 'C', octave: 4 } }, { type: 'add-chord-note', noteId: 'rest', input: { kind: 'pitched', pitch: { step: 'E', octave: 4 } } }, { type: 'delete-note', noteId: 'missing' }], 0)).document, /note/i);
  assert.deepEqual(editor.snapshot(), initial);
  assert.equal(editor.canUndo, false);
  await assert.rejects(async () => (await editor.apply([{ type: 'delete-note', noteId: 'rest' }], 1)).document, /revision/i);
  assert.deepEqual(editor.snapshot(), initial);
});

test('unpitched percussion stays outside pitched note input', async () => {
  const initial = score('<note id="drum"><unpitched><display-step>C</display-step><display-octave>4</display-octave></unpitched><duration>3</duration><voice>1</voice></note>'), editor = await createScoreEditor(initial);
  await assert.rejects(async () => (await editor.apply([{ type: 'set-pitch', noteId: 'drum', pitch: { step: 'C', octave: 4 } }], 0)).document, /unpitched|percussion/i);
  await assert.rejects(async () => (await editor.apply([{ type: 'add-chord-note', noteId: 'drum', input: { kind: 'pitched', pitch: { step: 'E', octave: 4 } } }], 0)).document, /pitched|percussion/i);
  assert.deepEqual(editor.snapshot(), initial);
});

test('chord insertion and root promotion retain exact onsets across effective divisions changes', async () => {
  const initial = score(note('root', 'C', 6) + '<attributes><divisions>6</divisions></attributes>' + note('member', 'E', 3, '', true) + note('following', 'G', 6));
  const editor = await createScoreEditor(initial);
  await editor.apply([{ type: 'add-chord-note', noteId: 'root', input: { kind: 'pitched', pitch: { step: 'B', octave: 4 } } }], 0);
  const added = inspectScoreDocument(editor.snapshot()).notes.find(value => !['root', 'member', 'following'].includes(value.id))!;
  assert.equal(added.duration, '2');
  assert.equal(element(editor.snapshot().xml, added.id).getElementsByTagName('duration')[0]!.textContent, '6');
  const before = times(editor.snapshot().xml);
  await editor.apply([{ type: 'delete-note', noteId: 'root' }], 1);
  assert.deepEqual(times(editor.snapshot().xml).sort(), before.filter(value => value[0] !== 'root').sort());
  const shortened = await createScoreEditor(initial);
  await shortened.apply([{ type: 'delete-note', noteId: 'root' }], 0);
  assert.deepEqual(times(shortened.snapshot().xml), times(initial.xml).filter(value => value[0] !== 'root'));
  assert.equal(parsed(shortened.snapshot().xml).getElementsByTagName('forward')[0]!.getElementsByTagName('duration')[0]!.textContent, '9');
});

test('rhythmic operations reject unrepresentable exact movement atomically', async () => {
  const initial = score(note('root', 'C', 1) + '<attributes><divisions>2</divisions></attributes>' + note('member', 'E', 0.5, '', true) + note('following', 'G', 2));
  const editor = await createScoreEditor(initial);
  await assert.rejects(async () => (await editor.apply([{ type: 'delete-note', noteId: 'root' }], 0)).document, /divisions|rhythm/i);
  assert.deepEqual(editor.snapshot(), initial);
});

test('deleting a root promotes the longest remaining chord member and keeps all musical timing', async () => {
  const initial = score(note('root', 'C', 9) + note('short', 'E', 3, '', true) + note('long', 'G', 6, '<notations><articulations><accent/></articulations></notations>', true) + note('following', 'B', 3));
  const editor = await createScoreEditor(initial);
  await editor.apply([{ type: 'delete-note', noteId: 'root' }], 0);
  const notes = inspectScoreDocument(editor.snapshot()).notes;
  assert.deepEqual(notes.map(value => [value.id, value.at, value.duration, value.chord]), [['long', '0', '2', false], ['short', '0', '1', true], ['following', '3', '1', false]]);
  assert.equal(element(editor.snapshot().xml, 'long').getElementsByTagName('accent').length, 1);
  assert.equal(parsed(editor.snapshot().xml).getElementsByTagName('forward')[0]!.getElementsByTagName('duration')[0]!.textContent, '3');
  await editor.undo(1);
  assert.equal(editor.snapshot().xml, initial.xml);
});

test('promoting a longer member across divisions changes preserves its rhythmic value and following cursor', async () => {
  const initial = score(note('root', 'C', 12) + note('short', 'E', 3, '', true) + '<attributes><divisions>6</divisions></attributes>' + note('long', 'G', 12, '', true) + note('following', 'B', 6));
  const editor = await createScoreEditor(initial);
  await editor.apply([{ type: 'delete-note', noteId: 'root' }], 0);
  assert.deepEqual(times(editor.snapshot().xml).sort(), times(initial.xml).filter(value => value[0] !== 'root').sort());
  assert.equal(element(editor.snapshot().xml, 'long').getElementsByTagName('duration')[0]!.textContent, '6');
  assert.equal(parsed(editor.snapshot().xml).getElementsByTagName('forward')[0]!.getElementsByTagName('duration')[0]!.textContent, '12');
});

test('promoting a successor preserves the following measure onset when it was the only chord event', async () => {
  const initial = score(note('root', 'C', 9) + note('member', 'E', 3, '', true)).xml.replace('</measure></part>', `</measure><measure number="2">${note('following', 'G', 3)}</measure></part>`);
  const editor = await createScoreEditor(importScoreDocument(initial));
  await editor.apply([{ type: 'delete-note', noteId: 'root' }], 0);
  assert.deepEqual(times(editor.snapshot().xml), times(initial).filter(value => value[0] !== 'root'));
  assert.deepEqual(inspectScoreDocument(editor.snapshot()).parts[0]!.measures.map(value => [value.at, value.duration]), [['0', '3'], ['3', '1']]);
});

test('new chord notes copy instrument references and rhythm while dropping copied XML identities', async () => {
  const initial = score(note('root', 'C', 3, '<instrument id="piano-instrument"/><type id="written-type">quarter</type><dot/><staff>2</staff><custom:metadata id="ls-note-1"/>'));
  const editor = await createScoreEditor(initial);
  await editor.apply([{ type: 'add-chord-note', noteId: 'root', input: { kind: 'pitched', pitch: { step: 'E', octave: 4 } } }], 0);
  const added = inspectScoreDocument(editor.snapshot()).notes.find(value => value.id !== 'root')!;
  assert.notEqual(added.id, 'ls-note-1');
  assert.equal(added.staff, 2);
  const changed = element(editor.snapshot().xml, added.id);
  assert.equal(changed.getElementsByTagName('instrument')[0]!.getAttribute('id'), 'piano-instrument');
  assert.equal(changed.getElementsByTagName('type')[0]!.getAttribute('id'), null);
  assert.equal(changed.getElementsByTagName('dot').length, 1);
  assert.equal(element(editor.snapshot().xml, 'written-type').textContent, 'quarter');
});

test('deleting the last note retains rest-valid notation, voice and foreign metadata', async () => {
  const initial = score(note('root', 'C', 3, '<type>quarter</type><accidental>natural</accidental><stem>up</stem><notehead>diamond</notehead><staff>2</staff><notations><fermata/><tuplet type="start"/><technical><string>2</string><fret>1</fret></technical><articulations><breath-mark/></articulations></notations><lyric><text>word</text></lyric><custom:keep>metadata</custom:keep>'));
  const editor = await createScoreEditor(initial);
  await editor.apply([{ type: 'delete-note', noteId: 'root' }], 0);
  const changed = element(editor.snapshot().xml, 'root');
  assert.equal(changed.getElementsByTagName('rest').length, 1);
  for (const name of ['pitch', 'technical', 'accidental', 'stem', 'notehead', 'lyric']) assert.equal(changed.getElementsByTagName(name).length, 0);
  for (const name of ['fermata', 'tuplet', 'breath-mark']) assert.equal(changed.getElementsByTagName(name).length, 1);
  assert.equal(changed.getElementsByTagNameNS('urn:score-fixture', 'keep')[0]!.textContent, 'metadata');
  assert.deepEqual(times(editor.snapshot().xml), times(initial.xml));
  assert.equal(inspectScoreDocument(editor.snapshot()).notes[0]!.staff, 2);
});

test('one selected-note deletion batch tolerates targets already removed by its complete tie chain', async () => {
  const editor = await createScoreEditor(tied());
  await editor.apply([{ type: 'add-chord-note', noteId: 'start', input: { kind: 'pitched', pitch: { step: 'E', octave: 4 } } }], 0);
  const selected = inspectScoreDocument(editor.snapshot()).notes.filter(value => !['start', 'end'].includes(value.id));
  const before = editor.snapshot();
  await editor.apply(selected.map(value => ({ type: 'delete-note' as const, noteId: value.id })), 1);
  assert.deepEqual(inspectScoreDocument(editor.snapshot()).notes.map(value => value.id), ['start', 'end']);
  await editor.undo(2);
  assert.equal(editor.snapshot().xml, before.xml);
  const restored = editor.snapshot();
  await assert.rejects(async () => (await editor.apply([...selected.map(value => ({ type: 'delete-note' as const, noteId: value.id })), { type: 'delete-note', noteId: 'initially-missing' }], 3)).document, /note/i);
  assert.deepEqual(editor.snapshot(), restored);
});

test('an existing rest can be repitched and deleted again inside one batch', async () => {
  const initial = score(note('source', 'C', 3)), editor = await createScoreEditor(initial);
  await editor.apply([{ type: 'delete-note', noteId: 'source' }, { type: 'set-pitch', noteId: 'source', pitch: { step: 'E', octave: 4 } }, { type: 'delete-note', noteId: 'source' }], 0);
  assert.equal(inspectScoreDocument(editor.snapshot()).notes[0]!.kind, 'rest');
});

test('unpitched deletion handles independent sounds and rejects unresolved percussion ties atomically', async () => {
  const source = '<note id="drum"><unpitched><display-step>C</display-step><display-octave>4</display-octave></unpitched><duration>3</duration><voice>1</voice></note>';
  const independent = await createScoreEditor(score(source));
  await independent.apply([{ type: 'delete-note', noteId: 'drum' }], 0);
  assert.equal(inspectScoreDocument(independent.snapshot()).notes[0]!.kind, 'rest');
  for (const tie of ['<tie type="start"/>', '<notations><tied type="start"/></notations>']) {
    const initial = score(source.replace('</note>', `${tie}</note>`)), editor = await createScoreEditor(initial);
    await assert.rejects(async () => (await editor.apply([{ type: 'delete-note', noteId: 'drum' }], 0)).document, /percussion|unpitched|tie/i);
    assert.deepEqual(editor.snapshot(), initial);
  }
});

test('new note identities survive stale selected-note deletes after tied sounds are removed in the same batch', async () => {
  const initial = importScoreDocument(tied().xml.replace('id="start"', 'id="ls-note-1"').replace('id="end"', 'id="ls-note-2"'));
  const editor = await createScoreEditor(initial);
  await editor.apply([{ type: 'add-chord-note', noteId: 'ls-note-1', input: { kind: 'pitched', pitch: { step: 'E', octave: 4 } } }], 0);
  const anchors = inspectScoreDocument(editor.snapshot()).notes.filter(value => !['ls-note-1', 'ls-note-2'].includes(value.id));
  const before = editor.snapshot();
  await editor.apply([{ type: 'delete-note', noteId: 'ls-note-1' }, { type: 'add-chord-note', noteId: anchors[0]!.id, input: { kind: 'pitched', pitch: { step: 'G', octave: 4 } } }, { type: 'delete-note', noteId: 'ls-note-2' }], 1);
  const notes = inspectScoreDocument(editor.snapshot()).notes;
  assert.equal(notes.length, 4);
  assert.deepEqual(notes.map(value => value.midiPitch), [64, 67, 64, 67]);
  assert.ok(notes.every(value => !['ls-note-1', 'ls-note-2'].includes(value.id)));
  assert.equal(new Set(notes.map(value => value.id)).size, 4);
  await editor.undo(2);
  assert.equal(editor.snapshot().xml, before.xml);
});

test('adding a grace chord pitch distinguishes adjacent grace events sharing the same rational onset', async () => {
  const grace = (id: string, step: string) => `<note id="${id}"><grace slash="yes"/><pitch><step>${step}</step><octave>4</octave></pitch><voice>1</voice><type>eighth</type></note>`;
  const initial = score(grace('first', 'C') + grace('second', 'D') + note('following', 'E', 3));
  const editor = await createScoreEditor(initial);
  await editor.apply([{ type: 'add-chord-note', noteId: 'second', input: { kind: 'pitched', pitch: { step: 'C', octave: 4 } } }], 0);
  const notes = inspectScoreDocument(editor.snapshot()).notes;
  assert.deepEqual(notes.map(value => [value.midiPitch, value.at, value.duration, value.chord]), [[60, '0', '0', false], [62, '0', '0', false], [60, '0', '0', true], [64, '0', '1', false]]);
  const snapshot = editor.snapshot();
  await assert.rejects(async () => (await editor.apply([{ type: 'add-chord-note', noteId: 'second', input: { kind: 'pitched', pitch: { step: 'C', octave: 4 } } }], 1)).document, /pitch/i);
  assert.deepEqual(editor.snapshot(), snapshot);
});

test('root promotion preserves event beam and tuplet boundaries with their XML identities and target annotations', async () => {
  const first = note('root', 'C', 1, '<type>eighth</type><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification><beam id="beam-start" number="1">begin</beam><notations id="rhythm-container" print-object="no"><tuplet id="tuplet-start" number="1" type="start" bracket="yes"/><technical><fingering>1</fingering></technical></notations><lyric><text>source</text></lyric>');
  const member = note('member', 'E', 1, '<type>eighth</type><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification><notations><articulations><accent/></articulations></notations><lyric><text>member</text></lyric>', true);
  const end = note('end', 'G', 1, '<type>eighth</type><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification><beam number="1">end</beam><notations><tuplet number="1" type="stop"/></notations>');
  const initial = score(first + member + end), editor = await createScoreEditor(initial);
  await editor.apply([{ type: 'delete-note', noteId: 'root' }], 0);
  const changed = element(editor.snapshot().xml, 'member');
  assert.equal(changed.getElementsByTagName('beam')[0]!.textContent, 'begin');
  assert.equal(changed.getElementsByTagName('beam')[0]!.getAttribute('id'), 'beam-start');
  assert.equal(changed.getElementsByTagName('tuplet')[0]!.getAttribute('id'), 'tuplet-start');
  assert.equal(changed.getElementsByTagName('tuplet')[0]!.getAttribute('bracket'), 'yes');
  assert.equal(element(editor.snapshot().xml, 'rhythm-container').getAttribute('print-object'), 'no');
  assert.equal(changed.getElementsByTagName('accent').length, 1);
  assert.equal(changed.getElementsByTagName('fingering').length, 0);
  assert.equal(changed.getElementsByTagName('lyric')[0]!.textContent, 'member');
  const document = parsed(editor.snapshot().xml);
  assert.deepEqual(Array.from(document.getElementsByTagName('beam')).map(value => value.textContent), ['begin', 'end']);
  assert.deepEqual(Array.from(document.getElementsByTagName('tuplet')).map(value => value.getAttribute('type')), ['start', 'stop']);
  assert.deepEqual(times(editor.snapshot().xml), times(initial.xml).filter(value => value[0] !== 'root'));
  assert.deepEqual(inspectScoreDocument(importScoreDocument(editor.snapshot().xml)).notes, inspectScoreDocument(editor.snapshot()).notes);
  await editor.undo(1);
  assert.equal(editor.snapshot().xml, initial.xml);
});

test('root promotion retains every source and successor editorial tuplet layer independently', async () => {
  const first = '<notations id="layer-a" print-object="yes"><footnote xml:lang="en">first edition</footnote><level reference="yes">source A</level><tuplet id="tuplet-a" number="1" type="start" bracket="yes"/><technical><fingering>1</fingering></technical></notations>';
  const second = '<notations id="layer-b" print-object="no"><footnote xml:lang="fr">second edition</footnote><level reference="no">source B</level><tuplet id="tuplet-b" number="1" type="start" bracket="no"/></notations>';
  const target = '<notations id="target-layer"><footnote>target edition</footnote><level>edition C</level><tuplet id="old-tuplet" number="1" type="start" bracket="yes" show-number="both"/><articulations><accent/></articulations></notations>';
  const initial = score(note('root', 'C', 1, first + second) + note('member', 'E', 1, target, true) + note('end', 'G', 1, '<notations><tuplet number="1" type="stop"/></notations>'));
  const editor = await createScoreEditor(initial);
  await editor.apply([{ type: 'delete-note', noteId: 'root' }], 0);
  const changed = element(editor.snapshot().xml, 'member');
  assert.deepEqual(Array.from(changed.getElementsByTagName('tuplet')).map(value => [value.getAttribute('id'), value.getAttribute('bracket')]), [['old-tuplet', 'yes'], ['tuplet-a', 'yes'], ['tuplet-b', 'no']]);
  for (const [id, text, language, reference, print] of [['layer-a', 'first edition', 'en', 'yes', 'yes'], ['layer-b', 'second edition', 'fr', 'no', 'no']]) {
    const layer = element(editor.snapshot().xml, id!);
    assert.equal(layer.getAttribute('print-object'), print);
    assert.equal(layer.getElementsByTagName('footnote')[0]!.textContent, text);
    assert.equal(layer.getElementsByTagName('footnote')[0]!.getAttribute('xml:lang'), language);
    assert.equal(layer.getElementsByTagName('level')[0]!.getAttribute('reference'), reference);
    assert.deepEqual(Array.from(layer.childNodes).filter(value => value.nodeType === 1).map(value => value.nodeName), ['footnote', 'level', 'tuplet']);
  }
  assert.equal(element(editor.snapshot().xml, 'target-layer').getElementsByTagName('footnote')[0]!.textContent, 'target edition');
  assert.equal(element(editor.snapshot().xml, 'target-layer').getElementsByTagName('level')[0]!.textContent, 'edition C');
  assert.equal(element(editor.snapshot().xml, 'old-tuplet').getAttribute('show-number'), 'both');
  assert.equal(changed.getElementsByTagName('accent').length, 1);
  assert.equal(changed.getElementsByTagName('fingering').length, 0);
  assert.deepEqual(inspectScoreDocument(importScoreDocument(editor.snapshot().xml)).notes, inspectScoreDocument(editor.snapshot()).notes);
  await editor.undo(1);
  assert.equal(editor.snapshot().xml, initial.xml);
});
