import { isDeepStrictEqual } from 'node:util';
import { sourcesFromScoreClipReadback } from '../../live/score-edit.js';
import type { ScoreClipSnapshot } from '../../live/score-binding.js';
import { clipMusicFields, clipMusicKey, clipMusicValue, snapshotLiveScoreEvidence } from '../../score/clip-note-values.js';
import { matchPublishedClipNotes } from '../../score/clip-refresh.js';
import { applyPublishedNoteEdits, sharedPublishedNote, type PublishedNoteChange, type PublishedNoteStructure } from '../../score/published-note-edits.js';
import { projectScoreNotes, type PerformanceOrigin } from '../../score/note-performance.js';
import { projectSource, type ScoreOwnerDocument } from '../../score/project.js';
import { laneDisplayPrefix } from '../../score/project-notation.js';
import type { nativeReviewChanges } from '../../score/review-comments.js';
import { ScoreError, type LiveScoreSource } from '../../score/types.js';
import { activeProjectClipTargets, type ProjectClipLedger, type ProjectClipTarget } from '../../storage/score-live-project.js';
import { projectTargetLanes, sourceEvidence } from './live-target.js';
import { missingPublishedOwner, publishedNoteTargets } from './published-note-target.js';

function fail(message:string): never { throw new ScoreError('invalid-edit',message); }
function changedDeletion(): never {
  return fail('Live deleted a note that changed in the score. Capture the Clip as a new score.');
}

function sameOwner(a:LiveScoreSource,b:LiveScoreSource) {
  return a.originHash===b.originHash && isDeepStrictEqual(a.originMembers,b.originMembers);
}

function sameRows(left: readonly LiveScoreSource[], right: readonly LiveScoreSource[]) {
  const byId = new Map(right.map(row=>[row.id,row]));
  return left.length === right.length && left.every(row=>{
    const peer=byId.get(row.id);
    return peer && sameOwner(peer,row) && isDeepStrictEqual(peer.pressureKeys,row.pressureKeys) && clipMusicKey(peer)===clipMusicKey(row);
  });
}

