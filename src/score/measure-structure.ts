import { figuredBassGroups } from './figured-bass.js';
import { splitFiguredBass, tiedFigureOwners, type FigurePiece } from './figured-bass-rhythm.js';
import { captureReferenceTargets } from './xml-bookmarks.js';
import { notationPosition, performancePosition } from './annotation-time.js';
import Fraction from 'fraction.js';
import type { Document, Element, Node } from '@xmldom/xmldom';
import { indexMusicXml, type IndexedScoreMeasure, type IndexedScoreNote } from './index.js';
import { measureTimeline } from './measure-timeline.js';
import { appendOrderedNoteChild, continuation, migrateEnd } from './score-xml-structure.js';
import { measureDivisions, movement, normalizeMeasureDivisions, restoreInheritedDivisions, setInitialDivisions } from './rhythm-xml.js';
import { appendElement, child, childElements, childText, replaceText } from './xml.js';
import { appendSoundTie, appendVisualTie, isPlainSoundTie, structuralTies, TIE_EDGES, visualTies } from './note-ties.js';
import { playbackPasses } from './global-controls.js';
import { NOTE_VALUES, ScoreError } from './types.js';
import { decimalText, durationBeats } from './rhythm-time.js';

export interface MeasureSegment { noteId: string; originalId: string }
function carriesEngraving(node:Element):boolean {
  return node.attributes.length>0 || Array.from(node.childNodes).some(n=>
    n.nodeType!==3 && n.nodeType!==4 || node.localName==='dot' && !!n.nodeValue?.trim());
}

export function setSplitDuration(note:Element,value:Fraction,divisions:Fraction) {
  replaceText(child(note,'duration')??appendOrderedNoteChild(note,'duration'),decimalText(value.mul(divisions)));
  const type=child(note,'type'), dots=childElements(note,'dot');
  const decoratedDots=dots.filter(carriesEngraving);
  if(type && carriesEngraving(type) || decoratedDots.length) {
    const tm=child(note,'time-modification');
    const written=tm ? value.mul(childText(tm,'actual-notes')!).div(childText(tm,'normal-notes')!) : value;
    const spelling=NOTE_VALUES.flatMap(value=>[0,1,2,3].map(dots=>({value,dots})))
      .find(candidate=>durationBeats(candidate).equals(written));
    if(!spelling || decoratedDots.length>spelling.dots)
      throw new ScoreError('invalid-edit','The split cannot retain the imported note engraving.');
    replaceText(type??appendOrderedNoteChild(note,'type'),spelling.value);
    const ordinary=dots.filter(dot=>!decoratedDots.includes(dot));
    for(const extra of ordinary.slice(spelling.dots-decoratedDots.length))note.removeChild(extra);
    for(let i=dots.length;i<spelling.dots;i++)appendOrderedNoteChild(note,'dot');
  } else {
    if(type)note.removeChild(type);
    for(const dot of dots)note.removeChild(dot);
  }
  child(note,'rest')?.removeAttribute('measure');
}
export function connectSplitNote(left:Element,right:Element) {
  if(child(left,'rest'))return;
  const sound = childElements(left, 'tie'), visual = visualTies(left);
  if (child(left, 'cue')) for (const tie of sound) {
    if (!isPlainSoundTie(tie)) throw new ScoreError('invalid-edit', 'This sounding tie has independent playback conditions.');
    left.removeChild(tie);
  }
  for (const tie of sound) if (tie.parentNode && tie.getAttribute('type') === 'start') right.replaceChild(tie, appendOrderedNoteChild(right, 'tie'));
  const outgoing = visual.filter(tie => tie.getAttribute('type') === 'start');
  const number = (outgoing[0] ?? visual.find(tie => tie.getAttribute('type') === 'stop'))?.getAttribute('number');
  for (const tie of outgoing) (child(right, 'notations') ?? appendOrderedNoteChild(right, 'notations')).appendChild(tie);
  appendSoundTie(left, 'start');
  appendSoundTie(right, 'stop');
  for (const mark of [appendVisualTie(left, 'start'), appendVisualTie(right, 'stop')]) if (number !== null && number !== undefined) mark.setAttribute('number', number);
}

