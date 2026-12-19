import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StatementSync } from 'node:sqlite';
import test from 'node:test';
import { ClipSlot, MidiClip, MidiTrack, type NoteDescription } from '@ableton-extensions/sdk';
import { createScoreWindowState } from '../../../src/app/score/window-state.js';
import { LiveMutationQueue } from '../../../src/app/live-mutation-queue.js';
import { sessionMutationFence } from '../../../src/app/session/session-fences.js';
import { sessionMutationFenceKey } from '../../../src/app/session/session-mutation-fence.js';
import { createSession, restoreSession, updateSession } from '../../../src/storage/sessions.js';
import { deleteSessionEvents, loadSessionRecoveryEvents } from '../../../src/storage/events.js';
import { readProjectClipLedger, type ProjectClipLedger } from '../../../src/storage/score-live-project.js';
import { readScoreDraft, readScoreOriginal } from '../../../src/storage/score-drafts.js';
import { playedNote, score, noteLimitScore } from '../../live/support/score-publication-host.js';
import { scoreClipFixture } from '../../live/support/score-clip.test-harness.js';
import { waitForScore } from './support/window-fixture.js';
import { interceptStoredWrites, type StoredWrite } from '../../storage/support/sqlite-fault-test-helpers.js';

const repeated = score('<barline location="left"><repeat direction="forward"/></barline>'+playedNote('bass')+'<barline location="right"><repeat direction="backward"/></barline>');
function ledgerWrite(write: StoredWrite): ProjectClipLedger | undefined {
  return write.key.includes('/live-project/') ? JSON.parse(write.bytes.toString()) : undefined;
}

async function fixture(t: test.TestContext, xml = repeated) {
  const host = scoreClipFixture(), queue = new LiveMutationQueue();
  const scene = {name:'Chorus',tempo:120,signatureNumerator:4,signatureDenominator:4};
  let trackCreates = 0, uniqueId = 40n;
  Object.defineProperties(host.song, {tempo:{value:125},scenes:{value:[scene],configurable:true},returnTracks:{value:[]},mainTrack:{value:undefined},
    createMidiTrack:{value:()=>{trackCreates++; throw Error('Unexpected new Track');}}});
  const devices = [{name:'Instrument'}];
  const data = {...host.trackData, handle:{id:11n}, clipSlots:[] as ClipSlot<'1.0.0'>[], arrangementClips:[], devices};
  const track = host.object(MidiTrack.prototype, data);
  host.songData.tracks.push(track);
  const row = {handle:{id:12n},parent:track,clip:null as MidiClip<'1.0.0'> | null};
  const slot = host.object(ClipSlot.prototype, row); data.clipSlots.push(slot);
  const writes = {create:[] as number[],name:0,notes:0};
  const failures = {loseReturn:false,unreadable:false,loseNotes:false,failName:false,beforeReturn: undefined as (()=>void)|undefined};
  const initial = {name:'Clip',notes:[] as NoteDescription[], duration:0};
  Object.defineProperty(slot,'createMidiClip',{value:async(duration:number)=>{
    writes.create.push(duration);
    initial.duration = duration;
    const clip = host.object(MidiClip.prototype,{handle:{id:uniqueId++},parent:slot,startTime:0,
      startMarker:0,endMarker:duration,loopStart:0,loopEnd:duration,looping:true});
    Object.defineProperties(clip,{
      endTime:{get:()=>initial.duration},
      duration:{get:()=>initial.duration},
      name:{get:()=>initial.name,set:(value:string)=>{writes.name++; if (failures.failName) throw Error('name rejected'); initial.name=value;}},
      notes:{get:()=>{if(failures.unreadable) throw Error('snapshot unavailable'); return initial.notes;},set:(value:NoteDescription[])=>{
        writes.notes++; initial.notes=value; if(failures.loseNotes) throw Error('note acknowledgement lost');
      }},
    });
    row.clip=clip;failures.beforeReturn?.();
    if (failures.loseReturn) throw Error('create acknowledgement lost');
    return clip;
  }});
  const dir = await mkdtemp(join(tmpdir(),'score-session-publish-')), projectKey = 'score';
  const session = await createSession(dir,{title:'Session publication',projectKey,scope:{kind:'selection',identity:'set',label:'Set'}});
  const options = {storageDirectory:dir,sessionId:session.id,projectKey,live:{context:host.context,interaction:{target:{track:host.track}} as never,mutationQueue:queue}};
  let window = await createScoreWindowState(options);
  t.after(async()=>{await window.close();await rm(dir,{recursive:true,force:true});});
  await window.importFile('Original.musicxml',Buffer.from(xml));
  const params=()=>({draftId:window.snapshot().draft.id,expectedRevision:window.snapshot().draft.revision});
  const call=(method:string,extra={})=>window.trustedOperate(method,{...params(),...extra});
  const choices=async()=> (await call('live_publish_slots')).publicationSlots!;
  const token=async()=> (await choices()).find(choice=>host.song.tracks[choice.trackIndex]!.handle.id===track.handle.id)!.token;
  const prepare=(token:string,extra={})=>call('live_publish_prepare',{...('sourceId' in extra ? {} : { layoutId: 'full-score' }), partIds:['P2'],destination:{kind:'session',token},...extra});
  const publish=async()=>prepare(await token());
  const confirm=()=>call('live_confirm_project',{token:window.snapshot().live!.preview!.token});
  const recheck=()=>window.trustedOperate('live_recheck',{draftId:params().draftId});
  const ledger=()=>readProjectClipLedger(dir,session.id,params().draftId,{projectKey});
  const reopen=async()=>{const id=params().draftId;await window.close();window=await createScoreWindowState({...options,source:{kind:'draft',id}});};
  Object.assign(host.context,{withinTransaction:(operation:()=>void)=>operation()});
  return {...host, get window(){return window;}, dir, session, queue, track, slot, row, data, writes, failures, initial, devices, trackCreates:()=>trackCreates,
    params, call, choices, token, prepare, publish, confirm, ledger, recheck, reopen};
}

