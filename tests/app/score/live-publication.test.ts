import assert from 'node:assert/strict';
import test from 'node:test';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CuePoint, MidiClip, MidiTrack, type NoteDescription } from '@ableton-extensions/sdk';
import { createScoreWindowState } from '../../../src/app/score/window-state.js';
import { LiveMutationQueue } from '../../../src/app/live-mutation-queue.js';
import { createSession, updateSession } from '../../../src/storage/sessions.js';
import { readProjectClipLedger, scorePublicationDigest, withProjectClipLedger, type ScorePublicationIntent } from '../../../src/storage/score-live-project.js';
import { readScoreDraft, readScoreOriginal } from '../../../src/storage/score-drafts.js';
import { inspectScoreDocument } from '../../../src/score/document.js';
import { scoreClipFixture } from '../../live/support/score-clip.test-harness.js';
import { waitForScore } from './support/window-fixture.js';
import { interceptStoredWrites } from '../../storage/support/sqlite-fault-test-helpers.js';
import { sessionMutationFence } from '../../../src/app/session/session-fences.js';
import { sessionMutationFenceKey } from '../../../src/app/session/session-mutation-fence.js';

const xml = '<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part><score-part id="P2"><part-name>Bass</part-name></score-part></part-list>' + ['P1','P2'].map((id,i)=>`<part id="${id}"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes><direction id="words-${id}"><direction-type><words>Keep this</words></direction-type><sound tempo="108"/></direction><barline location="left"><repeat direction="forward"/></barline><note id="note-${id}"><pitch><step>C</step><octave>${4-i}</octave></pitch><duration>4</duration><type>whole</type></note><barline location="right"><repeat direction="backward"/></barline></measure></part>`).join('')+'</score-partwise>';

async function fixture(t:test.TestContext) {
  const host=scoreClipFixture(); host.songData.tracks.length=0;
  let markerExtension=0, next=100n, failNotes=false, loseClip=false,moveCreated=false,failOutput:number|undefined;
  const created:{track:MidiTrack<'1.0.0'>; clip:MidiClip<'1.0.0'>|undefined; notes:NoteDescription[]}[]=[];
  Object.defineProperties(host.song, {tempo:{configurable:true,writable:true,value:120},scenes:{value:[]},cuePoints:{value:[]},mainTrack:{value:undefined},returnTracks:{value:[]},gridQuantization:{value:6},gridIsTriplet:{value:false},scaleMode:{value:false},rootNote:{value:0},scaleName:{value:'Major'},scaleIntervals:{value:[0,2,4,5,7,9,11]},
    createMidiTrack:{value:async()=>{
      const trackData={handle:{id:next++},parent:host.song,name:'MIDI',devices:[],mute:false,solo:false,mutedViaSolo:false,arm:false,groupTrack:null,arrangementClips:[] as MidiClip<'1.0.0'>[],clipSlots:[],takeLanes:[]};
      const track=host.object(MidiTrack.prototype,trackData), row={track,notes:[] as NoteDescription[],clip:undefined as MidiClip<'1.0.0'>|undefined};
      Object.defineProperty(track,'name',{get:()=>trackData.name,set:value=>{trackData.name=value;}});
      Object.defineProperty(track,'createMidiClip',{value:async(startTime:number,duration:number)=>{
        const data={handle:{id:next++},parent:track,name:'Clip',startTime:startTime+(moveCreated?4:0),endTime:startTime+duration,duration,startMarker:0,endMarker:duration+markerExtension,loopStart:0,loopEnd:duration,looping:false};
        const clip=host.object(MidiClip.prototype,data);row.clip=clip;trackData.arrangementClips.push(clip);
        Object.defineProperties(clip,{name:{get:()=>data.name,set:value=>{data.name=value;}},notes:{get:()=>row.notes,set:(notes:NoteDescription[])=>{
          row.notes=[...new Map(notes.map(note=>[JSON.stringify([note.pitch,note.startTime]),note])).values()];
          if(failNotes||failOutput===created.indexOf(row))throw new Error('lost write acknowledgement');
        }}});
        if(loseClip)throw new Error('lost create handle');return clip;
      }});
      created.push(row);host.songData.tracks.push(track);return track;
    }}});
  Object.assign(host.context,{withinTransaction:(work:()=>void)=>work()});
  const dir=await mkdtemp(join(tmpdir(),'score-publish-')),session=await createSession(dir,{projectKey:'score',title:'Publication',scope:{kind:'selection',identity:'set',label:'Set'}});
  const queue=new LiveMutationQueue(),options={storageDirectory:dir,sessionId:session.id,projectKey:'score',live:{context:host.context,interaction:{target:{}} as never,mutationQueue:queue}};
  const window=await createScoreWindowState(options);await window.importFile('Original.musicxml',Buffer.from(xml));
  t.after(async()=>{await window.close();await rm(dir,{recursive:true,force:true});});
  const params=()=>({draftId:window.snapshot().draft.id,expectedRevision:window.snapshot().draft.revision});
  const call=(method:string,extra={})=>window.trustedOperate(method,{...params(),...extra});
  const prepare=()=>call('live_publish_prepare',{partIds:['P1','P2'],startBeat:16,syncTempo:true});
  const confirm=()=>call('live_confirm_project',{token:window.snapshot().live!.preview!.token});
  const ledger=()=>readProjectClipLedger(dir,session.id,params().draftId,{projectKey:'score'});
  return {...host,created,window,options,dir,session,queue,params,call,prepare,confirm,ledger,extendMarkers(beats:number){markerExtension=beats;},failNotes(value:boolean){failNotes=value;},failOutput(value:number|undefined){failOutput=value;},loseClip(value:boolean){loseClip=value;},moveCreated(value:boolean){moveCreated=value;}};
}

