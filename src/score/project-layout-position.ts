import type { ProjectMeasurePiece } from './meter-edit.js';
import { uiMessage } from '../i18n/ui-message.js';
import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import type { IndexedScoreMeasure } from './index.js';
import { indexedLayoutResolver, zeroTimeSlots, type LayoutSpan } from './layout-position.js';
import { measureKey, type MeasureTimeline } from './measure-timeline.js';
import type { PlaybackRun } from './playback-clock.js';
import type { placeProjectMeasures, PlacedPart } from './project-measures.js';

interface SourceClock { written:MeasureTimeline; native:MeasureTimeline; runs:PlaybackRun[] }
function lastStart<T extends {start:Fraction}>(rows:readonly T[],at:Fraction) {
  let left=0,right=rows.length;
  while(left<right) {
    const mid=(left+right)>>>1;
    if (rows[mid]!.start.compare(at)<=0) left=mid+1;
    else right=mid;
  }
  return rows[left-1];
}
export function passesAt(source:Pick<SourceClock, 'written' | 'runs'>,at:Fraction,row:IndexedScoreMeasure|undefined,zero:boolean) {
  const interval=row?source.written.intervalAt(row,at):source.written.intervals.findIndex(i=>i.start.compare(at)<=0 && i.end.compare(at)>0);
  return source.runs.flatMap((run,i)=>{
    if (interval===undefined || interval<run.firstInterval || interval>run.lastInterval || at.compare(run.start)<0 ||
        (zero ? at.compare(run.end)>0 : at.compare(run.end)>=0)) return [];
    return [i];
  });
}

