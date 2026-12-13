import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { importScoreFile } from '../../src/score/files.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { parseMidiPerformance, performanceNotes } from '../../src/score/midi-performance.js';
import { compressMusicXml } from '../../src/score/mxl-export.js';
import { appendScoreSource, exportScoreOwnerXml, importPortableScore, projectFromLeaf, type ScoreOwnerDocument } from '../../src/score/project.js';
import { ScoreError } from '../../src/score/types.js';

function voice(step = 'C', repeated = false) {
  return importScoreDocument(`<score-partwise version="4.0"><part-list>
    <score-part id="P"><part-name>${step}</part-name></score-part></part-list>
    <part id="P"><measure number="1">
      <attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
      ${repeated ? '<barline location="left"><repeat direction="forward"/></barline>' : ''}
      <note id="head"><pitch><step>${step}</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>
      ${repeated ? '<barline location="right"><repeat direction="backward"/></barline>' : ''}
    </measure></part></score-partwise>`);
}
const copy = (start: string, end: string, at: string) => ({ type: 'copy-project-range', start, end, at } as const);
const reopen = (project: ScoreOwnerDocument) => importPortableScore(importScoreFile(
  compressMusicXml(Buffer.from(exportScoreOwnerXml(project))), 'range.mxl'));
async function notes(score: ScoreOwnerDocument) {
  const file = parseMidiPerformance(await exportScoreMidi(score));
  return performanceNotes(file).map(n => [n.pitch, n.startTick / file.ticksPerQuarterNote, n.endTick / file.ticksPerQuarterNote]);
}

test('a linked passage clips on both sides, keeps a leading gap and survives a portable project round trip', async () => {
  const project = appendScoreSource(voice(), voice('G'), { placement: { at: 2, shift: 1 } });
  const editor = await createScoreOwnerEditor(project);
  const { document } = await editor.apply([copy('0', '9/2', '8')], 0);
  assert.ok(document.version === 3);
  assert.deepEqual(document.sources, project.sources);
  assert.deepEqual(document.occurrences.slice(2).map(o => [o.at, o.sourceStart, o.sourceEnd]), [['9','0','7/2'], ['10','0','5/2']]);
  assert.deepEqual(await notes(reopen(document)), [[60,1,5],[60,9,12.5],[67,2,6],[67,10,12.5]]);
  await editor.undo(1);
  assert.deepEqual(editor.occurrences?.map(o => o.at), ['1', '2']);
  assert.deepEqual(await notes(await editor.redo(2)), await notes(document));
});

test('a split sustains through an inherited clef and keeps authored clef changes editable', async () => {
  const document = importScoreDocument(`<score-partwise version="4.0">
    <part-list><score-part id="P"><part-name>Cello</part-name></score-part></part-list>
    <part id="P"><measure number="1"><attributes><divisions>1</divisions>
      <clef id="bass"><sign>F</sign><line>4</line></clef></attributes>
      <note><pitch><step>G</step><octave>3</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure><measure number="2"><attributes><clef id="treble"><sign>G</sign><line>2</line></clef></attributes>
      <note><pitch><step>A</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure></part></score-partwise>`);
  const project = projectFromLeaf(document), editor = await createScoreOwnerEditor(project);
  const clefs = () => inspectScoreDocument(editor.documentView()).declarations.filter(d => d.kind === 'clef');
  const original = clefs();
  await editor.apply([{ type: 'split-occurrence', occurrenceId: project.occurrences[0]!.id, at: '2' }], 0);
  assert.deepEqual(clefs().map(d => [d.measureIndex, d.value]), [[0, original[0]!.value], [2, original[1]!.value]]);
  assert.deepEqual(await notes(editor.snapshot()), [[55,0,4],[69,4,8]]);
});

test('a silent tail in one part leaves room for the other part when copying', async () => {
  const project = appendScoreSource(voice(), voice('G'));
  Object.assign(project.occurrences[0]!, { sourceStart: '0', sourceEnd: '2', playLength: '5' });
  const editor = await createScoreOwnerEditor(project);
  const { document } = await editor.apply([copy('2','4','10')], 0);
  assert.deepEqual(await notes(document), [[60,0,2],[67,0,4],[67,10,12]]);
  assert.equal(editor.occurrences?.length, 3);
});

test('the performed length of a folded repeat protects its occupied beats and failures leave history untouched', async () => {
  const project = projectFromLeaf(voice('C', true));
  const editor = await createScoreOwnerEditor(project);
  for (const edit of [copy('0','1','5'), copy('3','2','10'), copy('8','9','10'), copy('0','1','-1')]) {
    await assert.rejects(editor.apply([edit], 0), ScoreError);
    assert.equal(editor.canUndo, false);
    assert.deepEqual(editor.snapshot(), project);
  }
  const { document } = await editor.apply([copy('4','5','8')], 0);
  assert.deepEqual(await notes(document), [[60,0,4],[60,4,8],[60,8,9]]);
});

for (const bounded of [false, true]) test(`joining a split ${bounded ? 'fixed' : 'whole'} source retains its end policy after reopening`, async () => {
  const project = projectFromLeaf(voice('D', true)), item = project.occurrences[0]!;
  if (bounded) Object.assign(item, { sourceStart: '0', sourceEnd: '8' });
  const editor = await createScoreOwnerEditor(project);
  const before = inspectScoreDocument(editor.documentView()).parts[0]!.measures.length;
  const split = await editor.apply([{ type: 'split-occurrence', occurrenceId: item.id, at: '4' }], 0);
  const restored = await createScoreOwnerEditor(reopen(split.document));
  const right = restored.occurrences![1]!;
  assert.equal(restored.occurrences![0]!.joinNext, right.id);
  const joined = await restored.apply([{ type: 'join-occurrences', firstId: item.id, secondId: right.id }], restored.revision);
  assert.ok(joined.document.version === 3);
  assert.deepEqual(joined.document.occurrences, project.occurrences);
  assert.equal(inspectScoreDocument(restored.documentView()).parts[0]!.measures.length, before);
  assert.deepEqual(await notes(joined.document), await notes(project));
  await restored.apply([{ type: 'insert-measures', partId: 'P', staff: 1, count: 1 }], restored.revision, { sourceId: item.sourceId });
  assert.equal(inspectScoreDocument(restored.documentView()).parts[0]!.measures.length, bounded ? before : before + 1);
});
