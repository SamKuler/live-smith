import assert from 'node:assert/strict';
import test from 'node:test';
import { Buffer } from 'node:buffer';
import { StatementSync } from 'node:sqlite';
import { writeMidi } from 'midi-file';
import { createScoreWindowState } from '../../../src/app/score/window-state.js';
import { importClipScore } from '../../../src/score/clip-source.js';
import { importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { projectPitchXml } from '../../../src/score/layout-pitch.js';
import { projectScoreNotes } from '../../../src/score/note-performance.js';
import { exportScoreMidi } from '../../../src/score/midi-export.js';
import { performanceNotes, parseMidiPerformance } from '../../../src/score/midi-performance.js';
import { scorePerformanceView } from '../../../src/score/performance-groups.js';
import { projectFromLeaf } from '../../../src/score/project.js';
import { readScoreDraft, readScoreOriginal } from '../../../src/storage/score-drafts.js';
import { withProjectClipLedger } from '../../../src/storage/score-live-project.js';
import { score, playedNote } from '../../live/support/score-publication-host.js';
import { interceptStoredWrites } from '../../storage/support/sqlite-fault-test-helpers.js';
import { publicationWindow as fixture, publicationScore as xml } from './support/publication-window.js';
import { indexScoreView, soundingPitchInView } from '../../../src/score/index.js';

for(const project of [false,true]) test('published readback rejects exact local pitch divergence hidden by MIDI rounding in '+(project?'project':'leaf'),async t=>{
  const input=score(playedNote('attack',4).replace('<type>','<tie type="start"/><type>')+
    playedNote('tail',4).replace('<type>','<tie type="stop"/><type>'));
  const h=await fixture(t,input);
  if(project)await h.call('edit',{edits:[{type:'set-project-meter',at:'0',groups:[{beats:1,beatType:4}]}]});
  const sourceId=h.window.snapshot().workspace.sources?.[0]?.id;
  const partId=indexScoreView(h.window.snapshot().workspace.document,true).view.parts[1]!.id;
  const target=await publishForReadback(h,partId);
  await h.call('edit',{...(sourceId?{sourceId}:{}),edits:[{type:'set-pitch',noteId:'tail',pitch:{step:'C',octave:4,alter:-1e-17}}]});
  const prior=await readScoreDraft(h.dir,h.session.id,h.params().draftId),ledger=await h.ledger(),original=await readScoreOriginal(h.dir,h.session.id,h.params().draftId),writes={...h.writes};
  const leaf=prior.document.version===3?prior.document.sources[0]!.document:prior.document;
  const exact=indexScoreView(leaf);assert.equal(soundingPitchInView(exact.notes.get('attack')!)!.toFraction(),'5999999999999999999/100000000000000000');
  const history=[h.window.snapshot().workspace.canUndo,h.window.snapshot().workspace.canRedo];
  h.created[0]!.notes[0]!.pitch=62;
  await assert.rejects(h.call('live_reload',{targetId:target.targetId}),/changed the pitch/);
  assert.deepEqual(await readScoreDraft(h.dir,h.session.id,h.params().draftId),prior);
  assert.deepEqual(await h.ledger(),ledger);assert.deepEqual(h.writes,writes);
  assert.deepEqual(await readScoreOriginal(h.dir,h.session.id,h.params().draftId),original);
  assert.deepEqual([h.window.snapshot().workspace.canUndo,h.window.snapshot().workspace.canRedo],history);
  assert.equal(h.window.snapshot().live?.linked,false);assert.equal(h.window.snapshot().live?.preview,undefined);
  assert.equal(h.created[0]!.notes[0]!.pitch,62);
});

const readbackScore = score(playedNote('attack',4).replace('</note>','<lyric><text>Home</text></lyric></note>') +
  playedNote('second',5)).replace('<part id="P2"><measure><attributes><divisions>1</divisions>',
    '<part id="P2"><measure><attributes><divisions>1</divisions><transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose>');

async function publishForReadback(h:Awaited<ReturnType<typeof fixture>>,partId:string,sourceId?:string) {
  await h.call('live_publish_prepare',{partIds:[partId],startBeat:16,syncTempo:false,...(sourceId ? {sourceId} : {})});
  await h.confirm();
  return (await h.ledger())!.targets.at(-1)!;
}

for (const scope of ['leaf', 'project', 'source'] as const)
test('published pitch readback retains attack, voice and resolved review history in '+scope, async t=>{
  const tied = score(playedNote('attack',4).replace('<type>', '<tie type="start"/><voice>1</voice><type>')+
    playedNote('tail',4).replace('<type>', '<tie type="stop"/><voice>1</voice><type>')+
    '<backup><duration>2</duration></backup>'+playedNote('peer',4).replace('<step>C', '<step>G')
      .replace('<type>', '<voice>2</voice><type>'))
    .replace('<part id="P2"><measure><attributes><divisions>1</divisions>',
      '<part id="P2"><measure><attributes><divisions>1</divisions><transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose>');
  const h=await fixture(t,tied);
  if (scope!=='leaf') await h.window.importFile('Other.musicxml',Buffer.from(readbackScore),h.params());
  const sourceId=h.window.snapshot().workspace.sources?.[0]?.id;
  const source=sourceId ? {sourceId} : {};
  const partId=inspectScoreDocument(h.window.snapshot().workspace.document).parts[1]!.id;
  await h.call('edit',{edits:[{type:'set-layout',layout:{id:'solo',name:'Solo',partIds:[partId]}}]});
  const target=await publishForReadback(h,scope==='source'?'P2':partId,scope==='source'?sourceId:undefined);
  const read=()=>readScoreDraft(h.dir,h.session.id,h.params().draftId);
  const original=await readScoreOriginal(h.dir,h.session.id,h.params().draftId);
  const untouched=(await read()).document;
  const peerSource=untouched.version===3 ? untouched.sources[1]!.document : undefined;
  const writes={...h.writes};
  await h.call('edit',{...source,edits:[{type:'add-review-comment',text:'Hold the phrase',target:[{kind:'note',noteId:'tail'}]}]});
  const comment=(await read()).document.reviewComments!.at(-1)!.id;
  await h.call('edit',{edits:[{type:'update-review-comment',commentId:comment,resolution:'resolved'}]});
  await h.call('edit',{...source,edits:[
    {type:'set-note-velocity',noteId:'tail',velocity:111},
    {type:'set-note-release-velocity',noteId:'attack',releaseVelocity:0},
    {type:'swap-voices',voices:['1','2'],range:{start:{partId:'P2',measureIndex:0,offset:'0'},
      end:{partId:'P2',measureIndex:0,offset:'2'},staves:[{partId:'P2',staff:1}]}}
  ]});
  const local=(await read()).document;
  const observed=h.created[0]!.notes.find(note=>note.pitch===58)!;
  assert.equal(observed.velocity,80); observed.pitch=62;
  await h.call('live_reload',{targetId:target.targetId});
  const merged=(await read()).document;
  assert.equal(merged.revision,local.revision+1);
  const leaf=merged.version===3 ? merged.sources[0]!.document : merged;
  assert.deepEqual(inspectScoreDocument(leaf).notes.filter(n=>['attack','tail'].includes(n.id)).map(n=>[n.id,n.voice,n.midiPitch]),
    [['attack','2',62],['tail','2',62]]);
  assert.deepEqual((await projectScoreNotes(leaf,{parts:new Set(['P2'])})).notes.map(n=>[n.pitch,n.velocity,n.releaseVelocity,n.start.toFraction(),n.end.toFraction()]),
    [[62,111,0,'0','2'],[65,80,64,'0','1']]);
  assert.deepEqual(merged.reviewComments,local.reviewComments);
  if(merged.version===3) assert.deepEqual(merged.sources[1]!.document,peerSource);
  const named=await h.call('source_view',{layoutId:'solo',pitchView:'written'});
  assert.deepEqual(named.workspace.document.reviewCommentViews?.map(review=>[review.id,review.resolution,review.detached]),[[comment,'resolved',0]]);
  assert.equal(named.workspace.document.reviewCommentViews![0]!.markers.length,1);
  const native=await h.call('source_view',{...source,pitchView:'written'});
  assert.equal(native.workspace.document.noteVelocities?.tail,111);
  assert.deepEqual(native.workspace.document.noteReleaseVelocities,{attack:0,tail:0});
  assert.deepEqual((await h.ledger())!.targets[0]!.baseline.sources.map(n=>[n.pitch,n.velocity]),[[62,80],[65,80]]);
  assert.equal((await h.ledger())!.targets[0]!.baseline.documentRevision,merged.revision);
  await h.call('history',{direction:'undo'});
  const undo=(await read()).document;
  const undone=undo.version===3?undo.sources[0]!.document:undo;
  assert.deepEqual((await projectScoreNotes(undone,{parts:new Set(['P2'])})).notes.map(n=>[n.pitch,n.velocity]),[[58,111],[65,80]]);
  assert.deepEqual(undo.reviewComments,local.reviewComments);
  await h.call('history',{direction:'redo'});
  const {favoriteId}=await h.call('passage_save',{...source,label:'Read-back phrase',noteIds:['attack','tail'],anchorNoteId:'attack'});
  const beforePreview=await read();
  const {passagePreview}=await h.window.trustedOperate('passage_preview',{...h.params(),id:favoriteId});
  assert.ok('events' in passagePreview);
  assert.deepEqual(passagePreview.events.map(note=>[note.pitch,note.voice,note.duration]),[[62,'2',2]]);
  const {passagePreview:notation}=await h.window.trustedOperate('passage_preview',{...h.params(),id:favoriteId,view:'notation'});
  assert.ok('xml' in notation);
  const written=inspectScoreDocument({xml:notation.xml}).notes;
  const selected=inspectScoreDocument(leaf).notes.filter(note=>['attack','tail'].includes(note.id));
  assert.deepEqual(written.map(note=>[note.pitch,note.voice,note.at,note.duration]),selected.map(note=>[note.pitch,note.voice,note.at,note.duration]));
  assert.deepEqual(await read(),beforePreview);
  assert.deepEqual(await readScoreOriginal(h.dir,h.session.id,h.params().draftId),original);
  assert.deepEqual(h.writes,writes);
  await h.window.close();
  const reopened=await createScoreWindowState({...h.options,source:{kind:'draft',id:h.params().draftId}});
  try {
    const review=await reopened.trustedOperate('live_enable',h.params());
    assert.equal(review.live?.status,'review'); assert.equal(review.live?.linked,false);
    assert.equal(review.live?.preview?.purpose,'notes');
    assert.equal(review.live?.preview?.revision,beforePreview.document.revision);
    assert.deepEqual(h.writes,writes);
  } finally {await reopened.close();}
});

test('readback merges sounding pitch into written notation, retains local music and confirms only observed rows',async t=>{
  const h=await fixture(t,readbackScore), target=await publishForReadback(h,'P2'), writes={...h.writes};
  const data=()=>readScoreDraft(h.dir,h.session.id,h.params().draftId);
  const performance=async()=>performanceNotes(parseMidiPerformance(await exportScoreMidi((await data()).document))).map(n=>n.pitch).sort((a,b)=>a-b);
  assert.equal(target.baseline.snapshot.startTime,16);
  assert.deepEqual(target.baseline.sources.map(row=>[row.startTime,row.pitch]),[[0,58],[1,70]]);
  await h.call('edit',{edits:[{type:'set-pitch',noteId:'second',pitch:{step:'G',octave:5}}]});
  const local=(await data()).document;
  h.created[0]!.notes[0]!.pitch=62; h.created[0]!.notes.reverse();
  const stop=interceptStoredWrites(t,{afterCommit(writes){if(writes.some(w=>w.key.includes('/live-project/'))) throw Error('lost readback acknowledgement');}});
  try {await h.call('live_reload',{targetId:target.targetId});} finally {stop();}
  const head=(await data()).document;
  assert.ok(head.version!==3); assert.equal(inspectScoreDocument(head).notes.find(n=>n.id==='attack')!.pitch?.step,'E');
  assert.match(head.xml,/<text>Home<\/text>/u); assert.deepEqual(await performance(),[60,62,77]);
  const accepted=(await h.ledger())!.targets[0]!.baseline;
  assert.deepEqual(accepted.sources.map(n=>[n.id,n.pitch]),target.baseline.sources.map((n,i)=>[n.id,i===0?62:70]));
  assert.equal(accepted.sourceRevision,1); assert.equal(accepted.documentRevision,local.revision+1);
  assert.equal(h.window.snapshot().live?.linked,false);
  await h.call('history',{direction:'undo'});assert.deepEqual(await performance(),[58,60,77]);
  await h.call('history',{direction:'redo'});assert.deepEqual(await performance(),[60,62,77]);
  assert.deepEqual(h.writes,writes);
  const original=await readScoreOriginal(h.dir,h.session.id,h.params().draftId);
  assert.deepEqual(original!.bytes,Buffer.from(readbackScore));
  await h.window.close();
  const reopened=await createScoreWindowState({...h.options,source:{kind:'draft',id:h.params().draftId}});
  try {
    assert.equal(inspectScoreDocument(reopened.snapshot().workspace.document).notes.find(n=>n.id==='attack')!.midiPitch,62);
    assert.equal((await reopened.trustedOperate('live_enable',h.params())).live?.status,'review');
    assert.deepEqual(h.writes,writes);
  } finally {await reopened.close();}
});

test('a full-project target with no source filter edits its native tied group under the project ledger',async t=>{
  const tied=score(playedNote('attack',4).replace('<type>','<tie type="start"/><type>')+
    playedNote('tail',4).replace('<type>','<tie type="stop"/><type>'));
  const h=await fixture(t,tied);
  await h.window.importFile('Another.musicxml',Buffer.from(readbackScore),h.params());
  const part=inspectScoreDocument(h.window.snapshot().workspace.document).parts[1]!.id;
  const target=await publishForReadback(h,part),writes={...h.writes};
  assert.equal(target.sourceId,undefined); assert.equal(h.created[0]!.notes.length,1);
  h.created[0]!.notes[0]!.pitch=65;
  await h.call('live_reload',{targetId:target.targetId});
  const head=(await readScoreDraft(h.dir,h.session.id,h.params().draftId)).document;
  assert.ok(head.version===3);
  assert.deepEqual(inspectScoreDocument(head.sources[0]!.document).notes.filter(n=>['attack','tail'].includes(n.id)).map(n=>n.midiPitch),[65,65]);
  assert.equal(inspectScoreDocument(head.sources[1]!.document).notes.find(n=>n.id==='attack')!.midiPitch,58);
  assert.equal((await h.ledger())!.targets[0]!.baseline.sources[0]!.pitch,65);
  assert.deepEqual(h.writes,writes);
});

for (const reason of ['expression','conflict','repeat','geometry','count','other target','visit','authority','read drift','revision'] as const)
test('published pitch readback preserves the draft and host on '+reason,async t=>{
  const h=await fixture(t,reason==='repeat'?xml:readbackScore);
  let part='P2';
  if (reason==='other target' || reason==='visit') {
    await h.window.importFile('Another.musicxml',Buffer.from(readbackScore),h.params());
    const sid=h.window.snapshot().workspace.sources![0]!.id;
    if(reason==='other target') await publishForReadback(h,'P2',sid);
    else await h.call('edit',{edits:[{type:'place-occurrence',sourceId:sid,at:'8'}]});
    part=inspectScoreDocument(h.window.snapshot().workspace.document).parts[1]!.id;
  }
  const target=await publishForReadback(h,part), clip=h.created.at(-1)!;
  if(reason==='conflict')await h.call('edit',{edits:[{type:'set-pitch',noteId:'attack',pitch:{step:'F',octave:4}}]});
  clip.notes[0]!.pitch=62;
  if(reason==='expression')clip.notes[1]!.velocity=53;
  if(reason==='geometry')Object.defineProperty(clip.clip,'loopEnd',{value:12});
  if(reason==='count')clip.notes.pop();
  const params=h.params(),prior=await readScoreDraft(h.dir,h.session.id,params.draftId);
  const ledger=await h.ledger(), writes={...h.writes},external=clip.notes.map(n=>({...n}));
  const call={...params,targetId:target.targetId,...(reason==='revision'?{expectedRevision:params.expectedRevision+1}:{})};
  let checks=0;
  await assert.rejects(h.window.trustedOperate('live_reload',call,()=>{
    if(reason==='authority' && ++checks===5)throw Error('connection closed');
    if(reason==='read drift' && ++checks===5)clip.notes[0]!.pitch=68;
  }));
  assert.deepEqual((await readScoreDraft(h.dir,h.session.id,params.draftId)).document,prior.document);
  assert.deepEqual(await h.ledger(),ledger);assert.deepEqual(h.writes,writes);
  assert.deepEqual(clip.notes,reason==='read drift'?external.map((n,i)=>i===0?{...n,pitch:68}:n):external);
  const fresh=await h.call('live_capture_new',{targetId:target.targetId});
  assert.notEqual(fresh.draft.id,params.draftId);assert.deepEqual(h.writes,writes);
});

for (const kind of ['midi','clip','mixed'] as const) test('published '+kind+' readback preserves recorded endpoints, expression, IDs and standard MIDI',async t=>{
  const recorded={pitch:60,startTime:.125,duration:1,velocity:83,releaseVelocity:26,probability:.4,velocityDeviation:3};
  const imported=await importClipScore([recorded],{title:'Original',sourceEndBeat:4});
  const mixed=scorePerformanceView(imported.document);
  // An unbound written note shares the recorded part, with its own identity and expression.
  mixed.xml=mixed.xml.replace('</measure>',playedNote('written',5)+'</measure>');
  const midi=Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:480},tracks:[[
    {type:'controller',channel:0,controllerType:1,value:37,deltaTime:0},
    {type:'noteOn',channel:0,noteNumber:60,velocity:83,deltaTime:60},
    {type:'noteOff',channel:0,noteNumber:60,velocity:26,deltaTime:480},{type:'endOfTrack',deltaTime:880}]]}));
  const h=await fixture(t,kind==='midi'?midi:kind==='clip'?imported.document:mixed);
  const partId=inspectScoreDocument(h.window.snapshot().workspace.document).parts[0]!.id;
  const target=await publishForReadback(h,partId), writes={...h.writes};
  const read=async()=>{const doc=(await readScoreDraft(h.dir,h.session.id,h.params().draftId)).document;assert.ok(doc.version!==3);return doc;};
  const before=await read(), events=async(doc:typeof before)=>parseMidiPerformance(await exportScoreMidi(doc));
  const recordedNotes=performanceNotes(await events(before));
  h.created[0]!.notes.find(n=>n.pitch===60)!.pitch=63;
  await h.call('live_reload',{targetId:target.targetId});
  const after=await read(), performance=await events(after);
  assert.deepEqual(performanceNotes(performance),recordedNotes.map(n=>n.pitch===60?{...n,pitch:63}:n));
  assert.deepEqual((await h.ledger())!.targets[0]!.baseline.sources.map(n=>n.id),target.baseline.sources.map(n=>n.id));
  assert.deepEqual(scorePerformanceView(after).bindings,scorePerformanceView(before).bindings);
  if(kind==='midi') {
    assert.ok(performance.tracks.flatMap(t=>t.events).some(e=>e.kind==='channel'&&e.status===0xb0&&e.data[0]===1&&e.data[1]===37));
    assert.deepEqual((await readScoreOriginal(h.dir,h.session.id,h.params().draftId))!.bytes,Buffer.from(midi));
  } else {
    const group=scorePerformanceView(after).groups[0]!;assert.ok(group.kind==='clip');
    assert.deepEqual(group.sources[0],{...scorePerformanceView(imported.document).groups.flatMap(g=>g.kind==='clip'?g.sources:[])[0],pitch:63});
  }
  assert.deepEqual(h.writes,writes);
});

