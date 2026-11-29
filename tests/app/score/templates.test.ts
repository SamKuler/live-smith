import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createScoreArtifactToolset } from '../../../src/app/score/artifact-tools.js';
import { createScoreWindowState } from '../../../src/app/score/window-state.js';
import { createHostAbortController } from '../../../src/runtime/host.js';
import { inspectScoreDocument } from '../../../src/score/document.js';
import { deleteScoreDraft, readScoreDraft } from '../../../src/storage/score-drafts.js';
import { readScoreArtifact } from '../../../src/storage/score-artifacts.js';
import { createSession } from '../../../src/storage/sessions.js';
import { readStoredText } from '../../../src/storage/sqlite.js';
import { interceptStoredMutationSetup, interceptStoredWrites } from '../../storage/support/sqlite-fault-test-helpers.js';

const setup = {title:'Work in progress', measures:2, meter:{beats:5,beatType:8}};
const templateId = 'score-template_quintet';
const projectKey = 'ensemble-set';
const open = async (t:test.TestContext) => {
  const storageDirectory = await mkdtemp(join(tmpdir(),'score-template-'));
  const create = () => createSession(storageDirectory,{title:'Session',projectKey,scope:{kind:'selection',identity:'set',label:'Set'}});
  const first = await create(), second = await create();
  const writer = await createScoreWindowState({storageDirectory,projectKey,sessionId:first.id});
  const consumer = await createScoreWindowState({storageDirectory,projectKey,sessionId:second.id});
  t.after(async()=>{ await Promise.all([writer.close(),consumer.close()]); await rm(storageDirectory,{recursive:true,force:true}); });
  return {storageDirectory,first,second,writer,consumer};
};

test('private templates cross sessions and create equivalent fresh drafts and model artifacts after source deletion', async t => {
  const {storageDirectory,first,second,writer,consumer} = await open(t);
  const definition = {kind:'pitched',name:'Private Clarinet',clefs:[{clef:'treble'}],transpose:{diatonic:-1,chromatic:-2}};
  const instrument = (await writer.notationPresets({action:'save',id:'score-instrument_private',expectedRevision:0,definition})).instrumentReference;
  assert.ok(instrument);
  const source = (await writer.trustedOperate('create',{...setup,parts:[instrument,'piano',instrument]})).draft;
  const save = {action:'save',id:templateId,name:'Woodwind trio',draftId:source.id,expectedRevision:source.revision};
  await assert.rejects(writer.operate('score_templates',save));
  await assert.rejects(writer.scoreTemplates({...save,expectedRevision:source.revision+1}),/score revision changed/i);
  const ref = (await writer.scoreTemplates(save)).templateReference;
  assert.deepEqual(ref,{templateId,templateRevision:1});
  assert.equal(writer.snapshot().draft.id,source.id);
  assert.equal(writer.snapshot().draft.revision,source.revision);
  const list = await consumer.scoreTemplates({action:'list',query:'woodwind',offset:0});
  assert.deepEqual(list.templatePage?.entries,[{reference:ref,name:'Woodwind trio',partCount:3,meter:setup.meter}]);
  const record = JSON.parse(await readStoredText(storageDirectory,'live-smith-score-templates/'+templateId+'.json'));
  assert.ok(!JSON.stringify(record).includes(source.id) && !JSON.stringify(record).includes(instrument.instrumentId));
  await writer.notationPresets({action:'delete',id:instrument.instrumentId,expectedRevision:instrument.instrumentRevision});
  await writer.close();
  assert.equal(await deleteScoreDraft(storageDirectory,first.id,source.id,{projectKey}),true);
  await assert.rejects(readScoreDraft(storageDirectory,first.id,source.id));

  const toolset = (owner = 'model', set = projectKey) => createScoreArtifactToolset({storageDirectory,projectKey:set,sessionId:second.id,
    actor:owner==='model' ? {kind:'model',profileId:'profile',model:'composer'} : {kind:'mcp',clientId:'external',clientName:'External'},
    signal:createHostAbortController().signal,assertLiveSetCurrent(){}});
  const call = (api:ReturnType<typeof toolset>,name:string,args:unknown) => api.callTool({id:'call',name,arguments:JSON.stringify(args)});
  const model = toolset(), external = toolset('external'), lookup = 'list_score_templates', write = 'save_score_artifact';
  assert.equal(external.tools().some(tool=>tool.function.name===lookup),false);
  assert.deepEqual(JSON.parse((await call(model,lookup,{action:'list',query:'trio'})).content),list.templatePage);
  const summary = JSON.parse((await call(model,lookup,{action:'read',reference:ref})).content);
  assert.deepEqual(summary.parts,['Private Clarinet','Piano','Private Clarinet']);
  assert.ok(!Object.hasOwn(summary,'ensemble'));
  assert.equal((await call(model,lookup,{action:'delete',reference:ref})).failed,true);
  assert.equal((await call(external,lookup,{action:'list'})).failed,true);
  assert.equal((await call(toolset('model','other-set'),lookup,{action:'list'})).failed,true);
  const create = {title:'Fresh score',measures:3,template:ref};
  assert.equal((await call(external,write,{label:'External',create})).failed,true);
  assert.equal((await call(model,write,{label:'Mixed',create:{...create,parts:['piano']}})).failed,true);
  await assert.rejects(consumer.operate('create',create),/template available/);
  const saved = await call(model,write,{label:'Model score',create});
  assert.equal(saved.failed,undefined,saved.content);
  const artifact = await readScoreArtifact(storageDirectory,second.id,saved.artifacts![0]!.id);
  const draft = await consumer.trustedOperate('create',create);
  assert.equal(artifact.document.version,2); assert.equal(draft.workspace.document.version,1);
  const window = inspectScoreDocument(draft.workspace.document), fromModel = inspectScoreDocument(artifact.document);
  assert.deepEqual(window.parts.map(p=>p.name),summary.parts);
  assert.deepEqual(fromModel.parts.map(p=>p.name),summary.parts);
  assert.ok(window.notes.every(note=>note.kind==='rest' && note.duration==='5/2'));
  assert.ok(fromModel.notes.every(note=>note.kind==='rest' && note.duration==='5/2'));
  assert.ok(window.parts.every(p=>fromModel.parts.every(q=>q.id!==p.id)));
  assert.equal(draft.live,undefined);

  const renamed = await consumer.scoreTemplates({action:'rename',reference:ref,name:'Clarinet ensemble'});
  const newRef = renamed.templateReference!;
  assert.equal(newRef.templateRevision,2);
  assert.equal((await consumer.scoreTemplates({action:'read',reference:newRef})).templateDetails?.name,'Clarinet ensemble');
  await assert.rejects(consumer.trustedOperate('create',create),/template changed/i);
  assert.equal(consumer.snapshot().draft.id,draft.draft.id);
  assert.equal((await call(model,write,{label:'Stale',create})).failed,true);
  await consumer.scoreTemplates({action:'delete',reference:newRef});
  assert.equal((await consumer.scoreTemplates({action:'list'})).templatePage?.total,0);
  const retained = (await readScoreDraft(storageDirectory,second.id,draft.draft.id)).document;
  assert.equal(retained.version,2);
  assert.equal(retained.xml,draft.workspace.document.xml);
});

