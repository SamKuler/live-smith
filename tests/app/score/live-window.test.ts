import { clipGroup } from '../../score/support/performance.js';
import { readLeafDraft as readScoreDraft } from '../../score/support/leaf-storage.js';
import { projectScoreNotes } from '../../../src/score/note-performance.js';
import { projectLinkedClip } from '../../../src/score/linked-clip-projection.js';
import { exportScoreMidi } from '../../../src/score/midi-export.js';
import { parseMidiPerformance, performanceNotes } from '../../../src/score/midi-performance.js';
import { startScoreWindowBridge } from '../../../src/app/score/window-bridge.js';
import { StatementSync, DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Song } from '@ableton-extensions/sdk';
import { captureWindowScoreClip } from '../../../src/app/score/live-window.js';
import { createScoreWindowState } from '../../../src/app/score/window-state.js';
import { LiveMutationQueue } from '../../../src/app/live-mutation-queue.js';
import { sessionMutationFence } from '../../../src/app/session/session-fences.js';
import { sessionMutationFenceKey } from '../../../src/app/session/session-mutation-fence.js';
import { publishSessionEditScopesChange } from '../../../src/app/session/session-edit-scope-events.js';
import { createSession, updateSession } from '../../../src/storage/sessions.js';
import { listScoreDrafts, saveScoreDraft } from '../../../src/storage/score-drafts.js';
import { readProjectClipLedger, withProjectClipLedger } from '../../../src/storage/score-live-project.js';
import { readScoreLiveRecord } from '../../../src/storage/score-live.js';
import { readStoredBytes, writeStoredBytes } from '../../../src/storage/sqlite.js';
import { appendSessionEvent, loadSessionRecoveryEvents } from '../../../src/storage/events.js';
import { activeRecoveryLedgerFromEvents } from '../../../src/app/context/session-context.js';
import { inspectScoreDocument } from '../../../src/score/document.js';
import { createScoreEditor } from '../../../src/score/editor.js';
import { DEFAULT_SCORE_PAGE } from '../../../src/score/layouts.js';
import type { ScoreDocument } from '../../../src/score/types.js';
import { appendElement, child, childElements, parseMusicXml, serializeMusicXml, setChildText } from '../../../src/score/xml.js';
import { scoreEditFixture } from '../../live/support/score-edit.test-harness.js';
import { loseStructuralSaveAndRead, waitForScore, scoreDocumentFixture, connectScoreWindow } from './support/window-fixture.js';
import { interceptStoredWrites } from '../../storage/support/sqlite-fault-test-helpers.js';

async function fixture(t: test.TestContext, kind: 'arrangement' | 'session' | 'take-lane' = 'arrangement', changed?: () => void,
  initial?: Partial<ReturnType<typeof scoreEditFixture>['clipData']>, prepareDocument?: (document: ScoreDocument) => ScoreDocument) {
  const f = scoreEditFixture(kind, [{ pitch: 60, startTime: -0.25, duration: 1.125, velocity: 87.5, muted: true, probability: 0.5, velocityDeviation: -3.5, releaseVelocity: 17.5, selected: true }]);
  Object.assign(f.clipData, initial);
  const directory = await mkdtemp(join(tmpdir(), 'score-live-'));
  const session = await createSession(directory, { title: 'Score', projectKey: 'score', scope: { kind: 'selection', identity: 'set', label: 'Set' } });
  const queue = new LiveMutationQueue();
  const initialClip = await captureWindowScoreClip(f.context, f.clip);
  if (prepareDocument) initialClip.document = prepareDocument(initialClip.document);
  const options = { storageDirectory: directory, sessionId: session.id, projectKey: 'score',
    live: { context: f.context, mutationQueue: queue, interaction: { target: {} } as never, track: f.track },
    initialClip, ...(changed ? { changed } : {}) };
  const state = await createScoreWindowState(options);
  t.after(async () => { await state.close().catch(() => {}); await rm(directory, { recursive: true, force: true }); });
  const input = () => ({ draftId: state.snapshot().draft.id, expectedRevision: state.snapshot().workspace.document.revision });
  const edit = (step: 'C' | 'D' | 'E' | 'F', trusted = true) => state[trusted ? 'trustedOperate' : 'operate']('edit', { ...input(), edits: [{ type: 'set-pitch', noteId: inspectScoreDocument(state.snapshot().workspace.document).notes.find(note => note.kind === 'pitched')!.id, pitch: { step, octave: 4 } }] });
  const liveRecord = () => readScoreLiveRecord(directory, session.id, state.snapshot().draft.id);
  return { ...f, directory, session, queue, options, state, input, edit, liveRecord,
    enable: () => state.trustedOperate('live_enable', input()),
    synced: () => waitForScore(() => state.snapshot().live?.status === 'synced', JSON.stringify(state.snapshot().live)),
    settled: () => waitForScore(() => ['conflict', 'unconfirmed'].includes(state.snapshot().live!.status), JSON.stringify(state.snapshot().live)),
  };
}
test('Live reload preserves conflicting written percentages that round to the same attack',async t=>{
  const values=new Map<string,string>();
  const h=await fixture(t,'arrangement',undefined,undefined,document=>{
    const xml=parseMusicXml(document.xml), bindings=document.bindings;
    for(const [i,{noteId}] of bindings.entries()) {
      const value=i===0?'100.1':'100.2';
      values.set(noteId,value);xml.getElementById(noteId)!.setAttribute('dynamics',value);
    }
    return {...document,xml:serializeMusicXml(xml)};
  });
  assert.ok(values.size>=2);
  await h.enable();await h.synced();assert.equal(h.writes(),0);
  const before={...h.clipData.notes[0]!};h.clipData.notes[0]!.velocity=67;
  await h.state.trustedOperate('live_reload',h.input());
  const saved=await readScoreDraft(h.directory,h.session.id,h.input().draftId), xml=parseMusicXml(saved.document.xml);
  const [adopted]=await projectLinkedClip(saved.document,'clip','P1');
  assert.equal(adopted!.velocity,67);assert.equal(adopted!.releaseVelocity,before.releaseVelocity);
  for(const [id,raw] of values) {
    assert.equal(xml.getElementById(id)!.getAttribute('dynamics'),raw);
    assert.equal(h.state.snapshot().workspace.document.noteVelocities?.[id],'mixed');
  }
});

test('captured attack edits and history retain expression, then reload adopts the observed velocity',async t=>{
  const h=await fixture(t);await h.enable();await h.synced();
  const selected=inspectScoreDocument(h.state.snapshot().workspace.document).notes.findLast(n=>n.kind==='pitched')!.id;
  const before={...h.clipData.notes[0]!}, ids=(await h.liveRecord())!.baseline.sources.map(n=>n.id);
  const set=(velocity:number)=>h.state.trustedOperate('edit',{...h.input(),edits:[{type:'set-note-velocity',noteId:selected,velocity}]});
  await set(112);await h.synced();
  assert.deepEqual(h.clipData.notes,[{...before,velocity:112}]);assert.deepEqual((await h.liveRecord())!.baseline.sources.map(n=>n.id),ids);
  await h.state.trustedOperate('history',{...h.input(),direction:'undo'});await h.synced();assert.deepEqual(h.clipData.notes,[before]);
  await h.state.trustedOperate('history',{...h.input(),direction:'redo'});await h.synced();
  h.clipData.notes[0]!.velocity=42;
  await h.state.trustedOperate('live_reload',h.input());
  assert.equal(h.state.snapshot().workspace.document.noteVelocities?.[selected],undefined);
  const saved=await readScoreDraft(h.directory,h.session.id,h.input().draftId);
  assert.deepEqual((await projectLinkedClip(saved.document,'clip','P1')).map(n=>n.velocity),[42]);
  await set(94);h.clipData.notes[0]!.velocity=68;
  await assert.rejects(h.state.trustedOperate('live_reload',h.input()));
  assert.equal(h.state.snapshot().workspace.document.noteVelocities?.[selected],94);
  assert.equal(h.clipData.notes[0]!.velocity,68);
});

test('captured release sync restores fractional and omitted source values and respects competing Live changes',async t=>{
  const original=[{pitch:60,startTime:0.125,duration:1,velocity:88,releaseVelocity:42.5},
    {pitch:67,startTime:2,duration:1},{pitch:68,startTime:3,duration:1,releaseVelocity:64},
    {pitch:69,startTime:4,duration:1,releaseVelocity:0}];
  const h=await fixture(t,'arrangement',undefined,{notes:original.map(n=>({...n}))});
  const ids=original.map(n=>inspectScoreDocument(h.state.snapshot().workspace.document).notes.find(v=>v.midiPitch===n.pitch)!.id);
  const edit=(ids:string[],releaseVelocity:number|null)=>h.state.trustedOperate('edit',{...h.input(),edits:ids.map(noteId=>({type:'set-note-release-velocity',noteId,releaseVelocity}))});
  const bindings=(await h.liveRecord())!.baseline.sources.map(source=>source.id);
  const first=ids[0]!;
  await edit(ids,45);
  await h.enable();assert.equal(h.state.snapshot().live?.status,'review');assert.equal(h.writes(),0);
  await h.state.trustedOperate('live_confirm',{...h.input(),token:h.state.snapshot().live!.preview!.token});await h.synced();
  assert.deepEqual(h.clipData.notes,original.map(n=>({...n,releaseVelocity:45})));
  assert.deepEqual((await h.liveRecord())!.baseline.sources.map(source=>source.id),bindings);
  await edit(ids,null);await h.synced();
  assert.deepEqual(h.clipData.notes,original);
  const saved=await readScoreDraft(h.directory,h.session.id,h.input().draftId);
  assert.deepEqual((await projectScoreNotes(saved.document)).notes.map(n=>n.releaseVelocity),[43,64,64,0]);
  await edit([first!],45);await h.synced();
  h.clipData.notes[0]!.releaseVelocity=19.25;
  await h.state.trustedOperate('live_reload',h.input());
  assert.equal(h.state.snapshot().workspace.document.noteReleaseVelocities?.[first!],undefined);
  const reloaded=await readScoreDraft(h.directory,h.session.id,h.input().draftId);
  assert.deepEqual((await projectLinkedClip(reloaded.document,'clip','P1')).map(n=>n.releaseVelocity),[19.25,undefined,64,0]);
  await edit([first!],127);h.clipData.notes[0]!.releaseVelocity=23;
  await assert.rejects(h.state.trustedOperate('live_reload',h.input()));
  assert.equal(h.state.snapshot().workspace.document.noteReleaseVelocities?.[first!],127);
  assert.equal(h.clipData.notes[0]!.releaseVelocity,23);
});

test('captured mute and barline edits reconcile against one stable source and publish one revision per reload',async t=>{
  const original={pitch:60,startTime:3,duration:1,velocity:80,releaseVelocity:42.5};
  const h=await fixture(t,'session',undefined,{notes:[{...original}]});
  const selected=inspectScoreDocument(h.state.snapshot().workspace.document).notes.find(n=>n.kind==='pitched')!.id;
  const edit=(releaseVelocity:number|null)=>h.state.trustedOperate('edit',{...h.input(),edits:[{type:'set-note-release-velocity',noteId:selected,releaseVelocity}]});
  const saved=async()=>(await readScoreDraft(h.directory,h.session.id,h.input().draftId)).document;
  const project=async()=>projectLinkedClip(await saved(),'clip','P1');
  await h.enable();await edit(45);await h.synced();
  const id=(await project())[0]!.id;
  const reload=async(change:Partial<typeof original & {muted:boolean}>)=>{
    Object.assign(h.clipData.notes[0]!,change);
    const revision=h.input().expectedRevision,writes=h.writes();
    await h.state.trustedOperate('live_reload',h.input());
    assert.equal(h.input().expectedRevision,revision+1);
    assert.equal(h.writes(),writes);
    assert.deepEqual((await project())[0],{...h.clipData.notes[0],id});
  };
  const published = async () => (await projectScoreNotes(await saved())).notes;
  const [source] = await published();
  assert.equal(source?.releaseVelocity,45);
  await reload({muted:true});
  assert.deepEqual(await published(),[{...source,muted:true}]);
  assert.deepEqual(performanceNotes(parseMidiPerformance(await exportScoreMidi(await saved()))),[]);
  await reload({muted:false});
  assert.deepEqual(await published(),[{...source,muted:false}]);
  await edit(null);assert.equal((await project())[0]!.releaseVelocity,42.5);
  await edit(45);
  await reload({duration:2,releaseVelocity:19.25,muted:true});
  const adopted=await saved(), xml=parseMusicXml(adopted.xml);
  assert.ok(adopted.version===2);assert.ok(adopted.bindings.length>1);
  for (const b of adopted.bindings) assert.equal(xml.getElementById(b.noteId)!.getAttribute('end-dynamics'),null);
  await h.state.trustedOperate('history',{...h.input(),direction:'undo'});
  assert.deepEqual((await project()).map(n=>[n.duration,n.releaseVelocity,n.muted]),[[1,45,false]]);
  await h.state.trustedOperate('history',{...h.input(),direction:'redo'});
  assert.deepEqual((await project()).map(n=>[n.duration,n.releaseVelocity,n.muted]),[[2,19.25,true]]);
});

