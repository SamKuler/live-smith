import { layoutDisplayStaff, layoutNoteSelected } from './layout-selection.js';
import { nativeLayoutPosition } from './layout-selection-edits.js';
import type { ScoreLayout } from './types.js';
import { isDeepStrictEqual } from 'node:util';
import { mappedBeat, type TimeChange } from './time-map.js';
import { retainedMember, type RetainedNotes } from './retained-note-segments.js';
import { writtenNoteBeat } from './section-note-beats.js';
import Fraction from 'fraction.js';
import { createStorageId, isSafeStorageId } from '../storage/id.js';
import { isPlainJsonObject } from '../tools/parameters.js';
import { contextAt, indexMusicXml, scoreSourceTitle } from './index.js';
import { measureKey, measureTimeline, type MeasureTimeline } from './measure-timeline.js';
import type { ScoreOwnerDocument } from './project.js';
import type { projectNotation } from './project-notation.js';
import { parseMusicXml } from './xml.js';
import { rational } from './rhythm-time.js';
import { mapStaffNumber, type ScoreStaffChange } from './staff-structure-types.js';
import { ScoreError, isReviewResolution, type ReviewAnchor, type ReviewComment, type ReviewCommentEdit, type ReviewCommentView, type ReviewMarker, type ReviewPosition, type ReviewTarget } from './types.js';

