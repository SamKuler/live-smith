import assert from 'node:assert/strict';
import test from 'node:test';
import { parseScoreEdits } from '../../src/score/commands.js';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { exportScoreOwnerXml, importPortableScore, projectFromLeaf } from '../../src/score/project.js';
import { parseMusicXml } from '../../src/score/xml.js';

const source = () => importScoreDocument(`<score-partwise version="4.0" xmlns:x="urn:publisher">
  <part-list><score-part id="P"><part-name>Flute</part-name></score-part></part-list>
  <part id="P"><measure number="1">
    <attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
    <direction id="group" placement="above"><direction-type>
      <rehearsal id="head" default-x="30" relative-x="+2.50" relative-y="-4.125" enclosure="circle">A<!--keep--><x:style/></rehearsal>
      <rehearsal id="tail" font-style="italic" relative-x="9">1</rehearsal>
    </direction-type><direction-type><words id="words">Solo</words></direction-type>
    <offset>4</offset><sound tempo="92"><offset>2</offset></sound><listening><offset>1</offset></listening></direction>
    <note id="held"><pitch><step>F</step><octave>4</octave></pitch><duration>16</duration><type>whole</type></note>
  </measure></part></score-partwise>`);
const marks = (view: Parameters<typeof inspectScoreDocument>[0]) => inspectScoreDocument(view).annotations.filter(a => a.kind === 'rehearsal');
const patch = (annotationId: string, fields: { text?: string; relativeX?: number | null; relativeY?: number | null }) =>
  ({ type: 'update-annotation' as const, annotationId, change: { kind: 'rehearsal' as const, ...fields } });

test('the first rehearsal run owns both axes while independent field edits preserve formatting, attachment and playback', async () => {
  const original = source(), editor = await createScoreEditor(original);
  const [head, tail] = marks(original);
  assert.deepEqual(head!.editableFields, ['text','relativeX','relativeY']);
  assert.deepEqual([head!.relativeX,head!.relativeY], [2.5,-4.125]);
  assert.deepEqual(tail!.editableFields, ['text']);
  assert.ok(!('relativeX' in tail!));
  await assert.rejects(editor.apply([patch('head',{ relativeX: 1 }), patch('tail',{ relativeY: null })],0), /first text run/);
  assert.deepEqual(editor.snapshot(), original);
  assert.equal(editor.canUndo, false);

  const moved = await editor.apply([patch('head',{ relativeY: -2.5e-7 })],0);
  assert.equal(moved.annotationSelection, 'head');
  const expected = parseMusicXml(original.xml);
  expected.getElementById('head')!.setAttribute('relative-y','-0.00000025');
  assert.ok(parseMusicXml(moved.document.xml).documentElement!.isEqualNode(expected.documentElement!));
  assert.deepEqual(inspectScoreDocument(moved.document).directions, inspectScoreDocument(original).directions);
  assert.deepEqual(await exportScoreMidi(moved.document), await exportScoreMidi(original));
  const reset = await editor.apply([patch('head',{ relativeX: null }), patch('tail',{ text: '2' })],1);
  const [first, second] = marks(importScoreDocument(exportScoreOwnerXml(reset.document)));
  assert.ok(!('relativeX' in first!));
  assert.deepEqual([first!.relativeY,first!.text,second!.text], [-2.5e-7,'A','2']);
  assert.equal(parseMusicXml(reset.document.xml).getElementById('tail')!.getAttribute('relative-x'),'9');
  assert.equal((await editor.undo(2)).xml, moved.document.xml);
  assert.equal((await editor.redo(3)).xml, reset.document.xml);
});

