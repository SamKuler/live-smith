import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import { uiMessage } from '../i18n/ui-message.js';
import type { indexMusicXml, IndexedScoreNote } from './index.js';
import { measureKey, measureTimeline } from './measure-timeline.js';
import { partLabelMessage, printedBeat } from './position-label.js';
import { beamGroups } from './rhythm-beams.js';
import { markedTuplets, inferredTupletRuns } from './rhythm-tuplets.js';
import { lyricLane, lyricVerse } from './lyric-relations.js';
import { spansIn } from './note-span-relations.js';
import { indexPlaybackTies, possibleSoundTieGroups, writtenTieBoundaries } from './ties.js';
import { sourceTieContexts } from './note-playback-controls.js';
import { playbackNoteContext } from './playback-note.js';
import { writtenNoteBeat } from './section-note-beats.js';
import { applyGraceTiming } from './midi-export-grace.js';
import { playbackItinerary } from './playback-traversal.js';
import { playbackNoteOccurrences, playbackRuns } from './playback-clock.js';
import { playbackSound } from './playback-control-specs.js';
import { playbackFine } from './playback-fine.js';
import { voiceDirectionContext } from './voice-exchange-directions.js';
import type { ScoreDeclarationPosition } from './declaration-types.js';
import { ScoreError, type SoundTieSource } from './types.js';
import { child, childElements } from './xml.js';

type Index = ReturnType<typeof indexMusicXml>;
type Direction = Index['annotations']['directions'][number];
interface Relation { kind:string; value:string; notes:IndexedScoreNote[]; direction?:Direction; positions?:ScoreDeclarationPosition[] }

export function voiceBoundaryError(index:Index, kind:string, notes:readonly IndexedScoreNote[], direction?:Direction, positions:readonly ScoreDeclarationPosition[]=[], pointEndpoints=false):never {
  const clock=measureTimeline(index), locations:ScoreDeclarationPosition[]=[...positions];
  for(const note of notes) {
    const v=note.view, measure=clock.measureMap.get(measureKey(v.partId,v.measureIndex))!, offset=new Fraction(v.at).sub(measure.start);
    locations.push({partId:v.partId,measureIndex:v.measureIndex,staff:v.staff,offset:offset.toFraction()},
      {partId:v.partId,measureIndex:v.measureIndex,staff:v.staff,offset:offset.add(v.duration).toFraction()});
  }
  if(direction)locations.push(direction.view.position);
  const at=(p:ScoreDeclarationPosition)=>clock.start(clock.measureMap.get(measureKey(p.partId,p.measureIndex))!).add(p.offset);
  locations.sort((a,b)=>at(a).compare(at(b)));
  const first=locations[0]!,last=locations.at(-1)!,staves=[...new Set(locations.flatMap(p=>p.staff===null?[]:[p.staff]))];
  const terminalPoint=[...(pointEndpoints?positions:[]),...(direction?[direction.view.position]:[])].find(p=>at(p).compare(clock.scoreEnd)>=0);
  if(terminalPoint)throw new ScoreError('invalid-edit',uiMessage('The {relation} endpoint in {part}, staff {staff}, at {position} is the final written position. Add a following measure, then choose an end after this endpoint and preview again.',{
    relation:uiMessage(kind),part:partLabelMessage(index.view.parts,terminalPoint.partId),staff:terminalPoint.staff??uiMessage('All staves'),position:printedBeat(index,terminalPoint),
  }));
  throw new ScoreError('invalid-edit',uiMessage('Include the complete {relation} in {part}, staff {staff}, from {start} through {end}, then preview the passage again.',{
    relation:direction?uiMessage('voice direction at {position}',{position:printedBeat(index,direction.view.position)}):uiMessage(kind),part:partLabelMessage(index.view.parts,first.partId),
    staff:staves.length?staves.join(', '):uiMessage('All staves'),start:printedBeat(index,first),end:printedBeat(index,last),
  }));
}