test('trusted comment and history revisions persist on a linked Clip with zero Live note writes',async t=>{
  const h=await fixture(t);await h.enable();await h.synced();
  const note=inspectScoreDocument(h.state.snapshot().workspace.document).notes.find(n=>n.kind==='pitched')!;
  const revision=h.input().expectedRevision;
  const result=await h.state.trustedOperate('edit',{...h.input(),edits:[{type:'add-review-comment',text:'Fingering',target:[{kind:'note',noteId:note.id}]}]});
  const id=result.edit!.createdCommentIds![0]!;
  assert.equal(result.workspace.document.revision,revision+1);assert.equal(result.workspace.document.reviewCommentViews?.[0]?.id,id);
  const undone=await h.state.trustedOperate('history',{...h.input(),direction:'undo'});assert.equal(undone.workspace.document.reviewCommentViews,undefined);
  const redone=await h.state.trustedOperate('history',{...h.input(),direction:'redo'});assert.equal(redone.workspace.document.reviewCommentViews?.[0]?.id,id);
  await h.state.close();assert.equal(h.writes(),0);
});
async function addOtherPart(h: Awaited<ReturnType<typeof fixture>>) {
  await h.state.trustedOperate('edit', { ...h.input(), edits: [{ type: 'add-part', partId: 'other', name: 'Other', presetId: 'treble-staff', referencePartId: h.options.initialClip.targetPartId, referenceStaff: 1 }] });
}
async function deletePart(h: Awaited<ReturnType<typeof fixture>>, partId: string) {
  return h.state.trustedOperate('edit', { ...h.input(), edits: [{ type: 'delete-part', partId }] });
}

async function insertIntoEmptySessionClip(t: test.TestContext, loseReply = false) {
  const h = await fixture(t, 'session', undefined, { notes: [], startTime: 0, endTime: 4, duration: 4,
    startMarker: 0, endMarker: 4, loopStart: 0, loopEnd: 4 });
  h.setWrite(notes => {
    h.clipData.notes = notes.map(({ pitch, startTime, duration, velocity = 100, muted = false, probability = 1, velocityDeviation = 0 }, id) =>
      ({ id, pitch, startTime, duration, velocity, muted, probability, velocityDeviation }));
    if (loseReply) throw new Error('Setter reply lost');
  });
  await h.enable();
  await h.state.trustedOperate('edit', { ...h.input(), edits: [{ type: 'insert-event',
    position: { partId: h.options.initialClip.targetPartId, measureIndex: 0, offset: '0', voice: '1', staff: 1 },
    duration: { value: 'quarter', dots: 0 }, content: { kind: 'chord', notes: [{ kind: 'pitched', pitch: { step: 'C', octave: 4 } }] } }] });
  await waitForScore(() => ['synced', 'conflict', 'unconfirmed'].includes(h.state.snapshot().live!.status));
  return h;
}

test('linked Session note input, pitch edit and undo retain the score identity across host readbacks', async t => {
  const h = await insertIntoEmptySessionClip(t);
  assert.equal(h.state.snapshot().live?.status, 'synced');
  const first = (await h.liveRecord())!;
  const id = first.baseline.sources[0]!.id;
  assert.equal(typeof id, 'string');
  assert.deepEqual(first.baseline.snapshot.notes, [{ pitch: 60, startTime: 0, duration: 1, velocity: 80, muted: false, probability: 1, velocityDeviation: 0 }]);
  await h.edit('D'); await h.synced();
  assert.equal((await h.liveRecord())!.baseline.sources[0]!.id, id);
  assert.equal(h.clipData.notes[0]!.pitch, 62);
  await h.state.trustedOperate('history', { ...h.input(), direction: 'undo' }); await h.synced();
  const final = (await h.liveRecord())!;
  assert.equal(final.baseline.sources[0]!.id, id);
  assert.equal(h.clipData.notes[0]!.pitch, 60);
  assert.equal(h.writes(), 3);
  assert.deepEqual(final.receipts.map(r => [r.documentRevision, r.status, r.eventRecorded]),
    [[1, 'applied', true], [2, 'applied', true], [3, 'applied', true]]);
});

test('a Session score relinks after a duration correction but stops on a changed endpoint', async t => {
  const h = await fixture(t, 'session', undefined, {
    startTime: 4, endTime: 16, duration: 12, startMarker: 0, endMarker: 16, loopStart: 0, loopEnd: 16,
    notes: [{ pitch: 60, startTime: 0, duration: 1, velocity: 90 }],
  });
  const input = h.input();
  await h.state.close();
  Object.assign(h.clipData, { startTime: 24, duration: 16 });
  const reopen = async () => {
    const state = await createScoreWindowState({ ...h.options, initialClip: await captureWindowScoreClip(h.context, h.clip) });
    t.after(() => state.close());
    assert.equal(state.snapshot().draft.id, input.draftId);
    return state;
  };
  const state = await reopen();
  await state.trustedOperate('live_enable', input);
  assert.equal(state.snapshot().live?.linked, true);
  await state.close();
  h.clipData.endTime = h.clipData.duration = 12;
  const changed = await reopen();
  await assert.rejects(changed.trustedOperate('live_enable', input), { code: 'geometry-conflict' });
  assert.equal(changed.snapshot().live?.status, 'conflict');
  assert.equal(h.writes(), 0);
});

test('reopening a persisted pending Session insert confirms default-valued readback without replaying the write', async t => {
  const h = await insertIntoEmptySessionClip(t, true);
  const record = (await h.liveRecord())!, pending = record.pending!, id = h.input().draftId;
  assert.equal(h.state.snapshot().live?.status, 'unconfirmed');
  assert.equal(pending.sources[0]!.releaseVelocity, 64);
  await h.state.close();
  const reopened = await createScoreWindowState({ ...h.options, initialClip: await captureWindowScoreClip(h.context, h.clip) });
  t.after(() => reopened.close());
  await reopened.trustedOperate('live_recheck', { draftId: id });
  const recovered = (await readScoreLiveRecord(h.directory, h.session.id, id))!;
  assert.equal(recovered.pending, undefined);
  assert.equal(recovered.baseline.sources[0]!.id, pending.sources[0]!.id);
  assert.deepEqual(recovered.receipts.map(r => [r.operationId, r.status, r.eventRecorded]), [[pending.operationId, 'applied', true]]);
  assert.equal(h.writes(), 1);
});
test('insert measures updates linked source endpoints and preserves Clip geometry and expressive values',async t=>{
  const h=await fixture(t),before=structuredClone(h.clipData.notes),geometry={startTime:h.clipData.startTime,endTime:h.clipData.endTime,startMarker:h.clipData.startMarker,endMarker:h.clipData.endMarker,loopStart:h.clipData.loopStart,loopEnd:h.clipData.loopEnd,looping:h.clipData.looping};
  await h.enable();
  await h.state.trustedOperate('edit',{...h.input(),edits:[{type:'insert-measures',partId:h.options.initialClip.targetPartId,staff:1,beforeMeasureIndex:0,count:1}]});
  await h.synced();assert.equal(h.writes(),1);
  assert.deepEqual(h.clipData.notes,before.map(note=>({...note,startTime:note.startTime+4})));
  for(const [key,value]of Object.entries(geometry))assert.equal(h.clipData[key as keyof typeof geometry],value);
  await h.state.trustedOperate('history',{...h.input(),direction:'undo'});await h.synced();assert.deepEqual(h.clipData.notes,before);
});
test('extracting an independent movement keeps the performance but leaves the Live target on the original draft', async t => {
  const h = await fixture(t, 'arrangement', undefined, {
    notes: [{pitch:60,startTime:0,duration:1,velocity:83,releaseVelocity:32}], startTime:0,endTime:4,duration:4,
    startMarker:0,endMarker:4,loopStart:0,loopEnd:4,
  });
  await h.enable();
  const source = h.input(), original = await h.liveRecord();
  const result = await h.state.trustedOperate('movement', { ...source, first:0, last:0, title:'Solo' });
  assert.equal(result.live?.linked,false);
  await assert.rejects(h.enable());
  assert.equal(await h.liveRecord(),undefined);
  const saved = await readScoreDraft(h.directory, h.session.id, result.draft.id);
  assert.deepEqual((await projectScoreNotes(saved.document)).notes.map(n => [n.pitch, n.velocity, n.releaseVelocity]), [[60,83,32]]);
  await h.edit('D');
  assert.equal(h.writes(),0);
  const restored = await h.state.operate('open', { draftId:source.draftId });
  assert.equal(restored.live?.canLink,true);
  assert.deepEqual(await h.liveRecord(),original);
});