test('Session publish binds the selected same-name Track, follows its reorder, and links the repeated second part through edit and undo',async t=>{
  const h=await fixture(t), original=(await readScoreDraft(h.dir,h.session.id,h.params().draftId)).document;
  const choices=await h.choices();
  assert.deepEqual(choices.map(({trackName,trackIndex,sceneName,slotIndex})=>[trackName,trackIndex,sceneName,slotIndex]),[['Lead',0,'Chorus',0],['Lead',1,'Chorus',0]]);
  h.songData.tracks.reverse();
  const preview=(await h.prepare(choices[1]!.token)).live!.preview!;
  assert.deepEqual(preview.sessionDestination,{trackIndex:0,trackName:'Lead',sceneName:'Chorus'});
  const action=preview.actions![0]!;assert.equal(action.type,'create_session_midi_clip');if(action.type!=='create_session_midi_clip')throw Error('Expected Session action');
  assert.equal(action.name,'Bass');assert.equal(action.requireEmpty,true);assert.equal(action.slotIndex,0);
  assert.deepEqual(h.writes,{create:[],name:0,notes:0});
  await h.confirm();
  const target=(await h.ledger())!.targets[0]!;
  assert.equal(target.partId,'P2');assert.deepEqual(target.baseline.identity,{song:'1',track:'11',parent:'12',clip:String(h.row.clip!.handle.id)});
  assert.equal(h.initial.name,'Bass');assert.deepEqual(h.writes,{create:[action.durationBeats],name:1,notes:1});
  assert.deepEqual(h.initial.notes.map(n=>[n.pitch,n.startTime,n.duration]),[[48,0,1],[48,1,1]]);
  assert.equal(h.song.tempo,125);assert.equal(h.track.devices,h.devices);assert.equal(h.slotData.clip,null);assert.equal(h.trackCreates(),0);
  assert.deepEqual((await readScoreDraft(h.dir,h.session.id,h.params().draftId)).document,original);
  assert.equal((await readScoreOriginal(h.dir,h.session.id,h.params().draftId))!.bytes.toString(),repeated);
  const other=structuredClone(h.clipData.notes);
  await h.reopen();await h.call('live_enable');
  await h.call('edit',{edits:[{type:'set-pitch',noteId:'bass',pitch:{step:'D',octave:3}}]});
  await waitForScore(()=>h.window.snapshot().live?.status==='synced');assert.deepEqual(h.initial.notes.map(n=>n.pitch),[50,50]);
  await h.call('history',{direction:'undo'});await waitForScore(()=>h.window.snapshot().live?.status==='synced');
  assert.deepEqual(h.initial.notes.map(n=>n.pitch),[48,48]);assert.deepEqual(h.clipData.notes,other);
  assert.deepEqual(h.writes,{create:[action.durationBeats],name:1,notes:3});
});

test('slot choices are one-use and revision-, draft-, and connection-scoped; Clip readback choices are a distinct kind', async t=>{
  const h=await fixture(t);
  const old=await h.token();await h.token();await assert.rejects(h.prepare(old));
  const clipChoices=(await h.window.trustedOperate('live_list',{})).liveClips!;
  await assert.rejects(h.prepare(clipChoices[0]!.token));
  await assert.rejects(h.call('live_append',{token:await h.token()}));
  const stale=await h.token();await h.call('edit',{edits:[{type:'set-pitch',noteId:'bass',pitch:{step:'D',octave:3}}]});
  await assert.rejects(h.prepare(stale));
  const disconnected=await h.token();h.window.revokeLive();await assert.rejects(h.prepare(disconnected));
  const previous=await h.token();await h.window.importFile('Next.musicxml',Buffer.from(repeated));await assert.rejects(h.prepare(previous));
  const token=await h.token();
  for(const extra of [{partIds:[]},{partIds:['P1','P2']},{partIds:['  ']},{partIds:['absent']},{startBeat:0},{syncTempo:false},{destination:{kind:'session',token,slotIndex:0}}]){
    await assert.rejects(h.prepare(token,extra));
  }
  await h.publish();await h.call('live_cancel_project',{token:h.window.snapshot().live!.preview!.token});
  await assert.rejects(h.prepare(token));assert.deepEqual(h.writes,{create:[],name:0,notes:0});
});