test('publishing two parts retains original notation and repeats, then linked edit and undo update both created Clips',async t=>{
  const h=await fixture(t),before=(await readScoreDraft(h.dir,h.session.id,h.params().draftId)).document;
  const review=await h.prepare();assert.equal(review.live?.preview?.purpose,'publish');assert.equal(h.created.length,0);
  await h.confirm();assert.equal(h.created.length,2);assert.equal(h.song.tempo,108);
  assert.deepEqual(h.created.map(c=>c.notes.map(n=>[n.pitch,n.startTime,n.duration])),[[[60,0,4],[60,4,4]],[[48,0,4],[48,4,4]]]);
  assert.deepEqual((await readScoreDraft(h.dir,h.session.id,h.params().draftId)).document,before);
  assert.equal((await readScoreOriginal(h.dir,h.session.id,h.params().draftId))!.bytes.toString(),xml);
  assert.equal((await h.ledger())!.targets.length,2);
  await h.call('live_enable');
  const note=inspectScoreDocument(h.window.snapshot().workspace.document).notes.find(n=>n.id==='note-P1')!;
  await h.call('edit',{edits:[{type:'set-pitch',noteId:note.id,pitch:{step:'D',octave:4}}]});
  await waitForScore(()=>h.window.snapshot().live?.status==='synced');assert.deepEqual(h.created[0]!.notes.map(n=>n.pitch),[62,62]);
  await h.call('history',{direction:'undo'});await waitForScore(()=>h.window.snapshot().live?.status==='synced');assert.deepEqual(h.created[0]!.notes.map(n=>n.pitch),[60,60]);
});

test('a lost note acknowledgement is recovered from exact created handles without a second create',async t=>{
  const h=await fixture(t);await updateSession(h.dir,h.session.id,{approvalMode:'everything'});h.failNotes(true);
  await assert.rejects(h.prepare());assert.equal(h.window.snapshot().live?.status,'unconfirmed');assert.equal(h.created.length,1);
  h.failNotes(false);await h.window.trustedOperate('live_recheck',{draftId:h.params().draftId});assert.equal(h.created.length,1);
  assert.equal((await h.ledger())!.targets.length,1);
});

test('lost Clip handles remain unresolved across reopen and reject another publish',async t=>{
  const h=await fixture(t);await updateSession(h.dir,h.session.id,{approvalMode:'everything'});h.loseClip(true);
  await assert.rejects(h.prepare());assert.equal(h.created.length,1);await h.window.close();
  const reopened=await createScoreWindowState({...h.options,source:{kind:'draft' as const,id:h.params().draftId}});t.after(()=>reopened.close());
  assert.equal(reopened.snapshot().live?.status,'unconfirmed');
  await assert.rejects(reopened.trustedOperate('live_recheck',{draftId:h.params().draftId}));
  await assert.rejects(reopened.trustedOperate('live_publish_prepare',{...h.params(),partIds:['P1'],startBeat:16,syncTempo:false}));assert.equal(h.created.length,1);
});

test('publishing a captured leaf keeps its original Clip target alongside the new projection',async t=>{
  const h=await fixture(t);h.songData.tracks.push(h.track);
  Object.defineProperties(h.track,Object.fromEntries(Object.entries({groupTrack:null,mute:false,solo:false,mutedViaSolo:false,arm:false,devices:[]}).map(([key,value])=>[key,{value}])));
  h.clipData.notes=[{pitch:60,startTime:0,duration:4}];Object.assign(h.clipData,{startMarker:0,endMarker:4,loopStart:0,loopEnd:4,duration:4});
  await h.window.openClip(h.clip);await h.call('live_publish_prepare',{partIds:['P1'],startBeat:24,syncTempo:false});await h.confirm();
  const targets=(await h.ledger())!.targets;assert.equal(targets.length,2);assert.equal(targets.filter(t=>t.projection==='notes').length,1);
  assert.equal(targets.find(t=>t.projection!=='notes')!.baseline.identity.clip,String(h.clip.handle.id));
});

