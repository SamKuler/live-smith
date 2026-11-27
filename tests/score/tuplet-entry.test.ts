import { unversionedProjectEnvelope } from './support/portable-project.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMidi } from 'midi-file';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { appendScoreSource, exportScoreOwnerXml, importPortableScore } from '../../src/score/project.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { child, childElements, parseMusicXml, serializeMusicXml } from '../../src/score/xml.js';
import type { ScorePosition } from '../../src/score/types.js';

const position: ScorePosition = {partId:'P',measureIndex:0,offset:'0',voice:'1',staff:1};
const eighth = {value:'eighth',dots:0} as const;
const blank = () => createScoreDocument({title:'Tuplet',parts:[{id:'P',name:'Part',clef:'treble'}],measures:1,meter:{beats:4,beatType:4}});

test('creating 3:2 gives the ordinary entry path three exact placeholder slots and independent group identity', async () => {
  const editor = await createScoreEditor(blank());
  const created = await editor.apply([{type:'create-tuplet',position,actual:3,normal:2,unit:eighth}],0);
  assert.deepEqual(created.cursor,position);
  assert.deepEqual(inspectScoreDocument(editor.snapshot()).notes.slice(0,3).map(note=>[note.kind,note.at,note.duration]),[
    ['rest','0','1/3'],['rest','1/3','1/3'],['rest','2/3','1/3'],
  ]);
  const mark = () => Array.from(parseMusicXml(editor.snapshot().xml).getElementsByTagName('tuplet')).find(mark=>mark.getAttribute('type')==='start')!;
  const id=mark().getAttribute('id'); assert.ok(id);
  let cursor=created.cursor!;
  for (const [i,step] of ['C','D','E'].entries()) {
    const result=await editor.apply([{type:'insert-event',position:cursor,duration:eighth,content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:step as 'C'|'D'|'E',octave:4}}]}}],i+1);
    cursor=result.cursor!;
  }
  assert.equal(cursor.offset,'1');
  assert.equal(mark().getAttribute('id'),id);
  const notes=inspectScoreDocument(editor.snapshot()).notes.filter(note=>note.kind==='pitched');
  assert.deepEqual(notes.map(n=>[n.midiPitch,n.at,n.duration]),[[60,'0','1/3'],[62,'1/3','1/3'],[64,'2/3','1/3']]);
  const xml=parseMusicXml(editor.snapshot().xml);
  assert.deepEqual(Array.from(xml.getElementsByTagName('tuplet')).map(mark=>mark.getAttribute('type')),['start','stop']);
  assert.deepEqual(Array.from(xml.getElementsByTagName('time-modification')).map(value=>[child(value,'actual-notes')!.textContent,child(value,'normal-notes')!.textContent,child(value,'normal-type')!.textContent]), Array(3).fill(['3','2','eighth']));
  const midi=parseMidi(await exportScoreMidi(editor.snapshot())), ppq=midi.header.ticksPerBeat!;
  let tick=0;
  assert.deepEqual(midi.tracks.find(track=>track.some(event=>event.type==='noteOn'))!.flatMap(event=>{
    tick+=event.deltaTime;
    return event.type==='noteOn'||event.type==='noteOff' ? [[event.type,event.noteNumber,tick*3/ppq]] : [];
  }),[['noteOn',60,0],['noteOff',60,1],['noteOn',62,1],['noteOff',62,2],['noteOn',64,2],['noteOff',64,3]]);
  await editor.undo(4);
  assert.equal(inspectScoreDocument(editor.snapshot()).notes.filter(note=>note.kind==='pitched').length,2);
  assert.equal(childElements(mark(),'tuplet-actual').length,0);
});