test('an original empty row replaced after the queue guard and intent commit is never admitted by a new guard',async t=>{
  const h=await fixture(t);await h.publish();
  let otherCreates=0, replaced=false;
  const other=h.object(ClipSlot.prototype,{handle:{id:88n},parent:h.track,clip:null,createMidiClip:()=>{otherCreates++;}});
  interceptStoredWrites(t,{afterCommit(writes){
    if(!replaced && writes.some(w=>ledgerWrite(w)?.publication)){replaced=true;h.data.clipSlots[0]=other;}
  }});
  await assert.rejects(h.confirm());assert.equal(replaced,true);assert.equal(otherCreates,0);assert.deepEqual(h.writes.create,[]);
  await h.recheck();assert.equal((await h.ledger())!.publicationReceipts!.at(-1)!.status,'cancelled');
});

for(const change of ['scope','approval'] as const)test(`queued automatic Session creation rechecks committed ${change}`,async t=>{
  const h=await fixture(t);await updateSession(h.dir,h.session.id,{approvalMode:'everything',editScopes:['midi']});
  let release!:()=>void;
  const held=h.queue.run(new AbortController().signal,()=>new Promise<void>(resolve=>{release=resolve;}));
  const pending=h.publish();await waitForScore(()=>sessionMutationFence.hasQueuedOrActive(sessionMutationFenceKey(h.dir,h.session.id),'score-live'));
  try { await updateSession(h.dir,h.session.id,change==='scope'?{editScopes:[]}:{approvalMode:'manual'}); }
  finally { release(); }
  await held;await assert.rejects(pending);assert.deepEqual(h.writes,{create:[],name:0,notes:0});
});

for(const change of ['occupied','disconnect','cancel'] as const)test(`a durable reservation followed by ${change} is removed when the SDK call did not start`,async t=>{
  const h=await fixture(t);await h.publish();let fired=false,cancel:Promise<unknown>|undefined;
  interceptStoredWrites(t,{afterCommit(writes){
    if(!fired && writes.some(w=>ledgerWrite(w)?.publication?.parts[0]!.clipStarted)){fired=true;
      if(change==='occupied')h.row.clip=h.clip;
      else if(change==='cancel')cancel=h.window.trustedOperate('live_off',{draftId:h.params().draftId});
      else h.window.revokeLive();
    }
  }});
  await assert.rejects(h.confirm());await cancel;assert.equal(fired,true);assert.deepEqual(h.writes.create,[]);
  assert.equal((await h.ledger())!.publication!.parts[0]!.clipStarted,undefined);await h.recheck();
  assert.equal((await h.ledger())!.publicationReceipts!.at(-1)!.status,'cancelled');
});


for(const change of ['unplanned first notes','name','notes','duration','read failure','lost return'] as const)test(`Session creation preserves the observed Clip after ${change}`,async t=>{
  const h=await fixture(t), external=[{pitch:75,startTime:0,duration:1}];
  if(change==='unplanned first notes')h.initial.notes=external;
  if(change==='read failure')h.failures.unreadable=true;
  if(change==='lost return')h.failures.loseReturn=true;
  await h.publish();let changed=false;
  interceptStoredWrites(t,{afterCommit(writes){
    if(!changed&&writes.some(w=>ledgerWrite(w)?.publication?.parts[0]?.createdSnapshot)){changed=true;
      if(change==='name')h.initial.name='Player';
      if(change==='notes')h.initial.notes=external;
      if(change==='duration')h.initial.duration++;
    }
  }});
  await assert.rejects(h.confirm());assert.ok(h.row.clip);
  const part=(await h.ledger())!.publication!.parts[0]!;
  assert.equal(part.clipStarted,true);assert.equal(part.clipId,change==='lost return'?undefined:String(h.row.clip.handle.id));
  assert.equal(!!part.createdSnapshot,!['read failure','lost return'].includes(change));
  if(change==='lost return'){h.initial.name=part.name;h.initial.notes=part.sources;}
  h.failures.unreadable=false;
  await h.reopen();await assert.rejects(h.recheck());await assert.rejects(h.recheck());
  assert.deepEqual(h.writes,{create:[part.durationBeats],name:0,notes:0});assert.ok((await h.ledger())!.publication);
  if(change==='name')assert.equal(h.initial.name,'Player');
  if(change==='notes'||change==='unplanned first notes')assert.deepEqual(h.initial.notes,external);
  if(change==='duration')assert.equal(h.initial.duration,part.durationBeats+1);
});

