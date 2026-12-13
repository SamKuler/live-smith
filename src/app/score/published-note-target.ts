import Fraction from 'fraction.js';
import { clipNumberFraction } from '../../score/clip-time.js';
import { indexScoreView } from '../../score/index.js';
import { projectScorePerformance } from '../../score/midi-export-mixed.js';
import { scorePerformanceIdentity } from '../../score/note-performance.js';
import { occurrenceVisits } from '../../score/occurrence-playback.js';
import { projectPlaybackRuns } from '../../score/project-midi-window.js';
import { invertPublishedTime } from '../../score/published-note-edits.js';
import { laneDisplayPrefix } from '../../score/project-notation.js';
import { placedSourceNotation } from '../../score/project-source-tail.js';
import { projectSource, type ScoreOwnerDocument } from '../../score/project.js';
import { ScoreError, type ClipSourceNote, type LiveScoreSource, type ScoreDocument } from '../../score/types.js';
import type { ProjectClipTarget } from '../../storage/score-live-project.js';

type NoteTarget = Extract<ProjectClipTarget,{projection:'notes'}>;
interface NativeTarget {sourceId:string|undefined; partId:string; leaf:ScoreDocument; visitId?:string}

export function missingPublishedOwner(): never {
  throw new ScoreError('invalid-edit','The original score note or its tied group changed after publication. Capture the Clip as a new score.');
}

function missingPosition(): never {
  throw new ScoreError('invalid-edit','The added Live note needs one unambiguous score position. Capture the Clip as a new score.');
}

export function publishedNoteTargets(owner:ScoreOwnerDocument,target:NoteTarget) {
  const direct: NativeTarget | undefined = owner.version!==3 ? {sourceId:undefined,partId:target.partId,leaf:owner}
    : target.sourceId ? {sourceId:target.sourceId,partId:target.partId,leaf:projectSource(owner,target.sourceId).document} : undefined;
  const visits = owner.version===3 && !direct ? projectPlaybackRuns([...occurrenceVisits(owner.occurrences)]).flatMap(({first:visit,id,at,window})=>{
    const prefix=laneDisplayPrefix(visit.laneId??visit.id);
    return target.partId.startsWith(prefix) ? [{at,window,sourceId:visit.sourceId,visitId:id,
      partId:target.partId.slice(prefix.length),leaf:projectSource(owner,visit.sourceId).document}] : [];
  }) : [];
  const performances = new Map<string,ReturnType<typeof projectScorePerformance>>();
  function performance(address: NativeTarget) {
    const key=JSON.stringify([address.sourceId,address.partId]);
    let result=performances.get(key);
    if (!result) {
      const notation=address.visitId ? placedSourceNotation(address.leaf) : {xml:address.leaf.xml,authoredRestTail:false};
      result=projectScorePerformance({...address.leaf,xml:notation.xml},{parts:new Set([address.partId]),authoredRestTail:notation.authoredRestTail},'notes');
      performances.set(key,result);
    }
    return result;
  }
  async function addition(row:ClipSourceNote) {
    const start=clipNumberFraction(row.startTime), end=start.add(clipNumberFraction(row.duration));
    const placed: {address:NativeTarget; start:Fraction; end:Fraction}[] = [];
    if (direct) placed.push({address:direct,start,end});
    for (const address of visits) {
      const {at,window}=address;
      if (start.compare(at)<0) continue;
      const offset=window?.start ?? new Fraction(0);
      const sourceStart=start.sub(at).add(offset), sourceEnd=end.sub(at).add(offset);
      const boundary=window?.end ?? (await performance(address)).end;
      if (sourceEnd.compare(boundary)<=0) placed.push({address,start:sourceStart,end:sourceEnd});
    }
    if (placed.length!==1) return missingPosition();
    const [placement] = placed, {address} = placement!;
    const {noteClock:{mapTime,runs,terminal}}=await performance(address);
    if (placement!.end.compare(terminal)>0) return missingPosition();
    const from=invertPublishedTime(mapTime,placement!.start,false);
    const to=invertPublishedTime(mapTime,placement!.end,true);
    const run=runs.find(run=>run.cursor.compare(from)<=0 && run.cursor.add(run.end.sub(run.start)).compare(to)>=0);
    if (!run || from.compare(to)>=0) return missingPosition();
    return {...address, span:{start:run.start.add(from.sub(run.cursor)),end:run.start.add(to.sub(run.cursor))},performed:{start,end}};
  }
  const indices = new Map<ScoreDocument, ReturnType<typeof indexScoreView>>();
  function nativeDeletion({id,originMembers}:LiveScoreSource) {
    if (!originMembers?.length) return false;
    const identity=scorePerformanceIdentity(id) ?? missingPublishedOwner();
    // A numbered visit may move before its original placement after a loop has been split.
    const address=direct ?? visits.filter(address=>identity.groupId.startsWith(address.visitId+':'))
      .sort((a,b)=>b.visitId.length-a.visitId.length)[0] ?? missingPublishedOwner();
    const groupId=address.visitId ? identity.groupId.slice(address.visitId.length+1) : identity.groupId;
    let index=indices.get(address.leaf);
    if (!index) {
      index=indexScoreView(address.leaf);
      indices.set(address.leaf,index);
    }
    if (!index.view.parts.some(part=>part.id===address.partId)) missingPublishedOwner();
    if (originMembers.some(member=>{
      const note=index.notes.get(member);
      return note && note.view.kind!=='rest';
    })) return false;
    if (groupId==='xml:'+address.partId) return true;
    const group=address.leaf.groups.find(g=>g.id===groupId) ?? missingPublishedOwner();
    if (group.kind==='clip') return !group.sources.some(row=>row.id===identity.noteId);
    return !group.performance.tracks.some(track=>track.events.some(event=>event.id===identity.noteId));
  }
  return {addition,nativeDeletion};
}
