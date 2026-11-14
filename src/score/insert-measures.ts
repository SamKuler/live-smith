import Fraction from 'fraction.js';
import { randomUUID } from 'node:crypto';
import type { Document, Element } from '@xmldom/xmldom';
import { indexMusicXml, type IndexedScoreMeasure, type IndexedScoreNote } from './index.js';
import { measureTimeline } from './measure-timeline.js';
import { completeMeterDuration, declarationCopy, insertedMeasureDeclarations, measureDeclarations } from './measure-declarations.js';
import { continuation } from './rhythm-edit.js';
import { indexScoreTies, assertUnambiguousTie } from './ties.js';
import { notationPosition, performancePosition } from './annotation-time.js';
import { globalControlsAt, playbackPasses } from './global-controls.js';
import { applyInsertGrace, captureInsertGrace } from './insert-measures-grace.js';
import { decimalText, rational } from './rhythm-time.js';
import { measureDivisions, movement, normalizeMeasureDivisions, restoreInheritedDivisions, setInitialDivisions } from './rhythm-xml.js';
import { appendOrderedNoteChild } from './operations.js';
import { appendElement, child, childElements, childText } from './xml.js';
import { ScoreError, type ScorePosition, type ScoreStructureEdit } from './types.js';
import { uiMessage, type UiMessageDescriptor } from '../i18n/ui-message.js';

export type InsertMeasures = Extract<ScoreStructureEdit,{ type: 'insert-measures' }>;
export interface InsertMeasuresEffect {
  boundaryBeat: string; durationBeats: string; endBeat: string;
  sourceSegments: { noteId: string; originalId: string }[];
  cursor: ScorePosition;
}
const fail = (message: string | UiMessageDescriptor): never => { throw new ScoreError('invalid-edit',message); };
const rightBarline = (measure: Element) => childElements(measure,'barline').find(node => (node.getAttribute('location') ?? 'right') === 'right') ?? null;

