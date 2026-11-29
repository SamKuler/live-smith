import assert from 'node:assert/strict';
import test from 'node:test';
import { Buffer } from 'node:buffer';
import { parseScoreClipboard } from '../../../src/score/clipboard-validation.js';
import { StatementSync } from 'node:sqlite';
import { scoreWindowFixture, connectScoreWindow, waitForScore } from './support/window-fixture.js';
import { passagePreviewXml } from '../../score/support/passage-preview.js';
import { deleteLibraryMaterial, inspectLibraryMaterial, readLibraryPassage, MATERIAL_LIBRARY_ROOT } from '../../../src/storage/material-library.js';
import { removeStoredEntry, listStoredEntries, readStoredText, writeStoredJson, writeStoredBytes } from '../../../src/storage/sqlite.js';
import { createHostAbortController } from '../../../src/runtime/host.js';
import { mutateMaterialLibrary } from '../../../src/app/session/material-library-events.js';
import { setSessionArchived } from '../../../src/storage/sessions.js';
import { isPassageNotationPreview, isScorePassagePreview } from '../../../src/ui/client/wire-contracts/passage-preview.js';
import type { ScorePassagePreviewReply } from '../../../src/ui/score-state.js';

test('preview RPC has exact-ID owner authorization, no snapshot, and receives library invalidations',async t=>{
  const h=await scoreWindowFixture(t), channel=await connectScoreWindow(h.bridge.url,h.configuration.instanceId);
  await channel.call('state'); await h.bridge.ready;
  const score=await h.state.importFile('Fixture.musicxml',Buffer.from(passagePreviewXml));
  const save={draftId:score.draft.id,expectedRevision:0,label:'Phrase',noteIds:['r','a','h'],anchorNoteId:'a'};
  const {favoriteId:id}=await h.state.trustedOperate('passage_save',save);
  await waitForScore(()=>channel.messages.some(message=>'passagesChanged' in message));
  const input={draftId:score.draft.id,expectedRevision:0,id}, before=h.state.snapshot();
  const response=await channel.request('passage_preview',input);
  const result=response.result as unknown as ScorePassagePreviewReply;
  assert.deepEqual(Object.keys(result).sort(),['draftId','expectedRevision','id','passagePreview']);
  assert.equal(result.id,id); assert.equal(isScorePassagePreview(result.passagePreview),true);
  assert.deepEqual(h.state.snapshot(),before);
  for (const invalid of [{...input,sourceId:'other-source'},{...input,view:'full'},{...input,id:'missing'},{...input,draftId:'other'},{...input,expectedRevision:1},{...input,target:{}},{...input,sourceId:'../source'}]) {
    const reply=await channel.request('passage_preview',invalid); assert.ok(reply.error); assert.equal(reply.state,undefined);
  }
  h.setAuthorityCheck(()=>{throw Error('authority revoked');});
  const denied=await channel.request('passage_preview',{...input,view:'notation'}); assert.ok(denied.error); assert.equal(denied.state,undefined);
  h.setAuthorityCheck(()=>{});
  let revoked=false;
  const get=StatementSync.prototype.get;
  const hook=t.mock.method(StatementSync.prototype,'get',function(this:StatementSync,...args:Parameters<typeof get>){
    const value=Reflect.apply(get,this,args);
    if(String(args[0]).includes(MATERIAL_LIBRARY_ROOT)) revoked=true;
    return value;
  });
  h.setAuthorityCheck(()=>{if(revoked)throw Error('authority changed during read');});
  await assert.rejects(h.state.trustedOperate('passage_preview',input));
  hook.mock.restore(); h.setAuthorityCheck(()=>{});
  const notifications=channel.messages.filter(m=>'passagesChanged' in m).length;
  await mutateMaterialLibrary(h.directory,()=>deleteLibraryMaterial(h.directory,id!,()=>{}));
  await waitForScore(()=>channel.messages.filter(m=>'passagesChanged' in m).length>notifications);
  assert.ok((await channel.request('passage_preview',input)).error);
  const replacement=await h.state.trustedOperate('passage_save',save); assert.notEqual(replacement.favoriteId,id);
  assert.ok((await channel.request('passage_preview',input)).error);
  assert.ok((await channel.request('passage_preview',{...input,id:replacement.favoriteId})).result);
  await setSessionArchived(h.directory,h.session.id,true);
  const archived=await channel.request('passage_preview',{...input,id:replacement.favoriteId}); assert.ok(archived.error); assert.equal(archived.state,undefined);
});

