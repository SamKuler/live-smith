import assert from 'node:assert/strict';
import test from 'node:test';
import { writeMidi } from 'midi-file';
import { importScoreDocument } from '../../src/score/document.js';
import { scorePerformanceView } from '../../src/score/performance-groups.js';
import { projectFromLeaf, appendScoreSource, scoreOwnerView } from '../../src/score/project.js';
import { exportScoreMidi, projectXmlPlayback } from '../../src/score/midi-export.js';
import { importMidiScore } from '../../src/score/midi.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { projectLinkedClip } from '../../src/score/linked-clip-projection.js';
import { snapshotScoreDocument } from '../../src/score/snapshot.js';
import { projectScoreNotes } from '../../src/score/note-performance.js';
import { indexMusicXml } from '../../src/score/index.js';
import { parseMusicXml, child, childText, childElements, appendElement, serializeMusicXml } from '../../src/score/xml.js';

const note=(id:string,step:string,duration=1,voice=1)=>`<note id="${id}"><pitch><step>${step}</step><octave>4</octave></pitch><duration>${duration}</duration><voice>${voice}</voice></note>`;
const declaration=(id:string,program=1)=>`<score-part id="${id}"><part-name>${id}</part-name><midi-instrument id="I${id}"><midi-channel>1</midi-channel><midi-program>${program}</midi-program></midi-instrument></score-part>`;
const part=(id:string,body:string)=>`<part id="${id}"><measure><attributes><divisions>1</divisions></attributes>${body}</measure></part>`;
const score=(body:string)=>importScoreDocument(`<score-partwise><part-list>${declaration('P')}</part-list>${part('P',body)}</score-partwise>`);
const values=(result:Awaited<ReturnType<typeof projectScoreNotes>>)=>result.notes.map(n=>[n.pitch,n.start.toFraction(),n.end.toFraction(),n.velocity,n.releaseVelocity]);

test('leaf and grouped notes retain explicit unisons without physical channel allocation',async()=>{
  const source=score('<sound tempo="90"/>'+note('a','C',4)+'<backup><duration>4</duration></backup><forward><duration>1</duration></forward>'+note('b','C',1,2));
  const before=JSON.stringify(source);
  for(const document of [source,scorePerformanceView(source)]) {
    const result=await projectScoreNotes(document);
    assert.deepEqual(values(result),[[60,'0','4',80,64],[60,'1','2',80,64]]);
    assert.equal(result.end.toFraction(),'4');assert.equal(result.initialTempo,90);
    assert.equal(new Set(result.notes.map(n=>n.id)).size,2);
    assert.deepEqual((await projectXmlPlayback(document,'P',new Set())).map(n=>n.end.toFraction()),['4','2']);
  }
  assert.equal(JSON.stringify(source),before);
});

test('note identity survives pitch edits and insertion of another logical note',async()=>{
  const source=score('<barline location="left"><repeat direction="forward"/></barline>'+note('a','C')+'<barline><repeat direction="backward"/></barline>');
  const original=await projectScoreNotes(source);
  const edited=importScoreDocument(source.xml.replace('<step>C</step>','<step>D</step>'));
  const changed=await projectScoreNotes(edited);
  assert.deepEqual(changed.notes.map(n=>n.id),original.notes.map(n=>n.id));
  assert.deepEqual(values(changed),[[62,'0','1',80,64],[62,'1','2',80,64]]);
  const added=importScoreDocument(edited.xml.replace('</attributes>','</attributes>'+note('other','G')+'<backup><duration>1</duration></backup>'));
  assert.deepEqual((await projectScoreNotes(added)).notes.filter(n=>n.pitch===62).map(n=>n.id),original.notes.map(n=>n.id));
});

test('note projection ignores shared channel programs and instrument capacity',async()=>{
  const document=importScoreDocument(`<score-partwise><part-list>${Array.from({length:17},(_,i)=>declaration('P'+i,i+1)).join('')}</part-list>${Array.from({length:17},(_,i)=>part('P'+i,note('n'+i,'C'))).join('')}</score-partwise>`);
  const result=await projectScoreNotes(document);assert.equal(result.notes.length,17);
  assert.equal((await projectXmlPlayback(document,'P0',new Set())).length,1);
  await assert.rejects(exportScoreMidi(document),/shared MIDI channel state/);
  const implicit=importScoreDocument(document.xml.replaceAll('<midi-channel>1</midi-channel>',''));
  assert.equal((await projectScoreNotes(implicit)).notes.length,17);
});

test('forward projection rejects an authored release that precedes its attack',async()=>{
  const document=score(note('a','C').replace('<note id="a">','<note id="a" release="-2">'));
  const before=JSON.stringify(document);
  await assert.rejects(projectScoreNotes(document),/invalid endpoint/);
  assert.equal(JSON.stringify(document),before);
});