test('leaf promotion keeps both part targets on the original source and undo restores its binding',async t=>{
  const h=await fixture(t);await h.prepare();await h.confirm();const ids=(await h.ledger())!.targets.map(t=>t.targetId);
  await h.window.importFile('Second.musicxml',Buffer.from(xml),h.params());
  const ledger=(await h.ledger())!,sourceId=h.window.snapshot().workspace.sources![0]!.id;
  assert.deepEqual(ledger.targets.map(t=>[t.targetId,t.sourceId]),ids.map(id=>[id,sourceId]));
  await h.call('live_enable');await h.call('edit',{sourceId,edits:[{type:'set-pitch',noteId:'note-P1',pitch:{step:'E',octave:4}}]});
  await waitForScore(()=>h.window.snapshot().live?.status==='synced');assert.deepEqual(h.created[0]!.notes.map(n=>n.pitch),[64,64]);
  await h.call('history',{direction:'undo'});await waitForScore(()=>h.window.snapshot().live?.status==='synced');
  await h.call('history',{direction:'undo'});assert.equal(h.window.snapshot().workspace.sources,undefined);assert.equal(h.window.snapshot().live?.canLink,true);
});

test('publication reserves SDK identities before setters and recovers a lost final storage acknowledgement',async t=>{
  const h=await fixture(t);await h.prepare();let failed=false,hadTrack=false,hadClip=false;
  const restore=interceptStoredWrites(t,{afterCommit(writes){for(const write of writes){if(!write.key.includes('/live-project/'))continue;const value=JSON.parse(write.bytes.toString());
    if(value.publication?.parts[0]?.trackId)hadTrack=true;if(value.publication?.parts[0]?.clipId){assert.equal(hadTrack,true);hadClip=true;}
    if(!failed&&value.publicationReceipts?.length){assert.equal(hadClip,true);failed=true;throw new Error('lost final acknowledgement');}
  }}});
  await assert.rejects(h.confirm());restore();assert.equal(failed,true);assert.equal(h.created.length,2);
  await h.window.trustedOperate('live_recheck',{draftId:h.params().draftId});assert.equal(h.created.length,2);assert.equal((await h.ledger())!.targets.length,2);
});

for(const change of ['scope','set','disconnect'] as const)test(`queued publication rechecks ${change} before creating any track`,async t=>{
  const h=await fixture(t);await updateSession(h.dir,h.session.id,{approvalMode:'everything'});
  let release!:()=>void;const holding=h.queue.run(new AbortController().signal,()=>new Promise<void>(resolve=>{release=resolve;}));await waitForScore(()=>!!release);
  const pending=h.prepare();await waitForScore(()=>sessionMutationFence.hasQueuedOrActive(sessionMutationFenceKey(h.dir,h.session.id),'score-live'));
  if(change==='scope')await updateSession(h.dir,h.session.id,{editScopes:[]});
  else if(change==='set')h.application.song=h.object(Object.getPrototypeOf(h.song),{handle:{id:999n},tracks:[]});else h.window.revokeLive();
  release();await holding;await assert.rejects(pending);assert.equal(h.created.length,0);
});

test('project owner lanes and selected source parts share the owner history with independent target identities',async t=>{
  const h=await fixture(t);await h.window.importFile('Second.musicxml',Buffer.from(xml),h.params());
  const ownerPart=inspectScoreDocument(h.window.snapshot().workspace.document).parts[0]!.id;
  await h.call('live_publish_prepare',{partIds:[ownerPart],startBeat:8,syncTempo:false});await h.confirm();
  const sourceId=h.window.snapshot().workspace.sources![1]!.id;
  await h.call('live_publish_prepare',{sourceId,partIds:['P1','P2'],startBeat:16,syncTempo:false});await h.confirm();
  const targets=(await h.ledger())!.targets;assert.equal(targets.length,3);assert.equal(targets[0]!.sourceId,undefined);
  assert.deepEqual(targets.slice(1).map(t=>t.sourceId),[sourceId,sourceId]);assert.equal(new Set(targets.map(t=>t.targetId)).size,3);
  await h.call('live_enable');await h.call('edit',{sourceId,edits:[{type:'set-pitch',noteId:'note-P2',pitch:{step:'E',octave:3}}]});
  await waitForScore(()=>h.window.snapshot().live?.status==='synced');assert.deepEqual(h.created[2]!.notes.map(n=>n.pitch),[52,52]);assert.deepEqual(h.created[0]!.notes.map(n=>n.pitch),[60,60]);
  await assert.rejects(h.call('live_reload',{targetId:targets[2]!.targetId}));
  await assert.rejects(h.call('live_capture_new',{sourceId}));
  await h.call('live_capture_new',{targetId:targets[2]!.targetId});assert.equal(h.window.snapshot().live?.canReadSource,true);
});

