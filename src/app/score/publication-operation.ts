import { MidiClip, MidiTrack, type ExtensionContext } from '@ableton-extensions/sdk';
import { isDeepStrictEqual } from 'node:util';
import { requiresExplicitConfirmation, validateAgentPlan, type AgentPlan } from '../../agent/actions.js';
import { assertEditScopesAllow } from '../../agent/edit-scopes.js';
import { uiMessage, UiMessageError } from '../../i18n/ui-message.js';
import { requiredEditScopesForAction, requiredEditScopesForPlan } from '../../live/action-permissions.js';
import { captureScoreClip, type ScoreClipSnapshot } from '../../live/score-binding.js';
import { scoreClipSnapshotMatches, sourcesFromScoreClipReadback } from '../../live/score-edit.js';
import { executeAgentPlanWithProgress } from '../../live/executor.js';
import type { LiveInteractionContext } from '../../live/context.js';
import { indexMusicXml } from '../../score/index.js';
import { parseMusicXml } from '../../score/xml.js';
import { projectScoreNotes } from '../../score/note-performance.js';
import { scoreOwnerView, type ScoreOwnerDocument } from '../../score/project.js';
import { clipFractionNumber } from '../../score/clip-time.js';
import { resolveLinkedPart } from '../../score/linked-clip-projection.js';
import { throwIfAborted } from '../../runtime/host.js';
import { createStorageId } from '../../storage/id.js';
import { appendSessionEvent, loadSessionRecoveryEvents } from '../../storage/events.js';
import { ScoreDraftRevisionError } from '../../storage/score-drafts.js';
import { readScoreLiveRecordInDraft, type ScoreLiveRecord } from '../../storage/score-live.js';
import { activeProjectClipTargets, projectFrontExtension, unresolvedProjectOperation, scorePublicationDigest, scorePublicationPending, withProjectClipLedger, type ProjectClipLedger, type ScorePublicationPart, type ScorePublicationIntent, type ScorePublicationReceipt } from '../../storage/score-live-project.js';
import { listSessionsInTransaction, type AgentSession } from '../../storage/sessions.js';
import type { ScoreLivePlanAction } from '../../ui/score-state.js';
import { preflightAgentPlan } from '../agent-request.js';
import type { LiveMutationQueue } from '../live-mutation-queue.js';
import { createToolScope } from '../tools/tool-scope.js';
import { decidePlanApproval } from '../tools/tool-approvals.js';
import { splitLiveNoteLanes } from './note-lanes.js';

type Api=ExtensionContext<'1.0.0'>;
type Owner={storageDirectory:string;sessionId:string;draftId:string;projectKey:string};
type Host={context:Api;interaction:LiveInteractionContext;mutationQueue:LiveMutationQueue};
export interface ScorePublicationRequest {sourceId?:string;partIds:string[];startBeat:number;syncTempo:boolean}
const unresolved=()=>new UiMessageError(uiMessage('Check the previous Live score operation before syncing again.'));
const changed=()=>new UiMessageError(uiMessage('The score or Live Set changed. Review the current score before creating MIDI tracks.'));
const publicationPending=scorePublicationPending;
export {publicationPending};
const matchesPlacement=(part:ScorePublicationPart,snapshot:ScoreClipSnapshot)=>snapshot.location.kind==='arrangement' &&
  snapshot.startTime===part.startBeat && snapshot.duration===part.durationBeats && snapshot.startMarker===0 && snapshot.endMarker>=part.durationBeats;

