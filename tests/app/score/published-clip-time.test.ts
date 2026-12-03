import assert from 'node:assert/strict';
import test from 'node:test';
import { writeMidi } from 'midi-file';
import { importClipScore } from '../../../src/score/clip-source.js';
import { performanceNotes } from '../../../src/score/midi-performance.js';
import { importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { projectScoreNotes } from '../../../src/score/note-performance.js';
import { projectFromLeaf } from '../../../src/score/project.js';
import { bookmarkTarget } from '../../../src/score/xml-bookmarks.js';
import { parseMusicXml } from '../../../src/score/xml.js';
import { readScoreDraft } from '../../../src/storage/score-drafts.js';
import { interceptStoredWrites } from '../../storage/support/sqlite-fault-test-helpers.js';
import { playedNote, score } from '../../live/support/score-publication-host.js';
import { publicationWindow, publishForReadback } from './support/publication-window.js';

const phrase = score(playedNote('head',4).replace('</note>','<lyric><text>Home</text></lyric></note>') +
  '<forward><duration>3</duration></forward>'+playedNote('next',5));
const placed = () => {
  const project = projectFromLeaf(importScoreDocument(phrase));
  project.occurrences[0]!.at='3';
  return project;
};

for (const scope of ['leaf','project','source'] as const)
test('published '+scope+' moves and respells a sustained note, then reads its new release',async t=>{
  const h=await publicationWindow(t,scope==='leaf'?phrase:placed());
  const partId=scope==='project'?inspectScoreDocument(h.window.snapshot().workspace.document).parts[1]!.id:'P2';
  const sourceId=h.window.snapshot().workspace.sources?.[0]?.id;
  const target=await publishForReadback(h,partId,scope==='source'?sourceId:undefined);
  const note=h.created[0]!.notes.find(n=>n.pitch===60)!;
  const offset=scope==='project'?3:0;
  assert.equal(note.startTime,offset);
  const read=async()=>(await readScoreDraft(h.dir,h.session.id,h.params().draftId)).document;
  async function native() {
    const owner=await read(),leaf=owner.version===3?owner.sources[0]!.document:owner;
    const {notes}=await projectScoreNotes(leaf,{parts:new Set(['P2'])});
    return {leaf,values:notes.map(n=>[n.pitch,n.start.toFraction(),n.end.toFraction(),n.velocity,n.releaseVelocity])};
  }
  await h.call('edit',{...(sourceId?{sourceId}:{}),edits:[{type:'set-note-velocity',noteId:'head',velocity:99}]});
  const prior=await native(),revision=(await read()).revision,writes={...h.writes};
  Object.assign(note,{startTime:offset+.5,duration:2.25});
  h.created[0]!.notes.reverse();
  await h.call('live_reload',{targetId:target.targetId});
  const result=await native(), baseline=(await h.ledger())!.targets[0]!.baseline;
  assert.deepEqual(result.values,[[60,'1/2','11/4',99,64],[72,'4','5',80,64]]);
  assert.equal((await read()).revision,revision+1);
  assert.equal(inspectScoreDocument(result.leaf).notes.find(n=>n.id==='head')?.at,'1/2');
  assert.match(result.leaf.xml,/<text>Home<\/text>/u);
  assert.notEqual(baseline.sources[0]!.originHash,target.baseline.sources[0]!.originHash);
  assert.deepEqual([baseline.sources[0]!.startTime,baseline.sources[0]!.duration,baseline.sources[0]!.velocity],[offset+.5,2.25,80]);
  await h.call('history',{direction:'undo'});assert.deepEqual((await native()).values,prior.values);
  await h.call('history',{direction:'redo'});assert.deepEqual((await native()).values,result.values);
  note.releaseVelocity=11;
  await h.call('live_reload',{targetId:target.targetId});
  assert.deepEqual((await native()).values[0],[60,'1/2','11/4',99,11]);
  assert.deepEqual(h.writes,writes);
});

for(const field of ['startTime','duration'] as const) test('time conflict on '+field+' preserves the complete draft and readback',async t=>{
  const h=await publicationWindow(t,phrase),target=await publishForReadback(h,'P2');
  const edit=field==='duration'?{type:'set-duration',noteIds:['head'],duration:{value:'half',dots:0}}:
    {type:'transform-events',mode:'move',noteIds:['head'],anchorNoteId:'head',target:{partId:'P2',sharedAt:'1'}};
  await h.call('edit',{edits:[edit]});
  const read=()=>readScoreDraft(h.dir,h.session.id,h.params().draftId);
  const prior=await read(),ledger=await h.ledger(),writes={...h.writes};
  const notes=h.created[0]!.notes;notes[1]!.velocity=110;notes[0]![field]=.5;
  await assert.rejects(h.call('live_reload',{targetId:target.targetId}),field==='duration'?/duration of the same note/:/start of the same note/);
  assert.deepEqual(await read(),prior);assert.deepEqual(await h.ledger(),ledger);assert.deepEqual(h.writes,writes);
});

test('published chord members move together and confirm matching local duration without consuming redo',async t=>{
  const chord=score(playedNote('low',4)+playedNote('high',5).replace('<pitch>','<chord/><pitch>')+
    '<forward><duration>2</duration></forward>'+playedNote('last',6));
  const h=await publicationWindow(t,chord),target=await publishForReadback(h,'P2');
  const read=()=>readScoreDraft(h.dir,h.session.id,h.params().draftId);
  const rows=h.created[0]!.notes;
  for(const note of rows.filter(n=>n.pitch!==84))note.startTime=1;
  await h.call('live_reload',{targetId:target.targetId});
  const owner=(await read()).document;
  assert.ok(owner.version!==3);
  assert.deepEqual(inspectScoreDocument(owner).notes.filter(n=>['low','high'].includes(n.id)).map(n=>n.at),['1','1']);
  await h.call('edit',{edits:[{type:'set-duration',noteIds:['high'],duration:{value:'eighth',dots:0}}]});
  await h.call('edit',{edits:[{type:'set-note-velocity',noteId:'low',velocity:112}]});
  await h.call('history',{direction:'undo'});
  const prior=await read();
  rows.find(n=>n.pitch===72)!.duration=.5;
  await h.call('live_reload',{targetId:target.targetId});
  assert.deepEqual(await read(),prior);
  await h.call('history',{direction:'redo'});
  assert.equal((await projectScoreNotes((await read()).document)).notes.find(n=>n.pitch===60 && n.partId==='P2')?.velocity,112);
});

test('an unspellable duration or failed SQLite write preserves the score and confirmed time',async t=>{
  const h=await publicationWindow(t,phrase),target=await publishForReadback(h,'P2');
  const read=()=>readScoreDraft(h.dir,h.session.id,h.params().draftId);
  const prior=await read(),ledger=await h.ledger(),row=h.created[0]!.notes[0]!;
  row.duration=.1;
  await assert.rejects(h.call('live_reload',{targetId:target.targetId}),/tuplet|finer note/);
  assert.deepEqual(await read(),prior);assert.deepEqual(await h.ledger(),ledger);
  row.duration=2.25;
  const stop=interceptStoredWrites(t,{beforeWrite(write){if(write.key.includes('/live-project/'))throw Error('readback write fault');}});
  try {await assert.rejects(h.call('live_reload',{targetId:target.targetId}),/readback write fault/);}
  finally {stop();}
  assert.deepEqual(await read(),prior);assert.deepEqual(await h.ledger(),ledger);
});


test('a cropped project placement maps a complete sustain back to its native source beat',async t=>{
  const project=placed();
  Object.assign(project.occurrences[0]!,{sourceStart:'2',sourceEnd:'6'});
  const h=await publicationWindow(t,project);
  const part=inspectScoreDocument(h.window.snapshot().workspace.document).parts[1]!.id;
  const target=await publishForReadback(h,part);
  const row=h.created[0]!.notes[0]!;
  assert.deepEqual([row.pitch,row.startTime,row.duration],[72,5,1]);
  row.startTime=4;
  await h.call('live_reload',{targetId:target.targetId});
  const owner=(await readScoreDraft(h.dir,h.session.id,h.params().draftId)).document;
  assert.ok(owner.version===3);
  const note=(await projectScoreNotes(owner.sources[0]!.document)).notes.find(n=>n.pitch===72)!;
  assert.deepEqual([note.start.toFraction(),note.end.toFraction()],['3','4']);
});

for (const reason of ['window','another linked Clip','exchange'] as const)
test('time readback keeps native notes and linked baselines on '+reason,async t=>{
  const project=placed(), base=project.occurrences[0]!;
  if (reason==='window') project.occurrences.push({...base,id:'later',at:'12',sourceStart:'2',sourceEnd:'4'});
  const exchange=score(playedNote('low',4)+playedNote('high',5).replace('<duration>1','<duration>2').replace('quarter','half'));
  const h=await publicationWindow(t,reason==='exchange'?exchange:project);
  if (reason==='another linked Clip') await publishForReadback(h,'P2',project.sources[0]!.id);
  const part=inspectScoreDocument(h.window.snapshot().workspace.document).parts[1]!.id;
  const target=await publishForReadback(h,part),notes=h.created.at(-1)!.notes;
  if (reason==='exchange') {
    Object.assign(notes[0]!,{startTime:1,duration:2});
    Object.assign(notes[1]!,{startTime:0,duration:1});
  } else notes[0]!.duration=2.5;
  const read=()=>readScoreDraft(h.dir,h.session.id,h.params().draftId);
  const prior=await read(),ledger=await h.ledger(),writes={...h.writes};
  await assert.rejects(h.call('live_reload',{targetId:target.targetId}),reason==='window'?/playback visits/:reason==='exchange'?/matched/:/another linked Clip/);
  assert.deepEqual(await read(),prior);assert.deepEqual(await h.ledger(),ledger);assert.deepEqual(h.writes,writes);
});

for (const kind of ['midi','clip'] as const) test('time readback retains '+kind+' source residuals and expressive events',async t=>{
  const midi=Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:96},tracks:[[
    {type:'controller',channel:0,controllerType:1,value:57,deltaTime:0},
    {type:'noteOn',channel:0,noteNumber:60,velocity:72,deltaTime:3},
    {type:'noteAftertouch',channel:0,noteNumber:60,amount:49,deltaTime:21},
    {type:'noteOff',channel:0,noteNumber:60,velocity:17,deltaTime:72},
    {type:'endOfTrack',deltaTime:288}]]}));
  const clip=await importClipScore([{pitch:60,startTime:.03125,duration:.96875,velocity:72,releaseVelocity:17,probability:.7}],{title:'Recorded',sourceEndBeat:4});
  const h=await publicationWindow(t,kind==='midi'?midi:clip.document);
  const target=await publishForReadback(h,'P1'), row=h.created[0]!.notes[0]!;
  async function readGroup() {
    const owner=(await readScoreDraft(h.dir,h.session.id,h.params().draftId)).document;
    assert.ok(owner.version!==3);
    return owner.groups[0]!;
  }
  const prior=await readGroup(),writes={...h.writes};
  row.duration+=.5;
  await h.call('live_reload',{targetId:target.targetId});
  const after=await readGroup();
  if (prior.kind==='midi' && after.kind==='midi') {
    const old=performanceNotes(prior.performance)[0]!;
    assert.deepEqual(performanceNotes(after.performance),[{...old,endTick:old.endTick+48}]);
    const controls=(group:typeof prior)=>group.performance.tracks.flatMap(track=>track.events.filter(e=>e.id!==old.onEventId && e.id!==old.offEventId));
    assert.deepEqual(controls(after),controls(prior));
  } else {
    assert.ok(prior.kind==='clip' && after.kind==='clip');
    assert.deepEqual(after.sources,prior.sources.map(n=>({...n,duration:n.duration+.5})));
  }
  assert.deepEqual(after.endpointResiduals,prior.endpointResiduals);assert.deepEqual(h.writes,writes);
});