test('a returned Clip at a different arrangement position remains unconfirmed',async t=>{
  const h=await fixture(t);h.moveCreated(true);await h.prepare();await assert.rejects(h.confirm());
  assert.equal(h.window.snapshot().live?.status,'unconfirmed');assert.equal((await h.ledger())!.targets.length,0);
});

test('a reserved publication keeps its immutable source notes across persistence updates',async t=>{
  const h=await fixture(t);h.failNotes(true);await h.prepare();await assert.rejects(h.confirm());
  const before=(await h.ledger())!.publication!;
  await assert.rejects(withProjectClipLedger(h.dir,h.session.id,h.params().draftId,{projectKey:'score'},async(ledger,_head,_tx,persist)=>{
    ledger.publication!.parts[0]!.sources[0]!.pitch++;await persist();
  }));
  assert.deepEqual((await h.ledger())!.publication,before);
});

test('extending published music beyond its Clip range keeps the longer score locally and pauses note sync',async t=>{
  const h=await fixture(t);await h.prepare();await h.confirm();await h.call('live_enable');
  const before=h.created.map(c=>c.notes.map(n=>({...n})));
  await h.call('edit',{edits:[{type:'insert-measures',partId:'P1',staff:1,beforeMeasureIndex:0,count:1}]});
  await waitForScore(()=>h.window.snapshot().live?.status!=='pending');assert.equal(h.window.snapshot().live?.status,'conflict');
  assert.deepEqual(h.created.map(c=>c.notes),before);assert.equal(h.window.snapshot().saveState,'saved');assert.equal(h.window.snapshot().live?.linked,false);
});

test('linked Arrangement writing preserves the published Clip marker range beyond its placement duration',async t=>{
  const h=await fixture(t);h.extendMarkers(24);await h.prepare();await h.confirm();
  const original=(await h.ledger())!.targets[0]!.baseline.snapshot;
  assert.equal(original.duration,8);assert.equal(original.endMarker,32);
  await h.window.close();
  const reopened=await createScoreWindowState({...h.options,source:{kind:'draft' as const,id:h.params().draftId}});t.after(()=>reopened.close());
  await reopened.trustedOperate('live_enable',h.params());
  await reopened.trustedOperate('edit',{...h.params(),edits:[{type:'insert-measures',partId:'P1',staff:1,beforeMeasureIndex:0,count:1}]});
  await waitForScore(()=>reopened.snapshot().live?.status==='synced');
  const lastBeat=Math.max(...h.created[0]!.notes.map(note=>note.startTime+note.duration));
  assert.ok(lastBeat>original.duration && lastBeat<=original.endMarker);
  assert.equal((await h.ledger())!.targets[0]!.baseline.snapshot.endMarker,32);
});

test('republishing longer parts retires old projections while preserving receipts, old Clips, undo and reopened linkage',async t=>{
  const h=await fixture(t);await h.prepare();await h.confirm();await h.call('live_enable');
  await h.call('edit',{edits:[{type:'set-pitch',noteId:'note-P1',pitch:{step:'D',octave:4}}]});await waitForScore(()=>h.window.snapshot().live?.status==='synced');
  const oldTargets=(await h.ledger())!.targets.map(t=>t.targetId),receipts=(await h.ledger())!.operations,oldMusic=h.created.map(c=>c.notes.map(n=>({...n})));
  await h.call('edit',{edits:[{type:'insert-measures',partId:'P1',staff:1,beforeMeasureIndex:0,count:1}]});await waitForScore(()=>h.window.snapshot().live?.status!=='pending');
  assert.equal(h.window.snapshot().live?.status,'conflict');await h.prepare();await h.confirm();
  assert.deepEqual((await h.ledger())!.operations,receipts);assert.equal((await h.ledger())!.targets.length,4);
  await h.call('live_enable');assert.equal(h.window.snapshot().live?.status,'synced');assert.equal(h.window.snapshot().live?.sources?.length,2);
  assert.ok(h.window.snapshot().live?.sources?.every(t=>!oldTargets.includes(t.targetId)));
  await h.call('edit',{edits:[{type:'set-pitch',noteId:'note-P1',pitch:{step:'E',octave:4}}]});await waitForScore(()=>h.window.snapshot().live?.status==='synced');
  assert.deepEqual(h.created[2]!.notes.map(n=>n.pitch),[64,64]);assert.deepEqual(h.created.slice(0,2).map(c=>c.notes),oldMusic);
  await h.call('history',{direction:'undo'});await waitForScore(()=>h.window.snapshot().live?.status==='synced');assert.deepEqual(h.created[2]!.notes.map(n=>n.pitch),[62,62]);
  await h.window.close();const reopened=await createScoreWindowState({...h.options,source:{kind:'draft' as const,id:h.params().draftId}});t.after(()=>reopened.close());
  await reopened.trustedOperate('live_enable',h.params());assert.equal(reopened.snapshot().live?.status,'synced');assert.equal(reopened.snapshot().live?.sources?.length,2);
  assert.deepEqual(h.created.slice(0,2).map(c=>c.notes),oldMusic);assert.equal(h.created.length,4);
});

