import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { indexMusicXml } from '../../src/score/index.js';
import { parseMusicXml, serializeMusicXml } from '../../src/score/xml.js';

const score = (measures: string) => `<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Strings</part-name></score-part></part-list><part id="P1">${measures}</part></score-partwise>`;
const measure = (body: string, number = 1) => `<measure number="${number}">${body}</measure>`;
const attributes = (body: string) => `<attributes>${body}</attributes>`;
const transpose = (value: number, staff?: number) => `<transpose${staff ? ` number="${staff}"` : ''}><chromatic>${value}</chromatic></transpose>`;
const backup = (duration: number) => `<backup><duration>${duration}</duration></backup>`;
const forward = (duration: number) => `<forward><duration>${duration}</duration></forward>`;
const tuning = (line: number, step: string, octave: number) => `<staff-tuning line="${line}"><tuning-step>${step}</tuning-step><tuning-octave>${octave}</tuning-octave></staff-tuning>`;
const details = (body: string, staff = 1) => `<staff-details number="${staff}">${body}</staff-details>`;
const note = (id: string, duration = 2, options: { voice?: string; staff?: number; chord?: boolean; grace?: boolean; tab?: boolean; pitch?: { step: string; octave: number } } = {}) =>
  `<note id="${id}">${options.grace ? '<grace/>' : ''}${options.chord ? '<chord/>' : ''}<pitch><step>${options.pitch?.step ?? 'C'}</step><octave>${options.pitch?.octave ?? 4}</octave></pitch>${options.grace ? '' : `<duration>${duration}</duration>`}<voice>${options.voice ?? '1'}</voice><staff>${options.staff ?? 1}</staff>${options.tab ? '<notations><technical><string>1</string><fret>0</fret></technical></notations>' : ''}</note>`;
const initial = attributes('<divisions>1</divisions>');
const indexed = (source: string) => indexMusicXml(parseMusicXml(source));
const values = (source: string) => [...indexed(source).notes.values()].map(entry => [entry.view.id, entry.view.at, entry.transpose, entry.view.midiPitch]);

const twoVoices = score(measure(initial + note('first') + attributes(transpose(12)) + note('later') + backup(4) + note('other-first', 2, { voice: '2' }) + note('other-later', 2, { voice: '2' })) + measure(note('next'), 2));

test('transposition follows each voice onset across backup and preserves the source document', () => {
  const document = parseMusicXml(twoVoices), before = serializeMusicXml(document);
  const result = indexMusicXml(document);
  assert.deepEqual([...result.notes.values()].map(entry => [entry.view.id, entry.view.at, entry.transpose, entry.view.midiPitch]), [
    ['first', '0', 0, 60], ['later', '2', 12, 72], ['other-first', '0', 0, 60], ['other-later', '2', 12, 72], ['next', '4', 12, 72],
  ]);
  assert.equal(serializeMusicXml(document), before);
  assert.equal(importScoreDocument(twoVoices).xml, before);
});

test('set-pitch uses the selected onset context and preserves unrelated voices through undo and redo', async () => {
  const original = importScoreDocument(twoVoices), editor = await createScoreEditor(original);
  const edited = (await editor.apply(['other-first', 'other-later', 'next'].map(noteId => ({ type: 'set-pitch' as const, noteId, pitch: { step: 'D' as const, octave: 4 } })), 0)).document;
  assert.deepEqual(inspectScoreDocument(edited).notes.map(entry => [entry.id, entry.midiPitch]), [
    ['first', 60], ['later', 72], ['other-first', 62], ['other-later', 74], ['next', 74],
  ]);
  for (const id of ['first', 'later']) assert.equal(parseMusicXml(edited.xml).getElementById(id)!.toString(), parseMusicXml(original.xml).getElementById(id)!.toString());
  assert.equal((await editor.undo(1)).xml, original.xml);
  assert.equal((await editor.redo(2)).xml, edited.xml);
});