/** Insert one shared score interval while retaining the original measures and event identities. */
export function insertScoreMeasures(document: Document, edit: InsertMeasures, bound: ReadonlyMap<string,string>): InsertMeasuresEffect {
  const index = indexMusicXml(document), timeline = measureTimeline(index);
  const selected = index.measures.filter(measure => measure.partId === edit.partId), count = edit.count ?? 1;
  if (!selected.length || (edit.beforeMeasureIndex !== undefined && edit.beforeMeasureIndex > selected.length)) fail('Choose an existing measure boundary.');
  const position = edit.beforeMeasureIndex ?? timeline.spans.length;
  const chosen = measureDeclarations(selected, position, position === 0);
  if (edit.staff > chosen.staves) fail('Choose an existing score staff.');
  const time = chosen.time(edit.staff), complete = completeMeterDuration(time);
  const supplied=edit.durationBeats===undefined?undefined:rational(edit.durationBeats);
  const length=complete??supplied??new Fraction(0);
  if (length.compare(0) <= 0) fail('A free-meter insertion requires an exact positive duration.');
  if (complete && supplied && !supplied.equals(complete)) fail('The inserted duration must match the selected complete meter.');
  const boundary = timeline.sourceStarts[position] ?? timeline.spans.reduce((sum,value)=>sum.add(value),new Fraction(0));
  const duration = length.mul(count), end = timeline.spans.reduce((sum,value)=>sum.add(value),new Fraction(0)).add(duration);
  for(const part of index.view.parts) {
    let actual=new Fraction(0);
    for(const measure of index.measures.filter(value=>value.partId===part.id)) {
      const shared=timeline.sourceStarts[measure.measureIndex]!;
      if(measure.element.getAttribute('non-controlling')==='yes') {
        if(!actual.equals(shared))fail(uiMessage('The asynchronous boundary in part {part}, measure {measure} requires a shared-time alignment.',{part:measure.partId,measure:measure.measureIndex+1}));
      } else actual=shared;
      actual=actual.add(measure.span);
    }
  }
  const globalAt = (note: IndexedScoreNote) => {
    const measure = timeline.measureMap.get(JSON.stringify([note.view.partId,note.view.measureIndex]))!;
    return timeline.sourceStarts[measure.measureIndex]!.add(new Fraction(note.view.at).sub(measure.start));
  };
  const graceGroups = captureInsertGrace(index,boundary);
  const tieIndex = indexScoreTies([...index.notes.values()].filter(note=>!bound.has(note.view.id))), sourceSegments: InsertMeasuresEffect['sourceSegments'] = [];
  const boundGroups=new Map<string,IndexedScoreNote[]>();
  for(const [id,source] of bound) {const group=boundGroups.get(source)??[];group.push(index.notes.get(id)!);boundGroups.set(source,group);}
  const crossing = [...new Set(tieIndex.groups.values()),...boundGroups.values()].flatMap(group => {
    const sorted = [...group].sort((a,b)=>globalAt(a).compare(globalAt(b))), first = sorted[0]!, last = sorted.at(-1)!;
    if (first.view.grace || first.view.kind === 'rest' || globalAt(first).compare(boundary) >= 0 || globalAt(last).add(last.view.duration).compare(boundary) <= 0) return [];
    assertUnambiguousTie(tieIndex,first.view.id);
    const left = sorted.filter(note => note.view.measureIndex < position).at(-1);
    return left && (bound.has(left.view.id)||childElements(left.element,'tie').some(tie=>tie.getAttribute('type')==='start')&&continuationPasses(left)?.length!==0) ? [left] : [];
  });
  const newLabels = labels(index.measures,position,count);
  const changes = captureOffsets(index.measures,timeline.sourceStarts);
  const byPart = new Map(index.view.parts.map(part => [part.id,index.measures.filter(measure=>measure.partId===part.id)]));
  const successor = new Map([...byPart].map(([id,measures])=>[id,measures[position]]));
  for (const measure of successor.values()) if (measure) restoreInheritedDivisions(measure);
  for (const [partId,measures] of byPart) {
    const body = measures[0]!.element.parentNode as Element;
    const declarations = measureDeclarations(measures,position,position===0);
    // Fill pre-existing gaps before changing the shared clock.
    for (let i=0;i<position;i++) {
      const old = measures[i], span = timeline.spans[i]!;
      if (!old) {
        const blank = appendElement(body,'measure'); blank.setAttribute('number',index.measures.find(value=>value.measureIndex===i)!.element.getAttribute('number')!);
        setInitialDivisions(blank,new Fraction(span.d)); movement(blank,null,new Fraction(0),span,new Fraction(span.d));
        if(span.equals(0))appendElement(appendElement(child(blank,'attributes')!,'time'),'senza-misura');
      } else if (old.span.compare(span)<0) {
        const divisions=measureDivisions(old,[span]);
        if (measures[i+1]) restoreInheritedDivisions(measures[i+1]!);
        normalizeMeasureDivisions(old,divisions);
        let cursor=old.entries.at(-1)?.after ?? new Fraction(0);
        const tails=[...index.notes.values()].filter(note=>note.view.partId===partId&&note.view.measureIndex===i&&new Fraction(note.view.at).add(note.view.duration).equals(old.start.add(old.span))&&childElements(note.element,'tie').some(tie=>tie.getAttribute('type')==='start'));
        for(const source of tails) {
          movement(old.element,rightBarline(old.element),cursor,old.span,divisions);
          const value=continued(source,span.sub(old.span),divisions);old.element.insertBefore(value,rightBarline(old.element));
          sourceSegments.push({noteId:value.getAttribute('id')!,originalId:source.view.id});cursor=span;
        }
        movement(old.element,rightBarline(old.element),cursor,span,divisions);
      }
    }
    const declarationPlan = insertedMeasureDeclarations(indexMusicXml(document).measures.filter(measure=>measure.partId===partId),position,time);
    const next=successor.get(partId);
    if (next&&declarationPlan.restore.length) {
      const restore=appendElement(next.element,'attributes'), first=childElements(next.element).find(element=>element!==restore&&!['print','bookmark','link'].includes(element.localName!)&&!(element.localName==='barline'&&element.getAttribute('location')==='left'))??null;
      for (const value of declarationPlan.restore) restore.appendChild(value);
      next.element.insertBefore(restore,first);
    }
    const sustained=crossing.filter(note=>note.view.partId===partId);
    let last: Element | undefined;
    for(let i=0;i<count;i++) {
      const measure=appendElement(body,'measure'); body.insertBefore(measure,next?.element ?? null);
      measure.setAttribute('number',newLabels[i]!); measure.setAttribute('implicit','no');
      const divisions=new Fraction(length.d); setInitialDivisions(measure,divisions);
      const attributes=child(measure,'attributes')!;
      if(i===0)for(const value of declarationPlan.setup)attributes.appendChild(value);
      if(position===0&&i===0)initializeControls(measure,measures,timeline.sourceStarts);
      const lanes=new Map<string,IndexedScoreNote[]>();
      for(const source of sustained) { const key=JSON.stringify([source.view.voice,source.view.staff]);const lane=lanes.get(key)??[];lane.push(source);lanes.set(key,lane); }
      for(const note of index.notes.values())if(note.view.partId===partId&&note.view.measureIndex===position&&note.view.grace) {
        const key=JSON.stringify([note.view.voice,note.view.staff]);if(!lanes.has(key))lanes.set(key,[]);
      }
      for(const group of graceGroups?.groups??[])for(const {source}of group.notes)if(source.view.partId===partId) {
        const key=JSON.stringify([source.view.voice,source.view.staff]);if(!lanes.has(key))lanes.set(key,[]);
      }
      for(let staff=1;staff<=declarations.staves;staff++) if(![...lanes.keys()].some(key=>(JSON.parse(key) as [string,number])[1]===staff)) lanes.set(JSON.stringify([String(staff),staff]),[]);
      let cursor=new Fraction(0);
      for(const [key,lane] of lanes) {
        const [voice,staff]=JSON.parse(key) as [string,number]; movement(measure,null,cursor,new Fraction(0),divisions);
        if(lane.length) for(const [n,source] of lane.entries()) {
          const value=continued(source, length,divisions); if(n) appendOrderedNoteChild(value,'chord'); measure.appendChild(value);
          sourceSegments.push({noteId:value.getAttribute('id')!,originalId:source.view.id});
        } else {
          const value=appendElement(measure,'note'); value.setAttribute('id',`ls-note-${randomUUID()}`); appendElement(value,'rest').setAttribute('measure','yes');
          appendElement(value,'duration',decimalText(length.mul(divisions)));appendElement(value,'voice',voice);appendElement(value,'staff',String(staff));
        }
        cursor=length;
      }
      if(!lanes.size) movement(measure,null,new Fraction(0),length,divisions);
      last=measure;
    }
    if(!next&&last) {
      const bar=rightBarline(measures.at(-1)!.element);
      if(bar&&childText(bar,'bar-style')==='light-heavy'&&!child(bar,'repeat')&&!child(bar,'ending')) last.appendChild(bar);
    }
  }
  restoreOffsets(document,changes,boundary,duration);
  applyInsertGrace(document,graceGroups);
  const voice=edit.voice ?? '1';
  return {boundaryBeat:boundary.toFraction(),durationBeats:duration.toFraction(),endBeat:end.toFraction(),sourceSegments,cursor:{partId:edit.partId,measureIndex:position,offset:'0',voice,staff:edit.staff}};
}