test('published full-project crop, native TAB and lane reassignment refuse the complete external pitch batch',async t=>{
  const cropped=projectFromLeaf(importScoreDocument(score(playedNote('long',4).replace('<duration>1','<duration>4').replace('quarter','whole'))));
  Object.assign(cropped.occurrences[0]!,{sourceStart:'1',sourceEnd:'3'});
  const tab=readbackScore.replace('<part id="P2"><measure><attributes>','<part id="P2"><measure><attributes><clef><sign>TAB</sign><line>5</line></clef>');
  const chord=score(playedNote('a',4).replace('<duration>1','<duration>2').replace('quarter','half')+playedNote('b',5).replace('<pitch>','<chord/><pitch>'));
  for (const input of [cropped,tab,chord]) {
    const h=await fixture(t,input),part=inspectScoreDocument(h.window.snapshot().workspace.document).parts[1]!.id;
    const target=await publishForReadback(h,part), writes={...h.writes}, before=await readScoreDraft(h.dir,h.session.id,h.params().draftId);
    const notes=h.created[0]!.notes;notes[input===chord?1:0]!.pitch=input===chord?60:62;
    await assert.rejects(h.call('live_reload',{targetId:target.targetId}),/part of the original|tablature|changes a Clip lane/);
    assert.deepEqual((await readScoreDraft(h.dir,h.session.id,h.params().draftId)).document,before.document);
    assert.deepEqual((await h.ledger())!.targets[0],target);assert.deepEqual(h.writes,writes);
  }
});