function invalid():never { throw new ScoreError('invalid-edit','Choose a valid review comment and written score target.'); }
function textValue(value:unknown) {
  if(typeof value!=='string' || !value.trim() || Array.from(value).length>2048) invalid();
  return value;
}
function beat(value:unknown) {
  if(typeof value!=='string' || value.length>128) invalid();
  const f=rational(value);
  if(f.compare(0)<0) invalid();
  return f.toFraction();
}
function positive(value:unknown) { if(typeof value!=='number'||!Number.isSafeInteger(value)||value<1) invalid(); return value; }
function identifier(value:unknown) { if(typeof value!=='string'||!value.length) invalid(); return value; }
function anchor(value:unknown): ReviewAnchor {
  if(!isPlainJsonObject(value)||!isPlainJsonObject(value.last)) invalid();
  const p=value.last;
  if(typeof p.measureIndex!=='number'||!Number.isSafeInteger(p.measureIndex)||p.measureIndex<0||typeof p.partName!=='string') invalid();
  const last={partId:identifier(p.partId),partName:p.partName,staff:positive(p.staff),measureIndex:p.measureIndex,offset:beat(p.offset)};
  if(value.kind==='detached') return {kind:'detached',last};
  if(value.sourceId!==undefined&&!isSafeStorageId(value.sourceId) || value.occurrenceId!==undefined&&(!isSafeStorageId(value.occurrenceId)||!value.sourceId)) invalid();
  const ownership={...(typeof value.sourceId==='string'?{sourceId:value.sourceId}:{}),...(typeof value.occurrenceId==='string'?{occurrenceId:value.occurrenceId}:{}),last};
  if(value.kind==='note') return {...ownership,kind:'note',noteId:identifier(value.noteId),offset:beat(value.offset)};
  if(value.kind!=='staff' || value.laneId!==undefined&&(!isSafeStorageId(value.laneId)||value.sourceId!==undefined)) invalid();
  const at=beat(value.at), end=value.end===undefined?undefined:beat(value.end);
  if(end!==undefined && rational(end).compare(at)<=0) invalid();
  return {...ownership,kind:'staff',partId:identifier(value.partId),staff:positive(value.staff),at,...(end!==undefined?{end}:{}),...(typeof value.laneId==='string'?{laneId:value.laneId}:{})};
}
export function snapshotReviewComments(value:unknown): {reviewComments?:ReviewComment[]} {
  if(value===undefined) return {};
  if(!Array.isArray(value)) invalid();
  const ids=new Set<string>();
  const reviewComments=value.map(c=>{
    if(!isPlainJsonObject(c)||!isSafeStorageId(c.id)||ids.has(c.id)||!Array.isArray(c.anchors)||!c.anchors.length||c.anchors.length>4096) invalid();
    ids.add(c.id);
    if(c.resolution!==undefined&&!isReviewResolution(c.resolution))invalid();
    return {id:c.id,text:textValue(c.text),anchors:c.anchors.map(anchor),...(c.resolution==='resolved'?{resolution:'resolved' as const}:{})};
  });
  return reviewComments.length?{reviewComments}:{};
}
/** Resolve only against the native score named by a stored anchor. */
export function admitReviewReferences(comments:ReviewComment[]|undefined,indexFor:(id?:string)=>Index|undefined,
  occurrence?:(id:string,source?:string)=>boolean,lane?:(id:string,part:string)=>boolean) {
  if(!comments?.length)return {};
  const clocks=new Map<Index,MeasureTimeline>();
  return {reviewComments:comments.map(c=>({...c,anchors:c.anchors.map(a=>{
    if(a.kind==='detached')return a;
    const lost:ReviewAnchor={kind:'detached',last:a.last};
    if(a.kind==='staff'&&a.laneId)return lane?.(a.laneId,a.partId)?a:lost;
    if(a.occurrenceId&&!occurrence?.(a.occurrenceId,a.sourceId))return lost;
    const index=indexFor(a.sourceId);
    if(!index)return lost;
    if(a.kind==='note'){
      const note=index.notes.get(a.noteId)?.view;
      return note&&note.kind!=='rest'&&(a.offset==='0'||rational(a.offset).compare(note.duration)<0)?a:lost;
    }
    let clock=clocks.get(index);if(!clock){clock=measureTimeline(index);clocks.set(index,clock);}
    return positionAt(clock,a.partId,a.staff,rational(a.at))&&(!a.end||positionAt(clock,a.partId,a.staff,rational(a.end),'end'))?a:lost;
  })}))};
}
/** Cached display names and locations do not change the address of an attached anchor. */
export function reviewAnchorIdentity(a:ReviewAnchor) {
  const {last,...native}=a;
  return a.kind==='detached'?{...native,last}:native;
}
export function detachReviewComments(comments:ReviewComment[]|undefined) {
  return comments?.map(c=>({...c,anchors:c.anchors.map(a=>({kind:'detached' as const,last:a.last}))}));
}
export function mergeSourceComments(existing:ReviewComment[]|undefined, addition:ReviewComment[]|undefined,sourceId:string,shift=new Fraction(0)) {
  const result=(existing??[]).map(c=>shift.equals(0)?c:{...c,anchors:c.anchors.map(a=>a.kind==='staff'&&a.laneId?{...a,at:shift.add(a.at).toFraction(),...(a.end?{end:shift.add(a.end).toFraction()}:{})}:a)});
  const ids=new Set(result.map(c=>c.id));
  for(const c of addition??[]) {
    let id=c.id;
    while(ids.has(id)) id=createStorageId('comment');
    ids.add(id);
    result.push({...c,id,anchors:c.anchors.map(a=>a.kind==='detached'?a:{...a,sourceId})});
  }
  return result.length?{reviewComments:result}:{};
}