/** Initial playback declarations retain their repeat conditions and staff scope. */
function initializeControls(target:Element,measures:IndexedScoreMeasure[],starts:Fraction[]):void {
  for(const measure of measures)for(const entry of measure.entries) {
    if(entry.node.nodeType!==1)continue;const owner=entry.node as Element;
    if(owner.namespaceURI!==measure.element.namespaceURI||!['direction','sound'].includes(owner.localName!))continue;
    const direction=owner.localName==='direction'?owner:undefined,sound=direction?child(direction,'sound'):owner;
    const base=starts[measure.measureIndex]!.add(entry.before);
    if(!performancePosition(sound??owner,base,entry.divisions,direction).equals(0))continue;
    const tempo=globalControlsAt(measure,entry).find(control=>control.key==='tempo');
    const meaningful=sound&&(Array.from(sound.attributes).some(attribute=>['tempo','dynamics','damper-pedal','soft-pedal','sostenuto-pedal'].includes(attribute.name))||childElements(sound,'midi-instrument').length);
    const pedals=direction?childElements(direction,'direction-type').flatMap(type=>childElements(type,'pedal')):[];
    if(!tempo&&!meaningful&&!pedals.length)continue;
    let parent=target;
    if(direction) {
      parent=appendElement(target,'direction');const type=appendElement(parent,'direction-type');
      if(pedals.length)for(const pedal of pedals)type.appendChild(declarationCopy(pedal));else appendElement(type,'words','');
      for(const name of ['voice','staff'])for(const element of childElements(direction,name))parent.appendChild(declarationCopy(element));
    }
    const copy=appendElement(parent,'sound');
    if(sound) {
      for(const name of ['tempo','dynamics','damper-pedal','soft-pedal','sostenuto-pedal','time-only'])if(sound.hasAttribute(name))copy.setAttribute(name,sound.getAttribute(name)!);
      for(const value of childElements(sound,'midi-instrument'))copy.appendChild(declarationCopy(value));
    }
    if(tempo?.event.type==='setTempo'&&!copy.hasAttribute('tempo'))copy.setAttribute('tempo',String(60000000/tempo.event.microsecondsPerBeat));
  }
}