test('damaged passage content leaves metadata inspect and exact-ID removal available',async t=>{
  const h=await scoreWindowFixture(t), signal=createHostAbortController().signal;
  const score=await h.state.importFile('Fixture.musicxml',Buffer.from(passagePreviewXml));
  const {favoriteId:id}=await h.state.trustedOperate('passage_save',{draftId:score.draft.id,expectedRevision:0,label:'Phrase',noteIds:['a'],anchorNoteId:'a'});
  const entries=await listStoredEntries(h.directory,MATERIAL_LIBRARY_ROOT);
  const content=entries.find(entry=>entry.key.endsWith('/content'))!;
  await removeStoredEntry(h.directory,content.key);
  await assert.rejects(readLibraryPassage(h.directory,id!,signal));
  await assert.rejects(h.state.trustedOperate('passage_preview',{draftId:score.draft.id,expectedRevision:0,id}));
  assert.equal((await inspectLibraryMaterial(h.directory,id!,signal)).entry.id,id);
  assert.equal(await deleteLibraryMaterial(h.directory,id!,()=>{}),true);
});


test('list RPC confirms an off-page exact passage using only metadata and rechecks owner authority',async t=>{
  const h=await scoreWindowFixture(t),channel=await connectScoreWindow(h.bridge.url,h.configuration.instanceId);
  await channel.call('state');await h.bridge.ready;
  const score=await h.state.importFile('Fixture.musicxml',Buffer.from(passagePreviewXml));
  const target={draftId:score.draft.id,expectedRevision:0};
  const {favoriteId:id}=await h.state.trustedOperate('passage_save',{...target,label:'Phrase',noteIds:['a'],anchorNoteId:'a'});
  const request={...target,query:'unmatched',offset:0,selectedId:id};
  const response=await channel.request('passage_list',request);
  assert.deepEqual(Object.keys(response.result!),['passagePage']);
  assert.deepEqual(response.result!.passagePage!.entries,[]);assert.equal(response.result!.passagePage!.selected!.id,id);
  const before=h.state.snapshot();
  const entries=await listStoredEntries(h.directory,MATERIAL_LIBRARY_ROOT),content=entries.find(e=>e.key.endsWith('/content'))!;
  await removeStoredEntry(h.directory,content.key);
  assert.equal((await channel.call('passage_list',request)).passagePage!.selected!.id,id);
  assert.deepEqual(h.state.snapshot(),before);
  for(const invalid of [{...request,selectedId:'../bad'},{...request,expectedRevision:1},{...request,draftId:'other'}])assert.ok((await channel.request('passage_list',invalid)).error);
  let revoked=false;const get=StatementSync.prototype.get;
  const hook=t.mock.method(StatementSync.prototype,'get',function(this:StatementSync,...args:Parameters<typeof get>){const value=Reflect.apply(get,this,args);if(String(args[0]).includes(MATERIAL_LIBRARY_ROOT))revoked=true;return value;});
  h.setAuthorityCheck(()=>{if(revoked)throw Error('authority changed during metadata read');});
  await assert.rejects(h.state.trustedOperate('passage_list',request));hook.mock.restore();h.setAuthorityCheck(()=>{});
  await deleteLibraryMaterial(h.directory,id!,()=>{});
  assert.equal((await channel.call('passage_list',request)).passagePage!.selected,undefined);
  const scoreFavorite=await h.state.trustedOperate('favorite',target);
  assert.ok(scoreFavorite.favoriteId);
  assert.equal((await channel.call('passage_list',{...request,selectedId:scoreFavorite.favoriteId})).passagePage!.selected,undefined);
  await setSessionArchived(h.directory,h.session.id,true);assert.ok((await channel.request('passage_list',request)).error);
});


for(const failure of ['temporary','authority'] as const) test(`passage list ${failure} failure returns only a local error receipt`,async t=>{
  const h=await scoreWindowFixture(t),channel=await connectScoreWindow(h.bridge.url,h.configuration.instanceId);
  await channel.call('state');await h.bridge.ready;
  const score=await h.state.importFile('Fixture.musicxml',Buffer.from(passagePreviewXml));
  const target={draftId:score.draft.id,expectedRevision:0};
  const {favoriteId:selectedId}=await h.state.trustedOperate('passage_save',{...target,label:'Selected phrase',noteIds:['a'],anchorNoteId:'a'});
  const request={...target,query:'missing',offset:0,selectedId};
  assert.equal((await channel.call('passage_list',request)).passagePage!.selected!.id,selectedId);
  let restore=()=>{},revoked=false;
  if(failure==='temporary'){
    const operate=h.state.trustedOperate;
    const hook=t.mock.method(h.state,'trustedOperate',((method:string,...args:unknown[])=>method==='passage_list'?Promise.reject(Error('Temporary library read failure')):Reflect.apply(operate,h.state,[method,...args])) as typeof operate);
    restore=()=>hook.mock.restore();
  }else{
    const get=StatementSync.prototype.get;
    const hook=t.mock.method(StatementSync.prototype,'get',function(this:StatementSync,...args:Parameters<typeof get>){const value=Reflect.apply(get,this,args);if(String(args[0]).includes(MATERIAL_LIBRARY_ROOT))revoked=true;return value;});
    h.setAuthorityCheck(()=>{if(revoked)throw Error('Owner changed during list read');});
    restore=()=>{hook.mock.restore();h.setAuthorityCheck(()=>{});};
  }
  try{
    const reply=await channel.request('passage_list',request);
    assert.ok(reply.error);assert.equal(Object.hasOwn(reply,'state'),false);assert.equal(Object.hasOwn(reply,'result'),false);
    if(failure==='authority')assert.equal(revoked,true);
  }finally{restore();}
  assert.equal((await channel.call('passage_list',request)).passagePage!.selected!.id,selectedId);
});

