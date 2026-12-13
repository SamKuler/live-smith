import { ensureInitialAttributes, measureDivisions, normalizeMeasureDivisions, restoreInheritedDivisions } from './rhythm-xml.js';
import { isTupletMark } from './rhythm-tuplets.js';
import { figuredBassLines } from './figured-bass.js';
import { isNoteSpanMark, spanKind } from './symbol-span-index.js';
import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import type { indexMusicXml, IndexedScoreMeasure } from './index.js';
import { measureKey, measureTimeline } from './measure-timeline.js';
import { appendElement, child, childElements, childText } from './xml.js';
import type { ScoreLayout } from './types.js';

type Index = ReturnType<typeof indexMusicXml>;
type Settings = NonNullable<ScoreLayout['multiMeasureRests']>;
type Column = IndexedScoreMeasure[];
export type RestRange = Column[];
const key = (measure: IndexedScoreMeasure) => measureKey(measure.partId,measure.measureIndex);
const simple = (element:Element, attributes:readonly string[]) =>
  Array.from(element.attributes).every(attribute=>attributes.includes(attribute.name) || attribute.namespaceURI==='http://www.w3.org/2000/xmlns/');
const only = (element:Element,names:readonly string[]) =>
  childElements(element).every(value=>value.namespaceURI===element.namespaceURI && names.includes(value.localName!));

const movements=['forward','backup'];

function meterDuration(measure:IndexedScoreMeasure) {
  return measure.meterGroups?.reduce((sum,meter)=>sum.add(new Fraction(meter.beats).mul(4).div(meter.beatType)),new Fraction(0));
}

function silentBar(measure:IndexedScoreMeasure) {
  const {element,span}=measure;
  if (element.getAttribute('implicit')==='yes' || !simple(element,['number','id','implicit','non-controlling','width'])) return false;
  if (!meterDuration(measure)?.equals(span) || span.compare(0)<=0) return false;
  const voices=new Map<string,Fraction>();
  for (const entry of measure.entries) {
    if (entry.node.nodeType!==1) continue;
    const el=entry.node as Element;
    if (el.namespaceURI!==element.namespaceURI) return false;
    if (movements.includes(el.localName!)) {
      if (!only(el,['duration','voice','staff']) || !simple(el,[])) return false;
      continue;
    }
    switch (el.localName) {
      case 'attributes':
        if (!childElements(el).every(value=>{
          if (value.namespaceURI!==el.namespaceURI) return false;
          if (value.localName==='divisions') return true;
          if (value.localName==='measure-style') return only(value,['multiple-rest']);
          return measure.measureIndex===0 && entry.before.equals(0) && ['time','key','clef','staves','staff-details','transpose'].includes(value.localName!);
        })) return false;
        break;
      case 'print':
        if (!entry.before.equals(0) || !simple(el,['new-page','new-system']) || childElements(el).length) return false;
        break;
      case 'barline':
        if (el.getAttribute('location')==='middle' || !simple(el,['location','id']) || !only(el,['bar-style']) || child(el,'bar-style') && (childText(el,'bar-style')!=='regular' || !simple(child(el,'bar-style')!,['id']))) return false;
        break;
      case 'note': {
        const rest=child(el,'rest');
        if (!rest || !simple(el,['id']) || !only(el,['rest','duration','voice','type','dot','staff']) || !simple(rest,['measure']) || childElements(rest).length) return false;
        if (childElements(el).some(value=>value!==rest && (!simple(value,[]) || childElements(value).length))) return false;
        const voice=JSON.stringify([childText(el,'staff')??'1',childText(el,'voice')??'1']);
        if (!(voices.get(voice)??new Fraction(0)).equals(entry.before)) return false;
        voices.set(voice,entry.after);
        break;
      }
      default: return false;
    }
  }
  return [...voices.values()].every(end=>end.equals(span));
}