test('same-onset attributes reach earlier serialized notes, chords and grace notes on their own staff', () => {
  const source = score(measure(initial + note('grace', 0, { grace: true }) + note('grace-chord', 0, { grace: true, chord: true }) +
    note('leader') + note('chord', 1, { chord: true }) + backup(2) + attributes(transpose(2) + transpose(-12, 2)) +
    note('staff-two', 2, { voice: '2', staff: 2 })));
  assert.deepEqual(values(source), [['grace', '0', 2, 62], ['grace-chord', '0', 2, 62], ['leader', '0', 2, 62], ['chord', '0', 2, 62], ['staff-two', '0', -12, 48]]);
});

test('musical-time final state overrides earlier staff values and carries into the next measure', () => {
  const source = score(measure(initial + forward(2) + attributes(transpose(12)) + note('late') + backup(4) +
    attributes(transpose(2) + transpose(-12, 2)) + note('staff-two-start', 2, { staff: 2, voice: '2' }) + note('staff-two-late', 2, { staff: 2, voice: '2' }) +
    backup(3) + attributes(transpose(5))) + measure(note('next-one') + backup(2) + note('next-two', 2, { staff: 2 }), 2));
  assert.deepEqual(values(source), [['late', '2', 12, 72], ['staff-two-start', '0', -12, 48], ['staff-two-late', '2', 12, 72], ['next-one', '4', 12, 72], ['next-two', '4', 12, 72]]);
});

test('same-onset transpose declarations retain document precedence for global and staff overrides', () => {
  for (const [changes, expected] of [[transpose(2) + transpose(-12, 2), [62, 48]], [transpose(-12, 2) + transpose(2), [62, 62]]] as const) {
    const source = score(measure(initial + note('one') + backup(2) + attributes(changes) + note('two', 2, { staff: 2 })));
    assert.deepEqual(indexed(source).view.notes.map(entry => entry.midiPitch), expected);
  }
});

const tabVoices = score(measure(initial + attributes(details('<staff-lines>2</staff-lines>' + tuning(1, 'G', 3) + tuning(2, 'C', 4))) +
  note('tab-first', 2, { tab: true }) + attributes(details(tuning(2, 'D', 4)) + transpose(-12)) + note('tab-later', 2, { tab: true, pitch: { step: 'D', octave: 5 } }) +
  backup(4) + note('tab-other-first', 2, { voice: '2', tab: true }) + note('tab-other-later', 2, { voice: '2', tab: true, pitch: { step: 'D', octave: 5 } })) + measure(note('tab-next', 2, { tab: true, pitch: { step: 'D', octave: 5 } }), 2));

test('TAB edits and written pitch edits use tuning and transposition at each selected onset', async () => {
  const editor = await createScoreEditor(importScoreDocument(tabVoices));
  const ids = ['tab-other-first', 'tab-other-later', 'tab-next'];
  const edited = (await editor.apply(ids.map(noteId => ({ type: 'set-tab' as const, noteId, string: 1, fret: 3 })), 0)).document;
  const changed = inspectScoreDocument(edited).notes.filter(entry => ids.includes(entry.id));
  assert.deepEqual(changed.map(entry => [entry.id, entry.pitch, entry.midiPitch, entry.tab]), [
    ['tab-other-first', { step: 'D', octave: 4, alter: 1 }, 63, { string: 1, fret: 3 }],
    ['tab-other-later', { step: 'F', octave: 5 }, 65, { string: 1, fret: 3 }],
    ['tab-next', { step: 'F', octave: 5 }, 65, { string: 1, fret: 3 }],
  ]);
  const repitched = (await editor.apply(ids.map((noteId, i) => ({ type: 'set-pitch' as const, noteId, pitch: { step: 'G' as const, octave: i === 0 ? 4 : 5 } })), 1)).document;
  assert.deepEqual(inspectScoreDocument(repitched).notes.filter(entry => ids.includes(entry.id)).map(entry => [entry.midiPitch, entry.tab?.fret]), [[67, 7], [67, 5], [67, 5]]);
  for (const id of ['tab-first', 'tab-later']) assert.equal(parseMusicXml(repitched.xml).getElementById(id)!.toString(), parseMusicXml(tabVoices).getElementById(id)!.toString());
});

