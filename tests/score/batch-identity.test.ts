import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import type { ScoreEdit } from '../../src/score/types.js';

function tiedChord(tab = false, unison = false) {
  const note = (id: string, alter: number, chord: boolean, tie: string, string: number) => `<note id="${id}">${chord ? '<chord/>' : ''}<pitch><step>C</step><alter>${alter}</alter><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type><tie type="${tie}"/>${tab ? `<notations><technical><string>${string}</string><fret>${alter + string - 1}</fret></technical></notations>` : ''}</note>`;
  return importScoreDocument(`<score-partwise><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time>${tab ? '<clef><sign>TAB</sign></clef><staff-details><staff-lines>2</staff-lines><staff-tuning line="1"><tuning-step>B</tuning-step><tuning-octave>3</tuning-octave></staff-tuning><staff-tuning line="2"><tuning-step>C</tuning-step><tuning-octave>4</tuning-octave></staff-tuning></staff-details>' : ''}</attributes>${note('c1', 0, false, 'start', 1)}${note('sharp1', unison ? 0 : 1, true, 'start', 2)}${note('c2', 0, false, 'stop', 1)}${note('sharp2', unison ? 0 : 1, true, 'stop', 2)}<note id="rest"><rest/><duration>2</duration><voice>1</voice><type>half</type></note></measure></part></score-partwise>`);
}
const pitches = (editor: Awaited<ReturnType<typeof createScoreEditor>>) => inspectScoreDocument(editor.snapshot()).notes.filter(note => note.pitch).map(note => [note.id, note.midiPitch]);
const pitch = (noteId: string, step: 'B' | 'C' | 'D' | 'E', alter = 0, octave = 4): ScoreEdit => ({ type: 'set-pitch', noteId, pitch: { step, alter, octave } });

for (const reverse of [false, true]) test(`pitch batches keep tie identity through temporary unisons in ${reverse ? 'reverse' : 'forward'} command order`, async () => {
  const initial = tiedChord(), editor = await createScoreEditor(initial);
  const edits = [pitch('c1', 'C', 1), pitch('sharp2', 'D')];
  await editor.apply(reverse ? edits.reverse() : edits, 0);
  assert.deepEqual(pitches(editor), [['c1', 61], ['sharp1', 62], ['c2', 61], ['sharp2', 62]]);
  const result = editor.snapshot().xml;
  await editor.undo(1); assert.equal(editor.snapshot().xml, initial.xml);
  await editor.redo(2); assert.equal(editor.snapshot().xml, result);
});

test('pitch swaps retain separate sustains across lyric and articulation changes', async () => {
  const editor = await createScoreEditor(tiedChord());
  await editor.apply([pitch('c1', 'C', 1), { type: 'set-lyric', noteId: 'c2', verse: '1', text: 'held' },
    { type: 'set-articulation', noteId: 'sharp1', articulation: 'tenuto', enabled: true }, pitch('sharp1', 'C')], 0);
  assert.deepEqual(pitches(editor), [['c1', 61], ['sharp1', 60], ['c2', 61], ['sharp2', 60]]);
});

test('TAB batches resolve current tuning and fret while retaining the initial sustain identities', async () => {
  const editor = await createScoreEditor(tiedChord(true));
  await editor.apply([{ type: 'set-tab', noteId: 'c1', string: 1, fret: 1 }, { type: 'set-tab', noteId: 'sharp2', string: 2, fret: 3 }], 0);
  assert.deepEqual(pitches(editor), [['c1', 61], ['sharp1', 62], ['c2', 61], ['sharp2', 62]]);
  assert.deepEqual(inspectScoreDocument(editor.snapshot()).notes.filter(note => note.pitch).map(note => note.tab), [
    { string: 1, fret: 1 }, { string: 2, fret: 3 }, { string: 1, fret: 1 }, { string: 2, fret: 3 },
  ]);
});

test('initially ambiguous ties still reject an entire pitch batch', async () => {
  const initial = tiedChord(false, true), editor = await createScoreEditor(initial);
  await assert.rejects(async () => await editor.apply([{ type: 'set-lyric', noteId: 'rest', verse: '1', text: 'discard' }, pitch('c1', 'D')], 0), /ambiguous/);
  assert.deepEqual(editor.snapshot(), initial); assert.equal(editor.canUndo, false);
});

test('a later invalid TAB edit rolls back temporary unisons and history', async () => {
  const initial = tiedChord(true), editor = await createScoreEditor(initial);
  await assert.rejects(async () => await editor.apply([{ type: 'set-tab', noteId: 'c1', string: 1, fret: 1 }, { type: 'set-tab', noteId: 'sharp1', string: 3, fret: 0 }], 0), /tuning/);
  assert.deepEqual(editor.snapshot(), initial); assert.equal(editor.canUndo, false);
});

