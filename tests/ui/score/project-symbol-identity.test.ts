import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { importScoreDocument } from '../../../src/score/document.js';
import { importPortableScore } from '../../../src/score/project.js';
import { createScoreOwnerEditor } from '../../../src/score/editor.js';
import { indexScoreView } from '../../../src/score/index.js';
import { scoreWorkspaceState } from '../../../src/score/workspace-state.js';
import type { ScoreOwnerEdit } from '../../../src/score/types.js';
import { scoreWorkspaceHarness } from './support/workspace.js';
import { projectTieEndpoints, projectTieReadbackXml } from '../../score/support/project-tie-endpoints.js';
import { publicationWindow } from '../../app/score/support/publication-window.js';
import { readScoreDraft } from '../../../src/storage/score-drafts.js';

test('sounding search follows published readback through split heads and keeps the complete generated tie read-only',async t=>{
  const host=await publicationWindow(t,projectTieReadbackXml);
  await host.call('edit',{edits:[{type:'set-project-meter',at:'0',groups:[{beats:1,beatType:4}]}]});
  const sourceId=host.window.snapshot().workspace.sources![0]!.id;
  const partId=indexScoreView(host.window.snapshot().workspace.document,true).view.parts[0]!.id;
  await host.call('edit',{edits:[{type:'set-layout',layout:{id:'solo',name:'Clarinet',partIds:[partId]}}]});
  await host.call('live_publish_prepare',{partIds:[partId],startBeat:16,syncTempo:false});await host.confirm();
  const target=(await host.ledger())!.targets[0]!,writes={...host.writes};
  await host.call('edit',{sourceId,edits:[{type:'set-note-velocity',noteId:'held',velocity:111}]});
  const commands:ScoreOwnerEdit[][]=[];
  const h=await scoreWorkspaceHarness(t,importScoreDocument(projectTieReadbackXml),undefined,{workspace:host.window.snapshot().workspace,actions:{
    async sourceView(id,revision,pitchView,layoutId){return(await host.window.trustedOperate('source_view',{...host.params(),expectedRevision:revision,
      ...(id?{sourceId:id}:{}),...(pitchView?{pitchView}:{}),...(layoutId?{layoutId}:{})})).workspace;},
    async edit(edits,revision,pitchView,layoutId){commands.push(JSON.parse(JSON.stringify(edits)));return(await host.window.trustedOperate('edit',{
      ...host.params(),expectedRevision:revision,edits:JSON.parse(JSON.stringify(edits)),...(h.view.sourceId?{sourceId:h.view.sourceId}:{}),
      ...(pitchView?{pitchView}:{}),...(layoutId?{layoutId}:{})})).workspace;},
    async history(direction,revision){return(await host.window.trustedOperate('history',{...host.params(),expectedRevision:revision,direction,
      ...(h.view.sourceId?{sourceId:h.view.sourceId}:{})})).workspace;},
  }});
  await h.view.whenIdle();h.control('Sidebar').click();
  h.view.element.querySelector<HTMLButtonElement>('[role=tab][data-label=Project]')!.click();
  h.view.element.querySelector<HTMLButtonElement>('[data-layout-id=solo]')!.click();await h.view.whenIdle();
  h.control('Sidebar').click();await h.key('f',{ctrlKey:true});
  const field=(name:string)=>h.view.element.querySelector<HTMLInputElement|HTMLSelectElement>(`[name=score-find-${name}]`)!;
  const set=(name:string,value:string)=>{const input=field(name);input.value=value;input.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));};
  const action=(name:string)=>h.view.element.querySelector<HTMLButtonElement>(`[data-score-find-action=${name}]`)!;
  set('pitch-mode','sounding');set('minimum','D4');set('maximum','D(+0.5)4');assert.equal(action('select').disabled,true);
  const before=indexScoreView(host.window.snapshot(undefined,'written','solo').workspace.document,true);
  const generated=before.view.annotations.find(a=>a.kind==='tie'&&a.generated)!;assert.ok(generated.kind==='tie');
  const heads=before.view.notes.filter(n=>n.midiPitch===58).map(n=>n.id);
  host.created[0]!.notes.find(n=>n.pitch===58)!.pitch=62;
  await host.call('live_reload',{targetId:target.targetId});
  h.view.update(host.window.snapshot().workspace);await h.view.whenIdle();
  assert.equal(field('minimum').value,'D4');assert.equal(field('maximum').value,'D(+0.5)4');
  action('select').click();await h.view.whenIdle();assert.deepEqual(Array.from(h.view.selection()),heads);
  action('next').click();await h.view.whenIdle();assert.equal((h.dom.window.document.activeElement as HTMLElement).dataset.noteId,heads[1]);
  const approval=await host.call('live_enable');assert.equal(approval.live?.status,'review');
  const token=approval.live!.preview!.token,read=()=>readScoreDraft(host.dir,host.session.id,host.params().draftId),saved=await read();
  await h.clickAnnotation(generated.id);
  assert.equal(h.view.element.querySelector('[name=annotation-selection]'),null);
  const start=h.view.element.querySelector<HTMLSelectElement>('[name=symbol-start]')!,end=h.view.element.querySelector<HTMLSelectElement>('[name=symbol-end]')!;
  assert.deepEqual([start.value,end.value],heads);assert.ok(start.disabled&&end.disabled);
  assert.equal(h.control('Apply annotation').disabled,true);assert.equal(h.control('Delete annotation').disabled,true);
  h.control('Apply annotation').click();await h.key('Delete');await h.key('Backspace');
  assert.deepEqual(commands,[]);assert.deepEqual(await read(),saved);assert.equal(host.window.snapshot().live!.preview!.token,token);
  assert.equal(h.decoration().annotationId,generated.id);h.control('Cancel annotation').click();await h.view.whenIdle();
  h.control('Sidebar').click();const picker=h.view.element.querySelector<HTMLSelectElement>('[name=score-source]')!;
  picker.value=sourceId;picker.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));await h.view.whenIdle();
  await h.clickAnnotation('native-start');assert.equal(h.control('Delete annotation').disabled,false);
  h.control('Delete annotation').click();await h.view.whenIdle();assert.deepEqual(commands,[[{type:'delete-annotation',annotationId:'native-start'}]]);
  assert.equal(indexScoreView(host.window.snapshot(sourceId).workspace.document,true).view.annotations.some(a=>a.id==='native-start'),false);
  h.control('Undo').click();await h.view.whenIdle();assert.equal(indexScoreView(host.window.snapshot(sourceId).workspace.document,true).view.annotations.some(a=>a.id==='native-start'),true);
  h.control('Redo').click();await h.view.whenIdle();assert.equal(indexScoreView(host.window.snapshot(sourceId).workspace.document,true).view.annotations.some(a=>a.id==='native-start'),false);
  assert.deepEqual(host.writes,writes);
});

