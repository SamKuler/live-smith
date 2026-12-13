import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { URL } from 'node:url';
import Fraction from 'fraction.js';
import type { SpanAnnotation } from '../../src/score/annotation-types.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { importScoreDocument } from '../../src/score/document.js';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { indexScoreView } from '../../src/score/index.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { parseMidiPerformance, performanceNotes } from '../../src/score/midi-performance.js';
import { arrangeScore, exportScoreOwnerXml, importPortableScore, projectFromLeaf, type ScoreProjectV3 } from '../../src/score/project.js';
import { projectNotation } from '../../src/score/project-notation.js';
import { ScoreError } from '../../src/score/types.js';
import { projectTieReadbackXml } from './support/project-tie-endpoints.js';

function phrase(xml = projectTieReadbackXml) {
  const source = importScoreDocument(xml);
  source.layouts = [{id:'solo', name:'Solo', partIds:['P']}];
  return projectFromLeaf(source);
}

async function soloNotes(project: ScoreProjectV3) {
  const part = importPortableScore(importScoreDocument(exportScoreOwnerXml(project, 'solo')));
  assert.equal(part.version, 2);
  const midi = parseMidiPerformance(await exportScoreMidi(part));
  const beat = (tick: number) => new Fraction(tick, midi.ticksPerQuarterNote).toFraction();
  return performanceNotes(midi).map(note => [note.pitch, beat(note.startTick), beat(note.endTick)]);
}

test('editorial cuts preserve both the generated continuation and the native tie in a standalone part', async () => {
  const project = phrase(), editor = await createScoreOwnerEditor(project);
  for (const at of ['1','2','3']) {
    const before = editor.snapshot();
    assert.ok(before.version === 3);
    await editor.apply([{type:'split-occurrence', occurrenceId:before.occurrences.at(-1)!.id, at}], before.revision);
  }
  const split = editor.snapshot();
  assert.ok(split.version === 3);
  assert.deepEqual(split.sources, project.sources);
  assert.deepEqual(await soloNotes(split), [[58,'0','2'],[65,'2','4']]);
  const projection = projectNotation(split);
  const solo = indexScoreView(editor.documentView(undefined,'written','solo'), true).view;
  const ties = solo.annotations.filter((mark): mark is SpanAnnotation => mark.kind === 'tie');
  assert.equal(ties.length, 2);
  const generated = ties.find(tie => tie.generated)!, native = ties.find(tie => !tie.generated)!;
  assert.ok(generated.endpoints.every(endpoint => !projection.sourceNode(endpoint.id)));
  assert.deepEqual(native.endpoints.map(endpoint => projection.resolve(endpoint.id).localId), ['native-start','native-stop']);
  const spaced = await arrangeScore(split, [{type:'move-occurrence',occurrenceId:split.occurrences.at(-1)!.id,at:'4'}]);
  const cropped = projectNotation(spaced);
  assert.ok(native.endpoints.every(endpoint => !cropped.sourceNode(endpoint.id)));
  await assert.rejects(editor.apply([{type:'delete-annotation', annotationId:generated.id}], split.revision),
    (error:unknown) => error instanceof ScoreError && error.code === 'invalid-edit');
  const changed = await editor.apply([{type:'set-pitch',noteId:solo.notes[1]!.id,pitch:{step:'D',octave:4}}], split.revision);
  assert.ok(changed.document.version === 3);
  assert.deepEqual(await soloNotes(changed.document), [[60,'0','2'],[65,'2','4']]);
  const removed = await editor.apply([{type:'delete-annotation',annotationId:native.id}], changed.document.revision);
  assert.ok(removed.document.version === 3);
  assert.deepEqual(await soloNotes(removed.document), [[60,'0','2'],[65,'2','3'],[65,'3','4']]);
  assert.deepEqual(indexScoreView(editor.leaf(project.sources[0]!.id)).view.notes.map(note=>note.pitch?.step), ['D','G','G','C']);
});

test('a cut unison reserves the other head’s native tie number across fractional boundaries', async () => {
  let project = phrase(`<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list>
    <part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes>
    <note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration></note>
    <backup><duration>2</duration></backup>
    <note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><tie type="start"/><notations><tied type="start"/></notations></note>
    <note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><tie type="stop"/><notations><tied type="stop"/></notations></note>
    </measure></part></score-partwise>`);
  for (const at of ['1/2','1','3/2'])
    project = await arrangeScore(project, [{type:'split-occurrence', occurrenceId:project.occurrences.at(-1)!.id, at}]);
  assert.deepEqual(await soloNotes(project), [[60,'0','2'],[60,'0','2']]);
  const marks = indexScoreView(projectNotation(project).view,true).view.annotations;
  const seam = marks.filter((mark): mark is SpanAnnotation => mark.kind === 'tie' && mark.at === '1/2');
  assert.equal(seam.find(tie => !tie.generated)?.number, 1);
  assert.equal(seam.find(tie => tie.generated)?.number, 2);
});

