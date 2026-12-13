import Fraction from 'fraction.js';
import { readMeterGroups } from './declaration-index.js';
import { midiMeter } from './meter-projection.js';
import { randomUUID } from 'node:crypto';
import type { Document, Element } from '@xmldom/xmldom';
import { indexMusicXml, type IndexedScoreMeasure, type IndexedScoreNote } from './index.js';
import { measureTimeline, type MeasureTimeline } from './measure-timeline.js';
import { completeMeterDuration, declarationCopy, insertedMeasureDeclarations, measureDeclarations, writeMeasureSetup } from './measure-declarations.js';
import { alignScoreBoundary, continuationPasses, continuesAcrossBoundary, continueSound } from './measure-structure.js';
import { indexScoreTies, assertUnambiguousTie } from './ties.js';
import { notationPosition, performancePosition } from './annotation-time.js';
import { globalControlsAt } from './global-controls.js';
import { applyInsertGrace, captureInsertGrace } from './insert-measures-grace.js';
import { decimalText, rational } from './rhythm-time.js';
import { attributesAt } from './declaration-edit.js';
import { rescaleTimedElement, measureDivisions, movement, normalizeMeasureDivisions, restoreInheritedDivisions, setInitialDivisions } from './rhythm-xml.js';
import { appendOrderedNoteChild } from './operations.js';
import { appendElement, child, childElements, childText } from './xml.js';
import { ScoreError, type ScorePosition, type ScoreStructureEdit } from './types.js';
import { type UiMessageDescriptor } from '../i18n/ui-message.js';

export type InsertMeasures = Extract<ScoreStructureEdit,{ type: 'insert-measures' }>;
export interface InsertMeasuresEffect {
  boundaryBeat: string; durationBeats: string; endBeat: string;
  sourceSegments: { noteId: string; originalId: string }[];
  cursor: ScorePosition;
}
const newId = () => `ls-note-${randomUUID()}`;

const fail = (message: string | UiMessageDescriptor): never => { throw new ScoreError('invalid-edit',message); };
const rightBarline = (measure: Element) => childElements(measure,'barline').find(node => (node.getAttribute('location') ?? 'right') === 'right') ?? null;