test('project tie selection opens one read-only relationship while native deletion and history remain available',async t=>{
  const xml=await readFile(new URL('../../score/fixtures/project-rebar-generated-tie-v2.musicxml',import.meta.url),'utf8');
  const owner=importPortableScore(importScoreDocument(xml));assert.ok(owner.version===3);
  const editor=await createScoreOwnerEditor(owner), before=editor.snapshot();
  const commands:ScoreOwnerEdit[][]=[];
  const state=()=>scoreWorkspaceState(editor);
  const h=await scoreWorkspaceHarness(t,owner.sources[0]!.document,undefined,{workspace:state(),actions:{
    async sourceView(id,_revision,pitchView,layoutId){return scoreWorkspaceState(editor,id,pitchView,layoutId);},
    async edit(edits,revision,pitchView,layoutId){commands.push(JSON.parse(JSON.stringify(edits)));await editor.apply(JSON.parse(JSON.stringify(edits)),revision,{...(pitchView?{pitchView}:{}),...(layoutId?{layoutId}:{})});return state();},
    async history(direction,revision){await editor[direction](revision);return state();},
  }});
  await h.view.whenIdle();
  const annotations=indexScoreView(editor.documentView(),true).view.annotations;
  const generated=annotations.find(a=>a.kind==='tie'&&a.generated)!;
  assert.ok(generated.kind==='tie');
  await h.clickAnnotation(generated.id);
  assert.equal(h.view.element.querySelector('[name=annotation-selection]'),null);
  const start=h.view.element.querySelector<HTMLSelectElement>('[name=symbol-start]')!,end=h.view.element.querySelector<HTMLSelectElement>('[name=symbol-end]')!;
  assert.ok('noteId' in generated.start&&'noteId' in generated.end);
  assert.equal(start.value,generated.start.noteId);assert.equal(end.value,generated.end.noteId);
  assert.ok(start.disabled&&end.disabled);
  assert.equal(h.control('Apply annotation').disabled,true);
  assert.equal(h.control('Delete annotation').disabled,true);
  h.control('Apply annotation').click(); await h.key('Delete'); await h.key('Backspace');
  assert.deepEqual(commands,[]);assert.deepEqual(editor.snapshot(),before);
  assert.equal(h.decoration().annotationId,generated.id);
  h.control('Cancel annotation').click();await h.view.whenIdle();
  assert.equal(h.dom.window.document.activeElement,h.view.element.querySelector('[data-canvas]'));
  const native=annotations.find(a=>a.kind==='tie'&&!a.generated)!;
  await h.clickAnnotation(native.id);
  assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=symbol-start]')!.disabled,false);
  assert.equal(h.control('Delete annotation').disabled,false);
  h.control('Delete annotation').click();await h.view.whenIdle();
  assert.deepEqual(commands,[[{type:'delete-annotation',annotationId:native.id}]]);
  assert.equal(indexScoreView(editor.documentView(),true).view.annotations.some(a=>a.id===native.id),false);
  h.control('Undo').click();await h.view.whenIdle();
  assert.deepEqual(editor.snapshot(),{...before,revision:2});
  assert.equal(indexScoreView(editor.documentView(),true).view.annotations.find(a=>a.id===generated.id)?.generated,true);
  h.control('Redo').click();await h.view.whenIdle();
  assert.equal(indexScoreView(editor.documentView(),true).view.annotations.some(a=>a.id===native.id),false);
});

