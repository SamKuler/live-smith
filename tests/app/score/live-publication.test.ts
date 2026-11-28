import assert from 'node:assert/strict';
import test from 'node:test';
import { StatementSync } from 'node:sqlite';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { writeMidi } from 'midi-file';
import { join } from 'node:path';
import { CuePoint, MidiClip, MidiTrack, type NoteDescription } from '@ableton-extensions/sdk';
import { validateAgentPlan } from '../../../src/agent/actions.js';
import { executeAgentPlanWithProgress } from '../../../src/live/executor.js';
import { createScoreWindowState } from '../../../src/app/score/window-state.js';
import { LiveMutationQueue } from '../../../src/app/live-mutation-queue.js';
import { createSession, updateSession } from '../../../src/storage/sessions.js';
import { readProjectClipLedger, scorePublicationDigest, withProjectClipLedger, type ScorePublicationIntent } from '../../../src/storage/score-live-project.js';
import { listScoreArtifacts, readScoreArtifact } from '../../../src/storage/score-artifacts.js';
import { ScoreError } from '../../../src/score/types.js';
import { readScoreDraft, readScoreOriginal } from '../../../src/storage/score-drafts.js';
import { importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { importClipScore } from '../../../src/score/clip-source.js';
import { createScoreEditor } from '../../../src/score/editor.js';
import { projectScoreNotes } from '../../../src/score/note-performance.js';
import { projectFromLeaf, scoreOwnerStructure } from '../../../src/score/project.js';
import { scoreClipFixture } from '../../live/support/score-clip.test-harness.js';
import { loseStructuralSaveAndRead, waitForScore } from './support/window-fixture.js';
import { interceptStoredWrites } from '../../storage/support/sqlite-fault-test-helpers.js';
import { sessionMutationFence } from '../../../src/app/session/session-fences.js';
import { sessionMutationFenceKey } from '../../../src/app/session/session-mutation-fence.js';

const xml = '<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part><score-part id="P2"><part-name>Bass</part-name></score-part></part-list>' + ['P1','P2'].map((id,i)=>`<part id="${id}"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes><direction id="words-${id}"><direction-type><words>Keep this</words></direction-type><sound tempo="108"/></direction><barline location="left"><repeat direction="forward"/></barline><note id="note-${id}"><pitch><step>C</step><octave>${4-i}</octave></pitch><duration>4</duration><type>whole</type></note><barline location="right"><repeat direction="backward"/></barline></measure></part>`).join('')+'</score-partwise>';

const unrelatedTechnique = xml.replace(
  '<octave>3</octave></pitch><duration>4</duration><type>whole</type></note>',
  '<octave>3</octave></pitch><duration>4</duration><type>whole</type><play><other-play type="bow">custom</other-play></play></note>');

async function fixture(t:test.TestContext, input: string | Uint8Array = xml) {
  const host=scoreClipFixture(); host.songData.tracks.length=0;
  let markerExtension=0, next=100n, failNotes=false, loseClip=false,moveCreated=false,failOutput:number|undefined;
  const created:{track:MidiTrack<'1.0.0'>; clip:MidiClip<'1.0.0'>|undefined; notes:NoteDescription[]}[]=[];
  Object.defineProperties(host.song, {tempo:{configurable:true,writable:true,value:120},scenes:{value:[]},cuePoints:{value:[]},mainTrack:{value:undefined},returnTracks:{value:[]},gridQuantization:{value:6},gridIsTriplet:{value:false},scaleMode:{value:false},rootNote:{value:0},scaleName:{value:'Major'},scaleIntervals:{value:[0,2,4,5,7,9,11]},
    createMidiTrack:{value:async()=>{
      const trackData={handle:{id:next++},parent:host.song,name:'MIDI',devices:[],mute:false,solo:false,mutedViaSolo:false,arm:false,groupTrack:null,arrangementClips:[] as MidiClip<'1.0.0'>[],clipSlots:[],takeLanes:[]};
      const track=host.object(MidiTrack.prototype,trackData);
      const row = {track, get clip() { return trackData.arrangementClips[0]; }, get notes() { return this.clip?.notes ?? []; }};
      Object.defineProperty(track,'name',{get:()=>trackData.name,set:value=>{trackData.name=value;}});
      Object.defineProperty(track,'createMidiClip',{value:async(startTime:number,duration:number)=>{
        const data={handle:{id:next++},parent:track,name:'Clip',startTime:startTime+(moveCreated?4:0),endTime:startTime+duration,duration,startMarker:0,endMarker:duration+markerExtension,loopStart:0,loopEnd:duration,looping:false};
        const clip=host.object(MidiClip.prototype,data);
        trackData.arrangementClips.push(clip);
        let storedNotes: NoteDescription[] = [];
        Object.defineProperties(clip,{name:{get:()=>data.name,set:value=>{data.name=value;}},notes:{get:()=>storedNotes,set:(notes:NoteDescription[])=>{
          storedNotes=[...new Map(notes.map(note=>[JSON.stringify([note.pitch,note.startTime]),note])).values()];
          if(failNotes||failOutput===created.indexOf(row))throw new Error('lost write acknowledgement');
        }}});
        if(loseClip)throw new Error('lost create handle');return clip;
      }});
      created.push(row);host.songData.tracks.push(track);return track;
    }}});
  Object.assign(host.context,{withinTransaction:(work:()=>void)=>work()});
  const dir=await mkdtemp(join(tmpdir(),'score-publish-')),session=await createSession(dir,{projectKey:'score',title:'Publication',scope:{kind:'selection',identity:'set',label:'Set'}});
  const queue=new LiveMutationQueue(),options={storageDirectory:dir,sessionId:session.id,projectKey:'score',live:{context:host.context,interaction:{target:{}} as never,mutationQueue:queue}};
  const window=await createScoreWindowState(options);await window.importFile(typeof input === 'string' ? 'Original.musicxml' : 'Original.mid',Buffer.from(input));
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

test('Arrangement publication and linked edits resolve only selected visible or native parts', async t => {
  const second = unrelatedTechnique.replace('<step>C</step><octave>4', '<step>G</step><octave>4');
  const h = await fixture(t, unrelatedTechnique);
  await h.window.importFile('Second.musicxml', Buffer.from(second), h.params());
  const sourceId = h.window.snapshot().workspace.sources![1]!.id;
  const visibleParts = inspectScoreDocument(h.window.snapshot().workspace.document).parts;
  const before = (await readScoreDraft(h.dir, h.session.id, h.params().draftId)).document;

  await assert.rejects(h.call('live_publish_prepare', {partIds: visibleParts.slice(0, 2).map(part => part.id), startBeat: 8, syncTempo: false}), /explicit note playback techniques/);
  assert.equal(h.created.length, 0);

  await h.call('live_publish_prepare', {partIds: [visibleParts[0]!.id], startBeat: 8, syncTempo: true});
  await h.confirm();
  await h.call('live_publish_prepare', {sourceId, partIds: ['P1'], startBeat: 16, syncTempo: false});
  await h.confirm();
  const contents = () => h.created.map(({clip, notes}) => [clip!.startTime, clip!.duration, notes.map(n => [n.pitch, n.startTime, n.duration])]);
  assert.deepEqual(contents(), [[8, 8, [[60, 0, 4], [60, 4, 4]]], [16, 8, [[67, 0, 4], [67, 4, 4]]]]);
  assert.equal(h.song.tempo, 108);
  assert.deepEqual((await readScoreDraft(h.dir, h.session.id, h.params().draftId)).document, before);

  await h.call('live_enable');
  await h.call('edit', {sourceId, edits: [{type: 'set-pitch', noteId: 'note-P1', pitch: {step: 'A', octave: 4}}]});
  await waitForScore(() => h.window.snapshot().live?.status === 'synced');
  assert.deepEqual(contents(), [[8, 8, [[60, 0, 4], [60, 4, 4]]], [16, 8, [[69, 0, 4], [69, 4, 4]]]]);
  const after = (await readScoreDraft(h.dir, h.session.id, h.params().draftId)).document;
  assert.ok(before.version === 3 && after.version === 3);
  assert.equal(after.sources[0]!.document.xml, before.sources[0]!.document.xml);
  assert.equal((await readScoreOriginal(h.dir, h.session.id, h.params().draftId))!.bytes.toString(), unrelatedTechnique);
});

test('Arrangement publication reserves the written staff rest tail when only a recorded staff is selected', async t => {
  const input = Uint8Array.from(writeMidi({header: {format: 0, numTracks: 1, ticksPerBeat: 480}, tracks: [[
    {type: 'noteOn', deltaTime: 0, channel: 0, noteNumber: 60, velocity: 87},
    {type: 'noteOff', deltaTime: 480, channel: 0, noteNumber: 60, velocity: 35},
    {type: 'endOfTrack', deltaTime: 0},
  ]]}));
  const h = await fixture(t, input);
  const insert = (partId: string, offset: string, step: 'E' | 'G') => ({
    type: 'insert-event', position: {partId, measureIndex: 0, offset, voice: '1', staff: 1},
    duration: {value: 'quarter', dots: 0}, content: {kind: 'chord', notes: [{kind: 'pitched', pitch: {step, octave: 4}}]},
  });
  await h.call('edit', {edits: [
    {type: 'add-part', partId: 'P2', name: 'Written', clef: 'treble', referencePartId: 'P1'},
    insert('P2', '0', 'G'),
  ]});
  const preview = (await h.call('live_publish_prepare', {partIds: ['P1'], startBeat: 16, syncTempo: false})).live!.preview!;
  const creation = preview.actions!.find(action => action.type === 'create_midi_clip');
  assert.equal(creation?.durationBeats, 4);
  await h.confirm();
  const clip = h.created[0]!.clip!;
  const endpoints = () => h.created[0]!.notes.map(n => [n.pitch, n.startTime, n.duration]);
  assert.deepEqual(endpoints(), [[60, 0, 1]]);
  assert.equal(clip.duration, 4);
  assert.equal((await h.ledger())!.targets[0]!.baseline.snapshot.endMarker, 4);

  await h.call('live_enable');
  await h.call('edit', {edits: [insert('P1', '2', 'E')]});
  await waitForScore(() => h.window.snapshot().live?.status === 'synced');
  assert.deepEqual(endpoints(), [[60, 0, 1], [64, 2, 1]]);
  assert.equal(clip.duration, 4);
  assert.deepEqual((await readScoreOriginal(h.dir, h.session.id, h.params().draftId))!.bytes, Buffer.from(input));
});

for (const [backing, nativeParts, publishedEnd, projectEnd] of [
  ['midi', 1, 4, 4],
  ['clip', 1, 4, 4],
  ['xml', 2, 3, 4],
  ['midi', 2, 3, 3],
  ['clip', 2, 4, 4],
] as const) {
  test(`an omitted ${backing} paste keeps the performed Arrangement end and linked range on a ${nativeParts === 1 ? 'written' : 'native MIDI'} destination`, async t => {
    const midi = Uint8Array.from(writeMidi({header: {format: nativeParts === 1 ? 0 : 1, numTracks: nativeParts, ticksPerBeat: 480},
      tracks: Array.from({length: nativeParts}, (_, channel) => [
        {type: 'noteOn', deltaTime: 0, channel, noteNumber: 60 + channel, velocity: 87},
        {type: 'noteOff', deltaTime: 480, channel, noteNumber: 60 + channel, velocity: 35},
        {type: 'endOfTrack', deltaTime: 0},
      ]),
    }));
    const h = await fixture(t, midi);
    const owner = async () => (await readScoreDraft(h.dir, h.session.id, h.params().draftId)).document;
    const leaf = await owner();
    assert.ok(leaf.version !== 3);
    let text: string;
    if (backing === 'midi') {
      const note = inspectScoreDocument(leaf).notes.find(n => n.kind === 'pitched')!;
      const clipboard = (await h.call('clipboard_prepare', {noteIds: [note.id], anchorNoteId: note.id})).clipboard;
      assert.ok(clipboard && 'text' in clipboard);
      text = clipboard.text;
    } else {
      const donor = backing === 'clip'
        ? (await importClipScore([{pitch: 67, startTime: 0, duration: 1, velocity: 89}], {title: 'Fragment'})).document
        : importScoreDocument('<score-partwise><part-list><score-part id="Q"><part-name>Q</part-name></score-part></part-list>' +
          '<part id="Q"><measure><attributes><divisions>1</divisions></attributes>' +
          '<note id="g"><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note></measure></part></score-partwise>');
      const editor = await createScoreEditor(donor);
      const note = inspectScoreDocument(donor).notes.find(n => n.kind === 'pitched')!;
      text = editor.prepareClipboard([note.id], note.id, donor.revision).text;
    }
    if (nativeParts === 1) await h.call('edit', {edits: [
      {type: 'add-part', partId: 'P2', name: 'Pasted', clef: 'treble', referencePartId: 'P1'},
    ]});
    await h.call('clipboard_paste', {text, target: {partId: 'P2', measureIndex: 0, offset: '2', voice: '1', staff: 1}});
    const pasted = await owner();
    assert.ok(pasted.version !== 3);
    for (const [document, end] of [[pasted, publishedEnd], [projectFromLeaf(pasted), projectEnd]] as const) {
      const ids = scoreOwnerStructure(document).parts.map(part => part.id);
      const full = await projectScoreNotes(document);
      assert.equal(full.end.valueOf(), end);
      assert.deepEqual(await projectScoreNotes(document, {parts: new Set(ids)}), full);
      for (const id of ids) {
        const selected = await projectScoreNotes(document, {parts: new Set([id])});
        assert.equal(selected.end.valueOf(), end);
        assert.deepEqual(selected.notes, full.notes.filter(note => note.partId === id));
      }
    }
    const preview = (await h.call('live_publish_prepare', {partIds: ['P1'], startBeat: 16, syncTempo: false})).live!.preview!;
    assert.equal(preview.actions!.find(action => action.type === 'create_midi_clip')?.durationBeats, publishedEnd);
    await h.confirm();
    assert.equal(h.created[0]!.clip!.duration, publishedEnd);
    assert.deepEqual(h.created[0]!.notes.map(n => [n.pitch, n.startTime, n.duration]), [[60, 0, 1]]);
    await h.call('live_enable');
    await h.call('edit', {edits: [{
      type: 'insert-event', position: {partId: 'P1', measureIndex: 0, offset: '2', voice: '1', staff: 1},
      duration: {value: 'quarter', dots: 0}, content: {kind: 'chord', notes: [{kind: 'pitched', pitch: {step: 'E', octave: 4}}]},
    }]});
    await waitForScore(() => h.window.snapshot().live?.status === 'synced');
    assert.deepEqual(h.created[0]!.notes.map(n => [n.pitch, n.startTime, n.duration]), [[60, 0, 1], [64, 2, 1]]);
    assert.equal((await h.ledger())!.targets[0]!.baseline.snapshot.endMarker, publishedEnd);
  });
}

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

test('a new bass output keeps its notes through undoing the new part and restoring the original part', async t => {
  const h = await fixture(t);
  await h.call('edit', {edits: [{type: 'delete-part', partId: 'P1'}]});
  const bass = (partId: string) => [
    {type: 'add-part', partId, name: 'New bass', clef: 'bass', referencePartId: 'P2'},
    {type: 'insert-event', position: {partId, measureIndex: 0, offset: '0', staff: 1, voice: '1'},
      duration: {value: 'quarter', dots: 0}, content: {kind: 'chord', notes: [{kind: 'pitched', pitch: {step: 'B', octave: 1}}]}},
  ];
  await assert.rejects(h.call('edit', {edits: bass('P1')}), /part ID/i);
  assert.equal(h.window.snapshot().live?.preview, undefined);
  assert.equal(h.created.length, 0);
  await h.call('edit', {edits: bass('Bass')});
  await h.call('live_publish_prepare', {partIds: ['Bass'], startBeat: 16, syncTempo: false});
  await h.confirm();
  const notes = h.created[0]!.notes;
  assert.deepEqual([...new Set(notes.map(n => n.pitch))], [35]);
  await h.call('live_enable');
  await h.call('history', {direction: 'undo'});
  await h.call('history', {direction: 'undo'});
  assert.equal(inspectScoreDocument(h.window.snapshot().workspace.document).notes.find(n => n.id === 'note-P1')!.midiPitch, 60);
  assert.equal(h.created.length, 1);
  assert.deepEqual(h.created[0]!.notes, notes);
  assert.equal(h.window.snapshot().live?.preview, undefined);
});

test('reopened draft protects a published native part even when that part is absent from the current score', async t => {
  const h = await fixture(t);
  await h.call('live_publish_prepare', {partIds: ['P1'], startBeat: 16, syncTempo: false}); await h.confirm();
  await h.call('edit', {edits: [{type: 'delete-part', partId: 'P1'}]});
  const params = h.params(), ledger = await h.ledger(), notes = h.created[0]!.notes;
  await h.window.close();
  const reopened = await createScoreWindowState({...h.options, source: {kind: 'draft', id: params.draftId}});
  t.after(() => reopened.close());
  await assert.rejects(reopened.trustedOperate('edit', {...params, edits: [
    {type: 'add-part', partId: 'P1', name: 'New bass', referencePartId: 'P2', clef: 'bass'},
  ]}), /part ID.*Live Clip/i);
  assert.equal(reopened.snapshot().workspace.document.revision, params.expectedRevision);
  assert.equal(reopened.snapshot().workspace.canUndo, false);
  assert.equal(reopened.snapshot().live?.preview, undefined);
  assert.equal(h.created.length, 1);
  assert.equal(h.created[0]!.notes, notes);
  assert.deepEqual(await h.ledger(), ledger);
});

const recreateP1 = {type: 'add-part', partId: 'P1', name: 'New bass', clef: 'bass', referencePartId: 'P2'};
const deleteP1 = {type: 'delete-part', partId: 'P1'};

test('a project output on a second arrangement lane reserves only its native source part after reopening', async t => {
  const h = await fixture(t);
  await h.window.importFile('Other.musicxml', Buffer.from(xml), h.params());
  const [first, second] = h.window.snapshot().workspace.sources!;
  await h.call('edit', {edits: [{type: 'place-occurrence', sourceId: first!.id, at: '0'}]});
  const visible = inspectScoreDocument(h.window.snapshot().workspace.document);
  const part = visible.parts.filter(p => p.name === 'Piano').at(-1)!;
  await h.call('live_publish_prepare', {partIds: [part.id], startBeat: 16, syncTempo: false}); await h.confirm();
  await h.call('edit', {sourceId: first!.id, edits: [deleteP1]});
  await h.call('edit', {sourceId: second!.id, edits: [deleteP1]});
  const params = h.params();
  await h.window.close();
  const window = await createScoreWindowState({...h.options, source: {kind: 'draft', id: params.draftId}});
  t.after(() => window.close());
  await assert.rejects(window.trustedOperate('edit', {...params, sourceId: first!.id, edits: [recreateP1]}), /part ID.*Live Clip/i);
  const other = await window.trustedOperate('edit', {...params, sourceId: second!.id, edits: [recreateP1]});
  assert.equal(inspectScoreDocument(other.workspace.document).parts.find(p => p.id === 'P1')!.name, 'New bass');
  assert.equal(h.created.length, 1);
  assert.equal(window.snapshot().live?.preview, undefined);
});

test('undoing promotion retains the original project output address when the leaf will reuse its first lane', async t => {
  const h = await fixture(t);
  await h.call('live_publish_prepare', {partIds: ['P2'], startBeat: 16, syncTempo: false}); await h.confirm();
  await h.window.importFile('Other.musicxml', Buffer.from(xml), h.params());
  const firstPart = inspectScoreDocument(h.window.snapshot().workspace.document).parts[0]!;
  await h.call('live_publish_prepare', {partIds: [firstPart.id], startBeat: 24, syncTempo: false}); await h.confirm();
  await h.call('history', {direction: 'undo'});
  await h.call('edit', {edits: [deleteP1]});
  const params = h.params();
  await h.window.close();
  const window = await createScoreWindowState({...h.options, source: {kind: 'draft', id: params.draftId}});
  t.after(() => window.close());
  await assert.rejects(window.trustedOperate('edit', {...params, edits: [recreateP1]}), /part ID.*Live Clip/i);
  assert.equal(window.snapshot().draft.revision, params.expectedRevision);
  assert.equal(h.created.length, 2);
});

test('a target arriving between preparation and draft CAS prevents creation from entering the history or Live queue', async t => {
  const h = await fixture(t);
  await h.call('live_publish_prepare', {partIds: ['P1'], startBeat: 16, syncTempo: false}); await h.confirm();
  const target = (await h.ledger())!.targets[0]!;
  await h.call('edit', {edits: [deleteP1]});
  const params = h.params();
  const mutate = (change: (ledger: NonNullable<Awaited<ReturnType<typeof h.ledger>>>) => void) =>
    withProjectClipLedger(h.dir, h.session.id, params.draftId, {projectKey: 'score'}, async (ledger, _head, _tx, persist) => { change(ledger); await persist(); });
  await mutate(ledger => {ledger.targets[0]!.retired = true;});
  await h.window.close();
  const window = await createScoreWindowState({...h.options, source: {kind: 'draft', id: params.draftId}});
  t.after(() => window.close());
  const original = StatementSync.prototype.get;
  let arriving: Promise<void> | undefined;
  const read = t.mock.method(StatementSync.prototype, 'get', function(this: StatementSync, ...args: Parameters<typeof original>) {
    const row = Reflect.apply(original, this, args);
    if (!arriving && String(args[0]).includes('/live-project/') && this.sourceSQL.startsWith('SELECT * FROM entries WHERE path='))
      arriving = mutate(ledger => { ledger.targets.push({...target, targetId: 'incoming-output'}); });
    return row;
  });
  await assert.rejects(window.trustedOperate('edit', {...params, edits: [recreateP1]}), /part ID.*Live Clip/i);
  read.mock.restore();
  assert.ok(arriving); await arriving;
  assert.equal(window.snapshot().draft.revision, params.expectedRevision);
  assert.equal(window.snapshot().workspace.canUndo, false);
  assert.equal(window.snapshot().live?.preview, undefined);
  assert.equal((await readScoreDraft(h.dir, h.session.id, params.draftId)).summary.revision, params.expectedRevision);
  await mutate(ledger => {ledger.targets.at(-1)!.retired = true;});
  const created = await window.trustedOperate('edit', {...params, edits: [recreateP1]});
  assert.equal(inspectScoreDocument(created.workspace.document).parts.find(p => p.id === 'P1')!.name, 'New bass');
  assert.equal(h.created.length, 1);
});

test('an unresolved publication reserves its exact native address independently of retired output receipts', async t => {
  const h = await fixture(t);
  await h.call('live_publish_prepare', {partIds: ['P1'], startBeat: 16, syncTempo: false}); await h.confirm();
  await h.call('edit', {edits: [deleteP1]});
  const params = h.params();
  await withProjectClipLedger(h.dir, h.session.id, params.draftId, {projectKey: 'score'}, async (ledger, _head, _tx, persist) => {
    const old = ledger.targets[0]!; old.retired = true;
    const intent: ScorePublicationIntent = {id: 'pending-output', digest: '', revision: old.baseline.documentRevision,
      songId: old.baseline.identity.song, projectBeat: 0, sourceId: ledger.leafSourceId!,
      parts: [{targetId: 'next-output', partId: 'P1', name: 'Piano', durationBeats: 8, startBeat: 24, sources: old.baseline.sources}]};
    intent.digest = scorePublicationDigest(intent); ledger.publication = intent; await persist();
  });
  await h.window.close();
  const window = await createScoreWindowState({...h.options, source: {kind: 'draft', id: params.draftId}});
  t.after(() => window.close());
  await assert.rejects(window.operate('edit', {...params, edits: [recreateP1]}), /part ID.*Live Clip/i);
  assert.equal(window.snapshot().draft.revision, params.expectedRevision);
  assert.equal((await h.ledger())!.publication!.id, 'pending-output');
  assert.equal(h.created.length, 1);
});

for (const destination of ['Live', 'artifact'] as const) test(`publishing to ${destination} stays bound to the displayed revision across pending structural-save recovery`, async t => {
  const h = await fixture(t);
  await updateSession(h.dir, h.session.id, {approvalMode: 'everything'});
  const old = h.params(), restore = loseStructuralSaveAndRead(t);
  await assert.rejects(h.call('edit', {edits: [
    {type: 'add-part', partId: 'bass', name: 'Bass', clef: 'bass', referencePartId: 'P2'},
    {type: 'set-pitch', noteId: 'note-P1', pitch: {step: 'E', octave: 4}},
  ]})); restore();
  assert.equal(old.expectedRevision, 0);
  const pitch = () => inspectScoreDocument(h.window.snapshot().workspace.document).notes.find(note => note.id === 'note-P1')!.midiPitch;
  assert.equal(pitch(), 60); assert.equal(h.window.snapshot().saveState, 'unsaved');
  const publish = (input: typeof old) => destination === 'Live'
    ? h.window.trustedOperate('live_publish_prepare', {...input, partIds: ['P1'], startBeat: 24, syncTempo: false})
    : h.window.operate('publish', input);
  await assert.rejects(publish(old), error => error instanceof ScoreError && error.code === 'revision-conflict');
  assert.equal(h.params().expectedRevision, 1); assert.equal(pitch(), 64);
  assert.equal(h.created.length, 0); assert.equal(h.window.snapshot().live?.preview, undefined);
  assert.equal((await h.ledger())?.publication, undefined); assert.deepEqual((await h.ledger())?.publicationReceipts ?? [], []);
  assert.equal((await listScoreArtifacts(h.dir, h.session.id)).artifacts.length, 0);
  const fresh = await publish(h.params());
  if (destination === 'Live') {
    assert.equal(h.created.length, 1); assert.deepEqual(h.created[0]!.notes.map(note => note.pitch), [64, 64]);
    assert.deepEqual((await h.ledger())!.publicationReceipts!.map(receipt => receipt.revision), [1]);
  } else {
    const {document} = await readScoreArtifact(h.dir, h.session.id, fresh.draft.published!.id);
    if (document.version === 3) assert.fail('Expected native score');
    assert.equal(document.revision, 1);
    assert.equal(inspectScoreDocument(document).notes.find(note => note.id === 'note-P1')!.midiPitch, 64);
  }
});

test('a stale Live publication leaves the original linked revisions queued in order', async t => {
  const h = await fixture(t);
  await updateSession(h.dir, h.session.id, {approvalMode: 'everything'});
  await h.call('live_publish_prepare', {partIds: ['P1'], startBeat: 8, syncTempo: false});
  await h.call('live_enable');
  const key = sessionMutationFenceKey(h.dir, h.session.id);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const held = sessionMutationFence.run(key, () => {entered.resolve(); return release.promise;}); await entered.promise;
  try {
    await h.call('edit', {edits: [{type: 'set-pitch', noteId: 'note-P1', pitch: {step: 'D', octave: 4}}]});
    const previous = h.params(), restore = loseStructuralSaveAndRead(t);
    await assert.rejects(h.call('edit', {edits: [
      {type: 'add-part', partId: 'bass', name: 'Bass', clef: 'bass', referencePartId: 'P2'},
      {type: 'set-pitch', noteId: 'note-P1', pitch: {step: 'E', octave: 4}},
    ]})); restore();
    await assert.rejects(h.window.trustedOperate('live_publish_prepare', {...previous, partIds: ['P1'], startBeat: 24, syncTempo: false}),
      error => error instanceof ScoreError && error.code === 'revision-conflict');
    assert.equal(h.window.snapshot().live?.linked, true);
    assert.equal(h.created.length, 1); assert.deepEqual(h.created[0]!.notes.map(n => n.pitch), [60, 60]);
  } finally { release.resolve(); await held; }
  await waitForScore(() => h.window.snapshot().live?.status === 'synced');
  const ledger = (await h.ledger())!;
  assert.deepEqual(ledger.operations.map(operation => [operation.revision, operation.status]), [[1, 'applied'], [2, 'applied']]);
  assert.deepEqual(ledger.publicationReceipts!.map(receipt => receipt.revision), [0]);
  assert.deepEqual(h.created[0]!.notes.map(n => n.pitch), [64, 64]);
});

test('a published part keeps its silent tail and linked identity beside an independently created Arrangement Clip', async t => {
  const score = unrelatedTechnique.replace('<duration>4</duration><type>whole</type>', '<duration>1</duration><type>quarter</type>');
  const h = await fixture(t, score);
  await h.call('live_publish_prepare', {partIds: ['P1'], startBeat: 16, syncTempo: false});
  await h.confirm();
  const {track, clip} = h.created[0]!;
  assert.ok(clip);
  assert.deepEqual([clip.startTime, clip.endTime], [16, 24]);
  assert.deepEqual(clip.notes.map(n => [n.pitch, n.startTime, n.duration]), [[60, 0, 1], [60, 4, 1]]);

  const independentNotes = [{pitch: 47, startTime: 0, duration: 1, velocity: 90}];
  const create = (startBeat: number) => executeAgentPlanWithProgress(h.context, validateAgentPlan({
    message: 'Create an independent phrase', actions: [{type: 'create_midi_clip', requireEmpty: true,
      trackName: track.name, startBeat, durationBeats: 1, name: clip.name, notes: independentNotes}],
  }), {});
  await assert.rejects(create(23), /not empty/i);
  assert.deepEqual(track.arrangementClips.map(c => c.handle.id), [clip.handle.id]);
  await create(24);
  const neighbor = track.arrangementClips[1]!;
  assert.ok(neighbor instanceof MidiClip);
  assert.deepEqual([neighbor.startTime, neighbor.endTime, neighbor.notes], [24, 25, independentNotes]);

  await h.call('live_enable');
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const held = sessionMutationFence.run(sessionMutationFenceKey(h.dir, h.session.id), () => {
    entered.resolve(); return release.promise;
  });
  await entered.promise;
  try {
    await h.call('edit', {edits: [
      {type: 'add-part', partId: 'P3', name: 'Cello', clef: 'bass', referencePartId: 'P1'},
      {type: 'set-pitch', noteId: 'note-P1', pitch: {step: 'E', octave: 4}},
    ]});
    await assert.rejects(h.call('edit', {edits: [deleteP1, recreateP1]}), /part ID/i);
    assert.deepEqual(clip.notes.map(n => n.pitch), [60, 60]);
  } finally { release.resolve(); await held; }
  await waitForScore(() => h.window.snapshot().live?.status === 'synced');
  assert.deepEqual(clip.notes.map(n => n.pitch), [64, 64]);
  assert.deepEqual(neighbor.notes, independentNotes);
  const ledger = (await h.ledger())!;
  assert.deepEqual(ledger.targets.map(target => [target.partId, target.baseline.identity.clip]), [['P1', String(clip.handle.id)]]);
  assert.deepEqual(ledger.operations.map(op => [op.revision, op.status]), [[1, 'applied']]);

  const saved = h.params();
  await h.window.close();
  const reopened = await createScoreWindowState({...h.options, source: {kind: 'draft', id: saved.draftId}});
  t.after(() => reopened.close());
  await reopened.trustedOperate('live_enable', saved);
  await reopened.trustedOperate('edit', {...saved, edits: [{type: 'set-pitch', noteId: 'note-P1', pitch: {step: 'D', octave: 4}}]});
  await waitForScore(() => reopened.snapshot().live?.status === 'synced');
  assert.deepEqual(clip.notes.map(n => n.pitch), [62, 62]);
  assert.deepEqual(neighbor.notes, independentNotes);
  assert.equal(track.arrangementClips.length, 2);
});

test('publishing and editing a linked part ignore an unreadable local dynamic in the other part', async t => {
  const score = xml.replaceAll(/<barline\b[^>]*>[\s\S]*?<\/barline>/gu, '')
    .replace('<note id="note-P2">', '<sound dynamics="unknown"/><note id="note-P2">');
  const h = await fixture(t, score);
  const prepare = (partIds: string[]) => h.call('live_publish_prepare', {partIds, startBeat: 16, syncTempo: false});
  for (const parts of [['P2'], ['P1', 'P2']]) await assert.rejects(prepare(parts), /requires a finite dynamic/);
  assert.equal(h.created.length, 0);

  await prepare(['P1']); await h.confirm();
  const clip = h.created[0]!.clip!;
  const contents = () => clip.notes.map(note => [note.pitch, note.startTime, note.duration]);
  assert.deepEqual([clip.startTime, clip.endTime, contents()], [16, 20, [[60, 0, 4]]]);
  await h.call('live_enable');
  await h.call('edit', {edits: [{type: 'set-pitch', noteId: 'note-P1', pitch: {step: 'E', octave: 4}}]});
  await waitForScore(() => h.window.snapshot().live?.status === 'synced');
  assert.deepEqual(contents(), [[64, 0, 4]]);
  await h.call('history', {direction: 'undo'});
  await waitForScore(() => h.window.snapshot().live?.status === 'synced');
  assert.deepEqual(contents(), [[60, 0, 4]]);
  assert.equal(h.created.length, 1);
});