for(const field of ['part','voice'] as const) test(`saved ${field} names at the Unicode code point limit pass through Host and preview wire unchanged`,async t=>{
  const h=await scoreWindowFixture(t),name='A'.repeat(field==='part'?4095:127)+'🎻';
  const xml=field==='part'?passagePreviewXml.replace('<part-name>Clarinet</part-name>','<part-name>'+name+'</part-name>'):passagePreviewXml.replaceAll('<voice>a</voice>','<voice>'+name+'</voice>');
  const score=await h.state.importFile('Unicode.musicxml',Buffer.from(xml));
  const target={draftId:score.draft.id,expectedRevision:0};
  const {favoriteId:id}=await h.state.trustedOperate('passage_save',{...target,label:'Unicode phrase',noteIds:['a'],anchorNoteId:'a'});
  const text=await readLibraryPassage(h.directory,id!,createHostAbortController().signal),fragment=parseScoreClipboard(text);
  const {passagePreview}=await h.state.trustedOperate('passage_preview',{...target,id});
  assert.ok('events' in passagePreview);
  assert.equal(field==='part'?fragment.parts[0]!.name:fragment.lanes[0]!.voice,name);
  assert.equal(field==='part'?passagePreview.parts[0]!.name:passagePreview.events[0]!.voice,name);
  assert.equal(isScorePassagePreview(passagePreview),true);
  assert.equal(await readLibraryPassage(h.directory,id!,createHostAbortController().signal),text);
});

test('notation reads are exact, local, and optional for immutable legacy items',async t=>{
  const h=await scoreWindowFixture(t), channel=await connectScoreWindow(h.bridge.url,h.configuration.instanceId);
  await channel.call('state'); await h.bridge.ready;
  const score=await h.state.importFile('Fixture.musicxml',Buffer.from(passagePreviewXml));
  const target={draftId:score.draft.id,expectedRevision:0}, save={...target,label:'Tied phrase',noteIds:['a'],anchorNoteId:'a'};
  const {favoriteId:id}=await h.state.trustedOperate('passage_save',save), input={...target,id,view:'notation'};
  const before=h.state.snapshot(), signal=createHostAbortController().signal;
  const ok=await channel.request('passage_preview',input);
  assert.equal(ok.state,undefined);const result=ok.result as unknown as ScorePassagePreviewReply;
  assert.ok(isPassageNotationPreview(result.passagePreview));
  assert.equal(result.id,id); assert.deepEqual(h.state.snapshot(),before);
  const entries=await listStoredEntries(h.directory,MATERIAL_LIBRARY_ROOT);
  const display=entries.find(e=>e.key.endsWith('/notation.xml'))!, meta=entries.find(e=>e.key.endsWith('/item.json'))!;
  const record=JSON.parse(await readStoredText(h.directory,meta.key)), clipboard=await readLibraryPassage(h.directory,id!,signal);
  await writeStoredBytes(h.directory,display.key,Buffer.from('<private/>'));
  const bad=await channel.request('passage_preview',input);
  assert.ok(bad.error);assert.equal(bad.state,undefined);
  assert.equal((await inspectLibraryMaterial(h.directory,id!,signal)).entry.id,id);
  assert.equal(await readLibraryPassage(h.directory,id!,signal),clipboard);
  delete record.notation; await writeStoredJson(h.directory,meta.key,record); await removeStoredEntry(h.directory,display.key);
  const same=await h.state.trustedOperate('passage_save',save);
  assert.equal(same.favoriteId,id);
  const roll=(await h.state.trustedOperate('passage_preview',{...target,id})).passagePreview;
  assert.ok(isScorePassagePreview(roll));assert.equal(roll.notationAvailable,undefined);
  assert.ok((await channel.request('passage_preview',input)).error);
  assert.equal(await readLibraryPassage(h.directory,id!,signal),clipboard);
  assert.equal(await deleteLibraryMaterial(h.directory,id!,()=>{}),true);
  assert.deepEqual(await listStoredEntries(h.directory,MATERIAL_LIBRARY_ROOT),[]);
});