for(const phase of ['before','after'] as const)for(const step of ['reservation','identity','terminal','eventRecorded'] as const)
test(`Session ${step} ${phase} commit preserves the SDK witness and one receipt across reopen`,async t=>{
  const h=await fixture(t);await h.publish();
  let failed=false, id='';
  const inject=(write:StoredWrite)=>{
    const ledger=ledgerWrite(write);if(!ledger)return;
    id ||= ledger.publication?.id ?? '';
    const part=ledger.publication?.parts[0],receipt=ledger.publicationReceipts?.at(-1);
    const match=step==='reservation'?part?.clipStarted && !part.clipId:step==='identity'?part?.createdSnapshot:
      step==='terminal'?receipt && !receipt.eventRecorded:receipt?.eventRecorded;
    if(!failed && match){failed=true;throw Error(`${phase} ${step}`);}
  };
  const restore=interceptStoredWrites(t,phase==='before'?{beforeWrite:inject}:{afterCommit:writes=>writes.forEach(inject)});
  if(step==='identity')await h.confirm();else await assert.rejects(h.confirm());
  restore();assert.equal(failed,true);const checkpoint=(await h.ledger())!;
  if(step==='reservation')assert.equal(checkpoint.publication!.parts[0]!.clipStarted,undefined);
  if(step==='terminal')assert.equal(!!checkpoint.publication,phase==='before');
  if(step==='eventRecorded')assert.equal(checkpoint.publicationReceipts![0]!.eventRecorded,phase==='after');
  const expected=step==='reservation'?{create:[],name:0,notes:0}:{create:[2],name:1,notes:1};
  assert.deepEqual(h.writes,expected);
  await h.reopen();await h.recheck();await h.recheck();
  const done=(await h.ledger())!,status=step==='reservation'?'cancelled':'applied';
  assert.equal(done.publication,undefined);assert.equal(done.publicationReceipts!.length,1);
  assert.equal(done.publicationReceipts![0]!.id,id);assert.equal(done.publicationReceipts![0]!.status,status);
  assert.equal(done.publicationReceipts![0]!.eventRecorded,true);assert.equal(done.targets.length,status==='applied'?1:0);
  const results=(await loadSessionRecoveryEvents(h.dir,h.session.id)).filter(e=>e.kind==='apply_result');
  assert.deepEqual(results.map(e=>[e.applyOperation?.id,e.applyOperation?.status]),[[id,status]]);
  assert.deepEqual(h.writes,expected);
});

for(const phase of ['before','after'] as const)test(`apply_result ${phase} event commit is recovered once without SDK writes`,async t=>{
  const h=await fixture(t);await h.publish();
  let inserting=false,failed=false;
  const run=StatementSync.prototype.run;
  const observe=t.mock.method(StatementSync.prototype,'run',function(this:StatementSync,...args:unknown[]){
    if(this.sourceSQL.startsWith('INSERT INTO session_event_records(') && args[2]==='apply_result'){
      inserting=true;
      if(phase==='before'&&!failed){failed=true;throw Error('event write unavailable');}
    }
    return Reflect.apply(run,this,args);
  });
  const release=interceptStoredWrites(t,{afterCommit(){if(phase==='after'&&inserting&&!failed){failed=true;throw Error('lost event acknowledgement');}}});
  await assert.rejects(h.confirm());release();observe.mock.restore();assert.equal(failed,true);
  const receipt=(await h.ledger())!.publicationReceipts![0]!;
  assert.equal(receipt.eventRecorded,false);
  const results=async()=>(await loadSessionRecoveryEvents(h.dir,h.session.id)).filter(e=>e.kind==='apply_result').map(e=>e.applyOperation?.id);
  assert.deepEqual(await results(),phase==='after'?[receipt.id]:[]);
  await h.reopen();await h.recheck();await h.recheck();
  assert.deepEqual(await results(),[receipt.id]);assert.equal((await h.ledger())!.publicationReceipts![0]!.eventRecorded,true);
  assert.deepEqual(h.writes,{create:[2],name:1,notes:1});
});

test('a persistent failure to store returned evidence leaves only the reservation, even when a matching Clip is visible',async t=>{
  const h=await fixture(t);await h.publish();let attempts=0;
  const restore=interceptStoredWrites(t,{beforeWrite(w){if(ledgerWrite(w)?.publication?.parts[0]?.clipId){attempts++;throw Error('evidence unavailable');}}});
  await assert.rejects(h.confirm());restore();
  assert.equal(attempts,2);const part=(await h.ledger())!.publication!.parts[0]!;
  assert.equal(part.clipStarted,true);assert.equal(part.clipId,undefined);assert.equal(part.createdSnapshot,undefined);
  h.initial.name=part.name;h.initial.notes=part.sources;await h.reopen();await assert.rejects(h.recheck());
  assert.deepEqual(h.writes,{create:[2],name:0,notes:0});
});