test('shortening an existing tie retires its tail and the next read updates the surviving head',async t=>{
  const tied=score(playedNote('head',4).replace('<type>', '<tie type="start"/><type>')+
    playedNote('tail',4).replace('<type>', '<tie type="stop"/><type>'));
  const h=await publicationWindow(t,tied), target=await publishForReadback(h,'P2'), row=h.created[0]!.notes[0]!;
  row.duration=.5;
  await h.call('live_reload',{targetId:target.targetId});
  row.velocity=107;
  await h.call('live_reload',{targetId:target.targetId});
  const owner=(await readScoreDraft(h.dir,h.session.id,h.params().draftId)).document;
  assert.ok(owner.version!==3);
  assert.deepEqual(inspectScoreDocument(owner).notes.filter(n=>n.partId==='P2' && n.kind==='pitched').map(n=>n.id),['head']);
  assert.deepEqual((await projectScoreNotes(owner,{parts:new Set(['P2'])})).notes.map(n=>[n.start.toFraction(),n.end.toFraction(),n.velocity]),[['0','1/2',107]]);
});


test('shortening a published sustain preserves its linked native tie when the head survives',async t=>{
  const marker='<link xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="https://example.com/annotation" element="tie"/>';
  const tied=score(marker+playedNote('head',4).replace('<type>', '<tie type="start"/><type>')+
    playedNote('tail',4).replace('<type>', '<tie type="stop"/><type>'));
  const h=await publicationWindow(t,tied),target=await publishForReadback(h,'P2');
  const read=()=>readScoreDraft(h.dir,h.session.id,h.params().draftId);
  const prior=await read(),ledger=await h.ledger(),writes={...h.writes};
  assert.ok(prior.document.version!==3);
  const xml=parseMusicXml(prior.document.xml),head=xml.getElementById('head')!;
  const tie=head.getElementsByTagName('tie')[0];
  assert.ok(tie);
  assert.equal(bookmarkTarget(xml.getElementsByTagName('link')[0]!),tie);
  h.created[0]!.notes[0]!.duration=.5;
  await assert.rejects(h.call('live_reload',{targetId:target.targetId}),{code:'invalid-edit'});
  assert.deepEqual(await read(),prior);
  assert.deepEqual(await h.ledger(),ledger);
  assert.deepEqual(h.writes,writes);
});

