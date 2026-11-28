import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSession } from '../../../src/storage/sessions.js';
import { createScoreArtifactToolset } from '../../../src/app/score/artifact-tools.js';
import { createHostAbortController } from '../../../src/runtime/host.js';
import type { ScoreAnnotation } from '../../../src/score/annotation-types.js';
import { listScoreArtifacts, readScoreArtifact } from '../../../src/storage/score-artifacts.js';
import { projectTieEndpoints } from '../../score/support/project-tie-endpoints.js';
import { createScoreOwnerEditor } from '../../../src/score/editor.js';
import { exportScoreOwnerXml } from '../../../src/score/project.js';
import type { ScoreEdit } from '../../../src/score/types.js';
import { projectTieReadbackXml } from '../../score/support/project-tie-endpoints.js';
import { publicationWindow } from './support/publication-window.js';
import { indexScoreView } from '../../../src/score/index.js';
import { readScoreDraft, readScoreOriginal } from '../../../src/storage/score-drafts.js';
import { projectScoreNotes } from '../../../src/score/note-performance.js';

test('published pitch readback retains meter-cut symbol identity, isolated view metadata and model endpoint admission',async t=>{
  const h=await publicationWindow(t,projectTieReadbackXml);
  await h.call('edit',{edits:[{type:'set-project-meter',at:'0',groups:[{beats:1,beatType:4}]}]});
  const sourceId=h.window.snapshot().workspace.sources![0]!.id;
  const partId=indexScoreView(h.window.snapshot().workspace.document,true).view.parts[0]!.id;
  await h.call('edit',{edits:[{type:'set-layout',layout:{id:'solo',name:'Clarinet',partIds:[partId]}}]});
  await h.call('live_publish_prepare',{partIds:[partId],startBeat:16,syncTempo:false});await h.confirm();
  const target=(await h.ledger())!.targets[0]!,writes={...h.writes};assert.equal(target.sourceId,undefined);
  await h.call('edit',{sourceId,edits:[{type:'set-note-velocity',noteId:'held',velocity:111},{type:'set-note-velocity',noteId:'other-held',velocity:79}]});
  const read=()=>readScoreDraft(h.dir,h.session.id,h.params().draftId),before=await read(),original=await readScoreOriginal(h.dir,h.session.id,h.params().draftId);
  const view=()=>h.window.snapshot(undefined,'written','solo').workspace.document;
  const beforeIndex=indexScoreView(view(),true),generated=beforeIndex.view.annotations.find(a=>a.kind==='tie'&&a.generated)!;
  assert.ok(generated.kind==='tie');
  const heads=beforeIndex.view.notes.filter(n=>n.midiPitch===58).map(n=>n.id);
  assert.equal(heads.length,2);assert.deepEqual(generated.editableFields,[]);
  const native=beforeIndex.view.annotations.find(a=>a.kind==='tie'&&!a.generated)!;assert.ok(native.kind==='tie');
  h.created[0]!.notes.find(n=>n.pitch===58)!.pitch=62;
  await h.call('live_reload',{targetId:target.targetId});
  const merged=await read();assert.equal(merged.document.revision,before.document.revision+1);assert.ok(merged.document.version===3);
  const current=view(),index=indexScoreView(current,true),span=index.view.annotations.find(a=>a.id===generated.id)!;
  assert.ok(span.kind==='tie');assert.equal(span.generated,true);
  assert.deepEqual(span.endpoints.map(e=>e.id),generated.endpoints.map(e=>e.id));
  assert.deepEqual(index.view.notes.filter(n=>n.midiPitch===62).map(n=>n.id),heads);
  assert.deepEqual(heads.map(id=>current.noteVelocities?.[id]),[111,111]);
  assert.equal(current.soundTieSources,undefined);
  assert.deepEqual(new Set(current.generatedSymbolIds),new Set(span.endpoints.map(e=>e.id)));
  assert.ok(Object.keys(current.noteVelocities!).every(id=>index.notes.has(id)));
  const metadata={symbols:[...current.generatedSymbolIds!],velocities:{...current.noteVelocities}};
  (current.generatedSymbolIds as string[]).length=0;
  Object.assign(current.noteVelocities!,{[heads[0]!]:1});
  assert.deepEqual({symbols:view().generatedSymbolIds,velocities:view().noteVelocities},metadata);
  const whole=h.window.snapshot().workspace.document;
  assert.ok(whole.generatedSymbolIds!.length>metadata.symbols.length);
  assert.ok(Object.values(whole.noteVelocities!).includes(79));
  assert.equal(h.window.snapshot(sourceId).workspace.document.generatedSymbolIds,undefined);
  assert.deepEqual((await projectScoreNotes(merged.document.sources[0]!.document,{parts:new Set(['P'])})).notes.map(n=>[n.pitch,n.velocity]),[[62,111],[65,80]]);
  await h.call('history',{direction:'undo'});
  assert.deepEqual(indexScoreView(view(),true).view.notes.filter(n=>n.midiPitch===58).map(n=>n.id),heads);
  assert.equal(indexScoreView(view(),true).view.annotations.find(a=>a.id===generated.id)?.generated,true);
  await h.call('history',{direction:'redo'});
  const restored=await read();
  const tools=createScoreArtifactToolset({storageDirectory:h.dir,sessionId:h.session.id,projectKey:'score',signal:createHostAbortController().signal,
    actor:{kind:'model',profileId:'profile',model:'composer'},assertLiveSetCurrent(){}});
  const call=(name:string,args:unknown)=>tools.callTool({id:'readback-symbol',name,arguments:JSON.stringify(args)});
  const saved=await call('save_score_artifact',{label:'Read-back project',xml:exportScoreOwnerXml(restored.document)});assert.ok(!saved.failed,saved.content);
  const artifactRef=saved.artifacts![0]!.id,versions=await listScoreArtifacts(h.dir,h.session.id),artifact=await readScoreArtifact(h.dir,h.session.id,artifactRef);
  const operations:ScoreEdit[]=[
    {type:'delete-annotation',annotationId:span.id},
    {type:'update-annotation',annotationId:span.id,change:{kind:'tie',endNoteId:index.view.notes[3]!.id}},
    ...span.endpoints.map(e=>({type:'delete-annotation-endpoint' as const,endpointId:e.id})),
    {type:'resolve-annotation-span',kind:'tie',startEndpointId:span.endpoints[0]!.id,endEndpointId:native.endpoints[1]!.id,continueEndpointIds:[]},
    {type:'resolve-annotation-span',kind:'tie',startEndpointId:native.endpoints[0]!.id,endEndpointId:span.endpoints[1]!.id,continueEndpointIds:[]},
    {type:'resolve-annotation-span',kind:'tie',startEndpointId:native.endpoints[0]!.id,endEndpointId:native.endpoints[1]!.id,continueEndpointIds:[span.endpoints[0]!.id]},
  ];
  for(const operation of operations) {
    const rejected=await call('save_score_artifact',{revisionOf:artifactRef,expectedRevision:0,edits:[{type:'set-part-name',partId,name:'Discard'},operation]});
    assert.equal(rejected.failed,true,rejected.content);assert.deepEqual(await listScoreArtifacts(h.dir,h.session.id),versions);
    assert.deepEqual(await readScoreArtifact(h.dir,h.session.id,artifactRef),artifact);
  }
  const edited=await call('save_score_artifact',{revisionOf:artifactRef,expectedRevision:0,sourceId,edits:[{type:'delete-annotation',annotationId:'native-start'}]});
  assert.ok(!edited.failed,edited.content);assert.equal((await listScoreArtifacts(h.dir,h.session.id)).artifacts.length,2);
  assert.deepEqual(await read(),restored);
  const approval=await h.call('live_enable');assert.equal(approval.live?.status,'review');assert.equal(approval.live?.linked,false);
  assert.deepEqual(await readScoreOriginal(h.dir,h.session.id,h.params().draftId),original);assert.deepEqual(h.writes,writes);
});

