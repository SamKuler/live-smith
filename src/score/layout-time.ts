import { writtenPlaybackClock } from './project-written-window.js';
import Fraction from 'fraction.js';
import type { indexMusicXml } from './index.js';
import { mapLayoutTargets } from './layouts.js';
import { zeroTimeSlots } from './layout-position.js';
import { measureTimeline, type MeasureTimeline } from './measure-timeline.js';
import type { ScoreProjectV3 } from './project.js';
import { mappedBeat, type TimeChange } from './time-map.js';
import { ScoreError, type ScoreDocument, type ScoreLayoutTarget } from './types.js';

type Index=ReturnType<typeof indexMusicXml>;
export type LayoutTimeChange=(before:Index,clock:MeasureTimeline)=>(change:TimeChange,after:Index,insertedMeasures:boolean)=>void;
type Playback=ReturnType<typeof writtenPlaybackClock>;
function playback(index:Index,clock:MeasureTimeline) {
  try {return writtenPlaybackClock(index,clock);}
  catch (error) {
    if (error instanceof ScoreError && error.code==='unsupported-musicxml') return;
    throw error;
  }
}

function timeDestination(change:TimeChange,at:Fraction) {
  if (change.delta.s<0n && at.compare(change.at)>=0 && at.compare(change.at.sub(change.delta))<0) return;
  return mappedBeat(change,at);
}

/** Carry a performed point through its original written passage, keeping the visit and any silent tail. */
function movePlaybackBeat(change:TimeChange,point:Fraction,before:Playback,after:Playback) {
  if (!before.runs.length || !after.runs.length) return timeDestination(change,point);
  const tail=point.compare(before.end)>=0;
  const elapsed=before.writtenBeat(tail?before.end:point);
  const run=tail ? before.runs.at(-1)! : before.runs.findLast(r=>r.cursor.compare(elapsed)<=0)??before.runs[0]!;
  const native=tail ? run.end : run.start.add(elapsed.sub(run.cursor));
  const moved=timeDestination(change,native);
  if (!moved) return;
  const visits=(clock:Playback,at:Fraction)=>clock.runs.filter(r=>r.start.compare(at)<=0 && (tail?at.compare(r.end)<=0:at.compare(r.end)<0));
  const pass=visits(before,native).indexOf(run), next=visits(after,moved);
  const destination=next[Math.min(pass,next.length-1)];
  if (!destination) return timeDestination(change,point);
  const at=destination.cursor.add(moved.sub(destination.start));
  const mapped=tail && destination===after.runs.at(-1) && moved.equals(destination.end) ? after.end : after.performedBeat(at,tail);
  return tail ? mapped.add(point.sub(before.end)) : mapped;
}

function movedTarget(change:TimeChange,before:MeasureTimeline,after:Index,insertedMeasures:boolean,oldPlayback?:Playback) {
  let oldSlots:ReturnType<typeof zeroTimeSlots>|undefined, newSlots:ReturnType<typeof zeroTimeSlots>|undefined, next:MeasureTimeline|undefined;
  let nextPlayback:Playback|undefined;
  return (target:ScoreLayoutTarget):ScoreLayoutTarget|undefined=>{
    if (change.scope==='voice' || change.scope==='part' && change.position.partId!==target.partId) return target;
    const at=new Fraction(target.at);
    if (oldPlayback && target.kind==='visit-space' && target.role!=='async') {
      nextPlayback??=playback(after,next??=measureTimeline(after));
      if (nextPlayback) {
        const beat=movePlaybackBeat(change,at,oldPlayback,nextPlayback);
        return beat && {...target,at:beat.toFraction()};
      }
    }
    const beat=timeDestination(change,at);
    if (!beat) return;
    if (insertedMeasures && target.zero) {
      oldSlots??=zeroTimeSlots(before);
      const prior=[...oldSlots].find(([bar,slot])=>bar.partId===target.partId && before.start(bar).equals(at) &&
        slot.ordinal===target.zero!.ordinal && slot.count===target.zero!.count);
      const bar=prior && after.measures.find(m=>m.element===prior[0].element);
      if (bar) {
        next??=measureTimeline(after); newSlots??=zeroTimeSlots(next);
        const {zero:_,...point}=target, zero=newSlots.get(bar);
        return {...point,at:next.start(bar).toFraction(),...(zero && {zero})};
      }
    }
    return {...target,at:beat.toFraction()};
  };
}

export function leafLayoutTime(working:ScoreDocument,external?:LayoutTimeChange):LayoutTimeChange|undefined {
  if (!working.layouts?.some(l=>l.breaks?.length || l.multiMeasureRests?.splitBefore.length)) return external;
  return (before,clock)=>{
    const send=external?.(before,clock);
    return (change,after,physical)=>{
      if (change.scope!=='voice') {
        const move=movedTarget(change,clock,after,physical);
        working.layouts=working.layouts!.map(l=>mapLayoutTargets(l,move));
      }
      send?.(change,after,physical);
    };
  };
}

export function projectLayoutTime(project:ScoreProjectV3) {
  let layouts=project.layouts;
  if (!layouts?.some(l=>l.breaks?.length || l.multiMeasureRests?.splitBefore.length)) return;
  const sources=new Map(project.occurrences.map(o=>[o.id,o.sourceId]));
  return {get layouts(){return layouts!;}, forSource(sourceId:string|undefined):LayoutTimeChange {
    const hasPadding=layouts!.some(l=>[...l.breaks??[],...l.multiMeasureRests?.splitBefore??[]].some(({target:t})=>
      t.kind==='visit-space' && t.role!=='async' && sources.get(t.occurrenceId)===sourceId));
    return (before,clock)=>{
      const oldPlayback=hasPadding ? playback(before,clock):undefined;
      return (change,after,physical)=>{
        if (change.scope==='voice') return;
        const move=movedTarget(change,clock,after,physical,oldPlayback);
        layouts=layouts!.map(l=>mapLayoutTargets(l,t=>'occurrenceId' in t && sources.get(t.occurrenceId)===sourceId ? move(t):t));
      };
    };
  }};
}
