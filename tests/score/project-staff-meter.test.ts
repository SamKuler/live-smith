import assert from 'node:assert/strict';
import test from 'node:test';
import { importClipScore } from '../../src/score/clip-source.js';
import { effectiveScoreDeclaration } from '../../src/score/declaration-index.js';
import { importScoreDocument, indexScoreView } from '../../src/score/document.js';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { importScoreFile } from '../../src/score/files.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { compressMusicXml } from '../../src/score/mxl-export.js';
import { exportScoreOwnerXml, importPortableScore, projectFromLeaf } from '../../src/score/project.js';
import { projectNotation } from '../../src/score/project-notation.js';
import { staffBarlines } from '../../src/score/staff-barlines.js';
import { annotatedScore } from './support/musicxml.js';

function piano(end = '', second = '') {
  return importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list>
    <part id="P"><measure number="1"><attributes><divisions>1</divisions>
    <time id="common"><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>
    <note id="a"><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type><staff>1</staff></note>${end}</measure>
    <measure number="2">${second}<note id="b"><pitch><step>G</step><octave>3</octave></pitch><duration>4</duration><voice>2</voice><type>whole</type><staff>2</staff></note></measure></part></score-partwise>`);
}
const pos = (partId: string, staff: number, measureIndex = 0, offset = '0') => ({ partId, staff, measureIndex, offset });
const meter = (position: ReturnType<typeof pos>, beats: number) =>
  ({ type: 'set-time-signature' as const, scope: 'staff' as const, ...position, groups: [{ beats, beatType: 8 }] });
const move = (declarationId: string, position: ReturnType<typeof pos>) => ({ type: 'move-declaration' as const, declarationId, position });
const remove = (declarationId: string) => ({ type: 'delete-declaration' as const, declarationId });
const read = (score: {xml: string}) => indexScoreView(score, true).view;
const times = (score: {xml: string}) => read(score).declarations.filter(d => d.kind === 'time-signature');

test('shared, upper and lower meters at one source beat keep separate identities across project aliases and MXL', async () => {
  const source = piano(), owner = projectFromLeaf(source, {currentSourceId: 'piano'});
  owner.occurrences.push({id: 'other', sourceId: 'piano'});
  const editor = await createScoreOwnerEditor(owner);
  const [first, other] = read(editor.documentView()).parts.map(part => part.id);
  const upper = meter(pos(first!, 1), 5), lower = meter(pos(other!, 2), 7);
  const inserted = await editor.apply([upper, lower], 0);
  const native = times(editor.leaf('piano'));
  assert.deepEqual(native.map(d => [d.staff,d.value?.groups]), [
    [null,[{beats:4,beatType:4}]], [1,upper.groups], [2,lower.groups],
  ]);
  const selected = times(editor.documentView()).find(d => d.id === inserted.declarationSelection)!;
  assert.deepEqual([selected.partId,selected.staff], [other,2]);
  assert.deepEqual(read(editor.leaf('piano')).parts,read(source).parts);
  assert.deepEqual(await exportScoreMidi(inserted.document),await exportScoreMidi(owner));
  const bytes = compressMusicXml(new TextEncoder().encode(exportScoreOwnerXml(inserted.document)));
  const reopened = importPortableScore(importScoreFile(bytes,'piano.mxl'));
  assert.deepEqual(reopened,{...inserted.document,revision:0});
  const next = await createScoreOwnerEditor(reopened);
  const changed = await next.apply([{...lower,groups:upper.groups,declarationId:selected.id}],0);
  assert.equal(changed.declarationSelection,selected.id);
  assert.deepEqual(times(next.leaf('piano')).map(d=>d.id),native.map(d=>d.id));
  assert.deepEqual(times(next.leaf('piano')).find(d=>d.staff===2)?.value,{groups:upper.groups});
  assert.deepEqual(await next.undo(1),{...reopened,revision:2});
  assert.deepEqual(await next.redo(2),{...changed.document,revision:3});
});

test('a repeated crop routes equal beat aliases once and returns the initiating visit after edits', async () => {
  const owner = projectFromLeaf(piano(), {currentSourceId:'piano',
    playback:{current:{sourceStart:'1',sourceEnd:'7',repeatFrom:'1',playLength:'12'}}});
  const editor = await createScoreOwnerEditor(owner), part = read(editor.documentView()).parts[0]!.id;
  const left = meter(pos(part,2,0,'3'),5), right = meter(pos(part,2,3),5);
  await assert.rejects(editor.apply([left,{...right,groups:[{beats:7,beatType:8}]}],0),/same source item/);
  assert.deepEqual(editor.snapshot(),owner);
  const inserted = await editor.apply([left,right],0);
  const local = times(editor.leaf('piano')).filter(d=>d.staff===2);
  assert.deepEqual(local.map(d=>[d.measureIndex,d.offset]),[[1,'0']]);
  const aliases = times(editor.documentView()).filter(d=>d.staff===2);
  assert.deepEqual(aliases.map(d=>d.measureIndex),[1,3]);
  const [a,b] = aliases.map(d=>d.id);
  assert.equal(inserted.declarationSelection,b);
  await assert.rejects(editor.apply([left,{...right,declarationId:b!,groups:[{beats:3,beatType:8}]}],1),/same source item/);
  await assert.rejects(editor.apply([remove(a!),right],1),/same source item/);
  await assert.rejects(editor.apply([move(a!,pos(part,1,2,'1'))],1));
  assert.deepEqual(editor.snapshot(),inserted.document);
  const shifted = await editor.apply([move(a!,pos(part,1,0,'1/2')),move(b!,pos(part,1,2,'2/4'))],1);
  assert.equal(shifted.declarationSelection,b);
  assert.deepEqual(times(editor.leaf('piano')).filter(d=>d.staff!==null).map(d=>[d.id,d.staff,d.measureIndex,d.offset]),
    [[local[0]!.id,1,0,'3/2']]);
  const deleted = await editor.apply([remove(a!),remove(b!)],2);
  assert.equal(deleted.declarationSelection,undefined);
  assert.deepEqual(times(editor.leaf('piano')),times(owner.sources[0]!.document));
  assert.deepEqual(await exportScoreMidi(deleted.document),await exportScoreMidi(owner));
});

test('the bar after a native repeat is reachable only on the pass that continues into it',async()=>{
  const leaf = piano('<barline location="right"><repeat direction="backward"/></barline>');
  const owner = projectFromLeaf(leaf,{currentSourceId:'piano',playback:{current:{sourceStart:'0',sourceEnd:'12'}}});
  const editor = await createScoreOwnerEditor(owner), part = read(editor.documentView()).parts[0]!.id;
  await assert.rejects(editor.apply([meter(pos(part,2,0,'4'),5)],0));
  const result = await editor.apply([meter(pos(part,2,1,'4'),5)],0);
  assert.equal(times(editor.documentView()).find(d=>d.id===result.declarationSelection)?.measureIndex,2);
  assert.deepEqual(times(editor.leaf('piano')).filter(d=>d.staff===2).map(d=>[d.measureIndex,d.offset]),[[1,'0']]);
});

test('a preceding part rebar leaves staff meter aliases at their admitted source beat',async()=>{
  const owner = projectFromLeaf(piano(),{currentSourceId:'piano'});
  owner.occurrences.push({id:'other',sourceId:'piano'});
  const editor = await createScoreOwnerEditor(owner), [first,other] = read(editor.documentView()).parts;
  const result = await editor.apply([
    {type:'set-time-signature',scope:'part',partId:first!.id,measureIndex:0,offset:'0',groups:[{beats:3,beatType:4}]},
    meter(pos(other!.id,2),5),meter(pos(first!.id,2,0,'4'),7),meter(pos(other!.id,2,1),7),
  ],0);
  assert.deepEqual(times(editor.leaf('piano')).map(d=>[d.staff,d.measureIndex,d.offset]),[[null,0,'0'],[2,0,'0'],[2,1,'1']]);
  assert.equal(times(editor.documentView()).find(d=>d.id===result.declarationSelection)?.partId,other!.id);
});

const lowerChange = '<attributes><time number="2" id="lower"><beats>5</beats><beat-type>8</beat-type></time></attributes>';
test('a cropped edge cannot overwrite a hidden meter even at a complete source barline',async()=>{
  for (const leading of [true,false]) {
    const owner = projectFromLeaf(leading ? piano(lowerChange) : piano('',lowerChange), {currentSourceId:'piano',
      playback:{current:leading ? {sourceStart:'4',sourceEnd:'8'} : {sourceStart:'0',sourceEnd:'4'}}});
    owner.occurrences.push({id:'whole',sourceId:'piano'});
    const editor = await createScoreOwnerEditor(owner), part = read(editor.documentView()).parts[0]!.id;
    const update = meter(pos(part,2,0,leading?'0':'4'),7);
    const original = times(editor.documentView()).find(d=>d.staff===2 && d.partId!==part)!;
    await assert.rejects(editor.apply([{...meter(pos(original.partId,2,1),7),declarationId:original.id},update],0));
    if (leading) {
      const inherited = times(editor.documentView()).find(d=>d.staff===2 && d.partId===part);
      assert.ok(inherited?.generated);
      await assert.rejects(editor.apply([remove(inherited.id)],0));
    }
    await assert.rejects(editor.apply([meter(pos(part,1,0,'1'),5),update],0));
    assert.deepEqual(editor.snapshot(),owner);
    assert.equal(editor.canUndo,false);
  }
});

test('deleting the visible downbeat in a batch cannot retarget its hidden closing alias',async()=>{
  const owner = projectFromLeaf(piano(lowerChange,lowerChange.replace('lower','opening')),
    {currentSourceId:'piano',playback:{current:{sourceStart:'4',sourceEnd:'8'}}});
  const editor = await createScoreOwnerEditor(owner);
  const visible = times(editor.documentView()).find(d=>d.staff===2 && !d.generated)!;
  const update = meter(pos(visible.partId,2),7);
  await assert.rejects(editor.apply([remove(visible.id),update],0));
  assert.deepEqual(editor.snapshot(),owner);
  const changed = await editor.apply([update],0);
  assert.equal(changed.declarationSelection,visible.id);
  assert.deepEqual(times(editor.leaf('piano')).filter(d=>d.staff===2).map(d=>[d.id,d.value?.groups[0]!.beats]),
    [['lower',5],['opening',7]]);
});

test('the end of an unpadded Clip cannot write into the hidden source rest',async()=>{
  const {document} = await importClipScore([{pitch:64,startTime:0,duration:1}],{title:'Tail',sourceEndBeat:5});
  const owner = projectFromLeaf(document,{currentSourceId:'take'});
  const editor = await createScoreOwnerEditor(owner), part = read(editor.documentView()).parts[0]!;
  assert.equal(part.measures[1]!.duration,'1');
  assert.equal(read(editor.leaf('take')).parts[0]!.measures[1]!.duration,'4');
  await assert.rejects(editor.apply([meter(pos(part.id,1,1,'1'),5)],0));
  assert.deepEqual(editor.snapshot(),owner);
});

test('two zero-time bars at the same beat remain independent across occurrences',async()=>{
  const leaf = importScoreDocument(piano().xml.replace('<measure number="1">',
    '<measure number="a"><attributes><staves>2</staves></attributes></measure><measure number="b"/><measure number="1">'));
  const owner = projectFromLeaf(leaf,{currentSourceId:'piano'});
  owner.occurrences.push({id:'other',sourceId:'piano'});
  const editor = await createScoreOwnerEditor(owner), [first,other] = read(editor.documentView()).parts;
  const result = await editor.apply([meter(pos(first!.id,2),5),meter(pos(other!.id,2,1),7)],0);
  assert.deepEqual(times(editor.leaf('piano')).filter(d=>d.staff===2).map(d=>[d.measureIndex,d.value?.groups[0]!.beats]),[[0,5],[1,7]]);
  assert.deepEqual(read(editor.leaf('piano')).parts,read(leaf).parts);
  assert.equal(times(editor.documentView()).find(d=>d.id===result.declarationSelection)?.measureIndex,1);
});

test('staff meter edits keep pitch and TAB requests from two visits on the same string',async()=>{
  const owner = projectFromLeaf(importScoreDocument(annotatedScore),{currentSourceId:'guitar'});
  owner.occurrences.push({id:'other',sourceId:'guitar'});
  const editor = await createScoreOwnerEditor(owner), view = read(editor.documentView());
  const [a,b] = view.parts.map(p=>view.notes.find(n=>n.partId===p.id && n.tab?.string===2)!);
  await editor.apply([{type:'set-pitch',noteId:a!.id,pitch:{step:'F',octave:3}},meter(pos(a!.partId,1),5),
    {type:'set-tab',noteId:b!.id,string:4,fret:3}],0);
  const {notes} = indexScoreView(editor.documentView(),true);
  for (const id of [a!.id,b!.id]) assert.deepEqual(notes.get(id)!.view.tab,{string:4,fret:3});
});

test('project timing hides native meters while source view retains editing, playback and portable identity',async()=>{
  const owner = projectFromLeaf(piano('',lowerChange), {currentSourceId:'piano'});
  const editor = await createScoreOwnerEditor(owner);
  const before = times(editor.documentView()).find(d=>d.staff===2)!;
  const timing = await editor.apply([{type:'set-project-meter',at:'0',groups:[{beats:3,beatType:4}]}],0);
  const full = editor.documentView(), part = read(full).parts[0]!.id;
  assert.ok(times(full).every(d=>d.staff===null));
  for (const edit of [meter(pos(part,2),5),move(before.id,pos(part,2)),remove(before.id),remove(times(full)[0]!.id)])
    await assert.rejects(editor.apply([edit],1));
  assert.deepEqual(editor.snapshot(),timing.document);
  const source = {sourceId:'piano'};
  const written = await editor.apply([move('lower',pos('P',2,0,'2'))],1,source);
  assert.equal(written.declarationSelection,'lower');
  const original = times(editor.documentView('piano')).find(d=>d.id==='lower')!;
  assert.deepEqual([original.staff,original.measureIndex,original.offset],[2,0,'2']);
  assert.deepEqual(times(editor.documentView()),times(full));
  assert.deepEqual(await exportScoreMidi(written.document),await exportScoreMidi(timing.document));
  assert.deepEqual(importPortableScore(importScoreDocument(exportScoreOwnerXml(written.document))),{...written.document,revision:0});
  await editor.apply([remove('lower')],2,source);
  assert.ok(times(editor.documentView('piano')).every(d=>d.staff===null));
});

test('an explicit project meter also replaces the playback clock of an edited imported first staff',async()=>{
  const owner = projectFromLeaf(piano('',lowerChange.replace('number="2"','number="1"').replace('lower','upper')),
    {currentSourceId:'piano'});
  owner.timing = {meter:[{id:'fixed',at:'0',groups:[{beats:2,beatType:4}]}]};
  const editor = await createScoreOwnerEditor(owner);
  const before = read(editor.documentView()).parts;
  const source = read(editor.leaf('piano')).parts;
  const result = await editor.apply([{...meter(pos('P',1,1),3),declarationId:'upper'}],0,{sourceId:'piano'});
  assert.deepEqual(read(editor.leaf('piano')).parts,source);
  assert.deepEqual(read(editor.documentView()).parts,before);
  assert.deepEqual(await exportScoreMidi(result.document),await exportScoreMidi(owner));
});

test('staff-local meter changes leave project gap bars and the next visit’s opening meters intact', async () => {
  const owner = projectFromLeaf(piano(), {currentSourceId:'piano'});
  owner.occurrences.push({id:'again',sourceId:'piano',laneId:owner.occurrences[0]!.id,at:'20'});
  const editor = await createScoreOwnerEditor(owner);
  const bars = () => read(editor.documentView()).parts[0]!.measures.map(m=>[m.at,m.duration]);
  const before = bars(), part = read(editor.documentView()).parts[0]!.id;
  const lower = await editor.apply([meter(pos(part,2,1),7)],0);
  assert.equal(lower.document.version,3);
  const projection = projectNotation(lower.document);
  const second = indexScoreView(projection.view,true).declarations.find(d=>d.view.id===projection.displayId('again','common'))!;
  assert.notEqual(second.element.getAttribute('print-object'),'no');
  const changed = await editor.apply([meter(pos(part,1,1),5)],1);
  assert.deepEqual(bars(),before);
  const declarations = times(editor.documentView());
  for (const staff of [1,2]) assert.equal(effectiveScoreDeclaration(declarations,'time-signature',pos(part,staff,5))?.staff,null);
  assert.deepEqual(await exportScoreMidi(changed.document),await exportScoreMidi(owner));
});

test('independent staff bars survive project rebar and stay editable without changing the MIDI clock', async () => {
  const project = projectFromLeaf(piano(), {currentSourceId:'piano'});
  const editor = await createScoreOwnerEditor(project);
  const timing = await editor.apply([{type:'set-project-meter',at:'0',groups:[{beats:2,beatType:4}]}],0);
  const part = read(editor.documentView()).parts[0]!.id;
  const reference = await exportScoreMidi(timing.document);
  const added = await editor.apply([{...meter(pos(part,2),6), independentBarlines:true}],1);
  const doc = editor.documentView();
  const first = times(doc).find(m=>m.staff===2)!;
  assert.equal(first.id,added.declarationSelection);
  assert.deepEqual(first.value,{groups:[{beats:6,beatType:8}],independentBarlines:true});
  assert.deepEqual(read(doc).parts[0]!.measures.map(m=>m.duration),['2','2','2','2']);
  const cuts = () => [...staffBarlines(indexScoreView(editor.documentView(),true)).values()]
    .map(bar=>[bar.get(2)?.offsets.map(n=>n.toFraction()),bar.get(2)?.hideRight]);
  assert.deepEqual(cuts(),[[[],true],[['1'],true],[[],false],[[],false]]);
  assert.deepEqual(await exportScoreMidi(added.document),reference);
  const saved = await createScoreOwnerEditor(importPortableScore(importScoreDocument(exportScoreOwnerXml(added.document))));
  assert.deepEqual(times(saved.documentView()),times(doc));
  const changed = await editor.apply([meter(pos(part,2),5)],2);
  assert.deepEqual(times(editor.leaf('piano')).find(d=>d.staff===2)?.value,{groups:[{beats:5,beatType:8}],independentBarlines:true});
  assert.deepEqual(await exportScoreMidi(changed.document),reference);
  await editor.apply([{...meter(pos(part,2),5),independentBarlines:false}],3);
  assert.equal(cuts().length,0);
  await editor.undo(4);
  assert.equal(times(editor.documentView()).find(d=>d.staff===2)?.value?.independentBarlines,true);
});

test('a native staff reset restores project bars without leaking an independent line into the next visit',async()=>{
  const project=projectFromLeaf(piano(),{currentSourceId:'piano'});
  project.occurrences.push({id:'again',sourceId:'piano',laneId:project.occurrences[0]!.id,at:'8'});
  const editor=await createScoreOwnerEditor(project);
  await editor.apply([{...meter(pos('P',2),6),independentBarlines:true},meter(pos('P',2,1),7)],0,{sourceId:'piano'});
  await editor.apply([{type:'set-project-meter',at:'0',groups:[{beats:2,beatType:4}]}],1);
  const local = times(editor.documentView()).filter(m=>m.staff===2);
  assert.deepEqual(local.map(d=>[d.measureIndex,d.value?.groups[0]?.beats,!!d.value?.independentBarlines]),
    [[0,6,true],[2,2,false],[4,6,true],[6,2,false]]);
  assert.deepEqual(times(editor.leaf('piano')).filter(m=>m.staff===2).map(d=>d.value?.groups[0]?.beats),[6,7]);
});

test('two views of one staff cannot request different barline modes in one gesture',async()=>{
  const project=projectFromLeaf(piano(),{currentSourceId:'piano'});
  project.occurrences.push({id:'again',sourceId:'piano'});
  const editor=await createScoreOwnerEditor(project);
  const [a,b]=read(editor.documentView()).parts;
  const before=editor.snapshot();
  await assert.rejects(editor.apply([{...meter(pos(a!.id,2),6),independentBarlines:true},
    {...meter(pos(b!.id,2),6),independentBarlines:false}],0));
  assert.deepEqual(editor.snapshot(),before);
});

test('a separate clef block at the downbeat leaves the staff override after the project clock', async () => {
  const xml = piano().xml.replace('<staves>', '<time id="bass" number="2"><beats>3</beats><beat-type>4</beat-type></time><staves>')
    .replace('</attributes>', '</attributes><attributes><clef number="2"><sign>F</sign><line>4</line></clef></attributes>');
  const owner = projectFromLeaf(importScoreDocument(xml),{currentSourceId:'keys'});
  const editor = await createScoreOwnerEditor(owner);
  await editor.apply([{...meter(pos('P',2),6),declarationId:'bass',independentBarlines:true}],0,{sourceId:'keys'});
  await editor.apply([{type:'set-project-meter',at:'0',groups:[{beats:2,beatType:4}]}],1);
  const written=indexScoreView(editor.documentView(),true);
  assert.deepEqual([...staffBarlines(written).values()].map(m=>m.get(2)?.hideRight),[true,true,false,false]);
});

test('independent declarations on different zero-time bars at the same beat retain separate edit addresses under a project meter',async()=>{
  const leaf=importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P">'+
    '<measure number="a"><attributes><divisions>1</divisions><time><senza-misura/></time><staves>2</staves></attributes></measure>'+
    '<measure number="b"><attributes><time><senza-misura/></time></attributes></measure>'+
    '<measure number="1"><attributes><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note><rest/><duration>4</duration></note></measure></part></score-partwise>');
  const editor=await createScoreOwnerEditor(projectFromLeaf(leaf,{currentSourceId:'keys'}));
  await editor.apply([0,1].map(i=>({...meter(pos('P',2,i),6-i),independentBarlines:true})),0,{sourceId:'keys'});
  const locals=()=>times(editor.documentView()).filter(t=>t.value?.independentBarlines);
  const initial=locals();
  assert.equal(initial.length,2);
  await editor.apply([{type:'set-project-meter',at:'0',groups:[{beats:2,beatType:4}]}],1);
  assert.deepEqual(locals(),initial);
  for(const [i,t] of initial.entries())
    await editor.apply([{...meter(pos(t.partId,t.staff!,t.measureIndex),i+3),declarationId:t.id}],i+2);
  assert.deepEqual(locals().map(t=>t.value?.groups[0]?.beats),[3,4]);
});