test('template writes recheck authority and settle unknown commits before versioned concurrent changes', async t => {
  const {writer,consumer} = await open(t);
  const head = writer.snapshot().draft;
  const save = {action:'save',id:templateId,name:'Original name',draftId:head.id,expectedRevision:head.revision};
  let allowed = true;
  const block = interceptStoredMutationSetup(t,key=>key.startsWith('live-smith-score-templates/'),()=>{allowed=false;});
  await assert.rejects(writer.scoreTemplates(save,()=>{if (!allowed) throw new Error('Disconnected');}),/Disconnected/);
  assert.equal(block.fired(),true); block.restore();
  assert.equal((await consumer.scoreTemplates({action:'list'})).templatePage?.total,0);
  let lost = false;
  const restore = interceptStoredWrites(t,{afterCommit(writes) {
    if (!lost && writes.some(write=>write.key.startsWith('live-smith-score-templates/'))) { lost=true; throw new Error('Lost commit response'); }
  }});
  const create = await writer.scoreTemplates(save);
  restore();
  assert.equal(lost,true);
  assert.equal(create.templateReference?.templateRevision,1);
  const reference = create.templateReference!;
  const attempts = await Promise.allSettled([
    writer.scoreTemplates({action:'rename',reference,name:'First name'}),
    consumer.scoreTemplates({action:'rename',reference,name:'Second name'}),
  ]);
  assert.equal(attempts.filter(a=>a.status==='fulfilled').length,1);
  const rejected = attempts.find(a=>a.status==='rejected');
  assert.match(rejected?.reason.message,/template changed/i);
  const active = (await consumer.scoreTemplates({action:'list'})).templatePage?.entries[0];
  assert.equal(active?.reference.templateRevision,2);
  await assert.rejects(consumer.scoreTemplates({action:'delete',reference}),/template changed/i);
  assert.equal((await consumer.scoreTemplates({action:'read',reference:active!.reference})).templateDetails?.name,active?.name);
});