/** Compare both label assignments on the same run when voices can separate or join a tie. */
export function verifyVoiceSoundTies(index: Index, clock: ReturnType<typeof measureTimeline>, assignments: ReadonlyMap<string, string>, sourceOf: (note:IndexedScoreNote)=>SoundTieSource|undefined) {
  const tied = (n:IndexedScoreNote) => !n.alternate && !n.view.cue && child(n.element,'tie');
  const voiceOf = (n: IndexedScoreNote) => assignments.get(n.view.id) ?? n.view.voice;
  const selected = [...assignments.keys()].map(id => index.notes.get(id)!)
    .filter(n => tied(n) && voiceOf(n) !== n.view.voice && sourceOf(n) !== 'recorded');
  if (!selected.length) return;
  const parts = new Set(selected.map(n => n.view.partId));
  const voices = new Set(selected.flatMap(n => [n.view.voice, voiceOf(n)]));
  const lanes = new Map<string, {inheritedChannel:number|undefined; notes:IndexedScoreNote[]}>();
  for (const note of index.notes.values()) {
    if (!parts.has(note.view.partId) || !voices.has(note.view.voice) || !tied(note)) continue;
    const inheritedChannel = sourceOf(note);
    if (inheritedChannel === 'recorded') continue;
    const key = JSON.stringify([note.view.partId, inheritedChannel]);
    const lane = lanes.get(key) ?? {inheritedChannel, notes:[]};
    lane.notes.push(note); lanes.set(key, lane);
  }
  let path: ReturnType<typeof playbackItinerary> | undefined;
  for (const {notes,inheritedChannel} of lanes.values()) {
    const families = possibleSoundTieGroups(notes, note => writtenNoteBeat(clock, note));
    const members:IndexedScoreNote[]=[];
    for (const family of new Set(families.values())) {
      if (family.length < 2) continue;
      // A one-to-one renaming leaves every potential pair in the same relation.
      const forward = new Map<string, string>(), reverse = new Map<string, string>();
      for (const n of family) {
        const from = n.view.voice, to = voiceOf(n);
        if (forward.has(from) && forward.get(from) !== to || reverse.has(to) && reverse.get(to) !== from) {
          members.push(...family);
          break;
        }
        forward.set(from, to);
        reverse.set(to, from);
      }
    }
    if (!members.length) continue;
    path ??= playbackItinerary(clock);
    const {pointByNote, visits} = sourceTieContexts(index, clock, path, members, inheritedChannel);
    for (const {states, applies} of visits) {
      const events = members.map(note => {
        const {start,end} = pointByNote.get(note)!;
        return {...playbackNoteContext(note, states.get(note.view.id)!), start, end};
      });
      const before = indexPlaybackTies(events, applies), after = indexPlaybackTies(events, applies, voiceOf);
      for (const family of new Set(before.groups.values())) {
        const first = family[0]!.view.id, next = after.groups.get(first)!;
        if (family.length !== next.length || next.some(n => before.groups.get(n.view.id) !== family) ||
            before.uncertain.has(first) !== after.uncertain.has(first))
          voiceBoundaryError(index, 'tie', [...new Set([...family, ...next])]);
      }
    }
  }
}

