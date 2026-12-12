import Fraction from 'fraction.js';
import { uiMessage, type UiMessage } from '../i18n/ui-message.js';
import type { IndexedScoreMeasure } from './index.js';
import { measureKey, type MeasureTimeline } from './measure-timeline.js';
import { ScoreError, type ScoreLayoutMeasureRef, type ScoreLayoutRowPosition, type ScoreLayoutTarget } from './types.js';

export interface LayoutResolver {
  capture(ref: ScoreLayoutMeasureRef): ScoreLayoutTarget;
  locate(target: ScoreLayoutTarget): ScoreLayoutRowPosition;
  partFor(target: ScoreLayoutTarget): string | undefined;
}

export function layoutTargetKey(t: ScoreLayoutTarget) {
  return JSON.stringify([t.kind,t.partId,t.at,t.zero?.ordinal,t.zero?.count,'occurrenceId' in t ? t.occurrenceId : undefined,
    'visit' in t ? t.visit : undefined,'writtenPass' in t ? t.writtenPass : undefined,
    t.kind==='visit-space' ? t.role : undefined,t.kind==='lane-space' ? t.laneId : undefined]);
}

function label(t:ScoreLayoutTarget,owner?:UiMessage) {
  let position = owner ? uiMessage('{owner} · beat {at}',{owner,at:t.at}) : uiMessage('Beat {at}',{at:t.at});
  if (t.kind==='visit-space') {
    const roles = {trailing:'trailing silence',silent:'silent playback window',async:'source waiting'} as const;
    position=uiMessage('{position} · {space}',{position,space:uiMessage(roles[t.role])});
  }
  if ('visit' in t && t.visit) position=uiMessage('{position} · visit {visit}',{position,visit:t.visit+1});
  if ('writtenPass' in t && t.writtenPass) position=uiMessage('{position} · pass {pass}',{position,pass:t.writtenPass+1});
  if (t.zero) position=uiMessage('{position} · zero-time bar {number}/{count}',{position,number:t.zero.ordinal+1,count:t.zero.count});
  return position;
}

export function zeroTimeSlots(clock:MeasureTimeline) {
  const groups=new Map<string,IndexedScoreMeasure[]>(), slots=new Map<IndexedScoreMeasure,NonNullable<ScoreLayoutTarget['zero']>>();
  for (const measure of clock.measureMap.values()) if (measure.span.equals(0)) {
    const key=JSON.stringify([measure.partId,clock.start(measure).toFraction()]), group=groups.get(key)??[];
    group.push(measure); groups.set(key,group);
  }
  for (const group of groups.values()) group.forEach((m,ordinal)=>slots.set(m,{ordinal,count:group.length}));
  return slots;
}

export interface LayoutSpan {
  target: ScoreLayoutTarget;
  /** Which complete-source visit occupies this offset in the printed measure. */
  representsPass?(offset:Fraction,pass:number):boolean;
  length: Fraction;
}
function withoutPass(t:ScoreLayoutTarget):ScoreLayoutTarget {
  if (!('writtenPass' in t)) return t;
  const {writtenPass:_,...point}=t;
  return point;
}
function addressDomain({zero:_,...t}: ScoreLayoutTarget) { return layoutTargetKey({...withoutPass(t),at:'0'}); }

/** All layout settings share an index of the current printed measure starts. */
export function indexedLayoutResolver(clock:MeasureTimeline, identify:(m:IndexedScoreMeasure)=>Iterable<LayoutSpan>, partFor:LayoutResolver['partFor'],ownerLabel?:(target:ScoreLayoutTarget)=>UiMessage|undefined):LayoutResolver {
  type Entry=LayoutSpan & {ref:ScoreLayoutMeasureRef;start:Fraction;end:Fraction;includesStart:boolean};
  const originals=new Map<string,ScoreLayoutTarget>(), lines=new Map<string,Entry[]>(), spans=new Map<string,Entry[]>();
  const add=(map:Map<string,Entry[]>,key:string,entry:Entry)=>{
    const list=map.get(key)??[]; list.push(entry);map.set(key,list);
  };
  for(const [key,m] of clock.measureMap) {
    const ref={partId:m.partId,measureIndex:m.measureIndex};
    // A following span starts inside this bar once a positive duration has elapsed.
    let includesStart=false;
    for (const span of identify(m)) {
      const start=new Fraction(span.target.at), entry={...span,ref,start,end:start.add(span.length),includesStart};
      if (!originals.has(key)) {
        originals.set(key,span.target);
        add(lines,layoutTargetKey(withoutPass(span.target)),entry);
      }
      if (!span.length.equals(0)) {
        add(spans,addressDomain(span.target),entry);
        includesStart=true;
      }
    }
  }
  return {partFor,capture(ref) {
    const target=originals.get(measureKey(ref.partId,ref.measureIndex));
    if (!target) throw new ScoreError('invalid-edit','Choose a measure within the current score.');
    return target;
  },locate(target) {
    const position=label(target,ownerLabel?.(target)), at=new Fraction(target.at);
    const pass='writtenPass' in target ? target.writtenPass??0:0;
    const entryPass=(entry:Entry)=>'writtenPass' in entry.target ? entry.target.writtenPass??0 : 0;
    const matches=(entry:Entry)=>entry.representsPass?.(at.sub(entry.start),pass) ?? (entryPass(entry)===pass);
    const exact=lines.get(layoutTargetKey(withoutPass(target)))?.filter(matches);
    if (exact?.length===1) {
      const entry=exact[0]!;
      return {...entry.ref,positionLabel:position,...(entryPass(entry)!==pass && {foldedPass:true as const})};
    }
    const inside=spans.get(addressDomain(target))?.some(span=>(span.start.compare(at)<0 || span.includesStart && span.start.equals(at)) && span.end.compare(at)>0 && matches(span));
    return {partId:partFor(target)??target.partId,positionLabel:inside
      ? uiMessage('Inside a measure · {position}',{position}) : uiMessage('Outside the current range · {position}',{position})};
  }};
}

export function nativeLayoutResolver(clock:MeasureTimeline) {
  const slots=zeroTimeSlots(clock);
  return indexedLayoutResolver(clock,m=>{
    const zero=slots.get(m);
    return [{target:{kind:'native',partId:m.partId,at:clock.start(m).toFraction(),...(zero && {zero})},length:m.span}];
  }, t=>t.kind==='native' && clock.measureMap.has(measureKey(t.partId,0)) ? t.partId : undefined);
}

export function lazyLayoutResolver(build:()=>LayoutResolver):LayoutResolver {
  let resolver: LayoutResolver|undefined;
  const get=()=>resolver??=build();
  return {capture:ref=>get().capture(ref), locate:target=>get().locate(target), partFor:target=>get().partFor(target)};
}