test('deleting the linked part revokes Link after save and undo requires explicit enable', async t => {
  const h = await fixture(t); await addOtherPart(h); await h.enable();
  await deletePart(h, h.options.initialClip.targetPartId);
  assert.equal(h.state.snapshot().live?.linked, false); assert.equal(h.state.snapshot().live?.canLink, false);
  assert.equal(h.state.snapshot().live?.canReadSource, true); assert.equal(h.writes(), 0);
  await assert.rejects(h.enable());
  await h.state.trustedOperate('history', { ...h.input(), direction: 'undo' });
  assert.equal(h.state.snapshot().live?.canLink, true); assert.equal(h.state.snapshot().live?.linked, false);
  await h.enable(); assert.equal(h.state.snapshot().live?.linked, true);
});
test('deleting another part keeps Link and deleting the target cancels queued candidates', async t => {
  const h = await fixture(t); await addOtherPart(h); await h.enable();
  await deletePart(h, 'other'); await h.synced(); assert.equal(h.state.snapshot().live?.linked, true);
  await h.state.trustedOperate('history', {...h.input(), direction: 'undo'}); await h.synced();
  let release!: () => void; const held = h.queue.run(new AbortController().signal, () => new Promise<void>(resolve => { release = resolve; }));
  await waitForScore(() => Boolean(release)); await h.edit('D'); await deletePart(h, h.options.initialClip.targetPartId);
  release(); await held; await h.state.close(); assert.equal(h.writes(), 0);
});
test('deleted target can restore an explicit old draft binding and settle its original pending result', async t => {
  const h = await fixture(t); await addOtherPart(h); await h.enable();
  h.setWrite(notes => { h.clipData.notes = notes; throw new Error('lost setter reply'); });
  await h.edit('D'); await h.settled(); const id = h.input().draftId, pending = (await h.liveRecord())!.pending!;
  await deletePart(h, h.options.initialClip.targetPartId); await h.state.close();
  const reopened = await createScoreWindowState({ ...h.options, initialClip: await captureWindowScoreClip(h.context, h.clip) }); t.after(() => reopened.close());
  await reopened.trustedOperate('open', { draftId: id });
  await reopened.openClip(h.clip);
  assert.equal(reopened.snapshot().draft.id, id); assert.equal(reopened.snapshot().live?.canLink, false);
  assert.equal(reopened.snapshot().live?.canReadSource, true);
  await reopened.trustedOperate('live_recheck', { draftId: id });
  const result = await readScoreLiveRecord(h.directory, h.session.id, id);
  assert.equal(result!.pending, undefined); assert.equal(result!.receipts.find(r => r.operationId === pending.operationId)?.eventRecorded, true);
  assert.equal(h.writes(), 1); assert.equal(reopened.snapshot().live?.linked, false);
});
for (const phase of ['before', 'after'] as const) test(`delete target save ${phase} commit retains grant until retry confirms`, async t => {
  const h = await fixture(t); await addOtherPart(h); await h.enable(); let failed = false;
  const restore = interceptStoredWrites(t, phase === 'before' ? { beforeWrite(write) {
    if (!failed && write.key.includes('/drafts/')) { failed = true; throw new Error('save failed'); }
  } } : { afterCommit(writes) {
    if (!failed && writes.some(write => write.key.includes('/drafts/'))) { failed = true; throw new Error('save acknowledgement lost'); }
  } });
  await assert.rejects(deletePart(h, h.options.initialClip.targetPartId));
  assert.equal(h.state.snapshot().live?.linked, true); assert.equal(h.state.snapshot().saveState, 'unsaved');
  restore(); await h.state.trustedOperate('save', h.input());
  assert.equal(h.state.snapshot().live?.linked, false); assert.equal(h.state.snapshot().live?.canLink, false); assert.equal(h.writes(), 0);
});
test('turning Link off after an unsaved target deletion retains the local edit without a Live write', async t => {
  const h = await fixture(t); await addOtherPart(h); await h.enable(); await h.synced();
  let failed = false;
  const restore = interceptStoredWrites(t, { beforeWrite(write) {
    if (!failed && write.key.includes('/drafts/')) { failed = true; throw new Error('save failed'); }
  } });
  await assert.rejects(deletePart(h, h.options.initialClip.targetPartId), /save failed/); restore();
  const unsaved = h.state.snapshot();
  assert.equal(unsaved.live?.linked, true); assert.equal(unsaved.live?.canLink, false); assert.equal(unsaved.saveState, 'unsaved');
  const off = await h.state.trustedOperate('live_off', { draftId: unsaved.draft.id });
  assert.equal(off.live?.linked, false); assert.equal(off.live?.canLink, false); assert.equal(off.saveState, 'unsaved');
  assert.deepEqual(off.workspace.document, unsaved.workspace.document); assert.equal(h.writes(), 0); assert.equal(h.setters(), 0);
});
test('the captured target remains explicit across deletion, history and reopening', async t => {
  const h = await fixture(t); await addOtherPart(h); const id = h.input().draftId;
  await h.state.close();
  const original = (await h.liveRecord())!;
  const state = await createScoreWindowState({ ...h.options, initialClip: await captureWindowScoreClip(h.context, h.clip) }); t.after(() => state.close());
  const input = () => ({ draftId: id, expectedRevision: state.snapshot().workspace.document.revision });
  await state.trustedOperate('live_enable', input());
  await state.trustedOperate('edit', { ...input(), edits: [{ type: 'delete-part', partId: h.options.initialClip.targetPartId }] });
  assert.equal(state.snapshot().live?.canLink, false); assert.equal(state.snapshot().live?.linked, false);
  assert.deepEqual(await h.liveRecord(), original);
  await state.trustedOperate('history', { ...input(), direction: 'undo' }); assert.equal(state.snapshot().live?.canLink, true);
  await state.trustedOperate('history', { ...input(), direction: 'redo' }); await state.close();
  const reopened = await createScoreWindowState({ ...h.options, initialClip: await captureWindowScoreClip(h.context, h.clip) }); t.after(() => reopened.close());
  await reopened.trustedOperate('open', { draftId: id });
  const list = await reopened.trustedOperate('live_list', {});
  await reopened.trustedOperate('live_import', { token: list.liveClips![0]!.token });
  assert.equal(reopened.snapshot().draft.id, id); assert.equal(reopened.snapshot().live?.canReadSource, true); assert.equal(reopened.snapshot().live?.canLink, false);
  await assert.rejects(reopened.trustedOperate('live_enable', { draftId: id, expectedRevision: reopened.snapshot().workspace.document.revision }));
  const before = reopened.snapshot();
  await assert.rejects(reopened.operate('edit', {draftId: id, expectedRevision: before.draft.revision,
    edits: [{type: 'add-part', partId: h.options.initialClip.targetPartId, referencePartId: 'other', presetId: 'bass-staff', name: 'New bass', referenceStaff: 1 }]}), /part ID.*Live Clip/i);
  assert.equal(reopened.snapshot().draft.revision, before.draft.revision);
  assert.equal(reopened.snapshot().workspace.canUndo, false);
  assert.equal(h.writes(), 0); assert.equal(h.setters(), 0);
  await reopened.trustedOperate('live_capture_new', {draftId:id,expectedRevision:reopened.snapshot().draft.revision});
  assert.notEqual(reopened.snapshot().draft.id, id); assert.equal(reopened.snapshot().live?.canLink, true);
});
test('an already started write settles its original receipt when the target is deleted', async t => {
  const h = await fixture(t); await addOtherPart(h); await h.enable();
  let deletion: Promise<unknown> | undefined;
  h.setWrite(notes => { h.clipData.notes = notes; deletion = deletePart(h, h.options.initialClip.targetPartId); });
  await h.edit('D'); await waitForScore(() => Boolean(deletion)); await deletion;
  await h.state.close();
  const saved = (await h.liveRecord())!;
  assert.equal(saved.pending, undefined); assert.equal(saved.receipts.length, 1); assert.equal(saved.receipts[0]!.eventRecorded, true);
  assert.equal(saved.receipts[0]!.status, 'applied'); assert.equal(h.writes(), 1); assert.equal(h.state.snapshot().live?.linked, false);
});
test('a different Clip identity cannot restore the selected old draft', async t => {
  const h = await fixture(t); await addOtherPart(h); const id = h.input().draftId;
  await deletePart(h, h.options.initialClip.targetPartId); await h.state.close();
  const reopened = await createScoreWindowState({ ...h.options, initialClip: await captureWindowScoreClip(h.context, h.clip) }); t.after(() => reopened.close());
  await reopened.trustedOperate('open', { draftId: id });
  const secondData = { ...h.clipData, handle: { id: 55n }, notes: [...h.clipData.notes] };
  const second = h.object(Object.getPrototypeOf(h.clip), secondData) as typeof h.clip; h.trackData.arrangementClips.push(second);
  const list = await reopened.trustedOperate('live_list', {});
  await reopened.trustedOperate('live_import', { token: list.liveClips![1]!.token });
  assert.notEqual(reopened.snapshot().draft.id, id);
  assert.equal((await readScoreLiveRecord(h.directory, h.session.id, id))!.baseline.identity.clip, String(h.clip.handle.id));
});
for (const kind of ['arrangement', 'session', 'take-lane'] as const) test(`${kind} direct capture has one complete draft and links only after explicit enable`, async t => {
  const h = await fixture(t, kind);
  assert.equal((await listScoreDrafts(h.directory, h.session.id)).length, 1);
  assert.equal(h.state.snapshot().live?.linked, false);
  const saved = await readScoreDraft(h.directory, h.session.id, h.input().draftId);
  assert.deepEqual(clipGroup(saved.document).sources.map(({ id: _id, ...note }) => note), h.clipData.notes);
  await h.edit('D'); assert.equal(h.writes(), 0);
  await h.enable(); assert.equal(h.state.snapshot().live?.status, 'review'); assert.equal(h.writes(), 0);
  await h.state.trustedOperate('live_confirm', { ...h.input(), token: h.state.snapshot().live!.preview!.token });
  await h.synced(); assert.equal(h.writes(), 1); assert.deepEqual(h.clipData.notes, [{ ...h.notes[0], pitch: 62 }]);
});

test('linked edits, undo, redo and notation-only commits share source diff with exact properties', async t => {
  const h = await fixture(t); const original = { ...h.clipData.notes[0]! };
  await h.enable(); await h.edit('D'); await h.synced();
  assert.deepEqual(h.clipData.notes, [{ ...original, pitch: 62 }]);
  await h.state.trustedOperate('history', { ...h.input(), direction: 'undo' }); await h.synced(); assert.equal(h.clipData.notes[0]!.pitch, 60);
  await h.state.trustedOperate('history', { ...h.input(), direction: 'redo' }); await h.synced(); assert.equal(h.clipData.notes[0]!.pitch, 62);
  const id = inspectScoreDocument(h.state.snapshot().workspace.document).notes.find(note => note.kind === 'pitched')!.id;
  await h.state.trustedOperate('edit', { ...h.input(), edits: [{ type: 'set-lyric', noteId: id, verse: '1', text: 'phrase' }] }); await h.synced(); assert.equal(h.writes(), 3);
  await h.state.trustedOperate('edit',{...h.input(),edits:[{type:'flow-lyrics',target:{kind:'selection',noteIds:[id]},verses:[{verse:'2',text:'山'},{verse:'3',text:'la'}]}]});
  await h.synced(); assert.equal(h.writes(),3); assert.deepEqual(h.clipData.notes,[{...original,pitch:62}]);
});

test('saved gestures reach Live and settle their own revisions in admission order', async t => {
  const pitches: number[] = [], prematureSyncs: number[] = [];
  let h: Awaited<ReturnType<typeof fixture>>;
  h = await fixture(t, 'arrangement', () => {
    if (!h) return;
    const state = h.state.snapshot();
    if (state.live?.status === 'synced' && pitches.length < 3 && state.draft.revision > 0) prematureSyncs.push(state.draft.revision);
  });
  await h.enable();
  h.setWrite(notes => { h.clipData.notes = notes; pitches.push(notes[0]!.pitch); });
  let release!: () => void; const held = h.queue.run(new AbortController().signal, () => new Promise<void>(resolve => { release = resolve; }));
  await waitForScore(() => Boolean(release));
  try {
    for (const [index, step] of (['D', 'E', 'F'] as const).entries()) {
      const result = await h.edit(step);
      assert.equal(result.draft.revision, index + 1); assert.equal(result.saveState, 'saved');
      assert.ok(result.edit?.selection?.length); assert.equal(result.live?.status, 'pending'); assert.equal(h.writes(), 0);
    }
  } finally { release(); await held; }
  await h.synced();
  assert.deepEqual(pitches, [62, 64, 65]);
  assert.deepEqual(prematureSyncs, []);
  const saved = (await h.liveRecord())!;
  assert.equal(saved.baseline.sourceRevision, 3); assert.equal(saved.baseline.documentRevision, 3);
  assert.deepEqual(saved.receipts.map(({ documentRevision, status, eventRecorded }) => [documentRevision, status, eventRecorded]),
    [[1, 'applied', true], [2, 'applied', true], [3, 'applied', true]]);
});

test('queued notation, undo and redo are evaluated against the last confirmed Live music', async t => {
  const h = await fixture(t); await h.enable();
  const pitches: number[] = [];
  h.setWrite(notes => { h.clipData.notes = notes; pitches.push(notes[0]!.pitch); });
  let release!: () => void; const held = h.queue.run(new AbortController().signal, () => new Promise<void>(resolve => { release = resolve; }));
  await waitForScore(() => Boolean(release));
  try {
    await h.edit('D');
    const noteId = inspectScoreDocument(h.state.snapshot().workspace.document).notes.find(note => note.kind === 'pitched')!.id;
    await h.state.trustedOperate('edit', { ...h.input(), edits: [{ type: 'set-lyric', noteId, verse: '1', text: 'phrase' }] });
    await h.edit('E');
    await h.state.trustedOperate('history', { ...h.input(), direction: 'undo' });
    await h.state.trustedOperate('history', { ...h.input(), direction: 'redo' });
    assert.equal(h.writes(), 0);
  } finally { release(); await held; }
  await h.synced();
  assert.deepEqual(pitches, [62, 64, 62, 64]);
  assert.deepEqual((await h.liveRecord())!.receipts.map(receipt => receipt.documentRevision), [1, 3, 4, 5]);
});

for (const phase of ['before intent', 'after intent'] as const) test(`a newer draft saved by another writer ${phase} revokes the queued Link`, async t => {
  const h = await fixture(t); await h.enable();
  let externalSave: Promise<unknown> | undefined;
  let release!: () => void; const held = h.queue.run(new AbortController().signal, () => new Promise<void>(resolve => { release = resolve; }));
  await waitForScore(() => Boolean(release));
  try {
    await h.edit('D');
    const { draftId, expectedRevision } = h.input();
    const editor = await createScoreEditor((await readScoreDraft(h.directory, h.session.id, draftId)).document);
    const noteId = inspectScoreDocument(editor.documentView()).notes.find(note => note.kind === 'pitched')!.id;
    const { document } = await editor.apply([{ type: 'set-pitch', noteId, pitch: { step: 'E', octave: 4 } }], expectedRevision);
    const saveOther = () => saveScoreDraft(h.directory, h.session.id, draftId, { expectedRevision, document, projectKey: 'score' });
    if (phase === 'before intent') await saveOther();
    else interceptStoredWrites(t, { afterCommit(writes) {
      if (!externalSave && writes.some(write => write.key.includes('/live/') && JSON.parse(write.bytes.toString()).pending)) {
        externalSave = saveOther();
      }
    } });
  } finally { release(); await held; }
  await waitForScore(() => ['synced', 'conflict', 'unconfirmed'].includes(h.state.snapshot().live!.status));
  assert.equal(h.writes(), 0);
  assert.equal(h.state.snapshot().live?.status, 'conflict');
  assert.equal(h.state.snapshot().live?.linked, false);
  if (phase === 'after intent') { assert.ok(externalSave); await externalSave; }
  const saved = (await h.liveRecord())!;
  assert.equal(saved.pending, undefined);
  assert.equal(saved.baseline.documentRevision, 0);
  assert.deepEqual(saved.receipts.map(({ documentRevision, status, eventRecorded }) => [documentRevision, status, eventRecorded]),
    phase === 'before intent' ? [] : [[1, 'cancelled', true]]);
  assert.equal(activeRecoveryLedgerFromEvents(await loadSessionRecoveryEvents(h.directory, h.session.id)), undefined);
});