test('a partial republish replaces only the verified part and keeps other active parts until their replacement succeeds',async t=>{
  const h=await fixture(t);await h.prepare();await h.confirm();const old=(await h.ledger())!.targets;
  h.failNotes(true);await h.prepare();await assert.rejects(h.confirm());h.failNotes(false);
  await h.window.trustedOperate('live_recheck',{draftId:h.params().draftId});
  const active=h.window.snapshot().live!.sources!;assert.equal(active.length,2);
  assert.equal(active.some(t=>t.targetId===old[0]!.targetId),false);assert.equal(active.some(t=>t.targetId===old[1]!.targetId),true);
  assert.equal((await h.ledger())!.publicationReceipts!.at(-1)!.status,'partial');
  await h.call('live_publish_prepare',{partIds:['P2'],startBeat:16,syncTempo:false});await h.confirm();await h.call('live_enable');
  assert.equal(h.window.snapshot().live?.status,'synced');assert.equal(h.window.snapshot().live?.sources?.length,2);
  assert.ok(h.window.snapshot().live?.sources?.every(t=>!old.some(o=>o.targetId===t.targetId)));
});

test('republishing a leaf after project undo replaces its promoted source projections and preserves future promotion identity',async t=>{
  const h=await fixture(t);await h.prepare();await h.confirm();const old=(await h.ledger())!.targets.map(t=>t.targetId);
  await h.window.importFile('Second.musicxml',Buffer.from(xml),h.params());const sourceId=(await h.ledger())!.leafSourceId!;
  await h.call('history',{direction:'undo'});await h.prepare();await h.confirm();await h.call('live_enable');
  assert.equal(h.window.snapshot().live?.sources?.length,2);assert.ok(h.window.snapshot().live?.sources?.every(t=>!old.includes(t.targetId)));
  await h.window.importFile('Third.musicxml',Buffer.from(xml),h.params());
  assert.equal(h.window.snapshot().workspace.sources![0]!.id,sourceId);assert.equal((await h.ledger())!.leafSourceId,sourceId);
  assert.deepEqual(h.window.snapshot().live?.sources?.map(t=>t.sourceId),[sourceId,sourceId]);
  await h.call('live_enable');assert.equal(h.window.snapshot().live?.status,'synced');
});

test('appending a Clip after whole-project republication uses the active output origin for document, ledger and locators',async t=>{
  const h=await fixture(t);await h.window.importFile('Second.musicxml',Buffer.from(xml),h.params());
  const ownerPart=inspectScoreDocument(h.window.snapshot().workspace.document).parts[0]!.id;
  await h.call('live_publish_prepare',{partIds:[ownerPart],startBeat:8,syncTempo:false});await h.confirm();
  await h.call('live_publish_prepare',{partIds:[ownerPart],startBeat:16,syncTempo:false});await h.confirm();
  h.songData.tracks.push(h.track);Object.defineProperties(h.track,Object.fromEntries(Object.entries({groupTrack:null,mute:false,solo:false,mutedViaSolo:false,arm:false,devices:[]}).map(([key,value])=>[key,{value}])));
  Object.assign(h.clipData,{notes:[{pitch:60,startTime:0,duration:4}],startTime:32,endTime:36,startMarker:0,endMarker:4,loopStart:0,loopEnd:4,duration:4,looping:false});
  const token=(await h.window.trustedOperate('live_list',{})).liveClips!.find(c=>c.trackName==='Lead')!.token;await h.call('live_append',{token});
  const document=(await readScoreDraft(h.dir,h.session.id,h.params().draftId)).document;if(document.version!==3)throw new Error('Expected project');
  const sourceId=document.sources.at(-1)!.id,target=(await h.ledger())!.targets.find(t=>t.sourceId===sourceId)!;
  assert.equal(document.occurrences.find(o=>o.sourceId===sourceId)!.at,'16');assert.equal(target.projectBeat,16);
  assert.equal(h.window.snapshot().live?.canImportLocators,true);assert.equal(h.window.snapshot().live?.sources?.length,2);
  h.song.cuePoints.push(h.object(CuePoint.prototype,{handle:{id:999n},time:20,name:'Opening'}));
  await h.call('live_import_locators');assert.equal(h.window.snapshot().workspace.sections!.find(s=>s.text==='Opening')!.at,'4');
});