/** Split a bar at ordered local boundaries, retaining source and continuation identities. */
export function splitMeasureAtCuts(newId:(source?:Element)=>string,document:Document,measure:IndexedScoreMeasure,cuts:readonly Fraction[],notes:Map<Element,IndexedScoreNote>,next:IndexedScoreMeasure|undefined,aligned=false,labels?:Set<string|null>):MeasureSegment[] {
  if(next)restoreInheritedDivisions(next);
  const divisions=measureDivisions(measure,cuts);normalizeMeasureDivisions(measure,divisions);
  const body=measure.element.parentNode as Element, targets:Element[]=[measure.element], offsets=[new Fraction(0),...cuts], segments:MeasureSegment[]=[];
  const used=labels??new Set(childElements(body,'measure').map(value=>value.getAttribute('number'))); const base=measure.element.getAttribute('number')!;
  let suffix=1;
  for(const _cut of cuts) {
    while(used.has(`${base}.${suffix}`))suffix++;
    const label=`${base}.${suffix++}`;used.add(label);
    const right=document.createElementNS(measure.element.namespaceURI,measure.element.tagName); body.insertBefore(right,targets.at(-1)!.nextSibling);
    right.setAttribute('number',label);if(!aligned)right.setAttribute('non-controlling','yes');setInitialDivisions(right,divisions);targets.push(right);
  }
  const figures = figuredBassGroups(measure.element);
  const tied = tiedFigureOwners(figures, childElements(measure.element, 'note').map(node => notes.get(node)!));
  const figurePieces = new Map([...figures.keys()].map(note => [note, [] as FigurePiece[]]));
  const references = figures.size ? captureReferenceTargets(document.documentElement!, {subtrees: [measure.element]}) : undefined;
  const columns = new Set<Node>([...figures.values()].flat());
  const retained=measure.entries.filter(entry => !columns.has(entry.node)),retainedNodes=new Set(retained.map(entry=>entry.node));
  const added=childElements(measure.element).filter(node=>!retainedNodes.has(node) && !columns.has(node));
  while(measure.element.firstChild)measure.element.removeChild(measure.element.firstChild);
  for(const node of added)measure.element.appendChild(node);
  const cursors = targets.map(() => new Fraction(0));
  const lastNotes: ({at: Fraction; element: Element} | undefined)[] = [];
  function sideFor(at:Fraction) { let left=0,right=cuts.length;while(left<right){const mid=(left+right)>>>1;if(cuts[mid]!.compare(at)<=0)left=mid+1;else right=mid;}return left; }
  function emit(node:Node,at:Fraction,side:number,span=new Fraction(0),chord=false,pieces?: FigurePiece[]) {
    const target=targets[side]!,local=at.sub(offsets[side]!);
    const isNote = node.nodeType === 1 && node.namespaceURI === measure.element.namespaceURI && node.localName === 'note';
    const joined = isNote && chord && lastNotes[side]?.at.equals(local);
    if (!joined) movement(target,null,cursors[side]!,local,divisions);
    if (isNote) {
      const element = node as Element;
      for (const mark of childElements(element, 'chord')) element.removeChild(mark);
      if (joined) appendOrderedNoteChild(element, 'chord');
      else lastNotes[side] = { at: local, element };
      pieces?.push({ element: lastNotes[side]!.element, at, barEnd: cuts[side] ?? measure.span });
    }
    target.appendChild(node);if(!joined)cursors[side]=local.add(span);
  }
  for(const entry of retained) {
    const node=entry.node,element=node.nodeType===1?node as Element:undefined,name=element?.namespaceURI===measure.element.namespaceURI?element?.localName:undefined;
    if(element && (name==='backup' || name==='forward')) {
      // Plain movements are regenerated by emit. Keep attributed movements and voice/staff or vendor payloads.
      const field=child(element,'duration')!;
      if(element.attributes.length || childElements(element).length>1 || field.attributes.length || childElements(field).length) {
        const min=entry.before.compare(entry.after)<0?entry.before:entry.after,max=min===entry.before?entry.after:entry.before;
        const edges=[min,...cuts.filter(c=>c.compare(min)>0 && c.compare(max)<0),max];
        if(name==='backup')edges.reverse();
        for(let i=1;i<edges.length;i++) {
          const from=edges[i-1]!,to=edges[i]!,movementNode=i===1?element:document.createElement(name);
          if(i>1)for(const label of ['voice','staff']) {const value=child(element,label);if(value)appendElement(movementNode,label,value.textContent??'');}
          const units=child(movementNode,'duration')??appendElement(movementNode,'duration');
          if(i>1 && movementNode.firstChild!==units)movementNode.insertBefore(units,movementNode.firstChild);
          replaceText(units,decimalText(to.sub(from).abs().mul(divisions)));
          emit(movementNode,from,sideFor(name==='backup'?to:from),to.sub(from));
        }
      }
      continue;
    }
    const note=element?notes.get(element):undefined;
    if(note) {
      const at=new Fraction(note.view.at).sub(measure.start),end=at.add(note.view.duration), first=sideFor(at);
      let current=element!,cursor=at,side=first;
      const pieces = figurePieces.get(tied.get(current) ?? current);
      while(!note.view.grace&&side<cuts.length&&end.compare(cuts[side]!)>0) {
        const boundary=cuts[side]!,tail=continuation(current,()=>newId(current));
        for(const attribute of ['time-only','dynamics','end-dynamics','pizzicato'])if(current.hasAttribute(attribute))tail.setAttribute(attribute,current.getAttribute(attribute)!);
        migrateEnd(current,tail);connectSplitNote(current,tail);setSplitDuration(current,boundary.sub(cursor),divisions);setSplitDuration(tail,end.sub(boundary),divisions);
        emit(current,cursor,side,boundary.sub(cursor),note.view.chord,pieces);
        segments.push({noteId:tail.getAttribute('id')!,originalId:current.getAttribute('id')!});current=tail;cursor=boundary;side++;
      }
      emit(current,cursor,side,note.view.grace?new Fraction(0):end.sub(cursor),note.view.chord,pieces);
    }else {
      let at = entry.before;
      const offset = element && child(element,'offset');
      if (offset && ['harmony','sound','direction'].includes(name!)) {
        const visual = notationPosition(element!,entry.before,divisions);
        const sound = name==='direction' ? child(element!,'sound') : undefined;
        const listening = name==='direction' ? child(element!,'listening') : undefined;
        const pedal = name==='direction' && childElements(element!,'direction-type').some(type=>child(type,'pedal'));
        const played = sound || pedal ? performancePosition(sound ?? element!,entry.before,divisions,element!) : visual;
        // Prefer the timed position when moving the cursor preserves both visual and playback anchors.
        if ((!listening || visual.equals(performancePosition(listening,entry.before,divisions,element!))) && visual.equals(played) && visual.compare(0)>=0 && visual.compare(measure.span)<=0) {
          at = visual; replaceText(offset,'0');
          for(const timed of [sound,listening]) {const inner=timed && child(timed,'offset');if(inner)replaceText(inner,'0');}
        }
      }
      const side=name==='barline'?(element!.getAttribute('location')==='left'?0:element!.getAttribute('location')==='middle'?sideFor(at):targets.length-1):sideFor(at);
      if(name==='barline'&&element!.getAttribute('location')!=='left'&&element!.getAttribute('location')!=='middle') at=measure.span;
      emit(node,at,side);
    }
  }
  for (const [note, pieces] of figurePieces) splitFiguredBass(figures, note, divisions, pieces);
  for (const [note, group] of figures) for (const column of group) note.parentNode!.insertBefore(column, note);
  references?.restore();
  for(const [side,target]of targets.entries()) {
    const bar=childElements(target,'barline').find(value=>(value.getAttribute('location')??'right')==='right');
    const end=side<cuts.length?cuts[side]!:measure.span;movement(target,bar??null,cursors[side]!,end.sub(offsets[side]!),divisions);
  }
  return segments;
}
function splitMeasure(newId:()=>string,document:Document,measure:IndexedScoreMeasure,cut:Fraction):MeasureSegment[] {
  const index=indexMusicXml(document), notes=new Map([...index.notes.values()].map(note=>[note.element,note]));
  return splitMeasureAtCuts(newId,document,measure,[cut],notes,index.measures.find(value=>value.partId===measure.partId&&value.measureIndex===measure.measureIndex+1));
}