test('model inspection reports one generated tie with stable identity and the native tie retains write fields',async t=>{
  const storageDirectory=await mkdtemp(join(tmpdir(),'score-projected-symbol-'));
  t.after(()=>rm(storageDirectory,{recursive:true,force:true}));
  const session=await createSession(storageDirectory,{title:'Symbols',projectKey:'fixture',scope:{kind:'selection',identity:'set',label:'Set'},editScopes:[]});
  const tools=createScoreArtifactToolset({storageDirectory,sessionId:session.id,projectKey:'fixture',signal:createHostAbortController().signal,
    actor:{kind:'model',profileId:'profile',model:'composer'},assertLiveSetCurrent(){}});
  const call=(name:string,args:unknown)=>tools.callTool({id:'inspect',name,arguments:JSON.stringify(args)});
  const xml=await readFile(new URL('../../score/fixtures/project-rebar-generated-tie-v2.musicxml',import.meta.url),'utf8');
  const saved=await call('save_score_artifact',{label:'Piano',xml});assert.ok(!saved.failed,saved.content);
  const artifactRef=saved.artifacts![0]!.id;
  const read=async()=>{const result=await call('inspect_score_artifact',{artifactRef,section:'annotations'});assert.ok(!result.failed,result.content);return JSON.parse(result.content).annotations as ScoreAnnotation[];};
  const annotations=await read();
  assert.equal(annotations.length,2);assert.equal(new Set(annotations.map(a=>a.id)).size,2);
  const generated=annotations.find(a=>a.generated)!;assert.equal(generated.kind,'tie');assert.ok(generated.id);assert.deepEqual(generated.editableFields,[]);
  const native=annotations.find(a=>!a.generated)!;assert.equal(native.kind,'tie');assert.deepEqual(native.editableFields,['startNoteId','endNoteId']);
  assert.deepEqual(await read(),annotations);
  const rejected=await call('save_score_artifact',{revisionOf:artifactRef,expectedRevision:0,edits:[{type:'delete-annotation',annotationId:generated.id}]});
  assert.equal(rejected.failed,true);
  assert.equal((await listScoreArtifacts(storageDirectory,session.id)).artifacts.length,1);
  assert.deepEqual(await read(),annotations);
});