test('scope saved after the intent still blocks the score setter', async t => {
  const h = await fixture(t); await h.enable();
  let scopeSave: Promise<unknown> | undefined;
  interceptStoredWrites(t, { afterCommit(writes) {
    if (!scopeSave && writes.some(write => write.key.includes('/live/') && JSON.parse(write.bytes.toString()).pending)) {
      scopeSave = updateSession(h.directory, h.session.id, { editScopes: [] });
    }
  } });
  await h.edit('D');
  await waitForScore(() => ['synced', 'conflict', 'unconfirmed'].includes(h.state.snapshot().live!.status));
  assert.ok(scopeSave); await scopeSave;
  assert.equal(h.writes(), 0);
  assert.equal(h.state.snapshot().live?.status, 'conflict');
  assert.deepEqual((await h.liveRecord())!.receipts.map(receipt => [receipt.documentRevision, receipt.status, receipt.eventRecorded]),
    [[1, 'cancelled', true]]);
});

test('model-held Session fence can query and edit local state without inheriting a UI grant', async t => {
  const h = await fixture(t); await h.enable();
  await sessionMutationFence.run(sessionMutationFenceKey(h.directory, h.session.id), async () => {
    await h.edit('D');
    const state = await h.state.operate('state', {}); assert.equal(state.saveState, 'saved');
    await h.edit('E', false);
  });
  await h.state.close(); assert.equal(h.writes(), 0); assert.equal(h.state.snapshot().live?.linked, false);
});

test('Link off cancels queued writes immediately and retains the locally accepted draft', async t => {
  const h = await fixture(t); await h.enable();
  let release!: () => void; const held = h.queue.run(new AbortController().signal, () => new Promise<void>(resolve => { release = resolve; }));
  await waitForScore(() => Boolean(release)); await h.edit('D'); await h.edit('E');
  await h.state.trustedOperate('live_off', { draftId: h.input().draftId });
  assert.equal(h.state.snapshot().live?.linked, false); assert.equal(h.state.snapshot().saveState, 'saved');
  release(); await held; await h.state.close(); assert.equal(h.writes(), 0);
  assert.equal((await readScoreDraft(h.directory, h.session.id, h.input().draftId)).document.revision, 2);
});

for (const drift of ['scope', 'notes', 'geometry', 'set'] as const) test(`${drift} changed while queued preserves local edit and prevents setter`, async t => {
  const h = await fixture(t); await h.enable();
  let release!: () => void; const held = h.queue.run(new AbortController().signal, () => new Promise<void>(resolve => { release = resolve; }));
  await waitForScore(() => Boolean(release)); await h.edit('D');
  // Wait until the coordinator has installed its synchronous scope subscription.
  await new Promise(resolve => setTimeout(resolve, 30));
  if (drift === 'scope') await updateSession(h.directory, h.session.id, { editScopes: [] });
  if (drift === 'scope') publishSessionEditScopesChange(h.directory, { sessionId: h.session.id, editScopes: [], updatedAt: new Date().toISOString() });
  if (drift === 'notes') h.clipData.notes[0]!.velocity = 33;
  if (drift === 'geometry') h.clipData.loopEnd += 1;
  if (drift === 'set') h.application.song = h.object(Song.prototype, { ...h.songData, handle: { id: 99n } });
  release(); await held; await h.settled(); assert.equal(h.writes(), 0); assert.equal(h.state.snapshot().saveState, 'saved');
  await h.edit('E'); assert.equal(h.state.snapshot().saveState, 'saved');
});

test('setter throw leaves fixed intent, blocks Session writes and recheck confirms without another setter', async t => {
  const h = await fixture(t); await h.enable();
  h.setWrite(notes => { h.clipData.notes = notes; throw new Error('lost setter reply'); });
  await h.edit('D'); await h.settled(); assert.equal(h.state.snapshot().live?.status, 'unconfirmed');
  const pending = (await h.liveRecord())!.pending!; assert.equal(pending.sources[0]!.pitch, 62);
  assert.deepEqual(pending.observed?.notes, h.clipData.notes);
  assert.ok(activeRecoveryLedgerFromEvents(await loadSessionRecoveryEvents(h.directory, h.session.id)));
  await h.edit('E'); assert.deepEqual((await h.liveRecord())!.pending, pending);
  await h.state.trustedOperate('live_recheck', { draftId: h.input().draftId });
  assert.equal(h.writes(), 1); assert.equal((await h.liveRecord())!.pending, undefined);
  assert.equal(activeRecoveryLedgerFromEvents(await loadSessionRecoveryEvents(h.directory, h.session.id)), undefined);
  assert.equal(inspectScoreDocument(h.state.snapshot().workspace.document).notes.find(note => note.kind === 'pitched')!.midiPitch, 64);
});

test('confirmed result persistence failure recovers from the fixed candidate after reopening', async t => {
  const h = await fixture(t); await h.enable();
  const restore = interceptStoredWrites(t, { beforeWrite(write) {
    if (write.key.includes('/live/') && JSON.parse(write.bytes.toString()).receipts.length) throw new Error('disk failed after setter');
  } });
  await h.edit('D'); await h.settled(); restore(); assert.equal(h.writes(), 1);
  await h.state.close();
  const reopened = await createScoreWindowState({ ...h.options, initialClip: await captureWindowScoreClip(h.context, h.clip) }); t.after(() => reopened.close());
  assert.equal(reopened.snapshot().draft.id, h.input().draftId); assert.equal(reopened.snapshot().live?.linked, false);
  await reopened.trustedOperate('live_recheck', { draftId: reopened.snapshot().draft.id });
  assert.equal(h.writes(), 1); assert.equal(reopened.snapshot().live?.status, 'offline');
});

test('unrelated unresolved Session Apply is retained and blocks score writes', async t => {
  const h = await fixture(t); await h.enable();
  await appendSessionEvent(h.directory, h.session.id, { kind: 'apply_requested', content: 'Other request', applyOperation: { id: 'other-operation', status: 'proposed' } });
  await h.edit('D'); await h.settled(); assert.equal(h.writes(), 0);
  assert.ok(activeRecoveryLedgerFromEvents(await loadSessionRecoveryEvents(h.directory, h.session.id)));
});

for (const phase of ['intent', 'local-save'] as const) test(`${phase} persistence failure never reaches Live and preserves editable state`, async t => {
  const h = await fixture(t); await h.enable();
  const restore = interceptStoredWrites(t, { beforeWrite(write) {
    if (phase === 'local-save' ? write.key.includes('/drafts/') : write.key.includes('/live/') && JSON.parse(write.bytes.toString()).pending) throw new Error('storage unavailable');
  } });
  if (phase === 'local-save') {
    await assert.rejects(h.edit('D')); assert.equal(h.state.snapshot().saveState, 'unsaved');
  } else { await h.edit('D'); await h.settled(); assert.equal(h.state.snapshot().saveState, 'saved'); }
  restore(); await h.state.operate('save', h.input()); assert.equal(h.writes(), 0);
  assert.equal(h.state.snapshot().saveState, 'saved');
});

test('lost result acknowledgement rechecks the committed receipt without duplicating its setter', async t => {
  const h = await fixture(t); await h.enable(); let failed = false;
  const restore = interceptStoredWrites(t, { afterCommit(writes) {
    if (!failed && writes.some(write => write.key.includes('/live/') && JSON.parse(write.bytes.toString()).receipts.length)) { failed = true; throw new Error('lost commit receipt'); }
  } });
  await h.edit('D'); await h.settled(); restore(); assert.equal(h.writes(), 1);
  const saved = await h.liveRecord(); assert.equal(saved!.pending, undefined); assert.equal(saved!.receipts[0]!.eventRecorded, false);
  await h.state.trustedOperate('live_recheck', { draftId: h.input().draftId });
  assert.equal(h.writes(), 1); assert.equal((await h.liveRecord())!.receipts[0]!.eventRecorded, true);
});

test('unknown readback keeps pending when current music differs and recheck never writes', async t => {
  const h = await fixture(t); await h.enable();
  h.setWrite(notes => { h.clipData.notes = notes.map(note => ({ ...note, pitch: 65 })); });
  let release!: () => void; const held = h.queue.run(new AbortController().signal, () => new Promise<void>(resolve => { release = resolve; }));
  await waitForScore(() => Boolean(release));
  try { await h.edit('D'); await h.edit('E'); }
  finally { release(); await held; }
  await h.settled();
  await assert.rejects(h.state.trustedOperate('live_recheck', { draftId: h.input().draftId }));
  assert.equal(h.writes(), 1); assert.equal((await h.liveRecord())!.pending?.documentRevision, 1);
  assert.equal((await readScoreDraft(h.directory, h.session.id, h.input().draftId)).document.revision, 2);
});

test('explicit new capture preserves the edited draft and creates a fresh offline score', async t => {
  const h = await fixture(t); const originalId = h.input().draftId;
  await h.edit('D'); await h.state.openClip(h.clip); assert.equal(h.input().draftId, originalId);
  await h.state.trustedOperate('live_capture_new', h.input());
  assert.notEqual(h.input().draftId, originalId); assert.equal(h.state.snapshot().live?.linked, false);
  assert.equal((await listScoreDrafts(h.directory, h.session.id)).length, 2);
  assert.equal((await projectLinkedClip((await readScoreDraft(h.directory, h.session.id, originalId)).document, 'clip', 'P1'))[0]!.pitch, 62);
});

test('metadata listing does not read note arrays and selection captures the exact chosen same-name Clip', async t => {
  const h = await fixture(t);
  const secondData = { ...h.clipData, handle: { id: 55n }, notes: [{ pitch: 72, startTime: 0, duration: 1 }] };
  const second = h.object(Object.getPrototypeOf(h.clip), secondData) as typeof h.clip; h.trackData.arrangementClips.push(second);
  let reads = 0; Object.defineProperty(second, 'notes', { configurable: true, get() { reads++; return secondData.notes; } });
  const listed = await h.state.trustedOperate('live_list', {}); assert.equal(reads, 0); assert.equal(listed.liveClips!.length, 2);
  assert.equal(listed.liveClips![0]!.name, listed.liveClips![1]!.name);
  assert.deepEqual(listed.liveClips![1]!.context, {startTime: second.startTime, endTime: second.endTime});
  await h.state.trustedOperate('live_import', { token: listed.liveClips![1]!.token });
  assert.ok(reads > 0); assert.equal(clipGroup((await readScoreDraft(h.directory, h.session.id, h.input().draftId)).document).sources[0]!.pitch, 72);
});

test('new draft revokes a queued grant and a late result cannot change its selection', async t => {
  const h = await fixture(t); await h.enable();
  let release!: () => void; const held = h.queue.run(new AbortController().signal, () => new Promise<void>(resolve => { release = resolve; }));
  await waitForScore(() => Boolean(release)); await h.edit('D');
  const created = await h.state.trustedOperate('create', { title: 'Offline', parts: ['piano'], measures: 2, meter: { beats: 4, beatType: 4 } });
  release(); await held; await h.state.close(); assert.equal(h.writes(), 0);
  assert.equal(h.state.snapshot().draft.id, created.draft.id); assert.equal(h.state.snapshot().live?.source, undefined);
});

for (const phase of ['apply_requested', 'apply_result'] as const) test(`${phase} event failure preserves exact recovery and never replays the setter`, async t => {
  const h = await fixture(t); await h.enable();
  const run = StatementSync.prototype.run;
  const hook = t.mock.method(StatementSync.prototype, 'run', function(this: StatementSync, ...args: unknown[]) {
    if (this.sourceSQL.startsWith('INSERT INTO session_event_records') && args[2] === phase) throw new Error('event storage failed');
    return Reflect.apply(run, this, args);
  });
  await h.edit('D'); await h.settled(); hook.mock.restore();
  assert.equal(h.writes(), phase === 'apply_requested' ? 0 : 1);
  const saved = (await h.liveRecord())!;
  if (phase === 'apply_result') {
    assert.equal(saved.pending, undefined); assert.equal(saved.receipts[0]!.eventRecorded, false);
    assert.ok(activeRecoveryLedgerFromEvents(await loadSessionRecoveryEvents(h.directory, h.session.id)));
    await h.state.trustedOperate('live_recheck', { draftId: h.input().draftId }); assert.equal(h.writes(), 1);
  } else assert.equal(saved.pending, undefined);
  assert.equal(activeRecoveryLedgerFromEvents(await loadSessionRecoveryEvents(h.directory, h.session.id)), undefined);
});

test('lost apply-request commit acknowledgement is cancelled by exact operation identity with zero setters', async t => {
  const h = await fixture(t); await h.enable(); let requestCommit = false, failed = false;
  const run = StatementSync.prototype.run, exec = DatabaseSync.prototype.exec;
  const insert = t.mock.method(StatementSync.prototype, 'run', function(this: StatementSync, ...args: unknown[]) {
    if (this.sourceSQL.startsWith('INSERT INTO session_event_records') && args[2] === 'apply_requested') requestCommit = true;
    return Reflect.apply(run, this, args);
  });
  const commit = t.mock.method(DatabaseSync.prototype, 'exec', function(this: DatabaseSync, sql: string) {
    const result = exec.call(this, sql);
    if (sql === 'COMMIT' && requestCommit && !failed) { failed = true; throw new Error('request commit acknowledgement lost'); }
    return result;
  });
  await h.edit('D'); await h.settled(); insert.mock.restore(); commit.mock.restore();
  assert.equal(h.writes(), 0); assert.equal((await h.liveRecord())!.pending, undefined);
  assert.equal(activeRecoveryLedgerFromEvents(await loadSessionRecoveryEvents(h.directory, h.session.id)), undefined);
});