test('a repeated pitch keeps the time-exchange alternative to a pitch swap',async t=>{
  const a=playedNote('a',4).replace('</note>','<lyric><text>A</text></lyric></note>');
  const b=playedNote('b',5).replace('<duration>1','<duration>2').replace('quarter','half');
  const h=await publicationWindow(t,score(a+b+'<forward><duration>1</duration></forward>'+playedNote('c',4)));
  const target=await publishForReadback(h,'P2'),rows=h.created[0]!.notes;
  const read=()=>readScoreDraft(h.dir,h.session.id,h.params().draftId);
  const prior=await read(),ledger=await h.ledger(),writes={...h.writes};
  Object.assign(rows[0]!,{startTime:1,duration:2});Object.assign(rows[1]!,{startTime:0,duration:1});
  await assert.rejects(h.call('live_reload',{targetId:target.targetId}),/cannot be matched/);
  assert.deepEqual(await read(),prior);assert.deepEqual(await h.ledger(),ledger);assert.deepEqual(h.writes,writes);
});

for (const scope of ['leaf','placed'] as const)
test('a '+scope+' score moves both ways across a shared grace insertion at exact written beats',async t=>{
  const other=playedNote('other',4);
  const grace=playedNote('grace',6).replace('<pitch>','<grace make-time="1"/><pitch>').replace('<duration>1</duration>','');
  const xml=phrase.replace(other,other+grace+playedNote('donor',5));
  const project=projectFromLeaf(importScoreDocument(xml));
  project.occurrences[0]!.at='2';
  const h=await publicationWindow(t,scope==='leaf'?xml:project);
  const part=inspectScoreDocument(h.window.snapshot().workspace.document).parts[1]!.id;
  const target=await publishForReadback(h,part),row=h.created[0]!.notes.find(n=>n.pitch===60)!;
  const offset=scope==='leaf'?0:2;
  const read=async()=>{
    const {document}=await readScoreDraft(h.dir,h.session.id,h.params().draftId);
    const leaf=document.version===3?document.sources[0]!.document:document;
    const {notes}=await projectScoreNotes(document);
    const head=notes.find(n=>n.partId===part && n.pitch===60)!;
    return {at:inspectScoreDocument(leaf).notes.find(n=>n.id==='head')!.at,
      start:head.start.toFraction(),end:head.end.toFraction(),others:notes.filter(n=>n.id!==head.id)};
  };
  const prior=await read();
  assert.deepEqual([prior.start,prior.end],[String(offset),String(offset+1)]);
  row.startTime=offset+3;
  await h.call('live_reload',{targetId:target.targetId});
  assert.deepEqual(await read(),{at:'2',start:String(offset+3),end:String(offset+4),others:prior.others});
  const saved=await h.ledger();
  row.startTime=offset+1.5;
  await assert.rejects(h.call('live_reload',{targetId:target.targetId}),/cannot be written exactly/);
  assert.deepEqual(await h.ledger(),saved);
  row.startTime=offset+2;
  await h.call('live_reload',{targetId:target.targetId});
  assert.deepEqual(await read(),{at:'1',start:String(offset+2),end:String(offset+3),others:prior.others});
  row.startTime=offset;
  await h.call('live_reload',{targetId:target.targetId});
  assert.deepEqual(await read(),prior);
  row.duration=3;
  await h.call('live_reload',{targetId:target.targetId});
  assert.deepEqual(await read(),{...prior,end:String(offset+3)});
});


