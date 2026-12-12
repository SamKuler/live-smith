import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {parseMidi,writeMidi} from 'midi-file';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { importMidiScore } from '../../src/score/midi.js';
import { appendElement, child, childElements, parseMusicXml, serializeMusicXml } from '../../src/score/xml.js';
import { clipGroup, midiGroup } from './support/performance.js';
import type { ScoreDocument } from '../../src/score/types.js';
import {importScoreDocument} from '../../src/score/document.js';
import {exportScoreMidi} from '../../src/score/midi-export.js';
import {parseMidiPerformance, performanceNotes} from '../../src/score/midi-performance.js';
import {projectScoreNotes} from '../../src/score/note-performance.js';
import {exportScoreOwnerXml,projectFromLeaf} from '../../src/score/project.js';
import {instrumentChangePreset} from '../../src/score/instrument-change-read.js';
import {laneDisplayPrefix} from '../../src/score/project-notation.js';

const piano = () => importScoreDocument(readFileSync(new URL('./support/midi-export/piano-grandstaff.musicxml', import.meta.url), 'utf8'));
function decode(bytes:Uint8Array) {
  const state=parseMidiPerformance(bytes), ppq=state.ticksPerQuarterNote;
  return performanceNotes(state).map(n=>[n.pitch,n.startTick/ppq,n.endTick/ppq,n.channel,n.velocity,n.releaseVelocity]);
}

test('selected piano staff and voice retain the original pitches and score clock in MIDI', async()=>{
  const source=piano(), partSelections=[{partId:'P1',staves:[{staff:2,voices:['2']}]}];
  source.layouts=[{id:'bass',name:'Bass',partSelections}];
  const before=JSON.stringify(source);
  assert.deepEqual(decode(await exportScoreMidi(source,{layoutId:'bass'})),[[48,0,4,1,80,64],[53,4,8,1,80,64]]);
  assert.deepEqual((await projectScoreNotes(source,{partSelections})).notes.map(n=>n.pitch),[48,53]);
  const silent=await projectScoreNotes(source,{partSelections:[{partId:'P1',staves:[{staff:2,voices:['absent']}]}]});
  assert.deepEqual(silent.notes,[]); assert.equal(silent.end.valueOf(),8);
  assert.equal(JSON.stringify(source),before);
});

test('one source follows different staff selections on two cropped and repeated project lanes',async()=>{
  const project=projectFromLeaf(piano()), first=project.occurrences[0]!;
  Object.assign(first,{sourceStart:'1',sourceEnd:'3',playLength:'4',repeatFrom:'1'});
  project.occurrences.push({id:'other',sourceId:first.sourceId,at:'5',sourceStart:'4',sourceEnd:'8'});
  const partSelections=[
    {partId:laneDisplayPrefix(first.laneId??first.id)+'P1',staves:[{staff:2}]},
    {partId:laneDisplayPrefix('other')+'P1',staves:[{staff:1}]},
  ];
  project.layouts=[{id:'duet',name:'Duet',partSelections}];
  const bytes=await exportScoreMidi(project,{layoutId:'duet'});
  assert.deepEqual(decode(bytes).map(n=>n.slice(0,3)),[[48,0,2],[48,2,4],[60,5,7]]);
  const midi=parseMidi(bytes);
  assert.equal(Math.max(...midi.tracks.map(track=>track.reduce((ticks,e)=>ticks+e.deltaTime,0)))/midi.header.ticksPerBeat!,9);
  assert.deepEqual((await projectScoreNotes(project,{partSelections})).notes.map(n=>n.pitch),[48,48,60]);
});

function crossStaff(source:ScoreDocument) {
  const xml=parseMusicXml(source.xml), part=child(xml.documentElement!,'part')!;
  const measures=childElements(part,'measure'), attrs=child(measures[0]!,'attributes')!;
  const staves=child(attrs,'staves')??appendElement(attrs,'staves');
  staves.textContent='2';
  for (const [i,measure] of measures.entries()) for (const note of childElements(measure,'note')) {
    const staff=child(note,'staff')??appendElement(note,'staff');
    staff.textContent=i===1 ? '2' : '1';
  }
  const partId=part.getAttribute('id')!;
  const layout={id:'outside',name:'Outer phrases',partSelections:[{partId,staves:[{staff:1}]}]};
  source.xml=serializeMusicXml(xml);source.layouts=[layout];
  return layout;
}