export async function preparePublishedClipRefresh(owner: ScoreOwnerDocument, ledger: ProjectClipLedger, target: Extract<ProjectClipTarget, { projection: 'notes' }>,
  observed: ScoreClipSnapshot, reviews?:ReturnType<typeof nativeReviewChanges>) {
  const before = new Map(target.baseline.sources.map(row=>[row.id,row]));
  const {matched,added,deleted} = matchPublishedClipNotes(target.baseline.sources,observed.notes);
  const sources:LiveScoreSource[] = matched.map(row=>({...row,...snapshotLiveScoreEvidence(before.get(row.id)!)}));
  const changed = sources.flatMap(row=>{
    const old=before.get(row.id)!;
    const fields=clipMusicFields.filter(key=>clipMusicValue(row,key)!==clipMusicValue(old,key));
    if (!fields.every(key=>key==='pitch' || key==='startTime' || key==='duration' || key==='velocity' || key==='releaseVelocity'))
      fail('This Clip changed note mute, probability or velocity deviation. Capture the Clip as a new score to keep these changes.');
    return fields.length ? [{old,row,fields}] : [];
  });
  if (!changed.length && !added.length && !deleted.length)
    return {sources:sourcesFromScoreClipReadback(sources,observed),document:undefined,sourceId:undefined,verify:undefined};

  const active=activeProjectClipTargets(owner,ledger);
  async function project(document:ScoreOwnerDocument,t:ProjectClipTarget,origins?:Map<string,PerformanceOrigin>) {
    return (await projectTargetLanes(document,t,ledger.leafSourceId,undefined,origins)).lanes;
  }
  const origins = new Map<string,PerformanceOrigin>();
  const local = await project(owner,target,origins), laneIndex = target.laneIndex;
  const expected = new Map((local[laneIndex] ?? []).map(row=>[row.id,{...row}]));
  const targets=publishedNoteTargets(owner,target);
  const nativeSource=(origin:PerformanceOrigin)=>owner.version===3 ? target.sourceId??origin.sourceId : undefined;
  let editTarget: {sourceId:string|undefined; partId:string} | undefined;
  function claim(sourceId:string|undefined,partId:string) {
    if (editTarget && (editTarget.sourceId!==sourceId || editTarget.partId!==partId))
      fail('These Live edits affect more than one score source or part. Capture the Clip as a new score.');
    editTarget={sourceId,partId};
  }
  const changes: PublishedNoteChange[] = [], removals: PublishedNoteStructure['deleted'][number][] = [];
  for (const {old,row,fields} of changed) {
    const origin=origins.get(row.id), current=expected.get(row.id);
    if (!current || !origin || !sameOwner(row,current)) missingPublishedOwner();
    claim(nativeSource(origin),origin.partId);
    changes.push({origin,baseline:old,local:current,observed:row,fields});
    const merged={...current};
    for (const field of fields) merged[field]=clipMusicValue(row,field);
    expected.set(row.id,merged);
  }
  for (const deletedRow of deleted) {
    const baseline=before.get(deletedRow.id)!, current=expected.get(baseline.id), origin=origins.get(baseline.id);
    if (!current) {
      if (origin || !targets.nativeDeletion(baseline)) changedDeletion();
      continue;
    }
    if (!origin || !sameOwner(baseline,current) || clipMusicKey(baseline)!==clipMusicKey(current)) changedDeletion();
    claim(nativeSource(origin),origin.partId);
    removals.push({origin,baseline});
    expected.delete(baseline.id);
  }

  const additions: {input:PublishedNoteStructure['added'][number]; position:Awaited<ReturnType<typeof targets.addition>>}[] = [];
  for (const row of added) {
    if (clipMusicValue(row,'muted') || clipMusicValue(row,'probability')!==1 || clipMusicValue(row,'velocityDeviation')!==0)
      fail('This Clip changed note mute, probability or velocity deviation. Capture the Clip as a new score to keep these changes.');
    const position=await targets.addition(row);
    const sameOnset=[...expected.values()].find(current=>current.pitch===row.pitch && current.startTime===row.startTime);
    if (sameOnset) {
      const origin=origins.get(sameOnset.id);
      if (!before.has(sameOnset.id) && origin?.complete && !origin.repeated &&
          (nativeSource(origin))===position.sourceId && origin.partId===position.partId &&
          origin.visitId===position.visitId && clipMusicKey(sameOnset)===clipMusicKey(row)) {
        sources.push({...row,id:sameOnset.id,...sourceEvidence(origin)});
        continue;
      }
      fail('Live and the score added different notes at the same pitch and beat. Capture the Clip as a new score.');
    }
    claim(position.sourceId,position.partId);
    const anchors=[...expected.values()].flatMap(current=>{
      const origin=origins.get(current.id);
      return current.startTime===row.startTime && current.duration===row.duration && origin?.ordinary && origin.complete && !origin.repeated &&
        (nativeSource(origin))===position.sourceId && origin.partId===position.partId && origin.visitId===position.visitId
        ? [{id:current.id,members:origin.members}] : [];
    });
    additions.push({input:{observed:row,partId:position.partId,span:position.span,anchors},position});
  }
  if (!editTarget) return {sources:sourcesFromScoreClipReadback(sources,observed),document:undefined,sourceId:undefined,verify:undefined};

  const {sourceId,partId}=editTarget;
  const leaf=owner.version===3 ? projectSource(owner,sourceId ?? missingPublishedOwner()).document : owner;
  const {document,touched,timing,inserted} = applyPublishedNoteEdits(leaf,changes,reviews?.forSource(sourceId),{deleted:removals,added:additions.map(item=>item.input)});
  // Only a native rewrite may advance membership evidence. Live values remain the observed rows.
  for (const row of sources) {
    const rewrite = timing.get(row.id);
    if (!rewrite) continue;
    const evidence = sourceEvidence({...origins.get(row.id)!,members:rewrite.members});
    const {originHash,originMembers}=evidence;
    Object.assign(row,{originHash,originMembers});
    Object.assign(expected.get(row.id)!,{originHash,originMembers});
  }
  const projectParts=new Set(owner.version===3 ? owner.occurrences.filter(o=>o.sourceId===sourceId)
    .map(o=>laneDisplayPrefix(o.laneId??o.id)+partId) : []);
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
  const visits = owner.version===3 && projectParts.size && touched.size ? await projectVisits(owner,touched) : undefined;
  async function verify(candidate:ScoreOwnerDocument) {
    const candidateOrigins = new Map<string,PerformanceOrigin>();
    const merged = await project(candidate,target,candidateOrigins);
    for (const [id,{target:span}] of timing) {
      const played = candidateOrigins.get(id)?.performed;
      if (!played || played.traversal!==origins.get(id)!.performed.traversal ||
          !played.start.equals(span.start) || !played.end.equals(span.end))
        fail('The performed timing cannot be written exactly at this score position. Capture the Clip as a new score.');
    }
    const confirmed=[...sources], expectedRows=[...expected.values()];
    const candidatesByMember = new Map<string,{id:string;origin:PerformanceOrigin}[]>();
    if (inserted.length) for (const [id,origin] of candidateOrigins) for (const member of origin.members) {
      const candidates=candidatesByMember.get(member) ?? [];
      candidates.push({id,origin});
      candidatesByMember.set(member,candidates);
    }
    for (const [i,members] of inserted.entries()) {
      const {input:{observed:row},position}=additions[i]!;
      const candidates=candidatesByMember.get(members[0]!) ?? [];
      const match=candidates[0];
      if (candidates.length!==1 || !match?.origin.complete || match.origin.repeated ||
          !isDeepStrictEqual([...members].sort(),match.origin.members) ||
          match.origin.partId!==position.partId || match.origin.visitId!==position.visitId ||
          !match.origin.performed.start.equals(position.performed.start) || !match.origin.performed.end.equals(position.performed.end))
        fail('The performed timing cannot be written exactly at this score position. Capture the Clip as a new score.');
      const sourced={...row,id:match.id,...sourceEvidence(match.origin)};
      expectedRows.push(sourced); confirmed.push(sourced);
    }
    for (let i=0;i<Math.max(local.length,merged.length);i++) {
      if (!sameRows(merged[i] ?? [],i===laneIndex ? expectedRows : local[i] ?? []))
        fail('This edit changes a Clip lane or another performed note. Capture the Clip as a new score.');
    }
    if (visits && timing.size) {
      const retained = new Set<string>();
      for (const [id,rewrite] of timing) for (const member of origins.get(id)!.members)
        if (rewrite.members.includes(member)) retained.add(member);
      const after = await projectVisits(candidate,retained);
      for (const id of retained) if (after.get(id)!==visits.get(id)) sharedPublishedNote();
    }
    if (candidate.version===3 && projectParts.size && inserted.length) {
      const after=await projectVisits(candidate,new Set(inserted.flat()));
      for (const [i,members] of inserted.entries()) {
        const visit=additions[i]!.position.visitId;
        if (visit && members.some(id=>after.get(id)!==visit)) sharedPublishedNote();
      }
    }
    if (leaf!==document) for (const peer of active) {
      if (peer.targetId===target.targetId) continue;
      const samePart = peer.sourceId === undefined ? projectParts.has(peer.partId)
        : peer.sourceId === (target.sourceId ?? sourceId) && peer.partId === partId;
      if (!samePart && !timing.size && !removals.length && !inserted.length) continue;
      const peerLane = peer.projection === 'notes' ? peer.laneIndex : 0;
      if (!sameRows((await project(owner,peer))[peerLane] ?? [],(await project(candidate,peer))[peerLane] ?? []))
        fail('This edit would also change another linked Clip. Capture this Clip as a new score.');
    }
    return sourcesFromScoreClipReadback(confirmed,observed);
  }
  return {document,sourceId,sources:undefined,verify};
}
