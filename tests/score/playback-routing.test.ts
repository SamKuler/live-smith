import assert from 'node:assert/strict';
import test from 'node:test';
import { writeMidi, type MidiEvent } from 'midi-file';
import { importScoreDocument } from '../../src/score/document.js';
import { exportScoreMidi, projectXmlPlayback } from '../../src/score/midi-export.js';
import { importMidiScore } from '../../src/score/midi.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { scorePerformanceView } from '../../src/score/performance-groups.js';
import { snapshotScoreDocument } from '../../src/score/snapshot.js';
import { parseMidiPerformance, performanceNotes } from '../../src/score/midi-performance.js';
import { projectFromLeaf, appendScoreSource } from '../../src/score/project.js';

const note = (id: string, step: string, duration: number, voice = 1) => `<note id="${id}"><pitch><step>${step}</step><octave>4</octave></pitch><duration>${duration}</duration><voice>${voice}</voice></note>`;
const part = (id: string, body: string) => `<part id="${id}"><measure><attributes><divisions>1</divisions></attributes>${body}</measure></part>`;
const declared = (id: string, content = '') => `<score-part id="${id}"><part-name>${id}</part-name>${content}</score-part>`;
const score = (declarations: string, body: string) => importScoreDocument(`<score-partwise><part-list>${declarations}</part-list>${body}</score-partwise>`);
const unisons = note('long', 'C', 4) + '<backup><duration>4</duration></backup><forward><duration>1</duration></forward>' + note('short', 'C', 1, 2);

test('explicit nested unisons retain endpoints and complete controls in each export form', async () => {
  const source = score(declared('P', '<midi-instrument id="I"><midi-channel>1</midi-channel><midi-bank>130</midi-bank><midi-program>42</midi-program><volume>50</volume><pan>0</pan></midi-instrument>'), part('P', '<sound damper-pedal="yes"/>' + unisons + '<sound damper-pedal="no"/>'));
  const grouped = scorePerformanceView(source); grouped.groups.push({ id: 'empty', kind: 'clip', sources: [], sourceOrigin: '0', endpointResiduals: [] });
  const before = JSON.stringify(source);
  for (const value of [source, grouped, projectFromLeaf(source)]) {
    const state = parseMidiPerformance(await exportScoreMidi(value)), notes = performanceNotes(state);
    assert.deepEqual(notes.map(n => [n.startTick / state.ticksPerQuarterNote, n.endTick / state.ticksPerQuarterNote]).sort((a,b) => a[0]! - b[0]!), [[0,4],[1,2]]);
    assert.equal(new Set(notes.map(n => n.channel)).size, 2);
    const streams = new Map<number, unknown[]>();
    for (const track of state.tracks) for (const event of track.events) if (event.kind === 'channel' && [0xb0,0xc0].includes(event.status & 0xf0)) {
      const channel = event.status & 15, values = streams.get(channel) ?? []; values.push([event.tick / state.ticksPerQuarterNote, event.status & 0xf0, event.data]); streams.set(channel, values);
    }
    assert.deepEqual(streams.get(1), streams.get(0));
  }
  assert.equal(JSON.stringify(source), before);
});