const otherPrintedLines=new Set(['bracket','dashes','tie','principal-voice','grouping','slash','measure-repeat','beat-repeat']);
export function* printedLineRanges(bars:readonly IndexedScoreMeasure[]) {
  for (const line of figuredBassLines(bars)) {
    yield { kind:'figured-bass', first:line[0]!.bar, last:line.at(-1)!.bar, paired:true, supplementary:false };
  }
  const spans=new Map<string,{kind:string; opens:{bar:IndexedScoreMeasure;explicit:boolean}[]}>();
  for(const bar of bars) {
    for(const entry of bar.entries) {
      if(entry.node.nodeType!==1) continue;
      const el=entry.node as Element;
      if (el.localName==='figured-bass') continue;
      for(const node of [el,...Array.from(el.getElementsByTagName('*'))]) {
        const kind=node.localName!;
        if (!spanKind(node) && !isNoteSpanMark(node) && !isTupletMark(node) && !otherPrintedLines.has(kind)) continue;
        const type=node.getAttribute('type');
        if (!type || !['start','stop','continue','discontinue','resume','up','down','crescendo','diminuendo','sostenuto','change'].includes(type)) continue;
        const supplementary=otherPrintedLines.has(kind) && kind!=='tie' && node.namespaceURI===bar.element.namespaceURI;
        const key=JSON.stringify([node.namespaceURI,kind,node.getAttribute('number')??'1']);
        const stack=spans.get(key)??{kind,opens:[]};
        if (type==='stop' || type==='discontinue') {
          const opening=stack.opens.pop();
          yield {kind:stack.kind, first:opening?.bar??bars[0]!, last:bar, paired:opening?.explicit===true, supplementary};
        } else {
          if (type!=='change'&&type!=='continue') stack.opens.push({bar,explicit:true});
          else if (!stack.opens.length) stack.opens.push({bar:bars[0]!,explicit:false});
          spans.set(key,stack);
        }
      }
    }
  }
  for(const {kind,opens} of spans.values()) for(const start of opens)
    yield {kind,first:start.bar,last:bars.at(-1)!,paired:false,supplementary:false};
}

/** Keep the full lifetime of a printed line visible, including direction types outside the editable annotation catalog. */
function protectedBars(index:Index,clock:ReturnType<typeof measureTimeline>) {
  const blocked=new Set<IndexedScoreMeasure>();
  // Printed declarations follow score time, including changes in rewound voices.
  const staffTimes=new Map<string,boolean>();
  for (const {view} of index.declarations) if (view.kind==='time-signature')
    staffTimes.set(measureKey(view.partId,view.measureIndex),view.staff!==null);
  const byPart=new Map<string,IndexedScoreMeasure[]>();
  for (const bar of index.measures) {const bars=byPart.get(bar.partId)??[];bars.push(bar);byPart.set(bar.partId,bars);}
  for (const bars of byPart.values()) {
    const changes=new Int32Array(bars.length+1);
    const cover=(a:number,b:number)=>{
      const first=Math.min(a,b), after=Math.max(a,b)+1;
      changes[first]=changes[first]!+1;
      changes[after]=changes[after]!-1;
    };
    let localStaffTime=false;
    for (const bar of bars) {
      const i=bar.measureIndex;
      localStaffTime=staffTimes.get(key(bar))??localStaffTime;
      for (const entry of bar.entries) {
        if (entry.node.nodeType!==1) continue;
        const el=entry.node as Element;
        if (['direction','harmony','sound','listening','figured-bass'].includes(el.localName!)) {
          const offsets=[el,...childElements(el,'sound'),...childElements(el,'listening')].flatMap(node=>childElements(node,'offset'));
          for (const offset of offsets) {
            const at=clock.start(bar).add(entry.before).add(new Fraction(offset.textContent??'0').div(entry.divisions));
            if (at.compare(clock.start(bar))>=0 && at.compare(clock.start(bar).add(bar.span))<0) continue;
            const place=clock.locate(bar.partId,at);
            const target=place.kind==='measure'?place.measure:place.after??place.before;
            if (target) cover(i,target.measureIndex);
          }
        }
      }
      if (localStaffTime) blocked.add(bar);
    }
    for (const span of printedLineRanges(bars)) cover(span.first.measureIndex,span.last.measureIndex);
    let active=0;
    for (const bar of bars) {active+=changes[bar.measureIndex]!; if (active) blocked.add(bar);}
  }
  return blocked;
}