test('two score Sessions share the activation queue and the later stale baseline cannot overwrite the first Clip edit', async t => {
  const h = await fixture(t); const otherSession = await createSession(h.directory, { title: 'Other', projectKey: 'score', scope: { kind: 'selection', identity: 'other', label: 'Other' } });
  const other = await createScoreWindowState({ ...h.options, sessionId: otherSession.id }); t.after(() => other.close());
  await h.enable(); await other.trustedOperate('live_enable', { draftId: other.snapshot().draft.id, expectedRevision: 0 });
  let release!: () => void; const held = h.queue.run(new AbortController().signal, () => new Promise<void>(resolve => { release = resolve; }));
  await waitForScore(() => Boolean(release)); await h.edit('D');
  const noteId = inspectScoreDocument(other.snapshot().workspace.document).notes.find(note => note.kind === 'pitched')!.id;
  await other.trustedOperate('edit', { draftId: other.snapshot().draft.id, expectedRevision: 0, edits: [{ type: 'set-pitch', noteId, pitch: { step: 'E', octave: 4 } }] });
  release(); await held;
  await waitForScore(() => [h.state, other].every(state => ['synced', 'conflict'].includes(state.snapshot().live!.status)));
  assert.equal(h.writes(), 1); assert.deepEqual(new Set([h.state, other].map(state => state.snapshot().live!.status)), new Set(['synced', 'conflict']));
  assert.ok([h.state, other].every(state => state.snapshot().saveState === 'saved'));
});

test('authenticated bridge disconnect revokes Link while retaining a saved draft for reconnect', async t => {
  const h = await fixture(t);
  const bridge = await startScoreWindowBridge({ state: h.state, sessionId: h.session.id, native: false, render: await scoreDocumentFixture(h.directory) });
  t.after(() => bridge.close());
  const html = await (await fetch(bridge.url)).text();
  const configuration = JSON.parse(html.match(/window\.__LIVE_SMITH_SCORE__=(.*?);window\.__LIVE_SMITH_BRIDGE__/s)![1]!);
  const channel = await connectScoreWindow(bridge.url, configuration.instanceId); await channel.call('state'); await bridge.ready;
  await channel.call('live_enable', h.input()); assert.equal(h.state.snapshot().live?.linked, true);
  let release!: () => void; const held = h.queue.run(new AbortController().signal, () => new Promise<void>(resolve => { release = resolve; }));
  await waitForScore(() => Boolean(release));
  try {
    const noteId = inspectScoreDocument(h.state.snapshot().workspace.document).notes.find(note => note.kind === 'pitched')!.id;
    const changed = await channel.call('edit', { ...h.input(), edits: [{ type: 'set-pitch', noteId, pitch: { step: 'D', octave: 4 } }] });
    assert.equal(changed.saveState, 'saved'); channel.socket.terminate();
    await waitForScore(() => !h.state.snapshot().live?.linked);
    const refreshed = await connectScoreWindow(bridge.url, configuration.instanceId); const restored = await refreshed.call('state');
    assert.equal(restored.draft.id, changed.draft.id); assert.equal(restored.live?.linked, false); assert.equal(restored.workspace.document.revision, changed.workspace.document.revision);
  } finally { release(); await held; }
  await bridge.close(); assert.equal(h.writes(), 0);
});

test('an observed Set switch retires the old window binding even when the previous Song returns', async t => {
  const h = await fixture(t); await h.enable();
  h.application.song = h.object(Song.prototype, { ...h.songData, handle: { id: 98n } });
  await h.state.operate('state', {});
  h.application.song = h.song;
  await assert.rejects(h.enable()); assert.equal(h.state.snapshot().live?.linked, false);
  await h.edit('D'); assert.equal(h.state.snapshot().saveState, 'saved'); assert.equal(h.writes(), 0);
});

test('duration, deletion and completed note input write each accepted source revision once', async t => {
  const h = await fixture(t); await h.enable();
  const saved = await readScoreDraft(h.directory, h.session.id, h.input().draftId);
  const noteIds = saved.document.bindings.filter(binding => binding.source.groupId === h.options.initialClip.targetGroupId).map(binding => binding.noteId);
  await h.state.trustedOperate('edit', { ...h.input(), edits: [{ type: 'set-duration', noteIds, duration: { value: 'half', dots: 0 } }] });
  await h.synced(); assert.equal(h.writes(), 1);
  const changed = await readScoreDraft(h.directory, h.session.id, h.input().draftId);
  assert.equal(h.clipData.notes[0]!.duration, (await projectLinkedClip(changed.document, 'clip', 'P1'))[0]!.duration);
  const noteId = inspectScoreDocument(h.state.snapshot().workspace.document).notes.find(note => note.kind === 'pitched')!.id;
  await h.state.trustedOperate('edit', { ...h.input(), edits: [{ type: 'delete-note', noteId }] }); await h.synced();
  assert.equal(h.writes(), 2); assert.equal(h.clipData.notes.length, 0);
  await h.state.trustedOperate('edit', { ...h.input(), edits: [{ type: 'insert-event', position: { partId: 'P1', measureIndex: 0, offset: '0', voice: '1', staff: 1 },
    duration: { value: 'quarter', dots: 0 }, content: { kind: 'chord', notes: [{ kind: 'pitched', pitch: { step: 'G', octave: 4 } }] } }] }); await h.synced();
  assert.equal(h.writes(), 3); assert.equal(h.clipData.notes[0]!.pitch, 67); assert.equal(h.clipData.notes[0]!.selected, false);
});

test('trusted Retry save submits the previously unsaved edit through the same Link grant', async t => {
  const h = await fixture(t); await h.enable();
  const restore = interceptStoredWrites(t, { beforeWrite(write) { if (write.key.includes('/drafts/')) throw new Error('save failed'); } });
  await assert.rejects(h.edit('D')); restore(); assert.equal(h.writes(), 0);
  await h.state.trustedOperate('save', h.input()); await h.synced(); assert.equal(h.writes(), 1); assert.equal(h.clipData.notes[0]!.pitch, 62);
});

for (const phase of ['before commit', 'after commit'] as const) test(`an edit save retry ${phase} submits each confirmed revision once`, async t => {
  const h = await fixture(t); await h.enable();
  const pitches: number[] = [];
  h.setWrite(notes => { h.clipData.notes = notes; pitches.push(notes[0]!.pitch); });
  const restore = interceptStoredWrites(t, phase === 'before commit' ? { beforeWrite(write) {
    if (write.key.includes('/drafts/')) throw new Error('save failed');
  } } : { afterCommit(writes) {
    if (writes.some(write => write.key.includes('/drafts/'))) throw new Error('lost save acknowledgement');
  } });
  await assert.rejects(h.edit('D'));
  assert.equal(h.state.snapshot().saveState, 'unsaved');
  restore();
  const result = await h.edit('E');
  assert.equal(result.saveState, 'saved'); assert.equal(result.draft.revision, 2);
  await h.synced();
  assert.deepEqual(pitches, [62, 64]);
  assert.deepEqual((await h.liveRecord())!.receipts.map(receipt => receipt.documentRevision), [1, 2]);
  const noChange = await h.state.trustedOperate('save', h.input());
  assert.equal(noChange.live?.status, 'synced');
  assert.deepEqual(pitches, [62, 64]);
});

for (const owner of ['local editor', 'another writer'] as const) test(`a queued gesture checks the exact head at a pending save revision from ${owner}`, async t => {
  const h = await fixture(t); await h.enable();
  const pitches: number[] = [];
  h.setWrite(notes => { h.clipData.notes = notes; pitches.push(notes[0]!.pitch); });
  let release!: () => void;
  const held = h.queue.run(new AbortController().signal, () => new Promise<void>(resolve => { release = resolve; }));
  await waitForScore(() => Boolean(release));
  try {
    await h.edit('D');
    const restore = interceptStoredWrites(t, owner === 'local editor' ? { afterCommit(writes) {
      if (writes.some(write => write.key.includes('/drafts/'))) throw new Error('lost save acknowledgement');
    } } : { beforeWrite(write) {
      if (write.key.includes('/drafts/')) throw new Error('save failed');
    } });
    await assert.rejects(h.edit('E')); restore();
    assert.equal(h.state.snapshot().saveState, 'unsaved');
    const { draftId } = h.input();
    if (owner === 'another writer') {
      const editor = await createScoreEditor((await readScoreDraft(h.directory, h.session.id, draftId)).document);
      const noteId = inspectScoreDocument(editor.documentView()).notes.find(note => note.kind === 'pitched')!.id;
      const { document } = await editor.apply([{ type: 'set-pitch', noteId, pitch: { step: 'F', octave: 4 } }], 1);
      await saveScoreDraft(h.directory, h.session.id, draftId, { expectedRevision: 1, document, projectKey: 'score' });
    }
    assert.equal((await readScoreDraft(h.directory, h.session.id, draftId)).document.revision, 2);
  } finally { release(); await held; }
  const fenceKey = sessionMutationFenceKey(h.directory, h.session.id);
  await waitForScore(() => !sessionMutationFence.hasQueuedOrActive(fenceKey, 'score-live'));
  if (owner === 'another writer') {
    assert.deepEqual(pitches, []);
    assert.equal(h.state.snapshot().live?.status, 'conflict');
    assert.equal(h.state.snapshot().live?.linked, false);
    return;
  }
  assert.deepEqual(pitches, [62]);
  assert.equal(h.state.snapshot().saveState, 'unsaved');
  assert.equal(h.state.snapshot().live?.linked, true);
  assert.equal(h.state.snapshot().live?.status, 'pending');
  assert.deepEqual((await h.liveRecord())!.receipts.map(receipt => [receipt.documentRevision, receipt.eventRecorded]), [[1, true]]);
  await h.state.trustedOperate('save', h.input()); await h.synced();
  assert.deepEqual(pitches, [62, 64]);
  assert.deepEqual((await h.liveRecord())!.receipts.map(receipt => [receipt.documentRevision, receipt.eventRecorded]), [[1, true], [2, true]]);
  assert.equal(h.state.snapshot().live?.status, 'synced');
});

test('an edit saved on retry after Link off keeps its original authorization', async t => {
  const h = await fixture(t); await h.enable();
  const restore = interceptStoredWrites(t, { beforeWrite(write) { if (write.key.includes('/drafts/')) throw new Error('save failed'); } });
  await assert.rejects(h.edit('D')); restore();
  await h.state.trustedOperate('live_off', { draftId: h.input().draftId });
  const edited = await h.edit('E');
  assert.equal(edited.saveState, 'saved'); assert.equal(edited.draft.revision, 2);
  assert.equal(edited.live?.linked, false); assert.equal(h.writes(), 0);
  assert.deepEqual((await h.liveRecord())!.receipts, []);
  await h.enable();
  assert.equal(h.state.snapshot().live?.status, 'review');
  assert.equal(h.writes(), 0);
});

test('undo matching the Clip still requires a read-only recheck of the pending intent', async t => {
  const h = await fixture(t); await h.enable();
  h.setWrite(() => { throw new Error('cannot confirm note write'); });
  let release!: () => void; const held = h.queue.run(new AbortController().signal, () => new Promise<void>(resolve => { release = resolve; }));
  await waitForScore(() => Boolean(release));
  try {
    await h.edit('D');
    await h.state.trustedOperate('history', { ...h.input(), direction: 'undo' });
  } finally { release(); await held; }
  await h.settled();
  assert.equal(h.clipData.notes[0]!.pitch, 60);
  const pending = (await h.liveRecord())!.pending!;
  assert.equal(pending.documentRevision, 1);
  await assert.rejects(h.enable(), /previous Live score operation/);
  assert.equal(h.state.snapshot().live?.status, 'unconfirmed');
  assert.equal(h.state.snapshot().live?.canReadSource, true);
  assert.equal(h.state.snapshot().live?.linked, false);
  await h.state.trustedOperate('live_recheck', { draftId: h.input().draftId });
  const saved = (await h.liveRecord())!;
  assert.equal(saved.pending, undefined);
  assert.deepEqual(saved.receipts.map(receipt => [receipt.operationId, receipt.status]), [[pending.operationId, 'cancelled']]);
  await h.enable();
  assert.equal(h.state.snapshot().live?.status, 'synced');
  assert.equal(h.writes(), 1);
});

