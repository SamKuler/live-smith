import { printScoreLayout } from '../../src/score/layouts.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser } from '@xmldom/xmldom';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { fragmentTuningProject } from './support/fragment-tuning.js';
import { indexScoreView } from '../../src/score/index.js';
import { projectScoreLayout } from '../../src/score/layout-xml.js';
import { projectFromLeaf } from '../../src/score/project.js';
import { importClipScore } from '../../src/score/clip-source.js';

test('editor views own nested fingering addresses and retain cached default reads',async t=>{
  const {owner,sourceId,displayId}=fragmentTuningProject(),editor=await createScoreOwnerEditor(owner);
  const partId=indexScoreView(editor.documentView(),true).view.parts[0]!.id;
  await editor.apply([{type:'set-layout',layout:{id:'solo',name:'Guitar',partIds:[partId]}}],0);
  const before=editor.snapshot(),first=editor.documentView(),expected=structuredClone(first);
  const parse=DOMParser.prototype.parseFromString;
  const probe=t.mock.method(DOMParser.prototype,'parseFromString',function(this:DOMParser,...args:Parameters<typeof parse>){return Reflect.apply(parse,this,args);});
  first.sourceFingerings![displayId]!.localNoteId='unrelated';
  assert.deepEqual(editor.documentView(),expected);assert.equal(probe.mock.callCount(),0);
  for(const mode of ['written','concert'] as const) {
    const view=editor.documentView(undefined,mode,'solo'),saved=structuredClone(view);
    view.sourceFingerings![displayId]!.sourceId='other';view.sourceFingerings![displayId]!.staff=9;
    assert.deepEqual(editor.documentView(undefined,mode,'solo'),saved);
  }
  const source=editor.documentView(sourceId),xml=source.xml;source.xml='';
  assert.equal(editor.documentView(sourceId).xml,xml);assert.deepEqual(editor.snapshot(),before);
  await editor.undo(1);await editor.redo(2);
  assert.deepEqual(editor.documentView().sourceFingerings,expected.sourceFingerings);
});

test('browser full and part layouts own nested source addresses and their layout settings',async()=>{
  const {owner,displayId}=fragmentTuningProject(),editor=await createScoreOwnerEditor(owner);
  const partId=indexScoreView(editor.documentView(),true).view.parts[0]!.id;
  await editor.apply([{type:'set-layout',layout:{id:'solo',name:'Guitar',partIds:[partId]}}],0);
  const host=editor.documentView(),layouts=editor.layouts.map(printScoreLayout)!,saved=structuredClone(host),savedLayouts=structuredClone(layouts);
  for(const id of [undefined,'solo']) {
    const view=projectScoreLayout(host,layouts,id),expected=structuredClone(view);
    view.sourceFingerings![displayId]!.localNoteId='unrelated';view.page.margins.top=500;view.layout.name='Changed';
    view.layout.partIds?.push('missing');
    assert.deepEqual(projectScoreLayout(host,layouts,id),expected);
    assert.deepEqual(host,saved);assert.deepEqual(layouts,savedLayouts);
  }
});

test('browser full and named layouts return independent playback and symbol collections',async()=>{
  const input=await importClipScore([{pitch:62,startTime:0,duration:2,velocity:80}],{title:'Recorded',sourceEndBeat:2});
  const project=projectFromLeaf(input.document),editor=await createScoreOwnerEditor(project);
  await editor.apply([{type:'set-project-meter',at:'0',groups:[{beats:1,beatType:4}]}],0);
  const note=indexScoreView(input.document).view.notes.find(n=>n.kind==='pitched')!;
  await editor.apply([{type:'set-note-velocity',noteId:note.id,velocity:111}],1,{sourceId:project.sources[0]!.id});
  const partId=indexScoreView(editor.documentView(),true).view.parts[0]!.id;
  await editor.apply([{type:'set-layout',layout:{id:'solo',name:'Solo',partIds:[partId]}}],2);
  const host=editor.documentView(),saved=structuredClone(host);
  const source=editor.documentView(project.sources[0]!.id),sourceBefore=structuredClone(source);
  Object.assign(source.noteVelocities!,{[note.id]:1});
  assert.deepEqual(editor.documentView(project.sources[0]!.id),sourceBefore);
  for(const id of [undefined,'solo']) {
    const view=projectScoreLayout(host,editor.layouts.map(printScoreLayout),id),expected=structuredClone(view);
    for(const key of Object.keys(view.noteVelocities!))Object.assign(view.noteVelocities!,{[key]:1});
    for(const key of Object.keys(view.soundTieSources!))Object.assign(view.soundTieSources!,{[key]:9});
    (view.generatedSymbolIds as string[]).length=0;
    assert.deepEqual(projectScoreLayout(host,editor.layouts.map(printScoreLayout),id),expected);assert.deepEqual(host,saved);
  }
});