test('recorded split tie uses original SMF ticks, port, velocity, release, shared CC and conductor',async()=>{
  const bytes=Uint8Array.from(writeMidi({header:{format:1,numTracks:2,ticksPerBeat:480},tracks:[
    [{type:'portPrefix',deltaTime:0,port:3},
      {type:'controller',deltaTime:0,channel:2,controllerType:11,value:83},
      {type:'controller',deltaTime:0,channel:3,controllerType:11,value:37},
      {type:'setTempo',deltaTime:0,microsecondsPerBeat:625000},{type:'endOfTrack',deltaTime:5760}],
    [{type:'portPrefix',deltaTime:0,port:3},
      {type:'noteOn',deltaTime:13,channel:2,noteNumber:60,velocity:91},
      {type:'noteAftertouch',deltaTime:107,channel:2,noteNumber:60,amount:21},
      {type:'noteAftertouch',deltaTime:2760,channel:2,noteNumber:60,amount:35},
      {type:'noteAftertouch',deltaTime:1440,channel:2,noteNumber:60,amount:64},
      {type:'noteOff',deltaTime:501,channel:2,noteNumber:60,velocity:37},{type:'endOfTrack',deltaTime:0}]
  ]}));
  const {document}=await importMidiScore(bytes,{title:'Held note',grid:'1/16'});
  const layout=crossStaff(document), before=JSON.stringify(document);
  const selected=await exportScoreMidi(document,{layoutId:layout.id});
  assert.deepEqual(decode(selected),[[60,13/480,4,3,91,37],[60,8,4821/480,3,91,37]]);
  const midi=parseMidi(selected), controls=midi.tracks.flatMap(track=>{
    let port=0;return track.flatMap(e=>{
      if(e.type==='portPrefix')port=e.port;
      return e.type==='controller' ? [[port,e.channel,e.controllerType,e.value]] : [];
    });
  });
  assert.deepEqual(controls,[[3,2,11,83]]);
  assert.deepEqual(midi.tracks.flat().flatMap(e=>e.type==='noteAftertouch' ? [e.amount] : []),[21,64]);
  assert.ok(midi.tracks.flat().some(e=>e.type==='setTempo' && e.microsecondsPerBeat===625000));
  assert.equal(Math.max(...midi.tracks.map(track=>track.reduce((ticks,e)=>ticks+e.deltaTime,0)))/midi.header.ticksPerBeat!,12);
  assert.equal(JSON.stringify(document),before);
  const full=await exportScoreMidi(document);
  assert.deepEqual(decode(full),[[60,13/480,4821/480,3,91,37]]);
  const written=importScoreDocument(document.xml);written.layouts=[layout];
  assert.deepEqual(decode(await exportScoreMidi(written,{layoutId:layout.id})).map(n=>n.slice(0,3)),[[60,0,4],[60,8,10]]);
});

test('muted Clip rows and both visible attacks retain probability, deviation and release internally',async()=>{
  for (const muted of [false,true]) {
    const capture={pitch:60,startTime:0.03125,duration:10.03125,velocity:95,releaseVelocity:31,muted,probability:0.31,velocityDeviation:-12.25};
    const {document}=await importClipScore([capture],{title:'Recorded tie',grid:'1/16',sourceEndBeat:12,tempo:96});
    const layout=crossStaff(document), before=JSON.stringify(document);
    const result=await projectScoreNotes(document,{partSelections:layout.partSelections});
    assert.deepEqual(result.notes.map(n=>[n.start.valueOf(),n.end.valueOf(),n.velocity,n.releaseVelocity,n.muted,n.probability,n.velocityDeviation]),
      [[0.03125,4,95,31,muted,0.31,-12.25],[8,10.0625,95,31,muted,0.31,-12.25]]);
    assert.equal(new Set(result.notes.map(n=>n.id)).size,2);
    assert.deepEqual(decode(await exportScoreMidi(document,{layoutId:layout.id})).map(n=>n.slice(0,3)),muted?[]:[[60,0.03125,4],[60,8,10.0625]]);
    assert.equal(result.initialTempo,96);assert.equal(result.end.valueOf(),12);
    if (!muted) {
      const project=projectFromLeaf(document), lane=project.occurrences[0]!;
      Object.assign(lane,{sourceStart:'3',sourceEnd:'9',repeatFrom:'3',playLength:'12'});
      const extracted=await exportScoreMidi(project,{layoutId:layout.id});
      assert.deepEqual(decode(extracted).map(n=>n.slice(0,3)),[[60,0,1],[60,5,6],[60,6,7],[60,11,12]]);
    }
    assert.deepEqual(clipGroup(document).sources.map(({id:_,...row})=>row),[capture]);
    assert.equal(JSON.stringify(document),before);
  }
});

