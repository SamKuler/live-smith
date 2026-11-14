import { scorePerformanceView } from '../../src/score/performance-groups.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMidi, writeMidi } from 'midi-file';
import { importClipScore } from '../../src/score/clip-source.js';
import { importMidiScore } from '../../src/score/midi.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import type { ScoreDocument, ScoreEdit } from '../../src/score/types.js';

function annotationBatch(document:ScoreDocument):ScoreEdit[]{
  const note=inspectScoreDocument(document).notes.find(value=>value.kind==='pitched')!;
  const position={partId:note.partId,measureIndex:note.measureIndex,offset:'1/3',staff:note.staff,voice:note.voice};
  return [{type:'set-lyric',noteId:note.id,verse:'1',text:'歌'},{type:'set-articulation',noteId:note.id,articulation:'tenuto',enabled:true},
    {type:'insert-annotation',annotation:{kind:'words',position,placement:'above',text:'dolce'}},
    {type:'insert-annotation',annotation:{kind:'tempo',position,placement:'above',beat:{value:'quarter',dots:0},perMinute:'72'}},
    {type:'insert-annotation',annotation:{kind:'dynamics',position,placement:'below',marks:[{symbol:'pp'}]}},
    {type:'insert-annotation',annotation:{kind:'wedge',start:{...position,offset:'0'},end:{...position,offset:'1'},shape:'crescendo',placement:'below',niente:false}}];
}
test('annotation batches preserve complete MIDI event backing and Clip properties through undo, redo and reopen', async()=>{
  const bytes=Uint8Array.from(writeMidi({header:{format:0,ticksPerBeat:100,numTracks:1},tracks:[[
    {type:'setTempo',meta:true,deltaTime:0,microsecondsPerBeat:600000},{type:'sysEx',deltaTime:0,data:[1,2,3]},
    {type:'noteOn',deltaTime:7,channel:0,noteNumber:60,velocity:91},{type:'noteOn',deltaTime:13,channel:0,noteNumber:60,velocity:70},
    {type:'noteOff',deltaTime:93,channel:0,noteNumber:60,velocity:25},{type:'noteOff',deltaTime:11,channel:0,noteNumber:60,velocity:37},{type:'endOfTrack',meta:true,deltaTime:276}]]}));
  const midi=(await importMidiScore(bytes,{title:'MIDI',grid:'1/16'})).document;
  const clip=(await importClipScore([{pitch:60,startTime:0.031,duration:1.097,velocity:89,releaseVelocity:31,probability:.37,muted:false,velocityDeviation:13,selected:true}],{title:'Clip',sourceEndBeat:4,grid:'1/16'})).document;
  for(const initial of [midi,clip]){
    const originalMidi=await exportScoreMidi(initial),editor=await createScoreEditor(initial),result=(await editor.apply(annotationBatch(initial),0)).document;
    assert.deepEqual(scorePerformanceView(result).groups, scorePerformanceView(initial).groups);
    if (initial.midi) await assert.rejects(exportScoreMidi(result), /conflicting effective tempo or meter/u);
    else {
      const rendered = parseMidi(await exportScoreMidi(result));
      assert.ok(rendered.tracks.flat().some(event => event.type === 'setTempo' && event.microsecondsPerBeat === 833333));
      assert.notDeepEqual(await exportScoreMidi(result), originalMidi);
    }
    assert.deepEqual((await createScoreEditor(result)).snapshot(),result);
    assert.equal((await editor.undo(result.revision)).xml,initial.xml);assert.equal((await editor.redo(editor.snapshot().revision)).xml,result.xml);
    const note=inspectScoreDocument(result).notes.find(value=>value.kind==='pitched')!;
    const mixed=(await editor.apply([{type:'set-pitch',noteId:note.id,pitch:{step:'D',octave:4}},{type:'set-lyric',noteId:note.id,verse:'2',text:'new'}],editor.snapshot().revision)).document;
    assert.notDeepEqual(scorePerformanceView(mixed).groups, scorePerformanceView(initial).groups);
  }
});

test('new numeric tempo projects at its rational position while explicit sound tempo keeps priority',async()=>{
  const initial=createScoreDocument({title:'Tempo',parts:[{id:'P1',name:'Piano',clef:'treble'}],measures:1,meter:{beats:4,beatType:4}}),editor=await createScoreEditor(initial);
  const result=await editor.apply([{type:'insert-annotation',annotation:{kind:'tempo',position:{partId:'P1',measureIndex:0,offset:'1/3',staff:null,voice:null},placement:'above',beat:{value:'quarter',dots:0},perMinute:'60'}}],0);
  const midi=parseMidi(await exportScoreMidi(result.document));let tick=0;const tempos:number[]=[];
  for(const event of midi.tracks[0]!){tick+=event.deltaTime;if(event.type==='setTempo'&&event.microsecondsPerBeat===1000000)tempos.push(tick/midi.header.ticksPerBeat!);}
  assert.deepEqual(tempos,[1/3]);
});

test('tempo movement retains listening time and numeric editing retains explicit sound tempo',async()=>{
  const base=createScoreDocument({title:'Tempo',parts:[{id:'P1',name:'Piano',clef:'treble'}],measures:1,meter:{beats:4,beatType:4}});
  const direction='<direction id="d"><direction-type><metronome id="t"><beat-unit>quarter</beat-unit><per-minute>60</per-minute></metronome></direction-type><offset sound="yes">1</offset><listening><sync type="tempo"/><offset>2</offset></listening></direction>';
  const source=importScoreDocument(base.xml.replace('</attributes>','</attributes>'+direction)),editor=await createScoreEditor(source),before=inspectScoreDocument(source).directions[0]!.listening;
  const moved=(await editor.apply([{type:'update-direction',directionId:'d',position:{partId:'P1',measureIndex:0,offset:'1/3',staff:null,voice:null}}],0)).document;
  assert.deepEqual(inspectScoreDocument(moved).directions[0]!.listening,before);
  const decoded=parseMidi(await exportScoreMidi(moved));let tick=0;const times:number[]=[];for(const event of decoded.tracks[0]!){tick+=event.deltaTime;if(event.type==='setTempo'&&event.microsecondsPerBeat===1000000)times.push(tick/decoded.header.ticksPerBeat!);}assert.deepEqual(times,[1/3]);
  const sounded=importScoreDocument(source.xml.replace('<listening>','<sound tempo="90"/><listening>')),soundEditor=await createScoreEditor(sounded);
  const updated=(await soundEditor.apply([{type:'update-annotation',annotationId:'t',change:{kind:'tempo',perMinute:'120'}}],0)).document;
  assert.deepEqual(inspectScoreDocument(updated).directions[0]!.sound,inspectScoreDocument(sounded).directions[0]!.sound);
  const events=parseMidi(await exportScoreMidi(updated)).tracks.flat().filter(event=>event.type==='setTempo');assert.ok(events.some(event=>event.type==='setTempo'&&event.microsecondsPerBeat===666667));assert.deepEqual(parseMidi(await exportScoreMidi(updated)),parseMidi(await exportScoreMidi(sounded)));
});
