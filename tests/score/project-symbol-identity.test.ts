import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { Buffer } from 'node:buffer';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { importScoreDocument } from '../../src/score/document.js';
import { indexScoreView } from '../../src/score/index.js';
import { appendScoreSource, exportScoreOwnerXml, importPortableScore, projectFromLeaf } from '../../src/score/project.js';
import { projectNotation } from '../../src/score/project-notation.js';
import { exportProjectMidi } from '../../src/score/midi-export-mixed.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { compressMusicXml } from '../../src/score/mxl-export.js';
import { importScoreFile } from '../../src/score/files.js';
import { child, parseMusicXml, serializeMusicXml } from '../../src/score/xml.js';
import type { SpanAnnotation } from '../../src/score/annotation-types.js';
import { projectTieEndpoints } from './support/project-tie-endpoints.js';
import { projectScoreLayout } from '../../src/score/layout-xml.js';

const held = importScoreDocument(`<score-partwise version="4.0"><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list>
<part id="P"><measure number="1"><attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
<note id="held"><pitch><step>D</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>half</type></note></measure></part></score-partwise>`);

test('generated symbol and recorded playback metadata stay isolated across cached full and named views',async()=>{
  const capture=await importClipScore([{pitch:62,startTime:0,duration:2,velocity:87}],{title:'Recorded phrase',grid:'1/16',sourceEndBeat:2});
  const project=appendScoreSource(capture.document,capture.document),editor=await createScoreOwnerEditor(project);
  await editor.apply([{type:'set-project-meter',at:'0',groups:[{beats:1,beatType:4}]}],0);
  const native=indexScoreView({xml:project.sources[0]!.document.xml}).view.notes.find(n=>n.kind==='pitched')!.id;
  await editor.apply([{type:'set-note-velocity',noteId:native,velocity:111}],1,{sourceId:project.sources[0]!.id});
  const partId=indexScoreView(editor.documentView(),true).view.parts[0]!.id;
  await editor.apply([{type:'set-layout',layout:{id:'solo',name:'Solo',partIds:[partId]}}],2);
  const original=editor.snapshot(),full=editor.documentView(),named=editor.documentView(undefined,'written','solo');
  const visible=indexScoreView(named,true).view.notes.filter(n=>n.kind==='pitched').map(n=>n.id);
  assert.equal(visible.length,2);
  const fields=(view:typeof full)=>({symbols:view.generatedSymbolIds,velocities:view.noteVelocities,ties:view.soundTieSources});
  const before=structuredClone(fields(full)),beforeNamed=structuredClone(fields(named));
  assert.ok(full.generatedSymbolIds!.length>named.generatedSymbolIds!.length);
  assert.deepEqual(visible.map(id=>[named.noteVelocities?.[id],named.soundTieSources?.[id]]),[[111,'recorded'],[111,'recorded']]);
  const projected=projectScoreLayout(full,editor.layouts,'solo');
  assert.deepEqual(fields(projected),beforeNamed);
  for(const view of [full,named,projected]) {
    (view.generatedSymbolIds as string[]).length=0;
    Object.assign(view.noteVelocities!,{[visible[0]!]:1});Object.assign(view.soundTieSources!,{[visible[0]!]:9});
  }
  assert.deepEqual(fields(editor.documentView()),before);
  assert.deepEqual(fields(editor.documentView(undefined,'written','solo')),beforeNamed);
  assert.deepEqual(editor.snapshot(),original);
  await editor.undo(3);await editor.redo(4);
  assert.deepEqual(fields(editor.documentView()),before);
  assert.deepEqual(fields(editor.documentView(undefined,'written','solo')),beforeNamed);
});