test('concert-pitch native score and named part retain concert and written views after published readback',async t=>{
  const concert=projectPitchXml(importScoreDocument(readbackScore).xml,'concert');
  const h=await fixture(t,concert);
  await h.call('edit',{edits:[{type:'set-layout',layout:{id:'solo',name:'Solo',partIds:['P2']}}]});
  await h.call('live_publish_prepare',{partIds:['P2'],startBeat:16,syncTempo:false});await h.confirm();
  const target=(await h.ledger())!.targets[0]!,writes={...h.writes};
  h.created[0]!.notes[0]!.pitch=62;
  await h.call('live_reload',{targetId:target.targetId});
  const doc=(await readScoreDraft(h.dir,h.session.id,h.params().draftId)).document;assert.ok(doc.version!==3);
  for (const [mode,step] of [['concert','D'],['written','E']] as const)
    assert.equal(inspectScoreDocument({...doc,xml:projectPitchXml(doc.xml,mode)}).notes.find(n=>n.id==='attack')!.pitch?.step,step);
  assert.deepEqual(doc.layouts?.find(l=>l.id==='solo')?.partIds,['P2']);assert.deepEqual(h.writes,writes);
});

test('a linked target arriving after the read rejects the publication baseline and draft CAS together',async t=>{
  const h=await fixture(t,readbackScore),target=await publishForReadback(h,'P2'),params=h.params(),writes={...h.writes};
  const prior=await readScoreDraft(h.dir,h.session.id,params.draftId);h.created[0]!.notes[0]!.pitch=62;
  let arriving:Promise<void>|undefined;
  const get=StatementSync.prototype.get;
  const read=t.mock.method(StatementSync.prototype,'get',function(this:StatementSync,...args:Parameters<typeof get>) {
    const result=Reflect.apply(get,this,args);
    if (!arriving && String(args[0]).includes('/live-project/') && this.sourceSQL.startsWith('SELECT * FROM entries WHERE path='))
      arriving=withProjectClipLedger(h.dir,h.session.id,params.draftId,{projectKey:'score'},async(ledger,_head,_tx,persist)=>{
        ledger.targets.push({...target,targetId:'arriving-target'});await persist();
      });
    return result;
  });
  try {await assert.rejects(h.call('live_reload',{targetId:target.targetId}));}
  finally {read.mock.restore();await arriving;}
  assert.ok(arriving);assert.deepEqual((await h.ledger())!.targets,[target,{...target,targetId:'arriving-target'}]);
  assert.deepEqual(await readScoreDraft(h.dir,h.session.id,params.draftId),prior);assert.deepEqual(h.writes,writes);
});