for (const reopen of [false, true]) test(`pending original draft keeps its recovery target after reread${reopen ? ' and reopen' : ''}`, async t => {
  const h = await fixture(t); await h.enable();
  h.setWrite(notes => { h.clipData.notes = notes; throw new Error('lost setter acknowledgement'); });
  await h.edit('D'); await h.settled();
  const originalId = h.input().draftId, pendingId = (await h.liveRecord())!.pending!.operationId;
  await h.state.trustedOperate('live_capture_new', h.input());
  const newerId = h.input().draftId; assert.notEqual(newerId, originalId);
  let state = h.state;
  try {
    if (reopen) {
      await h.state.close();
      state = await createScoreWindowState({ ...h.options, initialClip: await captureWindowScoreClip(h.context, h.clip) });
    }
    await state.operate('open', { draftId: originalId });
    if (!reopen) assert.equal(state.snapshot().live?.canLink, true);
    await state.openClip(h.clip);
    assert.equal(state.snapshot().draft.id, originalId);
    assert.equal(state.snapshot().live?.canLink, true); assert.equal(state.snapshot().live?.linked, false);
    await state.trustedOperate('live_recheck', { draftId: originalId });
    const resolved = await readScoreLiveRecord(h.directory, h.session.id, originalId);
    assert.equal(resolved!.pending, undefined); assert.equal(resolved!.receipts[0]!.operationId, pendingId);
    assert.equal(h.writes(), 1); assert.equal((await listScoreDrafts(h.directory, h.session.id)).length, 2);
    assert.equal((await readScoreDraft(h.directory, h.session.id, newerId)).document.revision, 0);
  } finally { if (state !== h.state) await state.close(); }
});

for (const kind of ['clip', 'midi', 'xml'] as const) test(`linked ${kind} clipboard paste projects one complete gesture and survives undo`, async t => {
  const h = await fixture(t);
  const { createScoreEditor } = await import('../../../src/score/editor.js');
  const { importClipScore } = await import('../../../src/score/clip-source.js');
  const { importMidiScore } = await import('../../../src/score/midi.js');
  const { writeStandardMidi } = await import('../../../src/attachments/midi-writer.js');
  const { createScoreDocument } = await import('../../../src/score/document.js');
  let source;
  if (kind === 'clip') source = (await importClipScore([{ pitch: 67, startTime: 0, duration: 1, velocity: 73, probability: 0.4, releaseVelocity: 23 }], { title: 'source' })).document;
  else if (kind === 'midi') source = (await importMidiScore(writeStandardMidi({ midiFile: { version: 1, ticksPerQuarterNote: 960, globalEvents: [] }, tracks: [{ name: 'source', channel: 1, notes: [{ pitch: 67, startTime: 0, duration: 1, velocity: 73 }] }], durationBeats: 4 }), { title: 'source' })).document;
  else {
    const editor = await createScoreEditor(createScoreDocument({ title: 'source', parts: [{ id: 'P1', name: 'Piano', presetId: 'treble-staff' }], measures: 1, meter: { beats: 4, beatType: 4 } }));
    const rest = inspectScoreDocument(editor.snapshot()).notes[0]!;
    source = (await editor.apply([{ type: 'set-pitch', noteId: rest.id, pitch: { step: 'G', octave: 4 } }], 0)).document;
  }
  const note = inspectScoreDocument(source).notes.find(value => value.kind === 'pitched')!;
  const text = (await createScoreEditor(source)).prepareClipboard([note.id], note.id, source.revision).text;
  await h.enable();
  await h.state.trustedOperate('clipboard_paste', { ...h.input(), text, target: { partId: h.options.initialClip.targetPartId, measureIndex: 1, offset: '0', voice: '2', staff: 1 } });
  await h.synced();
  assert.equal(h.writes(), 1); assert.equal(h.clipData.notes.length, 2);
  assert.equal(h.clipData.notes[1]!.pitch, 67);
  if (kind !== 'xml') assert.equal(h.clipData.notes[1]!.velocity, 73);
  if (kind === 'clip') assert.equal(h.clipData.notes[1]!.probability, 0.4);
  const id = (await h.liveRecord())!.baseline.sources[1]!.id;
  await h.state.trustedOperate('history', { ...h.input(), direction: 'undo' }); await h.synced();
  assert.equal(h.clipData.notes.length, 1);
  await h.state.trustedOperate('history', { ...h.input(), direction: 'redo' }); await h.synced();
  assert.equal((await h.liveRecord())!.baseline.sources[1]!.id, id);
  const reopened = (await readScoreDraft(h.directory, h.session.id, h.input().draftId)).document;
  assert.equal((await projectLinkedClip(reopened, h.options.initialClip.targetGroupId, h.options.initialClip.targetPartId))[1]!.id, id);
});

test('out-of-range clipboard expression is rejected before the Live setter', async t => {
  const h = await fixture(t);
  const { importClipScore } = await import('../../../src/score/clip-source.js');
  const { createScoreEditor } = await import('../../../src/score/editor.js');
  const { decodeScoreClipboard, encodeScoreClipboard } = await import('../../../src/score/clipboard-codec.js');
  const source = (await importClipScore([{ pitch: 67, startTime: 0, duration: 1, probability: 0.5 }], { title: 'source' })).document;
  const note = inspectScoreDocument(source).notes.find(value => value.kind === 'pitched')!;
  const text = (await createScoreEditor(source)).prepareClipboard([note.id], note.id, 0).text;
  const fragment = decodeScoreClipboard(text).value as { groups: Array<{ kind: string; notes: Array<{ probability?: number }> }> };
  fragment.groups.find(group => group.kind === 'clip')!.notes[0]!.probability = 2;
  await h.enable();
  await h.state.trustedOperate('clipboard_paste', { ...h.input(), text: encodeScoreClipboard(fragment).text, target: { partId: h.options.initialClip.targetPartId, measureIndex: 1, offset: '0', voice: '2', staff: 1 } });
  await h.settled();
  assert.equal(h.state.snapshot().live!.status, 'conflict');
  assert.equal(h.writes(), 0);
  assert.equal(h.clipData.notes.length, 1);
});

test('mixed clipboard sources survive close, new owner and explicit Clip rebind offline', async t => {
  const h = await fixture(t);
  const { createScoreEditor } = await import('../../../src/score/editor.js');
  const { importClipScore } = await import('../../../src/score/clip-source.js');
  const { importMidiScore } = await import('../../../src/score/midi.js');
  const { writeStandardMidi } = await import('../../../src/attachments/midi-writer.js');
  const { createScoreDocument } = await import('../../../src/score/document.js');
  const clip = (await importClipScore([{ pitch: 65, startTime: 0, duration: 1, velocity: 71, probability: 0.5 }], { title: 'clip' })).document;
  const midi = (await importMidiScore(writeStandardMidi({ midiFile: { version: 1, ticksPerQuarterNote: 960, globalEvents: [] }, tracks: [{ name: 'midi', channel: 1, notes: [{ pitch: 67, startTime: 0, duration: 1, velocity: 73 }] }], durationBeats: 4 }), { title: 'midi' })).document;
  const xmlEditor = await createScoreEditor(createScoreDocument({ title: 'xml', parts: [{ id: 'P1', name: 'Piano', presetId: 'treble-staff' }], measures: 1, meter: { beats: 4, beatType: 4 } }));
  const rest = inspectScoreDocument(xmlEditor.snapshot()).notes[0]!;
  const xml = (await xmlEditor.apply([{ type: 'set-pitch', noteId: rest.id, pitch: { step: 'A', octave: 4 } }], 0)).document;
  await h.enable();
  for (const [index, source] of [clip, midi, xml].entries()) {
    const note = inspectScoreDocument(source).notes.find(value => value.kind === 'pitched')!;
    const text = (await createScoreEditor(source)).prepareClipboard([note.id], note.id, source.revision).text;
    await h.state.trustedOperate('clipboard_paste', { ...h.input(), text, target: { partId: h.options.initialClip.targetPartId, measureIndex: 1, offset: String(index), voice: '2', staff: 1 } });
    await h.synced();
  }
  const draftId = h.input().draftId, before = (await h.liveRecord())!.baseline.sources.map(source => source.id), writes = h.writes();
  await h.state.close();
  const { initialClip: _capture, ...options } = h.options;
  const reopened = await createScoreWindowState({ ...options, source: { kind: 'draft', id: draftId } });
  t.after(() => reopened.close());
  assert.equal(reopened.snapshot().live!.linked, false);
  await reopened.openClip(h.clip);
  assert.equal(reopened.snapshot().draft.id, draftId);
  assert.equal(reopened.snapshot().live!.linked, false);
  await reopened.trustedOperate('live_enable', { draftId, expectedRevision: reopened.snapshot().workspace.document.revision });
  assert.equal(reopened.snapshot().live!.status, 'synced');
  assert.equal(h.writes(), writes);
  assert.deepEqual((await readScoreLiveRecord(h.directory, h.session.id, draftId))!.baseline.sources.map(source => source.id), before);
});

test('XML sustain split retains identity without a setter; extending across a bar writes once', async t => {
  const h = await fixture(t);
  const { createScoreEditor } = await import('../../../src/score/editor.js');
  const { createScoreDocument } = await import('../../../src/score/document.js');
  const source = await createScoreEditor(createScoreDocument({ title: 'xml', parts: [{ id: 'P1', name: 'Piano', presetId: 'treble-staff' }], measures: 1, meter: { beats: 4, beatType: 4 } }));
  const rest = inspectScoreDocument(source.snapshot()).notes[0]!;
  const doc = (await source.apply([{ type: 'set-pitch', noteId: rest.id, pitch: { step: 'G', octave: 4 } }], 0)).document;
  const note = inspectScoreDocument(doc).notes.find(value => value.kind === 'pitched')!;
  const text = (await createScoreEditor(doc)).prepareClipboard([note.id], note.id, doc.revision).text;
  await h.enable();
  const pasted = await h.state.trustedOperate('clipboard_paste', { ...h.input(), text, target: { partId: h.options.initialClip.targetPartId, measureIndex: 1, offset: '3', voice: '2', staff: 1 } });
  await h.synced();
  const id = (await h.liveRecord())!.baseline.sources[1]!.id, root = pasted.edit!.selection![0]!;
  const afterPaste = h.writes();
  await h.state.trustedOperate('edit', { ...h.input(), edits: [{ type: 'split-event', noteId: root, offset: '1/2' }] }); await h.synced();
  assert.equal(h.writes(), afterPaste); assert.equal((await h.liveRecord())!.baseline.sources[1]!.id, id);
  await h.state.trustedOperate('history', { ...h.input(), direction: 'undo' }); await h.synced(); assert.equal(h.writes(), afterPaste);
  await h.state.trustedOperate('history', { ...h.input(), direction: 'redo' }); await h.synced(); assert.equal(h.writes(), afterPaste);
  await h.state.trustedOperate('edit', { ...h.input(), edits: [{ type: 'set-duration', noteIds: [root], duration: { value: 'half', dots: 0 } }] }); await h.synced();
  assert.equal(h.writes(), afterPaste + 1); assert.equal((await h.liveRecord())!.baseline.sources[1]!.id, id);
  await h.state.trustedOperate('history', { ...h.input(), direction: 'undo' }); await h.synced();
  assert.equal(h.writes(), afterPaste + 2); assert.equal((await h.liveRecord())!.baseline.sources[1]!.id, id);
  await h.state.trustedOperate('history', { ...h.input(), direction: 'redo' }); await h.synced();
  assert.equal(h.writes(), afterPaste + 3); assert.equal((await h.liveRecord())!.baseline.sources[1]!.id, id);
});


test('reference range edits and history keep the linked Clip notes and MIDI write count intact', async t => {
  const h = await fixture(t); await h.enable();
  const partId = inspectScoreDocument(h.state.snapshot().workspace.document).parts[0]!.id;
  const notes = structuredClone(h.clipData.notes);
  const range = {playable:{low:{step:'E',octave:8},high:{step:'G',octave:8}}};
  for (const value of [range,null]) {
    await h.state.trustedOperate('edit',{...h.input(),edits:[{type:'set-part-range',partId,range:value}]});
    await h.synced();
    const note = inspectScoreDocument(h.state.snapshot().workspace.document).notes.find(n => n.pitch)!;
    assert.equal(note.rangeStatus,value ? 'outside-playable' : undefined);
  }
  for (const direction of ['undo','redo']) {
    await h.state.trustedOperate('history',{...h.input(),direction}); await h.synced();
  }
  assert.equal(h.writes(),0); assert.deepEqual(h.clipData.notes,notes);
});