async function recordReceipts(owner:Owner) {
  const {storageDirectory:dir,sessionId,draftId,projectKey}=owner;
  const receipts=await withProjectClipLedger(dir,sessionId,draftId,{projectKey},async ledger=>ledger.publicationReceipts??[]);
    for(const receipt of receipts) {
      if(receipt.eventRecorded)continue;
      const events=await loadSessionRecoveryEvents(dir,sessionId);
      if(!events.some(e=>e.kind==='apply_result'&&e.applyOperation?.id===receipt.id))
        await appendSessionEvent(dir,sessionId,{kind:'apply_result',content:'Score MIDI tracks checked in Live.',applyOperation:{id:receipt.id,status:receipt.status}});
      await withProjectClipLedger(dir,sessionId,draftId,{projectKey},async(ledger,_head,_tx,persist)=>{
        const current=ledger.publicationReceipts?.find(r=>r.id===receipt.id);
        if(!current||!isDeepStrictEqual(current,receipt))throw new ScoreDraftRevisionError();
        current.eventRecorded=true;await persist();
      });
    }
}

/** Only returned SDK identities establish ownership of a newly created object. */
export async function recheckScorePublication(owner:Owner,context:Api,assertCurrent:()=>void) {
  const {storageDirectory:dir,sessionId,draftId,projectKey}=owner;
  await withProjectClipLedger(dir,sessionId,draftId,{projectKey},async(ledger,head,_tx,persist)=>{
    const operation=ledger.publication;if(!operation)return;
    assertCurrent();
    if(String(context.application.song.handle.id)!==operation.songId)throw changed();
    const targets:ProjectClipLedger['targets']=[];
    for(const part of operation.parts) {
      if(!part.trackStarted)continue;
      const track=context.application.song.tracks.find(t=>String(t.handle.id)===part.trackId);
      if(!(track instanceof MidiTrack) || !part.clipId || !part.createdSnapshot)throw unresolved();
      const clip=track.arrangementClips.find(c=>String(c.handle.id)===part.clipId);
      if(!(clip instanceof MidiClip))throw unresolved();
      const {snapshot}=captureScoreClip(context,clip);
      if(!matchesPlacement(part,snapshot)||!scoreClipSnapshotMatches(snapshot,part.createdSnapshot,part.sources))throw unresolved();
      targets.push({targetId:part.targetId,projection:'notes',...(operation.sourceId?{sourceId:operation.sourceId}:{}),partId:part.partId,laneIndex:part.laneIndex??0,projectBeat:operation.projectBeat,
        baseline:{identity:{song:operation.songId,track:part.trackId!,parent:part.trackId!,clip:part.clipId},sourceRevision:0,documentRevision:operation.revision,
          snapshot,sources:sourcesFromScoreClipReadback(part.sources,snapshot)}});
    }
    const tempo=operation.tempo;
    if(tempo?.attempted && context.application.song.tempo!==tempo.value && context.application.song.tempo!==tempo.before)throw unresolved();
    const receipt:ScorePublicationReceipt={id:operation.id,digest:operation.digest,revision:operation.revision,eventRecorded:false,targetIds:targets.map(t=>t.targetId!),
      status:targets.length===operation.parts.length && (!tempo||context.application.song.tempo===tempo.value)?'applied':targets.length||tempo?.attempted&&context.application.song.tempo===tempo.value?'partial':'cancelled'};
    const confirmedTargets=new Set(targets.map(target=>target.targetId));
    const completeParts=new Set(operation.parts.map(part=>part.partId));
    for(const expected of operation.parts)if(!confirmedTargets.has(expected.targetId))completeParts.delete(expected.partId);
    for(const target of targets)if(!completeParts.has(target.partId))target.retired=true;
    for(const previous of activeProjectClipTargets(head,ledger)) if(previous.projection==='notes' &&
      targets.some(target=>!target.retired&&target.partId===previous.partId && target.sourceId===previous.sourceId)) previous.retired=true;
    ledger.targets.push(...targets);(ledger.publicationReceipts??=[]).push(receipt);delete ledger.publication;await persist();
  });
  await recordReceipts(owner);
}