for (const localEdit of [false,true]) test('legacy published row ownership with '+(localEdit?'a newer':'the original')+' revision',async t=>{
  const h=await fixture(t,readbackScore),target=await publishForReadback(h,'P2');
  await withProjectClipLedger(h.dir,h.session.id,h.params().draftId,{projectKey:'score'},async(ledger,_head,_tx,persist)=>{
    for (const row of ledger.targets[0]!.baseline.sources) delete row.originHash;
    await persist();
  });
  if (localEdit) await h.call('edit',{edits:[{type:'set-lyric',noteId:'attack',verse:'1',text:'Local lyric'}]});
  const prior=await h.ledger(), writes={...h.writes};h.created[0]!.notes[0]!.pitch=62;
  if (localEdit) {
    await assert.rejects(h.call('live_reload',{targetId:target.targetId}),/changed after publication/);
    assert.deepEqual(await h.ledger(),prior);
  } else {
    await h.call('live_reload',{targetId:target.targetId});
    const accepted=(await h.ledger())!.targets[0]!.baseline.sources[0]!;
    assert.equal(accepted.pitch,62);assert.equal(accepted.originHash,target.baseline.sources[0]!.originHash);
    assert.deepEqual((await h.ledger())!.targets[0]!.baseline.sources.map(n=>n.originHash),target.baseline.sources.map(n=>n.originHash));
    await h.call('edit',{edits:[{type:'set-lyric',noteId:'attack',verse:'1',text:'Independent'}]});
    h.created[0]!.notes[1]!.pitch=75;await h.call('live_reload',{targetId:target.targetId});
    assert.equal(inspectScoreDocument(h.window.snapshot().workspace.document).notes.find(n=>n.id==='second')!.midiPitch,75);
  }
  assert.deepEqual(h.writes,writes);
});