/** Insert one shared score interval while retaining the original measures and event identities. */
export function insertScoreMeasures(document: Document, edit: InsertMeasures, bound: ReadonlyMap<string,string>, extensionSpan?: Fraction): InsertMeasuresEffect {
  let index = indexMusicXml(document), timeline = measureTimeline(index);
  const selected = index.measures.filter(measure => measure.partId === edit.partId), count = edit.count ?? 1;
  if (!selected.length || (edit.beforeMeasureIndex !== undefined && edit.beforeMeasureIndex > selected.length)) fail('Choose an existing measure boundary.');
  const position = edit.beforeMeasureIndex ?? selected.length;
  const chosen = measureDeclarations(selected, position, position === 0);
  if (edit.staff > chosen.staves) fail('Choose an existing score staff.');
  const time = chosen.time(edit.staff), complete = completeMeterDuration(time);
  if (!extensionSpan && time && complete && !midiMeter(readMeterGroups(time)!)) fail('MIDI export cannot represent this meter.');
  const supplied=edit.durationBeats===undefined?undefined:rational(edit.durationBeats);
  const length=extensionSpan??complete??supplied??new Fraction(0);
  if (length.compare(0) <= 0) fail('A free-meter insertion requires an exact positive duration.');
  if (complete && supplied && !supplied.equals(complete)) fail('The inserted duration must match the selected complete meter.');
  const boundary = edit.beforeMeasureIndex===undefined ? timeline.scoreEnd : selected[position] ? timeline.start(selected[position]!) : timeline.rightBoundary(selected.at(-1)!);
  const duration = length.mul(count), end = timeline.scoreEnd.add(duration);
  const changes = captureOffsets(index.measures,timeline);
  const graceGroups = captureInsertGrace(index,boundary);
  const aligned=alignScoreBoundary(newId,document,boundary,position===selected.length,selected[position]);
  const bindings=new Map(bound);
  for(const segment of aligned.segments){const source=bindings.get(segment.originalId);if(source)bindings.set(segment.noteId,source);}
  bound=bindings;
  index=indexMusicXml(document);timeline=measureTimeline(index);
  const globalAt = (note: IndexedScoreNote) => {
    const measure = timeline.measureMap.get(JSON.stringify([note.view.partId,note.view.measureIndex]))!;
    return timeline.at(measure,new Fraction(note.view.at));
  };
  const tieIndex = indexScoreTies([...index.notes.values()].filter(note=>!bound.has(note.view.id))), sourceSegments: InsertMeasuresEffect['sourceSegments'] = [...aligned.segments];
  const boundGroups=new Map<string,IndexedScoreNote[]>();
  for(const [id,source] of bound) {const group=boundGroups.get(source)??[];group.push(index.notes.get(id)!);boundGroups.set(source,group);}
  const crossing = [...new Set(tieIndex.groups.values()),...boundGroups.values()].flatMap(group => {
    const sorted = [...group].sort((a,b)=>globalAt(a).compare(globalAt(b))), first = sorted[0]!, last = sorted.at(-1)!;
    if (first.view.grace || first.view.kind === 'rest' || globalAt(first).compare(boundary) >= 0 || globalAt(last).add(last.view.duration).compare(boundary) <= 0) return [];
    assertUnambiguousTie(tieIndex,first.view.id);
    const left = sorted.filter(note => globalAt(note).compare(boundary)<0).at(-1);
    return left && (bound.has(left.view.id)||continuesAcrossBoundary(left)&&(left.view.cue||continuationPasses(left)?.length!==0)) ? [left] : [];
  });
  const newLabels = labels(index.measures,position,count);
  const byPart = new Map(index.view.parts.map(part => [part.id,index.measures.filter(measure=>measure.partId===part.id)]));
  const successor = new Map([...byPart].map(([id,measures])=>[id,measures[aligned.positions.get(id)!]]));
  for (const measure of successor.values()) if (measure) restoreInheritedDivisions(measure);
  for (const [partId,measures] of byPart) {
    const position=aligned.positions.get(partId)!;
    const body = measures[0]!.element.parentNode as Element;
    const declarations = measureDeclarations(measures,position,position===0);
    // Automatic continuation inherits every staff and the shared clock. Only explicit
    // bar insertion borrows the selected staff's signature for a temporary interval.
    const declarationPlan = extensionSpan ? {setup:[],restore:[]} :
      insertedMeasureDeclarations(indexMusicXml(document).measures.filter(measure=>measure.partId===partId),position,time);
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
      if(i===0)writeMeasureSetup(attributes,declarationPlan.setup);
      if(position===0&&i===0)initializeControls(measure,measures,timeline);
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
          const value=continueSound(newId,source, length,divisions); if(n) appendOrderedNoteChild(value,'chord'); measure.appendChild(value);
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
  restoreOffsets(document,changes,at=>at.compare(boundary)>=0?at.add(duration):at);
  applyInsertGrace(document,graceGroups);
  const voice=edit.voice ?? '1';
  return {boundaryBeat:boundary.toFraction(),durationBeats:duration.toFraction(),endBeat:end.toFraction(),sourceSegments,cursor:{partId:edit.partId,measureIndex:aligned.positions.get(edit.partId)!,offset:'0',voice,staff:edit.staff}};
}

/** Initial playback declarations retain their repeat conditions and staff scope. */
function initializeControls(target:Element,measures:IndexedScoreMeasure[],timeline:MeasureTimeline):void {
  for(const measure of measures)for(const entry of measure.entries) {
    if(entry.node.nodeType!==1)continue;const owner=entry.node as Element;
    if(owner.namespaceURI!==measure.element.namespaceURI||!['direction','sound'].includes(owner.localName!))continue;
    const direction=owner.localName==='direction'?owner:undefined,sound=direction?child(direction,'sound'):owner;
    const base=timeline.start(measure).add(entry.before);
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

interface OffsetChange { partId:string; owner: Element; notation?: Fraction; sound?: Fraction; listening?: Fraction; standalone?: Fraction }
export function captureOffsets(measures: IndexedScoreMeasure[],timeline: MeasureTimeline): OffsetChange[] {
  const changes: OffsetChange[]=[];
  for(const measure of measures)for(const entry of measure.entries) {
    if(entry.node.nodeType!==1)continue;const owner=entry.node as Element;
    if(owner.namespaceURI!==measure.element.namespaceURI)continue;
    const base=timeline.start(measure).add(entry.before);
    if(['direction','harmony'].includes(owner.localName!)) {
      const sound=child(owner,'sound'),listening=child(owner,'listening');
      changes.push({partId:measure.partId,owner,notation:notationPosition(owner,base,entry.divisions),...(sound?{sound:performancePosition(sound,base,entry.divisions,owner)}:{}),...(listening?{listening:performancePosition(listening,base,entry.divisions,owner)}:{})});
    }else if(['sound','listening'].includes(owner.localName!))changes.push({partId:measure.partId,owner,standalone:performancePosition(owner,base,entry.divisions)});
  }
  return changes;
}
export function restoreOffsets(document: Document,changes: OffsetChange[],map:(at:Fraction)=>Fraction, relocate=false): void {
  if(!changes.length)return;
  let index=indexMusicXml(document),timeline=measureTimeline(index);
  let entries=new Map(index.measures.flatMap(measure=>measure.entries.map(entry=>[entry.node,{entry,measure}] as const)));
  if(relocate)for(const change of changes) {
    const at=map(change.notation??change.standalone!), old=entries.get(change.owner)!;
    const destination=timeline.locate(change.partId,at);
    if(destination.kind!=='measure' || destination.measure===old.measure)continue;
    const m=destination.measure, next=timeline.measureMap.get(JSON.stringify([m.partId,m.measureIndex+1]));
    const anchor=attributesAt(m,destination.offset,next);
    anchor.parentNode!.insertBefore(change.owner,anchor.nextSibling);
    index=indexMusicXml(document);timeline=measureTimeline(index);
    entries=new Map(index.measures.flatMap(measure=>measure.entries.map(entry=>[entry.node,{entry,measure}] as const)));
    rescaleTimedElement(change.owner,old.entry.divisions,entries.get(change.owner)!.entry.divisions);
  }
  const extra=new Map<IndexedScoreMeasure,Fraction[]>();
  for(const change of changes) {
    const {entry,measure}=entries.get(change.owner)!,base=timeline.start(measure).add(entry.before);
    const offsets=[change.notation,change.sound,change.listening,change.standalone].filter((value):value is Fraction=>value!==undefined).map(value=>map(value).sub(base));
    if(offsets.some(value=>value.mul(entry.divisions).d!==1n))extra.set(measure,[...extra.get(measure)??[],...offsets]);
  }
  for(const [measure,offsets] of extra) {
    const next=index.measures.find(value=>value.partId===measure.partId&&value.measureIndex===measure.measureIndex+1);if(next)restoreInheritedDivisions(next);
    normalizeMeasureDivisions(measure,measureDivisions(measure,offsets));
  }
  if(extra.size) {index=indexMusicXml(document);timeline=measureTimeline(index);entries=new Map(index.measures.flatMap(measure=>measure.entries.map(entry=>[entry.node,{entry,measure}] as const)));}
  for(const change of changes) {
    const {entry,measure}=entries.get(change.owner)!;const base=timeline.start(measure).add(entry.before);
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
