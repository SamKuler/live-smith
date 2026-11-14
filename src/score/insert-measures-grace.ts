import Fraction from 'fraction.js';
import type { Document, Element, Node } from '@xmldom/xmldom';
import { MAX_STANDARD_MIDI_EVENTS } from '../attachments/midi.js';
import { uiMessage } from '../i18n/ui-message.js';
import { indexMusicXml, type IndexedScoreNote } from './index.js';
import { measureTimeline } from './measure-timeline.js';
import { playbackMeasures } from './midi-export-repeat.js';
import { playbackClock } from './playback-clock.js';
import { playbackPasses } from './global-controls.js';
import { graceGroupTiming, graceTimingGroups } from './midi-export-grace.js';
import { continuation } from './rhythm-edit.js';
import { cloneStructure } from './note-structure.js';
import { appendOrderedNoteChild } from './operations.js';
import { childElements } from './xml.js';
import { measureDivisions, movement, normalizeMeasureDivisions, restoreInheritedDivisions } from './rhythm-xml.js';
import { ScoreError } from './types.js';

type Index = ReturnType<typeof indexMusicXml>;
interface Occurrence { source: IndexedScoreNote; start: Fraction; end: Fraction; part: string; pass: number; ordinal: number }
const lane = (note: IndexedScoreNote) => JSON.stringify([note.view.partId,note.view.voice,note.view.staff]);
const identity = (note: Occurrence) => JSON.stringify([note.source.view.id,note.ordinal]);
function occurrences(index: Index, lanes: ReadonlySet<string>) {
  const timeline=measureTimeline(index),itinerary=playbackMeasures(index.measures,timeline.spans.length);
  const selected=[...index.notes.values()].filter(note=>lanes.has(lane(note))),byMeasure=new Map<number,IndexedScoreNote[]>();
  for(const note of selected) {const values=byMeasure.get(note.view.measureIndex)??[];values.push(note);byMeasure.set(note.view.measureIndex,values);}
  const ordinals=new Map<string,number>(),played:Occurrence[]=[];
  for(const occurrence of playbackClock(itinerary,timeline.spans))for(const source of byMeasure.get(occurrence.index)??[]) {
    const passes=playbackPasses(source.element.getAttribute('time-only'));if(passes&&!passes.includes(occurrence.pass))continue;
    const measure=timeline.measureMap.get(JSON.stringify([source.view.partId,occurrence.index]))!;
    const start=occurrence.cursor.add(new Fraction(source.view.at).sub(measure.start)),ordinal=ordinals.get(source.view.id)??0;
    ordinals.set(source.view.id,ordinal+1);
    if(played.length>=MAX_STANDARD_MIDI_EVENTS)throw new ScoreError('invalid-edit','Expanded score exceeds the MIDI event processing budget.');
    played.push({source,start,end:start.add(source.view.duration),part:source.view.partId,pass:occurrence.pass,ordinal});
  }
  return {played,itinerary};
}