export function continuesAcrossBoundary(source: IndexedScoreNote): boolean {
  return structuralTies(source.element).some(tie => tie.getAttribute('type') === 'start');
}

export function continuationPasses(source: IndexedScoreNote): number[] | undefined {
  const note = playbackPasses(source.element.getAttribute('time-only'));
  const outgoing = childElements(source.element,'tie').filter(value=>value.getAttribute('type')==='start');
  const conditions = outgoing.map(value=>playbackPasses(value.getAttribute('time-only')));
  const tie = conditions.length && conditions.every(value=>value!==undefined) ? [...new Set(conditions.flatMap(value=>value!))] : undefined;
  return note && tie ? note.filter(pass=>tie.includes(pass)) : note ?? tie;
}
export function continueSound(newId:()=>string,source: IndexedScoreNote,length: Fraction,divisions: Fraction): Element {
  const note=continuation(source.element,newId);
  for(const ratio of childElements(note,'time-modification'))note.removeChild(ratio);
  appendOrderedNoteChild(note,'duration').textContent=decimalText(length.mul(divisions));
  const outgoing=childElements(source.element,'tie').filter(value=>value.getAttribute('type')==='start');
  const passes=continuationPasses(source);
  if(passes?.length) note.setAttribute('time-only',passes.join(','));
  else if(passes) note.setAttribute('dynamics','0');
  const marks = visualTies(source.element).filter(tie => tie.getAttribute('type') === 'start');
  for (const type of TIE_EDGES) {
    for (const original of outgoing) {
      const tie = appendSoundTie(note, type);
      if (original.hasAttribute('time-only')) tie?.setAttribute('time-only', original.getAttribute('time-only')!);
    }
    for (const original of marks) {
      const tied = appendVisualTie(note, type);
      if (original.hasAttribute('number')) tied.setAttribute('number', original.getAttribute('number')!);
    }
  }
  return note;
}