const referenceLink=(id:string)=>`<link xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="#${id}"/>`;

for (const kind of ['xlink','bookmark'] as const) {
  test('a Live time move preserves the ledger when it would retire the '+kind+' target',async t=>{
    const marker=kind==='xlink'?referenceLink('space'):'<bookmark id="target-mark"/>';
    const space='<note id="space"><rest/><duration>2</duration><type>half</type></note>';
    const h=await publicationWindow(t,score(playedNote('move',4)+marker+space)),target=await publishForReadback(h,'P2');
    const read=()=>readScoreDraft(h.dir,h.session.id,h.params().draftId);
    const prior=await read(),ledger=await h.ledger(),writes={...h.writes};
    assert.ok(prior.document.version!==3);
    const before=parseMusicXml(prior.document.xml);
    if (kind==='bookmark') assert.equal(bookmarkTarget(before.getElementById('target-mark')!)?.getAttribute('id'),'space');
    else assert.ok(before.getElementById('space'));
    h.created[0]!.notes[0]!.startTime=1;
    await assert.rejects(h.call('live_reload',{targetId:target.targetId}),
      kind==='xlink'?/MusicXML reference to a surviving note/u:/remove score text or another marking/u);
    assert.deepEqual(await read(),prior);
    assert.deepEqual(await h.ledger(),ledger);
    assert.deepEqual(h.writes,writes);
  });
}

