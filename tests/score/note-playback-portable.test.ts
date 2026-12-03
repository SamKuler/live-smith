import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import test from 'node:test';
import { importClipScore } from '../../src/score/clip-source.js';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { importScoreFile } from '../../src/score/files.js';
import { measureExcerptXml } from '../../src/score/measure-excerpt.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { parseMidiPerformance, performanceNotes } from '../../src/score/midi-performance.js';
import { compressMusicXml } from '../../src/score/mxl-export.js';
import { projectScoreNotes } from '../../src/score/note-performance.js';
import { readNotePlayback, resolveNotePlayback, writeNotePlayback } from '../../src/score/note-playback.js';
import { exportScoreExcerptView, exportScoreOwnerXml, importPortableScore, projectFromLeaf, scoreLayoutView, type ScoreOwnerDocument } from '../../src/score/project.js';
import { parseMusicXml, serializeMusicXml } from '../../src/score/xml.js';

async function values(owner: ScoreOwnerDocument) {
  const {notes}=await projectScoreNotes(owner);
  return notes.map(({pitch,muted=false,probability=1,velocityDeviation=0})=>({pitch,muted,probability,velocityDeviation}));
}

const inherited = {pitch:60,muted:true,probability:0.375,velocityDeviation:-2.75};
const authoredDefaults = {pitch:67,muted:false,probability:1,velocityDeviation:0};

async function captureWithOverrides() {
  const capture = await importClipScore([
    {...inherited,startTime:3,duration:3,velocity:84},
    {pitch:67,startTime:4,duration:1,velocity:88,muted:true,probability:0.125,velocityDeviation:7},
  ],{title:'Capture',sourceEndBeat:8,grid:'1/16'});
  const defaultId = inspectScoreDocument(capture.document).notes.find(n=>n.midiPitch===67)!.id;
  const editor=await createScoreEditor(capture.document);
  const {document}=await editor.apply([{type:'set-note-playback',noteId:defaultId,muted:false,probability:1,velocityDeviation:0}],0);
  return {...capture,document,defaultId};
}

test('full MusicXML and MXL round trips preserve captured original values and explicit default overrides',async()=>{
  const capture = await captureWithOverrides();
  const project = projectFromLeaf(capture.document,{currentSourceId:'take'});
  project.occurrences[0] = {...project.occurrences[0]!,sourceStart:'4',sourceEnd:'7'};
  for (const owner of [capture.document,project]) {
    const original=structuredClone(owner);
    assert.deepEqual(await values(owner),[inherited,authoredDefaults]);
    const xml=exportScoreOwnerXml(owner), bytes=Buffer.from(xml);
    const body = parseMusicXml(xml,true), displayed = inspectScoreDocument({xml}).notes.filter(n=>n.kind==='pitched');
    for (const note of displayed) {
      const {pitch:_pitch,...expected}=note.midiPitch===60?inherited:authoredDefaults;
      assert.deepEqual(resolveNotePlayback(body.getElementById(note.id)!),expected);
    }
    for (const [name,payload] of [['score.musicxml',bytes],['score.mxl',compressMusicXml(bytes)]] as const) {
      const reopened=importPortableScore(importScoreFile(payload,name));
      assert.deepEqual(reopened,{...original,revision:0});
      assert.deepEqual(await values(reopened),[inherited,authoredDefaults]);
    }
    assert.deepEqual(owner,original);
    const canonical=scoreLayoutView(owner);
    const inheritedNote=inspectScoreDocument(canonical).notes.find(n=>n.midiPitch===60)!;
    assert.deepEqual(readNotePlayback(parseMusicXml(canonical.xml,true).getElementById(inheritedNote.id)!),{});
  }
});

