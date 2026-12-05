import type {TestContext} from 'node:test';
import { Buffer } from 'node:buffer';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createScoreWindowState } from '../../../../src/app/score/window-state.js';
import { LiveMutationQueue } from '../../../../src/app/live-mutation-queue.js';
import type { ScoreOwnerDocument } from '../../../../src/score/project.js';
import { createScoreDraft } from '../../../../src/storage/score-drafts.js';
import { readProjectClipLedger } from '../../../../src/storage/score-live-project.js';
import { createSession } from '../../../../src/storage/sessions.js';
import { scorePublicationHost } from '../../../live/support/score-publication-host.js';

export const publicationScore = '<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part><score-part id="P2"><part-name>Bass</part-name></score-part></part-list>' + ['P1','P2'].map((id,i)=>`<part id="${id}"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes><direction id="words-${id}"><direction-type><words>Keep this</words></direction-type><sound tempo="108"/></direction><barline location="left"><repeat direction="forward"/></barline><note id="note-${id}"><pitch><step>C</step><octave>${4-i}</octave></pitch><duration>4</duration><type>whole</type></note><barline location="right"><repeat direction="backward"/></barline></measure></part>`).join('')+'</score-partwise>';

export async function publicationWindow(t:TestContext, input: string | Uint8Array | ScoreOwnerDocument = publicationScore) {
  const host = scorePublicationHost();
  const dir=await mkdtemp(join(tmpdir(),'score-publish-')),session=await createSession(dir,{projectKey:'score',title:'Publication',scope:{kind:'selection',identity:'set',label:'Set'}});
  const queue=new LiveMutationQueue(),options={storageDirectory:dir,sessionId:session.id,projectKey:'score',live:{context:host.context,interaction:{target:{}} as never,mutationQueue:queue}};
  if (typeof input==='object' && !(input instanceof Uint8Array)) await createScoreDraft(dir,session.id,{id:'test-score',projectKey:'score',document:input});
  const window=await createScoreWindowState(options);
  if (typeof input==='string' || input instanceof Uint8Array) await window.importFile(typeof input === 'string' ? 'Original.musicxml' : 'Original.mid',Buffer.from(input));
  t.after(async()=>{await window.close();await rm(dir,{recursive:true,force:true});});
  const params=()=>({draftId:window.snapshot().draft.id,expectedRevision:window.snapshot().draft.revision});
  const call=(method:string,extra={})=>window.trustedOperate(method,{...params(),...extra});
  const prepare=()=>call('live_publish_prepare',{layoutId: 'full-score', partIds:['P1','P2'],startBeat:16,syncTempo:true});
  const confirm=()=>call('live_confirm_project',{token:window.snapshot().live!.preview!.token});
  const ledger=()=>readProjectClipLedger(dir,session.id,params().draftId,{projectKey:'score'});
  return {...host,window,options,dir,session,queue,params,call,prepare,confirm,ledger,};
}

export async function publishForReadback(h: Awaited<ReturnType<typeof publicationWindow>>, partId: string, sourceId?: string) {
  await h.call('live_publish_prepare', {partIds: [partId], startBeat: 16, syncTempo: false, ...(sourceId ? { sourceId } : { layoutId: 'full-score' })});
  await h.confirm();
  return (await h.ledger())!.targets.at(-1)!;
}