test('a Live time move across measures retains the attack, lyric, link and positional bookmark',async t=>{
  const marked=referenceLink('moving')+'<bookmark id="move-mark"/>'+
    playedNote('moving',4).replace('</note>','<lyric><text>Carry this</text></lyric></note>');
  const firstRest='<note><rest/><duration>3</duration><type>half</type><dot/></note>';
  const second='<measure number="2"><note><rest/><duration>4</duration><type>whole</type></note></measure>';
  const h=await publicationWindow(t,score(marked+firstRest).replace('</measure></part></score-partwise>','</measure>'+second+'</part></score-partwise>'));
  const target=await publishForReadback(h,'P2'),writes={...h.writes};
  h.created[0]!.notes[0]!.startTime=4.5;
  await h.call('live_reload',{targetId:target.targetId});
  const {document}=await readScoreDraft(h.dir,h.session.id,h.params().draftId);
  assert.ok(document.version!==3);
  const xml=parseMusicXml(document.xml), note=xml.getElementById('moving')!;
  assert.equal(note.getElementsByTagName('lyric')[0]!.textContent,'Carry this');
  assert.equal(bookmarkTarget(xml.getElementById('move-mark')!)?.getAttribute('id'),'moving');
  assert.equal(xml.getElementsByTagName('link')[0]!.getAttributeNS('http://www.w3.org/1999/xlink','href'),'#moving');
  assert.deepEqual((await projectScoreNotes(document,{parts:new Set(['P2'])})).notes.map(n=>[n.start.toFraction(),n.end.toFraction()]),[['9/2','11/2']]);
  assert.equal((await h.ledger())!.targets[0]!.baseline.sources[0]!.startTime,4.5);
  assert.deepEqual(h.writes,writes);
});