/** Capture actual grace groups and their original donors before changing measure membership. */
export function captureInsertGrace(index:Index,boundary:Fraction) {
  const timeline=measureTimeline(index),boundaryIds=new Set([...index.notes.values()].filter(note=>{
    const measure=timeline.measureMap.get(JSON.stringify([note.view.partId,note.view.measureIndex]))!;
    return note.view.grace&&timeline.sourceStarts[measure.measureIndex]!.add(new Fraction(note.view.at).sub(measure.start)).equals(boundary);
  }).map(note=>note.view.id));
  if(!boundaryIds.size)return undefined;
  const lanes=new Set([...boundaryIds].map(id=>lane(index.notes.get(id)!))),{played}=occurrences(index,lanes);
  const starts=new Map<string,Occurrence[]>(),ends=new Map<string,Occurrence[]>();
  const key=(note:Occurrence,at:Fraction)=>JSON.stringify([lane(note.source),at.toFraction()]);
  for(const note of played)if(!note.source.view.grace)for(const [map,at]of [[starts,note.start],[ends,note.end]]as const) {
    const id=key(note,at),values=map.get(id)??[];values.push(note);map.set(id,values);
  }
  const groups=graceTimingGroups(played).filter(group=>group.some(note=>boundaryIds.has(note.source.view.id))).map(notes=>{
    const timing=graceGroupTiming(notes),previous=!!timing.before&&!timing.after&&!timing.make;
    const anchor=(previous?ends:starts).get(key(notes[0]!,notes[0]!.start))?.[0];
    return {notes,previous,anchor};
  });
  const involved=new Set(groups.flatMap(group=>group.notes.map(note=>note.source.view.id))),handled=new Set(groups.flatMap(group=>group.notes.map(identity)));
  const unchanged=played.filter(note=>involved.has(note.source.view.id)&&!handled.has(identity(note)));
  return {lanes,groups,unchanged,order:new Map([...index.notes.keys()].map((id,i)=>[id,i]))};
}

interface Placement { measure: Index['measures'][number]; offset: Fraction; passes: Set<number>; counts: Map<number,number>; remapped: boolean }
/** Additional conditional occurrences retain performed fields; authored visual endpoints remain on the original identity. */
function graceCopy(source:IndexedScoreNote):Element {
  const copy=continuation(source.element);
  for(const name of ['grace','chord','tie','type','dot'])for(const value of childElements(source.element,name)) {
    const slot=appendOrderedNoteChild(copy,name);copy.replaceChild(cloneStructure(value),slot);
  }
  for(const name of ['dynamics','end-dynamics','attack','release','pizzicato'])if(source.element.hasAttribute(name))copy.setAttribute(name,source.element.getAttribute(name)!);
  return copy;
}