test('whole-project publication keeps the displayed zero after captured material extends the project front',async t=>{
  const h=await fixture(t);h.songData.tracks.push(h.track);
  Object.defineProperties(h.track,Object.fromEntries(Object.entries({groupTrack:null,mute:false,solo:false,mutedViaSolo:false,arm:false,devices:[]}).map(([key,value])=>[key,{value}])));
  Object.assign(h.clipData,{notes:[{pitch:60,startTime:0,duration:4}],startTime:20,endTime:24,startMarker:0,endMarker:4,loopStart:0,loopEnd:4,duration:4,looping:false});
  await h.window.openClip(h.clip);
  const early=h.object(MidiClip.prototype,{...h.clipData,handle:{id:6n},name:'Early',startTime:16,endTime:20});h.trackData.arrangementClips.push(early);
  const token=(await h.window.trustedOperate('live_list',{})).liveClips!.find(c=>c.name==='Early')!.token;await h.call('live_append',{token});
  assert.equal(h.window.snapshot().live?.canImportLocators,true);
  const part=inspectScoreDocument(h.window.snapshot().workspace.document).parts[0]!.id;
  await h.call('live_publish_prepare',{partIds:[part],startBeat:16,syncTempo:false});await h.confirm();
  const target=(await h.ledger())!.targets.find(t=>t.projection==='notes')!;assert.equal(target.projectBeat,-4);
  assert.equal(h.window.snapshot().live?.sources?.find(t=>t.targetId===target.targetId)!.projectBeat,0);assert.equal(h.window.snapshot().live?.canImportLocators,true);
  h.song.cuePoints.push(h.object(CuePoint.prototype,{handle:{id:999n},time:20,name:'Start'}));await h.call('live_import_locators');
  assert.equal(h.window.snapshot().workspace.sections!.find(s=>s.text==='Start')!.at,'4');
  await h.window.close();const reopened=await createScoreWindowState({...h.options,source:{kind:'draft' as const,id:h.params().draftId}});t.after(()=>reopened.close());
  assert.equal(reopened.snapshot().live?.canImportLocators,true);
});

test('project output stays with its project across leaf undo, leaf publication and a different promotion',async t=>{
  const h=await fixture(t);await h.window.importFile('Second.musicxml',Buffer.from(xml),h.params());
  const part=inspectScoreDocument(h.window.snapshot().workspace.document).parts[0]!.id;
  await h.call('live_publish_prepare',{partIds:[part],startBeat:16,syncTempo:false});await h.confirm();const whole=(await h.ledger())!.targets[0]!,oldNotes=h.created[0]!.notes.map(n=>({...n}));
  await h.call('history',{direction:'undo'});await h.prepare();await h.confirm();
  const canonical=(await h.ledger())!.leafSourceId;assert.ok(canonical);assert.deepEqual(h.window.snapshot().live?.sources?.map(t=>t.sourceId),[canonical,canonical]);
  await h.call('live_enable');await h.call('edit',{edits:[{type:'set-pitch',noteId:'note-P1',pitch:{step:'D',octave:4}}]});await waitForScore(()=>h.window.snapshot().live?.status==='synced');
  assert.deepEqual(h.created[1]!.notes.map(n=>n.pitch),[62,62]);assert.deepEqual(h.created[0]!.notes,oldNotes);
  await h.window.importFile('Third.musicxml',Buffer.from(xml),h.params());
  assert.equal((await h.ledger())!.targets.find(t=>t.targetId===whole.targetId)!.sourceId,undefined);
  assert.equal(h.window.snapshot().workspace.sources![0]!.id,canonical);assert.equal(h.window.snapshot().live?.sources?.length,2);
  await h.call('live_enable');assert.equal(h.window.snapshot().live?.status,'synced');
  await h.window.close();const reopened=await createScoreWindowState({...h.options,source:{kind:'draft' as const,id:h.params().draftId}});t.after(()=>reopened.close());
  await reopened.trustedOperate('live_enable',h.params());assert.equal(reopened.snapshot().live?.status,'synced');assert.deepEqual(h.created[0]!.notes,oldNotes);
});