function labels(measures: IndexedScoreMeasure[],before: number,count: number): string[] {
  const used=new Set(measures.map(value=>value.element.getAttribute('number')!)), anchor=measures.find(value=>value.measureIndex===before-1)?.element.getAttribute('number') ?? '0';
  const end=Math.max(...measures.map(value=>value.measureIndex))+1;
  const numeric=(before===0||before===end)&&/^[0-9]+$/u.test(anchor);
  const result: string[]=[];
  for(let i=0;i<count;i++) {
    const preferred=numeric?String(BigInt(anchor)+BigInt(i+1)):`${anchor}a${i+1}`;
    let value=preferred, suffix=1;while(used.has(value)) value=`${preferred}.${suffix++}`;
    used.add(value);result.push(value);
  }
  return result;
}

function continuationPasses(source: IndexedScoreNote): number[] | undefined {
  const note = playbackPasses(source.element.getAttribute('time-only'));
  const outgoing = childElements(source.element,'tie').filter(value=>value.getAttribute('type')==='start');
  const conditions = outgoing.map(value=>playbackPasses(value.getAttribute('time-only')));
  const tie = conditions.length && conditions.every(value=>value!==undefined) ? [...new Set(conditions.flatMap(value=>value!))] : undefined;
  return note && tie ? note.filter(pass=>tie.includes(pass)) : note ?? tie;
}
function continued(source: IndexedScoreNote,length: Fraction,divisions: Fraction): Element {
  const note=continuation(source.element);
  for(const ratio of childElements(note,'time-modification'))note.removeChild(ratio);
  appendOrderedNoteChild(note,'duration').textContent=decimalText(length.mul(divisions));
  const outgoing=childElements(source.element,'tie').filter(value=>value.getAttribute('type')==='start');
  const passes=continuationPasses(source);
  if(passes?.length) note.setAttribute('time-only',passes.join(','));
  else if(passes) note.setAttribute('dynamics','0');
  for(const type of ['stop','start']) {
    for(const original of outgoing) {const tie=appendOrderedNoteChild(note,'tie');tie.setAttribute('type',type);if(original.hasAttribute('time-only'))tie.setAttribute('time-only',original.getAttribute('time-only')!);}
    const marks=childElements(source.element,'notations').flatMap(value=>childElements(value,'tied')).filter(value=>value.getAttribute('type')==='start');
    for(const original of marks) { const tied=appendElement(child(note,'notations')??appendOrderedNoteChild(note,'notations'),'tied');tied.setAttribute('type',type);if(original.hasAttribute('number'))tied.setAttribute('number',original.getAttribute('number')!); }
  }
  return note;
}