for(const fault of ['partial','applied'] as const)test(`an exact returned Clip recovers as ${fault} with a read-only recheck and retains its result on reopen`,async t=>{
  const h=await fixture(t);h.failures.failName=fault==='partial';h.failures.loseNotes=fault==='applied';
  await h.publish();await assert.rejects(h.confirm());
  const pending=(await h.ledger())!.publication!,written=structuredClone(h.writes);
  assert.equal(pending.parts[0]!.clipId,String(h.row.clip!.handle.id));
  assert.deepEqual(pending.parts[0]!.createdSnapshot!.notes,[]);
  await h.reopen();await h.recheck();await h.reopen();await h.recheck();
  const result=h.window.snapshot().live!,receipt=(await h.ledger())!.publicationReceipts![0]!;
  assert.equal(result.status,'offline');assert.equal(result.lastResult?.status,fault);
  assert.equal(result.lastResult?.targets.length,fault==='partial'?0:1);assert.equal(result.canPublish,true);
  assert.equal(!!result.canLink,fault==='applied');assert.equal(receipt.id,pending.id);assert.equal(receipt.eventRecorded,true);
  if(fault==='partial'){
    await assert.rejects(h.call('live_enable'));const choice=(await h.choices())[0]!;
    await h.prepare(choice.token);await h.call('live_cancel_project',{token:h.window.snapshot().live!.preview!.token});
  }
  assert.deepEqual(h.writes,written);
});

test('Session publication and target recalculation use a selected part with the score-wide repeat and rest tail', async t => {
  const unsupported = playedNote('bass').replace('</note>', '<play><other-play type="bow">custom</other-play></play></note>');
  const input = score('<barline location="left"><repeat direction="forward"/></barline>' + unsupported +
    '<note><rest/><duration>3</duration><type>half</type><dot/></note><barline location="right"><repeat direction="backward"/></barline>');
  const h = await fixture(t, input);
  await assert.rejects(h.publish(), /explicit note playback techniques/);
  assert.deepEqual(h.writes.create, []);
  await h.prepare(await h.token(), {partIds: ['P1']});
  await h.confirm();
  assert.deepEqual(h.writes.create, [8]);
  const contents = () => h.initial.notes.map(n => [n.pitch, n.startTime, n.duration]);
  assert.deepEqual(contents(), [[60, 0, 1], [60, 4, 1]]);
  const target = (await h.ledger())!.targets[0]!;
  assert.equal(target.partId, 'P1');
  await h.call('live_enable');
  await h.call('edit', {edits: [{type: 'set-pitch', noteId: 'other', pitch: {step: 'D', octave: 4}}]});
  await waitForScore(() => h.window.snapshot().live?.status === 'synced');
  assert.deepEqual(contents(), [[62, 0, 1], [62, 4, 1]]);
  assert.deepEqual(h.writes, {create: [8], name: 1, notes: 2});
  assert.equal((await readScoreOriginal(h.dir, h.session.id, h.params().draftId))!.bytes.toString(), input);
});

test('a part with only measured rests keeps its original empty name and publishes one named Session Clip',async t=>{
  const xml=score('<note><rest/><duration>4</duration><type>whole</type></note>','');
  const h=await fixture(t,xml);const preview=(await h.publish()).live!.preview!;
  const action=preview.actions![0]!;
  assert.equal(action.type,'create_session_midi_clip');if(action.type!=='create_session_midi_clip')throw Error('expected Session action');
  assert.equal(action.name,'P2');assert.deepEqual(action.notes,[]);assert.equal(action.durationBeats,4);
  await h.confirm();assert.equal(h.initial.name,'P2');assert.deepEqual(h.initial.notes,[]);assert.equal(h.window.snapshot().live?.lastResult?.status,'applied');
  assert.equal((await readScoreOriginal(h.dir,h.session.id,h.params().draftId))!.bytes.toString(),xml);
});

test('simultaneous same-pitch voices report their required Clip count and retain the draft',async t=>{
  const h=await fixture(t,score(playedNote('one')+'<backup><duration>1</duration></backup>'+playedNote('two').replace('<type>', '<voice>2</voice><type>')));
  const before=(await readScoreDraft(h.dir,h.session.id,h.params().draftId)).document;
  await assert.rejects(h.publish(),/needs 2 Live Clips/);assert.deepEqual(h.writes.create,[]);
  assert.deepEqual((await readScoreDraft(h.dir,h.session.id,h.params().draftId)).document,before);
});