test('one voice in a mixed score retains its SMF, Clip and handwritten attacks and scoped pedal',async()=>{
  const {document:midi}=await importMidiScore(Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:480},tracks:[[
    {type:'noteOn',deltaTime:13,channel:4,noteNumber:60,velocity:77},
    {type:'noteOff',deltaTime:477,channel:4,noteNumber:60,velocity:39},{type:'endOfTrack',deltaTime:0},
  ]]})),{title:'Recorded',grid:'1/16'});
  const {group:clip}=await importClipScore([{pitch:64,startTime:1.03125,duration:1,velocity:92,releaseVelocity:42}],{title:'Clip',grid:'1/16'});
  const pedal=(voice:string)=>`<direction><direction-type><pedal type="start"/></direction-type><voice>${voice}</voice><staff>1</staff></direction>`;
  const note=(id:string,step:string,voice:string)=>`<note id="${id}"><pitch><step>${step}</step><octave>4</octave></pitch><duration>1</duration><voice>${voice}</voice><staff>1</staff></note>`;
  const source=importScoreDocument(`<score-partwise><part-list><score-part id="P1"><part-name>Keys</part-name></score-part></part-list><part id="P1"><measure><attributes><divisions>1</divisions></attributes><sound tempo="96"/>${pedal('keep')}${note('recorded','C','keep')}${note('captured','E','keep')}${note('written','G','keep')}${pedal('other')}${note('excluded','A','other')}</measure></part></score-partwise>`);
  source.groups=[...midi.groups,{...clip,routing:'part'}];source.defaults=midi.defaults;
  source.bindings=[{noteId:'recorded',source:midi.bindings[0]!.source},{noteId:'captured',source:{groupId:clip.id,sourceId:clip.sources[0]!.id}}];
  const partSelections=[{partId:'P1',staves:[{staff:1,voices:['keep']}]}];
  source.layouts=[{id:'line',name:'Line',partSelections}];
  const before=JSON.stringify(source), result=await exportScoreMidi(source,{layoutId:'line'});
  assert.deepEqual(decode(result),[[60,13/480,490/480,5,77,39],[64,1.03125,2.03125,5,92,42],[67,2,3,5,80,64]]);
  assert.deepEqual(parseMidi(result).tracks.flat().flatMap(e=>e.type==='controller' && e.controllerType===64 ? [[e.channel,e.value]] : []),[[4,127]]);
  assert.deepEqual((await projectScoreNotes(source,{partSelections})).notes.map(n=>n.pitch),[60,64,67]);
  assert.deepEqual(decode(await exportScoreMidi(source)).map(n=>n[0]),[60,64,67,69]);
  assert.equal(JSON.stringify(source),before);
});