/** Position each active occurrence beside its original donor or host, splitting only differing destinations. */
export function applyInsertGrace(document:Document,captured:ReturnType<typeof captureInsertGrace>):void {
  if(!captured)return;
  let index=indexMusicXml(document);
  const {played,itinerary}=occurrences(index,captured.lanes),current=new Map(played.map(note=>[identity(note),note]));
  const measures=new Map(index.measures.map(measure=>[measure.element,measure]));
  const plans=new Map<string,Map<string,Placement>>();
  function place(original:Occurrence,anchor?:Occurrence,previous=false) {
      const note=current.get(identity(original))!;
      const at=anchor?(previous?anchor.end:anchor.start):note.start;
      const moved=!note.start.equals(at),target=moved?anchor!:note;
      const measure=measures.get(target.source.element.parentNode as Element)!;
      const offset=new Fraction(target.source.view.at).sub(measure.start).add(moved&&previous?target.source.view.duration:0);
      const key=JSON.stringify([measure.partId,measure.measureIndex,offset.toFraction()]);
      const positions=plans.get(original.source.view.id)??new Map<string,Placement>();
      const placement=positions.get(key)??{measure,offset,passes:new Set<number>(),counts:new Map<number,number>(),remapped:false};
      placement.passes.add(target.pass);placement.counts.set(target.pass,(placement.counts.get(target.pass)??0)+1);
      placement.remapped ||= original.pass!==target.pass;
      positions.set(key,placement);plans.set(original.source.view.id,positions);
  }
  for(const group of captured.groups)for(const original of group.notes)place(original,group.anchor?current.get(identity(group.anchor)):undefined,group.previous);
  for(const original of captured.unchanged)place(original);
  const changed=[...plans].filter(([id,positions])=>{
    const note=index.notes.get(id)!,measure=measures.get(note.element.parentNode as Element)!,only=[...positions.values()][0]!;
    return positions.size>1||only.measure!==measure||!only.offset.equals(new Fraction(note.view.at).sub(measure.start))||only.remapped;
  });
  if(!changed.length)return;
  for(const [id,positions]of changed)for(const placement of positions.values())for(const [pass,count]of placement.counts) {
    if(itinerary.filter(value=>value.index===placement.measure.measureIndex&&value.pass===pass).length!==count) {
      throw new ScoreError('invalid-edit',uiMessage('The grace note {note} needs different positions within repeat pass {pass}.',{note:id,pass}));
    }
  }
  const affected=new Set(changed.flatMap(([id,positions])=>[measures.get(index.notes.get(id)!.element.parentNode as Element)!,...[...positions.values()].map(value=>value.measure)]));
  for(const measure of affected) {const next=index.measures.find(value=>value.partId===measure.partId&&value.measureIndex===measure.measureIndex+1);if(next)restoreInheritedDivisions(next);}
  for(const partId of new Set([...affected].map(measure=>measure.partId))) {
    const own=[...affected].filter(measure=>measure.partId===partId);
    const divisions=measureDivisions(own[0]!,own.map(measure=>new Fraction(1).div(measureDivisions(measure,[]))));
    for(const measure of own)normalizeMeasureDivisions(measure,divisions);
  }
  index=indexMusicXml(document);
  const emissions=new Map<string,{placement:Placement;notes:{source:IndexedScoreNote;element:Element}[]}>();
  for(const [id,positions]of changed) {
    const source=index.notes.get(id)!,originalMeasure=measures.get(source.element.parentNode as Element)!;
    const sourcePasses=playbackPasses(source.element.getAttribute('time-only'));
    const retained=[...positions.values()].find(value=>value.measure.element===source.element.parentNode&&value.offset.equals(new Fraction(source.view.at).sub(originalMeasure.start)))??[...positions.values()][0]!;
    const copies=[...positions.entries()].map(([key,placement])=>({key,placement,element:placement===retained?source.element:graceCopy(source)}));
    for(const {key,placement,element}of copies) {
      const addsOccurrences=itinerary.some(occurrence=>occurrence.index===placement.measure.measureIndex&&(!sourcePasses||sourcePasses.includes(occurrence.pass))&&!placement.passes.has(occurrence.pass));
      if(positions.size>1||placement.remapped||addsOccurrences)element.setAttribute('time-only',[...placement.passes].sort((a,b)=>a-b).join(','));
      const emission=emissions.get(key)??{placement,notes:[]};emission.notes.push({source,element});emissions.set(key,emission);
    }
    source.element.parentNode!.removeChild(source.element);
  }
  for(const {placement,notes}of emissions.values()) {
    const measure=index.measures.find(value=>value.element===placement.measure.element)!;
    for(const source of index.notes.values())if(source.view.grace&&source.element.parentNode===measure.element&&new Fraction(source.view.at).sub(measure.start).equals(placement.offset)) {
      notes.push({source,element:source.element});source.element.parentNode.removeChild(source.element);
    }
    notes.sort((a,b)=>captured.order.get(a.source.view.id)!-captured.order.get(b.source.view.id)!);
    const right=childElements(measure.element,'barline').find(node=>(node.getAttribute('location')??'right')==='right')??null;
    const entry=measure.entries.find(entry=>entry.before.equals(placement.offset)&&entry.node.parentNode===measure.element&&entry.node.nodeType===1&&['note','forward','backup'].includes((entry.node as Element).localName!));
    const anchor:Node|null=entry?.node??right,divisions=entry?.divisions??measure.entries.at(-1)?.divisions??measure.divisions,end=measure.entries.at(-1)?.after??new Fraction(0);
    if(!entry)movement(measure.element,anchor,end,placement.offset,divisions);
    let previous:IndexedScoreNote|undefined;
    for(const value of notes) {
      if(value.source.view.chord&&previous?.chordLeaderId!==value.source.chordLeaderId)for(const chord of childElements(value.element,'chord'))value.element.removeChild(chord);
      measure.element.insertBefore(value.element,anchor);previous=value.source;
    }
    if(!entry)movement(measure.element,anchor,placement.offset,end,divisions);
  }
}