/** Fill shared-time gaps. Editing supplies IDs for tied continuations; layout projections add only cursor space. */
export function materializePartTime(newId:(()=>string)|undefined,document:Document,partId:string,through?:Fraction,afterZero=false,beforeGroup?:number):MeasureSegment[] {
  const index=indexMusicXml(document),clock=measureTimeline(index),measures=index.measures.filter(value=>value.partId===partId);
  through ??= clock.scoreEnd;
  const body=measures[0]!.element.parentNode as Element,groups:IndexedScoreMeasure[][]=[];
  const used=new Set(measures.map(measure=>measure.element.getAttribute('number'))),suffix=new Map<string,number>(),notesByMeasure=new Map<number,IndexedScoreNote[]>();
  if (newId) for(const note of index.notes.values())if(note.view.partId===partId){const values=notesByMeasure.get(note.view.measureIndex)??[];values.push(note);notesByMeasure.set(note.view.measureIndex,values);}
  function label(original:string) {let i=suffix.get(original)??1;while(used.has(`${original}.${i}`))i++;const value=`${original}.${i}`;used.add(value);suffix.set(original,i+1);return value;}
  for(const measure of measures){if(!groups.length||measure.element.getAttribute('non-controlling')!=='yes')groups.push([]);groups.at(-1)!.push(measure);}
  const segments:MeasureSegment[]=[];
  for(const [i,group]of clock.groups.entries()) {
    if(group.start.compare(through)>0||group.start.equals(through)&&!(group.end.equals(group.start)&&(beforeGroup===undefined?afterZero:i<beforeGroup)))break;
    const own=groups[i];
    if(!own) {
      const blank=appendElement(body,'measure');blank.setAttribute('number',label(measures.at(-1)!.element.getAttribute('number')!));
      const span=group.end.sub(group.start),divisions=new Fraction(span.d);setInitialDivisions(blank,divisions);
      if(span.equals(0))appendElement(appendElement(child(blank,'attributes')!,'time'),'senza-misura');else movement(blank,null,new Fraction(0),span,divisions);
      continue;
    }
    const measure=own.at(-1)!,end=clock.start(measure).add(measure.span);
    if(end.compare(group.end)>=0||end.compare(through)>0)continue;
    const span=group.end.sub(clock.start(measure)),divisions=measureDivisions(measure,[span]);
    const next=measures[measure.measureIndex+1];if(next)restoreInheritedDivisions(next);normalizeMeasureDivisions(measure,divisions);
    const bar=childElements(measure.element,'barline').find(value=>(value.getAttribute('location')??'right')==='right');
    let cursor=measure.entries.at(-1)?.after??new Fraction(0);
    for(const note of notesByMeasure.get(measure.measureIndex)??[])if(new Fraction(note.view.at).add(note.view.duration).equals(measure.start.add(measure.span))&&continuesAcrossBoundary(note)) {
      const tail=continueSound(newId!,note,span.sub(measure.span),divisions);
      movement(measure.element,bar??null,cursor,measure.span,divisions);measure.element.insertBefore(tail,bar??null);cursor=span;
      segments.push({noteId:tail.getAttribute('id')!,originalId:note.view.id});
    }
    movement(measure.element,bar??null,cursor,span,divisions);
  }
  return segments;
}

