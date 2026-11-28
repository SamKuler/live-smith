import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import { indexMusicXml, type IndexedScoreMeasure } from './index.js';
import type { MeasureTimeline } from './measure-timeline.js';
import type { ExcerptEntryNavigation } from './excerpt-relations.js';
import { comparePlaybackPoints, playbackItinerary, playbackContains, type WrittenPassOwner, type UnresolvedPlaybackTarget } from './playback-traversal.js';
import { playbackContext, playbackRuns } from './playback-clock.js';
import { playbackLocation } from './playback-diagnostic.js';
import { playbackMapConflicts } from './playback-map-conflicts.js';
import { measureTimeline } from './measure-timeline.js';
import { playbackPasses, writtenTemposAt } from './global-controls.js';
import { readTempo } from './annotation-index.js';
import { decimalText, metronomeRates } from './rhythm-time.js';
import { prepareWrittenWindowControls, writtenControls, type ControlPosition } from './written-window-state.js';
import { ScoreError } from './types.js';
import { uiMessage } from '../i18n/ui-message.js';
import { appendElement, child, childElements } from './xml.js';

function conditionalState(group:number):never {
  throw new ScoreError('unsupported-musicxml', uiMessage('Include bar {bar} in score order to retain its conditional playback state.',{bar:group+1}));
}

interface WrittenTempo {
  measure: IndexedScoreMeasure; element:Element; at:Fraction; group:number; phase:number;
  condition:string|null;
}

function exactTempo(mark:WrittenTempo):string {
  const unknown=()=>new ScoreError('unsupported-musicxml',uiMessage('Include bar {bar} in score order to retain its original tempo instruction.',{bar:mark.group+1}));
  if (mark.element.localName==='sound') {
    const raw=mark.element.getAttribute('tempo')!.trim();
    if (!/^\+?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(raw)) throw unknown();
    return decimalText(new Fraction(raw));
  }
  const tempo=readTempo(mark.element); if (!tempo) throw unknown();
  return decimalText(metronomeRates(tempo.beat, tempo.perMinute).quartersPerMinute);
}

function tempoConflict(mark:WrittenTempo):never {
  throw new ScoreError('invalid-edit',uiMessage('Resolve the simultaneous tempos in bar {bar} in score order.',{bar:mark.group+1}));
}