test('an inserted mark distinguishes explicit zero from automatic placement and follows the direction through time edits', async () => {
  const editor = await createScoreEditor(source());
  const position = { partId:'P', measureIndex:0, staff:1, voice:null, offset:'2' };
  const annotation = { kind:'rehearsal' as const, text:'B', placement:'below' as const, position, relativeX:0 };
  const inserted = await editor.apply([{ type:'insert-annotation', annotation }],0);
  const id = inserted.annotationSelection!, mark = marks(inserted.document).find(a=>a.id===id)!;
  assert.equal(mark.relativeX,0);
  assert.ok(!('relativeY' in mark));
  await editor.apply([{ type:'insert-measures', partId:'P', staff:1, beforeMeasureIndex:0, count:1 }],1);
  const updated = await editor.apply([
    { type:'update-direction', directionId:mark.directionId, position:{ ...position, measureIndex:1, offset:'1/3' } },
    patch(id,{text:'Bridge',relativeX:null,relativeY:7.75}),
  ],2);
  const shifted = marks(updated.document).find(a=>a.id===id)!;
  assert.deepEqual([shifted.text,shifted.at,shifted.position.measureIndex,shifted.relativeY], ['Bridge','13/3',1,7.75]);
  assert.ok(!('relativeX' in shifted));
  for (const edit of [
    { type:'insert-annotation', annotation:{...annotation,relativeX:null} },
    patch(id,{}), patch(id,{relativeX:Infinity}),
    { type:'update-annotation', annotationId:'words', change:{kind:'words',relativeX:3} },
  ]) assert.throws(()=>parseScoreEdits([edit]),{code:'invalid-edit'});
});

test('named layouts and repeated appearances share the source position and reject conflicting writes to one axis', async () => {
  const project = projectFromLeaf(source()), editor = await createScoreOwnerEditor(project);
  const sourceId = project.sources[0]!.id;
  await editor.apply([{ type:'place-occurrence', sourceId, laneId:project.occurrences[0]!.id, at:'4' }],0);
  const layout = {id:'desk', name:'Flute', partIds:inspectScoreDocument(editor.documentView()).parts.map(p=>p.id)};
  await editor.apply([{ type:'set-layout', layout }],1);
  const inLayout = () => editor.documentView(undefined,undefined,'desk');
  const [a,b] = marks(inLayout()).filter(mark=>mark.text==='A');
  const prior = editor.snapshot();
  await assert.rejects(editor.apply([patch(a!.id,{relativeX:3}),patch(b!.id,{relativeX:null})],2,{layoutId:'desk'}), /different edits/);
  assert.deepEqual(editor.snapshot(),prior);
  const result = await editor.apply([patch(a!.id,{relativeX:3}),patch(b!.id,{relativeY:null})],2,{layoutId:'desk'});
  for (const view of [editor.documentView(), inLayout(), importScoreDocument(exportScoreOwnerXml(result.document,'desk'))])
    assert.deepEqual(marks(view).filter(mark=>mark.text==='A').map(m=>[m.relativeX,m.relativeY]), [[3,undefined],[3,undefined]]);
  const reopened = importPortableScore(importScoreDocument(exportScoreOwnerXml(result.document)));
  assert.ok(reopened.version===3);
  assert.deepEqual(marks(reopened.sources[0]!.document), marks(editor.documentView(sourceId)));
  assert.deepEqual(await exportScoreMidi(reopened), await exportScoreMidi(prior));
});

test('generated rehearsal labels keep their section editor and have no native annotation controls', async () => {
  const editor = await createScoreOwnerEditor(source());
  const added = await editor.apply([{type:'add-section',at:'2',text:'Intro'}],0);
  const generated = marks(editor.documentView()).find(mark=>mark.id===added.annotationSelection)!;
  assert.equal(generated.generated,true);
  assert.deepEqual(generated.editableFields,[]);
  await assert.rejects(editor.apply([patch(generated.id,{relativeX:3})],1),{code:'invalid-edit'});
  assert.deepEqual(editor.snapshot(),added.document);
  assert.ok(added.document.version===3);
  const sectionId = added.document.sections![0]!.id;
  await editor.apply([{type:'update-section',sectionId,at:'3',text:'Trio'}],1);
  const changed = marks(editor.documentView()).find(mark=>mark.id===generated.id)!;
  assert.deepEqual([changed.text,changed.at],['Trio','3']);
  await editor.apply([{type:'remove-section',sectionId}],2);
  assert.ok(marks(editor.documentView()).every(mark=>mark.id!==generated.id));
});