test('reading one unison voice cannot move the second voice between Live outputs',async t=>{
  const upper=playedNote('upper',4).replace('<duration>1','<duration>2').replace('quarter','half').replace('<type>','<voice>1</voice><type>');
  const lower=playedNote('lower',4).replace('<type>','<voice>2</voice><type>');
  const h=await fixture(t,score(upper+'<backup><duration>2</duration></backup>'+lower));
  await publishForReadback(h,'P2');const targets=(await h.ledger())!.targets, writes={...h.writes};
  assert.equal(targets.length,2);
  // Leaving a unison on its primary output would implicitly move the other voice back into that Clip.
  h.created[0]!.notes[0]!.pitch=65;
  await assert.rejects(h.call('live_reload',{targetId:targets[0]!.targetId}),/lane|linked Clip/);
  assert.deepEqual((await h.ledger())!.targets,targets);assert.deepEqual(h.writes,writes);
  assert.deepEqual(h.created.map(t=>t.notes[0]!.pitch),[65,60]);
});


test('selection-only readback commits the observed baseline at the same revision and keeps the redo gesture',async t=>{
  const h=await fixture(t,readbackScore),target=await publishForReadback(h,'P2'),writes={...h.writes};
  await h.call('edit',{edits:[{type:'set-pitch',noteId:'attack',pitch:{step:'F',octave:4}}]});await h.call('history',{direction:'undo'});
  const before=await readScoreDraft(h.dir,h.session.id,h.params().draftId);
  h.created[0]!.notes.reverse();h.created[0]!.notes[0]!.selected=true;
  let lost=false;
  const stop=interceptStoredWrites(t,{afterCommit(batch){
    if (!lost && batch.some(w=>w.key.includes('/live-project/'))) {lost=true;throw Error('lost baseline acknowledgement');}
  }});
  try {await h.call('live_reload',{targetId:target.targetId});} finally {stop();}
  assert.ok(lost);assert.equal(h.window.snapshot().workspace.canRedo,true);
  assert.deepEqual(await readScoreDraft(h.dir,h.session.id,h.params().draftId),before);
  const next=(await h.ledger())!.targets[0]!.baseline;
  assert.equal(next.documentRevision,before.document.revision);assert.deepEqual(next.snapshot.notes,h.created[0]!.notes);
  assert.equal(next.sources.find(n=>n.id===target.baseline.sources[1]!.id)!.selected,true);
  await h.call('history',{direction:'redo'});
  assert.deepEqual(inspectScoreDocument(h.window.snapshot().workspace.document).notes.find(n=>n.id==='attack')!.pitch,{step:'F',octave:4});
  await h.window.close();
  const reopened=await createScoreWindowState({...h.options,source:{kind:'draft',id:h.params().draftId}});
  try {
    assert.equal(inspectScoreDocument(reopened.snapshot().workspace.document).notes.find(n=>n.id==='attack')!.midiPitch,63);
    assert.deepEqual((await h.ledger())!.targets[0]!.baseline,next);
  } finally {await reopened.close();}
  assert.deepEqual(h.writes,writes);
});