/** Resolve a final bar through its placed body and the source's complete playback itinerary. */
export function projectLayoutResolver(clock:MeasureTimeline,origins:ReadonlyMap<Element,ProjectMeasurePiece[]>|undefined,placed:ReturnType<typeof placeProjectMeasures>,getSource:(id:string)=>SourceClock) {
  function source(id:string) {
    const existing=sources.get(id);
    if(existing) return existing;
    const clocks=getSource(id), value={...clocks,slots:zeroTimeSlots(clocks.native)};
    sources.set(id,value);
    return value;
  }
  const sources=new Map<string,SourceClock & {slots:ReturnType<typeof zeroTimeSlots>}>();
  function region(part:PlacedPart,start:Fraction) {
    let cursor=new Fraction(0);
    const slices=part.window?.slices.map(slice=>{
      const start=cursor;
      cursor=cursor.add(slice.end).sub(slice.start);
      return {start,end:cursor,at:slice.start,traversal:slice.traversal};
    });
    return {part,start,end:start.add(part.clock.scoreEnd),slices,source:source(part.visit.sourceId)};
  }
  type Region=ReturnType<typeof region>;
  const occurrences=new Map<string,number>(), laneNumbers=new Map<string,number>();
  type Lane={laneId:string;partId:string;regions:Region[]};
  const lanes=new Map<string,Lane>(), owners=new Map<string,string>();
  const ownerKey=(lane:boolean,id:string,partId:string)=>JSON.stringify([lane,id,partId]);
  const copies=new Map<Element,{region:Region;row:IndexedScoreMeasure;placedAt:Fraction}>();
  for(const {part,elements,start} of placed.layoutPlacements()) {
    const r=region(part,start), display=part.element.getAttribute('id')!, partId=part.measures[0]!.partId;
    const laneId=part.visit.laneId??part.visit.persistentId, lane=lanes.get(display)??{laneId,partId,regions:[]};
    if (!occurrences.has(part.visit.persistentId)) occurrences.set(part.visit.persistentId,occurrences.size+1);
    if (!laneNumbers.has(laneId)) laneNumbers.set(laneId,laneNumbers.size+1);
    owners.set(ownerKey(false,part.visit.persistentId,partId),display);
    owners.set(ownerKey(true,laneId,partId),display);
    lane.regions.push(r); lanes.set(display,lane);
    for (const row of part.measures) copies.set(elements[row.measureIndex]!,{region:r,row,placedAt:start.add(part.clock.start(row))});
  }
  for(const lane of lanes.values()) lane.regions.sort((a,b)=>a.start.compare(b.start));
  function sourceSpan(lane:Lane,piece:ProjectMeasurePiece,offset:Fraction,length:Fraction,atInputLine:boolean):LayoutSpan {
    const {element}=piece, {partId}=lane, copy=copies.get(element);
    const placedAt=(copy?.placedAt??placed.spacerBeats.get(element)??piece.start).add(offset), candidate=lastStart(lane.regions,placedAt);
    const r=copy && atInputLine?copy.region:candidate && placedAt.compare(candidate.end)<0?candidate:undefined;
    if (!r) return {target:{kind:'lane-space',laneId:lane.laneId,partId,at:placedAt.toFraction()},length};
    function limit(remaining:Fraction) {
      if (remaining.compare(length)<0) length=remaining;
    }
    limit(r.end.sub(placedAt));
    const {part,source}=r, occurrence=part.visit, owner={partId,occurrenceId:occurrence.persistentId,...(occurrence.visit && {visit:occurrence.visit})};
    const row=copy?.region===r && (atInputLine || offset.compare(copy.row.span)<0)?copy.row:undefined;
    if (row) limit(row.span.sub(offset));
    const space=row && part.window?.spaces.get(row.element);
    if (space && space.role!=='async') return {target:{kind:'visit-space',...owner,role:space.role,at:space.at.add(offset).toFraction()},length};
    const origin=row && part.window?.positions.get(row.element);
    const written=row && (!part.window || origin) ? source.written.measureMap.get(measureKey(partId,origin?.index??row.measureIndex)):undefined;
    const local=placedAt.sub(r.start), slice=r.slices && lastStart(r.slices,local);
    const atWritten=written ? source.written.start(written).add(origin?.offset??0).add(offset)
      : space ? space.at.add(offset) : slice ? slice.at.add(local.sub(slice.start)) : local;
    const native=written && source.native.measureMap.get(measureKey(partId,written.measureIndex));
    const zero=atInputLine && native && atWritten.equals(source.written.start(written!)) ? source.slots.get(native):undefined;
    const traversal=origin?.traversal??space?.traversal??slice?.traversal;
    const writtenPass=traversal===undefined?0:passesAt(source,atWritten,written,!!zero).indexOf(traversal);
    const identity={...owner,...(writtenPass>0 && {writtenPass})};
    function representsPass(offset:Fraction,pass:number) {
      const visits=passesAt(source,atWritten.add(offset),written,!!zero && offset.equals(0));
      if (!part.window) return pass===0 || pass<visits.length;
      return traversal===undefined ? pass===0 : Math.max(0,visits.indexOf(traversal))===pass;
    }
    if (native && written) {
      const elapsed=atWritten.sub(source.written.start(written)), remaining=written.span.sub(elapsed);
      if (remaining.compare(0)>0 || atInputLine && remaining.equals(0)) {
        limit(remaining);
        return {target:{kind:'occurrence',...identity,at:source.native.start(native).add(elapsed).toFraction(),...(zero && {zero})},representsPass,length};
      }
    }
    if (!row && slice && local.compare(slice.end)<0) limit(slice.end.sub(local));
    return {target:{kind:'visit-space',...identity,role:'async',at:atWritten.toFraction()},representsPass,length};
  }
  function* identify(m:IndexedScoreMeasure) {
    const lane=lanes.get(m.partId)!;
    const pieces=origins?.get(m.element) ?? [{element:m.element,start:clock.start(m),offset:new Fraction(0),length:m.span}];
    for (const piece of pieces) {
      const end=piece.offset.add(piece.length);
      let offset=piece.offset, atInputLine=offset.equals(0);
      // Materializing a shorter part can append waiting time to the same input element.
      do {
        const span=sourceSpan(lane,piece,offset,end.sub(offset),atInputLine);
        yield span;
        offset=offset.add(span.length);
        atInputLine=false;
      } while (offset.compare(end)<0);
    }
  }
  return indexedLayoutResolver(clock,identify,target=>target.kind==='native'?undefined:target.kind==='lane-space'
    ? owners.get(ownerKey(true,target.laneId,target.partId)):owners.get(ownerKey(false,target.occurrenceId,target.partId)),
    t=>'occurrenceId' in t ? uiMessage('Placement {number}',{number:occurrences.get(t.occurrenceId)!})
      : t.kind==='lane-space' ? uiMessage('Lane {number}',{number:laneNumbers.get(t.laneId)!}) : undefined);
}
