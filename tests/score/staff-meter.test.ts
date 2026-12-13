import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { effectiveScoreDeclaration, readMeterGroups } from '../../src/score/declaration-index.js';
import { projectedMeterMaps } from '../../src/score/meter-projection.js';
import { parseMusicXml } from '../../src/score/xml.js';
import { measureDeclarations } from '../../src/score/measure-declarations.js';
import { indexMusicXml } from '../../src/score/index.js';
import { measureExcerptXml } from '../../src/score/measure-excerpt.js';

function piano(second = '') {
  const note = (id: string) => `<note id="${id}"><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type><staff>1</staff></note>`;
  return importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list>
    <part id="P"><measure number="1"><attributes><divisions>1</divisions><time id="global"><beats>4</beats><beat-type>4</beat-type></time>
    <staves>2</staves></attributes>${note('a')}</measure><measure number="2">${second}${note('b')}</measure>
    <measure number="3">${note('c')}</measure></part></score-partwise>`);
}
const start = {partId: 'P', measureIndex: 0, offset: '0'};
const lower = {type:'set-time-signature' as const, ...start, scope:'staff' as const, staff:2, groups:[{ beats:6, beatType:8 }]};
const part = {type:'set-time-signature' as const, ...start, scope:'part' as const, groups:[{ beats:3, beatType:4 }]};

test('the local meter stays on its original beat when the part is rebarred', async () => {
  const editor = await createScoreEditor(piano());
  const first = await editor.apply([lower, {...lower, measureIndex:1, staff:1}],0);
  const moved = await editor.apply([part],1);
  const { declarations, parts } = inspectScoreDocument(moved.document);
  assert.deepEqual(parts[0]!.measures.map(m => m.duration), ['3','3','3','3']);
  assert.deepEqual(effectiveScoreDeclaration(declarations,'time-signature', {...start,staff:2})?.value?.groups,lower.groups);
  assert.deepEqual(effectiveScoreDeclaration(declarations,'time-signature', {...start,staff:1})?.value?.groups,part.groups);
  const upper = declarations.find(d => d.id === first.declarationSelection)!;
  assert.deepEqual([upper.measureIndex, upper.offset, upper.staff], [1,'1',1]);
  assert.deepEqual(projectedMeterMaps(moved.document.xml)?.get('P'), [{at:'0',numerator:3,denominator:4}]);
  assert.equal((await editor.undo(2)).xml,first.document.xml);
});

test('inserting a shared signature at a local change keeps both scopes independently editable',async()=>{
  const editor = await createScoreEditor(piano());
  const at = { measureIndex:1, offset:'1' };
  const local = await editor.apply([{...lower,...at}],0);
  const shared = await editor.apply([{...part,...at}],1);
  const { declarations } = inspectScoreDocument(shared.document);
  const marker = declarations.find(d => d.id === local.declarationSelection)!;
  assert.equal(effectiveScoreDeclaration(declarations,'time-signature',marker)?.id,local.declarationSelection);
  assert.equal(effectiveScoreDeclaration(declarations,'time-signature',{...marker,staff:1})?.id,shared.declarationSelection);
  const deleted = await editor.apply([{type:'delete-declaration',declarationId:marker.id}],2);
  assert.equal(effectiveScoreDeclaration(inspectScoreDocument(deleted.document).declarations,'time-signature',marker)?.id,shared.declarationSelection);
});

test('the original first-staff clock follows a score time edit after splitting it from the printed meter',async()=>{
  const editor = await createScoreEditor(piano('<attributes><time id="import" number="1"><beats>5</beats><beat-type>4</beat-type></time></attributes>'));
  const edit = {...lower,staff:1,measureIndex:1,declarationId:'import'};
  await editor.apply([edit],0);
  const changed = await editor.apply([{type:'insert-time',scope:'score',position:{...start,staff:1,voice:'1'},durationBeats:'1'}],1);
  const after = projectedMeterMaps(changed.document.xml)!.get('P')!;
  assert.deepEqual(after,[{at:'0',numerator:4,denominator:4},{at:'5',numerator:5,denominator:4}]);
  const view=inspectScoreDocument(changed.document), mark=view.declarations.find(d => d.id==='import')!;
  assert.deepEqual([mark.measureIndex,mark.offset],[1,'1']);
});

test('an excerpt inherits the primary and local meters at an independent staff change', async () => {
  const source = piano('<attributes><time number="1"><beats>3</beats><beat-type>4</beat-type></time></attributes>');
  const editor = await createScoreEditor(source);
  const {document} = await editor.apply([{...lower,staff:1,measureIndex:1,offset:'1'}],0);
  const excerpt = measureExcerptXml(document.xml,{first:2,last:2,partIds:['P']});
  const setup = measureDeclarations(indexMusicXml(parseMusicXml(excerpt)).measures,0,true);
  assert.deepEqual(readMeterGroups(setup.clockTime!),[{beats:3,beatType:4}]);
  assert.deepEqual(readMeterGroups(setup.time(1)!),lower.groups);
  assert.deepEqual(readMeterGroups(setup.time(2)!),[{beats:4,beatType:4}]);
});

test('a staff meter rejects invalid scope, pickup, protected symbols and conflicting positions atomically',async()=>{
  const source = piano('<attributes><time id="special" number="2" symbol="single-number"><beats>3</beats><beat-type>8</beat-type></time></attributes>');
  const editor = await createScoreEditor(source);
  const {staff:_,...missing}=lower;
  for (const invalid of [missing,{...lower,pickup:null},{...part,staff:1},{...lower,staff:3},
    {...lower,declarationId:'global'},{...lower,measureIndex:1},{...lower,symbol:'cut'},
    {type:'delete-declaration',declarationId:'special'}]) {
    await assert.rejects(editor.apply(JSON.parse(JSON.stringify([lower,invalid])),0), { code:'invalid-edit' });
    assert.equal(editor.snapshot().xml,source.xml);
    assert.equal(editor.revision,0);
  }
});

test('inserted measures use the selected local pulse and restore the original clock and local grouping', async () => {
  const source = importScoreDocument(piano().xml.replace('<time id="global">', '<time id="global" number="1">'));
  for (const boundary of [0, 1]) {
    const editor = await createScoreEditor(source);
    const edit = {...lower, staff:1, declarationId:'global', groups:[{beats:5,beatType:8}]};
    const original = await editor.apply([edit],0);
    const inserted = await editor.apply([{ type:'insert-measures',partId:'P',staff:1,beforeMeasureIndex:boundary }],1);
    const view = inspectScoreDocument(inserted.document);
    assert.deepEqual(view.parts[0]!.measures.map(m=>m.meter?.beats), boundary ? [4,5,4,4] : [5,4,4,4]);
    assert.deepEqual(projectedMeterMaps(inserted.document.xml)!.get('P')!.map(m=>[m.at,m.numerator]),
      boundary ? [['0',4],['4',5],['13/2',4]] : [['0',5],['5/2',4]]);
    const next = {...start, staff:1, measureIndex:boundary+1};
    assert.deepEqual(effectiveScoreDeclaration(view.declarations, 'time-signature', next)?.value?.groups,edit.groups);
    const added = await editor.apply([{type:'add-part',partId:'Q',presetId:'treble-staff',referencePartId:'P',referenceStaff:1}],2);
    const clocks = projectedMeterMaps(added.document.xml)!;
    assert.deepEqual(clocks.get('Q'),clocks.get('P'));
    await editor.undo(3);
    assert.equal((await editor.undo(4)).xml,original.document.xml);
  }
});

test('removing an imported beat pair protects its processing instructions and comments', async () => {
  const source = piano('<attributes><time id="custom" number="2"><beats>3</beats><beat-type>8</beat-type><beats>2<?editor signed?></beats><beat-type>4<!--handprint--></beat-type></time></attributes>');
  const editor = await createScoreEditor(source);
  await assert.rejects(editor.apply([{...lower,measureIndex:1,declarationId:'custom'}],0), {code:'invalid-edit'});
  assert.equal(editor.snapshot().xml,source.xml);
});

test('changing a shared meter preserves the priority of a later declaration in the same attribute block', async () => {
  const upper = '<time id="upper" number="1"><beats>3</beats><beat-type>4</beat-type></time>';
  const earlier = '<time id="earlier" number="1"><beats>2</beats><beat-type>4</beat-type></time>';
  const shared = '<time id="global"><beats>4</beats><beat-type>4</beat-type></time>';
  for (const block of [upper + shared, shared + earlier + upper]) {
    const original = importScoreDocument(piano().xml.replace(shared,block));
    const editor = await createScoreEditor(original);
    const {document} = await editor.apply([{...part,groups:[{beats:5,beatType:4}],declarationId:'global'}],0);
    const view = inspectScoreDocument(document);
    assert.deepEqual(view.parts[0]!.measures.map(m=>m.duration),['5','5','2']);
    const id = (score: typeof view) => effectiveScoreDeclaration(score.declarations,'time-signature',{...start,staff:1})?.id;
    assert.equal(id(view),id(inspectScoreDocument(original)));
    assert.deepEqual(projectedMeterMaps(document.xml)?.get('P'),[{at:'0',numerator:5,denominator:4}]);
  }
});

test('inserting a lower-staff bar restores the shared pulse before an inherited empty bar',async()=>{
  const original = importScoreDocument(piano().xml.replace('<beats>4</beats><beat-type>4</beat-type></time>',
    '<beats>3</beats><beat-type>4</beat-type></time><time number="2"><beats>4</beats><beat-type>4</beat-type></time>')
    .replace(/<measure number="2">.*?<\/measure>/u, '<measure number="2"/>'));
  const editor=await createScoreEditor(original);
  await editor.apply([{...lower,staff:1,groups:[{beats:5,beatType:8}]}],0);
  const {document}=await editor.apply([{type:'insert-measures',partId:'P',staff:2,beforeMeasureIndex:1}],1);
  const view=inspectScoreDocument(document);
  assert.equal(view.notes.find(n=>n.id==='c')!.at,'11');
  assert.deepEqual(projectedMeterMaps(document.xml)!.get('P')!.map(m=>[m.at,m.numerator]),[['0',3],['4',4],['8',3]]);
});

test('editing an earlier declaration by identity keeps same-beat precedence in and across attribute blocks', async () => {
  for (const separator of ['', '</attributes><attributes>']) {
    const original = piano('<attributes><time number="2" id="earlier"><beats>3</beats><beat-type>4</beat-type></time>' +
      separator + '<time number="2" id="later"><beats>6</beats><beat-type>4</beat-type></time></attributes>');
    const editor = await createScoreEditor(original);
    const { document } = await editor.apply([{...lower,measureIndex:1,declarationId:'earlier'}],0);
    const view = inspectScoreDocument(document);
    const written = view.declarations.find(d => d.id === 'earlier')!;
    assert.deepEqual(written.value, { groups: lower.groups });
    assert.equal(effectiveScoreDeclaration(view.declarations,'time-signature',written)?.id,'later');
  }
});

test('automatic extension of an unmetered passage never borrows the local written pulse', async () => {
  const source = importScoreDocument(piano().xml.replace(/<time id="global">.*?<\/time>/, ''));
  for (const staff of [1, 2]) {
    const editor = await createScoreEditor(source);
    await editor.apply([{...lower,staff,groups:[{beats:5,beatType:8}]}],0);
    const changed = await editor.apply([{type:'insert-time', scope:'score',durationBeats:'1',position:{...start,staff,voice:'1'}}],1);
    assert.equal(inspectScoreDocument(changed.document).parts[0]!.measures.at(-1)!.duration,'1');
    assert.deepEqual(projectedMeterMaps(changed.document.xml)?.get('P'),[]);
  }
});

test('a notation-only grouping cannot be promoted to an unencodable MIDI clock by inserting a bar', async () => {
  const editor = await createScoreEditor(piano());
  const local = await editor.apply([{...lower,groups:[{beats:255,beatType:8},{beats:2,beatType:8}]}],0);
  await assert.rejects(editor.apply([{type:'insert-measures',partId:'P',staff:2,beforeMeasureIndex:1}],1),{code:'invalid-edit'});
  assert.equal(editor.snapshot().xml,local.document.xml);
});

test('borrowing another staff pulse clears temporary notation on rows that originally had no meter',async()=>{
  const source = importScoreDocument(piano().xml.replace('<time id="global">', '<time number="2"><beats>4</beats><beat-type>4</beat-type></time><time id="global" number="1">')
    .replace('<staves>2</staves>','<staves>3</staves>'));
  const editor = await createScoreEditor(source);
  await editor.apply([{...lower,staff:1,declarationId:'global'}],0);
  await editor.apply([{type:'insert-measures',partId:'P',staff:2,beforeMeasureIndex:1}],1);
  const {document} = await editor.apply([{type:'add-part',partId:'Q',presetId:'treble-staff',referencePartId:'P',referenceStaff:1}],2);
  const view=inspectScoreDocument(importScoreDocument(document.xml));
  for (const partId of ['P','Q']) {
    const written = [0,1,2].map(measureIndex => effectiveScoreDeclaration(view.declarations,'time-signature',
      {partId,staff:1,measureIndex,offset:'0'})?.value?.groups);
    assert.deepEqual(written, [lower.groups,[{beats:4,beatType:4}],lower.groups]);
  }
});
