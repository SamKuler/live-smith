import Fraction from 'fraction.js';
import { writeMidi, type MidiEvent } from 'midi-file';
import { importScoreDocument } from '../../../../src/score/document.js';
import { indexMusicXml } from '../../../../src/score/index.js';
import { parseMusicXml } from '../../../../src/score/xml.js';
import { measureTimeline } from '../../../../src/score/measure-timeline.js';
import { parseMidiPerformance, performanceNotes } from '../../../../src/score/midi-performance.js';
import { endpointResiduals } from '../../../../src/score/midi-endpoints.js';
import { clipEndpointResiduals } from '../../../../src/score/clip-validation.js';
import { snapshotScoreDocument } from '../../../../src/score/snapshot.js';
import type { ScoreDocument } from '../../../../src/score/types.js';

export function backedScore(xml:string,kind:'clip'|'midi'):ScoreDocument {
  const original=importScoreDocument(xml),index=indexMusicXml(parseMusicXml(original.xml)),clock=measureTimeline(index);
  const notes=[...index.notes.values()].filter(note=>note.view.kind==='pitched').map(note=>{
    const measure=clock.measureMap.get(JSON.stringify([note.view.partId,note.view.measureIndex]))!;
    const start=clock.at(measure,new Fraction(note.view.at));
    return {note,start:start.add('1/100'),end:start.add(note.view.duration).add('1/50')};
  });
  const document = original;
  if(kind==='clip') {
    const sources=notes.map(({note,start,end},i)=>({id:`source-${i}`,pitch:note.view.midiPitch!,startTime:start.valueOf(),duration:end.sub(start).valueOf(),velocity:87,releaseVelocity:43,probability:0.8,muted:false}));
    const bindings=notes.map(({note},i)=>({noteId:note.view.id,sourceId:sources[i]!.id}));
    document.groups.push({id:'source',kind:'clip',routing:'part',sources,sourceOrigin:'0',endpointResiduals:clipEndpointResiduals(sources,'0',bindings,index)});
    document.bindings=bindings.map(binding=>({noteId:binding.noteId,source:{groupId:'source',sourceId:binding.sourceId}}));
  }else {
    const tracks=index.view.parts.map((part,channel)=>{
      const events:{tick:number;event:MidiEvent}[]=notes.filter(value=>value.note.view.partId===part.id).flatMap(({note,start,end})=>[
        {tick:Number(start.mul(100)),event:{type:'noteOn' as const,deltaTime:0,channel,noteNumber:note.view.midiPitch!,velocity:87}},
        {tick:Number(end.mul(100)),event:{type:'noteOff' as const,deltaTime:0,channel,noteNumber:note.view.midiPitch!,velocity:43}},
      ]);
      events.push({tick:300,event:{type:'controller',deltaTime:0,channel,controllerType:64,value:127}});
      events.sort((a,b)=>a.tick-b.tick);let tick=0;
      return [...events.map(value=>{const deltaTime=value.tick-tick;tick=value.tick;return {...value.event,deltaTime};}),{type:'endOfTrack' as const,deltaTime:0}];
    });
    const performance=parseMidiPerformance(Uint8Array.from(writeMidi({header:{format:1,numTracks:tracks.length,ticksPerBeat:100},tracks})));
    const sources=performanceNotes(performance),bindings=notes.map(({note,start})=>({noteId:note.view.id,sourceId:sources.find(value=>value.startTick===Number(start.mul(100))&&value.pitch===note.view.midiPitch)!.id}));
    const parts=index.view.parts.map((part,i)=>({partId:part.id,trackId:performance.tracks[i]!.id,channel:i+1}));
    document.groups.push({id:'source',kind:'midi',performance,parts,endpointResiduals:endpointResiduals(performance,bindings,index)});
    document.bindings=bindings.map(binding=>({noteId:binding.noteId,source:{groupId:'source',sourceId:binding.sourceId}}));
  }
  return snapshotScoreDocument(document);
}
