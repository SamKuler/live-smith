import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { writeMidi } from 'midi-file';
import { LiveMutationQueue } from '../../../src/app/live-mutation-queue.js';
import { captureWindowScoreClip } from '../../../src/app/score/live-window.js';
import { createScoreWindowState } from '../../../src/app/score/window-state.js';
import type { ClipPlaybackExpression } from '../../../src/score/clip-midi-export.js';
import { importClipScore } from '../../../src/score/clip-source.js';
import { importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { projectLinkedClip } from '../../../src/score/linked-clip-projection.js';
import { readNotePlayback, writeNotePlayback } from '../../../src/score/note-playback.js';
import { projectScoreNotes } from '../../../src/score/note-performance.js';
import { projectFromLeaf } from '../../../src/score/project.js';
import type { LiveScoreSource } from '../../../src/score/types.js';
import { parseMusicXml } from '../../../src/score/xml.js';
import { readScoreDraft } from '../../../src/storage/score-drafts.js';
import { readScoreLiveRecord } from '../../../src/storage/score-live.js';
import { createSession } from '../../../src/storage/sessions.js';
import { scoreEditFixture } from '../../live/support/score-edit.test-harness.js';
import { playedNote, score } from '../../live/support/score-publication-host.js';
import { interceptStoredWrites } from '../../storage/support/sqlite-fault-test-helpers.js';
import { publicationWindow, publishForReadback } from './support/publication-window.js';

const phrase = score(playedNote('first',4)+playedNote('second',5));
const readDraft = (h:Awaited<ReturnType<typeof publicationWindow>>) => readScoreDraft(h.dir,h.session.id,h.params().draftId);
const evidence = ({id,originHash,originMembers}: LiveScoreSource) => ({id,originHash,originMembers});
const expression = ({muted,probability,velocityDeviation}: ClipPlaybackExpression) =>
  ({muted:muted ?? false,probability:probability ?? 1,velocityDeviation:velocityDeviation ?? 0});
const capturedNote = {pitch:60,startTime:.125,duration:1,velocity:83,releaseVelocity:26,muted:true,probability:.4,velocityDeviation:3};
const midi = Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:480},tracks:[[
  {type:'controller',channel:0,controllerType:1,value:37,deltaTime:0},
  {type:'noteOn',channel:0,noteNumber:60,velocity:83,deltaTime:60},
  {type:'noteAftertouch',channel:0,noteNumber:60,amount:42,deltaTime:60},
  {type:'noteOff',channel:0,noteNumber:60,velocity:26,deltaTime:420},
  {type:'endOfTrack',deltaTime:880},
]]}));

test('native expression readback mutes and unmutes the same published note in saved history',async t=>{
  const h=await publicationWindow(t,phrase),target=await publishForReadback(h,'P2');
  const reload=()=>h.call('live_reload',{targetId:target.targetId});
  const row=h.created[0]!.notes.find(note=>note.pitch===60)!;
  const writes={...h.writes}, prior=await readDraft(h);
  const changed={muted:true,probability:0,velocityDeviation:-2.5};
  Object.assign(row,changed);
  await reload();

  const muted=await readDraft(h);
  assert.equal(muted.document.revision,prior.document.revision+1);
  async function played() {
    const {notes}=await projectScoreNotes((await readDraft(h)).document,{parts:new Set(['P2'])});
    return notes.map(expression);
  }
  assert.deepEqual(await played(),[changed,expression({})]);
  const mutedBaseline=(await h.ledger())!.targets[0]!.baseline;
  assert.deepEqual(mutedBaseline.sources.map(evidence),target.baseline.sources.map(evidence));
  assert.deepEqual(expression(mutedBaseline.sources[0]!),changed);
  await h.call('history',{direction:'undo'});
  assert.deepEqual(await played(),[expression({}),expression({})]);
  assert.deepEqual((await h.ledger())!.targets[0]!.baseline,mutedBaseline);
  await reload();
  assert.ok(h.window.snapshot().workspace.canRedo);
  await h.call('history',{direction:'redo'});
  assert.deepEqual(await played(),[changed,expression({})]);

  row.muted=false;
  await reload();
  const unmuted=(await h.ledger())!.targets[0]!.baseline;
  assert.deepEqual(unmuted.sources.map(evidence),target.baseline.sources.map(evidence));
  assert.deepEqual(await played(),[{...changed,muted:false},expression({})]);
  const final=await readDraft(h);
  await reload();
  assert.deepEqual(await readDraft(h),final);
  assert.deepEqual(h.writes,writes);
});