test('named parts and both excerpt export paths reimport as standalone scores with the effective Clip values',async()=>{
  const capture = await captureWithOverrides();
  const project = projectFromLeaf(capture.document,{currentSourceId:'take'});
  const {parts}=inspectScoreDocument(scoreLayoutView(project));
  const partId=parts[0]!.id;
  project.layouts=[{id:'keys',name:'Keys',partIds:[partId]}];
  const excerpt={first:1,last:1,partIds:[partId]};
  const files=[
    exportScoreOwnerXml(project,'keys'),
    exportScoreExcerptView(project,excerpt,{layoutId:'keys'}).xml,
    measureExcerptXml(exportScoreOwnerXml(project),excerpt),
    exportScoreExcerptView(project,{...excerpt,partIds:[capture.partId]},{sourceId:'take'}).xml,
  ];
  for (const xml of files) {
    const standalone=importPortableScore(importScoreDocument(xml));
    assert.ok(standalone.version!==3);
    assert.deepEqual(standalone.groups,[]);
    assert.deepEqual(standalone.bindings,[]);
    assert.deepEqual(await values(standalone),[inherited,authoredDefaults]);
  }
  assert.deepEqual(readNotePlayback(parseMusicXml(project.sources[0]!.document.xml).getElementById(capture.defaultId)!),{
    muted:false,probability:1,velocityDeviation:0,
  });
});

test('standalone excerpts retain an authored native attack when only its continuation survives',async()=>{
  const capture=await importClipScore([{pitch:60,startTime:3,duration:3}],{title:'Native',sourceEndBeat:8,grid:'1/16'});
  const document=importScoreDocument(capture.document.xml), xml=parseMusicXml(document.xml);
  const notes=inspectScoreDocument(document).notes.filter(note=>note.kind==='pitched');
  assert.equal(notes.length,2);
  writeNotePlayback(xml.getElementById(notes[0]!.id)!,{muted:true,probability:0.25});
  document.xml=serializeMusicXml(xml);
  const project=projectFromLeaf(document,{currentSourceId:'theme'});
  project.occurrences[0]={...project.occurrences[0]!,sourceStart:'4',sourceEnd:'7'};
  const partId=inspectScoreDocument(scoreLayoutView(project)).parts[0]!.id;
  const excerpt=exportScoreExcerptView(project,{first:0,last:0,partIds:[partId]},{layoutId:'full-score'});
  const note=inspectScoreDocument(excerpt).notes.find(n=>n.kind==='pitched')!;
  assert.equal(note.at,'0');
  assert.deepEqual(await values(importPortableScore(importScoreDocument(excerpt.xml))),[{pitch:60,muted:true,probability:0.25,velocityDeviation:0}]);
  assert.deepEqual(readNotePlayback(parseMusicXml(document.xml).getElementById(notes[1]!.id)!),{});
});

test('standalone cuts promote the original attack values and keep authored values on surviving continuations',async()=>{
  const capture=await importClipScore([{pitch:60,startTime:3,duration:7}],{title:'Sustain',sourceEndBeat:12,grid:'1/16'});
  const attack={muted:true,probability:0.25,velocityDeviation:-2.75};
  const promoted={muted:false,probability:0.75,velocityDeviation:12};
  const continuation={muted:false,probability:0.5,velocityDeviation:5};
  for (const document of [importScoreDocument(capture.document.xml),capture.document]) {
    const xml=parseMusicXml(document.xml);
    const ids=inspectScoreDocument(document).notes.filter(n=>n.kind==='pitched').map(n=>n.id);
    assert.equal(ids.length,3);
    [attack,promoted,continuation].forEach((value,i)=>writeNotePlayback(xml.getElementById(ids[i]!)!,value));
    document.xml=serializeMusicXml(xml);
    const original=structuredClone(document);
    const project=projectFromLeaf(document,{currentSourceId:'take'});
    project.occurrences[0]={...project.occurrences[0]!,sourceStart:'4',sourceEnd:'10'};
    const partId=inspectScoreDocument(scoreLayoutView(project)).parts[0]!.id;
    project.layouts=[{id:'desk',name:'Desk',partIds:[partId]}];
    const files=[exportScoreOwnerXml(project,'desk'),
      exportScoreExcerptView(document,{first:1,last:2,partIds:[capture.partId]},{}).xml];
    for (const file of files) {
      const standalone=importPortableScore(importScoreDocument(file));
      assert.ok(standalone.version!==3);
      assert.deepEqual(await values(standalone),[{pitch:60,...attack}]);
      const body=parseMusicXml(standalone.xml,true);
      const remaining=inspectScoreDocument(standalone).notes.filter(n=>n.kind==='pitched');
      assert.deepEqual(remaining.map(n=>readNotePlayback(body.getElementById(n.id)!)),[attack,continuation]);
    }
    assert.deepEqual(document,original);
    const full=importPortableScore(importScoreDocument(exportScoreOwnerXml(project)));
    assert.ok(full.version===3);
    const native=parseMusicXml(full.sources[0]!.document.xml);
    assert.deepEqual(ids.map(id=>readNotePlayback(native.getElementById(id)!)),[attack,promoted,continuation]);
  }
});