test('project rebar gives its generated tie one stable visible identity and read-only native capability', async () => {
  const project = projectFromLeaf(held), editor = await createScoreOwnerEditor(project);
  await editor.apply([{type:'set-project-meter', at:'0', groups:[{beats:1,beatType:4}]}],0);
  const view = editor.documentView(), indexed = indexScoreView(view,true);
  assert.equal(indexed.view.annotations.length,1);
  const tie = indexed.view.annotations[0]!;
  assert.equal(tie.kind,'tie');
  assert.ok(tie.id);
  assert.ok('endpoints' in tie);
  assert.equal(new Set(tie.endpoints.map(endpoint => endpoint.id)).size,2);
  assert.ok(tie.endpoints.every(endpoint => !!endpoint.id && endpoint.spanId === tie.id));
  assert.deepEqual(tie.editableFields,[]);
  assert.equal(tie.generated,true);
  const snapshot=editor.snapshot(); assert.ok(snapshot.version===3);
  const projection=projectNotation(snapshot);
  assert.ok(tie.endpoints.every(endpoint=>!projection.sourceNode(endpoint.id)));
  assert.deepEqual(snapshot.sources,project.sources);
  const original=editor.documentView(project.sources[0]!.id);
  assert.equal(original.xml,project.sources[0]!.document.xml);
  assert.equal(indexScoreView(original,true).view.annotations.length,0);
  const ids=[...view.generatedSymbolIds!];
  (view.generatedSymbolIds as string[]).length=0;
  assert.deepEqual(editor.documentView().generatedSymbolIds,ids);
  assert.deepEqual(indexScoreView(editor.documentView(),true).view.annotations,indexed.view.annotations);
  const beforeMidi=await exportProjectMidi(snapshot,{});
  for (const edit of [
    {type:'delete-annotation' as const,annotationId:tie.id},
    {type:'update-annotation' as const,annotationId:tie.id,change:{kind:'tie' as const,endNoteId:indexed.view.notes[0]!.id}},
    {type:'delete-annotation-endpoint' as const,endpointId:tie.endpoints[1]!.id},
  ]) {
    await assert.rejects(editor.apply([edit],snapshot.revision),/projected symbol/);
    assert.deepEqual(editor.snapshot(),snapshot);
  }
  assert.deepEqual(await exportProjectMidi(editor.snapshot() as typeof snapshot,{}),beforeMidi);
  assert.equal(editor.canUndo,true); assert.equal(editor.canRedo,false);
});

test('project identities survive pitch and named views, repeated occurrences, meter changes and crops',async()=>{
  const project=appendScoreSource(held,held), first=project.occurrences[0]!;
  project.occurrences.push({...first,id:'repeat',at:'2',laneId:first.id});
  const editor=await createScoreOwnerEditor(project);
  await editor.apply([{type:'set-project-meter',at:'0',groups:[{beats:1,beatType:4}]}],0);
  const initial=indexScoreView(editor.documentView(),true);
  const spans=initial.view.annotations.filter((a):a is SpanAnnotation=>a.kind==='tie');
  assert.equal(spans.length,3);
  const allEndpoints=spans.flatMap(span=>span.endpoints.map(endpoint=>endpoint.id));
  assert.equal(new Set(allEndpoints).size,6);
  assert.ok(allEndpoints.every(Boolean));
  const part=initial.view.parts[0]!.id;
  await editor.apply([{type:'set-layout',layout:{id:'piano',name:'Piano',partIds:[part]}}],1);
  const snapshot=editor.snapshot(), before=JSON.stringify(snapshot);
  assert.ok(snapshot.version===3);
  const midi=await exportProjectMidi(snapshot,{}), xml=exportScoreOwnerXml(snapshot);
  const withoutOrder=(annotations:typeof initial.view.annotations)=>annotations.map(a=>'endpoints' in a?{...a,endpoints:a.endpoints.map(({xmlOrder,...endpoint})=>endpoint)}:a);
  for(const mode of ['written','concert'] as const) {
    const full=indexScoreView(editor.documentView(undefined,mode),true).view;
    assert.deepEqual(withoutOrder(full.annotations),withoutOrder(initial.view.annotations));
    const view=editor.documentView(undefined,mode,'piano'), named=indexScoreView(view,true).view;
    assert.deepEqual(withoutOrder(named.annotations),withoutOrder(full.annotations.filter(a=>a.position.partId===part)));
    assert.deepEqual(new Set(view.generatedSymbolIds),new Set(named.annotations.flatMap(a=>'endpoints' in a?a.endpoints.map(e=>e.id):a.generated?[a.id]:[])));
  }
  assert.equal(JSON.stringify(editor.snapshot()),before);
  assert.deepEqual(await exportProjectMidi(editor.snapshot() as typeof snapshot,{}),midi);
  assert.equal(exportScoreOwnerXml(editor.snapshot()),xml);
  const roundtrip=importPortableScore(importScoreFile(compressMusicXml(Buffer.from(xml)),'score.mxl'));
  assert.deepEqual(roundtrip,{...snapshot,revision:0});

  await editor.apply([{type:'set-project-meter',at:'0',groups:[{beats:2,beatType:4}]}],snapshot.revision);
  assert.equal(indexScoreView(editor.documentView(),true).view.annotations.filter(a=>a.kind==='tie').length,0);
  await editor.undo(editor.snapshot().revision);
  assert.deepEqual(indexScoreView(editor.documentView(),true).view.annotations,initial.view.annotations);
  const cropped=projectFromLeaf(held,{playback:{current:{sourceStart:'1/2',sourceEnd:'2',playLength:'3',repeatFrom:'1/2'}}});
  const cut=await createScoreOwnerEditor(cropped);
  await cut.apply([{type:'set-project-meter',at:'0',groups:[{beats:1,beatType:4}]}],0);
  const visible=indexScoreView(cut.documentView(),true).view.annotations;
  assert.ok(visible.length>=2);
  assert.ok(visible.every(a=>a.kind==='tie'&&a.generated&&a.editableFields.length===0));
  assert.equal(new Set(visible.map(a=>a.id)).size,visible.length);
  assert.deepEqual(indexScoreView(cut.documentView(),true).view.annotations,visible);
});