test('a hidden staff pedal beyond the last note retains the full MIDI duration',async()=>{
  const source=piano();
  const tail='<direction><direction-type><pedal type="stop"/></direction-type><offset sound="yes">12</offset><staff>1</staff></direction>';
  source.xml=source.xml.replace('</measure></part></score-partwise>',tail+'</measure></part></score-partwise>');
  source.layouts=[{id:'bass',name:'Bass',partSelections:[{partId:'P1',staves:[{staff:2,voices:['empty']}]}]}];
  function end(bytes:Uint8Array) {
    const midi=parseMidi(bytes);
    return Math.max(...midi.tracks.map(track=>track.reduce((at,e)=>at+e.deltaTime,0)))/midi.header.ticksPerBeat!;
  }
  assert.equal(end(await exportScoreMidi(source)),9);
  const selected=await exportScoreMidi(source,{layoutId:'bass'});
  assert.equal(end(selected),9);
  const placed=await exportScoreMidi(projectFromLeaf(source),{layoutId:'bass'});
  assert.deepEqual(decode(placed),[]); assert.equal(end(placed),9);
  assert.deepEqual(parseMidi(selected).tracks.flat().filter(e=>e.type==='controller' && e.controllerType===64),[]);
});

test('the original recorded head owns its onset residual when it skips the first repeat pass',async()=>{
  const {document}=await importClipScore([{pitch:60,startTime:0.03125,duration:10.03125,velocity:95,releaseVelocity:31}],
    {title:'Repeated tie',grid:'1/16',sourceEndBeat:12});
  const layout=crossStaff(document), xml=parseMusicXml(document.xml), bars=childElements(child(xml.documentElement!,'part')!,'measure');
  for (const [i,bar] of bars.entries()) for (const note of childElements(bar,'note')) {
    child(note,'staff')!.textContent=i===0?'1':'2';
    if (i===0 && child(note,'pitch')) note.setAttribute('time-only','2');
  }
  const repeat=appendElement(bars[0]!,'barline');
  repeat.setAttribute('location','left');appendElement(repeat,'repeat').setAttribute('direction','forward');
  bars[0]!.insertBefore(repeat,child(bars[0]!,'note')!);
  appendElement(appendElement(bars.at(-1)!,'barline'),'repeat').setAttribute('direction','backward');
  document.xml=serializeMusicXml(xml);layout.partSelections[0]!.staves=[{staff:2}];
  assert.deepEqual(decode(await exportScoreMidi(document)).map(n=>n.slice(1,3)),[[0.03125,10.0625],[12.03125,22.0625]]);
  assert.deepEqual(decode(await exportScoreMidi(document,{layoutId:layout.id})).map(n=>n.slice(1,3)),[[4,10.0625],[16,22.0625]]);
});

test('instrument and system controls survive a hidden carrier and an unstaffed voice pedal follows its own notes',async()=>{
  const cases=[
    {direction:'<direction><direction-type><words>Strings</words></direction-type><staff>1</staff><sound><instrument-change id="I1"><instrument-sound>strings.viola</instrument-sound></instrument-change><midi-instrument id="I1"><midi-program>42</midi-program></midi-instrument></sound></direction>',events:[['programChange',0,41]],preset:'viola'},
    {direction:'<direction system="only-top"><direction-type><pedal type="start"/></direction-type><staff>1</staff></direction>',events:[['controller',0,127]]},
    {direction:'<direction><direction-type><pedal type="start"/></direction-type><voice>1</voice></direction>',events:[]},
  ];
  for (const {direction,events,preset} of cases) {
    const document=piano();
    document.xml=document.xml.replace('<measure number="2">','<measure number="2">'+direction);
    document.layouts=[{id:'bass',name:'Bass',partSelections:[{partId:'P1',staves:[{staff:2}]}]}];
    if (preset) {
      const standalone=parseMusicXml(exportScoreOwnerXml(document,'bass'));
      const sound=standalone.getElementsByTagName('measure')[1]!.getElementsByTagName('sound')[0]!;
      assert.equal(instrumentChangePreset(sound)?.id,preset);
    }
    const midi=parseMidi(await exportScoreMidi(document,{layoutId:'bass'}));
    const atFour=midi.tracks.flatMap(track=>{
      let at=0;
      return track.flatMap<[string,number,number]>(e=>{
        at+=e.deltaTime;
        if (at!==4*midi.header.ticksPerBeat!) return [];
        return e.type==='controller' ? [[e.type,e.channel,e.value]] : e.type==='programChange' ? [[e.type,e.channel,e.programNumber]] : [];
      });
    });
    assert.deepEqual(atFour,events);
  }
});