test('partial tuning patches use musical predecessors and retain independent staff tunings', async () => {
  const source = score(measure(initial + attributes(details('<staff-lines>2</staff-lines>' + tuning(1, 'G', 3) + tuning(2, 'C', 4)) + details('<staff-lines>1</staff-lines>' + tuning(1, 'E', 4), 2)) +
    forward(2) + attributes(details(tuning(2, 'D', 4))) + note('late') + backup(4) + forward(1) + attributes(details(tuning(1, 'A', 3))) + note('middle', 1) +
    note('other-late', 1, { voice: '2' }) + backup(3) + note('staff-two', 1, { staff: 2 })) + measure(note('next'), 2));
  assert.deepEqual([...indexed(source).notes.values()].map(entry => [entry.view.id, entry.tuning]), [
    ['late', [62, 57]], ['middle', [60, 57]], ['other-late', [62, 57]], ['staff-two', [64]], ['next', [62, 57]],
  ]);
  const editor = await createScoreEditor(importScoreDocument(source));
  const edited = (await editor.apply([{ type: 'set-tab', noteId: 'next', string: 2, fret: 1 }], 0)).document;
  assert.equal(inspectScoreDocument(edited).notes.find(entry => entry.id === 'next')!.midiPitch, 58);
});

test('staff-line changes reset unknown strings at the musical boundary and inherit the final tuning', async () => {
  const source = score(measure(initial + forward(2) + attributes(details('<staff-lines>3</staff-lines>' + tuning(3, 'E', 4))) + note('three-lines') + backup(4) +
    attributes(details('<staff-lines>2</staff-lines>' + tuning(1, 'G', 3) + tuning(2, 'C', 4))) + note('two-lines', 2, { voice: '2' }) +
    note('other-three-lines', 2, { voice: '2' })) + measure(note('next'), 2));
  assert.deepEqual([...indexed(source).notes.values()].map(entry => [entry.view.id, entry.tuning]), [
    ['three-lines', [64, undefined, undefined]], ['two-lines', [60, 55]], ['other-three-lines', [64, undefined, undefined]], ['next', [64, undefined, undefined]],
  ]);
  const original = importScoreDocument(source), editor = await createScoreEditor(original);
  await assert.rejects(async () => (await editor.apply([{ type: 'set-tab', noteId: 'next', string: 2, fret: 0 }], 0)).document, /tuning/i);
  assert.deepEqual(editor.snapshot(), original);
  assert.equal(inspectScoreDocument((await editor.apply([{ type: 'set-tab', noteId: 'next', string: 1, fret: 1 }], 0)).document).notes.at(-1)!.midiPitch, 65);
});

test('clef changes follow musical time across voices and same-onset declarations', () => {
  const source = score(measure(initial + attributes('<clef><sign>G</sign><line>2</line></clef>') + note('first') +
    attributes('<clef><sign>TAB</sign></clef>') + note('later') + backup(4) + note('other-first', 2, { voice: '2' }) +
    note('other-later', 2, { voice: '2' }) + backup(4) + attributes('<clef><sign>F</sign><line>4</line></clef>')) + measure(note('next'), 2));
  const document = parseMusicXml(source), before = serializeMusicXml(document);
  assert.deepEqual([...indexMusicXml(document).notes.values()].map(entry => [entry.view.id, entry.clef]), [
    ['first', 'F'], ['later', 'TAB'], ['other-first', 'F'], ['other-later', 'TAB'], ['next', 'TAB'],
  ]);
  assert.equal(serializeMusicXml(document), before);
});

test('clef signs are scoped to their staff and inherited independently across measures', () => {
  const source = score(measure(initial + attributes('<clef><sign>G</sign><line>2</line></clef><clef number="2"><sign>TAB</sign></clef>') +
    note('one') + backup(2) + note('two', 2, { staff: 2 }) + backup(2) + note('three', 2, { staff: 3 })) +
    measure(note('next-one') + backup(2) + note('next-two', 2, { staff: 2 }) + backup(2) + note('next-three', 2, { staff: 3 }), 2));
  assert.deepEqual([...indexed(source).notes.values()].map(entry => [entry.view.id, entry.clef]), [
    ['one', 'G'], ['two', 'TAB'], ['three', undefined], ['next-one', 'G'], ['next-two', 'TAB'], ['next-three', undefined],
  ]);
});