async function rawShared(step = 'C') {
  const raw: MidiEvent[] = [
    {type:'controller',channel:0,controllerType:0,value:1,deltaTime:0}, {type:'controller',channel:0,controllerType:32,value:2,deltaTime:0},
    {type:'programChange',channel:0,programNumber:41,deltaTime:0}, {type:'controller',channel:0,controllerType:1,value:53,deltaTime:0},
    {type:'pitchBend',channel:0,value:123,deltaTime:0}, {type:'controller',channel:0,controllerType:64,value:127,deltaTime:0},
    {type:'noteOn',channel:0,noteNumber:67,velocity:88,deltaTime:0}, {type:'noteOff',channel:0,noteNumber:67,velocity:43,deltaTime:1920},
    {type:'controller',channel:0,controllerType:64,value:0,deltaTime:0}, {type:'endOfTrack',deltaTime:0},
  ];
  const imported = scorePerformanceView((await importMidiScore(Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:480},tracks:[raw]})), {title:'Source'})).document);
  const group = imported.groups[0]!; if (group.kind !== 'midi') assert.fail();
  const document = scorePerformanceView(score(declared('P1'), part('P1', note('bound','G',4) + '<backup><duration>4</duration></backup>' + unisons.replace('<step>C</step>', `<step>${step}</step>`))));
  document.groups = [group]; document.bindings = [{noteId:'bound',source:{groupId:group.id,sourceId:performanceNotes(group.performance)[0]!.id}}]; document.defaults = [{partId:'P1',groupId:group.id}];
  return snapshotScoreDocument(document);
}
for (const pitch of ['C','G']) test(`XML spills retain raw channel state alongside fixed ${pitch === 'G' ? 'same-pitch' : 'other-pitch'} source lifetimes`, async () => {
  const source = await rawShared(pitch), before = JSON.stringify(source), state = parseMidiPerformance(await exportScoreMidi(source));
  const notes = performanceNotes(state); assert.equal(notes.length,3);
  assert.ok(notes.some(n => n.pitch === 67 && n.channel === 1 && n.velocity === 88 && n.releaseVelocity === 43));
  const controls = (channel: number) => state.tracks.flatMap(t=>t.events.filter(e=>e.kind==='channel' && (e.status&15)===channel && ![0x80,0x90].includes(e.status&0xf0)).map(e=>e.kind==='channel' ? [e.tick/state.ticksPerQuarterNote,e.status&0xf0,e.data] : []));
  const spill = notes.find(n=>n.channel!==1)!; assert.ok(spill);
  assert.deepEqual(controls(spill.channel-1), controls(0));
  for(const track of state.tracks) {
    const programs=new Map<number,number>(),modulation=new Map<number,number>(),pedals=new Map<number,number>();
    for(const event of track.events) if(event.kind==='channel') {
      const channel=event.status&15,kind=event.status&0xf0;
      if(kind===0xc0)programs.set(channel,event.data[0]!);
      if(kind===0xb0 && event.data[0]===1)modulation.set(channel,event.data[1]!);
      if(kind===0xb0 && event.data[0]===64)pedals.set(channel,event.data[1]!);
      if(kind===0x90 && event.data[1]!>0 && event.data[1]===80) assert.deepEqual([programs.get(channel),modulation.get(channel),pedals.get(channel)],[41,53,127]);
    }
  }
  assert.equal(JSON.stringify(source),before);
});

test('explicit XML addresses are reserved before implicit Clip routes', async () => {
  const document = scorePerformanceView(score(declared('P1','<midi-instrument id="I"><midi-channel>1</midi-channel><midi-program>42</midi-program></midi-instrument>')+declared('P2'),part('P1',note('xml','C',1))+part('P2',note('bound','G',1))));
  const group = scorePerformanceView((await importClipScore([{pitch:67,startTime:0,duration:1,velocity:88}],{title:'Clip'})).document).groups[0]!;
  if(group.kind!=='clip')assert.fail();
  document.groups=[group];document.bindings=[{noteId:'bound',source:{groupId:group.id,sourceId:group.sources[0]!.id}}];document.defaults=[{partId:'P2',groupId:group.id}];
  const notes=performanceNotes(parseMidiPerformance(await exportScoreMidi(snapshotScoreDocument(document))));
  assert.deepEqual(notes.map(n=>[n.pitch,n.channel]).sort((a,b)=>a[0]!-b[0]!),[[60,1],[67,2]]);
});

test('declared ports have independent channel capacity', async () => {
  const document=score(Array.from({length:16},(_,i)=>declared('P'+i,`<midi-device port="${i+1}"/>`)).join(''),Array.from({length:16},(_,i)=>part('P'+i,note('n'+i,'C',1))).join(''));
  const state=parseMidiPerformance(await exportScoreMidi(document));
  assert.deepEqual(performanceNotes(state).map(n=>[n.port,n.channel]),Array.from({length:16},(_,i)=>[i,1]));
  assert.equal((await projectXmlPlayback(document,'P0',new Set())).length,1);
});