export async function prepareScorePublication(owner:Owner,host:Host,session:AgentSession,document:ScoreOwnerDocument,request:ScorePublicationRequest,
  signal:AbortSignal,assertCurrent:()=>void,recoveryAvailable:()=>Promise<unknown>) {
  const {storageDirectory:dir,sessionId,draftId,projectKey}=owner,{context}=host;
  const songId=String(context.application.song.handle.id),options={projectKey,signal,assertCurrent};
  const selected=request.sourceId===undefined?document:document.version===3?document.sources.find(s=>s.id===request.sourceId)?.document:undefined;
  if(!selected)throw changed();
  const parts=indexMusicXml(parseMusicXml(scoreOwnerView(selected).xml)).view.parts;
  if(!request.partIds.length || new Set(request.partIds).size!==request.partIds.length || request.partIds.some(id=>!parts.some(p=>p.id===id)) ||
    !Number.isFinite(request.startBeat)||request.startBeat<0)throw changed();
  let retainedLeaf:ScoreLiveRecord|undefined;
  const saved=await withProjectClipLedger(dir,sessionId,draftId,options,async(ledger,head,tx)=>{
    if(!isDeepStrictEqual(head,document))throw new ScoreDraftRevisionError();
    if(unresolvedProjectOperation(ledger)||ledger.set?.operation||publicationPending(ledger))throw unresolved();
    if(document.version!==3&&!ledger.leafSourceId){retainedLeaf=await readScoreLiveRecordInDraft(tx,dir,sessionId,draftId);
      if(retainedLeaf?.pending||retainedLeaf?.receipts.some(r=>!r.eventRecorded))throw unresolved();}
    return ledger;
  },true);
  await recoveryAvailable();assertCurrent();
  const performance=await projectScoreNotes(selected,{signal});
  const durationBeats=clipFractionNumber(performance.end);
  if(!(durationBeats>0))throw new UiMessageError(uiMessage('Add music or a measured rest before creating a Live Clip.'));
  const sourceId=request.sourceId??(document.version!==3?saved.leafSourceId??createStorageId('score-source'):undefined);
  // Whole-project playback uses displayed zero; the ledger retains coordinates before front extension.
  const projectBeat=sourceId===undefined?-projectFrontExtension(activeProjectClipTargets(document,saved)):0;
  const operation:ScorePublicationIntent={id:createStorageId('score-publish'),digest:'',revision:document.revision,songId,projectBeat,
    ...(sourceId?{sourceId}:{}),parts:request.partIds.flatMap(partId=>{
      const name=parts.find(p=>p.id===partId)!.name;
      const lanes=splitLiveNoteLanes(performance.notes.filter(n=>n.partId===partId).map(n=>({id:n.id,pitch:n.pitch,startTime:clipFractionNumber(n.start),duration:clipFractionNumber(n.end.sub(n.start)),velocity:n.velocity,releaseVelocity:n.releaseVelocity,selected:false})));
      return lanes.map((sources,laneIndex)=>({targetId:createStorageId('score-target'),partId,laneIndex,name:laneIndex?`${name} · ${laneIndex+1}`:name,
        startBeat:request.startBeat,durationBeats,sources}));
    })};
  if(request.syncTempo && performance.initialTempo!==undefined)operation.tempo={before:context.application.song.tempo,value:performance.initialTempo};
  operation.digest=scorePublicationDigest(operation);
  const message='Create MIDI tracks from score';
  const stages:AgentPlan[]=operation.parts.map(part=>validateAgentPlan({message,actions:[
    {type:'create_midi_track',name:part.name,ref:part.targetId},
    {type:'create_midi_clip',trackRef:part.targetId,name:part.name,startBeat:part.startBeat,durationBeats:part.durationBeats,notes:part.sources.map(({id:_id,selected:_selected,...note})=>note)},
  ]}));
  if(operation.tempo)stages.push(validateAgentPlan({message,actions:[{type:'set_tempo',tempo:operation.tempo.value}]}));
  const actions=stages.flatMap(p=>p.actions) as ScoreLivePlanAction[];
  const approval=stages.find(requiresExplicitConfirmation)??stages[0]!;
  const scope=createToolScope({storageDirectory:dir,projectKey,session,signal});
  const check=()=>{throwIfAborted(signal);assertCurrent();if(String(context.application.song.handle.id)!==songId)throw changed();};
  const preflight=(plan:AgentPlan)=>preflightAgentPlan(context,host.interaction,plan,signal,undefined,undefined,{
    refresh:()=>scope.readEditScopes(),assert:(plan,bindings)=>assertEditScopesAllow(requiredEditScopesForPlan(context,plan,bindings),scope.currentEditScopes()),
  });
  const guards:Awaited<ReturnType<typeof preflight>>[]=[];for(const stage of stages)guards.push(await preflight(stage));
  const decision=await decidePlanApproval(dir,sessionId,approval,async()=>false);check();
  return {actions,requiresReview:!decision.confirmed,async execute(confirmed:boolean) {
    scope.subscribe();
    try {
      await host.mutationQueue.run(signal,async()=>{
        await recoveryAvailable();check();for(const guard of guards){await guard();check();}
        await withProjectClipLedger(dir,sessionId,draftId,options,async(ledger,head,tx,persist)=>{
          if(!isDeepStrictEqual(head,document)||!isDeepStrictEqual(ledger,saved)||publicationPending(ledger)||unresolvedProjectOperation(ledger)||ledger.set?.operation)throw changed();
          if(document.version!==3)ledger.leafSourceId=operation.sourceId!;
          if(retainedLeaf&&document.version!==3) {
            if(!isDeepStrictEqual(await readScoreLiveRecordInDraft(tx,dir,sessionId,draftId),retainedLeaf))throw changed();
            const groupId=retainedLeaf.targetGroupId??'legacy-clip';
            ledger.targets.push({sourceId:ledger.leafSourceId!,groupId,partId:resolveLinkedPart(document,groupId,retainedLeaf.targetPartId),baseline:retainedLeaf.baseline,projectBeat:0});
          }
          ledger.publication=operation;await persist();
        },true);
        await appendSessionEvent(dir,sessionId,{kind:'apply_requested',content:message,applyOperation:{id:operation.id,status:'proposed'}});
        for(const [stageIndex,stage] of stages.entries()) {
          const guard=await preflight(stage),bindings=await guard();check();
          await withProjectClipLedger(dir,sessionId,draftId,{projectKey},async(ledger,head,tx,persist)=>{
            const current=ledger.publication;
            if(current?.id!==operation.id||!isDeepStrictEqual(head,document))throw changed();
            const part=current.parts[stageIndex];
            await scope.readEditScopes(tx);
            if(!confirmed) {
              const liveSession=(await listSessionsInTransaction(tx,dir,projectKey)).find(s=>s.id===sessionId&&!s.archivedAt);
              if(liveSession?.approvalMode!=='everything'&&!(liveSession?.approvalMode==='low-risk'&&!requiresExplicitConfirmation(approval)))throw changed();
            }
            const assertAction=(index:number)=>{
              check();assertEditScopesAllow(requiredEditScopesForAction(context,stage.actions[index]!,index,bindings),scope.currentEditScopes());
              if(!part&&current.tempo&&context.application.song.tempo!==current.tempo.before)throw changed();
            };
            if(!part){assertAction(0);current.tempo!.attempted=true;await persist();}
            await executeAgentPlanWithProgress(context,stage,host.interaction.target,signal,bindings,assertAction,undefined,undefined,part?{
              async before(index,kind){await scope.readEditScopes(tx);assertAction(index);if(kind==='track')part.trackStarted=true;else part.clipStarted=true;await persist();},
              async created(_index,object){
                if(object instanceof MidiTrack)part.trackId=String(object.handle.id);
                else {part.clipId=String(object.handle.id);part.createdSnapshot=captureScoreClip(context,object).snapshot;}
                await persist();
                if(object instanceof MidiClip&&!matchesPlacement(part,part.createdSnapshot!))throw changed();
              },
            }:undefined);
          });
        }
        await recheckScorePublication(owner,context,check);
      });
    } finally {scope.close();}
  }};
}