for(const mode of ['start','both','mismatched'] as const) test(`model ${mode} endpoint mutations preserve the immutable version and reject preceding batch edits`,async t=>{
  const storageDirectory=await mkdtemp(join(tmpdir(),'score-projected-endpoints-'));
  t.after(()=>rm(storageDirectory,{recursive:true,force:true}));
  const session=await createSession(storageDirectory,{title:'Endpoints',projectKey:'fixture',scope:{kind:'selection',identity:'set',label:'Set'},editScopes:[]});
  const tools=createScoreArtifactToolset({storageDirectory,sessionId:session.id,projectKey:'fixture',signal:createHostAbortController().signal,
    actor:{kind:'model',profileId:'profile',model:'composer'},assertLiveSetCurrent(){}});
  const call=(name:string,args:unknown)=>tools.callTool({id:'edit',name,arguments:JSON.stringify(args)});
  const editor=await createScoreOwnerEditor(projectTieEndpoints(mode));
  await editor.apply([{type:'set-project-meter',at:'0',groups:[{beats:1,beatType:4}]}],0);
  const saved=await call('save_score_artifact',{label:'Endpoint source',xml:exportScoreOwnerXml(editor.snapshot())});assert.ok(!saved.failed,saved.content);
  const artifactRef=saved.artifacts![0]!.id,before=await readScoreArtifact(storageDirectory,session.id,artifactRef);
  const read=()=>call('inspect_score_artifact',{artifactRef,section:'annotations'});
  const inspected=await read();assert.ok(!inspected.failed,inspected.content);
  const annotations=JSON.parse(inspected.content).annotations as ScoreAnnotation[];
  assert.ok(annotations.some(a=>a.id==='occ-native-start'&&a.generated&&a.editableFields.length===0));
  const operations:ScoreEdit[]=[{type:'delete-annotation-endpoint',endpointId:'occ-native-start'},
    ...(mode==='start'?[]:[{type:'resolve-annotation-span' as const,kind:'tie' as const,startEndpointId:'occ-native-start',endEndpointId:'occ-native-stop',continueEndpointIds:[]}])];
  const versions=await listScoreArtifacts(storageDirectory,session.id);
  for(const operation of operations) {
    const rejected=await call('save_score_artifact',{revisionOf:artifactRef,expectedRevision:0,edits:[{type:'set-part-name',partId:'occ-P',name:'Discard'},operation]});
    assert.equal(rejected.failed,true,rejected.content);
    assert.deepEqual(await listScoreArtifacts(storageDirectory,session.id),versions);
    assert.deepEqual(await readScoreArtifact(storageDirectory,session.id,artifactRef),before);
    assert.deepEqual(JSON.parse((await read()).content).annotations,annotations);
  }
  const local:ScoreEdit=mode==='both'?{type:'delete-annotation',annotationId:'native-start'}:
    mode==='start'?{type:'delete-annotation-endpoint',endpointId:'native-start'}:
      {type:'resolve-annotation-span',kind:'tie',startEndpointId:'native-start',endEndpointId:'native-stop',continueEndpointIds:[]};
  const changed=await call('save_score_artifact',{revisionOf:artifactRef,expectedRevision:0,sourceId:'source',edits:[local]});
  assert.ok(!changed.failed,changed.content);
  assert.equal((await listScoreArtifacts(storageDirectory,session.id)).artifacts.length,2);
  const after=await readScoreArtifact(storageDirectory,session.id,changed.artifacts![0]!.id);
  assert.equal(after.document.revision,1);
  assert.notDeepEqual(after.document,before.document);
  assert.deepEqual(await readScoreArtifact(storageDirectory,session.id,artifactRef),before);
});
