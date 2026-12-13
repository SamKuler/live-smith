import { notationPosition, performancePosition } from './annotation-time.js';
import Fraction from 'fraction.js';
import type { Element, Node } from '@xmldom/xmldom';
import type { indexMusicXml, IndexedScoreMeasure } from './index.js';
import { printedLineRanges } from './layout-rests.js';
import { playbackItinerary, soundNavigation, UnresolvedPlaybackTarget, writtenReturnEndings, type PlaybackItinerary } from './playback-traversal.js';
import { bindRepeatEndings,consecutiveEndings,repeatStructure,type RepeatMark } from './repeat-structure.js';
import { beamGroups } from './rhythm-beams.js';
import { inferredTupletRuns, markedTuplets } from './rhythm-tuplets.js';
import { spansIn } from './note-span-relations.js';
import { writtenTieBoundaries } from './ties.js';
import { stripTie } from './note-ties.js';
import { ScoreError } from './types.js';
import { uiMessage } from '../i18n/ui-message.js';
import { child, childElements, xmlAddressOwners, xmlReferenceTokens } from './xml.js';
import type { MeasureTimeline } from './measure-timeline.js';

type Index = ReturnType<typeof indexMusicXml>;
export interface ExcerptEntryNavigation {
  first:number;
  last:number;
  itinerary(timeline:MeasureTimeline):PlaybackItinerary;
}

export interface MeasureExcerpt { first: number; last: number; partIds: string[] }

export function checkExcerptRange(from: number, to: number, range: MeasureExcerpt, kind: string) {
  if (to < range.first || from > range.last || from >= range.first && to <= range.last) return;
  throw new ScoreError('invalid-edit', uiMessage('Include bars {first}–{last} in score order to retain {kind}.',
    { first: from + 1, last: to + 1, kind: uiMessage(kind) }));
}