function addRejectingSlot(h: Awaited<ReturnType<typeof fixture>>) {
  const nextSlot=h.object(ClipSlot.prototype,{handle:{id:70n},parent:h.track});
  let occupant:MidiClip<'1.0.0'>|null=null;
  let creates=0,noteWrites=0;
  Object.defineProperties(nextSlot,{
    clip:{get:()=>occupant},
    createMidiClip:{value:async(duration:number)=>{
      creates++;
      const returned=h.object(MidiClip.prototype,{handle:{id:71n},parent:nextSlot,startTime:0,endTime:duration,
        startMarker:0,endMarker:duration,duration,loopStart:0,loopEnd:duration,looping:true});
      Object.defineProperties(returned,{notes:{get:()=>[],set:()=>{noteWrites++;throw Error('notes rejected');}},name:{writable:true,value:'Clip'}});
      occupant=returned;return returned;
    }},
  });
  h.data.clipSlots.push(nextSlot);
  return () => ({creates,noteWrites});
}

test('a partial Session republish keeps the last complete Clip active for this part',async t=>{
  const h=await fixture(t);await h.publish();await h.confirm();
  const first=(await h.ledger())!.targets[0]!,firstClip=h.row.clip!;
  const counts = addRejectingSlot(h);await h.publish();await assert.rejects(h.confirm());
  await h.reopen();await h.recheck();await h.recheck();
  assert.equal(h.window.snapshot().live?.lastResult?.status,'partial');
  assert.deepEqual(h.window.snapshot().live?.sources?.map(s=>s.targetId),[first.targetId]);
  assert.equal((await h.ledger())!.targets.length,1);assert.equal(h.row.clip,firstClip);
  assert.deepEqual(counts(),{creates:1,noteWrites:1});assert.equal(h.window.snapshot().live?.canLink,true);
});

test('Session publication from a project source retains that source and allows MIDI-only low-risk review',async t=>{
  const h=await fixture(t);
  await h.window.importFile('Second.musicxml',Buffer.from(repeated),h.params());
  const sourceId=h.window.snapshot().workspace.sources![1]!.id;
  await updateSession(h.dir,h.session.id,{approvalMode:'low-risk',editScopes:['midi']});
  const review=await h.prepare(await h.token(),{sourceId});
  assert.equal(review.live?.preview?.purpose,'publish');assert.equal(h.writes.create.length,0);
  await h.confirm();const target=(await h.ledger())!.targets[0]!;
  assert.equal(target.partId,'P2');assert.equal(target.sourceId,sourceId);
  assert.deepEqual(h.initial.notes.map(n=>n.pitch),[48,48]);
});

test('reading Session choices leaves an unsaved score revision available for a later publish save',async t=>{
  const h=await fixture(t),baseline=await readScoreDraft(h.dir,h.session.id,h.params().draftId);
  const restore=interceptStoredWrites(t,{beforeWrite(w){if(w.key.includes('/drafts/'))throw Error('draft save unavailable');}});
  await assert.rejects(h.call('edit',{edits:[{type:'set-pitch',noteId:'bass',pitch:{step:'F',octave:3}}]}));
  assert.equal(h.window.snapshot().saveState,'unsaved');const choice=await h.token();
  assert.equal(h.window.snapshot().saveState,'unsaved');
  assert.equal((await readScoreDraft(h.dir,h.session.id,h.params().draftId)).document.revision,baseline.document.revision);
  restore();await h.prepare(choice);assert.equal(h.window.snapshot().saveState,'saved');await h.confirm();
  assert.deepEqual(h.initial.notes.map(n=>n.pitch),[53,53]);
});

for(const count of [4096,4097] as const)test(`single-Clip action validates a selected part with ${count} performed notes`,async t=>{
  const xml = noteLimitScore(count);
  const h=await fixture(t,xml);
  if(count===4096){
    const action=(await h.publish()).live!.preview!.actions![0]!;
    assert.equal(action.type,'create_session_midi_clip');
    if(action.type==='create_session_midi_clip')assert.equal(action.notes.length,count);
    await h.confirm();await h.reopen();await h.call('live_enable');
    assert.equal(h.window.snapshot().live?.status,'synced');assert.equal(h.initial.notes.length,count);
    assert.deepEqual(h.writes,{create:[4097],name:1,notes:1});
    const before=h.params().expectedRevision;
    await h.call('edit',{edits:[{type:'insert-event',position:{partId:'P2',measureIndex:1,offset:'0',voice:'1',staff:1},
      content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'F',octave:3}}]},duration:{value:'quarter',dots:0}}]});
    await waitForScore(()=>h.window.snapshot().live?.status==='conflict');
    assert.equal(h.window.snapshot().saveState,'saved');assert.equal(h.params().expectedRevision,before+1);
    assert.equal(h.initial.notes.length,count);assert.deepEqual(h.writes,{create:[4097],name:1,notes:1});
  }else {
    await assert.rejects(h.publish(),/Shorten or split the part before publishing/);
    assert.deepEqual(h.writes.create,[]);
  }
});