function performedTiming(index:Index, parts:ReadonlySet<string>, failed?: (kind:'Fine timing'|'grace timing')=>never) {
  const clock=measureTimeline(index),path=playbackItinerary(clock),runs=playbackRuns(path);
  let fine:ReturnType<typeof playbackFine>;
  try {fine=playbackFine(index,clock,path,runs.at(-1),parts);}
  catch(reason){if(!(reason instanceof ScoreError)||!failed)throw reason;failed('Fine timing');}
  const notes=[...index.notes.values()].filter(n=>!n.alternate && (!n.view.grace || !n.view.cue));
  const visits=playbackNoteOccurrences(index,clock,path,notes,parts), keys=new Map(visits.map(v=>[v,JSON.stringify([v.source.view.id,v.ordinal,v.pass])]));
  for(const visit of visits)if(visit.runIndex===runs.length-1)visit.end=fine?.ends.get(visit.source.view.id)??visit.end;
  const grace=new Map<string,{value:string;notes:IndexedScoreNote[]}>(),problems=new Map<string,{value:string;notes:IndexedScoreNote[]}>();
  let terminal:Fraction,omitted:ReadonlySet<import('./midi-export-grace.js').GraceTimingNote>=new Set();
  try {
    const result=applyGraceTiming(visits,undefined,undefined,new Set(),relation=>{
      const keyOf=(n:typeof relation.group[number])=>keys.get(n as typeof visits[number])!;
      const ids=(values:typeof relation.group)=>values.map(keyOf).sort();
      const key=JSON.stringify(ids(relation.group)),members=[...new Set([...relation.group,...relation.previous,...relation.following].map(n=>n.source))];
      if('diagnostic'in relation)problems.set(key,{value:JSON.stringify([ids(relation.previous),ids(relation.following),relation.diagnostic.code,relation.diagnostic.message]),notes:members});
      else grace.set(key,{value:JSON.stringify([ids(relation.previous),ids(relation.following),relation.previousTime.toFraction(),relation.followingTime.toFraction()]),notes:members});
    });
    omitted=result.omitted;
    terminal=result.mapTime(fine?.terminal??path.terminal.cursor,true);
  }catch(reason){if(!(reason instanceof ScoreError)||!failed)throw reason;failed('grace timing');}
  return {grace,problems, terminal:terminal!.toFraction(), fine:JSON.stringify(fine&&[...fine.ends].map(([id,end])=>[id,end.toFraction()]).sort()),
    fineNotes:[...(fine?.ends.keys()??[])].map(id=>index.notes.get(id)!),
    notes:new Map(visits.filter(v=>!omitted.has(v)&&v.source.view.kind!=='rest'&&!v.source.view.cue).map(v=>[keys.get(v)!,{value:JSON.stringify([v.start.toFraction(),v.end.toFraction()]),note:v.source}]))};
}

