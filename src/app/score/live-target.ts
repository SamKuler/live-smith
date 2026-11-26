import { scoreOwnerView, type ScoreOwnerDocument } from '../../score/project.js';
import { indexMusicXml } from '../../score/index.js';
import { parseMusicXml } from '../../score/xml.js';
import { projectScoreNotes } from '../../score/note-performance.js';
import { projectLinkedClip, resolveLinkedPart } from '../../score/linked-clip-projection.js';
import { clipFractionNumber } from '../../score/clip-time.js';
import { ScoreError, type ClipScoreSource } from '../../score/types.js';
import { projectClipTargetDocument as liveTargetDocument, type ProjectClipTarget } from '../../storage/score-live-project.js';
import { splitLiveNoteLanes } from './note-lanes.js';
export { projectClipTargetDocument as liveTargetDocument } from '../../storage/score-live-project.js';

export function liveTargetAvailable(owner:ScoreOwnerDocument,target:ProjectClipTarget,leafSourceId?:string):boolean {
  const document=liveTargetDocument(owner,target,leafSourceId);
  if(!document)return false;
  try {
    return target.projection==='notes' ? indexMusicXml(parseMusicXml(scoreOwnerView(document).xml)).view.parts.some(p=>p.id===target.partId)
      : document.version!==3 && resolveLinkedPart(document,target.groupId!,target.partId)===target.partId;
  } catch {return false;}
}
export async function projectLiveTarget(owner:ScoreOwnerDocument,target:ProjectClipTarget,leafSourceId?:string,signal?:AbortSignal,availableLanes:ReadonlySet<number>=new Set([0])):Promise<ClipScoreSource[]> {
  const document=liveTargetDocument(owner,target,leafSourceId);
  if(!document || !liveTargetAvailable(owner,target,leafSourceId))throw new ScoreError('invalid-edit','The linked score part is unavailable.');
  if(target.projection!=='notes') {
    if(document.version===3)throw new ScoreError('invalid-edit','The linked score source is unavailable.');
    return projectLinkedClip(document,target.groupId!,target.partId,signal);
  }
  const result=await projectScoreNotes(document,signal?{signal}:{});
  const notes=result.notes.filter(n=>n.partId===target.partId);
  if(notes.some(n=>clipFractionNumber(n.start)<target.baseline.snapshot.startMarker || clipFractionNumber(n.end)>target.baseline.snapshot.endMarker))
    throw new ScoreError('invalid-edit','The score extends beyond this Live Clip. Create new MIDI tracks for the longer score.');
  const lanes=splitLiveNoteLanes(notes.map(n=>({id:n.id,pitch:n.pitch,startTime:clipFractionNumber(n.start),duration:clipFractionNumber(n.end.sub(n.start)),velocity:n.velocity,releaseVelocity:n.releaseVelocity,selected:false})));
  if(lanes.some((_notes,index)=>!availableLanes.has(index)))throw new ScoreError('invalid-edit','This part needs another MIDI track to preserve simultaneous unisons. Create MIDI tracks again.');
  return lanes[target.laneIndex??0]??[];
}
