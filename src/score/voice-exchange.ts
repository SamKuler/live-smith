import Fraction from 'fraction.js';
import { uiMessage } from '../i18n/ui-message.js';
import { partLabelMessage, printedBeat } from './position-label.js';
import type { Document, Element } from '@xmldom/xmldom';
import { contextAt, indexMusicXml, type IndexedScoreMeasure, type IndexedScoreNote } from './index.js';
import { measureKey, measureTimeline } from './measure-timeline.js';
import { decimalText, rational, spellDuration } from './rhythm-time.js';
import { appendOrderedNoteChild } from './score-xml-structure.js';
import { voiceDirectionContext } from './voice-exchange-directions.js';
import { captureVoiceRelations, verifyVoiceSoundTies, voiceBoundaryError } from './voice-exchange-relations.js';
import { ScoreError, type ScoreEditFeedback, type ScoreVoiceExchange, type SoundTieSource, type NoteValue } from './types.js';
import { child, childElements, childText, replaceText, xmlAddressOwners, xmlReferenceTokens } from './xml.js';

type Index = ReturnType<typeof indexMusicXml>;
const staffKey = (partId:string, staff:number) => JSON.stringify([partId,staff]);

/** Resolve both endpoints on the shared written clock; the listed staves own the edit. */
export function voiceExchangeRange(index:Index, range:ScoreVoiceExchange['range'], clock=measureTimeline(index)) {
  const endpoint=(position:ScoreVoiceExchange['range']['start'])=>{
    const measure=clock.measureMap.get(measureKey(position.partId,position.measureIndex)), offset=rational(position.offset);
    if (!measure || offset.compare(0)<0 || offset.compare(measure.span)>0)
      throw new ScoreError('invalid-edit','Choose an existing measure and a beat within it.');
    return clock.start(measure).add(offset);
  };
  const start=endpoint(range.start), end=endpoint(range.end);
  if (end.compare(start)<=0) throw new ScoreError('invalid-edit','Choose a nonempty passage with its end after its start.');
  const staves=new Set<string>();
  for (const {partId,staff} of range.staves) {
    const key=staffKey(partId,staff);
    if (staves.has(key)) throw new ScoreError('invalid-edit','Choose each staff once.');
    const measures=index.measures.filter(m=>m.partId===partId && clock.start(m).compare(end)<0 && clock.start(m).add(m.span).compare(start)>0);
    if (!Number.isSafeInteger(staff) || staff<1 || !measures.length || measures.some(m=>{
      const offset=start.sub(clock.start(m)), left=offset.compare(0)<0?new Fraction(0):offset, right=end.sub(clock.start(m));
      return staff>contextAt(m,left,staff).staffCount || m.contexts.some(c=>c.at.compare(left)>0 && c.at.compare(right)<0 && staff>c.staffCount);
    }))
      throw new ScoreError('invalid-edit','Choose an existing staff in the passage.');
    staves.add(key);
  }
  if (!staves.size) throw new ScoreError('invalid-edit','Choose at least one staff for the passage.');
  return {clock,start,end,staves};
}

export function writeVoice(element:Element, voice:string) {
  const field=child(element,'voice') ?? appendOrderedNoteChild(element,'voice');
  replaceText(field,voice);
}

/** Splitting is reserved for cursor spans and structurally plain rests. Authored references keep a whole owner. */
export function plainVoiceSpace(element:Element):boolean {
  const rest=element.localName==='note';
  if (Array.from(element.attributes).some(a=>a.name!=='id' && !(rest && a.name==='print-object' && a.value==='no'))) return false;
  const allowed=rest?['rest','duration','voice','type','dot','staff']:['duration','voice','staff'];
  return Array.from(element.childNodes).every(n=>{
    if(n.nodeType===3)return !n.nodeValue?.trim();
    if(n.nodeType!==1)return false;
    const c=n as Element;
    return c.namespaceURI===element.namespaceURI && allowed.includes(c.localName!) && !childElements(c).length &&
      Array.from(c.attributes).every(a=>c.localName==='rest' && a.name==='measure') &&
      Array.from(c.childNodes).every(node=>node.nodeType===3 || node.nodeType===4);
  });
}

function exchangeContext(document:Document, soundTieSource: (note: IndexedScoreNote) => SoundTieSource | undefined) {
  const index=indexMusicXml(document),clock=measureTimeline(index),directions=voiceDirectionContext(index);
  let relations:ReturnType<typeof captureVoiceRelations>|undefined,scope:string;
  return {document,index,clock,directions,soundTieSource,capture(parts:ReadonlySet<string>){
    const key=JSON.stringify([...parts].sort());
    if(!relations || scope!==key){relations=captureVoiceRelations(index,directions,parts);scope=key;}
    return relations;
  }};
}

export function exchangeVoices(document:Document, edit:ScoreVoiceExchange, soundTieSource: (note:IndexedScoreNote)=>SoundTieSource|undefined):ScoreEditFeedback {
  return applyExchange(exchangeContext(document,soundTieSource),edit);
}