function markers(bar:IndexedScoreMeasure) {
  return childElements(bar.element,'attributes').flatMap(attrs=>childElements(attrs,'measure-style').flatMap(style=>childElements(style,'multiple-rest')));
}

/** Each compressed OSMD column must cover one complete source measure in every visible part. */
function alignedRestColumns(index:Index,clock:ReturnType<typeof measureTimeline>) {
  const blocked=protectedBars(index,clock);
  const aligned=new Map<string,Column>(), columnKey=(bar:IndexedScoreMeasure)=>
    JSON.stringify([clock.groupIndex(bar),clock.start(bar).toFraction(),bar.span.toFraction(),bar.meterGroups]);
  for (const bar of index.measures) {
    if (blocked.has(bar) || !silentBar(bar) || !clock.start(bar).add(bar.span).equals(clock.rightBoundary(bar))) continue;
    const k=columnKey(bar),group=aligned.get(k)??[]; group.push(bar);aligned.set(k,group);
  }
  return (bar:IndexedScoreMeasure)=>{
    const column=aligned.get(columnKey(bar));
    return column?.length===index.view.parts.length && column.includes(bar) ? column:undefined;
  };
}

export function excerptRestSplits(index:Index,clock:ReturnType<typeof measureTimeline>,settings:Settings,parts:ReadonlySet<string>) {
  if (settings.splitBefore.every(ref=>parts.has(ref.partId))) return settings.splitBefore;
  const column=alignedRestColumns(index,clock), selected=new Map<string,Settings['splitBefore'][number]>();
  for (const ref of settings.splitBefore) {
    const bar=clock.measureMap.get(measureKey(ref.partId,ref.measureIndex))!;
    const local=parts.has(ref.partId)?bar:column(bar)?.find(b=>parts.has(b.partId));
    if (local) selected.set(key(local),{partId:local.partId,measureIndex:local.measureIndex});
  }
  return [...selected.values()];
}

export function planRestRanges(index:Index,settings?:Settings,clock=measureTimeline(index)):RestRange[] {
  const columnAt=alignedRestColumns(index,clock), splits=new Set(settings?.splitBefore.map(ref=>measureKey(ref.partId,ref.measureIndex)));
  const runs:RestRange[]=[];
  let run:RestRange=[];
  for (const first of index.measures.filter(bar=>bar.partId===index.view.parts[0]!.id)) {
    const column=columnAt(first);
    if (!column || column[0]!==first) {run=[];continue;}
    const last=run.at(-1);
    const boundary=column.some((bar,p)=>splits.has(key(bar)) || childElements(bar.element,'print').some(print=>print.getAttribute('new-system')==='yes' || print.getAttribute('new-page')==='yes') ||
      last && (last[p]!.measureIndex+1!==bar.measureIndex || !clock.start(last[p]!).add(last[p]!.span).equals(clock.start(bar)) || JSON.stringify(last[p]!.meterGroups)!==JSON.stringify(bar.meterGroups)));
    if (!last || boundary) {run=[];runs.push(run);}
    run.push(column);
  }
  if (settings) return runs.filter(group=>group.length>=2);
  const ranges:RestRange[]=[];
  for (const group of runs) {
    const requests=group.flatMap((column,start)=>{
      const counts=column.flatMap(bar=>markers(bar).map(token=>{
        const text=token.textContent?.trim()??'';
        return /^\+?\d+$/u.test(text)?Number(text):NaN;
      }));
      return counts.length?[{start,counts}]:[];
    });
    let occupiedUntil=0;
    for (const [i,{start,counts}] of requests.entries()) {
      const count=counts[0]!, end=start+count;
      const overlapsPrior=start<occupiedUntil;
      for (const value of counts) if (Number.isSafeInteger(value)) occupiedUntil=Math.max(occupiedUntil,start+value);
      if (overlapsPrior || !Number.isSafeInteger(count) || count<2 || counts.some(value=>value!==count) || end>group.length) continue;
      if ((requests[i+1]?.start??group.length)<end) continue;
      ranges.push(group.slice(start,end));
    }
  }
  return ranges;
}

