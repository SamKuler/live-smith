import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createScoreArtifactToolset } from '../../../src/app/score/artifact-tools.js';
import { createScoreWindowState } from '../../../src/app/score/window-state.js';
import { createHostAbortController } from '../../../src/runtime/host.js';
import { importClipScore } from '../../../src/score/clip-source.js';
import { importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { exportScoreMidi } from '../../../src/score/midi-export.js';
import { projectScoreNotes } from '../../../src/score/note-performance.js';
import { writeNotePlayback } from '../../../src/score/note-playback.js';
import { projectNotation } from '../../../src/score/project-notation.js';
import { exportScoreOwnerXml, importPortableScore, projectFromLeaf, scoreLayoutView, type ScoreOwnerDocument } from '../../../src/score/project.js';
import { appendElement, parseMusicXml, serializeMusicXml } from '../../../src/score/xml.js';
import { readScoreArtifact, saveScoreArtifact } from '../../../src/storage/score-artifacts.js';
import { createSession } from '../../../src/storage/sessions.js';

async function setup(t:test.TestContext, document:ScoreOwnerDocument) {
  const storageDirectory=await mkdtemp(join(tmpdir(),'score-playback-inspect-'));
  t.after(()=>rm(storageDirectory,{recursive:true,force:true}));
  const projectKey='set';
  const session=await createSession(storageDirectory,{title:'Music',projectKey,scope:{kind:'selection',identity:'set',label:'Set'},editScopes:[]});
  const options={storageDirectory,sessionId:session.id,projectKey};
  const artifact=await saveScoreArtifact(storageDirectory,session.id,{label:'Theme',document,source:{kind:'editor'}});
  const tools=createScoreArtifactToolset({...options,signal:createHostAbortController().signal,actor:{kind:'model',profileId:'profile',model:'composer'},assertLiveSetCurrent(){}});
  const call=(name:string,args:unknown)=>tools.callTool({id:'call',name,arguments:JSON.stringify(args)});
  async function notes(artifactRef:string, scope:Record<string,unknown>={}) {
    const reply=await call('inspect_score_artifact',{artifactRef,section:'notes',...scope});
    assert.ok(!reply.failed,reply.content);
    return JSON.parse(reply.content).notes as {id:string;kind:string;muted:unknown;probability:unknown;velocityDeviation:unknown}[];
  }
  return {artifact,call,notes,options};
}

const expression = ({muted,probability,velocityDeviation}:{muted?:unknown;probability?:unknown;velocityDeviation?:unknown})=>({muted,probability,velocityDeviation});

test('model pages and revision edits use the same native identity for a cropped Clip and its source',async t=>{
  const captured={muted:true,probability:0.4,velocityDeviation:-3.25};
  const {document}=await importClipScore([{pitch:60,startTime:3,duration:3,...captured}],{title:'Capture',sourceEndBeat:8,grid:'1/16'});
  const local=inspectScoreDocument(document).notes.filter(n=>n.kind==='pitched');
  const owner=projectFromLeaf(document,{currentSourceId:'take'});
  owner.occurrences[0]={...owner.occurrences[0]!,sourceStart:'4',sourceEnd:'7'};
  const partId=inspectScoreDocument(scoreLayoutView(owner)).parts[0]!.id;
  owner.layouts=[{id:'keys',name:'Keys',partIds:[partId]}];
  const h=await setup(t,owner), id=h.artifact.id;
  const display=(await h.notes(id,{layoutId:'keys'})).find(note=>note.kind==='pitched')!;
  assert.ok(!local.some(note=>note.id===display.id));
  assert.deepEqual(expression(display),captured);
  const native=(await h.notes(id,{sourceId:'take'})).filter(note=>note.kind==='pitched');
  assert.deepEqual(native.map(note=>note.id),local.map(note=>note.id));
  assert.deepEqual(native.map(expression),local.map(()=>captured));

  const author={muted:false,probability:0,velocityDeviation:0};
  const changed=await h.call('save_score_artifact',{revisionOf:id,expectedRevision:0,edits:[{type:'set-note-playback',noteId:display.id,...author}]});
  assert.ok(!changed.failed,changed.content);
  const changedId=changed.artifacts![0]!.id;
  assert.deepEqual((await h.notes(changedId,{sourceId:'take'})).filter(note=>note.kind==='pitched').map(expression),local.map(()=>author));
  const edited=await readScoreArtifact(h.options.storageDirectory,h.options.sessionId,changedId);
  assert.ok(edited.document.version===3);
  assert.deepEqual(edited.document.sources[0]!.document.groups,owner.sources[0]!.document.groups);

  const cleared=await h.call('save_score_artifact',{revisionOf:changedId,expectedRevision:1,sourceId:'take',
    edits:[{type:'set-note-playback',noteId:local.at(-1)!.id,muted:null,probability:null,velocityDeviation:null}]});
  assert.ok(!cleared.failed,cleared.content);
  const [reopened]= (await h.notes(cleared.artifacts![0]!.id,{layoutId:'keys'})).filter(note=>note.kind==='pitched');
  assert.equal(reopened?.id,display.id);
  assert.deepEqual(expression(reopened!),captured);
  assert.deepEqual(expression((await h.notes(id,{layoutId:'keys'})).find(note=>note.id===display.id)!),captured);
});

test('model notes report the performed attack per visit and mark only indeterminate fields unavailable',async t=>{
  const fixture=await readFile(new URL('../../score/support/midi-export/pass-ties.musicxml',import.meta.url),'utf8');
  const score=importScoreDocument(fixture), xml=parseMusicXml(score.xml);
  writeNotePlayback(xml.getElementById('a')!,{probability:0.2});
  writeNotePlayback(xml.getElementById('b')!,{probability:0.8});
  writeNotePlayback(xml.getElementById('c')!,{probability:0.5});
  score.xml=serializeMusicXml(xml);
  const h=await setup(t,score), notes=await h.notes(h.artifact.id);
  assert.deepEqual(notes.map(note=>[note.id,expression(note)]),[
    ['a',{muted:false,probability:0.2,velocityDeviation:0}],
    ['b',{muted:false,probability:0.8,velocityDeviation:0}],
    ['c',{muted:false,probability:'unavailable',velocityDeviation:0}],
  ]);
  const owner=projectFromLeaf(score,{currentSourceId:'theme'});
  owner.occurrences[0]={...owner.occurrences[0]!,sourceStart:'1',sourceEnd:'4'};
  const arranged=await setup(t,owner), projection=projectNotation(owner);
  const continuations=(await arranged.notes(arranged.artifact.id)).filter(note=>projection.sourceNode(note.id)?.localId==='c');
  assert.deepEqual(continuations.map(note=>[projection.sourceNode(note.id)!.traversal,note.probability]),[[0,0.2],[1,0.8]]);
});

test('model notes preserve the difference between missing and unreadable playback properties', async t=>{
  const score=importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Keys</part-name>
    <score-instrument id="keys"><instrument-name>Keys</instrument-name></score-instrument></score-part></part-list>
    <part id="P"><measure number="1">
    <note id="damaged"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><play>
      <other-play type="live-smith-muted">true</other-play><other-play type="live-smith-probability">invalid</other-play>
    </play></note><note id="scoped"><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration>
    <play id="keys"><other-play type="live-smith-velocity-deviation">4</other-play></play></note>
    </measure></part></score-partwise>`);
  const h=await setup(t,score);
  assert.deepEqual((await h.notes(h.artifact.id)).map(expression),[
    {muted:true,probability:'unavailable',velocityDeviation:0},
    {muted:false,probability:1,velocityDeviation:'unavailable'},
  ]);
});

test('a recorded note retains its other effective values when one author declaration is damaged', async t=>{
  const {document}=await importClipScore([{pitch:60,startTime:0,duration:1,velocityDeviation:-2.75}],{title:'Capture'});
  const id=inspectScoreDocument(document).notes.find(note=>note.kind==='pitched')!.id;
  const xml=parseMusicXml(document.xml);
  writeNotePlayback(xml.getElementById(id)!,{muted:true,probability:0.25});
  const mark=Array.from(xml.getElementsByTagName('other-play')).find(element=>element.getAttribute('type')==='live-smith-probability')!;
  mark.textContent='broken';
  document.xml=serializeMusicXml(xml);
  const h=await setup(t,document);
  const note=(await h.notes(h.artifact.id)).find(note=>note.id===id)!;
  assert.deepEqual(expression(note),{muted:true,probability:'unavailable',velocityDeviation:-2.75});
});

test('a scoped private field has the same availability with and without a recording',async t=>{
  const {document}=await importClipScore([{pitch:60,startTime:0,duration:1,muted:true,probability:0.6,velocityDeviation:-4}],{title:'Capture'});
  const id=inspectScoreDocument(document).notes.find(note=>note.kind==='pitched')!.id;
  const xml=parseMusicXml(document.xml), declaration=xml.getElementsByTagName('score-part')[0]!;
  const instrument=appendElement(declaration,'score-instrument');
  instrument.setAttribute('id','piano');
  appendElement(instrument,'instrument-name','Piano');
  const play=appendElement(xml.getElementById(id)!,'play');
  play.setAttribute('id','piano');
  appendElement(play,'other-play','0.25').setAttribute('type','live-smith-probability');
  document.xml=serializeMusicXml(xml);
  const leaf=importScoreDocument(document.xml);
  for (const [score,muted,velocityDeviation] of [[document,true,-4],[leaf,false,0]] as const) {
    const h=await setup(t,score);
    const note=(await h.notes(h.artifact.id)).find(note=>note.id===id)!;
    assert.deepEqual(expression(note),{muted,probability:'unavailable',velocityDeviation});
    await assert.rejects(exportScoreMidi(score),/explicit note playback techniques/u);
  }
  assert.deepEqual(importPortableScore(importScoreDocument(exportScoreOwnerXml(document))),document);

  appendElement(play,'other-play','external technique').setAttribute('type','external');
  const h=await setup(t,{...document,xml:serializeMusicXml(xml)});
  const note=(await h.notes(h.artifact.id)).find(note=>note.id===id)!;
  assert.deepEqual(expression(note),{muted:'unavailable',probability:'unavailable',velocityDeviation:'unavailable'});
});

test('the trusted window exports a standalone excerpt without changing the captured source',async t=>{
  const captured={muted:true,probability:0.3,velocityDeviation:-0.75};
  const {document,partId}=await importClipScore([{pitch:60,startTime:3,duration:3,...captured}],{title:'Capture',sourceEndBeat:8,grid:'1/16'});
  const h=await setup(t,document);
  const window=await createScoreWindowState({...h.options,source:{kind:'artifact',id:h.artifact.id}});
  t.after(()=>window.close());
  const before=window.snapshot();
  const exported=await window.exportNotationView({draftId:before.draft.id,expectedRevision:before.workspace.document.revision,
    layoutId:'full-score',excerpt:{first:1,last:1,partIds:[partId]}},false);
  const standalone=importPortableScore(importScoreDocument(exported.workspace.document.xml));
  assert.ok(standalone.version!==3);
  assert.deepEqual(standalone.groups,[]);
  const {notes}=await projectScoreNotes(standalone);
  assert.equal(notes.length,1);
  assert.deepEqual(expression(notes[0]!),captured);
  assert.deepEqual(window.snapshot().workspace.document,before.workspace.document);
});
