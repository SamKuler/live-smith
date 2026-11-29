import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHostAbortController } from '../../../src/runtime/host.js';
import { changeInstrument, readInstrument } from '../../../src/storage/score-instruments.js';
import { createSession } from '../../../src/storage/sessions.js';
import { listScoreArtifacts,readScoreArtifact,saveScoreArtifact } from '../../../src/storage/score-artifacts.js';
import { createScoreArtifactToolset } from '../../../src/app/score/artifact-tools.js';
import { createScoreWindowState } from '../../../src/app/score/window-state.js';
import { inspectScoreDocument } from '../../../src/score/document.js';
import { exportScoreOwnerXml,projectFromLeaf } from '../../../src/score/project.js';

const basics = {title:'Parts',measures:1,meter:{beats:4,beatType:4}};
test('trusted presets share exact revisions across Sessions and stay private to local authoring',async t => {
  const storageDirectory = await mkdtemp(join(tmpdir(),'score-notation-presets-'));
  t.after(()=>rm(storageDirectory,{recursive:true,force:true}));
  const projectKey = 'set';
  const session = () => createSession(storageDirectory,{title:'New Session',projectKey,scope:{kind:'selection',identity:'set',label:'Set'}});
  const first = await session(), second = await session();
  const options = {storageDirectory,projectKey};
  const writer = await createScoreWindowState({...options,sessionId:first.id});
  const other = await createScoreWindowState({...options,sessionId:second.id});
  t.after(async()=>{ await writer.close();await other.close(); });
  const define = {action:'save',id:'score-instrument_test',expectedRevision:0,definition:{kind:'pitched',name:'B-flat',clefs:[{clef:'treble'}],transpose:{diatonic:-1,chromatic:-2}}};
  const ref = (await writer.notationPresets(define)).instrumentReference!;
  const revision = (state:typeof writer,name:string) => state.notationPresets({...define,expectedRevision:1,definition:{...define.definition,name}});
  const attempts = await Promise.allSettled([revision(writer,'Bb A'),revision(other,'Bb B')]);
  assert.equal(attempts.filter(x=>x.status==='fulfilled').length,1);
  const failed = attempts.find(x=>x.status==='rejected')!;
  assert.match(failed.reason.message,/changed/i);
  const current = {...ref,instrumentRevision:2};
  await assert.rejects(writer.notationPresets({action:'delete',id:ref.instrumentId,expectedRevision:1}),/changed/i);
  const listed = (await other.notationPresets({action:'list',query:'Bb'})).instrumentPage!;
  assert.equal(listed.total,1); assert.deepEqual(listed.entries[0]!.choice,current);
  await assert.rejects(other.operate('instrument_library',{action:'list'}));
  await assert.rejects(other.operate('create',{...basics,parts:[current]}));
  const draft = (await other.trustedOperate('create',{...basics,parts:['piano',current]})).draft;
  const edit = {type:'add-part',partId:'newStaff',referencePartId:'P1',referenceStaff:1,...current};
  const state = await other.trustedOperate('edit',{draftId:draft.id,expectedRevision:0,edits:[edit]});
  assert.equal(inspectScoreDocument(state.workspace.document).parts.length,3);
  assert.equal(inspectScoreDocument((await other.trustedOperate('history',{draftId:draft.id,expectedRevision:1,direction:'undo'})).workspace.document).parts.length,2);
  assert.equal(inspectScoreDocument((await other.trustedOperate('history',{draftId:draft.id,expectedRevision:2,direction:'redo'})).workspace.document).parts.length,3);
  await assert.rejects(other.trustedOperate('edit',{draftId:draft.id,expectedRevision:3,edits:[{type:'set-part-name',partId:'P1',name:'Discard'},{...edit,...ref,partId:'stale'}]}),/changed/i);
  assert.notEqual(inspectScoreDocument(other.snapshot().workspace.document).parts[0]!.name,'Discard');

  const tools = (external=false,revisionOf?:string,set=projectKey) => createScoreArtifactToolset({...options,projectKey:set,sessionId:second.id,
    actor:external ? {kind:'mcp',clientId:'m',clientName:'External'} : {kind:'model',profileId:'p',model:'composer'},signal:createHostAbortController().signal,
    assertLiveSetCurrent(){},...(revisionOf ? {revisionOf} : {})});
  const call = (toolset:ReturnType<typeof tools>,name:string,args:unknown) => toolset.callTool({id:'call',name,arguments:JSON.stringify(args)});
  const local = tools(), external = tools(true), list = 'list_score_notation_presets', save = 'save_score_artifact';
  assert.equal(external.tools().some(t=>t.function.name===list),false);
  for (const api of [external,tools(false,undefined,'wrong-set')]) assert.equal((await call(api,list,{action:'list'})).failed,true);
  assert.deepEqual(JSON.parse((await call(local,list,{action:'list',query:'Bb'})).content).entries,listed.entries);
  const record = JSON.parse((await call(local,list,{action:'read',choice:current})).content);
  assert.deepEqual(record,{...define.definition,name:listed.entries[0]!.name});
  const request = {label:'Test',create:{...basics,parts:[current]}};
  assert.equal((await call(external,save,request)).failed,true);
  const saved = await call(local,save,request); assert.equal(saved.failed,undefined,saved.content);
  const savedRef = saved.artifacts![0]!.id;
  const flat = await readScoreArtifact(storageDirectory,second.id,savedRef); assert.ok(flat.document.version !== 3);
  const project = projectFromLeaf(flat.document), sourceId = project.sources[0]!.id;
  const artifact = await saveScoreArtifact(storageDirectory,second.id,{label:'Project',document:project,source:{kind:'editor'}});
  const locked = tools(false,artifact.id), args = {expectedRevision:0,edits:[edit],sourceId};
  const before = await listScoreArtifacts(storageDirectory,second.id);
  for (const bad of [request,{...args,sourceId:'absent'},{...args,revisionOf:savedRef},{...args,expectedRevision:5},{...args,edits:[{...edit,...ref}]}])
    assert.equal((await call(locked,save,bad)).failed,true);
  assert.equal((await call(external,save,{...args,revisionOf:artifact.id})).failed,true);
  assert.deepEqual(await listScoreArtifacts(storageDirectory,second.id),before);
  const added = await call(locked,save,args); assert.equal(added.failed,undefined,added.content);
  const id = added.artifacts![0]!.id;
  const parts = await call(local,'inspect_score_artifact',{artifactRef:id,sourceId,section:'parts'});
  assert.equal(parts.failed,undefined,parts.content); assert.equal(JSON.parse(parts.content).parts.length,2);
  await writer.notationPresets({action:'delete',id:ref.instrumentId,expectedRevision:2});
  assert.equal(JSON.parse((await call(local,list,{action:'list',query:'Bb'})).content).total,0);
  assert.equal((await call(local,list,{action:'read',choice:current})).failed,true);
  const renamed = await call(local,save,{revisionOf:id,expectedRevision:1,sourceId,edits:[{type:'set-part-name',partId:'newStaff',name:'Reopened'}]});
  assert.equal(renamed.failed,undefined,renamed.content);
  const result = await readScoreArtifact(storageDirectory,second.id,renamed.artifacts![0]!.id);
  assert.ok(exportScoreOwnerXml(result.document).includes('Reopened'));
});

