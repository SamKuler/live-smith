import type { Element } from '@xmldom/xmldom';
import Fraction from 'fraction.js';
import type { IndexedDirection } from './annotation-index.js';
import type { indexMusicXml, IndexedScoreNote } from './index.js';
import { measureTimeline } from './measure-timeline.js';
import { playbackItinerary, soundNavigation } from './playback-traversal.js';
import { playbackRuns } from './playback-clock.js';
import { playbackFine } from './playback-fine.js';
import { ScoreError } from './types.js';
import { child, childElements } from './xml.js';

type Index=ReturnType<typeof indexMusicXml>;
const laneKey=(part:string,voice:string|null,staff:number|null)=>JSON.stringify([part,voice,staff]);

/** Index the actual written owners once for a fixed document, including unvoiced context resets. */
export function voiceDirectionContext(index:Index, padding?: (element: Element) => boolean) {
  const times=new Map([...index.notes.values()].map(note=>[note,new Fraction(note.view.at)]));
  const lanes=new Map<string,IndexedScoreNote[]>(), byVoice=new Map<string,IndexedScoreNote[]>();
  for(const note of index.notes.values()) {
    const {partId,voice,staff}=note.view;
    for(const [map,key] of [[lanes,laneKey(partId,voice,staff)],[byVoice,laneKey(partId,voice,null)]] as const) {
      const values=map.get(key)??[];values.push(note);map.set(key,values);
    }
  }
  for(const values of [...lanes.values(),...byVoice.values()])values.sort((a,b)=>times.get(a)!.compare(times.get(b)!));
  const order=new Map(index.annotations.directions.map((d,i)=>[d,i]));
  const directionTimes=new Map(index.annotations.directions.map(d=>[d,new Fraction(d.view.at)]));
  const scopes=new Map<string,IndexedDirection[]>(), kinds=new Map<IndexedDirection,Map<string,boolean>>();
  for(const direction of index.annotations.directions) {
    const p=direction.view.position, scope=laneKey(p.partId,p.voice,p.staff), list=scopes.get(scope)??[];
    list.push(direction);scopes.set(scope,list);
    const families=new Map<string,boolean>();
    for(const mark of childElements(direction.element,'direction-type').flatMap(type=>childElements(type))) {
      if(mark.namespaceURI!==direction.element.namespaceURI)continue;
      const name=mark.localName!;
      if(!['dynamics','wedge','octave-shift','pedal'].includes(name))continue;
      families.set(name==='dynamics'?name:name+':'+(mark.getAttribute('number')??'1'),!['stop','discontinue'].includes(mark.getAttribute('type')??''));
    }
    if(child(direction.element,'sound')?.hasAttribute('dynamics'))families.set('dynamics',true);
    kinds.set(direction,families);
  }
  const anchors=new Map<IndexedDirection,IndexedScoreNote[]>();
  for(const direction of index.annotations.directions) {
    const p=direction.view.position;
    if(p.voice===null)continue;
    const values=(p.staff===null?byVoice:lanes).get(laneKey(p.partId,p.voice,p.staff))??[],at=directionTimes.get(direction)!;
    let low=0,high=values.length;
    while(low<high){const mid=(low+high)>>>1;if(times.get(values[mid]!)!.compare(at)<0)low=mid+1;else high=mid;}
    const first=low, onset=values[first]&&times.get(values[first]!);
    while(low<values.length && times.get(values[low]!)!.equals(onset!))low++;
    anchors.set(direction,values.slice(first,low));
  }
  const contexts=new Map<IndexedDirection,Map<string,IndexedScoreNote[]>>();
  for(const values of lanes.values()) {
    const p=values[0]!.view;
    const changes=[...scopes.get(laneKey(p.partId,p.voice,p.staff))??[],...scopes.get(laneKey(p.partId,p.voice,null))??[],
      ...scopes.get(laneKey(p.partId,null,p.staff))??[],...scopes.get(laneKey(p.partId,null,null))??[]]
      .sort((a,b)=>directionTimes.get(a)!.compare(directionTimes.get(b)!) || order.get(a)!-order.get(b)!);
    const active=new Map<string,IndexedDirection>();let cursor=0;
    for(const note of values) {
      while(cursor<changes.length && directionTimes.get(changes[cursor]!)!.compare(times.get(note)!)<=0) {
        const direction=changes[cursor++]!;for(const family of kinds.get(direction)!.keys())active.set(family,direction);
      }
      // Rebuilt rest padding carries no sustained dynamics. Explicit point anchors still own their rests.
      if (note.view.kind === 'rest' && padding?.(note.element)) continue;
      for(const [family,direction] of active)if(direction.view.position.voice!==null && kinds.get(direction)!.get(family)) {
        const families=contexts.get(direction)??new Map<string,IndexedScoreNote[]>(),members=families.get(family)??[];
        members.push(note);families.set(family,members);contexts.set(direction,families);
      }
    }
  }
  const fines=new Set(index.annotations.directions.filter(direction=>{
    const sound=child(direction.element,'sound');
    return direction.view.position.voice!==null && sound && soundNavigation(sound).some(mark=>mark.kind==='fine' && mark.value!=='yes');
  }));
  const fineElements=new Set([...fines].map(direction=>direction.element));
  const separatelyOwned=new Set(index.annotations.endpoints.filter(endpoint=>endpoint.direction).map(endpoint=>endpoint.element));
  for(const annotation of index.annotations.annotations) {
    const view=annotation.view;
    if(annotation.direction && view.kind==='navigation' && view.symbol==='fine' && fineElements.has(annotation.direction))
      separatelyOwned.add(annotation.element);
  }
  // Every native direction-type leaf keeps its written anchor unless an actual endpoint or Fine consumer owns it.
  const points=new Set(index.annotations.directions.filter(direction=>
    childElements(direction.element,'direction-type').some(type=>childElements(type).some(mark=>
      mark.namespaceURI===direction.element.namespaceURI && !separatelyOwned.has(mark))) || !kinds.get(direction)!.size && !fines.has(direction)));
  const owners=new Map<IndexedDirection,IndexedScoreNote[]>();
  for(const direction of index.annotations.directions) {
    const pointOwners=points.has(direction)?anchors.get(direction)??[]:[];
    owners.set(direction,[...new Set([...pointOwners,...[...(contexts.get(direction)?.values()??[])].flat()])]);
  }
  if(fines.size) {
    // Fine owns the final performed event, which can precede the visible direction.
    try {
      const clock=measureTimeline(index),path=playbackItinerary(clock),fine=playbackFine(index,clock,path,playbackRuns(path).at(-1));
      for(const direction of fines) {
        const p=direction.view.position,at=clock.at(direction.measure,new Fraction(direction.view.sound?.at??direction.view.at));
        if(!at.equals(path.terminal.point.at) || !path.terminal.fine?.some(marker=>marker.measure===direction.measure && marker.voice===p.voice && (marker.staff??null)===p.staff))continue;
        const members=[...(fine?.ends.keys()??[])].map(id=>index.notes.get(id)!).filter(n=>n.view.partId===p.partId && (p.voice===null || n.view.voice===p.voice) && (p.staff===null || n.view.staff===p.staff));
        owners.set(direction,[...new Set([...(owners.get(direction)??[]),...members])]);
      }
    }catch(reason) {if(!(reason instanceof ScoreError))throw reason;}
  }
  // Connected native endpoints share the complete staff evidence of their carriers, including explicit staffs in silence.
  const endpoints=new Map(index.annotations.endpoints.map(e=>[e.view.id,e])), directions=new Map(index.annotations.directions.map(d=>[d.element,d]));
  const links=new Map(index.annotations.directions.map(direction=>[direction,new Set<IndexedDirection>()]));
  for(const annotation of index.annotations.annotations) {
    const v=annotation.view;if(!('startEndpointId'in v))continue;
    const span=[v.startEndpointId,...v.continueEndpointIds,v.endEndpointId].flatMap(id=>{
      const element=endpoints.get(id)?.direction;return element&&directions.has(element)?[directions.get(element)!]:[];
    });
    for(const direction of span.slice(1)) {links.get(span[0]!)!.add(direction);links.get(direction)!.add(span[0]!);}
  }
  const staffOwners=new Map<IndexedDirection,ReadonlySet<number>>(),visited=new Set<IndexedDirection>();
  for(const first of index.annotations.directions) {
    if(visited.has(first))continue;
    const group:IndexedDirection[]=[],pending=[first];
    while(pending.length) {
      const direction=pending.pop()!;if(visited.has(direction))continue;
      visited.add(direction);group.push(direction);pending.push(...links.get(direction)!);
    }
    const members=[...new Set(group.flatMap(direction=>owners.get(direction)??[]))];
    const staves=new Set([...members.map(note=>note.view.staff),...group.flatMap(direction=>direction.view.position.staff??[])]);
    for(const direction of group) {owners.set(direction,members);staffOwners.set(direction,staves);}
  }
  return {anchors,contexts,kinds,points,owners,staffOwners,padding};
}