test('linked part metadata edits preserve the Live target and check baseline without setters', async t => {
  const h = await fixture(t); await h.enable();
  const partId = inspectScoreDocument(h.state.snapshot().workspace.document).parts[0]!.id;
  const baseline = await h.liveRecord(), notes = structuredClone(h.clipData.notes);
  const result = await h.state.trustedOperate('edit', { ...h.input(), edits: [
    { type: 'set-part-name', partId, name: 'Lead' },
    { type: 'set-part-abbreviation', partId, abbreviation: 'Ld.' },
    { type: 'reorder-parts', partIds: [partId] },
  ] });
  assert.equal(result.edit, undefined); await h.synced(); assert.equal(h.writes(), 0);
  assert.deepEqual(h.clipData.notes, notes);
  const after = await h.liveRecord(); assert.equal(after!.targetPartId, baseline!.targetPartId);
  h.clipData.notes[0]!.pitch = 61;
  await h.state.trustedOperate('edit', { ...h.input(), edits: [{ type: 'set-part-name', partId, name: 'Other' }] });
  await h.settled(); assert.equal(h.state.snapshot().live?.status, 'conflict'); assert.equal(h.writes(), 0);
});

test('linked mixed music and metadata batch commits only its music change once', async t => {
  const h = await fixture(t); await h.enable();
  const index = inspectScoreDocument(h.state.snapshot().workspace.document), partId = index.parts[0]!.id;
  const noteId = index.notes.find(note => note.kind === 'pitched')!.id;
  const result = await h.state.trustedOperate('edit', { ...h.input(), edits: [
    { type: 'set-part-name', partId, name: 'Lead' },
    { type: 'set-pitch', noteId, pitch: { step: 'D', octave: 4 } },
    { type: 'set-part-abbreviation', partId, abbreviation: 'Ld.' },
  ] });
  assert.deepEqual(result.edit?.selection, [noteId]); await h.synced();
  assert.equal(h.writes(), 1); assert.equal(h.clipData.notes[0]!.pitch, 62);
});

test('adding and writing a separate part preserves the linked target without setters', async t => {
  const h = await fixture(t); await h.enable();
  const partId = inspectScoreDocument(h.state.snapshot().workspace.document).parts[0]!.id;
  const baseline = await h.liveRecord(), notes = structuredClone(h.clipData.notes);
  await h.state.trustedOperate('edit', { ...h.input(), edits: [
    { type: 'add-part', partId: 'Added', name: 'Added', presetId: 'treble-staff', referencePartId: partId, referenceStaff: 1 },
    { type: 'insert-event', position: { partId: 'Added', measureIndex: 0, offset: '0', voice: '1', staff: 1 }, duration: { value: 'quarter', dots: 0 }, content: { kind: 'chord', notes: [{ kind: 'pitched', pitch: { step: 'C', octave: 4 } }] } },
  ] });
  await h.synced(); assert.equal(h.writes(), 0); assert.deepEqual(h.clipData.notes, notes);
  assert.equal((await h.liveRecord())!.targetPartId, baseline!.targetPartId);
});

test('opening the original Live clip after a project append admits only a compatible leaf draft', async t => {
  const h = await fixture(t), originalId = h.input().draftId;
  const xml = Buffer.from(h.state.snapshot().workspace.document.xml);
  await h.state.importFile('Source.xml', xml, h.input());
  assert.equal(h.state.snapshot().live?.source, undefined);
  const reopened = await h.state.openClip(h.clip);
  assert.notEqual(reopened.draft.id, originalId);
  assert.equal(reopened.workspace.sources, undefined);
  assert.ok(reopened.live?.source);
  assert.equal(h.writes(), 0);
});

test('layout edits and history save revisions without staging linked Clip writes',async t=>{
  const h=await fixture(t);
  await h.enable();
  const input=h.input(), before=await h.liveRecord(), original=await readScoreDraft(h.directory,h.session.id,input.draftId);
  const layout={id:'part',name:'Part',partIds:[h.options.initialClip.targetPartId]};
  const changed=await h.state.trustedOperate('edit',{...input,edits:[{type:'set-layout',layout}]});
  assert.deepEqual(changed.workspace.layouts?.map(item => item.layout), [layout]);
  const saved=await readScoreDraft(h.directory,h.session.id,input.draftId);
  assert.deepEqual(saved.document,{...original.document,revision:input.expectedRevision+1,layouts:[layout]});
  const page = { ...DEFAULT_SCORE_PAGE, paper: 'letter' as const, staffSize: 6 };
  const layouts = [{ ...layout, page }, { id: 'full-score', name: 'Full score', page }];
  const batch = await h.state.trustedOperate('edit', { ...h.input(), edits: layouts.map(layout => ({ type: 'set-layout', layout })) });
  assert.deepEqual(batch.workspace.layouts?.map(item => item.layout), layouts);
  assert.deepEqual((await readScoreDraft(h.directory, h.session.id, input.draftId)).document,
    { ...original.document, revision: input.expectedRevision + 2, layouts });
  await h.state.trustedOperate('history', { ...h.input(), direction: 'undo' });
  assert.deepEqual(h.state.snapshot().workspace.layouts?.map(item => item.layout), [layout]);
  await h.state.trustedOperate('history', { ...h.input(), direction: 'redo' });
  assert.deepEqual(h.state.snapshot().workspace.layouts?.map(item => item.layout), layouts);
  assert.equal(h.writes(), 0);
  assert.deepEqual(await h.liveRecord(), before);
});

test('pitch views leave linked clip state intact before, during and after a queued concert edit', async t => {
  const h = await fixture(t, 'arrangement', undefined, undefined, score => {
    const document = parseMusicXml(score.xml, true);
    const measures = childElements(child(document.documentElement!, 'part')!, 'measure');
    const transpose = appendElement(child(measures[0]!, 'attributes')!, 'transpose');
    appendElement(transpose, 'diatonic', '-1'); appendElement(transpose, 'chromatic', '-2');
    for (const measure of measures) for (const note of childElements(measure, 'note')) {
      const pitch = child(note, 'pitch'); if (pitch) setChildText(pitch, 'step', 'D');
    }
    return { ...score, xml: serializeMusicXml(document) };
  });
  const checkView = async (written: string, concert: string, sounding: number, writes: number) => {
    const state = h.state.snapshot(), stored = await h.liveRecord();
    for (const [pitchView, step] of [['written', written], ['concert', concert]] as const) {
      const visible = await h.state.trustedOperate('source_view', { ...h.input(), pitchView });
      const notes = inspectScoreDocument(visible.workspace.document).notes.filter(note => note.kind === 'pitched');
      assert.ok(notes.length > 0);
      assert.deepEqual(new Set(notes.map(note => `${note.pitch!.step}${note.midiPitch}`)), new Set([`${step}${sounding}`]));
      await h.state.exportFile({ ...h.input(), pitchView }, 'musicxml');
    }
    assert.deepEqual(h.state.snapshot(), state);
    assert.deepEqual(await h.liveRecord(), stored);
    assert.equal(h.writes(), writes);
    assert.equal(h.setters(), 0);
  };
  await checkView('D', 'C', 60, 0);
  await h.enable(); assert.equal(h.state.snapshot().live!.linked, true);
  await checkView('D', 'C', 60, 0);
  const held = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const blocker = h.queue.run(new AbortController().signal, async () => { held.resolve(); await release.promise; });
  await held.promise;
  const noteId = inspectScoreDocument(h.state.snapshot().workspace.document).notes.find(note => note.kind === 'pitched')!.id;
  try {
    const edited = await h.state.trustedOperate('edit', { ...h.input(), pitchView: 'concert', edits: [{ type: 'set-pitch', noteId, pitch: { step: 'D', octave: 4 } }] });
    assert.equal(edited.live?.status, 'pending');
    await checkView('E', 'D', 62, 0);
  } finally { release.resolve(); await blocker; }
  await h.synced();
  assert.deepEqual(h.clipData.notes, [{ ...h.notes[0], pitch: 62 }]);
  await checkView('E', 'D', 62, 1);
});

test('new-part save acknowledgement recovery accepts its linked edit once and preserves one undo step', async t => {
  const h = await fixture(t); await h.enable();
  const noteId = inspectScoreDocument(h.state.snapshot().workspace.document).notes.find(n => n.kind === 'pitched')!.id;
  let lost = false;
  const restore = interceptStoredWrites(t, {afterCommit(writes) {
    if (!lost && writes.some(write => write.key.includes('/drafts/'))) {lost = true; throw Error('lost draft acknowledgement');}
  }});
  const applied = await h.state.trustedOperate('edit', {...h.input(), edits: [
    {type: 'add-part', partId: 'bass', name: 'Bass', presetId: 'bass-staff', referencePartId: h.options.initialClip.targetPartId, referenceStaff: 1 },
    {type: 'set-pitch', noteId, pitch: {step: 'D', octave: 4}},
  ]});
  restore(); assert.equal(lost, true); await h.synced();
  assert.equal(applied.saveState, 'saved');
  assert.equal(h.clipData.notes[0]!.pitch, 62);
  assert.equal(h.writes(), 1);
  assert.equal((await h.liveRecord())!.receipts.length, 1);
  const undone = await h.state.trustedOperate('history', {...h.input(), direction: 'undo'}); await h.synced();
  assert.equal(undone.workspace.canUndo, false);
  assert.equal(h.clipData.notes[0]!.pitch, 60);
});

function addBassWithPitch(h: Awaited<ReturnType<typeof fixture>>, step: 'D' | 'E') {
  const noteId = inspectScoreDocument(h.state.snapshot().workspace.document).notes.find(n => n.kind === 'pitched')!.id;
  return {...h.input(), edits: [
    {type: 'add-part', partId: 'bass', name: 'Bass', presetId: 'bass-staff', referencePartId: h.options.initialClip.targetPartId, referenceStaff: 1 },
    {type: 'set-pitch', noteId, pitch: {step, octave: 4}},
  ]};
}

for (const lost of [false, true]) test(`a queued earlier gesture owns the structural head at COMMIT with lost acknowledgement ${lost}`, async t => {
  const h = await fixture(t); await h.enable();
  const key = sessionMutationFenceKey(h.directory, h.session.id);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const held = sessionMutationFence.run(key, () => {entered.resolve(); return release.promise;}); await entered.promise;
  const pitches: number[] = []; h.setWrite(notes => {h.clipData.notes = notes; pitches.push(notes[0]!.pitch);});
  try {
    await h.edit('D');
    const restore = interceptStoredWrites(t, {afterCommit(writes) {
      if (writes.some(w => w.key.includes('/drafts/'))) {
        release.resolve();
        if (lost) throw Error('lost structural save reply');
      }
    }});
    await h.state.trustedOperate('edit', addBassWithPitch(h, 'E')); restore();
  } finally { release.resolve(); await held; }
  await waitForScore(() => !sessionMutationFence.hasQueuedOrActive(key, 'score-live'));
  assert.deepEqual(pitches, [62, 64]);
  assert.equal(h.state.snapshot().live?.status, 'synced');
  assert.deepEqual((await h.liveRecord())!.receipts.map(r => r.documentRevision), [1, 2]);
});

for (const retry of ['save', 'same request', 'after Link off'] as const) test(`recovering the exact structural candidate after a temporary read failure via ${retry}`, async t => {
  const h = await fixture(t); await h.enable();
  const input = addBassWithPitch(h, 'E'), restore = loseStructuralSaveAndRead(t);
  await assert.rejects(h.state.trustedOperate('edit', input)); restore();
  const disk = (await readScoreDraft(h.directory, h.session.id, input.draftId)).document;
  const before = h.state.snapshot();
  assert.equal(disk.revision, 1); assert.equal(before.saveState, 'unsaved');
  assert.equal(before.workspace.canUndo, false); assert.equal(h.writes(), 0);
  await assert.rejects(h.edit('F'), /pending save/i);
  assert.equal(h.state.snapshot().draft.revision, 0); assert.equal(h.writes(), 0);
  if (retry === 'after Link off') await h.state.trustedOperate('live_off', {draftId: input.draftId});
  const result = retry === 'same request' ? await h.state.trustedOperate('edit', input) : await h.state.trustedOperate('save', h.input());
  assert.equal(result.saveState, 'saved'); assert.equal(result.workspace.canUndo, true);
  assert.equal(result.workspace.document.xml, disk.xml);
  if (retry === 'same request') assert.ok(result.edit);
  if (retry !== 'after Link off') await h.synced();
  assert.equal(h.writes(), retry === 'after Link off' ? 0 : 1);
  const undone = await h.state.trustedOperate('history', {...h.input(), direction: 'undo'});
  assert.equal(undone.workspace.canUndo, false); assert.equal(undone.workspace.canRedo, true);
});