const unisonXml='<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note id="a" dynamics="60"><pitch><step>C</step><octave>4</octave></pitch><duration>8</duration><voice>1</voice><type>half</type></note><backup><duration>8</duration></backup><note id="b" dynamics="90"><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><voice>2</voice><type>quarter</type></note><note id="c"><pitch><step>C</step><octave>4</octave></pitch><duration>8</duration><voice>2</voice><type>half</type></note></measure></part></score-partwise>';
async function unisonFixture(t:test.TestContext) {
  const h=await fixture(t);await h.window.importFile('Unisons.musicxml',Buffer.from(unisonXml));
  const publish=()=>h.call('live_publish_prepare',{partIds:['P1'],startBeat:16,syncTempo:false});
  return {...h,publish};
}
const music=(notes:readonly NoteDescription[])=>notes.map(n=>[n.pitch,n.startTime,n.duration,n.velocity,n.releaseVelocity]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));

test('same-pitch simultaneous unisons use the minimum separate Clip lanes with every duration and velocity retained',async t=>{
  const h=await unisonFixture(t),before=(await readScoreDraft(h.dir,h.session.id,h.params().draftId)).document;
  const review=await h.publish();assert.equal(review.live!.preview!.actions!.filter(a=>a.type==='create_midi_track').length,2);
  await h.confirm();assert.deepEqual(h.created.map(c=>c.notes.length),[2,1]);
  const all=h.created.flatMap(c=>c.notes);assert.equal(all.length,3);
  assert.deepEqual(all.map(n=>[n.startTime,n.duration]).sort(),[[0,1],[0,2],[1,2]]);
  assert.equal(new Set(all.filter(n=>n.startTime===0).map(n=>n.velocity)).size,2);
  for(const c of h.created)assert.equal(new Set(c.notes.map(n=>JSON.stringify([n.pitch,n.startTime]))).size,c.notes.length);
  assert.deepEqual((await readScoreDraft(h.dir,h.session.id,h.params().draftId)).document,before);
});

test('unison lane migrations and undo preserve source identities while surplus empty lanes remain reusable',async t=>{
  const h=await unisonFixture(t);await h.publish();await h.confirm();await h.call('live_enable');
  const initial=(await h.ledger())!.targets.map(t=>t.baseline.sources.map(n=>n.id)),before=music(h.created.flatMap(c=>c.notes));
  await h.call('edit',{edits:[{type:'set-pitch',noteId:'b',pitch:{step:'D',octave:4}}]});await waitForScore(()=>h.window.snapshot().live?.status==='synced');
  assert.deepEqual(h.created.map(c=>c.notes.length),[3,0]);assert.equal(h.window.snapshot().live?.sources?.length,2);
  await h.call('history',{direction:'undo'});await waitForScore(()=>h.window.snapshot().live?.status==='synced');
  assert.deepEqual((await h.ledger())!.targets.map(t=>t.baseline.sources.map(n=>n.id)),initial);assert.deepEqual(music(h.created.flatMap(c=>c.notes)),before);
  await h.call('edit',{edits:[{type:'delete-note',noteId:'b'}]});await waitForScore(()=>h.window.snapshot().live?.status==='synced');assert.deepEqual(h.created.map(c=>c.notes.length),[2,0]);
  await h.call('history',{direction:'undo'});await waitForScore(()=>h.window.snapshot().live?.status==='synced');assert.deepEqual(music(h.created.flatMap(c=>c.notes)),before);
  await h.window.close();const reopened=await createScoreWindowState({...h.options,source:{kind:'draft' as const,id:h.params().draftId}});t.after(()=>reopened.close());
  await reopened.trustedOperate('live_enable',h.params());assert.equal(reopened.snapshot().live?.status,'synced');
});

test('a new unison exceeding existing lane capacity saves locally and blocks every Clip setter until republication',async t=>{
  const h=await unisonFixture(t);await h.publish();await h.confirm();await h.call('live_enable');const before=h.created.map(c=>music(c.notes));
  await h.call('edit',{edits:[{type:'insert-event',position:{partId:'P1',measureIndex:0,offset:'0',voice:'3',staff:1},content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'C',octave:4}}]},duration:{value:'quarter',dots:0}}]});
  await waitForScore(()=>h.window.snapshot().live?.status!=='pending');assert.equal(h.window.snapshot().live?.status,'conflict');
  assert.deepEqual(h.created.map(c=>music(c.notes)),before);assert.equal(h.window.snapshot().saveState,'saved');
  await h.publish();await h.confirm();await h.call('live_enable');assert.equal(h.window.snapshot().live?.status,'synced');
  assert.equal(h.window.snapshot().live?.sources?.length,3);assert.equal(h.created.slice(2).flatMap(c=>c.notes).length,4);
});