for (const kind of ['midi','clip','mixed project'] as const) {
  test('published '+kind+' expression edits retain recorded performance and note ownership',async t=>{
    const captured=(await importClipScore([capturedNote],{title:'Recorded',sourceEndBeat:4})).document;
    const mixed=projectFromLeaf({...captured,xml:captured.xml.replace('</measure>',playedNote('written',5)+'</measure>')});
    mixed.occurrences[0]!.at='3';
    const h=await publicationWindow(t,kind==='midi'?midi:kind==='clip'?captured:mixed);
    const partId=inspectScoreDocument(h.window.snapshot().workspace.document).parts[0]!.id;
    const target=await publishForReadback(h,partId),writes={...h.writes};
    const read=async()=>{
      const {document}=await readDraft(h);
      return document.version===3?document.sources[0]!.document:document;
    };
    const original=await read(),host=h.created[0]!.notes,note=host.find(row=>row.pitch===60)!;
    const changed={muted:kind==='midi',probability:kind==='midi'?0:1,velocityDeviation:-3.75};
    assert.deepEqual(expression(note),kind==='midi'?expression({}):expression(capturedNote));
    Object.assign(note,changed);
    if (kind === 'mixed project') Object.assign(host.find(row=>row.pitch===72)!,{muted:true,probability:0,velocityDeviation:-1.5});

    await h.call('live_reload',{targetId:target.targetId});
    const result=await read(), group=result.groups[0]!;
    const project=async()=>(await projectScoreNotes(await read())).notes;
    const notes=await project();
    assert.deepEqual(expression(notes.find(row=>row.pitch===60)!),changed);
    assert.deepEqual(result.groups,original.groups);
    assert.deepEqual(result.bindings,original.bindings);
    assert.deepEqual(result.defaults,original.defaults);
    assert.deepEqual((await h.ledger())!.targets[0]!.baseline.sources.map(evidence),target.baseline.sources.map(evidence));
    if (kind==='mixed project') assert.deepEqual(expression(notes.find(row=>row.pitch===72)!),{muted:true,probability:0,velocityDeviation:-1.5});

    if (group.kind==='clip') {
      const noteId=result.bindings[0]!.noteId;
      const authored=readNotePlayback(parseMusicXml(result.xml).getElementById(noteId)!);
      assert.deepEqual(authored,changed);
      const owner=(await readDraft(h)).document;
      await h.call('edit',{...(owner.version===3?{sourceId:owner.sources[0]!.id}:{}),
        edits:[{type:'set-note-playback',noteId,muted:null,probability:null,velocityDeviation:null}]});
      assert.deepEqual(expression((await project()).find(row=>row.pitch===60)!),expression(capturedNote));
      assert.deepEqual((await read()).groups,original.groups);
    }
    assert.deepEqual(h.writes,writes);
  });
}

test('an expression conflict or ledger write failure rolls back the complete readback gesture',async t=>{
  const h=await publicationWindow(t,phrase),target=await publishForReadback(h,'P2');
  const reload=()=>h.call('live_reload',{targetId:target.targetId});
  await h.call('edit',{edits:[{type:'set-note-playback',noteId:'first',probability:.5,velocityDeviation:-8.25}]});
  const prior=await readDraft(h),ledger=await h.ledger(),writes={...h.writes};
  const [first,second]=h.created[0]!.notes;
  Object.assign(first!,{muted:true,probability:.75});
  second!.velocityDeviation=-4;
  await assert.rejects(reload(),/changed the probability of the same note/u);
  assert.deepEqual(await readDraft(h),prior);
  assert.deepEqual(await h.ledger(),ledger);

  first!.probability=.5;
  const stop=interceptStoredWrites(t,{beforeWrite(write){if(write.key.includes('/live-project/')) throw Error('playback readback write fault');}});
  try { await assert.rejects(reload(),/playback readback write fault/u); }
  finally { stop(); }
  assert.deepEqual(await readDraft(h),prior);
  assert.deepEqual(await h.ledger(),ledger);

  await reload();
  const result=await readDraft(h),{notes}=await projectScoreNotes(result.document,{parts:new Set(['P2'])});
  assert.equal(result.document.revision,prior.document.revision+1);
  assert.deepEqual(notes.map(expression),[
    {muted:true,probability:.5,velocityDeviation:-8.25},
    {muted:false,probability:1,velocityDeviation:-4},
  ]);
  const confirmed=(await h.ledger())!.targets[0]!.baseline;
  assert.deepEqual(confirmed.snapshot.notes,[first,second]);
  assert.deepEqual(confirmed.sources.map(expression),[expression(first!),expression(second!)]);
  assert.deepEqual(h.writes,writes);
});