test('structural confirmation and an older gesture reject an external score revision', async t => {
  const h = await fixture(t); await addOtherPart(h); await h.enable();
  const {draftId} = h.input();
  const draftPath = `live-smith-score-drafts/${h.session.id}/drafts/${draftId}.jsonl`;
  const key = sessionMutationFenceKey(h.directory, h.session.id);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const held = sessionMutationFence.run(key, () => { entered.resolve(); return release.promise; }); await entered.promise;
  try {
    await h.edit('D');
    const base = await readScoreDraft(h.directory, h.session.id, draftId), bytes = await readStoredBytes(h.directory, draftPath);
    const input = addBassWithPitch(h, 'E');
    const restore = loseStructuralSaveAndRead(t);
    await assert.rejects(h.state.trustedOperate('edit', input)); restore();
    // Install the alternative writer's successful CAS from the same base revision.
    await writeStoredBytes(h.directory, draftPath, bytes, {storage: 'file'});
    const external = await createScoreEditor(base.document);
    const noteId = inspectScoreDocument(external.documentView()).notes.find(n => n.kind === 'pitched')!.id;
    const {document} = await external.apply([{type: 'set-pitch', noteId, pitch: {step: 'F', octave: 4}}], base.document.revision);
    await saveScoreDraft(h.directory, h.session.id, draftId, {expectedRevision: base.document.revision, document, projectKey: 'score'});
    assert.equal((await readScoreDraft(h.directory, h.session.id, draftId)).document.revision, base.document.revision + 1);
    await assert.rejects(h.state.trustedOperate('save', h.input()));
    assert.equal(h.state.snapshot().draft.revision, base.document.revision);
    assert.equal(h.state.snapshot().saveState, 'unsaved');
  } finally { release.resolve(); await held; }
  await waitForScore(() => !sessionMutationFence.hasQueuedOrActive(key, 'score-live'));
  assert.equal(h.writes(), 0); assert.equal(h.state.snapshot().live?.linked, false);
  const reloaded = await h.state.trustedOperate('reload', {draftId});
  assert.equal(reloaded.saveState, 'saved'); assert.equal(reloaded.workspace.canUndo, false);
});

test('confirmation that the structural write did not commit retries the reserved document and its original identities', async t => {
  const h = await fixture(t); await h.enable();
  const input = addBassWithPitch(h, 'E'), path = `live-smith-score-drafts/${h.session.id}/drafts/${input.draftId}.jsonl`;
  const original = await readStoredBytes(h.directory, path);
  const restore = loseStructuralSaveAndRead(t);
  await assert.rejects(h.state.trustedOperate('edit', input)); restore();
  const reserved = (await readScoreDraft(h.directory, h.session.id, input.draftId)).document;
  await writeStoredBytes(h.directory, path, original, {storage: 'file'});
  const retried = await h.state.trustedOperate('save', h.input()); await h.synced();
  assert.deepEqual((await readScoreDraft(h.directory, h.session.id, input.draftId)).document, reserved);
  assert.equal(retried.workspace.canUndo, true); assert.equal(h.writes(), 1);
});

for (const method of ['live_reload', 'live_capture_new'] as const) test(`stale ${method} retains the saved structural gesture and its Clip authorization`, async t => {
  const h = await fixture(t); await h.enable();
  const old = h.input(), restore = loseStructuralSaveAndRead(t);
  await assert.rejects(h.state.trustedOperate('edit', addBassWithPitch(h, 'E'))); restore();
  await assert.rejects(h.state.trustedOperate(method, old), /score revision changed/i);
  assert.equal(h.state.snapshot().draft.id, old.draftId); assert.equal(h.state.snapshot().draft.revision, 1);
  await h.synced();
  assert.equal(h.state.snapshot().live?.linked, true); assert.equal(h.writes(), 1);
  assert.equal(h.clipData.notes[0]!.pitch, 64);
  assert.deepEqual((await h.liveRecord())!.receipts.map(receipt => receipt.documentRevision), [1]);
});

for (const outcome of ['acknowledged', 'lost reply', 'restored old preference'] as const)
test(`reusing a released part address clears its old default with the score: ${outcome}`, async t => {
  const h = await fixture(t); await addOtherPart(h);
  const { draftId } = h.input(), originalPart = h.options.initialClip.targetPartId;
  const reused = {type:'add-part',partId:'bass',referencePartId:'other',name:'Bass',presetId: 'bass-staff', referenceStaff: 1 };
  await h.state.trustedOperate('edit', {...h.input(), edits:[reused]});
  const bindingInput = {...h.input(),partId:'bass',layoutId:'full-score'};
  const choices = (await h.state.trustedOperate('live_publish_tracks',bindingInput)).publicationTracks!;
  await h.state.trustedOperate('live_publish_binding',{...bindingInput,token:choices.choices[0]!.token});
  const ledger = () => readProjectClipLedger(h.directory,h.session.id,draftId,{projectKey:'score'});
  const oldBindings = (await ledger())!.partTrackBindings!;
  await deletePart(h,'bass'); assert.deepEqual((await ledger())!.partTrackBindings,oldBindings);
  await h.state.close();
  const root = 'live-smith-score-drafts/'+h.session.id;
  const window = await createScoreWindowState({...h.options,source:{kind:'draft',id:draftId}});t.after(()=>window.close());
  const params={draftId,expectedRevision:window.snapshot().draft.revision};
  const request={...params,edits:[{type:'delete-part',partId:originalPart},reused]};
  const commits:string[][]=[];
  const observe=interceptStoredWrites(t,{afterCommit(writes){if(writes.some(w=>w.key===root+'/drafts/'+draftId+'.jsonl'))commits.push(writes.map(w=>w.key).sort());}});
  if(outcome==='acknowledged'){await window.trustedOperate('edit',request);}
  else {
    const restore=loseStructuralSaveAndRead(t);
    await assert.rejects(window.trustedOperate('edit',request));restore();
    assert.equal(window.snapshot().saveState,'unsaved');
  }
  observe();
  assert.deepEqual(commits,[[root+'/drafts/'+draftId+'.jsonl',root+'/live-project/'+draftId+'.json'].sort()]);
  assert.equal((await h.liveRecord())!.targetPartId,originalPart);assert.equal((await ledger())!.partTrackBindings,undefined);
  if(outcome==='restored old preference') {
    await withProjectClipLedger(h.directory,h.session.id,draftId,{projectKey:'score'},async(value,_doc,_tx,write)=>{value.partTrackBindings=oldBindings;await write();});
    await assert.rejects(window.trustedOperate('save',params));
    assert.equal(window.snapshot().draft.revision,params.expectedRevision);
    await window.trustedOperate('reload',{draftId});
  } else {
    if(outcome==='lost reply')await window.trustedOperate('save',params);
    assert.deepEqual(inspectScoreDocument(window.snapshot().workspace.document).parts.map(p=>p.id),['other','bass']);
    assert.equal(window.snapshot().workspace.canUndo,true);
  }
  assert.equal(h.writes(),0);
});

test('retrograding captured notes enters the existing link review before writing their reflected Clip times', async t => {
  const original = [{pitch:60,startTime:0,duration:0.5,velocity:90},{pitch:64,startTime:0.5,duration:1,velocity:75}];
  const h = await fixture(t,'arrangement',undefined,{notes:original});
  const ids = inspectScoreDocument(h.state.snapshot().workspace.document).notes.filter(n=>n.kind==='pitched').map(n=>n.id);
  await h.state.trustedOperate('edit',{...h.input(),edits:[{type:'retrograde-events',noteIds:ids}]});
  assert.equal(h.writes(),0);
  await h.enable(); assert.equal(h.state.snapshot().live?.status,'review'); assert.equal(h.writes(),0);
  await h.state.trustedOperate('live_confirm',{...h.input(),token:h.state.snapshot().live!.preview!.token});
  await h.synced();
  assert.equal(h.writes(),1);
  assert.deepEqual(h.clipData.notes.map(n=>[n.pitch,n.startTime,n.duration]).sort(),[[60,1,0.5],[64,0,1]]);
});

test('renumbering the sounding staff keeps linked performance, track and Clip without host writes', async t => {
  const h = await fixture(t);
  const partId = h.options.initialClip.targetPartId;
  const address = {...h.input(),partId,layoutId:'full-score'};
  const tracks = (await h.state.trustedOperate('live_publish_tracks',address)).publicationTracks!;
  await h.state.trustedOperate('live_publish_binding',{...address,token:tracks.choices[0]!.token});
  await h.enable(); await h.synced();
  const initial = (await h.liveRecord())!;
  const notes = h.clipData.notes.map(note => ({...note}));
  const projectLedger = () => readProjectClipLedger(h.directory,h.session.id,h.input().draftId,{projectKey:'score'});
  const ledger = await projectLedger();
  assert.ok(ledger?.partTrackBindings?.parts.length);
  const [head] = inspectScoreDocument(h.state.snapshot().workspace.document).notes.filter(note => note.kind === 'pitched');
  const run = (edit: {type:'add-staff';partId:string;referenceStaff:number;side:'above'} | {type:'delete-staff';partId:string;staff:number}) =>
    h.state.trustedOperate('edit', {...h.input(), edits:[edit]});

  const added = await run({type:'add-staff',partId,referenceStaff:1,side:'above'});
  assert.deepEqual(added.edit, {staffChanges:[{type:'add',partId,staff:1}]});
  await h.synced();
  assert.equal(inspectScoreDocument(added.workspace.document).notes.find(note => note.id === head!.id)?.staff, 2);
  assert.deepEqual(h.clipData.notes, notes);
  assert.equal(h.writes(), 0); assert.equal(h.setters(), 0);

  const deleted = await run({type:'delete-staff',partId,staff:1});
  assert.deepEqual(deleted.edit, {staffChanges:[{type:'delete',partId,staff:1}]});
  await h.synced();
  assert.equal(inspectScoreDocument(deleted.workspace.document).notes.find(note => note.id === head!.id)?.staff, 1);
  assert.deepEqual(h.clipData.notes, notes);
  assert.equal(h.writes(), 0); assert.equal(h.setters(), 0);
  assert.deepEqual(h.song.tracks, [h.track]);
  assert.deepEqual(h.track.arrangementClips, [h.clip]);
  const final = (await h.liveRecord())!;
  assert.deepEqual([final.baseline.identity, final.targetPartId, final.baseline.sources], [initial.baseline.identity, initial.targetPartId, initial.baseline.sources]);
  assert.deepEqual(await projectLedger(), ledger);
});

for (const blocked of [false, true]) test(`linked staff deletion preserves the Clip and surviving notes (${blocked ? 'read-only Live Scope' : 'undo'})`, async t => {
  const notes = [{pitch:60,startTime:0,duration:1,velocity:88,releaseVelocity:48},
    {pitch:64,startTime:2,duration:0.5,velocity:95,releaseVelocity:52,selected:false}];
  const h = await fixture(t,'arrangement',undefined,{notes:notes.map(note => ({...note}))}, score => {
    const xml = parseMusicXml(score.xml,true);
    const part = child(xml.documentElement!,'part')!;
    const measure = child(part,'measure')!, attributes = child(measure,'attributes')!;
    setChildText(attributes, 'staves', '2');
    for (const note of inspectScoreDocument(score).notes.filter(note => note.midiPitch === 64))
      setChildText(xml.getElementById(note.id)!, 'staff', '2');
    return {...score,xml:serializeMusicXml(xml)};
  });
  await h.enable(); await h.synced();
  const before = (await h.liveRecord())!, partId = before.targetPartId;
  const ledger = () => readProjectClipLedger(h.directory,h.session.id,h.input().draftId,{projectKey:'score'});
  const priorLedger = await ledger();
  let scopeSave: Promise<unknown> | undefined;
  if (blocked) interceptStoredWrites(t, {afterCommit(writes) {
    if (!scopeSave && writes.some(write => write.key.includes('/live/') && JSON.parse(write.bytes.toString()).pending))
      scopeSave = updateSession(h.directory, h.session.id, {editScopes:[]});
  }});
  const deleted = await h.state.trustedOperate('edit', {...h.input(), edits:[{type:'delete-staff',partId,staff:2}]});
  assert.equal(deleted.saveState, 'saved');
  assert.deepEqual(inspectScoreDocument(deleted.workspace.document).notes.filter(note => note.kind !== 'rest').map(note => note.midiPitch), [60]);
  if (blocked) {
    await h.settled(); assert.ok(scopeSave); await scopeSave;
    assert.equal(h.writes(), 0); assert.deepEqual(h.clipData.notes, notes);
    assert.equal(h.state.snapshot().live?.status, 'conflict');
  } else {
    await h.synced();
    assert.equal(h.writes(), 1);
    assert.deepEqual(h.clipData.notes, [notes[0]]);
    const after = (await h.liveRecord())!;
    assert.deepEqual(after.baseline.sources, before.baseline.sources.filter(note => note.pitch === 60));
    await h.state.trustedOperate('history', {...h.input(), direction:'undo'});
    await h.synced();
    assert.equal(h.writes(), 2);
    assert.deepEqual(h.clipData.notes, notes);
    assert.deepEqual((await h.liveRecord())!.baseline.sources, before.baseline.sources);
  }
  assert.equal(h.setters(), 0);
  assert.deepEqual(h.song.tracks, [h.track]);
  assert.deepEqual(h.track.arrangementClips, [h.clip]);
  assert.deepEqual((await h.liveRecord())!.baseline.identity, before.baseline.identity);
  assert.deepEqual(await ledger(), priorLedger);
});