test('the same group can hide its bracket, change to 5:4, retain chord heads and dissolve with exact undo', async () => {
  const editor=await createScoreEditor(blank());
  const start=await editor.apply([{type:'create-tuplet',position,actual:3,normal:2,unit:eighth}],0);
  const id=start.tupletSelection; assert.ok(id); assert.deepEqual(start.selection,[]);
  const filled=await editor.apply([{type:'insert-event',position:start.cursor!,duration:eighth,content:{kind:'chord',notes:[
    {kind:'pitched',pitch:{step:'C',octave:4}},{kind:'pitched',pitch:{step:'E',octave:4}},
  ]}}],1);
  const heads=filled.selection;
  const beforeBracket=await exportScoreMidi(editor.snapshot());
  await editor.apply([{type:'edit-tuplet',tupletId:id,change:{kind:'bracket',visible:false}}],2);
  assert.deepEqual(await exportScoreMidi(editor.snapshot()),beforeBracket);
  const changed=await editor.apply([{type:'edit-tuplet',tupletId:id,change:{kind:'ratio',actual:5,normal:4}}],3);
  assert.equal(changed.tupletSelection,id);
  const scores=()=>inspectScoreDocument(editor.snapshot()).notes.filter(note=>note.at==='0'||new Set(['2/5','4/5','6/5','8/5']).has(note.at));
  assert.deepEqual(scores().slice(0,6).map(note=>[note.kind,note.at,note.duration]),[
    ['pitched','0','2/5'],['pitched','0','2/5'],['rest','2/5','2/5'],['rest','4/5','2/5'],['rest','6/5','2/5'],['rest','8/5','2/5'],
  ]);
  assert.deepEqual(scores().slice(0,2).map(note=>note.id),heads);
  const xml=parseMusicXml(editor.snapshot().xml);
  const mark=xml.getElementById(id); assert.ok(mark); assert.equal(mark.getAttribute('bracket'),'no');
  const dissolved=await editor.apply([{type:'edit-tuplet',tupletId:id,change:{kind:'dissolve'}}],4);
  assert.equal(dissolved.tupletSelection,undefined);
  const index=inspectScoreDocument(editor.snapshot());
  assert.deepEqual(index.notes.filter(note=>note.kind==='pitched').map(note=>[note.id,note.at,note.duration]),heads.map(noteId=>[noteId,'0','1/2']));
  assert.equal(parseMusicXml(editor.snapshot().xml).getElementById(id),null);
  await editor.undo(5); assert.ok(parseMusicXml(editor.snapshot().xml).getElementById(id));
});

test('5:4 creation and group resize reject occupied rhythm atomically without shifting other voices', async () => {
  const source=createScoreDocument({title:'Grand',parts:[{id:'P',name:'Part',clef:'grand'}],measures:1,meter:{beats:4,beatType:4}});
  const editor=await createScoreEditor(source);
  const lower=inspectScoreDocument(editor.snapshot()).notes.find(note=>note.staff===2)!;
  const created=await editor.apply([{type:'create-tuplet',position,actual:5,normal:4,unit:eighth}],0);
  assert.deepEqual(inspectScoreDocument(editor.snapshot()).notes.find(note=>note.id===lower.id),lower);
  await editor.apply([{type:'insert-event',position:{...position,offset:'2'},duration:eighth,content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'G',octave:4}}]}}],1);
  const before=editor.snapshot();
  await assert.rejects(editor.apply([{type:'edit-tuplet',tupletId:created.tupletSelection!,change:{kind:'dissolve'}}],2),/overlaps/);
  await assert.rejects(editor.apply([{type:'create-tuplet',position:{...position,offset:'2'},actual:3,normal:2,unit:eighth}],2),/overlaps/);
  assert.deepEqual(editor.snapshot(),before);
});

test('full-score tuplet IDs route back to Clip backing and survive portable MusicXML', async () => {
  const clip=await importClipScore([{pitch:67,startTime:3,duration:1,velocity:91,releaseVelocity:42}],{title:'Live voice',sourceEndBeat:4,grid:'1/16'});
  const project=appendScoreSource(clip.document,blank(),{originals:{addition:'next-file'}});
  const sourceId=project.sources[0]!.id, editor=await createScoreOwnerEditor(project);
  const partId=inspectScoreDocument(editor.documentView()).parts[0]!.id;
  const created=await editor.apply([{type:'create-tuplet',position:{...position,partId},actual:3,normal:2,unit:eighth}],0);
  const id=created.tupletSelection!; assert.ok(id);
  const first=await editor.apply([{type:'insert-event',position:created.cursor!,duration:eighth,content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'C',octave:4}}]}}],1);
  await editor.apply([{type:'insert-event',position:first.cursor!,duration:eighth,content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'D',octave:4}}]}}],2);
  const resized=await editor.apply([{type:'edit-tuplet',tupletId:id,change:{kind:'ratio',actual:5,normal:4}}],3);
  assert.equal(resized.tupletSelection,id);
  const source=editor.leaf(sourceId);
  if (source.version!==2 || source.groups[0]?.kind!=='clip') assert.fail();
  assert.deepEqual(source.groups[0].sources.map(note=>[note.pitch,note.startTime,note.duration,note.velocity,note.releaseVelocity]),[
    [67,3,1,91,42],[60,0,.4,80,64],[62,.4,.4,80,64],
  ]);
  const reopened=importPortableScore(importScoreDocument(exportScoreOwnerXml(editor.snapshot())));
  if (reopened.version!==3) assert.fail();
  const reopenedSource=reopened.sources[0]!.document;
  assert.deepEqual(reopenedSource,source);
});