test('native orphan pairing excludes generated partners while generated endpoint inspection remains read-only',async t=>{
  const project=projectTieEndpoints('mismatched'),editor=await createScoreOwnerEditor(project);
  await editor.apply([{type:'set-project-meter',at:'0',groups:[{beats:1,beatType:4}]}],0);
  const before=editor.snapshot(),commands:ScoreOwnerEdit[][]=[];
  const state=()=>scoreWorkspaceState(editor);
  const h=await scoreWorkspaceHarness(t,project.sources[0]!.document,undefined,{workspace:state(),actions:{
    async edit(edits,revision){commands.push(JSON.parse(JSON.stringify(edits)));await editor.apply(JSON.parse(JSON.stringify(edits)),revision);return state();},
    async history(direction,revision){await editor[direction](revision);return state();},
  }});
  await h.view.whenIdle();
  const endpoints=indexScoreView(editor.documentView(),true).view.annotations.filter(a=>a.kind==='endpoint');
  const generated=endpoints.find(a=>a.generated)!,native=endpoints.find(a=>!a.generated)!;
  assert.ok(generated&&native);
  await h.clickAnnotation(native.id);
  const start=h.view.element.querySelector<HTMLSelectElement>('[name=annotation-start-endpoint]')!;
  const end=h.view.element.querySelector<HTMLSelectElement>('[name=annotation-end-endpoint]')!;
  assert.deepEqual([...start.options].map(option=>option.value),['']);
  assert.equal(start.value,''); assert.equal(end.value,native.id);
  assert.equal(h.control('Apply annotation').disabled,true);
  h.control('Apply annotation').click();await h.view.whenIdle();
  assert.deepEqual(commands,[]);assert.deepEqual(editor.snapshot(),before);
  h.control('Cancel annotation').click();await h.view.whenIdle();
  await h.clickAnnotation(generated.id);
  const generatedStart=h.view.element.querySelector<HTMLSelectElement>('[name=annotation-start-endpoint]')!;
  assert.equal(generatedStart.value,generated.id);assert.equal(generatedStart.disabled,true);
  assert.equal(h.control('Apply annotation').disabled,true);assert.equal(h.control('Delete endpoint').disabled,true);
  assert.equal(h.decoration().annotationId,generated.id);
  await h.key('Delete');assert.deepEqual(commands,[]);assert.deepEqual(editor.snapshot(),before);
});

test('native unpaired endpoints remain selectable and repair through the shared workspace with undo and redo',async t=>{
  const source=projectTieEndpoints('mismatched').sources[0]!.document;
  const h=await scoreWorkspaceHarness(t,source);await h.view.whenIdle();
  await h.clickAnnotation('native-stop');
  const start=h.view.element.querySelector<HTMLSelectElement>('[name=annotation-start-endpoint]')!;
  assert.equal(h.control('Apply annotation').disabled,true);
  start.value='native-start';start.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
  assert.equal(h.control('Apply annotation').disabled,false);
  h.control('Apply annotation').click();await h.view.whenIdle();
  assert.equal(h.calls.length,1);
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls[0]!.edits)),[{type:'resolve-annotation-span',kind:'tie',startEndpointId:'native-start',endEndpointId:'native-stop',continueEndpointIds:[]}]);
  const after=indexScoreView(h.editor.documentView(),true).view.annotations;
  assert.equal(after.length,1);assert.equal(after[0]!.kind,'tie');
  h.control('Undo').click();await h.view.whenIdle();assert.equal(h.editor.snapshot().xml,source.xml);
  h.control('Redo').click();await h.view.whenIdle();assert.equal(indexScoreView(h.editor.documentView(),true).view.annotations[0]!.kind,'tie');
});