test('generated notation retains captured Clip bindings, source music and complete MIDI on every read',async()=>{
  const clip=await importClipScore([{pitch:62,startTime:0,duration:2,velocity:87,releaseVelocity:28,probability:1}],{title:'Held',grid:'1/16',sourceEndBeat:2});
  const project=projectFromLeaf(clip.document),editor=await createScoreOwnerEditor(project);
  await editor.apply([{type:'set-project-meter',at:'0',groups:[{beats:1,beatType:4}]}],0);
  const snapshot=editor.snapshot();assert.ok(snapshot.version===3);
  const before=await exportProjectMidi(snapshot,{});
  for(let i=0;i<3;i++) {
    const projected=indexScoreView(editor.documentView(),true);
    assert.equal(projected.view.annotations.filter(a=>a.kind==='tie').length,1);
    assert.deepEqual(editor.snapshot(),snapshot);
    assert.deepEqual((editor.snapshot() as typeof snapshot).sources,project.sources);
    assert.deepEqual(await exportProjectMidi(editor.snapshot() as typeof snapshot,{}),before);
  }
});

test('native tie endpoints remain writable after rebar and retain their source identity through history',async()=>{
  const source=importScoreDocument(held.xml.replace('</measure>',
    '<note id="next"><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note><note id="last"><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note></measure>'));
  const editor=await createScoreOwnerEditor(projectFromLeaf(source));
  let notes=indexScoreView(editor.documentView(),true).view.notes;
  const inserted=await editor.apply([{type:'insert-annotation',annotation:{kind:'tie',startNoteId:notes[0]!.id,endNoteId:notes[1]!.id}}],0);
  await editor.apply([{type:'set-project-meter',at:'0',groups:[{beats:1,beatType:4}]}],inserted.document.revision);
  const snapshot=editor.snapshot();assert.ok(snapshot.version===3);
  const index=indexScoreView(editor.documentView(),true),ties=index.view.annotations.filter((a):a is SpanAnnotation=>a.kind==='tie');
  assert.equal(ties.length,2);
  const native=ties.find(a=>!a.generated)!;assert.ok(native);
  const projection=projectNotation(snapshot);
  assert.ok(native.endpoints.every(e=>projection.sourceNode(e.id)));
  assert.deepEqual(native.editableFields,['startNoteId','endNoteId']);
  notes=index.view.notes;
  const originalMidi=await exportProjectMidi(snapshot,{});
  const moved=await editor.apply([{type:'update-annotation',annotationId:native.id,change:{kind:'tie',startNoteId:notes[2]!.id,endNoteId:notes[3]!.id}}],snapshot.revision);
  const changed=indexScoreView(editor.documentView(),true).view.annotations.find(a=>a.id===native.id)!;
  assert.ok(changed.kind==='tie');assert.deepEqual(changed.start,{noteId:notes[2]!.id});assert.deepEqual(changed.end,{noteId:notes[3]!.id});
  await editor.undo(moved.document.revision);
  assert.deepEqual((editor.snapshot() as typeof snapshot).sources,snapshot.sources);
  assert.deepEqual(await exportProjectMidi(editor.snapshot() as typeof snapshot,{}),originalMidi);
  await editor.redo(editor.snapshot().revision);
  const removed=await editor.apply([{type:'delete-annotation',annotationId:native.id}],editor.snapshot().revision);
  assert.equal(indexScoreView(editor.documentView(),true).view.annotations.filter(a=>!a.generated).length,0);
  await editor.undo(removed.document.revision);
  assert.deepEqual((editor.snapshot() as typeof snapshot).sources,(moved.document as typeof snapshot).sources);
});