test('project unisons on compatible explicit routes retain separate note lifetimes', async () => {
  const one = (id:string,duration:number)=>score(declared(id,'<midi-instrument id="I'+id+'"><midi-channel>1</midi-channel><midi-program>1</midi-program></midi-instrument>'),part(id,note('n'+id,'C',duration)));
  const state=parseMidiPerformance(await exportScoreMidi(appendScoreSource(one('A',4),one('B',1))));
  assert.deepEqual(performanceNotes(state).map(n=>n.endTick/state.ticksPerQuarterNote).sort((a,b)=>a-b),[1,4]);
  assert.equal(new Set(performanceNotes(state).map(n=>n.channel)).size,2);
});

test('implicit instruments reserve later explicitly requested channels',async()=>{
  const first=declared('P1','<midi-instrument id="I1"><midi-program>1</midi-program></midi-instrument>');
  const second=declared('P2','<midi-instrument id="I2"><midi-program>42</midi-program></midi-instrument>');
  const document=score(first+second,part('P1',note('a','C',1)+'<sound><midi-instrument id="I1"><midi-channel>2</midi-channel></midi-instrument></sound>'+note('b','D',1))+part('P2',note('c','G',2)));
  for(const source of [document,projectFromLeaf(document)]){
    const result=performanceNotes(parseMidiPerformance(await exportScoreMidi(source)));
    assert.deepEqual(result.map(n=>[n.pitch,n.channel]).sort((a,b)=>a[0]!-b[0]!),[[60,1],[62,2],[67,3]]);
  }
});

test('melodic lane exhaustion and percussion overlaps preserve the destination device',async()=>{
  const chord=(count:number)=>Array.from({length:count},(_,i)=>note('n'+i,'C',1,i+1)+(i+1<count?'<backup><duration>1</duration></backup>':'')).join('');
  const declaration='<midi-device port="3"/><midi-instrument id="I"><midi-channel>1</midi-channel></midi-instrument>';
  const state=parseMidiPerformance(await exportScoreMidi(score(declared('P',declaration),part('P',chord(15)))));
  assert.equal(new Set(performanceNotes(state).map(n=>n.channel)).size,15);
  assert.ok(performanceNotes(state).every(n=>n.port===2 && n.channel!==10));
  await assert.rejects(exportScoreMidi(score(declared('P',declaration),part('P',chord(16)))),/exhausted MIDI channels/);
  const percussion=score(declared('P',declaration.replace('<midi-channel>1</midi-channel>','<midi-channel>10</midi-channel>')),part('P',chord(2)));
  await assert.rejects(exportScoreMidi(percussion),/percussion.*independent MIDI device routes/);
});

test('project unison lanes stay on the final base port and respect its remaining capacity',async()=>{
  const source=score(declared('P','<midi-instrument id="I"><midi-channel>1</midi-channel></midi-instrument>'),part('P',unisons));
  const channels=Array.from({length:16},(_,i)=>i+1).filter(channel=>channel!==1 && channel!==10);
  const occupied=(count:number)=>score(channels.slice(0,count).map(channel=>declared('Q'+channel,`<midi-instrument id="I${channel}"><midi-channel>${channel}</midi-channel></midi-instrument>`)).join(''),channels.slice(0,count).map(channel=>part('Q'+channel,note('other'+channel,'G',1))).join(''));
  const full=appendScoreSource(source,occupied(14)),before=JSON.stringify(full);
  await assert.rejects(exportScoreMidi(full),/exhausted MIDI channels/);
  assert.equal(JSON.stringify(full),before);
  const available=parseMidiPerformance(await exportScoreMidi(appendScoreSource(source,occupied(13))));
  assert.deepEqual(performanceNotes(available).filter(n=>n.pitch===60).map(n=>[n.port,n.channel,n.startTick/available.ticksPerQuarterNote,n.endTick/available.ticksPerQuarterNote]).sort((a,b)=>a[2]!-b[2]!),[[0,1,0,4],[0,16,1,2]]);
});

test('adjacent same-pitch notes reuse the requested channel at their shared endpoint',async()=>{
  const document=score(declared('P','<midi-instrument id="I"><midi-channel>4</midi-channel></midi-instrument>'),part('P',note('a','C',1)+note('b','C',1)));
  const state=parseMidiPerformance(await exportScoreMidi(document));
  assert.deepEqual(performanceNotes(state).map(n=>[n.channel,n.startTick/state.ticksPerQuarterNote,n.endTick/state.ticksPerQuarterNote]),[[4,0,1],[4,1,2]]);
});