test('convergent local and host pitch confirms the baseline without taking a second undo step',async t=>{
  const h=await fixture(t,readbackScore),target=await publishForReadback(h,'P2'),writes={...h.writes};
  await h.call('edit',{edits:[{type:'set-pitch',noteId:'attack',pitch:{step:'E',octave:4}}]});
  const rev=h.params().expectedRevision;
  h.created[0]!.notes[0]!.pitch=62;await h.call('live_reload',{targetId:target.targetId});
  assert.equal(h.params().expectedRevision,rev);assert.equal((await h.ledger())!.targets[0]!.baseline.sources[0]!.pitch,62);
  await h.call('history',{direction:'undo'});assert.equal(inspectScoreDocument(h.window.snapshot().workspace.document).notes.find(n=>n.id==='attack')!.midiPitch,58);
  assert.deepEqual(h.writes,writes);
});

test('offline readback retains a longer local note while explicit linking still checks the published Clip capacity',async t=>{
  const h=await fixture(t,readbackScore.replaceAll('</divisions>','</divisions><time><beats>2</beats><beat-type>4</beat-type></time>'));
  const target=await publishForReadback(h,'P2'), writes={...h.writes};
  await h.call('edit',{edits:[{type:'set-duration',noteIds:['second'],duration:{value:'whole',dots:0}}]});
  h.created[0]!.notes[0]!.pitch=62;await h.call('live_reload',{targetId:target.targetId});
  const doc=(await readScoreDraft(h.dir,h.session.id,h.params().draftId)).document;
  const {notes}=await projectScoreNotes(doc,{parts:new Set(['P2'])});
  assert.deepEqual(notes.map(n=>[n.id,n.pitch,n.start.toFraction(),n.end.toFraction()]),[
    [target.baseline.sources[0]!.id,62,'0','1'],[target.baseline.sources[1]!.id,70,'1','5']]);
  const baseline=(await h.ledger())!.targets[0]!.baseline;
  assert.deepEqual(baseline.sources.map(n=>[n.pitch,n.duration]),[[62,1],[70,1]]);
  await assert.rejects(h.call('live_enable'),/extends beyond/);assert.deepEqual(h.writes,writes);
});

