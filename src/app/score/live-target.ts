import { parseAgentAction } from '../../agent/action-schema.js';
import { scoreOwnerStructure, type ScoreOwnerDocument } from '../../score/project.js';
import { projectScoreNotes, type ScorePerformanceNote } from '../../score/note-performance.js';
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
    return target.projection==='notes' ? scoreOwnerStructure(document).parts.some(p=>p.id===target.partId)
      : document.version!==3 && resolveLinkedPart(document,target.groupId!,target.partId)===target.partId;
  } catch {return false;}
}
export function projectedPartLanes(notes: readonly ScorePerformanceNote[]) {
  return splitLiveNoteLanes(notes.map(note => ({
    id: note.id, pitch: note.pitch, startTime: clipFractionNumber(note.start), duration: clipFractionNumber(note.end.sub(note.start)),
    velocity: note.velocity, releaseVelocity: note.releaseVelocity, selected: false,
  })));
}

export async function projectLiveTarget(owner:ScoreOwnerDocument,target:ProjectClipTarget,leafSourceId?:string,signal?:AbortSignal,availableLanes:ReadonlySet<number>=new Set([0])):Promise<ClipScoreSource[]> {
  const document=liveTargetDocument(owner,target,leafSourceId);
  if(!document || !liveTargetAvailable(owner,target,leafSourceId))throw new ScoreError('invalid-edit','The linked score part is unavailable.');
  if(target.projection!=='notes') {
    if(document.version===3)throw new ScoreError('invalid-edit','The linked score source is unavailable.');
    return projectLinkedClip(document,target.groupId!,target.partId,signal);
  }
  const result=await projectScoreNotes(document,signal?{signal}:{});
  const notes = result.notes.filter(note => note.partId === target.partId);
  const snapshot = target.baseline.snapshot;
  const endMarker = snapshot.location.kind === 'session' && snapshot.looping ? snapshot.loopEnd : snapshot.endMarker;
  if (notes.some(note => clipFractionNumber(note.start) < snapshot.startMarker || clipFractionNumber(note.end) > endMarker))
    throw new ScoreError('invalid-edit','The score extends beyond this Live Clip. Create new MIDI tracks for the longer score.');
  const lanes = projectedPartLanes(notes);
  if(lanes.some((_notes,index)=>!availableLanes.has(index)))throw new ScoreError('invalid-edit','This part needs another MIDI track to preserve simultaneous unisons. Create MIDI tracks again.');
  const sources = lanes[target.laneIndex ?? 0] ?? [];
  const { duration, location, startTime } = snapshot;
  const placement = location.kind === 'session' ? {type: 'create_session_midi_clip', slotIndex: location.slotIndex}
    : {type: 'create_midi_clip', startBeat: startTime};
  try {
    parseAgentAction({ ...placement, durationBeats: duration,
      notes: sources.map(({ id: _id, selected: _selected, ...note }) => note) });
  } catch {
    throw new ScoreError('invalid-edit','The notes do not fit this linked Clip. Shorten or split the part before syncing.');
  }
  return sources;
}