/** A form ticket owns one private original. Each preview validates its candidate and restores that original. */
export function createVoiceExchangePreview(index:Index, sources?: Readonly<Record<string,SoundTieSource>>) {
  const original=index.measures[0]!.element.ownerDocument!;
  const byId = new Map(Object.entries(sources ?? {}));
  const context=exchangeContext(original.cloneNode(true) as Document, note => byId.get(note.view.id));
  return {
    range:(range:ScoreVoiceExchange['range'])=>voiceExchangeRange(context.index,range,context.clock),
    inspect(edit:ScoreVoiceExchange) {
      const restore:(()=>void)[]=[];
      try{return applyExchange(context,edit,restore);}
      finally{for(const undo of restore.reverse())undo();}
    },
  };
}
function restoreChildren(target:Element,original:Element) {
  while(target.firstChild)target.removeChild(target.firstChild);
  for(const node of Array.from(original.childNodes))target.appendChild(node.cloneNode(true));
}
function applyExchange(context:ReturnType<typeof exchangeContext>,edit:ScoreVoiceExchange,restore?:(()=>void)[]):ScoreEditFeedback {
  const {document,index}=context,{clock,start,end,staves}=voiceExchangeRange(index,edit.range,context.clock),[a,b]=edit.voices;
  if (!a || !b || a.trim()!==a || b.trim()!==b || a===b)
    throw new ScoreError('invalid-edit','Choose two different voice labels.');
  const other=(voice:string)=>voice===a?b:a, matches=(voice:string)=>voice===a || voice===b;
  const within=(at:Fraction)=>at.compare(start)>=0 && at.compare(end)<0;
  const changes:{element:Element;voice:string;partId:string}[]=[], splits:{element:Element;measure:IndexedScoreMeasure;at:Fraction;end:Fraction;divisions:Fraction;voice:string;note?:IndexedScoreNote}[]=[];
  const selection:string[]=[];
  for(const note of index.notes.values()) {
    const v=note.view;
    if (!matches(v.voice) || !staves.has(staffKey(v.partId,v.staff))) continue;
    const measure=clock.measureMap.get(measureKey(v.partId,v.measureIndex))!, at=clock.at(measure,new Fraction(v.at)), stop=at.add(v.duration);
    if (v.grace ? !within(at) : at.compare(end)>=0 || stop.compare(start)<=0) continue;
    if (at.compare(start)<0 || stop.compare(end)>0) {
      if(v.kind!=='rest') voiceBoundaryError(index,'note duration',[note]);
      splits.push({element:note.element,measure,at,end:stop,divisions:new Fraction(note.divisions),voice:v.voice,note});
    } else {changes.push({element:note.element,voice:other(v.voice),partId:v.partId});selection.push(v.id);}
  }
  for(const measure of index.measures) for(const entry of measure.entries) {
    if(entry.node.nodeType!==1)continue;
    const element=entry.node as Element;
    if(element.namespaceURI!==measure.element.namespaceURI || element.localName!=='forward')continue;
    const voice=childText(element,'voice'), staff=Number(childText(element,'staff')??1);
    if(!voice || !matches(voice) || !staves.has(staffKey(measure.partId,staff)))continue;
    const at=clock.start(measure).add(entry.before), stop=clock.start(measure).add(entry.after);
    if(at.compare(end)>=0 || stop.compare(start)<=0)continue;
    if(at.compare(start)<0 || stop.compare(end)>0) splits.push({element,measure,at,end:stop,divisions:entry.divisions,voice});
    else changes.push({element,voice:other(voice),partId:measure.partId});
  }
  for(const direction of index.annotations.directions) {
    const {voice,staff,partId}=direction.view.position;
    const at=clock.start(direction.measure).add(direction.view.position.offset);
    if(!voice || !matches(voice) || !within(at))continue;
    const owners=context.directions.owners.get(direction)??[];
    const knownStaves=context.directions.staffOwners.get(direction)!;
    if(staff===null && knownStaves.size) {
      const selected=[...knownStaves].filter(value=>staves.has(staffKey(partId,value)));
      if(!selected.length)continue;
      if(selected.length!==knownStaves.size)voiceBoundaryError(index,'voice direction',owners,direction,
        [...knownStaves].map(value=>({...direction.view.position,staff:value})));
    } else {
      const candidates=staff===null?Array.from({length:contextAt(direction.measure,new Fraction(direction.view.position.offset),1).staffCount},(_,i)=>i+1):[staff];
      if(!candidates.some(value=>staves.has(staffKey(partId,value))))continue;
      if(!candidates.every(value=>staves.has(staffKey(partId,value)))) {
        throw new ScoreError('invalid-edit',uiMessage('Choose all staves for the voice direction in {part}, {position}, or give the direction an explicit staff.',{part:partLabelMessage(index.view.parts,partId),position:printedBeat(index,direction.view.position)}));
      }
    }
    changes.push({element:direction.element,voice:other(voice),partId});
  }
  if(!changes.length && !splits.length)return {selection:[]};
  const parts=new Set([...changes.map(change=>change.partId),...splits.map(split=>split.measure.partId)]);
  const changedNotes=new Set([...selection,...splits.flatMap(split=>split.note?[split.note.view.id]:[])]);
  verifyVoiceSoundTies(index,clock,new Map(selection.map(id=>[id,other(index.notes.get(id)!.view.voice)])),context.soundTieSource);
  const verify=context.capture(parts);
  const referenced=new Set<string>(), ids=new Set<string>();
  if(splits.length) {
    for (const {view} of index.annotations.annotations) if (view.kind==='figured-bass') referenced.add(view.noteId);
    const elements=Array.from(document.getElementsByTagName('*'));
    for(const id of xmlAddressOwners(elements).keys())ids.add(id);
    for(const node of elements)for(const attr of Array.from(node.attributes))for(const ref of xmlReferenceTokens(node,attr))referenced.add(ref.id);
  }
  let serial=0;
  const newId=()=>{let id:string;do{id=`ls-voice-segment-${++serial}`;}while(ids.has(id));ids.add(id);return id;};
  // Plan every split before touching a node; durations keep their existing divisions.
  const segments=splits.map(split=>{
    const positions=[split.at,split.end].map(at=>({partId:split.measure.partId,measureIndex:split.measure.measureIndex,staff:Number(childText(split.element,'staff')??1),offset:at.sub(clock.start(split.measure)).toFraction()}));
    if(!plainVoiceSpace(split.element) || referenced.has(split.element.getAttribute('id')!))
      voiceBoundaryError(index,split.note?'rest with attached MusicXML':'forward with attached MusicXML',split.note?[split.note]:[],undefined,positions);
    const cuts=[split.at,...[start,end].filter(p=>p.compare(split.at)>0 && p.compare(split.end)<0),split.end];
    try {
      const pieces:{at:Fraction;beats:Fraction;value?:NoteValue;dots?:number}[]=cuts.slice(0,-1).flatMap((at,i)=>split.note ? spellDuration(at.sub(clock.start(split.measure)),cuts[i+1]!.sub(clock.start(split.measure)),split.measure.meterGroups).map(s=>({at:clock.start(split.measure).add(s.at),beats:s.beats,value:s.value,dots:s.dots})) : [{at,beats:cuts[i+1]!.sub(at)}]);
      return {split,pieces:pieces.map(piece=>({...piece,duration:decimalText(piece.beats.mul(split.divisions))}))};
    }catch(reason) {
      if(!(reason instanceof ScoreError))throw reason;
      voiceBoundaryError(index,split.note?'rest duration':'forward duration',split.note?[split.note]:[],undefined,positions);
    }
  });
  for(const {element,voice} of changes) {
    if(restore) {
      const field=child(element,'voice'),original=field?.cloneNode(true) as Element|undefined;
      restore.push(()=>{const current=child(element,'voice')!;if(original)element.replaceChild(original,current);else element.removeChild(current);});
    }
    writeVoice(element,voice);
  }
  for(const {split,pieces} of segments) {
    const template=split.element.cloneNode(true) as Element, parent=split.element.parentNode!, after=split.element.nextSibling,added:Element[]=[];
    restore?.push(()=>{for(const node of added)parent.removeChild(node);restoreChildren(split.element,template);});
    for(const [i,piece] of pieces.entries()) {
      const node=i===0?split.element:template.cloneNode(true) as Element;
      if(i>0) { if(split.note){node.setAttribute('id',newId());changedNotes.add(node.getAttribute('id')!);}else node.removeAttribute('id');parent.insertBefore(node,after);added.push(node); }
      replaceText(child(node,'duration')!,piece.duration);writeVoice(node,within(piece.at)?other(split.voice):split.voice);
      if(piece.value) {
        child(node,'rest')!.removeAttribute('measure');
        replaceText(child(node,'type')??appendOrderedNoteChild(node,'type'),piece.value!);
        for(const dot of childElements(node,'dot'))node.removeChild(dot);
        for(let dot=0;dot<piece.dots!;dot++)appendOrderedNoteChild(node,'dot');
        if(within(piece.at))selection.push(node.getAttribute('id')!);
      }
    }
  }
  const candidate=indexMusicXml(document);
  verify(candidate,changedNotes);
  const first=selection.map(id=>candidate.notes.get(id)!).sort((x,y)=>new Fraction(x.view.at).compare(y.view.at))[0];
  return {selection,...(first?{cursor:{partId:first.view.partId,measureIndex:first.view.measureIndex,offset:new Fraction(first.view.at).sub(clock.measureMap.get(measureKey(first.view.partId,first.view.measureIndex))!.start).toFraction(),staff:first.view.staff,voice:first.view.voice}}:{})};
}