/** Establish one common structural boundary without changing any existing event's physical time. */
export function alignScoreBoundary(newId:()=>string,document:Document,boundary:Fraction,afterZero=false,reference?:IndexedScoreMeasure) {
  const initial=indexMusicXml(document),initialClock=measureTimeline(initial),parts=initial.view.parts,segments:MeasureSegment[]=[];
  const beforeGroup=reference&&reference.element.getAttribute('non-controlling')!=='yes'?initialClock.groupIndex(reference):undefined;
  for(const part of parts)segments.push(...materializePartTime(newId,document,part.id,boundary,afterZero,beforeGroup));
  const index=indexMusicXml(document),timeline=measureTimeline(index),positions=new Map<string,number>();
  for(const part of parts) {
    const measures=index.measures.filter(value=>value.partId===part.id);
    const exact=reference?.partId===part.id?measures.find(measure=>measure.element===reference.element):measures.find(measure=>timeline.start(measure).equals(boundary)&&!(afterZero&&measure.span.equals(0))&&(beforeGroup===undefined||timeline.groupIndex(measure)===beforeGroup));
    if(exact){positions.set(part.id,exact.measureIndex);continue;}
    const inside=measures.find(measure=>timeline.start(measure).compare(boundary)<0&&timeline.start(measure).add(measure.span).compare(boundary)>0);
    if(inside){segments.push(...splitMeasure(newId,document,inside,boundary.sub(timeline.start(inside))));positions.set(part.id,inside.measureIndex+1);}
    else positions.set(part.id,measures.filter(measure=>timeline.start(measure).compare(boundary)<0||timeline.start(measure).equals(boundary)&&(beforeGroup===undefined?afterZero:timeline.groupIndex(measure)<beforeGroup)).length);
  }
  for(const [partId,position]of positions)indexMusicXml(document).measures.filter(value=>value.partId===partId)[position]?.element.removeAttribute('non-controlling');
  return {positions,segments};
}