interface OffsetChange { owner: Element; notation?: Fraction; sound?: Fraction; listening?: Fraction; standalone?: Fraction }
function captureOffsets(measures: IndexedScoreMeasure[],starts: Fraction[]): OffsetChange[] {
  const changes: OffsetChange[]=[];
  for(const measure of measures)for(const entry of measure.entries) {
    if(entry.node.nodeType!==1)continue;const owner=entry.node as Element;
    if(owner.namespaceURI!==measure.element.namespaceURI)continue;
    const base=starts[measure.measureIndex]!.add(entry.before);
    if(['direction','harmony'].includes(owner.localName!)) {
      const sound=child(owner,'sound'),listening=child(owner,'listening');
      changes.push({owner,notation:notationPosition(owner,base,entry.divisions),...(sound?{sound:performancePosition(sound,base,entry.divisions,owner)}:{}),...(listening?{listening:performancePosition(listening,base,entry.divisions,owner)}:{})});
    }else if(['sound','listening'].includes(owner.localName!))changes.push({owner,standalone:performancePosition(owner,base,entry.divisions)});
  }
  return changes;
}
function restoreOffsets(document: Document,changes: OffsetChange[],boundary: Fraction,duration: Fraction): void {
  const map=(at:Fraction)=>at.compare(boundary)>=0?at.add(duration):at;
  let index=indexMusicXml(document),starts=measureTimeline(index).sourceStarts;
  let entries=new Map(index.measures.flatMap(measure=>measure.entries.map(entry=>[entry.node,{entry,measure}] as const)));
  const extra=new Map<IndexedScoreMeasure,Fraction[]>();
  for(const change of changes) {
    const {entry,measure}=entries.get(change.owner)!,base=starts[measure.measureIndex]!.add(entry.before);
    const offsets=[change.notation,change.sound,change.listening,change.standalone].filter((value):value is Fraction=>value!==undefined).map(value=>map(value).sub(base));
    if(offsets.some(value=>value.mul(entry.divisions).d!==1n))extra.set(measure,[...extra.get(measure)??[],...offsets]);
  }
  for(const [measure,offsets] of extra) {
    const next=index.measures.find(value=>value.partId===measure.partId&&value.measureIndex===measure.measureIndex+1);if(next)restoreInheritedDivisions(next);
    normalizeMeasureDivisions(measure,measureDivisions(measure,offsets));
  }
  if(extra.size) {index=indexMusicXml(document);starts=measureTimeline(index).sourceStarts;entries=new Map(index.measures.flatMap(measure=>measure.entries.map(entry=>[entry.node,{entry,measure}] as const)));}
  for(const change of changes) {
    const {entry,measure}=entries.get(change.owner)!;const base=starts[measure.measureIndex]!.add(entry.before);
    const write=(owner:Element,at:Fraction)=>{
      const delta=map(at).sub(base),old=child(owner,'offset');if(!old&&delta.equals(0))return;
      const value=old??appendElement(owner,'offset');value.textContent=decimalText(delta.mul(entry.divisions));
      if(!old&&['direction','harmony'].includes(owner.localName!)) {
        const after=childElements(owner).find(node=>!['direction-type','root','numeral','function','kind','inversion','bass','degree','frame','offset'].includes(node.localName!));if(after)owner.insertBefore(value,after);
      }
    };
    if(change.notation)write(change.owner,change.notation);
    if(change.sound)write(child(change.owner,'sound')!,change.sound);
    if(change.listening)write(child(change.owner,'listening')!,change.listening);
    if(change.standalone)write(change.owner,change.standalone);
  }
}
