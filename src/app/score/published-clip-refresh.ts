import { isDeepStrictEqual } from 'node:util';
import { sourcesFromScoreClipReadback } from '../../live/score-edit.js';
import type { ScoreClipSnapshot } from '../../live/score-binding.js';
import { clipMusicFields, clipMusicKey, clipMusicValue } from '../../score/clip-note-values.js';
import { matchedSources } from '../../score/clip-refresh.js';
import { applyPublishedPitches, sharedPublishedNote, type PublishedPitchChange } from '../../score/published-pitch.js';
import { projectScoreNotes, type PerformanceOrigin } from '../../score/note-performance.js';
import { projectSource, type ScoreOwnerDocument } from '../../score/project.js';
import { laneDisplayPrefix } from '../../score/project-notation.js';
import type { nativeReviewChanges } from '../../score/review-comments.js';
import { ScoreError, type LiveScoreSource } from '../../score/types.js';
import { activeProjectClipTargets, type ProjectClipLedger, type ProjectClipTarget } from '../../storage/score-live-project.js';
import { projectTargetLanes } from './live-target.js';

function fail(message:string): never { throw new ScoreError('invalid-edit',message); }
function changedOwner():never { return fail('The original score note or its tied group changed after publication. Capture the Clip as a new score.'); }

function sameRows(left: readonly LiveScoreSource[], right: readonly LiveScoreSource[]) {
  const byId = new Map(right.map(row=>[row.id,row]));
  return left.length === right.length && left.every(row=>{
    const peer=byId.get(row.id);
    return peer && peer.originHash===row.originHash && isDeepStrictEqual(peer.pressureKeys,row.pressureKeys) && clipMusicKey(peer)===clipMusicKey(row);
  });
}

export async function preparePublishedClipRefresh(owner: ScoreOwnerDocument, ledger: ProjectClipLedger, target: ProjectClipTarget,
  observed: ScoreClipSnapshot, reviews?:ReturnType<typeof nativeReviewChanges>) {
  const before = target.baseline.sources, notes = observed.notes;
  if (notes.length!==before.length) fail('Live added or removed notes. Capture the Clip as a new score to keep those changes.');
  const sources:LiveScoreSource[] = sourcesFromScoreClipReadback(matchedSources(before,notes),observed);
  for (const [i,row] of sources.entries()) {
    const {originHash,pressureKeys} = before[i]!;
    if (pressureKeys) row.pressureKeys = [...pressureKeys];
    if (originHash !== undefined) row.originHash = originHash;
    else if (target.baseline.documentRevision !== owner.revision) row.originHash = null;
  }
  const changed = sources.flatMap((row,i)=>{
    const old=before[i]!;
    if (clipMusicFields.some(key=>key!=='pitch' && clipMusicValue(row,key)!==clipMusicValue(old,key)))
      fail('This Clip also changed timing or note expression. Capture the Clip as a new score to keep all changes.');
    return old.pitch!==row.pitch ? [{old,row}] : [];
  });
  const noEdit = {sources,document:undefined,sourceId:undefined,verify:undefined};
  const rebuild = target.baseline.documentRevision===owner.revision && before.some(row=>row.originHash===undefined);
  if (!changed.length && !rebuild) return noEdit;
  const active=activeProjectClipTargets(owner,ledger);
  async function project(document:ScoreOwnerDocument,t:ProjectClipTarget,origins?:Map<string,PerformanceOrigin>) {
    return (await projectTargetLanes(document,t,ledger.leafSourceId,undefined,origins)).lanes;
  }
  const origins = new Map<string,PerformanceOrigin>();
  const local = await project(owner,target,origins), laneIndex = target.laneIndex ?? 0;
  const expected = new Map((local[laneIndex] ?? []).map(row=>[row.id,{...row}]));
  if (rebuild) for (const [i,row] of sources.entries()) {
    const old = before[i]!;
    if (old.originHash!==undefined) continue;
    const current = expected.get(row.id), provable = current && clipMusicKey(current)===clipMusicKey(old);
    row.originHash = provable ? current.originHash ?? null : null;
    if (provable && current.pressureKeys) row.pressureKeys = [...current.pressureKeys];
  }
  if (!changed.length) return noEdit;
  const first = origins.get(changed[0]!.row.id) ?? changedOwner();
  const sourceId=owner.version===3 ? target.sourceId ?? first.sourceId : undefined;
  const leaf=owner.version===3 ? projectSource(owner,sourceId ?? changedOwner()).document : owner;
  const changes: PublishedPitchChange[] = [];
  for (const {old,row} of changed) {
    const origin=origins.get(row.id), current=expected.get(row.id);
    if (!current || !origin || origin.sourceId!==first.sourceId || origin.partId!==first.partId ||
        row.originHash!==current.originHash) changedOwner();
    if (current.pitch!==old.pitch && current.pitch!==row.pitch) fail('Live and the score changed the pitch of the same note. Capture the Clip as a new score.');
    changes.push({origin, ...(row.pressureKeys ? {baselinePressureKeys:row.pressureKeys} : {}), baselinePitch:old.pitch, localPitch:current.pitch, observedPitch:row.pitch});
    current.pitch=row.pitch;
    if (current.originHash) row.originHash=current.originHash;
  }
  const {document,touched} = applyPublishedPitches(leaf,changes,reviews?.forSource(sourceId));
  const projectParts=new Set(owner.version===3 ? owner.occurrences.filter(o=>o.sourceId===sourceId)
    .map(o=>laneDisplayPrefix(o.laneId??o.id)+first.partId) : []);
  // A project can place the same native sound in another lane outside the selected publication.
  if (owner.version===3 && projectParts.size) {
    const visits=new Map<string,PerformanceOrigin>();
    await projectScoreNotes(owner,{parts:projectParts,origins:visits});
    const seen=new Set<string>();
    for (const origin of visits.values()) for (const id of origin.members) if (origin.sourceId===sourceId && touched.has(id)) {
      if (seen.has(id)) sharedPublishedNote();
      seen.add(id);
    }
  }
  async function verify(candidate:ScoreOwnerDocument) {
    const merged = await project(candidate,target);
    if (local.length!==merged.length || merged.some((lane,i)=>!sameRows(lane,i===laneIndex ? [...expected.values()] : local[i]!)))
      fail('The new pitch changes a Clip lane or another performed note. Capture the Clip as a new score.');
    if (leaf===document) return;
    for (const peer of active) {
      if (peer.targetId===target.targetId) continue;
      const samePart = peer.sourceId === undefined ? projectParts.has(peer.partId)
        : peer.sourceId === (target.sourceId ?? sourceId) && peer.partId === first.partId;
      if (!samePart) continue;
      const peerLane = peer.laneIndex ?? 0;
      if (!sameRows((await project(owner,peer))[peerLane] ?? [],(await project(candidate,peer))[peerLane] ?? []))
        fail('This pitch would also change another linked Clip. Capture this Clip as a new score.');
    }
  }
  return {document,sourceId,sources,verify};
}