export interface RestStyleBaseline {
  partId:string;
  measureIndex:number;
  styles:{attr:number;xml:string;siblings:number;textOffset:number}[];
  addedAttributes:boolean;
  count:number|null;
}

/** Change only measure-style instructions; the individual rests and their IDs remain in the score. */
export function writeRestRanges(index:Index,ranges:readonly RestRange[],baseline?:RestStyleBaseline[]) {
  const heads=new Map(ranges.flatMap(range=>range[0]!.map(bar=>[bar,range.length] as const)));
  for (const bar of index.measures) {
    const attrs=childElements(bar.element,'attributes'), count=heads.get(bar);
    const styles:RestStyleBaseline['styles']=[];
    for (const [attr,attributes] of attrs.entries()) {
      let siblings=0, textOffset=0;
      for (const node of Array.from(attributes.childNodes)) {
        if (node.nodeType===3) {textOffset+=node.nodeValue!.length;continue;}
        if (node.nodeType===1) {
          const style=node as Element;
          const tokens=style.localName==='measure-style' && style.namespaceURI===attributes.namespaceURI ? childElements(style,'multiple-rest') : [];
          if (tokens.length) {
            if (baseline) styles.push({attr,siblings,textOffset,xml:style.toString()});
            for (const token of tokens) style.removeChild(token);
            if (!childElements(style).length) attributes.removeChild(style);
          }
        }
        siblings++;
        textOffset=0;
      }
    }
    let addedAttributes=false;
    if (count) {
      const attributes=ensureInitialAttributes(bar.element);
      addedAttributes=attributes!==attrs[0];
      appendElement(appendElement(attributes,'measure-style'),'multiple-rest',String(count));
    }
    if (count || styles.length) baseline?.push({partId:bar.partId,measureIndex:bar.measureIndex,styles,addedAttributes,count:count??null});
  }
}

/** Insert an independent rest at the zero origin of this bar's timing stream. */
export function materializeBarRest(index: Index, bar: IndexedScoreMeasure, principal?: { id: string; voice: string; staff: number }) {
  const before = childElements(bar.element).find(element => ['note', ...movements].includes(element.localName!) ||
    element.localName === 'barline' && element.getAttribute('location') !== 'left');
  const anchor = bar.entries.find(entry => entry.node === before), tail = bar.entries.at(-1);
  const finalDivisions = tail?.node.localName === 'attributes' ? childText(tail.node as Element, 'divisions') : undefined;
  const divisions = anchor?.divisions ?? (finalDivisions ? new Fraction(finalDivisions) : tail?.divisions ?? bar.divisions);
  let duration = bar.span.mul(divisions);
  if (duration.d !== 1n) {
    const units = measureDivisions(bar, [bar.span]);
    normalizeMeasureDivisions(bar, units);
    const next = index.measures.find(other => other.partId === bar.partId && other.measureIndex === bar.measureIndex + 1);
    if (next) restoreInheritedDivisions(next);
    duration = bar.span.mul(units);
  }
  const note = appendElement(bar.element, 'note'), rest = appendElement(note, 'rest');
  if (bar.element.getAttribute('implicit') !== 'yes' && meterDuration(bar)?.equals(bar.span)) rest.setAttribute('measure', 'yes');
  appendElement(note, 'duration', String(duration.n));
  if (principal) {
    note.setAttribute('id', principal.id);
    appendElement(note, 'voice', principal.voice);
    appendElement(note, 'staff', String(principal.staff));
  }
  if (before) {
    bar.element.insertBefore(note, before);
    const backup = appendElement(bar.element, 'backup');
    appendElement(backup, 'duration', String(duration.n));
    bar.element.insertBefore(backup, before);
  }
}

/** Empty MusicXML bars have an inherited duration which OSMD needs as an explicit rest. */
export function materializeSilentBars(index: Index, newId?: () => string) {
  for (const bar of index.measures) {
    if (!child(bar.element, 'note') && bar.span.compare(0) > 0 && meterDuration(bar)?.equals(bar.span) && bar.element.getAttribute('implicit') !== 'yes')
      materializeBarRest(index, bar, newId && { id: newId(), voice: '1', staff: 1 });
  }
}