export function excerptTempo(clock:MeasureTimeline, first:number, last:number, dest:Element, entryRegion?:ExcerptEntryNavigation) {
  const start=clock.groups[first]!.start,end=clock.groups[last]!.end;
  const earlier:WrittenTempo[]=[], opening:WrittenTempo[]=[];
  for (const measure of clock.measureMap.values()) for (const entry of measure.entries) {
    if(entry.node.nodeType!==1) continue;
    const owner=entry.node as Element;
    if (owner.namespaceURI!==measure.element.namespaceURI || !['sound','direction'].includes(owner.localName!)) continue;
    for(const {element,at,condition} of writtenTemposAt(owner,clock.start(measure).add(entry.before),entry.divisions)) {
      const group=clock.groupIndex(measure), kept=group>=first&&group<=last;
      if (!kept && at.compare(start)>=0 && at.compare(end)<0 && (!at.equals(start)||group>last) ||
          kept && (at.compare(start)<0 || at.compare(end)>0))
        throw new ScoreError('invalid-edit',uiMessage('Include the bar owning the displaced tempo at score beat {beat}, or extend the range to that beat (bar {bar}).',{beat:at.toFraction(),bar:group+1}));
      const list=kept&&at.equals(start)?opening:group<first&&at.compare(start)<=0?earlier:undefined;
      if(list)list.push({measure,element,group,at,condition,phase:clock.controlPhase(at,clock.intervalAt(measure,at)??-1)});
    }
  }
  if (opening.length===0 && earlier.length===0) return;
  const phase=clock.controlPhase(start,clock.boundaryInterval([...clock.measureMap.values()].find(bar=>clock.groupIndex(bar)===first)!,'left'));
  const entries=opening.filter(mark=>mark.phase===phase);
  const conflict=playbackMapConflicts<WrittenTempo>();
  const check=(marks:WrittenTempo[],visit:number)=>{
    if(marks.length<2)return;
    for(const mark of marks) if(conflict('tempo',mark.at,mark.phase,visit,exactTempo(mark),mark)) tempoConflict(mark);
  };
  const sourceBar=[...clock.measureMap.values()].find(bar=>bar.element===dest)!;
  // A marker at the first timed event follows labels and controls at this beat,
  // including a return target that a later visit can reach without re-reading earlier XML.
  const carrier=sourceBar.entries.find(entry=>entry.node.nodeType===1 && entry.node.namespaceURI===dest.namespaceURI &&
    ['note','forward','backup'].includes(entry.node.localName!))?.node as Element|undefined;
  function insert(bpm?:string) {
    const marker=appendElement(dest,'sound');
    const anchor=carrier??childElements(dest,'barline').find(el=>(el.getAttribute('location')??'right')==='right');
    if(anchor)dest.insertBefore(marker,anchor);
    if(bpm!==undefined)marker.setAttribute('tempo',bpm);
    return marker;
  }
  earlier.sort((a,b)=>b.at.compare(a.at)||b.phase-a.phase);
  const nearest=earlier[0];
  const latest=nearest?earlier.filter(m=>m.at.equals(nearest.at)&&m.phase===nearest.phase):[];
  const atSamePhase=playbackMapConflicts<WrittenTempo>();
  const unconditional=opening.every(m=>m.condition===null);
  const coincident=unconditional && opening.length>1 && opening.some(mark=>
    atSamePhase('tempo',mark.at,mark.phase,0,exactTempo(mark),mark)!==undefined);
  if(unconditional && !coincident) {
    if(entries.length || !nearest)return;
    if(latest.every(m=>m.condition===null)) {check(latest,-1);insert(exactTempo(nearest));return;}
  }

  function ambiguous():never {
    if(entryRegion && (entryRegion.first<first || entryRegion.last>last)) throw new ScoreError('invalid-edit',
      uiMessage('Include bars {first}–{last} in score order to retain the entry tempo on every visit.',
        {first:entryRegion.first+1,last:entryRegion.last+1}));
    return conditionalState(nearest?.group??first);
  }
  function passesOf(mark:WrittenTempo) {
    try { return playbackPasses(mark.condition); }
    catch (error) {
      if (!(error instanceof ScoreError)) throw error;
      throw new ScoreError(error.code,uiMessage('Part {part}, measure {measure}, beat offset {beat}: {reason}{other}',{
        ...playbackLocation(mark.measure),beat:mark.at.sub(clock.start(mark.measure)).toFraction(),reason:error.displayMessage,other:'',
      }));
    }
  }
  const cohorts:WrittenTempo[][]=[];
  for(const mark of earlier) {
    const cohort=cohorts.at(-1),head=cohort?.[0];
    if(head&&head.at.equals(mark.at)&&head.phase===mark.phase)cohort!.push(mark);
    else cohorts.push([mark]);
  }

  const marker=insert(),localIndex=indexMusicXml(dest.ownerDocument!), local=measureTimeline(localIndex);
  const localBars=new Map(localIndex.measures.map(bar=>[bar.element,bar]));
  const through=Math.max(first,entryRegion?.last??(first===0 && last===clock.groups.length-1?last:first));
  const source=measureTimeline({measures:[...clock.measureMap.values()].filter(bar=>clock.groupIndex(bar)<=through)});

  function visits(timeline:MeasureTimeline, at:Fraction, origin:IndexedScoreMeasure, anchor:Element|undefined,
    lookup:(bar:IndexedScoreMeasure)=>IndexedScoreMeasure|undefined, withHistory:boolean, targetOwner?:WrittenPassOwner) {
    const route=withHistory && entryRegion ? entryRegion.itinerary(timeline) : playbackItinerary(timeline);
    const originPoint=route.point(origin,at,anchor);
    const counter=targetOwner && route.counterFor(targetOwner);
    if(targetOwner && counter===undefined) ambiguous();
    const points=opening.flatMap(mark=>{
      const bar=lookup(mark.measure);return bar?[{mark,point:route.point(bar,at,mark.element),passes:passesOf(mark)}]:[];
    });
    const values:{pass:number;bpm:string;authored:boolean}[]=[];
    for(const [visit,run] of playbackRuns(route).entries()) {
      const encountered = points.filter(e => playbackContains(run, e.point)).map(e => ({
        ...e, active: route.condition(e.passes, e.point, playbackContext(run, e.point)),
      }));
      check(encountered.filter(e => e.active === true).map(e => e.mark), withHistory ? 2 * visit : 2 * visit + 1);
      if(!playbackContains(run,originPoint))continue;
      // A possibly active declaration can supply its exact value or fall through
      // to an older declaration. A certain value ends the search for this visit.
      let possible: { bpm: string; reason: UnresolvedPlaybackTarget } | undefined;
      function agreed(bpm: string) {
        if (possible && possible.bpm !== bpm) throw possible.reason;
        return bpm;
      }
      function certainlyActive(mark: WrittenTempo, active: boolean | UnresolvedPlaybackTarget) {
        if (typeof active === 'boolean') return active;
        const bpm = agreed(exactTempo(mark));
        possible ??= { bpm, reason: active };
        return false;
      }
      const current = encountered.filter(e => e.point.phase === originPoint.phase && certainlyActive(e.mark, e.active))[0];
      let mark = current?.mark;
      if (!mark && withHistory) for (const cohort of cohorts) {
        const certain = cohort.filter(mark => {
          const point = route.point(mark.measure, mark.at, mark.element);
          return comparePlaybackPoints(point, originPoint) < 0 &&
            certainlyActive(mark, route.condition(passesOf(mark), point, playbackContext(run, point)));
        });
        if (certain.length) {
          check(certain, -2 - visit);
          mark = certain[0];
          break;
        }
      }
      const bpm = agreed(mark ? exactTempo(mark) : '120');
      const context=playbackContext(run,originPoint);
      const pass=counter===undefined ? route.pass(originPoint,context) : context.passes.get(counter)??1;
      values.push({pass,bpm,authored:!!current});
    }
    return {values,owner:route.writtenOwner(originPoint)};
  }

  // Match the retained repeat or D.C./D.S. by its actual XML owner. An outer
  // return may execute only the final pass of this inner repeat on re-entry.
  const written=visits(local,new Fraction(0),localBars.get(dest)!,marker,bar=>localBars.get(bar.element),false);
  const original=visits(source,start,sourceBar,carrier,bar=>bar,true,written.owner).values;
  dest.removeChild(marker);
  if(!original.length || !written.values.length) ambiguous();
  const byPass=new Map<number,{bpms:Set<string>;missing:boolean}>();
  const localPasses=new Set(written.values.map(v=>v.pass));
  const onlyPass=localPasses.size===1?[...localPasses][0]:undefined;
  const expected=new Map<number,string[]>();
  for(const value of original) {
    const pass=onlyPass??value.pass;
    if(!localPasses.has(pass)) ambiguous();
    const group=expected.get(pass)??[];group.push(value.bpm);expected.set(pass,group);
  }
  for(const pass of localPasses) {
    const desired=expected.get(pass), seen=written.values.filter(v=>v.pass===pass);
    if(!desired) {byPass.set(pass,{bpms:new Set(),missing:false});continue;}
    const common=desired.every(bpm=>bpm===desired[0]);
    if(!common && desired.length%seen.length!==0) ambiguous();
    const state={bpms:new Set<string>(),missing:false};
    for(let i=0;i<(common?seen.length:desired.length);i++) {
      const bpm=desired[i%desired.length]!,visit=seen[i%seen.length]!;
      if(visit.authored && visit.bpm!==bpm)ambiguous();
      state.bpms.add(bpm);
      if(!visit.authored && (earlier.length>0 || bpm!=='120'))state.missing=true;
    }
    byPass.set(pass,state);
  }
  const byTempo=new Map<string,number[]>();
  for(const [pass,state] of byPass) if(state.missing) {
    if(state.bpms.size!==1) ambiguous();
    const bpm=[...state.bpms][0]!,passes=byTempo.get(bpm)??[];
    passes.push(pass);byTempo.set(bpm,passes);
  }
  for(const [bpm,passes] of byTempo){
    const sound=insert(bpm);
    if(passes.length!==byPass.size)sound.setAttribute('time-only',passes.sort((a,b)=>a-b).join(','));
  }
}