/** Align an ordered set of rendering boundaries using one structural plan. */
export function alignScoreBoundaries(newId:()=>string,document:Document,initial:ReturnType<typeof indexMusicXml>,clock:ReturnType<typeof measureTimeline>,intervals:readonly {start:Fraction;end:Fraction;groupIndex:number}[]):MeasureSegment[] {
  const segments:MeasureSegment[]=[],last=intervals.at(-1);if(!last||intervals.length<2)return segments;
  const byPart=new Map(initial.view.parts.map(part=>[part.id,[] as IndexedScoreMeasure[]]));
  for(const measure of initial.measures)byPart.get(measure.partId)!.push(measure);
  const starts=new Map<number,Map<string,Fraction>>();
  for(const interval of intervals.slice(1)){const entries=starts.get(interval.groupIndex)??new Map<string,Fraction>();entries.set(interval.start.toFraction(),interval.start);starts.set(interval.groupIndex,entries);}
  const ordered=new Map([...starts].map(([group,entries])=>[group,[...entries.values()].sort((a,b)=>a.compare(b))]));
  function lowerBound(values:readonly Fraction[],at:Fraction) { let left=0,right=values.length;while(left<right){const mid=(left+right)>>>1;if(values[mid]!.compare(at)<0)left=mid+1;else right=mid;}return left; }
  const materialize:string[]=[];
  for(const [partId,measures]of byPart) {
    const grouped=new Map<number,IndexedScoreMeasure[]>();
    for(const measure of measures){const group=clock.groupIndex(measure),members=grouped.get(group)??[];members.push(measure);grouped.set(group,members);}
    const needs=clock.groups.some((group,i)=> {
      if(group.start.compare(last.start)>0||group.start.equals(last.start)&&!(group.start.equals(group.end)&&i<last.groupIndex))return false;
      const own=grouped.get(i),tail=own?.at(-1);if(!tail)return true;
      const end=clock.start(tail).add(tail.span);return end.compare(group.end)<0&&end.compare(last.start)<=0;
    });
    if(needs)materialize.push(partId);
  }
  const changes=initial.measures.some(measure=> {
    const boundaries=ordered.get(clock.groupIndex(measure))??[],start=clock.start(measure),end=start.add(measure.span),first=lowerBound(boundaries,start),onBoundary=boundaries[first]?.equals(start)??false;
    return !measure.span.equals(0)&&(onBoundary&&measure.element.getAttribute('non-controlling')==='yes'||first+Number(onBoundary)<lowerBound(boundaries,end));
  });
  if(!materialize.length&&!changes)return segments;
  for(const partId of materialize)segments.push(...materializePartTime(newId,document,partId,last.start,false,last.groupIndex));
  const index=materialize.length?indexMusicXml(document):initial,timeline=materialize.length?measureTimeline(index):clock,notes=new Map([...index.notes.values()].map(note=>[note.element,note]));
  const indexedParts=new Map(index.view.parts.map(part=>[part.id,[] as IndexedScoreMeasure[]]));
  for(const measure of index.measures)indexedParts.get(measure.partId)!.push(measure);
  for(const measures of indexedParts.values()) {
    const labels=new Set(measures.map(measure=>measure.element.getAttribute('number')));
    for(const [i,measure]of measures.entries()) {
      const group=timeline.groupIndex(measure),boundaries=ordered.get(group)??[],start=timeline.start(measure),end=start.add(measure.span);
      const first=lowerBound(boundaries,start),onBoundary=boundaries[first]?.equals(start)??false;
      if(!measure.span.equals(0)&&onBoundary)measure.element.removeAttribute('non-controlling');
      const cuts=boundaries.slice(first+Number(onBoundary),lowerBound(boundaries,end)).map(at=>at.sub(start));
      if(cuts.length)segments.push(...splitMeasureAtCuts(newId,document,measure,cuts,notes,measures[i+1],true,labels));
    }
  }
  return segments;
}