test('partial unison publication keeps the old complete part active until every replacement lane is confirmed',async t=>{
  const h=await unisonFixture(t);await h.publish();await h.confirm();const old=h.window.snapshot().live!.sources!.map(t=>t.targetId);
  h.failNotes(true);await h.publish();await assert.rejects(h.confirm());h.failNotes(false);
  await h.call('edit',{edits:[{type:'set-pitch',noteId:'b',pitch:{step:'D',octave:4}}]});
  await h.window.trustedOperate('live_recheck',{draftId:h.params().draftId});
  assert.deepEqual(h.window.snapshot().live?.sources?.map(t=>t.targetId),old);assert.equal((await h.ledger())!.publicationReceipts!.at(-1)!.status,'partial');
  await h.publish();await h.confirm();await h.call('live_enable');assert.equal(h.window.snapshot().live?.status,'synced');
  assert.equal(h.window.snapshot().live?.sources?.length,1);assert.ok(h.window.snapshot().live?.sources?.every(t=>!old.includes(t.targetId)));
});

test('a complete part commits independently while a partial multi-lane part retains its old complete output',async t=>{
  const h=await fixture(t);
  const two=unisonXml.replace('</part-list>','<score-part id="P2"><part-name>Bass</part-name></score-part></part-list>').replace('</score-partwise>','<part id="P2"><measure number="1"><attributes><divisions>1</divisions></attributes><note id="bass"><pitch><step>G</step><octave>3</octave></pitch><duration>4</duration><type>whole</type></note></measure></part></score-partwise>');
  await h.window.importFile('Two parts.musicxml',Buffer.from(two));
  const publish=()=>h.call('live_publish_prepare',{partIds:['P2','P1'],startBeat:16,syncTempo:false});await publish();await h.confirm();
  const before=(await h.ledger())!.targets;h.failOutput(4);await publish();await assert.rejects(h.confirm());h.failOutput(undefined);
  await h.window.trustedOperate('live_recheck',{draftId:h.params().draftId});
  const active=h.window.snapshot().live!.sources!;assert.equal(active.length,3);
  assert.equal(active.some(t=>t.targetId===before[0]!.targetId),false);
  assert.ok(before.slice(1).every(old=>active.some(target=>target.targetId===old.targetId)));
  assert.equal((await h.ledger())!.targets.at(-1)!.retired,true);await h.call('live_enable');assert.equal(h.window.snapshot().live?.status,'synced');
});

test('a rest-only part retains one empty primary output lane',async t=>{
  const h=await fixture(t);const rest='<score-partwise><part-list><score-part id="P1"><part-name>Rest</part-name></score-part></part-list><part id="P1"><measure><attributes><divisions>1</divisions></attributes><note><rest/><duration>4</duration><type>whole</type></note></measure></part></score-partwise>';
  await h.window.importFile('Rest.musicxml',Buffer.from(rest));await h.call('live_publish_prepare',{partIds:['P1'],startBeat:16,syncTempo:false});await h.confirm();
  assert.equal(h.created.length,1);assert.deepEqual(h.created[0]!.notes,[]);await h.call('live_enable');assert.equal(h.window.snapshot().live?.status,'synced');
});

test('an earlier single-output unison intent keeps its original digest and unmatched notes during recheck',async t=>{
  const h=await unisonFixture(t);await h.publish();await h.confirm();let expectedDigest='';
  await withProjectClipLedger(h.dir,h.session.id,h.params().draftId,{projectKey:'score'},async(ledger,_head,_tx,persist)=>{
    const target=ledger.targets[0]!,part={targetId:'legacy-output',partId:'P1',name:'Piano',startBeat:16,durationBeats:target.baseline.snapshot.duration,
      sources:ledger.targets.flatMap(t=>t.baseline.sources),trackStarted:true as const,trackId:target.baseline.identity.track,clipStarted:true as const,clipId:target.baseline.identity.clip,createdSnapshot:target.baseline.snapshot};
    const intent:ScorePublicationIntent={id:'legacy-unison',revision:h.params().expectedRevision,songId:target.baseline.identity.song,projectBeat:0,sourceId:ledger.leafSourceId!,parts:[part],digest:''};
    expectedDigest=createHash('sha256').update(JSON.stringify([intent.id,intent.revision,intent.songId,intent.sourceId,0,[[part.targetId,part.partId,part.name,part.startBeat,part.durationBeats,part.sources]],null])).digest('hex');
    assert.equal(scorePublicationDigest(intent),expectedDigest);intent.digest=expectedDigest;ledger.publication=intent;await persist();
  });
  await h.window.close();const reopened=await createScoreWindowState({...h.options,source:{kind:'draft' as const,id:h.params().draftId}});t.after(()=>reopened.close());
  await assert.rejects(reopened.trustedOperate('live_recheck',{draftId:h.params().draftId}));
  const pending=(await h.ledger())!.publication!;assert.equal(pending.digest,expectedDigest);assert.equal(pending.parts[0]!.sources.length,3);assert.equal(pending.parts[0]!.laneIndex,undefined);assert.equal(h.created.length,2);
});