test('confirmation of a matching local playback value advances the baseline and preserves redo',async t=>{
  const h=await publicationWindow(t,phrase),target=await publishForReadback(h,'P2');
  await h.call('edit',{edits:[{type:'set-note-playback',noteId:'first',probability:0}]});
  await h.call('edit',{edits:[{type:'set-note-playback',noteId:'second',muted:true}]});
  await h.call('history',{direction:'undo'});
  const prior=await readDraft(h),writes={...h.writes};
  h.created[0]!.notes[0]!.probability=0;

  await h.call('live_reload',{targetId:target.targetId});
  assert.deepEqual(await readDraft(h),prior);
  const confirmed=(await h.ledger())!.targets[0]!.baseline;
  assert.equal(confirmed.sourceRevision,target.baseline.sourceRevision+1);
  assert.equal(confirmed.sources[0]!.probability,0);
  assert.ok(h.window.snapshot().workspace.canRedo);
  await h.call('history',{direction:'redo'});
  const {notes}=await projectScoreNotes((await readDraft(h)).document,{parts:new Set(['P2'])});
  assert.deepEqual(notes.map(expression),[expression({probability:0}),expression({muted:true})]);
  assert.deepEqual(h.writes,writes);
});

test('time, release and playback fields share one transaction on the final sustain fragments',async t=>{
  const xml=score(playedNote('head',4)+'<forward><duration>3</duration></forward>'+playedNote('last',5));
  const h=await publicationWindow(t,xml),target=await publishForReadback(h,'P2');
  const reload=()=>h.call('live_reload',{targetId:target.targetId});
  const writes={...h.writes}, row=h.created[0]!.notes[0]!;
  const prior=await readDraft(h);
  Object.assign(row,{startTime:.5,duration:2.25,releaseVelocity:13,muted:true,probability:0,velocityDeviation:-1.25});
  await reload();
  const after=await readDraft(h);
  assert.equal(after.document.revision,prior.document.revision+1);
  assert.ok(after.document.version===2);
  const ties=inspectScoreDocument(after.document).notes.filter(n=>n.partId==='P2' && n.midiPitch===60);
  assert.ok(ties.length>1);
  const native=parseMusicXml(after.document.xml);
  assert.deepEqual(ties.map(note=>readNotePlayback(native.getElementById(note.id)!)),ties.map(()=>expression(row)));
  const {notes}=await projectScoreNotes(after.document,{parts:new Set(['P2'])});
  assert.deepEqual([notes[0]!.start.toFraction(),notes[0]!.end.toFraction(),notes[0]!.releaseVelocity],['1/2','11/4',13]);
  const [confirmed]=(await h.ledger())!.targets[0]!.baseline.sources;
  assert.deepEqual(confirmed!.originMembers,[...ties.map(n=>n.id)].sort());
  row.muted=false;
  await reload();
  assert.deepEqual(evidence((await h.ledger())!.targets[0]!.baseline.sources[0]!),evidence(confirmed!));
  assert.deepEqual(h.writes,writes);
});

test('new captured chord members project both concrete defaults and non-default observations',async t=>{
  const source={...capturedNote,startTime:0};
  const {document}=await importClipScore([source],{title:'Chord backing',sourceEndBeat:4});
  const h=await publicationWindow(t,document),target=await publishForReadback(h,'P1');
  const reload=()=>h.call('live_reload',{targetId:target.targetId});
  const host=h.created[0]!.notes,writes={...h.writes};
  const newDefault={pitch:64,startTime:0,duration:1,velocity:91,releaseVelocity:21};
  const newExpression={pitch:67,startTime:2,duration:1,velocity:95,releaseVelocity:14,muted:true,probability:0,velocityDeviation:-2.5};
  host.push(newDefault,newExpression);
  await reload();

  const after=(await readDraft(h)).document;
  assert.ok(after.version===2);
  const group=after.groups[0]!;
  assert.ok(group.kind==='clip');
  assert.deepEqual(expression(group.sources.find(n=>n.pitch===64)!),expression(source));
  const index=inspectScoreDocument(after),xml=parseMusicXml(after.xml);
  for (const [pitch, expected] of [[64,expression({})],[67,expression(newExpression)]] as const) {
    const written=index.notes.find(note=>note.midiPitch===pitch)!;
    assert.deepEqual(readNotePlayback(xml.getElementById(written.id)!),expected);
  }
  const current=await projectScoreNotes(after);
  assert.deepEqual(current.notes.map(n=>[n.pitch,expression(n),n.velocity,n.releaseVelocity]),[
    [60,expression(source),83,26],[64,expression({}),91,21],[67,expression(newExpression),95,14],
  ]);
  const first=(await h.ledger())!.targets[0]!.baseline;
  newExpression.muted=false;
  await reload();
  const second=(await h.ledger())!.targets[0]!.baseline;
  assert.deepEqual(second.sources.map(evidence),first.sources.map(evidence));
  assert.equal(second.sources.find(n=>n.pitch===67)!.muted,false);
  assert.deepEqual(h.writes,writes);
});