test('a lost window connection after returned identity is durable preserves the Clip and stops every setter',async t=>{
  const h=await fixture(t);await h.publish();let revoked=false;
  interceptStoredWrites(t,{afterCommit(writes){if(!revoked && writes.some(w=>ledgerWrite(w)?.publication?.parts[0]?.createdSnapshot)){
    revoked=true;h.window.revokeLive();
  }}});
  await assert.rejects(h.confirm());assert.equal(revoked,true);
  const part=(await h.ledger())!.publication!.parts[0]!;
  assert.equal(part.clipId,String(h.row.clip!.handle.id));assert.deepEqual(part.createdSnapshot!.notes,[]);
  await h.reopen();await h.recheck();assert.equal((await h.ledger())!.publicationReceipts![0]!.status,'partial');
  assert.deepEqual(h.writes,{create:[2],name:0,notes:0});
});


test('confirmation executes the current SDK wrappers for the same reviewed Track and Slot handles',async t=>{
  const h=await fixture(t);await h.publish();
  const slots:ClipSlot<'1.0.0'>[]=[];
  const track=h.object(MidiTrack.prototype,{...h.data,clipSlots:slots});
  const slot=h.object(ClipSlot.prototype,{handle:h.slot.handle,parent:track});
  let creates=0;
  Object.defineProperties(slot,{
    clip:{get:()=>h.row.clip},
    createMidiClip:{value:(duration:number)=>{creates++;return h.slot.createMidiClip(duration);}},
  });
  slots.push(slot);h.songData.tracks[1]=track;
  await h.confirm();assert.equal(creates,1);assert.equal(h.writes.create.length,1);
  assert.equal(h.window.snapshot().live?.lastResult?.status,'applied');
});


test('recheck settles a later pending linked edit ahead of the stored publication receipt',async t=>{
  const h=await fixture(t);await h.publish();await h.confirm();const published=(await h.ledger())!.publicationReceipts![0]!;
  await h.call('live_enable');h.failures.loseNotes=true;
  await h.call('edit',{edits:[{type:'set-pitch',noteId:'bass',pitch:{step:'D',octave:3}}]});
  await waitForScore(()=>h.window.snapshot().live?.status==='unconfirmed');
  const pending=(await h.ledger())!.operations.at(-1)!;assert.equal(pending.status,'pending');assert.notEqual(pending.id,published.id);
  h.failures.loseNotes=false;const writes=structuredClone(h.writes);
  await h.reopen();
  assert.equal(h.window.snapshot().live?.lastResult?.status,'pending');
  assert.deepEqual(h.window.snapshot().live?.lastResult?.targets.map(t=>t.targetId),published.targetIds);
  await h.recheck();
  const settled=(await h.ledger())!.operations.at(-1)!;assert.equal(settled.id,pending.id);assert.equal(settled.status,'applied');
  assert.equal(settled.eventRecorded,true);assert.equal(h.window.snapshot().live?.lastResult?.revision,settled.revision);
  assert.deepEqual(h.writes,writes);
});


test('a different Song exposed when creation returns cannot supply the original Clip snapshot',async t=>{
  const h=await fixture(t);await h.publish();
  h.failures.beforeReturn=()=>{h.application.song=h.object(Object.getPrototypeOf(h.song),{handle:{id:777n},tracks:h.song.tracks});};
  await assert.rejects(h.confirm());const part=(await h.ledger())!.publication!.parts[0]!;
  assert.equal(part.clipId,String(h.row.clip!.handle.id));assert.equal(part.createdSnapshot,undefined);
  h.application.song=h.song;await h.reopen();await assert.rejects(h.recheck());
  assert.deepEqual(h.writes,{create:[2],name:0,notes:0});
});

for (const last of ['publication','linked edit'] as const) test(`reopening restores the latest ${last} when both operations share a score revision`,async t=>{
  const h=await fixture(t);
  await h.publish(); await h.confirm();
  const target=(await h.ledger())!.targets[0]!.targetId!;
  await h.call('edit',{edits:[{type:'set-pitch',noteId:'bass',pitch:{step:'D',octave:3}}]});
  addRejectingSlot(h);
  const partialPublication = async () => {
    await h.prepare(await h.token(),{partIds:['P1']});
    await assert.rejects(h.confirm()); await h.recheck();
  };
  const linkedEdit = async () => {
    await h.call('live_enable');
    await h.call('live_confirm',{token:h.window.snapshot().live!.preview!.token});
    await waitForScore(()=>h.window.snapshot().live?.status==='synced');
  };
  if (last==='publication') { await linkedEdit(); await partialPublication(); }
  else { await partialPublication(); await linkedEdit(); }
  const ledger=(await h.ledger())!,publication=ledger.publicationReceipts!.at(-1)!,operation=ledger.operations.at(-1)!;
  assert.equal(publication.revision,operation.revision);
  assert.deepEqual((await loadSessionRecoveryEvents(h.dir,h.session.id)).filter(e=>e.kind==='apply_result').slice(-2).map(e=>e.applyOperation!.id),
    last==='publication'?[operation.id,publication.id]:[publication.id,operation.id]);
  const expected=h.window.snapshot().live!.lastResult!;
  assert.equal(expected.status,last==='publication'?'partial':'applied');
  assert.deepEqual(expected.targets.map(t=>t.targetId),last==='publication'?[]:[target]);
  await h.reopen();assert.deepEqual(h.window.snapshot().live?.lastResult,expected);
  // Older ledgers can survive removal of their Session history.
  if (last==='linked edit') {
    await deleteSessionEvents(h.dir,h.session.id);await h.reopen();
    assert.deepEqual(h.window.snapshot().live?.lastResult,{revision:publication.revision,status:'partial',targets:[]});
  }
});

