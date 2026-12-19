import { createHash } from 'node:crypto';
import { publishedClipNotes } from '../../live/score-edit.js';
import { parseAgentAction } from '../../agent/action-schema.js';
import { scoreOwnerStructure, type ScoreOwnerDocument } from '../../score/project.js';
import { projectScoreNotes, type PerformanceOrigin, type ScorePerformanceNote } from '../../score/note-performance.js';
import { projectLinkedClip, linkedClipTargetAvailable } from '../../score/linked-clip-projection.js';
import { clipFractionNumber } from '../../score/clip-time.js';
import { clipPlaybackExpression } from '../../score/clip-midi-export.js';
import { ScoreError, type LiveScoreSource } from '../../score/types.js';
import { projectClipTargetDocument as liveTargetDocument, type ProjectClipTarget } from '../../storage/score-live-project.js';
import { splitLiveNoteLanes } from './note-lanes.js';
export { projectClipTargetDocument as liveTargetDocument } from '../../storage/score-live-project.js';

export function liveTargetAvailable(owner:ScoreOwnerDocument,target:ProjectClipTarget,leafSourceId?:string):boolean {
  const document=liveTargetDocument(owner,target,leafSourceId);
  if(!document)return false;
  try {
    return target.projection==='notes' ? scoreOwnerStructure(document).parts.some(p=>p.id===target.partId)
      : document.version!==3 && linkedClipTargetAvailable(document,target.groupId,target.partId);
  } catch {return false;}
}
export function sourceEvidence(origin: PerformanceOrigin | undefined): Pick<LiveScoreSource,'originHash'|'originMembers'|'pressureKeys'> {
  if (!origin) return {originHash:null};
  const {pressureKeys, performed: _performed, clock: _clock, ...ownership} = origin;
  return {originHash:createHash('sha256').update(JSON.stringify(ownership)).digest('hex'), originMembers:[...origin.members], ...(pressureKeys?.length ? {pressureKeys:[...pressureKeys]} : {})};
}

export function projectedPartLanes(notes: readonly ScorePerformanceNote[], origins?: ReadonlyMap<string, PerformanceOrigin>) {
  return splitLiveNoteLanes(notes.map(note => ({
    ...sourceEvidence(origins?.get(note.id)),
    id: note.id, pitch: note.pitch, startTime: clipFractionNumber(note.start), duration: clipFractionNumber(note.end.sub(note.start)),
    velocity: note.velocity, releaseVelocity: note.releaseVelocity, ...clipPlaybackExpression(note), selected: false,
  })));
}

export async function projectTargetLanes(owner:ScoreOwnerDocument, target:ProjectClipTarget, leafSourceId?:string,
  signal?:AbortSignal, origins = new Map<string, PerformanceOrigin>()) {
  const document=liveTargetDocument(owner,target,leafSourceId);
  if(!document || !liveTargetAvailable(owner,target,leafSourceId))throw new ScoreError('invalid-edit','The linked score part is unavailable.');
  if(target.projection!=='notes') {
    if(document.version===3)throw new ScoreError('invalid-edit','The linked score source is unavailable.');
    return {lanes:[await projectLinkedClip(document,target.groupId,target.partId,signal)] as LiveScoreSource[][]};
  }
  const {notes}=await projectScoreNotes(document,{origins,...(signal?{signal}:{}),parts:new Set([target.partId])});
  return {notes, lanes:projectedPartLanes(notes,origins), laneIndex:target.laneIndex};
}

export async function projectLiveTarget(owner:ScoreOwnerDocument,target:ProjectClipTarget,leafSourceId?:string,signal?:AbortSignal,availableLanes:ReadonlySet<number>=new Set([0])):Promise<LiveScoreSource[]> {
  const {notes,lanes,laneIndex}=await projectTargetLanes(owner,target,leafSourceId,signal);
  if (!notes) return lanes[0]!;
  const snapshot = target.baseline.snapshot;
  const endMarker = snapshot.location.kind === 'session' && snapshot.looping ? snapshot.loopEnd : snapshot.endMarker;
  if (notes.some(note => clipFractionNumber(note.start) < snapshot.startMarker || clipFractionNumber(note.end) > endMarker))
    throw new ScoreError('invalid-edit','The score extends beyond this Live Clip. Create new MIDI tracks for the longer score.');
  if(lanes.some((_notes,index)=>!availableLanes.has(index)))throw new ScoreError('invalid-edit','This part needs another MIDI track to preserve simultaneous unisons. Create MIDI tracks again.');
  const sources = lanes[laneIndex] ?? [];
  const { location, startTime, endTime } = snapshot;
  const placement = location.kind === 'session'
    ? { type: 'create_session_midi_clip', slotIndex: location.slotIndex, durationBeats: endTime }
    : { type: 'create_midi_clip', startBeat: startTime, durationBeats: endTime - startTime };
  try {
    parseAgentAction({ ...placement, notes: publishedClipNotes(sources) });
  } catch {
    throw new ScoreError('invalid-edit','The notes do not fit this linked Clip. Shorten or split the part before syncing.');
  }
  return sources;
}