/** One unpublished music transaction carries the comment changes through its real score rewrites. */
export function nativeReviewChanges(comments: ReviewComment[] | undefined, laneSources?: ReadonlyMap<string, string>) {
  if (!comments?.length) return;
  type AttachedAnchor = Exclude<ReviewAnchor, { kind: 'detached' }>;
  let current = comments;
  const lost = (a: ReviewAnchor): ReviewAnchor => ({ kind: 'detached', last: a.last });

  function forSource(sourceId?: string) {
    function belongs(a: ReviewAnchor, includeLanes: boolean): a is AttachedAnchor {
      if (a.kind === 'detached') return false;
      if (a.kind === 'staff' && a.laneId)
        return includeLanes && sourceId !== undefined && laneSources?.get(a.laneId) === sourceId;
      return a.sourceId === sourceId;
    }
    if (!current.some(c => c.anchors.some(a => belongs(a, true)))) return;

    function change(apply: (a: AttachedAnchor) => ReviewAnchor, includeLanes = false) {
      current = current.map(c => ({ ...c, anchors: c.anchors.map(a => belongs(a, includeLanes) ? apply(a) : a) }));
    }

    return {
      staff(edit: ScoreStaffChange) {
        change(a => {
          if (a.kind !== 'staff' || a.partId !== edit.partId) return a;
          const staff = mapStaffNumber(edit, a.staff);
          if (staff === undefined) return lost(a);
          return staff === a.staff ? a : { ...a, staff };
        }, true);
      },
      retained(notes:RetainedNotes) {
        change(a=>{
          if(a.kind!=='note') return a;
          const member=retainedMember(notes,a.noteId,rational(a.offset));
          return member?{...a,noteId:member.id,offset:member.offset.toFraction()}:lost(a);
        });
      },
      time(edit:TimeChange,before:Index,after:Index,segments:readonly {originalId:string;noteId:string}[]) {
        const oldClock=measureTimeline(before),newClock=measureTimeline(after);
        const roots=new Map<string,string>(),pieces=new Map<string,string[]>();
        for(const s of segments) {const root=roots.get(s.originalId)??s.originalId;roots.set(s.noteId,root);pieces.set(root,[...(pieces.get(root)??[root]),s.noteId]);}
        const removed=(at:Fraction)=>edit.delta.compare(0)<0 && at.compare(edit.at)>=0 && at.compare(edit.at.sub(edit.delta))<0;
        change(a=>{
          if(a.kind==='staff') {
            if(edit.scope==='voice'||edit.scope==='part'&&a.partId!==edit.position.partId) return a;
            const left=rational(a.at), at=mappedBeat(edit,left), end=a.end&&mappedBeat(edit,rational(a.end),true);
            if(end?end.compare(at)<=0:removed(left)) return lost(a);
            return {...a,at:at.toFraction(),...(end?{end:end.toFraction()}:{})};
          }
          const old=before.notes.get(a.noteId);
          if(!old||edit.scope!=='score' && (old.view.partId!==edit.position.partId||edit.scope==='voice'&&(old.view.voice!==edit.position.voice||old.view.staff!==edit.position.staff))) return a;
          const at=writtenNoteBeat(oldClock,old).add(a.offset),dest=mappedBeat(edit,at);
          for(const id of pieces.get(a.noteId)??[a.noteId]) {
            const note=after.notes.get(id);
            if(!note||note.view.kind==='rest')continue;
            const offset=dest.sub(writtenNoteBeat(newClock,note));
            if(offset.equals(0)||offset.compare(0)>0&&offset.compare(note.view.duration)<0)
              return {...a,noteId:id,offset:offset.toFraction()};
          }
          return lost(a);
        });
      },
      reconcile(index:Index) {
        let clock: MeasureTimeline | undefined;
        change(a=>{
          const note=a.kind==='note'?index.notes.get(a.noteId):undefined;
          const p=a.kind==='note'?(note && note.view.kind!=='rest'&&(a.offset==='0'||rational(a.offset).compare(note.view.duration)<0)?notePosition(index,a.noteId):undefined)
            :positionAt(clock ??= measureTimeline(index),a.partId,a.staff,rational(a.at));
          if(!p) return lost(a);
          if(a.occurrenceId) return a;
          return {...a,last:{...p,partName:index.view.parts.find(part=>part.id===p.partId)!.name}};
        });
      }
    };
  }
  return {forSource,get comments(){return current;}};
}
export type NativeReviewChange = NonNullable<ReturnType<NonNullable<ReturnType<typeof nativeReviewChanges>>['forSource']>>;
type Projection=ReturnType<typeof projectNotation>;
type Index=ReturnType<typeof indexMusicXml>;
function checkedBeat(clock:MeasureTimeline,p:ReviewPosition,end=false) {
  const bar=clock.measureMap.get(measureKey(p.partId,p.measureIndex)), offset=rational(p.offset);
  if(!bar || offset.compare(0)<0 || offset.compare(bar.span)>0 || !end && offset.equals(bar.span) && !bar.span.equals(0)
      || p.staff>contextAt(bar,offset,p.staff).staffCount) invalid();
  return clock.start(bar).add(offset);
}
function positionAt(clock:MeasureTimeline,partId:string,staff:number,at:Fraction,side:'start'|'end'='start') {
  const where=clock.locate(partId,at,side);
  if(where.kind!=='measure'||staff>contextAt(where.measure,where.offset,staff).staffCount) return;
  return {partId,staff,measureIndex:where.measure.measureIndex,offset:where.offset.toFraction()};
}
function notePosition(index:Index,id:string) {
  const note=index.notes.get(id)?.view;
  if(!note) return;
  const measure=index.view.parts.find(p=>p.id===note.partId)!.measures[note.measureIndex]!;
  return {partId:note.partId,staff:note.staff,measureIndex:note.measureIndex,offset:rational(note.at).sub(measure.at).toFraction()};
}
/** Capture and display share the placed written intervals, including the original bars before a conductor rebar. */
export function reviewProjection(owner:ScoreOwnerDocument,xml:string,sourceId?:string,project?:Projection,layout:Pick<ScoreLayout,'partIds'|'partSelections'>={}) {
  const visible=indexMusicXml(parseMusicXml(xml,true)), visibleClock=measureTimeline(visible);
  const visits=new Map(project?.visits.map(v=>[v.id,v]));
  const names=new Map(visible.view.parts.map(p=>[p.id,p.name]));
  const leaf=owner.version===3?owner.sources.find(s=>s.id===sourceId)?.document:owner;
  const nativeIndex=leaf && leaf.xml!==xml ? indexMusicXml(parseMusicXml(leaf.xml,true)) : visible;
  const nativeClock=nativeIndex===visible ? visibleClock : measureTimeline(nativeIndex);
  const fullClock=project?measureTimeline(indexMusicXml(parseMusicXml(project.view.xml,true))):nativeClock;
  const partOrder=new Map(visible.view.parts.map((p,i)=>[p.id,i]));
  const lastAt=(p:ReviewPosition)=>({...p,partName:names.get(p.partId)??p.partId});
  const toView=(part:string,staff:number,at:Fraction,end=false)=>positionAt(fullClock,part,staff,at,end?'end':'start');
  const rows=project?.measures.writtenRows.map(r=>{
    const visit=visits.get(r.occurrence)!, partId=project.resolve(r.part,r.occurrence).localId;
    const clock=project.sourceClock(visit.sourceId),bar=clock.measureMap.get(measureKey(partId,r.index))!;
    return {...r,visit,partId,nativeAt:clock.start(bar).add(r.offset)};
  })??[];
  const compare=(a:ReviewPosition,b:ReviewPosition)=>(partOrder.get(a.partId)!-partOrder.get(b.partId)!)||a.measureIndex-b.measureIndex||rational(a.offset).compare(b.offset)||a.staff-b.staff;
  function capture(target:ReviewTarget[]):ReviewAnchor[] {
    const captured=target.flatMap((t):ReviewAnchor[]=>{
      if(t.kind==='note') {
        const p=notePosition(visible,t.noteId);
        if(!p) invalid();
        const node=project?.sourceNode(t.noteId),visit=node&&visits.get(node.occurrenceId);
        if(visible.notes.get(t.noteId)!.view.kind==='rest') {
          if (layout.partSelections && !(project ? node : nativeIndex.notes.has(t.noteId))) invalid();
          return capture([{kind:'point',position:p}]);
        }
        if(project) {
          if(!node||!visit)invalid();
          const native=project.sourceNativeIndex(visit.sourceId).index.notes.get(node.localId)?.view,offset=node.cropOffset;
          if(!native||native.kind==='rest'||offset&&!offset.equals(0)&&offset.compare(native.duration)>=0)invalid();
        }
        return [{kind:'note',noteId:node?.localId??t.noteId,offset:node?.cropOffset?.toFraction()??'0',last:lastAt(nativeLayoutPosition(layout,p)),
          ...(visit?{sourceId:visit.sourceId,occurrenceId:visit.persistentId}:sourceId?{sourceId}:{})}];
      }
      const display=t.kind==='point'?t.position:t.start,displayEnd=t.kind==='range'?t.end:undefined;
      const p=nativeLayoutPosition(layout,display),end=displayEnd && nativeLayoutPosition(layout,displayEnd);
      if(!names.has(p.partId)||end&&(p.partId!==end.partId||p.staff!==end.staff)) invalid();
      const left=project?checkedBeat(fullClock,p):checkedBeat(visibleClock,display);
      const right=end && displayEnd ? project?checkedBeat(fullClock,end,true):checkedBeat(visibleClock,displayEnd,true) : left;
      if(end && right.compare(left)<=0) invalid();
      const base={kind:'staff' as const,partId:p.partId,staff:p.staff,last:lastAt(p)};
      if(!project) {
        // A filtered layout can pad a short measure up to another part's next controlling bar.
        const nativeBeat=(position:ReviewPosition,release=false)=>{
          const bar=nativeClock.measureMap.get(measureKey(position.partId,position.measureIndex));
          if(!bar||rational(position.offset).compare(bar.span)>0)throw new ScoreError('invalid-edit','Choose a beat inside the original staff measure.');
          return checkedBeat(nativeClock,position,release);
        };
        return [{...base,at:nativeBeat(p).toFraction(),...(end?{end:nativeBeat(end,true).toFraction()}:{}),...(sourceId?{sourceId}:{})}];
      }
      const mapped:ReviewAnchor[]=[];
      const lanePart=project.resolve(p.partId),lane=visits.get(lanePart.occurrenceId)!;
      let previousMapping:string|undefined;
      function add(start:Fraction,stop:Fraction,row?:typeof rows[number]) {
        const at=row?row.nativeAt.add(start.sub(row.at)):start;
        const finish=at.add(stop.sub(start));
        const mapping=JSON.stringify([row?.visit.id,row?.traversal]),previous=mapped.at(-1);
        if(end && previous?.kind==='staff' && previousMapping===mapping && previous.end===at.toFraction()){previous.end=finish.toFraction();return;}
        previousMapping=mapping;
        mapped.push({...base,last:lastAt(toView(p.partId,p.staff,start)??p),at:at.toFraction(),...(end?{end:finish.toFraction()}:{}),
          ...(row?{partId:row.partId,sourceId:row.visit.sourceId,occurrenceId:row.visit.persistentId}:{partId:lanePart.localId,laneId:lane.laneId??lane.persistentId})});
      }
      let cursor=left;
      for(const row of rows.filter(row=>row.part===p.partId).sort((a,b)=>a.at.compare(b.at))) {
        const stop=row.at.add(row.span);
        if(stop.compare(left)<=0||row.at.compare(right)>0) continue;
        if(!end) {if(row.at.compare(left)<=0) add(left,left,row); break;}
        if(row.at.compare(cursor)>0) add(cursor,row.at.compare(right)>0?right:row.at);
        const start=row.at.compare(left)<0?left:row.at,finish=stop.compare(right)>0?right:stop;
        if(start.compare(finish)<0) add(start,finish,row);
        cursor=finish;
        if(cursor.equals(right)) break;
      }
      if(!mapped.length||cursor.compare(right)<0) add(cursor,right);
      return mapped;
    });
    if(!captured.length||captured.length>4096)invalid();
    return captured;
  }
  const noteInstances=new Map<string,{id:string;node:NonNullable<ReturnType<Projection['sourceNode']>>;duration:string}[]>();
  if(project) for(const n of visible.view.notes) {
    const node=project.sourceNode(n.id);
    if(!node) continue;
    const key=JSON.stringify([node.sourceId,node.localId]),items=noteInstances.get(key)??[];
    items.push({id:n.id,node,duration:n.duration}); noteInstances.set(key,items);
  }
  function ownerMarkers(a:ReviewAnchor):ReviewMarker[] {
    if(a.kind==='detached') return [];
    if(!project) {
      if(a.sourceId!==sourceId || a.kind==='staff'&&a.laneId) return [];
      if(a.kind==='note') {const position=notePosition(visible,a.noteId);return position?[{position,noteId:a.noteId}]:[];}
      if(!names.has(a.partId)) return [];
      const position=positionAt(nativeClock,a.partId,a.staff,rational(a.at)),end=a.end?positionAt(nativeClock,a.partId,a.staff,rational(a.end),'end'):undefined;
      return position?[{position,...(end?{end}:{})}]:[];
    }
    if(a.kind==='note') {
      const groups=new Map<string,typeof noteInstances extends Map<string,infer T>?T:never>();
      for(const item of noteInstances.get(JSON.stringify([a.sourceId,a.noteId]))??[]) {
        if(a.occurrenceId && visits.get(item.node.occurrenceId)?.persistentId!==a.occurrenceId) continue;
        const key=JSON.stringify([item.node.occurrenceId,item.node.traversal]), group=groups.get(key)??[];
        group.push(item);groups.set(key,group);
      }
      return [...groups.values()].map(group=>{
        const f=rational(a.offset), match=group.find(i=>{const start=i.node.cropOffset??new Fraction(0);return f.equals(start)||f.compare(start)>0&&f.compare(start.add(i.duration))<0;})??group[0]!;
        return {noteId:match.id,position:notePosition(visible,match.id)!};
      });
    }
    if(a.laneId) {
      const visit=project.visits.find(v=>(v.laneId??v.persistentId)===a.laneId),part=visit&&project.displayId(visit.id,a.partId);
      if(!part||!names.has(part)) return [];
      const position=toView(part,a.staff,rational(a.at)),end=a.end?toView(part,a.staff,rational(a.end),true):undefined;
      return position?[{position,...(end?{end}:{})}]:[];
    }
    const markers:ReviewMarker[]=[];
    let previous:{visit:string;traversal:number|undefined;nativeEnd:Fraction;displayEnd:Fraction}|undefined;
    const left=rational(a.at),right=a.end?rational(a.end):left;
    for(const row of rows){
      if(!names.has(row.part)||row.partId!==a.partId||row.visit.sourceId!==a.sourceId||a.occurrenceId&&row.visit.persistentId!==a.occurrenceId)continue;
      const nativeEnd=row.nativeAt.add(row.span);
      if(left.compare(nativeEnd)>=0 || (a.end?right.compare(row.nativeAt)<=0:left.compare(row.nativeAt)<0))continue;
      const start=left.compare(row.nativeAt)<0?row.nativeAt:left,stop=right.compare(nativeEnd)>0?nativeEnd:right;
      const displayStart=row.at.add(start.sub(row.nativeAt)),displayEnd=row.at.add(stop.sub(row.nativeAt));
      const position=toView(row.part,a.staff,displayStart),end=a.end?toView(row.part,a.staff,displayEnd,true):undefined;
      if(!position)continue;
      if(end&&previous?.visit===row.visit.id&&previous.traversal===row.traversal&&previous.nativeEnd.equals(start)&&previous.displayEnd.equals(displayStart))markers.at(-1)!.end=end;
      else markers.push({position,...(end?{end}:{})});
      previous={visit:row.visit.id,traversal:row.traversal,nativeEnd:stop,displayEnd};
    }
    return markers;
  }
  function projectAnchor(a:ReviewAnchor):ReviewMarker[] {
    const markers=ownerMarkers(a);
    if (a.kind!=='staff') return markers;
    return markers.flatMap(marker=>{
      const staff=layoutDisplayStaff(layout,marker.position.partId,marker.position.staff);
      if (staff===undefined) return [];
      return [{position:{...marker.position,staff},...(marker.end && {end:{...marker.end,staff}})}];
    });
  }
  function relevant(a:ReviewAnchor) {
    if(a.kind==='detached')return false;
    if(!project) {
      if (a.sourceId!==sourceId) return false;
      return a.kind==='note' ? visible.notes.has(a.noteId) : !a.laneId && names.has(a.partId) && layoutDisplayStaff(layout,a.partId,a.staff)!==undefined;
    }
    if (a.kind==='note' && layout.partSelections) return false;
    const note=a.kind==='note' && a.sourceId ? project.sourceNativeIndex(a.sourceId).index.notes.get(a.noteId)?.view : undefined;
    const part=a.kind==='staff'?a.partId:note?.partId;
    if (!part) return false;
    return project.visits.some(v=>{
      const matches=a.kind==='staff' && a.laneId ? v.laneId===a.laneId || v.persistentId===a.laneId :
        v.sourceId===a.sourceId && (!a.occurrenceId || a.occurrenceId===v.persistentId);
      const display=matches && project.displayId(v.id,part);
      if (!display || !names.has(display)) return false;
      return note ? layoutNoteSelected(layout,display,note.staff,note.voice) :
        a.kind==='staff' && layoutDisplayStaff(layout,display,a.staff)!==undefined;
    });
  }
  function list():ReviewCommentView[] {
    return (owner.reviewComments??[]).map((c):ReviewCommentView=>{
      const sources=new Set<string>(), markers=c.anchors.flatMap(projectAnchor).sort((a,b)=>compare(a.position,b.position));
      let detached=0;
      for(const a of c.anchors) {if(a.kind==='detached') detached++;else if(a.sourceId) sources.add(a.sourceId);}
      return {id:c.id,text:c.text,resolution:c.resolution??'open',markers,segments:c.anchors.length,detached,last:c.anchors[0]!.last,sourceIds:[...sources],
        related:!!markers.length||c.anchors.some(relevant)};
    }).sort((a,b)=>(a.markers[0]&&b.markers[0]?compare(a.markers[0].position,b.markers[0].position):Number(!!b.markers.length)-Number(!!a.markers.length))||a.id.localeCompare(b.id));
  }
  function lastLocation(a:ReviewAnchor) {
    const marks=projectAnchor(a),same=marks.find(m=>m.position.partId===a.last.partId&&m.position.staff===a.last.staff&&m.position.measureIndex===a.last.measureIndex&&m.position.offset===a.last.offset);
    const marker=same??marks[0];
    return marker?lastAt(marker.position):a.last;
  }
  return {capture,list,lastLocation,markers:projectAnchor,get sourceTitle(){return scoreSourceTitle(visible.view.title,visible.view.parts.slice(0,1));}};
}
export function applyReviewComments(existing:ReviewComment[]|undefined,edits:ReviewCommentEdit[],capture:(target:ReviewTarget[])=>ReviewAnchor[]) {
  const comments=new Map((existing??[]).map(c=>[c.id,c])),createdCommentIds:string[]=[];
  for(const e of edits) {
    if(e.type==='add-review-comment') {
      let id=createStorageId('comment');
      while(comments.has(id)) id=createStorageId('comment');
      comments.set(id,{id,text:textValue(e.text),anchors:capture(e.target)});createdCommentIds.push(id);
    } else {
      const c=comments.get(e.commentId);
      if(!c) invalid();
      if(e.type==='delete-review-comment') comments.delete(c.id);
      else {
        const captured=e.target?capture(e.target):undefined;
        const anchors=captured&&!isDeepStrictEqual(captured.map(reviewAnchorIdentity),c.anchors.map(reviewAnchorIdentity))?captured:c.anchors;
        comments.set(c.id,{id:c.id,text:e.text!==undefined?textValue(e.text):c.text,anchors,
          ...((e.resolution??c.resolution)==='resolved'?{resolution:'resolved' as const}:{})});
      }
    }
  }
  return {reviewComments:[...comments.values()],createdCommentIds};
}
