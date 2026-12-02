import { isDeepStrictEqual } from 'node:util';
import { sourcesFromScoreClipReadback } from '../../live/score-edit.js';
import type { ScoreClipSnapshot } from '../../live/score-binding.js';
import { clipMusicFields, clipMusicKey, clipMusicValue } from '../../score/clip-note-values.js';
import { matchedSources } from '../../score/clip-refresh.js';
import { applyPublishedNoteEdits, sharedPublishedNote, type PublishedNoteChange } from '../../score/published-note-edits.js';
import { projectScoreNotes, type PerformanceOrigin } from '../../score/note-performance.js';
import { projectSource, type ScoreOwnerDocument } from '../../score/project.js';
import { laneDisplayPrefix } from '../../score/project-notation.js';
import type { nativeReviewChanges } from '../../score/review-comments.js';
import { ScoreError, type LiveScoreSource } from '../../score/types.js';
import { activeProjectClipTargets, type ProjectClipLedger, type ProjectClipTarget } from '../../storage/score-live-project.js';
import { projectTargetLanes, sourceEvidence } from './live-target.js';

function fail(message:string): never { throw new ScoreError('invalid-edit',message); }
function changedOwner():never { return fail('The original score note or its tied group changed after publication. Capture the Clip as a new score.'); }

function sameRows(left: readonly LiveScoreSource[], right: readonly LiveScoreSource[]) {
  const byId = new Map(right.map(row=>[row.id,row]));
  return left.length === right.length && left.every(row=>{
    const peer=byId.get(row.id);
    return peer && peer.originHash===row.originHash && isDeepStrictEqual(peer.pressureKeys,row.pressureKeys) && clipMusicKey(peer)===clipMusicKey(row);
  });
}