test('deleting a sustain invalidates pitch identity before reusing a surviving rest ID', async () => {
  const initial = tiedChord();
  // Keep one melodic sustain so deletion preserves its written IDs as rests.
  initial.xml = initial.xml.replace(/<note id="sharp[12]">.*?<\/note>/gu, '');
  const editor = await createScoreEditor(initial);
  await editor.apply([pitch('c1', 'D'), { type: 'delete-note', noteId: 'c1' }, pitch('c1', 'E')], 0);
  assert.deepEqual(pitches(editor), [['c1', 64]]);
  assert.equal(inspectScoreDocument(editor.snapshot()).notes.find(note => note.id === 'c2')!.kind, 'rest');
});

test('notation splitting rebuilds identity so subsequent pitch changes include newly created segments', async () => {
  const editor = await createScoreEditor(tiedChord());
  await editor.apply([pitch('c1', 'D'), { type: 'split-event', noteId: 'c1', offset: '1/2' }, pitch('c2', 'E')], 0);
  const notes = inspectScoreDocument(editor.snapshot()).notes;
  assert.equal(notes.filter(note => note.midiPitch === 64).length, 3);
  assert.equal(notes.filter(note => note.midiPitch === 61).length, 2);
  assert.equal(notes.some(note => note.midiPitch === 62), false);
});

test('duration replacement removes old tie members before the next pitch operation resolves its target', async () => {
  const editor = await createScoreEditor(tiedChord());
  await editor.apply([pitch('c1', 'D'), { type: 'set-duration', noteIds: ['c1'], duration: { value: 'quarter', dots: 0 } }, pitch('c1', 'E')], 0);
  assert.deepEqual(pitches(editor), [['c1', 64], ['sharp1', 61], ['sharp2', 61]]);
});

test('downward shifts and repeated absolute pitch assignments retain the same chain', async () => {
  const editor = await createScoreEditor(tiedChord());
  await editor.apply([pitch('sharp1', 'C'), pitch('c1', 'B', 0, 3), pitch('sharp2', 'D'), pitch('sharp1', 'E')], 0);
  assert.deepEqual(pitches(editor), [['c1', 59], ['sharp1', 64], ['c2', 59], ['sharp2', 64]]);
});

test('a newly returned segment ID targets its complete sustain in the next batch', async () => {
  const editor = await createScoreEditor(tiedChord());
  await editor.apply([pitch('c1', 'D'), { type: 'split-event', noteId: 'c1', offset: '1/2' }], 0);
  const created = inspectScoreDocument(editor.snapshot()).notes.find(note => note.midiPitch === 62 && !['c1', 'c2'].includes(note.id))!;
  await editor.apply([pitch(created.id, 'E')], 1);
  assert.equal(inspectScoreDocument(editor.snapshot()).notes.filter(note => note.midiPitch === 64).length, 3);
  assert.equal(inspectScoreDocument(editor.snapshot()).notes.some(note => note.midiPitch === 62), false);
});

test('a deleted chord segment rejects subsequent pitch editing atomically', async () => {
  const initial = tiedChord(), editor = await createScoreEditor(initial);
  await assert.rejects(async () => await editor.apply([pitch('c1', 'D'), { type: 'delete-note', noteId: 'c1' }, pitch('c2', 'E')], 0), /no longer/);
  assert.deepEqual(editor.snapshot(), initial); assert.equal(editor.canUndo, false);
});

test('a structure boundary requires current unambiguous identity and rolls back unresolved temporary unisons', async () => {
  const initial = tiedChord(), editor = await createScoreEditor(initial);
  await assert.rejects(async () => await editor.apply([pitch('c1', 'C', 1), {
    type: 'insert-event', position: { partId: 'P1', measureIndex: 0, offset: '2', voice: '1', staff: 1 },
    duration: { value: 'quarter', dots: 0 }, content: { kind: 'chord', notes: [{ kind: 'pitched', pitch: { step: 'E', octave: 4 } }] },
  }, pitch('sharp1', 'D')], 0), /ambiguous/);
  assert.deepEqual(editor.snapshot(), initial); assert.equal(editor.canUndo, false);
});

test('annotation insertion preserves sustained pitch identity through a temporary unison',async ()=>{
  const editor=await createScoreEditor(tiedChord());
  await editor.apply([pitch('c1','C',1),{type:'insert-annotation',annotation:{kind:'words',position:{partId:'P1',measureIndex:0,offset:'1/3',staff:1,voice:null},placement:'above',text:'retain identity'}},pitch('sharp1','D')],0);
  assert.deepEqual(pitches(editor),[['c1',61],['sharp1',62],['c2',61],['sharp2',62]]);
});