test('a playback edit cannot change the same note in another linked Clip',async t=>{
  const project=projectFromLeaf(importScoreDocument(phrase));
  const h=await publicationWindow(t,project);
  await publishForReadback(h,'P2',project.sources[0]!.id);
  const part=inspectScoreDocument(h.window.snapshot().workspace.document).parts[1]!.id;
  const target=await publishForReadback(h,part);
  const before=await readDraft(h),ledger=await h.ledger(),writes={...h.writes};
  h.created.at(-1)!.notes[0]!.muted=true;

  await assert.rejects(h.call('live_reload',{targetId:target.targetId}),/another linked Clip/u);
  assert.deepEqual(await readDraft(h),before);
  assert.deepEqual(await h.ledger(),ledger);
  assert.deepEqual(h.writes,writes);
});

test('direct capture readback replaces only observed authored attack fields on the owned row',async t=>{
  const host=scoreEditFixture('arrangement',[
    {...capturedNote,startTime:0,duration:5},
    {pitch:64,startTime:6,duration:1,probability:.9},
  ]);
  Object.assign(host.clipData,{startMarker:0,loopStart:0,endMarker:8,loopEnd:8});
  const capture=await captureWindowScoreClip(host.context,host.clip),{document}=capture;
  const group=document.groups[0]!;
  assert.ok(group.kind==='clip');
  const notes=inspectScoreDocument(document).notes;
  const [head,...tails]=notes.filter(note=>note.midiPitch===60);
  const other=notes.find(note=>note.midiPitch===64)!;
  assert.ok(head && tails.length);
  const xml=parseMusicXml(document.xml);
  writeNotePlayback(xml.getElementById(head.id)!,{probability:capturedNote.probability});
  for (const tail of tails) writeNotePlayback(xml.getElementById(tail.id)!,{probability:.85});
  capture.document={...document,xml:xml.toString()};
  const dir=await mkdtemp(join(tmpdir(),'score-capture-playback-')),projectKey='score';
  const session=await createSession(dir,{title:'Score',projectKey,scope:{kind:'selection',identity:'set',label:'Set'}});
  const window=await createScoreWindowState({storageDirectory:dir,sessionId:session.id,projectKey,initialClip:capture,
    live:{context:host.context,track:host.track,mutationQueue:new LiveMutationQueue(),interaction:{target:{}} as never}});
  t.after(async()=>{await window.close();await rm(dir,{recursive:true,force:true});});
  const draft=window.snapshot().draft;
  await window.trustedOperate('edit',{draftId:draft.id,expectedRevision:draft.revision,edits:[
    {type:'set-note-playback',noteId:head.id,muted:false,velocityDeviation:-4.25},
    {type:'set-note-playback',noteId:other.id,probability:.25},
  ]});
  const {id:draftId,revision}=window.snapshot().draft;
  host.clipData.notes[0]!.probability=0;
  await window.trustedOperate('live_reload',{draftId,expectedRevision:revision});
  const {document:result}=await readScoreDraft(dir,session.id,draftId);
  assert.ok(result.version===2);
  assert.equal(result.revision,revision+1);
  const stored=(await readScoreLiveRecord(dir,session.id,draftId,{projectKey}))!.baseline;
  assert.deepEqual(stored.snapshot.notes,host.clipData.notes);
  assert.deepEqual(stored.sources,capture.baseline.sources.map(row=>row.pitch===60?{...row,probability:0}:row));
  const updated=result.groups[0]!;
  assert.ok(updated.kind==='clip');
  assert.deepEqual(updated.sources,group.sources.map(row=>row.pitch===60?{...row,probability:0}:row));
  const final=parseMusicXml(result.xml);
  assert.deepEqual(readNotePlayback(final.getElementById(head.id)!),{muted:false,velocityDeviation:-4.25});
  for (const tail of tails) assert.equal(readNotePlayback(final.getElementById(tail.id)!).probability,.85);
  const linked=await projectLinkedClip(result,'clip','P1');
  assert.deepEqual(linked.map(expression),[
    {muted:false,probability:0,velocityDeviation:-4.25},
    {muted:false,probability:.25,velocityDeviation:0},
  ]);
  assert.equal(host.writes(),0);
  assert.equal(host.setters(),0);
});