export async function preparePublishedClipRefresh(owner: ScoreOwnerDocument, ledger: ProjectClipLedger, target: Extract<ProjectClipTarget, { projection: 'notes' }>,
  observed: ScoreClipSnapshot, reviews?:ReturnType<typeof nativeReviewChanges>) {
  const before = target.baseline.sources, notes = observed.notes;
  if (notes.length!==before.length) fail('Live added or removed notes. Capture the Clip as a new score to keep those changes.');
  const matched = matchedSources(before,notes,true).map((row,index) => {
    const {originHash,pressureKeys} = before[index]!;
    return {...row, ...(originHash === undefined ? {} : {originHash}), ...(pressureKeys ? {pressureKeys} : {})};
  });
  const sources = sourcesFromScoreClipReadback(matched,observed);
  const changed = sources.flatMap((row,i)=>{
    const old=before[i]!;
    const fields=clipMusicFields.filter(key=>clipMusicValue(row,key)!==clipMusicValue(old,key));
    if (!fields.every(key=>key==='pitch' || key==='startTime' || key==='duration' || key==='velocity' || key==='releaseVelocity'))
      fail('This Clip changed note mute, probability or velocity deviation. Capture the Clip as a new score to keep these changes.');
    return fields.length ? [{old,row,fields}] : [];
  });
  const noEdit = {sources,document:undefined,sourceId:undefined,verify:undefined};
  if (!changed.length) return noEdit;
  const active=activeProjectClipTargets(owner,ledger);
  async function project(document:ScoreOwnerDocument,t:ProjectClipTarget,origins?:Map<string,PerformanceOrigin>) {
    return (await projectTargetLanes(document,t,ledger.leafSourceId,undefined,origins)).lanes;
  }
  const origins = new Map<string,PerformanceOrigin>();
  const local = await project(owner,target,origins), laneIndex = target.laneIndex;
  const expected = new Map((local[laneIndex] ?? []).map(row=>[row.id,{...row}]));
  const first = origins.get(changed[0]!.row.id) ?? changedOwner();
  const sourceId=owner.version===3 ? target.sourceId ?? first.sourceId : undefined;
  const leaf=owner.version===3 ? projectSource(owner,sourceId ?? changedOwner()).document : owner;
  const changes: PublishedNoteChange[] = [];
  for (const {old,row,fields} of changed) {
    const origin=origins.get(row.id), current=expected.get(row.id);
    if (!current || !origin || origin.sourceId!==first.sourceId || origin.partId!==first.partId ||
        row.originHash!==current.originHash) changedOwner();
    changes.push({origin,baseline:old,local:current,observed:row,fields});
    const merged={...current};
    for (const field of fields) merged[field]=clipMusicValue(row,field);
    expected.set(row.id,merged);
  }
  const {document,touched,timing} = applyPublishedNoteEdits(leaf,changes,reviews?.forSource(sourceId));
  // Only a native rewrite may advance membership evidence. Live values remain the observed rows.
  for (const row of sources) {
    const rewrite = timing.get(row.id);
    if (!rewrite) continue;
    const evidence = sourceEvidence({...origins.get(row.id)!,members:rewrite.members});
    row.originHash=evidence.originHash!;
    expected.get(row.id)!.originHash=evidence.originHash!;
  }
  const projectParts=new Set(owner.version===3 ? owner.occurrences.filter(o=>o.sourceId===sourceId)
    .map(o=>laneDisplayPrefix(o.laneId??o.id)+first.partId) : []);
  // Native note IDs are reused across visits. A timing edit can enter a source window
  // that did not contain the note at publication.
  async function projectVisits(project:ScoreOwnerDocument, members:ReadonlySet<string>) {
    const visits=new Map<string,PerformanceOrigin>();
    await projectScoreNotes(project,{parts:projectParts,origins:visits});
    const seen=new Map<string,string>();
    for (const origin of visits.values()) for (const id of origin.members) if (origin.sourceId===sourceId && members.has(id)) {
      if (seen.has(id) || origin.repeated) sharedPublishedNote();
      seen.set(id,origin.visitId!);
    }
    return seen;
  }
  const visits = owner.version===3 && projectParts.size ? await projectVisits(owner,touched) : undefined;
  async function verify(candidate:ScoreOwnerDocument) {
    const candidateOrigins = new Map<string,PerformanceOrigin>();
    const merged = await project(candidate,target,candidateOrigins);
    for (const [id,{target:span}] of timing) {
      const played = candidateOrigins.get(id)?.performed;
      if (!played || played.traversal!==origins.get(id)!.performed.traversal ||
          !played.start.equals(span.start) || !played.end.equals(span.end))
        fail('The performed timing cannot be written exactly at this score position. Capture the Clip as a new score.');
    }
    if (local.length!==merged.length || merged.some((lane,i)=>!sameRows(lane,i===laneIndex ? [...expected.values()] : local[i]!)))
      fail('This edit changes a Clip lane or another performed note. Capture the Clip as a new score.');
    if (visits && timing.size) {
      const retained = new Set<string>();
      for (const [id,rewrite] of timing) for (const member of origins.get(id)!.members)
        if (rewrite.members.includes(member)) retained.add(member);
      const after = await projectVisits(candidate,retained);
      for (const id of retained) if (after.get(id)!==visits.get(id)) sharedPublishedNote();
    }
    if (leaf===document) return;
    for (const peer of active) {
      if (peer.targetId===target.targetId) continue;
      const samePart = peer.sourceId === undefined ? projectParts.has(peer.partId)
        : peer.sourceId === (target.sourceId ?? sourceId) && peer.partId === first.partId;
      if (!samePart && !timing.size) continue;
      const peerLane = peer.projection === 'notes' ? peer.laneIndex : 0;
      if (!sameRows((await project(owner,peer))[peerLane] ?? [],(await project(candidate,peer))[peerLane] ?? []))
        fail('This edit would also change another linked Clip. Capture this Clip as a new score.');
    }
  }
  return {document,sourceId,sources,verify};
}