test('project notes use visible part IDs and stable visit identities across placement edits',async()=>{
  const source=score(note('a','C',4)), project=projectFromLeaf(source), first=project.occurrences[0]!;
  first.sourceStart='1';first.sourceEnd='3';first.playLength='5';first.repeatFrom='1';first.at='2';
  const result=await projectScoreNotes(project);
  assert.deepEqual(values(result),[[60,'2','4',80,64],[60,'4','6',80,64],[60,'6','7',80,64]]);
  assert.equal(result.end.toFraction(),'7');assert.equal(new Set(result.notes.map(n=>n.id)).size,3);
  const visible=indexMusicXml(parseMusicXml(scoreOwnerView(project).xml)).view.parts;
  assert.ok(result.notes.every(n=>visible.some(p=>p.id===n.partId)));
  first.at='9';const moved=await projectScoreNotes(project);
  assert.deepEqual(moved.notes.map(n=>n.id),result.notes.map(n=>n.id));
  assert.deepEqual(moved.notes.map(n=>n.start.toFraction()),['9','11','13']);
});

test('MIDI windows project note endpoints independently of pedal, opaque state and patch restoration',async()=>{
  const bytes=Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:480},tracks:[[
    {type:'sysEx',deltaTime:0,data:[0x7d,1,0xf7]},
    {type:'noteOn',deltaTime:0,channel:0,noteNumber:60,velocity:91},
    {type:'controller',deltaTime:480,channel:0,controllerType:64,value:127},
    {type:'programChange',deltaTime:0,channel:0,programNumber:41},
    {type:'noteOff',deltaTime:1440,channel:0,noteNumber:60,velocity:37},
    {type:'endOfTrack',deltaTime:0},
  ]]}));
  const source=(await importMidiScore(bytes,{title:'Raw'})).document,project=projectFromLeaf(source);
  project.occurrences[0]!.sourceStart='2';project.occurrences[0]!.sourceEnd='3';
  assert.deepEqual(values(await projectScoreNotes(project)),[[60,'0','1',91,37]]);
  await assert.rejects(exportScoreMidi(project),/device-specific|program change/);
});

for (const [encoding,release] of [['note-on-zero',64],['note-off-zero',0],['note-off',37]] as const) test(`v1/v2/v3 projection keeps effective release velocity for ${encoding}`,async()=>{
  const bytes=Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:480},tracks:[[
    {type:'noteOn',deltaTime:0,channel:0,noteNumber:60,velocity:91},
    {type:encoding==='note-on-zero'?'noteOn':'noteOff',deltaTime:480,channel:0,noteNumber:60,velocity:encoding==='note-off'?37:0},
    {type:'endOfTrack',deltaTime:0},
  ]]}));
  const source=(await importMidiScore(bytes,{title:'Release encoding'})).document,before=JSON.stringify(source);
  for(const owner of [source,scorePerformanceView(source),projectFromLeaf(source)]) assert.deepEqual(values(await projectScoreNotes(owner)),[[60,'0','1',91,release]]);
  const expressive={...source,xml:source.xml.replace('<note ','<note end-dynamics="50" ')};
  for(const owner of [expressive,scorePerformanceView(expressive),projectFromLeaf(expressive)]) assert.deepEqual(values(await projectScoreNotes(owner)),[[60,'0','1',91,45]]);
  assert.deepEqual(await exportScoreMidi(source),bytes);
  assert.equal(JSON.stringify(source),before);
});

test('project source repetitions retain identities when another staff is added first',async()=>{
  const source=score(note('a','C')),project=projectFromLeaf(source);
  project.occurrences[0]!.at='4';
  const initial=await projectScoreNotes(project),extended=appendScoreSource(project,score(note('b','G')));
  const result=await projectScoreNotes(extended);
  assert.deepEqual(result.notes.filter(n=>n.pitch===60).map(n=>n.id),initial.notes.map(n=>n.id));
});

test('forward grace projection moves its recorded donor while captured inverse keeps the source protected',async()=>{
  const source=scorePerformanceView((await importClipScore([{pitch:60,startTime:0.01,duration:0.99,velocity:90,releaseVelocity:40}],{title:'Donor',sourceEndBeat:4,grid:'1/16'})).document);
  const xml=parseMusicXml(source.xml),measure=childElements(child(xml.documentElement!,'part')!,'measure')[0]!,first=childElements(measure,'note').find(n=>child(n,'pitch'))!;
  const element=xml.createElement('note');element.setAttribute('id','grace');
  appendElement(element,'grace').setAttribute('make-time',String(Number(childText(child(measure,'attributes')!,'divisions'))/2));
  const pitch=appendElement(element,'pitch');appendElement(pitch,'step','D');appendElement(pitch,'octave','4');appendElement(element,'type','eighth');measure.insertBefore(element,first);
  const document=snapshotScoreDocument({...source,xml:serializeMusicXml(xml)}),before=JSON.stringify(document);
  assert.deepEqual(values(await projectScoreNotes(document)),[[62,'0','1/2',80,64],[60,'51/100','3/2',90,40]]);
  await assert.rejects(projectLinkedClip(document,source.groups[0]!.id,'P1'),/Grace timing.*linked Clip/);
  assert.equal(JSON.stringify(document),before);
  element.setAttribute('time-only','2');
  const silent=snapshotScoreDocument({...source,xml:serializeMusicXml(xml)});
  assert.equal((await projectLinkedClip(silent,source.groups[0]!.id,'P1')).length,1);
  assert.deepEqual(values(await projectScoreNotes(silent)),[[60,'1/100','1',90,40]]);
});