test('key pressure follows a retained key between its actual on and off in original same-tick order',async()=>{
  const {document}=await importMidiScore(Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:480},tracks:[[
    {type:'noteAftertouch',deltaTime:0,channel:2,noteNumber:60,amount:1},
    {type:'noteOn',deltaTime:0,channel:2,noteNumber:60,velocity:88},
    {type:'noteAftertouch',deltaTime:0,channel:2,noteNumber:60,amount:2},
    {type:'noteAftertouch',deltaTime:480,channel:2,noteNumber:60,amount:3},
    {type:'noteOff',deltaTime:0,channel:2,noteNumber:60,velocity:31},
    {type:'noteAftertouch',deltaTime:0,channel:2,noteNumber:60,amount:4},
    {type:'noteOn',deltaTime:0,channel:2,noteNumber:67,velocity:91},
    {type:'noteAftertouch',deltaTime:100,channel:2,noteNumber:67,amount:5},
    {type:'noteOff',deltaTime:380,channel:2,noteNumber:67,velocity:26},{type:'endOfTrack',deltaTime:0},
  ]]})),{title:'Key pressure',grid:'1/16'});
  const xml=parseMusicXml(document.xml), part=child(xml.documentElement!,'part')!;
  for (const note of Array.from(part.getElementsByTagName('note'))) {
    const step=child(child(note,'pitch')??note,'step')?.textContent;
    if (step) child(note,'voice')!.textContent=step==='C' ? 'selected' : 'other';
  }
  document.xml=serializeMusicXml(xml);document.layouts=[{id:'lead',name:'Lead',partSelections:[{partId:part.getAttribute('id')!,staves:[{staff:1,voices:['selected']}]}]}];
  const pressures=(bytes:Uint8Array)=>parseMidi(bytes).tracks.flat().flatMap(e=>e.type==='noteAftertouch' ? [[e.channel,e.noteNumber,e.amount]]:[]);
  assert.deepEqual(pressures(await exportScoreMidi(document)),[[2,60,1],[2,60,2],[2,60,3],[2,60,4],[2,67,5]]);
  assert.deepEqual(pressures(await exportScoreMidi(document,{layoutId:'lead'})),[[2,60,2],[2,60,3]]);
});