test('each slot scan reads names once per eligible track and scene and observes every current occupant',async t=>{
  const h=await fixture(t);
  const counts={scenes:0,trackNames:0,sceneNames:0,occupants:0};
  const names=['Verse','Chorus','Bridge'];
  const scenes=names.map((_,i)=>({get name(){ counts.sceneNames++;return names[i]; }}));
  Object.defineProperty(h.song,'scenes',{get(){ counts.scenes++;return scenes; }});
  const occupied=new Set(['0/1','0/2','1/2']);
  for (const [i,track] of h.song.tracks.entries()) {
    Object.defineProperty(track,'name',{get(){ counts.trackNames++;return 'Keys'; }});
    const slots=names.map((_,j)=>{
      const slot=h.object(ClipSlot.prototype,{handle:{id:BigInt(100+i*3+j)},parent:track});
      Object.defineProperty(slot,'clip',{get(){ counts.occupants++;return occupied.has(i+'/'+j)?h.clip:null; }});
      return slot;
    });
    Object.defineProperty(track,'clipSlots',{value:slots});
  }
  const first=await h.choices();
  assert.deepEqual(first.map(s=>[s.trackIndex,s.slotIndex,s.trackName,s.sceneName]),[[0,0,'Keys','Verse'],[1,0,'Keys','Verse'],[1,1,'Keys','Chorus']]);
  assert.equal(new Set(first.map(s=>s.token)).size,first.length);
  assert.deepEqual(counts,{scenes:1,trackNames:2,sceneNames:2,occupants:6});
  names[0]='Intro';occupied.add('0/0');occupied.delete('1/2');
  const next=await h.choices();
  assert.deepEqual(next.map(s=>[s.trackIndex,s.slotIndex,s.sceneName]),[[1,0,'Intro'],[1,1,'Chorus'],[1,2,'Bridge']]);
  assert.deepEqual(counts,{scenes:2,trackNames:3,sceneNames:5,occupants:12});
  await assert.rejects(h.prepare(first[0]!.token));
});

test('publishing an explicit alternate staff keeps the original dual notation and writes one sounding Clip note', async t => {
  const second = '<attributes><staves>2</staves><staff-details number="2"><staff-type>alternate</staff-type></staff-details></attributes>' +
    playedNote('played') + '<backup><duration>1</duration></backup>' + playedNote('tab').replace('</note>','<staff>2</staff><lyric><text>low</text></lyric></note>');
  const xml = score(second), h = await fixture(t,xml);
  await h.publish();
  await h.confirm();
  assert.deepEqual(h.initial.notes.map(n=>[n.pitch,n.startTime,n.duration]),[[48,0,1]]);
  assert.equal((await readScoreOriginal(h.dir,h.session.id,h.params().draftId))!.bytes.toString(),xml);
});

test('a pending Session Clip keeps its publishing activation through recovery and matches no handles in a restored Session',async t=>{
  const h=await fixture(t);h.failures.loseNotes=true;
  await h.publish();await assert.rejects(h.confirm());h.failures.loseNotes=false;
  const before=(await h.ledger())!;assert.equal(before.publication!.projectKey,'score');assert.ok(before.publication!.parts[0]!.clipId);
  const params=h.params();await h.window.close();
  await restoreSession(h.dir,h.session.id,{projectKey:'other',scope:h.session.scope});
  const next=await createScoreWindowState({storageDirectory:h.dir,sessionId:h.session.id,projectKey:'other',source:{kind:'draft',id:params.draftId},
    live:{context:h.context,mutationQueue:h.queue,interaction:{target:{}} as never}});t.after(()=>next.close());
  const writes={...h.writes,create:[...h.writes.create]};
  await assert.rejects(next.trustedOperate('live_recheck',{draftId:params.draftId}));
  assert.deepEqual(await readProjectClipLedger(h.dir,h.session.id,params.draftId,{projectKey:'other'}),before);assert.deepEqual(h.writes,writes);
});