function smf(...tracks:number[][]) {
  return Buffer.from([77,84,104,100,0,0,0,6,0,tracks.length>1?1:0,0,tracks.length,0,96,
    ...tracks.flatMap(bytes=>[77,84,114,107,0,0,0,bytes.length+4,...bytes,0,0xff,0x2f,0])]);
}

test('channel ten percussion cannot be repitched through its generated pitched staff',async t=>{
  const bytes=smf([0,0xf0,5,0x7e,0x7f,9,1,0xf7,0,0x99,36,90,96,0x89,36,63]);
  const h=await fixture(t,bytes),part=inspectScoreDocument(h.window.snapshot().workspace.document).parts[0]!.id;
  const target=await publishForReadback(h,part),writes={...h.writes};h.created[0]!.notes[0]!.pitch=38;
  await assert.rejects(h.call('live_reload',{targetId:target.targetId}),/percussion instrument/);
  const doc=(await readScoreDraft(h.dir,h.session.id,h.params().draftId)).document;
  assert.deepEqual(performanceNotes(parseMidiPerformance(await exportScoreMidi(doc))).map(n=>[n.channel,n.pitch]),[[10,36]]);
  assert.deepEqual((await h.ledger())!.targets[0],target);
  const fresh=await h.call('live_capture_new',{targetId:target.targetId});
  assert.equal(inspectScoreDocument(fresh.workspace.document).notes.find(n=>n.kind==='pitched')!.midiPitch,38);
  assert.deepEqual(h.writes,writes);
});