export function excerptRelations(index: Index, clock: MeasureTimeline, range: MeasureExcerpt, kept: Set<IndexedScoreMeasure>) {
  const group = (partId: string, measure: number) => clock.groupIndex(clock.measureMap.get(JSON.stringify([partId, measure]))!);
  const parts = new Set(range.partIds);
  const check = (kind: string, positions: number[]) => {
    if (positions.length) checkExcerptRange(Math.min(...positions), Math.max(...positions), range, kind);
  };
  for (const { view } of index.annotations.annotations) {
    if (parts.has(view.position.partId) && view.kind!=='tie' && 'endpoints' in view)
      check(view.kind, view.endpoints.map(e => group(e.position.partId, e.position.measureIndex)));
  }
  for (const span of spansIn(index).spans) {
    if (!parts.has(span.endpoints[0]!.note.view.partId)) continue;
    check(span.kind, [...span.endpoints.map(e => group(e.note.view.partId, e.note.view.measureIndex)),
      ...(span.fixed ?? []).map(e => group(e.partId, e.measureIndex))]);
  }
  for (const part of parts) for (const line of printedLineRanges(index.measures.filter(m=>m.partId===part))) {
    if (line.paired && line.supplementary) check(line.kind,[clock.groupIndex(line.first),clock.groupIndex(line.last)]);
  }
  const explicitlyGrouped=new Set<string>();
  for (const tuplet of markedTuplets(index.notes.values()).values()) {
    if (tuplet.stop) for(const member of tuplet.notes) explicitlyGrouped.add(member.view.id);
    if (parts.has(tuplet.view.partId)) check('tuplet', tuplet.notes.map(n => group(n.view.partId, n.view.measureIndex)));
  }
  let infer:ReturnType<typeof inferredTupletRuns>|undefined;
  const visited=new Set<string>();
  for(const note of index.notes.values()) {
    const n=note.view, i=group(n.partId,n.measureIndex);
    if (i!==range.first && i!==range.last || !parts.has(n.partId) || explicitlyGrouped.has(n.id) || visited.has(n.id) || !child(note.element,'time-modification')) continue;
    infer??=inferredTupletRuns(index.notes.values());
    const run=infer(note,member=>!explicitlyGrouped.has(member.view.id));
    if (!run) continue;
    for(const member of run.group) visited.add(member.view.id);
    if(run.complete&&!run.ambiguous) check('tuplet',run.group.map(m=>group(m.view.partId,m.view.measureIndex)));
  }
  for (const beam of beamGroups([...index.notes.values()])) {
    if (parts.has(beam.members[0]!.view.partId)) check('beam',beam.members.map(n=>group(n.view.partId,n.view.measureIndex)));
  }
  for (const {starts,stops} of writtenTieBoundaries(index.notes.values())) {
    if (!starts.length || !stops.length || !parts.has(starts[0]!.view.partId)) continue;
    const inside=(n:typeof starts[number])=>kept.has(clock.measureMap.get(JSON.stringify([n.view.partId,n.view.measureIndex]))!);
    for (const [edge,members,peers] of [['start',starts,stops],['stop',stops,starts]] as const) {
      const retained=members.filter(inside);
      if (!retained.length || peers.every(inside)) continue;
      if (peers.some(inside)) check('tie',[...members,...peers].map(n=>group(n.view.partId,n.view.measureIndex)));
      else for(const note of retained) stripTie(note.element,edge);
    }
  }
  for (const bar of index.measures) {
    if (!parts.has(bar.partId)) continue;
    const origin=clock.groupIndex(bar);
    for (const entry of bar.entries) {
      if (entry.node.nodeType!==1 || entry.node.namespaceURI!==bar.element.namespaceURI) continue;
      const el=entry.node as Element, base=clock.start(bar).add(entry.before);
      if (!['direction','sound','harmony','listening','figured-bass'].includes(el.localName!)) continue;
      const positions:Fraction[]=[];
      if(child(el,'offset')) positions.push(notationPosition(el,base,entry.divisions));
      if(el.localName==='direction') for(const field of childElements(el).filter(x=>['sound','listening'].includes(x.localName!)))
        if(child(el,'offset')||child(field,'offset')) positions.push(performancePosition(field,base,entry.divisions,el));
      for(const at of positions) {
        if (at.equals(base) || at.compare(clock.groups[origin]!.start)>=0 && at.compare(clock.groups[origin]!.end)<0) continue;
        const target=clock.locate(bar.partId,at);
        const other=target.kind==='measure'?clock.groupIndex(target.measure):target.after?clock.groupIndex(target.after):target.before?clock.groupIndex(target.before):origin;
        if ((origin>=range.first && origin<=range.last)!==(other>=range.first && other<=range.last))
          checkExcerptRange(Math.min(origin,other),Math.max(origin,other),range,el.localName!);
      }
    }
  }
  return checkNavigation(index, clock, range);
}