test('true unpaired native endpoints retain their diagnosis and deletion route',async()=>{
  const source=importScoreDocument(held.xml.replace('<voice>','<tie type="stop"/><voice>').replace('</note>','<notations><tied id="orphan" type="stop"/></notations></note>'));
  const editor=await createScoreOwnerEditor(projectFromLeaf(source));
  const endpoint=indexScoreView(editor.documentView(),true).view.annotations[0]!;
  assert.equal(endpoint.kind,'endpoint');assert.equal(endpoint.generated,undefined);
  assert.ok(endpoint.diagnostics.length>0);
  const before=editor.snapshot();
  await editor.apply([{type:'delete-annotation-endpoint',endpointId:endpoint.id}],0);
  assert.equal(indexScoreView(editor.documentView(),true).view.annotations.length,0);
  await editor.undo(editor.snapshot().revision);
  assert.deepEqual(editor.snapshot(),{...before,revision:2});
});

test('a mixed native/generated tie across a shared bar gap stays read-only through direct edit admission',async()=>{
  const cue=(id:string,edge:'start'|'stop')=>`<note id="${id}"><cue/><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><notations><tied id="native-${edge}" type="${edge}"/></notations></note>`;
  const leaf=importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Solo</part-name></score-part><score-part id="Q"><part-name>Conductor</part-name></score-part></part-list>
    <part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes>${cue('a','start')}</measure><measure number="2">${cue('b','stop')}</measure></part>
    <part id="Q"><measure number="1"><attributes><divisions>1</divisions></attributes><note id="r"><rest/><duration>2</duration></note></measure><measure number="2"><note id="s"><rest/><duration>1</duration></note></measure></part></score-partwise>`);
  const editor=await createScoreOwnerEditor(projectFromLeaf(leaf));
  await editor.apply([{type:'set-project-meter',at:'0',groups:[{beats:1,beatType:4}]}],0);
  const snapshot=editor.snapshot();assert.ok(snapshot.version===3);
  const projected=projectNotation(snapshot),index=indexScoreView(editor.documentView(),true);
  const ties=index.view.annotations.filter((a):a is SpanAnnotation=>a.kind==='tie');
  assert.equal(ties.length,2);
  assert.ok(ties.every(tie=>tie.generated&&tie.editableFields.length===0));
  const mixed=ties.find(tie=>projected.sourceNode(tie.id))!;assert.ok(mixed);
  assert.equal(mixed.endpoints.filter(endpoint=>!!projected.sourceNode(endpoint.id)).length,1);
  const midi=await exportProjectMidi(snapshot,{});
  for(const change of [
    {type:'delete-annotation' as const,annotationId:mixed.id},
    {type:'update-annotation' as const,annotationId:mixed.id,change:{kind:'tie' as const,startNoteId:index.view.notes[0]!.id}},
  ]) {
    await assert.rejects(editor.apply([{type:'set-part-name',partId:index.view.parts[0]!.id,name:'Discard'},change],snapshot.revision),/projected symbol/);
    assert.deepEqual(editor.snapshot(),snapshot);
  }
  assert.deepEqual(await exportProjectMidi(editor.snapshot() as typeof snapshot,{}),midi);
});

test('baseline version 2 bodies reopen as V3 through XML and MXL while authored changes keep strict reconciliation',async()=>{
  const xml=await readFile(new URL('./fixtures/project-rebar-generated-tie-v2.musicxml',import.meta.url),'utf8');
  const document=parseMusicXml(xml,true),marks=Array.from(document.getElementsByTagName('tied'));
  assert.equal(marks.filter(mark=>!mark.hasAttribute('id')).length,2);
  const restored=importPortableScore(importScoreDocument(xml));assert.ok(restored.version===3);
  assert.deepEqual(importPortableScore(importScoreFile(compressMusicXml(Buffer.from(xml)),'baseline.mxl')),restored);
  const editor=await createScoreOwnerEditor(restored);
  const view=indexScoreView(editor.documentView(),true).view;
  assert.equal(view.annotations.length,2);
  assert.equal(view.annotations.filter(a=>a.generated).length,1);
  assert.deepEqual(importPortableScore(importScoreDocument(exportScoreOwnerXml(restored))),restored);
  const originalMidi=await exportProjectMidi(restored,{});
  assert.deepEqual(await exportProjectMidi(importPortableScore(importScoreFile(compressMusicXml(Buffer.from(exportScoreOwnerXml(restored))),'current.mxl')) as typeof restored,{}),originalMidi);

  const changed=(change:(body:ReturnType<typeof parseMusicXml>)=>void)=>{const body=parseMusicXml(xml,true);change(body);return importPortableScore(importScoreDocument(serializeMusicXml(body)));};
  assert.notEqual(changed(body=>body.getElementsByTagName('tied')[0]!.setAttribute('id','foreign')).version,3);
  assert.notEqual(changed(body=>body.getElementsByTagName('tied')[2]!.setAttribute('id','different-native')).version,3);
  for(const [name,value] of [['type','stop'],['number','2']] as const)
    assert.notEqual(changed(body=>body.getElementsByTagName('tied')[0]!.setAttribute(name,value)).version,3);
  const edited=changed(body=>{for(const note of Array.from(body.getElementsByTagName('note')).slice(0,2)) child(child(note,'pitch')!,'step')!.textContent='F';});
  assert.ok(edited.version===3);
  assert.equal(indexScoreView({xml:edited.sources[0]!.document.xml}).view.notes[0]!.pitch?.step,'F');
  assert.notDeepEqual(await exportProjectMidi(edited,{}),originalMidi);
});

for (const mode of ['both','start','mismatched'] as const) test(`project ${mode} endpoint writes respect the displayed relation and retain the entire rejected batch`,async()=>{
  const editor=await createScoreOwnerEditor(projectTieEndpoints(mode));
  await editor.apply([{type:'set-project-meter',at:'0',groups:[{beats:1,beatType:4}]}],0);
  const before=editor.snapshot(); assert.ok(before.version===3);
  const projection=projectNotation(before),index=indexScoreView(editor.documentView(),true);
  const spans=index.view.annotations.filter((a):a is SpanAnnotation=>a.kind==='tie'&&!!a.generated);
  assert.ok(spans.length>0);
  const nativeMembers=spans.flatMap(span=>span.endpoints.filter(e=>projection.sourceNode(e.id)).map(e=>e.id));
  assert.ok(nativeMembers.includes('occ-native-start'));
  const edits:import('../../src/score/types.js').ScoreEdit[]=[...nativeMembers.map(endpointId=>({type:'delete-annotation-endpoint' as const,endpointId})),
    ...(mode==='start'?[]:[{type:'resolve-annotation-span' as const,kind:'tie' as const,startEndpointId:'occ-native-start',endEndpointId:'occ-native-stop',continueEndpointIds:[]}])];
  const history=[editor.canUndo,editor.canRedo],midi=await exportProjectMidi(before,{});
  for(const edit of edits) {
    await assert.rejects(editor.apply([{type:'set-part-name',partId:index.view.parts[0]!.id,name:'Discard'},edit],before.revision),/projected symbol/);
    assert.deepEqual(editor.snapshot(),before);
    assert.deepEqual([editor.canUndo,editor.canRedo],history);
    assert.deepEqual(await exportProjectMidi(editor.snapshot() as typeof before,{}),midi);
  }
  const local:import('../../src/score/types.js').ScoreEdit=mode==='both'?{type:'delete-annotation',annotationId:'native-start'}:
    mode==='start'?{type:'delete-annotation-endpoint',endpointId:'native-start'}:
      {type:'resolve-annotation-span',kind:'tie',startEndpointId:'native-start',endEndpointId:'native-stop',continueEndpointIds:[]};
  await editor.apply([local],before.revision,{sourceId:'source'});
  assert.notDeepEqual((editor.snapshot() as typeof before).sources,before.sources);
  await editor.undo(editor.snapshot().revision);
  assert.deepEqual((editor.snapshot() as typeof before).sources,before.sources);
});

for(const mode of ['stop','neither'] as const) test(`project ${mode} endpoint controls preserve native orphan editing`,async()=>{
  const editor=await createScoreOwnerEditor(projectTieEndpoints(mode));
  await editor.apply([{type:'set-project-meter',at:'0',groups:[{beats:1,beatType:4}]}],0);
  const before=editor.snapshot(),index=indexScoreView(editor.documentView(),true);
  assert.ok(index.view.annotations.every(a=>!a.generated));
  if(mode==='neither') {assert.equal(index.view.annotations.length,0);return;}
  const orphan=index.view.annotations[0]!;assert.equal(orphan.kind,'endpoint');
  await editor.apply([{type:'delete-annotation-endpoint',endpointId:orphan.id}],before.revision);
  assert.equal(indexScoreView(editor.documentView(),true).view.annotations.length,0);
  await editor.undo(editor.snapshot().revision);
  assert.deepEqual(editor.snapshot(),{...before,revision:before.revision+2});
});