test('full formats retain current captured values beyond the author range and standalone exports report the format limit',async()=>{
  const raw={muted:true,probability:1.2,velocityDeviation:128};
  const {document,partId}=await importClipScore([
    {pitch:60,startTime:0,duration:1,...raw}, {pitch:67,startTime:4,duration:1},
  ],{title:'Capture',sourceEndBeat:8});
  const project=projectFromLeaf(document,{currentSourceId:'take'});
  project.layouts=[{id:'desk',name:'Desk',partIds:[inspectScoreDocument(scoreLayoutView(project)).parts[0]!.id]}];
  for (const owner of [document,project]) {
    const xml=exportScoreOwnerXml(owner), bytes=Buffer.from(xml);
    for (const [name,payload] of [['score.musicxml',bytes],['score.mxl',compressMusicXml(bytes)]] as const) {
      const reopened=importPortableScore(importScoreFile(payload,name));
      assert.deepEqual(reopened,owner);
      assert.deepEqual((await values(reopened))[0],{pitch:60,...raw});
    }
    const first=inspectScoreDocument({xml}).notes.find(n=>n.midiPitch===60)!;
    assert.deepEqual(readNotePlayback(parseMusicXml(xml,true).getElementById(first.id)!),{muted:true});
  }
  const limit = /standalone MusicXML.*complete score/iu;
  assert.throws(()=>exportScoreOwnerXml(project,'desk'),limit);
  assert.throws(()=>exportScoreExcerptView(document,{first:0,last:0,partIds:[partId]},{}),limit);
  const later=exportScoreExcerptView(document,{first:1,last:1,partIds:[partId]},{});
  assert.deepEqual(await values(importScoreDocument(later.xml)),[{pitch:67,muted:false,probability:1,velocityDeviation:0}]);
});

test('muted captures with nonpositive attack velocity retain expression and stay silent in standalone MIDI export',async()=>{
  const captured={muted:true,probability:0.3,velocityDeviation:-4};
  const midiNotes=async(owner:ScoreOwnerDocument)=>performanceNotes(parseMidiPerformance(await exportScoreMidi(owner)));
  for (const velocity of [0,-1]) {
    const {document,partId}=await importClipScore([{pitch:60,startTime:0,duration:1,velocity,...captured}],{title:'Muted capture'});
    assert.deepEqual(await midiNotes(document),[]);
    const {xml}=exportScoreExcerptView(document,{first:0,last:0,partIds:[partId]},{});
    const excerpt=importPortableScore(importScoreDocument(xml));
    assert.ok(excerpt.version!==3);
    assert.deepEqual(excerpt.groups,[]);
    assert.deepEqual(await midiNotes(excerpt),[]);
    assert.deepEqual(await values(excerpt),[{pitch:60,...captured}]);
  }
  const {document,partId}=await importClipScore([{pitch:60,startTime:0,duration:1,velocity:0,...captured,probability:1.2}],{title:'Muted capture'});
  assert.throws(()=>exportScoreExcerptView(document,{first:0,last:0,partIds:[partId]},{}),/probability value 1\.2.*standalone MusicXML/iu);
  assert.deepEqual(importPortableScore(importScoreDocument(exportScoreOwnerXml(document))),document);
});