test('overlapping SQLite compare-and-swap writers keep one definition for the accepted revision',async t => {
  const directory = await mkdtemp(join(tmpdir(),'notation-preset-cas-')); t.after(()=>rm(directory,{recursive:true,force:true}));
  const id = 'score-instrument_shared', def = {kind:'pitched' as const,name:'Solo',clefs:[{clef:'treble'}] as const};
  const first = await changeInstrument(directory,id,0,def,()=>{});
  const writes = await Promise.allSettled(['A','B'].map(name=>changeInstrument(directory,id,first.instrumentRevision,{...def,name},()=>{})));
  const winner = writes.findIndex(result=>result.status==='fulfilled');
  assert.equal(writes.filter(result=>result.status==='fulfilled').length,1);
  const version = {instrumentId:id,instrumentRevision:2};
  assert.deepEqual(await readInstrument(directory,version),{...def,name:winner===0?'A':'B'});
  await assert.rejects(changeInstrument(directory,id,1,null,()=>{}),/changed/i);
  await changeInstrument(directory,id,2,null,()=>{});
  await assert.rejects(changeInstrument(directory,id,0,def,()=>{}),/changed/i);
});


test('private staff clef settings persist across window owners and materialize on new and added parts',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'clef-presets-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  const session=await createSession(directory,{title:'Clef presets',projectKey:'set',scope:{kind:'selection',identity:'set',label:'Set'}});
  const options={storageDirectory:directory,sessionId:session.id,projectKey:'set'};
  const writer=await createScoreWindowState(options);
  const definition={kind:'pitched',name:'Historical staves',clefs:[{clef:'G3',octaveChange:2},{clef:'F2',octaveChange:-2}],transpose:{diatonic:-1,chromatic:-2}};
  const ref=(await writer.notationPresets({action:'save',id:'score-instrument_staff_clefs',expectedRevision:0,definition})).instrumentReference!;
  await writer.close();
  const reader=await createScoreWindowState(options);t.after(()=>reader.close());
  assert.deepEqual((await reader.notationPresets({action:'read',choice:ref})).instrumentDefinition,definition);
  const created=await reader.trustedOperate('create',{...basics,parts:[ref]});
  const clefs=(document:{xml:string})=>inspectScoreDocument(document).declarations.filter(d=>d.kind==='clef').map(d=>[d.partId,d.staff,d.value]);
  assert.deepEqual(clefs(created.workspace.document),[['P1',1,{clef:'G3',octaveChange:2}],['P1',2,{clef:'F2',octaveChange:-2}]]);
  const added=await reader.trustedOperate('edit',{draftId:created.draft.id,expectedRevision:0,edits:[{type:'add-part',partId:'added',referencePartId:'P1',referenceStaff:2,...ref}]});
  assert.deepEqual(clefs(added.workspace.document).slice(2),[['added',1,{clef:'G3',octaveChange:2}],['added',2,{clef:'F2',octaveChange:-2}]]);
  const revision=(await reader.notationPresets({action:'save',id:ref.instrumentId,expectedRevision:1,definition:{...definition,clefs:[{clef:'C5'},{clef:'bass'}]}})).instrumentReference!;
  assert.deepEqual(await readInstrument(directory,revision),{...definition,clefs:[{clef:'C5'},{clef:'bass'}]});
  const next=await reader.trustedOperate('create',{...basics,parts:[revision]});
  assert.deepEqual(clefs(next.workspace.document).map(d=>d[2]),[{clef:'C5',octaveChange:0},{clef:'bass',octaveChange:0}]);
});