export function excerptPartControls(measures: IndexedScoreMeasure[], kept: IndexedScoreMeasure[], clock: MeasureTimeline, first:number,last:number) {
  const start=clock.groups[first]!.start,end=clock.groups[last]!.end;
  const controls=writtenControls(measures,clock).map(c=>{
    const g=clock.groupIndex(c.measure),position:ControlPosition=c.at.compare(start)<0 || c.at.equals(start)&&g<first ? 'before'
      : c.at.compare(end)>0 || c.at.equals(end)&&g>last ? 'after' : 'inside';
    if (!c.alternate && (c.specs.instruments.length || c.specs.pedals.length || c.sound?.hasAttribute('dynamics'))) {
      if((g>=first&&g<=last)!==(position==='inside'))
        throw new ScoreError('invalid-edit',uiMessage('Include the bar owning the displaced control at score beat {beat}, or extend the range to that beat (bar {bar}).',{beat:c.at.toFraction(),bar:g+1}));
    }
    return {...c,position,playable:true};
  });
  const effective=new Map<string,typeof controls[number]>();
  const prior=controls.filter(c=>!c.alternate && (c.position==='before' || c.position==='inside'&&c.at.equals(start)))
    .sort((a,b)=>a.at.compare(b.at)||a.phase-b.phase);
  for (const control of prior) {
    const keys:string[]=[];
    if (control.sound?.hasAttribute('dynamics')) {
      const staff=control.direction && child(control.direction,'staff')?.textContent;
      if (!staff && !control.pass) for (const key of effective.keys()) if(key.startsWith('dynamic:')) effective.delete(key);
      keys.push('dynamic:'+(staff??''));
    }
    for(const p of control.specs.pedals) keys.push('pedal:'+p.controller);
    for(const instrument of control.specs.instruments) for(const field of childElements(instrument))
      keys.push(JSON.stringify([instrument.getAttribute('id'),field.localName]));
    for(const key of keys) effective.set(key,control);
  }
  for(const control of new Set(effective.values())) if(control.pass && control.position==='before') conditionalState(clock.groupIndex(control.measure));
  const plan=prepareWrittenWindowControls(controls,start,end,2,false);
  for (const [i,bar] of kept.entries()) plan.enter(bar,clock.start(bar),i===0&&first>0,bar.span);
  const tail=kept.at(-1)!;
  if (last<clock.groups.length-1) plan.close(tail.element,tail.entries.at(-1)?.after??new Fraction(0),tail.span,tail.entries.at(-1)?.divisions??tail.divisions);
}