/** Only deliberately regrouped chords may change their membership. */
export function captureVoiceRelations(original:Index, originalDirections:ReturnType<typeof voiceDirectionContext>, parts:ReadonlySet<string>, regrouped?:ReadonlySet<string>) {
  const identities=new Map<Element,number>();
  const id=(element:Element)=>{let value=identities.get(element);if(value===undefined){value=identities.size;identities.set(element,value);}return value;};
  const ordered=(notes:readonly IndexedScoreNote[])=>notes.map(n=>n.view.id).sort();
  function relations(index:Index,directions=voiceDirectionContext(index, originalDirections.padding)) {
    const entries=new Map<string,Relation>(), notes=[...index.notes.values()];
    const add=(kind:string,owners:readonly (Element|string)[],members:readonly IndexedScoreNote[],detail:unknown=[],direction?:Direction,positions?:ScoreDeclarationPosition[])=>{
      const value=JSON.stringify([ordered(members),detail]);
      for(const owner of owners)entries.set(JSON.stringify([kind,typeof owner==='string'?owner:id(owner)]),{kind,value,notes:[...members],...(direction?{direction}:{}),...(positions?{positions}:{})});
    };
    for(const boundary of writtenTieBoundaries(notes)) {
      const members=[...boundary.starts,...boundary.stops];
      add('tie',[...boundary.starts.map(n=>n.view.id+':start'),...boundary.stops.map(n=>n.view.id+':stop')],members,[ordered(boundary.starts),ordered(boundary.stops)]);
    }
    for(const group of beamGroups(notes))add('beam',group.members.flatMap(n=>childElements(n.element,'beam').filter(mark=>Number(mark.getAttribute('number')??1)===group.number)),group.members);
    const tuplets=markedTuplets(notes), marked=new Set([...tuplets.values()].flatMap(g=>g.notes.map(n=>n.view.id)));
    for(const group of tuplets.values())add('tuplet',[group.start],group.notes,[group.stop?id(group.stop):null,group.view.parentId??null,group.ambiguous??false]);
    const infer=inferredTupletRuns(notes), inferred=new Set<string>();
    for(const note of notes)if(!marked.has(note.view.id) && !inferred.has(note.view.id) && child(note.element,'time-modification')) {
      const run=infer(note,n=>!marked.has(n.view.id));
      if(run) {run.group.forEach(n=>inferred.add(n.view.id));add('tuplet',run.group.map(n=>n.element),run.group,[run.complete,run.ambiguous]);}
    }
    const spans=spansIn(index);
    for(const span of spans.spans) {
      const endpoints=span.endpoints.map(e=>e.note), first=endpoints[0]!, last=endpoints.at(-1)!;
      const staves=new Set(endpoints.map(n=>n.view.staff));
      const members=span.kind==='extend'?notes.filter(n=>n.view.partId===first.view.partId && n.view.voice===first.view.voice && staves.has(n.view.staff) &&
        new Fraction(n.view.at).compare(first.view.at)>=0 && new Fraction(n.view.at).compare(last.view.at)<=0):endpoints;
      add(span.kind,span.endpoints.map(e=>e.element),members,span.endpoints.map(e=>id(e.element)));
    }
    const lyricStreams=new Map<string,{note:IndexedScoreNote;element:Element;syllable:number;value:string|null}[]>();
    for(const annotation of index.annotations.annotations) {
      const view=annotation.view;
      if(view.kind==='figured-bass') add(view.kind,[annotation.element],[annotation.note!]);
      if(view.kind==='grace') {
        // Cue-sized and alternate grace notes still have a written owner even when silent.
        const members=[index.notes.get(view.graceNoteId)!];
        if(view.noteId)members.push(index.notes.get(view.noteId)!);
        add('grace principal',[annotation.element],members);
      }
      if(view.kind!=='lyric'||!annotation.note)continue;
      const note=annotation.note,key=JSON.stringify([lyricLane(note),lyricVerse(annotation.element)]),stream=lyricStreams.get(key)??[];
      for(const syllable of view.syllabics)if(view.runs.some(run=>run.syllableIndex===syllable.syllableIndex))
        stream.push({note,element:annotation.element,syllable:syllable.syllableIndex,value:syllable.value});
      lyricStreams.set(key,stream);
    }
    for(const stream of lyricStreams.values()) {
      stream.sort((a,b)=>new Fraction(a.note.view.at).compare(b.note.view.at));
      for(const [i,entry] of stream.entries())if(entry.value==='begin'||entry.value==='middle') {
        const next=stream[i+1];add('lyric word',[String(id(entry.element))+':'+entry.syllable],next?[entry.note,next.note]:[entry.note],next?[id(next.element),next.syllable]:null);
      }
    }
    for(const endpoint of spans.unresolved)add(endpoint.element.localName!,[endpoint.element],[endpoint.note],'unresolved');
    const cohorts=new Map<string,IndexedScoreNote[]>();
    for(const note of notes) {const group=cohorts.get(note.chordLeaderId)??[];group.push(note);cohorts.set(note.chordLeaderId,group);}
    for(const group of cohorts.values())if(group.length>1 && !group.every(n=>regrouped?.has(n.view.id))) {
      const leader=group[0]!;
      add('chord',group.map(n=>n.element),group,group.map(n=>[n.view.id,n.view.voice===leader.view.voice]));
    }
    const endpoints=new Map(index.annotations.endpoints.map(entry=>[entry.view.id,entry]));
    for(const annotation of index.annotations.annotations) {
      const view=annotation.view;if(!('startEndpointId'in view))continue;
      const members=[view.startEndpointId,...view.continueEndpointIds,view.endEndpointId].map(key=>endpoints.get(key)!);
      if(!members.some(e=>e.direction))continue;
      add(view.kind,members.map(e=>e.element),members.flatMap(e=>e.note?[e.note]:[]),members.map(e=>e.view.id),undefined,members.map(e=>e.view.position));
    }
    for(const endpoint of index.annotations.endpoints)if(endpoint.direction && endpoint.view.kind==='endpoint' && !endpoint.view.spanId)
      add(endpoint.view.spanKind,[endpoint.element],[],['unresolved'],undefined,[endpoint.view.position]);
    for(const direction of index.annotations.directions) {
      const p=direction.view.position;if(p.voice===null)continue;
      const persistent=directions.kinds.get(direction)!;
      // A staff-specific direction may travel with its owners but must keep exactly the same anchors.
      const scope = [p.partId, p.staff !== null];
      if(directions.points.has(direction))
        add('voice direction',[direction.element],directions.anchors.get(direction)??[],scope,direction);
      for(const family of persistent.keys())
        add('voice direction',[String(id(direction.element))+':'+family],directions.contexts.get(direction)?.get(family)??[],scope,direction);
    }
    return entries;
  }
  const before=relations(original,originalDirections);
  const hasTiming=[...original.notes.values()].some(n=>n.view.grace&&!n.view.cue) || original.measures.some(measure=>measure.entries.some(({node})=>
    node.nodeType===1 && node.namespaceURI===measure.element.namespaceURI && playbackSound(node as Element)?.hasAttribute('fine')));
  const timing=hasTiming?performedTiming(original,parts):undefined;
  return (candidate:Index,changedNotes:ReadonlySet<string>)=>{
    const after=relations(candidate);
    for(const key of new Set([...before.keys(),...after.keys()])) {
      const old=before.get(key), next=after.get(key);
      if(old?.value===next?.value)continue;
      const members=[...new Map([...(old?.notes??[]),...(next?.notes??[])].map(n=>[n.view.id,n])).values()];
      if(members.length || old?.positions?.length || next?.positions?.length)voiceBoundaryError(original,old?.kind??next!.kind,members,old?.direction??next?.direction,[...(old?.positions??[]),...(next?.positions??[])],true);
      throw new ScoreError('invalid-edit','Include the complete voice direction and its following note in the passage.');
    }
    if(timing) {
      const graceNotes=[...new Set([...timing.grace.values(),...timing.problems.values()].flatMap(g=>g.notes))];
      const after=performedTiming(candidate,parts,kind=>voiceBoundaryError(original,kind,kind==='Fine timing'?timing.fineNotes:graceNotes));
      for(const key of new Set([...timing.problems.keys(),...after.problems.keys()])) {
        const a=timing.problems.get(key),b=after.problems.get(key),members=[...new Set([...(a?.notes??[]),...(b?.notes??[])])];
        // An unchanged local export limitation can remain only outside the actual edit and its dependencies.
        if(a?.value!==b?.value || members.some(note=>changedNotes.has(note.view.id)))voiceBoundaryError(original,'grace timing',members);
      }
      for(const key of new Set([...timing.grace.keys(),...after.grace.keys()])) {
        const a=timing.grace.get(key),b=after.grace.get(key);
        if(a?.value!==b?.value)voiceBoundaryError(original,'grace timing',[...new Set([...(a?.notes??[]),...(b?.notes??[])])]);
      }
      if(timing.fine!==after.fine || timing.terminal!==after.terminal)
        voiceBoundaryError(original,timing.fineNotes.length?'Fine timing':'grace timing',timing.fineNotes.length?timing.fineNotes:graceNotes);
      for(const [key,value]of timing.notes)if(value.value!==after.notes.get(key)?.value)
        voiceBoundaryError(original,'grace timing',[value.note,...graceNotes]);
    }
  };
}