/** Match written repeat brackets and jump targets by score group across the visible staves. */
function checkNavigation(index: Index, clock: MeasureTimeline, range: MeasureExcerpt) {
  type Mark={kind:string;value:string;group:number;interval:number;beat:Fraction;order:number;element:Element};
  const marks=new Map<string,Mark>(), shared=new Map<string,string>();
  for (const measure of index.measures) {
    const group=clock.groupIndex(measure);
    const add=(kind:string,value:string,interval:number,beat:Fraction,order:number,element:Element)=>{
      const sounding=JSON.stringify([kind,value,beat.toFraction(),clock.controlPhase(beat,interval)]);
      const source=shared.get(sounding);
      if (source!==undefined && source!==measure.partId) return;
      shared.set(sounding,measure.partId);
      const key=JSON.stringify([sounding,interval,order]);
      if(!marks.has(key)) marks.set(key,{kind,value,group,interval,beat,order,element});
    };
    for (const [order,entry] of measure.entries.entries()) {
      if(entry.node.nodeType!==1 || entry.node.namespaceURI!==measure.element.namespaceURI) continue;
      const el=entry.node as Element;
      if(el.localName==='barline') {
        const right=(el.getAttribute('location')??'right')==='right';
        const interval=clock.boundaryInterval(measure,right?'right':'left'),beat=right?clock.rightBoundary(measure):clock.start(measure);
        const location=right?Number.MAX_SAFE_INTEGER:-Number.MAX_SAFE_INTEGER;
        const repeat=child(el,'repeat'), ending=child(el,'ending');
        if (repeat) add(repeat.getAttribute('direction')==='forward'?'forward':'backward','',interval,beat,location,el);
        if (ending) add(ending.getAttribute('type')==='start'?'ending':'ending-end',ending.getAttribute('number')??'',interval,beat,location,el);
        for (const name of ['segno','coda']) if(el.hasAttribute(name)) add(name,el.getAttribute(name)!,interval,beat,location,el);
      } else if(el.localName==='sound'||el.localName==='direction') {
        const direction=el.localName==='direction'?el:undefined,sound=direction?child(direction,'sound'):el;
        if (!sound) continue;
        const beat=performancePosition(sound,clock.start(measure).add(entry.before),entry.divisions,direction);
        const interval=clock.intervalAt(measure,beat)??clock.boundaryInterval(measure,'left');
        for(const {kind,value} of soundNavigation(sound)) add(kind,value,interval,beat,order,el);
      }
    }
  }
  const ordered=[...marks.values()].sort((a,b)=>a.interval-b.interval||a.beat.compare(b.beat)||a.order-b.order);
  const labels=new Map<string,Mark[]>();
  const labelKey=(kind:string,value:string)=>JSON.stringify([kind,value]);
  for (const mark of ordered) if (mark.kind==='segno'||mark.kind==='coda') {
    const key=labelKey(mark.kind,mark.value), matches=labels.get(key)??[];
    matches.push(mark);labels.set(key,matches);
  }
  const repeatMarks:RepeatMark<Mark>[]=[], positions:Mark[]=[];
  for(const mark of ordered) {
    const prior=positions.at(-1);
    if (!prior || prior.interval!==mark.interval || !prior.beat.equals(mark.beat) || prior.order!==mark.order) positions.push(mark);
    const kind=mark.kind;
    if(kind==='forward'||kind==='backward'||kind==='ending'||kind==='ending-end') repeatMarks.push({kind,at:positions.length,origin:mark});
    else if(mark.group>=range.first&&mark.group<=range.last) {
      const label=kind==='ds'?'segno':kind==='tocoda'?'coda':undefined;
      const target=kind==='dc'?0:label?labels.get(labelKey(label,mark.value))?.[0]?.group:undefined;
      if(target!==undefined) checkExcerptRange(Math.min(target,mark.group),Math.max(target,mark.group),range,kind);
    }
  }
  const terminal=positions.length+1;
  const groupAt=(i:number)=>i===0?0:i===terminal?clock.groups.length-1:positions[i-1]!.group;
  const intervalAt=(i:number)=>i===0?0:i===terminal?clock.intervals.length-1:positions[i-1]!.interval;
  const {scopes,endings}=repeatStructure(repeatMarks,terminal);
  const intersect=(first:number,last:number)=>first<=range.last&&last>=range.first;
  const components:{first:number;last:number;hasReturn:boolean;needsOwner:boolean}[]=[];
  const window=(first:number,last:number,hasReturn=false,needsOwner=false)=>({first:Math.min(first,last),last:Math.max(first,last),hasReturn,needsOwner});
  const links=scopes.map(s=>window(groupAt(s.start),groupAt(s.end)));
  endings.sort((a,b)=>a.start-b.start);
  for(const [i,ending] of endings.entries()){
    const from=groupAt(ending.start),to=groupAt(ending.end),prior=endings[i-1];
    links.push(window(from,to,false,intersect(from,to)));
    if(prior && consecutiveEndings(prior,ending,intervalAt)) links.push(window(groupAt(prior.end),from));
  }
  for(const mark of ordered) {
    if(mark.kind==='dc') links.push(window(0,mark.group,true));
    else if(mark.kind==='ds'||mark.kind==='tocoda') {
      const label=mark.kind==='ds'?'segno':'coda';
      for(const target of labels.get(labelKey(label,mark.value))??[]) links.push(window(target.group,mark.group,mark.kind==='ds'));
    }
  }
  // Disconnected navigation cannot own this ending. Preserve the original interval
  // and source order inside each connected component for the authoritative resolver.
  for(const link of links.sort((a,b)=>a.first-b.first)){
    const prior=components.at(-1);
    if(prior && link.first<=prior.last) {prior.last=Math.max(prior.last,link.last);prior.hasReturn ||= link.hasReturn;prior.needsOwner ||= link.needsOwner;}
    else components.push(link);
  }
  const returned=new Map<Element,{id:string;first:number;last:number}>();
  for(const component of components) if(component.hasReturn && component.needsOwner && (component.first<range.first || component.last>range.last)){
    const measureMap=new Map([...clock.measureMap].filter(([,bar])=>{
      const group=clock.groupIndex(bar);return group>=component.first&&group<=component.last;
    }));
    for(const [element,owner] of writtenReturnEndings({...clock,measureMap})) returned.set(element,owner);
  }
  bindRepeatEndings(scopes,endings,intervalAt,ending=>returned.get(ending.opening.origin.element)?.id);
  for(const scope of scopes) checkExcerptRange(groupAt(scope.start),groupAt(scope.extent),range,'repeat');
  for(const ending of endings) {
    const first=groupAt(ending.start), last=groupAt(ending.end);
    const owner=returned.get(ending.opening.origin.element);
    if(owner && intersect(first,last)) checkExcerptRange(owner.first,owner.last,range,'ending');
    else if(!ending.owner) checkExcerptRange(first,last,range,'ending');
  }
  // A later transfer in the same component can revisit the excerpt's opening.
  const component=components.find(area=>area.first<=range.first && range.first<=area.last);
  const first=component?.first??range.first;
  const through=component?.last??range.first;
  const entryNavigation:ExcerptEntryNavigation={
    first,last:through,
    itinerary(timeline) {
      const groups=new Set([range.first]);
      for(const area of components) {
        if(area.first>through)break;
        for(let i=area.first;i<=Math.min(through,area.last);i++)groups.add(i);
      }
      for(const mark of ordered) if(mark.kind==='fine' && mark.group<=through) groups.add(mark.group);
      const route=(clock:MeasureTimeline)=>playbackItinerary(clock,undefined,measure=>{
        const group=timeline.groupIndex(measure);
        if(group<first) return groups.has(group)?'on-visit':'disconnected';
      });
      try { return route(timeline); }
      catch(error) {
        if (!(error instanceof ScoreError) || error instanceof UnresolvedPlaybackTarget) throw error;
        // Independent malformed declarations can be outside the playback history.
        // Keep jump boundaries even when their destinations have no written link.
        const retained=new Set(groups);
        for(const mark of ordered) if(mark.kind==='ds'||mark.kind==='tocoda') retained.add(mark.group);
        const measureMap=new Map([...timeline.measureMap].filter(([,bar])=>retained.has(timeline.groupIndex(bar))));
        if(measureMap.size===timeline.measureMap.size)throw error;
        return route({...timeline,measureMap});
      }
    },
  };
  return entryNavigation;
}

export function excerptReferences(root: Element, index: Index, clock: MeasureTimeline) {
  const all = (top: Element) => [top,...Array.from(top.getElementsByTagName('*'))];
  const original = xmlAddressOwners(all(root));
  const bars = new Map<Node, number>(index.measures.map(bar=>[bar.element,clock.groupIndex(bar)]));
  const groupFor = (node: Node | null): number | undefined => {
    for (let n = node; n; n=n.parentNode) { const g=bars.get(n); if (g!==undefined) return g; }
    return undefined;
  };
  const targets = new Map([...original].map(([id,node])=>[id,node && groupFor(node)]));
  return (result: Element) => {
    const nodes=all(result), available=xmlAddressOwners(nodes);
    for (const node of nodes) for (const attr of Array.from(node.attributes)) for (const ref of xmlReferenceTokens(node,attr)) {
      if (available.has(ref.id) || !original.get(ref.id)) continue;
      const group=targets.get(ref.id);
      throw new ScoreError('invalid-edit', group == null
        ? uiMessage('Include the part containing the referenced object {id}.',{id:ref.id})
        : uiMessage('Include the part and bar {bar} in score order containing {id}.',{bar:group+1,id:ref.id}));
    }
  };
}
