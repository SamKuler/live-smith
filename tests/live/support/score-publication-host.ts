import { MidiClip, MidiTrack, TakeLane, type NoteDescription } from '@ableton-extensions/sdk';
import { scoreClipFixture } from './score-clip.test-harness.js';

export function scorePublicationHost() {
  const host=scoreClipFixture(); host.songData.tracks.length=0;
  const writes = {create:0,name:0,notes:0};
  let rejectNotes = false, markerExtension=0, next=100n, failNotes=false, loseClip=false,moveCreated=false,failOutput:number|undefined;
  const created:{track:MidiTrack<'1.0.0'>; clip:MidiClip<'1.0.0'>|undefined; notes:NoteDescription[]}[]=[];
  Object.defineProperties(host.song, {tempo:{configurable:true,writable:true,value:120},scenes:{value:[]},cuePoints:{value:[]},mainTrack:{value:undefined},returnTracks:{value:[]},gridQuantization:{value:6},gridIsTriplet:{value:false},scaleMode:{value:false},rootNote:{value:0},scaleName:{value:'Major'},scaleIntervals:{value:[0,2,4,5,7,9,11]},
    createMidiTrack:{value:async()=>{
      const trackData={handle:{id:next++},parent:host.song,name:'MIDI',devices:[],mute:false,solo:false,mutedViaSolo:false,arm:false,groupTrack:null,arrangementClips:[] as MidiClip<'1.0.0'>[],clipSlots:[],takeLanes:[]};
      const track=host.object(MidiTrack.prototype,trackData);
      const row = {track, get clip() { return trackData.arrangementClips[0]; }, get notes() { return this.clip?.notes ?? []; }};
      Object.defineProperty(track,'name',{get:()=>trackData.name,set:value=>{trackData.name=value;}});
      Object.defineProperty(track,'createMidiClip',{value:async(startTime:number,duration:number)=>{
        writes.create++;
        const data={handle:{id:next++},parent:track,name:'Clip',startTime:startTime+(moveCreated?4:0),endTime:startTime+duration,duration:(startTime+duration)-startTime,startMarker:0,endMarker:duration+markerExtension,loopStart:0,loopEnd:duration,looping:false};
        const clip=host.object(MidiClip.prototype,data);
        trackData.arrangementClips.push(clip);
        let storedNotes: NoteDescription[] = [];
        Object.defineProperties(clip,{name:{get:()=>data.name,set:value=>{writes.name++;data.name=value;}},notes:{get:()=>storedNotes,set:(notes:NoteDescription[])=>{
          writes.notes++; if (rejectNotes) throw Error('notes rejected');
          storedNotes=[...new Map(notes.map(note=>[JSON.stringify([note.pitch,note.startTime]),note])).values()];
          if(failNotes||failOutput===created.indexOf(row))throw new Error('lost write acknowledgement');
        }}});
        if(loseClip)throw new Error('lost create handle');return clip;
      }});
      created.push(row);host.songData.tracks.push(track);return track;
    }}});
  Object.assign(host.context,{withinTransaction:(work:()=>void)=>work()});
  return { ...host, created, writes, rejectNotes(value: boolean) {rejectNotes = value;}, extendMarkers(beats:number){markerExtension=beats;},failNotes(value:boolean){failNotes=value;},failOutput(value:number|undefined){failOutput=value;},loseClip(value:boolean){loseClip=value;},moveCreated(value:boolean){moveCreated=value;} };
}

export async function takeLanePublicationHost() {
  const host = scorePublicationHost();
  const track = await host.song.createMidiTrack(); track.name = 'Lead';
  let next = 2000n;
  const failures = {loseReturn: false, unreadable: false, failName: false, rejectNotes: false, loseNotes: false,
    beforeReturn: undefined as undefined | ((clip: MidiClip<'1.0.0'>) => void | Promise<void>), afterNotes: undefined as undefined | (() => void)};
  const created: {clip: MidiClip<'1.0.0'>; data: {
    parent: TakeLane<'1.0.0'>; name: string; notes: NoteDescription[]; startTime: number; endTime: number; duration: number;
    startMarker: number; endMarker: number; loopStart: number; loopEnd: number; looping: boolean;
  }}[] = [];
  function addLane(parent = track, name = 'Alternate') {
    const data = {handle: {id: next++}, parent, name, clips: [] as MidiClip<'1.0.0'>[]};
    const lane = host.object(TakeLane.prototype, data);
    parent.takeLanes.push(lane);
    Object.defineProperty(lane, 'createMidiClip', {value: async (start: number, duration: number) => {
      host.writes.create++;
      const value = {handle: {id: next++}, parent: lane, name: 'Clip', notes: [] as NoteDescription[],
        startTime: start, endTime: start + duration, duration: start + duration - start,
        startMarker: 0, endMarker: duration, loopStart: 0, loopEnd: duration, looping: false};
      const clip = host.object(MidiClip.prototype, value);
      Object.defineProperties(clip, {
        name: {get: () => value.name, set: (name: string) => {host.writes.name++; if (failures.failName) throw Error('name rejected'); value.name = name;}},
        notes: {get: () => {if (failures.unreadable) throw Error('read unavailable'); return value.notes;}, set: (notes: NoteDescription[]) => {
          host.writes.notes++; if (failures.rejectNotes) throw Error('notes rejected'); value.notes = [...notes];
          failures.afterNotes?.(); if (failures.loseNotes) throw Error('notes acknowledgement lost');
        }},
      });
      data.clips.push(clip); created.push({clip, data: value});
      await failures.beforeReturn?.(clip);
      if (failures.loseReturn) throw Error('create acknowledgement lost');
      return clip;
    }});
    return {lane, data};
  }
  const selected = addLane(), other = addLane();
  return {...host, selectedTrack: track, selected, other, addLane, laneClips: created, failures};
}

export const playedNote = (id: string, octave = 3) => `<note id="${id}"><pitch><step>C</step><octave>${octave}</octave></pitch><duration>1</duration><type>quarter</type></note>`;
export const score = (second: string, name = '  Bass  ') => `<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part><score-part id="P2"><part-name>${name}</part-name></score-part></part-list><part id="P1"><measure><attributes><divisions>1</divisions></attributes>${playedNote('other',4)}</measure></part><part id="P2"><measure><attributes><divisions>1</divisions></attributes>${second}</measure></part></score-partwise>`;

export function noteLimitScore(count: 4096 | 4097) {
  const phrase=Array.from({length:64},(_,i)=>playedNote('phrase-'+i)).join('');
  let xml=score('<barline location="left"><repeat direction="forward"/></barline>'+phrase+'<barline location="right"><repeat direction="backward" times="64"/></barline>');
  const tail=count===4097?playedNote('tail'):'<note><rest/><duration>1</duration><type>quarter</type></note>';
  xml=xml.replace('</measure></part></score-partwise>','</measure><measure number="2">'+tail+'</measure></part></score-partwise>');
  return xml;
}