test('TAB uses the same exact group cursor and keeps explicit string and fret', async () => {
  const score=createScoreDocument({title:'Guitar',parts:[{id:'P',name:'Guitar',clef:'tab'}],measures:1,meter:{beats:4,beatType:4}});
  const editor=await createScoreEditor(score);
  let cursor=(await editor.apply([{type:'create-tuplet',position,actual:5,normal:4,unit:eighth}],0)).cursor!;
  for (const [index,fret] of [0,2,4,5,7].entries()) {
    const next=await editor.apply([{type:'insert-event',position:cursor,duration:eighth,content:{kind:'chord',notes:[{kind:'tab',string:6,fret}]}}],index+1);
    cursor=next.cursor!;
  }
  assert.equal(cursor.offset,'2');
  assert.deepEqual(inspectScoreDocument(editor.snapshot()).notes.filter(note=>note.kind==='pitched').map(note=>[note.at,note.duration,note.tab]),[
    ['0','2/5',{string:6,fret:0}],['2/5','2/5',{string:6,fret:2}],['4/5','2/5',{string:6,fret:4}],['6/5','2/5',{string:6,fret:5}],['8/5','2/5',{string:6,fret:7}],
  ]);
});

test('ordinary entry fills an existing group while a coincident or crossing bracket rolls back', async () => {
  const editor=await createScoreEditor(blank());
  const group=await editor.apply([{type:'create-tuplet',position,actual:3,normal:2,unit:eighth}],0);
  const before=editor.snapshot();
  for (const [actual,normal,unit] of [[5,3,eighth],[5,4,eighth]] as const)
    await assert.rejects(editor.apply([{type:'create-tuplet',position,actual,normal,unit}],1),/within its parent bracket/);
  assert.deepEqual(editor.snapshot(),before);
  assert.equal(Array.from(parseMusicXml(before.xml).getElementsByTagName('tuplet')).filter(mark=>mark.getAttribute('type')==='start').length,1);
  const filled=await editor.apply([{type:'insert-event',position:group.cursor!,duration:eighth,
    content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'C',octave:4}}]}}],1);
  assert.equal(filled.cursor?.offset,'1/3');
});

test('portable scores admit missing legacy tuplet IDs while preserving explicit IDs and visible edits', async () => {
  const editor=await createScoreEditor(blank());
  const created=await editor.apply([{type:'create-tuplet',position,actual:3,normal:2,unit:eighth}],0);
  await editor.apply([{type:'insert-event',position:created.cursor!,duration:eighth,content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'C',octave:4}}]}}],1);
  const authored=editor.snapshot().xml.replace(`id="${created.tupletSelection}"`,'id="ls-tuplet-1"');
  const project=appendScoreSource(importScoreDocument(authored),importScoreDocument(authored));
  const starts=(xml:ReturnType<typeof parseMusicXml>)=>Array.from(xml.getElementsByTagName('tuplet')).filter(mark=>mark.getAttribute('type')==='start');
  const legacy=parseMusicXml(project.sources[0]!.document.xml,true); starts(legacy)[0]!.removeAttribute('id');
  project.sources[0]!.document.xml=serializeMusicXml(legacy);
  const portable=parseMusicXml(unversionedProjectEnvelope(exportScoreOwnerXml(project)),true);
  const [legacyBody,authoredBody]=starts(portable);
  assert.ok(legacyBody && authoredBody);
  legacyBody.removeAttribute('id');
  const reopen=()=>importPortableScore(importScoreDocument(serializeMusicXml(portable)));
  const restored=reopen(); assert.equal(restored.version,3);
  assert.equal(starts(parseMusicXml(restored.sources[1]!.document.xml,true))[0]!.getAttribute('id'),'ls-tuplet-1');

  const pitch=child(portable.getElementsByTagName('pitch')[0]!,'step')!;
  pitch.textContent='D';
  const respelled=reopen(); assert.equal(respelled.version,3);
  assert.equal(inspectScoreDocument(respelled.sources[0]!.document).notes.find(note=>note.pitch)?.pitch?.step,'D');

  authoredBody.setAttribute('id','ls-tuplet-2');
  const externallyMarked=reopen(); assert.equal(externallyMarked.version,1);
  assert.ok(parseMusicXml(externallyMarked.xml,true).getElementById('ls-tuplet-2'));
  assert.equal(inspectScoreDocument(externallyMarked).notes.find(note=>note.pitch)?.pitch?.step,'D');
});