test('a complete part keeps pressure on independent keys and shares the retained intervals of a filtered key',async()=>{
  for (const [port,channel,pitch,sharedHiddenKey] of [[0,3,67,false],[1,0,67,false],[0,0,65,false],[0,0,60,false],[0,0,67,true]] as const) {
    const {document}=await importMidiScore(Uint8Array.from(writeMidi({header:{format:1,numTracks:2,ticksPerBeat:480},tracks:[
      [{type:'noteOn',deltaTime:0,channel:0,noteNumber:60,velocity:80},{type:'noteOff',deltaTime:480,channel:0,noteNumber:60,velocity:40},
        {type:'noteOn',deltaTime:0,channel:0,noteNumber:67,velocity:80},{type:'noteOff',deltaTime:480,channel:0,noteNumber:67,velocity:41},{type:'endOfTrack',deltaTime:0}],
      [{type:'portPrefix',deltaTime:0,port},{type:'noteAftertouch',deltaTime:1920,channel,noteNumber:pitch,amount:61},
        {type:'noteOn',deltaTime:0,channel,noteNumber:pitch,velocity:90},{type:'noteAftertouch',deltaTime:100,channel,noteNumber:pitch,amount:69},
        {type:'noteOff',deltaTime:380,channel,noteNumber:pitch,velocity:42},{type:'noteAftertouch',deltaTime:0,channel,noteNumber:pitch,amount:0},{type:'endOfTrack',deltaTime:0}],
    ]})),{title:'Independent pressure',grid:'1/16'});
    const xml=parseMusicXml(document.xml), part=child(xml.documentElement!,'part')!;
    for (const note of Array.from(part.getElementsByTagName('note'))) {
      const step=child(child(note,'pitch')??note,'step')?.textContent;
      if (step) child(note,'voice')!.textContent=step==='C' ? 'keep' : 'hidden';
    }
    document.xml=serializeMusicXml(xml);document.layouts=[{id:'line',name:'Line',
      partSelections:[{partId:part.getAttribute('id')!,staves:[{staff:1,voices:['keep']}]}]}];
    const second=childElements(xml.documentElement!,'part')[1]!;
    document.layouts.push({id:'second',name:'Second',partIds:[second.getAttribute('id')!]});
    const pressures=(bytes:Uint8Array)=>parseMidi(bytes).tracks.flat().flatMap(e=>e.type==='noteAftertouch' ? [e.amount] : []);
    assert.deepEqual(pressures(await exportScoreMidi(document)),[61,69,0]);
    const sharedWhenFirstIsOmitted=port===0 && channel===0 && (pitch===60 || pitch===67);
    assert.deepEqual(pressures(await exportScoreMidi(document,{layoutId:'second'})),sharedWhenFirstIsOmitted?[69]:[61,69,0]);
    assert.deepEqual(pressures(await exportScoreMidi(document,{layoutId:'line'})),sharedHiddenKey?[69]:[61,69,0]);
    if (sharedHiddenKey) {
      const group=midiGroup(document);
      const g=performanceNotes(group.performance).find(n=>n.trackId===group.parts[0]!.trackId && n.pitch===67)!;
      const binding=document.bindings.find(b=>b.source.sourceId===g.id)!;
      const track=group.performance.tracks.find(t=>t.id===g.trackId)!;
      track.events=track.events.filter(e=>e.id!==g.onEventId && e.id!==g.offEventId);
      group.endpointResiduals=group.endpointResiduals.filter(r=>r.sourceId!==g.id);
      document.bindings=document.bindings.filter(b=>b!==binding);
      assert.deepEqual(pressures(await exportScoreMidi(document,{layoutId:'line'})),[69]);
      assert.deepEqual(pressures(await exportScoreMidi(document,{layoutId:'second'})),[69]);
      const head=Array.from(part.getElementsByTagName('note')).find(n=>n.getAttribute('id')===binding.noteId)!;
      const ignored=head.cloneNode(true) as typeof head;
      ignored.setAttribute('id','unroutable-unison');ignored.setAttribute('dynamics','invalid');ignored.setAttribute('pizzicato','yes');
      ignored.insertBefore(xml.createElement('chord'),ignored.firstChild);
      appendElement(ignored,'instrument').setAttribute('id','unknown-destination');
      head.parentNode!.insertBefore(ignored,head.nextSibling);document.xml=serializeMusicXml(xml);
      assert.deepEqual(pressures(await exportScoreMidi(document,{layoutId:'second'})),[69]);
      head.parentNode!.removeChild(ignored);document.xml=serializeMusicXml(xml);
      const {group:clip}=await importClipScore([{pitch:67,startTime:1,duration:1}],{title:'Edited source',grid:'1/16'});
      document.groups.push({...clip,routing:'part'});
      document.bindings.push({noteId:binding.noteId,source:{groupId:clip.id,sourceId:clip.sources[0]!.id}});
      assert.deepEqual(pressures(await exportScoreMidi(document,{layoutId:'line'})),[69]);
    }
  }
});

test('a staff selection protects the complete captured event behind its displayed segment',async()=>{
  const {document}=await importClipScore([{pitch:60,startTime:0.03125,duration:10.03125,velocity:95}],{
    title:'Recorded tie',grid:'1/16',sourceEndBeat:12,tempo:96
  });
  const layout=crossStaff(document),editor=await createScoreOwnerEditor(document);
  const head=document.bindings[0]!.noteId, before=editor.snapshot();
  await assert.rejects(editor.apply([{type:'set-pitch',noteId:head,pitch:{step:'D',octave:4}}],document.revision,{layoutId:layout.id}),/complete event/);
  assert.deepEqual(editor.snapshot(),before);
  assert.deepEqual(clipGroup(editor.leaf()).sources.map(n=>[n.pitch,n.startTime,n.duration,n.velocity]),[[60,0.03125,10.03125,95]]);
});
