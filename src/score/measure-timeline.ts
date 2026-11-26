import Fraction from 'fraction.js';
import type { indexMusicXml, IndexedScoreMeasure } from './index.js';
import { uiMessage } from '../i18n/ui-message.js';
import { ScoreError } from './types.js';

export const measureKey = (partId: string, measureIndex: number) => JSON.stringify([partId, measureIndex]);
export type SharedPosition = { kind: 'measure'; measure: IndexedScoreMeasure; offset: Fraction } | { kind: 'gap'; start: Fraction; end: Fraction; before: IndexedScoreMeasure | undefined; after: IndexedScoreMeasure | undefined };

/** Controlling measures share an anchor; each part accumulates its own intervening bars. */
export function measureTimeline(index: Pick<ReturnType<typeof indexMusicXml>, 'measures'>) {
  const parts = new Map<string, IndexedScoreMeasure[][]>();
  const measureMap = new Map(index.measures.map(measure => [measureKey(measure.partId, measure.measureIndex), measure]));
  const singlePart = new Set(index.measures.map(measure=>measure.partId)).size===1;
  for (const measure of index.measures) {
    const groups = parts.get(measure.partId) ?? [];
    if (measure.element.getAttribute('non-controlling') !== 'yes'||!groups.length&&singlePart) groups.push([]);
    if (!groups.length) throw new ScoreError('unsupported-musicxml', uiMessage('Part {part}, measure {measure} has no controlling origin.',{part:measure.partId,measure:measure.measureIndex+1}));
    groups.at(-1)!.push(measure); parts.set(measure.partId, groups);
  }
  const sharedStarts = new Map<string, Fraction>(),groupIndices=new Map<string,number>(), groups: { start: Fraction; end: Fraction }[] = [];
  let scoreEnd = new Fraction(0);
  for (let group = 0; group < Math.max(0, ...[...parts.values()].map(value => value.length)); group++) {
    let end = scoreEnd;
    for (const values of parts.values()) {
      let cursor = scoreEnd;
      for (const measure of values[group] ?? []) { sharedStarts.set(measureKey(measure.partId, measure.measureIndex), cursor);groupIndices.set(measureKey(measure.partId,measure.measureIndex),group); cursor = cursor.add(measure.span); }
      if (cursor.compare(end) > 0) end = cursor;
    }
    groups.push({ start: scoreEnd, end }); scoreEnd = end;
  }
  const start = (measure: IndexedScoreMeasure) => sharedStarts.get(measureKey(measure.partId, measure.measureIndex))!;
  const groupIndex=(measure:IndexedScoreMeasure)=>groupIndices.get(measureKey(measure.partId,measure.measureIndex))!;
  const rightBoundary=(measure:IndexedScoreMeasure)=>{const next=measureMap.get(measureKey(measure.partId,measure.measureIndex+1));return next?start(next):groups[groupIndices.get(measureKey(measure.partId,measure.measureIndex))!]!.end;};
  const at = (measure: IndexedScoreMeasure, local: Fraction) => start(measure).add(local.sub(measure.start));
  const intervals:{start:Fraction;end:Fraction;groupIndex:number}[]=[];
  const groupIntervals:{first:number;last:number}[]=[];
  const zeroIntervals=new Map<string,number[]>();
  for(const [ordinal,group]of groups.entries()) {
    const boundaries=new Map<string,Fraction>([[group.start.toFraction(),group.start],[group.end.toFraction(),group.end]]);
    for(const part of parts.values())for(const measure of part[ordinal]??[])for(const value of [start(measure),start(measure).add(measure.span)])boundaries.set(value.toFraction(),value);
    const ordered=[...boundaries.values()].sort((a,b)=>a.compare(b)),first=intervals.length;
    if(group.start.equals(group.end)) {
      const key=group.start.toFraction(),positions=zeroIntervals.get(key)??[];positions.push(intervals.length);zeroIntervals.set(key,positions);
      intervals.push({start:group.start,end:group.end,groupIndex:ordinal});
    }
    else for(let i=0;i<ordered.length-1;i++)intervals.push({start:ordered[i]!,end:ordered[i+1]!,groupIndex:ordinal});
    groupIntervals.push({first,last:intervals.length-1});
  }
  /** Ordinary interval boundaries share one control position; zero-time groups retain their encoded order. */
  function controlPhase(at:Fraction,intervalIndex:number):number {
    const positions=zeroIntervals.get(at.toFraction());if(!positions)return 0;
    const next=positions.findIndex(position=>position>=intervalIndex);
    return next<0?positions.length+1:positions[next]===intervalIndex?next+1:next;
  }
  function boundaryInterval(measure:IndexedScoreMeasure,side:'left'|'right'):number {
    const range=groupIntervals[groupIndex(measure)]!,at=side==='left'?start(measure):rightBoundary(measure);
    for(let i=range.first;i<=range.last;i++)if((side==='left'?intervals[i]!.start:intervals[i]!.end).equals(at))return i;
    return range.last;
  }
  function intervalAt(measure:IndexedScoreMeasure,at:Fraction):number|undefined {
    const group=groups[groupIndex(measure)]!,range=groupIntervals[groupIndex(measure)]!;
    if(at.compare(group.start)>=0&&at.compare(group.end)<=0) {
      for(let i=range.first;i<=range.last;i++)if(at.compare(intervals[i]!.start)>=0&&at.compare(intervals[i]!.end)<0)return i;
      return range.last;
    }
    const found=intervals.findIndex(interval=>at.compare(interval.start)>=0&&at.compare(interval.end)<0);
    return found<0?undefined:found;
  }
  function locate(partId: string, shared: Fraction, side: 'start' | 'end' = 'start', phase?: number): SharedPosition {
    const measures = index.measures.filter(measure=>measure.partId===partId);
    const ordered = side === 'end' ? [...measures].reverse() : measures;
    for (const measure of ordered) {
      if (phase !== undefined && controlPhase(shared, intervalAt(measure,shared) ?? 0) !== phase) continue;
      const left=start(measure), right=left.add(measure.span);
      if (shared.compare(left)>=0&&shared.compare(right)<=0 && (side==='start'?shared.compare(right)<0||measure.span.equals(0):shared.compare(left)>0||measure.span.equals(0))) return {kind:'measure',measure,offset:shared.sub(left)};
    }
    const before=measures.filter(measure=>start(measure).add(measure.span).compare(shared)<=0).at(-1);
    const after=measures.find(measure=>start(measure).compare(shared)>=0);
    return {kind:'gap',start:before?start(before).add(before.span):new Fraction(0),end:after?start(after):scoreEnd,before,after};
  }
  return { measureMap, sharedStarts, groups, scoreEnd, groupIndex, start, rightBoundary, at, locate, intervals, boundaryInterval, intervalAt, controlPhase };
}
export type MeasureTimeline = ReturnType<typeof measureTimeline>;