test('a conditional tie crosses the first pass only and the written repeat still attacks', async () => {
  let project = phrase(`<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list>
    <part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes><barline location="left"><repeat direction="forward"/></barline>
    <note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><tie type="start" time-only="1"/><notations><tied type="start" number="2"/></notations></note>
    <note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><tie type="stop" time-only="1"/><notations><tied type="stop" number="2"/></notations></note>
    <barline location="right"><repeat direction="backward"/></barline></measure></part></score-partwise>`);
  for (const at of ['2','4','6'])
    project = await arrangeScore(project, [{type:'split-occurrence', occurrenceId:project.occurrences.at(-1)!.id, at}]);
  assert.deepEqual(await soloNotes(project), [[60,'0','4'],[60,'4','6'],[60,'6','8']]);
});

test('alternate attacks tie to the shared release on their own repeat pass', async () => {
  const source = readFileSync(new URL('./support/midi-export/pass-ties.musicxml', import.meta.url),'utf8');
  const project = phrase(source);
  const split = await arrangeScore(project, [{type:'split-occurrence',occurrenceId:project.occurrences[0]!.id,at:'1'}]);
  assert.deepEqual(await soloNotes(split), [[60,'0','2'],[60,'2','4']]);
});

test('independent windows, gaps and source jumps release the note even when adjacent pitches agree', async () => {
  const project = phrase(), sourceId = project.sources[0]!.id, laneId = project.occurrences[0]!.id;
  const placed = await arrangeScore(project, [
    {type:'set-occurrence-window', occurrenceId:laneId, sourceStart:'0', sourceEnd:'1'},
    {type:'place-occurrence', sourceId, laneId, at:'1', sourceStart:'1', sourceEnd:'2'},
  ]);
  const cut = await arrangeScore(project, [
    {type:'set-occurrence-window', occurrenceId:laneId, sourceStart:'0', sourceEnd:'2'},
    {type:'split-occurrence', occurrenceId:laneId, at:'1'},
  ]);
  const occurrenceId = cut.occurrences[1]!.id;
  assert.deepEqual(await soloNotes(cut), [[58,'0','2']]);
  for (const [owner, start, end] of [
    [placed, '1','2'],
    [await arrangeScore(cut,[{type:'move-occurrence',occurrenceId,at:'2'}]), '2','3'],
    [await arrangeScore(cut,[{type:'set-occurrence-window',occurrenceId,sourceStart:'3/2',sourceEnd:'2'}]), '1','3/2'],
    [await arrangeScore(cut,[{type:'set-occurrence-window',occurrenceId,sourceStart:'0',sourceEnd:'1'}]), '1','2'],
  ] as const) {
    assert.deepEqual(await soloNotes(owner), [[58,'0','1'],[58,start,end]]);
    const marks = indexScoreView(projectNotation(owner).view,true).view.annotations;
    assert.deepEqual(marks.filter(mark => mark.kind === 'tie' || mark.kind === 'endpoint'), []);
  }
});

test('cuts through recording offsets preserve the written attack and release of the passage', async () => {
  const head = {pitch:60, startTime:15/16, duration:9/8};
  const { document, partId } = await importClipScore([head, head],
    {title:'Piano', sourceEndBeat:4, grid:'1/16'});
  document.layouts = [{id:'solo', name:'Solo', partIds:[partId]}];
  const whole = projectFromLeaf(document);
  const split = async (project: ScoreProjectV3, at:string) =>
    arrangeScore(project, [{type:'split-occurrence', occurrenceId:project.occurrences.at(-1)!.id, at}]);
  assert.deepEqual(await soloNotes(whole), [[60,'1','2'],[60,'1','2']]);
  for (const at of ['31/32','1','2','65/32'])
    assert.deepEqual(await soloNotes(await split(whole,at)), [[60,'1','2'],[60,'1','2']]);

  const tail = projectFromLeaf(document, {playback:{current:{sourceStart:'2', sourceEnd:'9/4'}}});
  assert.deepEqual(await soloNotes(await split(tail,'1/32')), [[60,'0','1/16'],[60,'0','1/16']]);
});