for (const [name,pressure,blocked] of [
  ['old key',[24,0xa0,60,77],true], ['new key',[24,0xa0,62,77],true],
  ['other key',[24,0xa0,64,77],false], ['other channel',[24,0xa1,62,77],false],
  ['other port',[0,0xff,0x21,1,1,24,0xa0,60,77],false], ['after the note',[100,0xa0,62,77],false],
] as const) test('polyphonic pressure on '+name+' in a separate SMF track',async t=>{
  const bytes=smf([0,0x90,60,88,96,0x80,60,50],[...pressure]);
  const h=await fixture(t,bytes),part=inspectScoreDocument(h.window.snapshot().workspace.document).parts[0]!.id;
  const target=await publishForReadback(h,part),writes={...h.writes};h.created[0]!.notes[0]!.pitch=62;
  const read=async()=>(await readScoreDraft(h.dir,h.session.id,h.params().draftId)).document;
  const before=await read();
  if (blocked) {
    await assert.rejects(h.call('live_reload',{targetId:target.targetId}),/polyphonic pressure/);
    assert.deepEqual((await h.ledger())!.targets[0],target);assert.deepEqual(await read(),before);
  } else await h.call('live_reload',{targetId:target.targetId});
  const events=async(doc:typeof before)=>parseMidiPerformance(await exportScoreMidi(doc)).tracks.flatMap(t=>t.events.filter(e=>e.kind==='channel'));
  const prior=await events(before);
  assert.deepEqual(await events(await read()),prior.map(e=>e.kind==='channel' && [0x80,0x90].includes(e.status&0xf0) && !blocked ? {...e,data:[62,e.data[1]!]} : e));
  assert.deepEqual(h.writes,writes);
});


for (const baselineLong of [true,false]) for (const key of [60,62,80]) {
  test(`pitch readback across a ${baselineLong ? 'shortened' : 'lengthened'} note with pressure on MIDI ${key}`,async t=>{
    const on=[0,0x90,60,88], off=[0x80,60,50], pressure=[0xa0,key,77];
    const phrase=baselineLong ? [...on,0x81,0x10,...pressure,48,...off,0] : [...on,96,...off,48,...pressure,48];
    const bytes=smf([0,0xff,0x58,4,4,2,24,8,...phrase,0x90,72,88,96,0x80,72,50]);
    const h=await fixture(t,bytes), view=inspectScoreDocument(h.window.snapshot().workspace.document);
    const id=view.notes.find(n=>n.midiPitch===60)!.id;
    const target=await publishForReadback(h,view.parts[0]!.id), writes={...h.writes};
    const row=target.baseline.sources[0]!;
    assert.deepEqual(row.pressureKeys,baselineLong?[key]:undefined);
    assert.deepEqual(h.created[0]!.notes[0],{pitch:60,startTime:0,duration:baselineLong?2:1,velocity:88,releaseVelocity:50});
    const read=async()=>(await readScoreDraft(h.dir,h.session.id,h.params().draftId)).document;
    const smfEvents=async()=>parseMidiPerformance(await exportScoreMidi(await read()));
    await h.call('edit',{edits:[{type:'set-duration',noteIds:[id],duration:{value:baselineLong?'quarter':'half',dots:0}}]});
    const local=await smfEvents(), doc=await read();
    h.created[0]!.notes[0]!.pitch=62;
    const reload=()=>h.call('live_reload',{targetId:target.targetId});
    if(key===80) {
      await reload();
      const expected={...local,tracks:local.tracks.map(track=>({...track,events:track.events.map(e=>
        e.kind==='channel' && [0x80,0x90].includes(e.status) && e.data[0]===60 ? {...e,data:[62,e.data[1]!]} : e)}))};
      assert.deepEqual(await smfEvents(),expected);
      const accepted=(await h.ledger())!.targets[0]!.baseline;
      assert.deepEqual(accepted.sources[0],{...row,pitch:62});
      await h.call('history',{direction:'undo'});assert.deepEqual(await smfEvents(),local);
      await h.call('history',{direction:'redo'});assert.deepEqual(await smfEvents(),expected);
      h.created[0]!.notes[0]!.pitch=80;
      await assert.rejects(reload(),/polyphonic pressure/);
      assert.deepEqual((await h.ledger())!.targets[0]!.baseline,accepted);assert.deepEqual(await smfEvents(),expected);
    } else {
      await assert.rejects(reload(),/polyphonic pressure/);
      assert.deepEqual((await h.ledger())!.targets[0],target);assert.deepEqual(await read(),doc);assert.deepEqual(await smfEvents(),local);
    }
    assert.deepEqual(h.writes,writes);
  });
}
