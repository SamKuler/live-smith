import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { indexMusicXml } from '../../../src/score/index.js';
import { parseMusicXml } from '../../../src/score/xml.js';
import { CuePoint } from '@ableton-extensions/sdk';
import { createScoreWindowState } from '../../../src/app/score/window-state.js';
import { captureWindowScoreClip } from '../../../src/app/score/live-window.js';
import { sessionMutationFence } from '../../../src/app/session/session-fences.js';
import { sessionMutationFenceKey } from '../../../src/app/session/session-mutation-fence.js';
import { interceptStoredWrites } from '../../storage/support/sqlite-fault-test-helpers.js';
import { waitForScore } from './support/window-fixture.js';
import { LiveMutationQueue } from '../../../src/app/live-mutation-queue.js';
import { createSession, updateSession } from '../../../src/storage/sessions.js';
import { readProjectClipLedger } from '../../../src/storage/score-live-project.js';
import { loadSessionRecoveryEvents } from '../../../src/storage/events.js';
import { scoreEditFixture } from '../../live/support/score-edit.test-harness.js';

async function fixture(t: test.TestContext) {
  const h = scoreEditFixture('arrangement', [{ pitch: 60, startTime: 0, duration: 1 }]);
  Object.assign(h.clipData, { startTime: 16, endTime: 24, startMarker: 0, loopStart: 0, endMarker: 8, loopEnd: 8 });
  const cues: CuePoint<'1.0.0'>[] = []; let nextId = 40n, failName = false, failCreate = false, loseHandle = false;
  const add = (time: number, name: string) => {
    const cue = h.object(CuePoint.prototype, { handle: { id: nextId++ }, time, name });
    Object.defineProperty(cue, 'name', { configurable: true, get: () => name, set: (value: string) => { if (failName) throw new Error('name rejected'); name = value; } });
    cues.push(cue); return cue;
  };
  const unrelated = add(8, 'Elsewhere'), opening = add(16, 'A');
  Object.defineProperties(h.song, {
    cuePoints: { get: () => cues }, tempo: { configurable: true, writable: true, value: 120 },
    gridQuantization: { value: 6 }, gridIsTriplet: { value: false }, scenes: { value: [] }, rootNote: { value: 0 }, scaleName: { value: 'Major' }, scaleMode: { value: false }, scaleIntervals: { value: [0, 2, 4, 5, 7, 9, 11] },
    createCuePoint: { value: async (time: number) => { if (failCreate) throw new Error('creation rejected'); const cue=add(time, 'New'); if (loseHandle) throw new Error('handle unavailable'); return cue; } },
    deleteCuePoint: { value: async (cue: CuePoint<'1.0.0'>) => { const i = cues.indexOf(cue); assert.notEqual(i, -1); cues.splice(i, 1); } }
  });
  const dir = await mkdtemp(join(tmpdir(), 'score-set-'));
  const session = await createSession(dir, { projectKey: 'score', title: 'Set', scope: { kind: 'selection', identity: 'set', label: 'Set' } });
  const queue = new LiveMutationQueue();
  const options = { projectKey: 'score', sessionId: session.id, storageDirectory: dir, initialClip: await captureWindowScoreClip(h.context, h.clip), live: { context: h.context, interaction: { target: {} } as never, mutationQueue: queue } };
  const window = await createScoreWindowState(options);
  t.after(async () => { await window.close(); await rm(dir, { recursive: true, force: true }); });
  const params = () => ({ draftId: window.snapshot().draft.id, expectedRevision: window.snapshot().draft.revision });
  const call = (method: string, extra = {}) => window.trustedOperate(method, { ...params(), ...extra });
  const confirm = () => call('live_confirm_project', { token: window.snapshot().live!.preview!.token });
  const ledger = () => readProjectClipLedger(dir, session.id, params().draftId, { projectKey: 'score' });
  return {
    ...h, window, options, dir, session, params, ledger, call, add, confirm, cues, opening, unrelated, queue,
    loseHandle(value: boolean) { loseHandle=value; },
    failName(value: boolean) { failName = value; }, failCreate(value: boolean) { failCreate = value; }
  };
}
test('current Set tempo requires a separate manual review; note confirmation, changed tempo and reduced scopes cannot apply it', async t => {
  const h = await fixture(t);
  await assert.rejects(h.window.operate('live_set_tempo', { ...h.params(), bpm: 121 }));
  const state = await h.call('live_set_tempo', { bpm: 133 }), preview = state.live!.preview!;
  assert.equal(preview.purpose, 'tempo'); assert.deepEqual(preview.actions, [{ type: 'set_tempo', tempo: 133 }]);
  assert.equal(h.song.tempo, 120); await assert.rejects(h.call('live_confirm', { token: preview.token }));
  h.song.tempo = 140; await assert.rejects(h.confirm()); assert.equal(h.song.tempo, 140);
  await h.call('live_set_tempo', { bpm: 133 }); await updateSession(h.dir, h.session.id, { editScopes: [] });
  await assert.rejects(h.confirm()); assert.equal(h.song.tempo, 140);
  await updateSession(h.dir, h.session.id, { editScopes: ['structure'], approvalMode: 'low-risk' });
  const applied = await h.call('live_set_tempo', { bpm: 133 });
  assert.equal(h.song.tempo, 133); assert.equal(applied.live?.linked, false); assert.equal(applied.live?.setTempo, 133);
  assert.equal((await h.ledger())?.set?.operation, undefined);
  const events = await loadSessionRecoveryEvents(h.dir, h.session.id); assert.deepEqual(events.filter(e => e.applyOperation).map(e => e.applyOperation?.status), ['proposed', 'applied']);
});
test('mapped locator sync creates, moves, renames and deletes only exact owned cues at cropped Arrangement origin', async t => {
  const h = await fixture(t);
  const imported = await h.call('live_import_locators'), first = imported.workspace.sections![0]!;
  assert.equal((await h.ledger())!.set!.cues[0]!.cueId, String(h.opening.handle.id));
  await h.call('edit', { edits: [{ type: 'add-section', at: '3/2', text: 'B' }, { type: 'update-section', sectionId: first.id, at: '0', text: 'Intro' }] });
  const review = await h.call('live_sync_locators'); assert.deepEqual(review.live?.preview?.actions, [{ type: 'rename_cue_point', timeBeat: 16, cueName: 'A', newName: 'Intro' }, { type: 'create_cue_point', timeBeat: 17.5, name: 'B' }]);
  assert.equal(h.opening.name, 'A'); await h.confirm();
  const b = h.cues.find(c => c.name === 'B')!, bid = h.window.snapshot().workspace.sections!.find(s => s.text === 'B')!.id;
  assert.equal(h.opening.name, 'Intro'); assert.equal(b.time, 17.5);
  const again = await h.call('live_import_locators'); assert.equal(again.workspace.sections?.length, 2);
  await updateSession(h.dir, h.session.id, { approvalMode: 'low-risk' });
  await h.call('edit', { edits: [{ type: 'update-section', sectionId: bid, at: '3', text: 'Bridge' }, { type: 'remove-section', sectionId: first.id }] });
  assert.equal((await h.call('live_sync_locators')).live!.preview!.purpose, 'locators'); await h.confirm();
  assert.deepEqual(h.cues.map(c => [c.time, c.name]), [[8, 'Elsewhere'], [19, 'Bridge']]); assert.equal(h.cues[0], h.unrelated);
  const bound = (await h.ledger())!.set!.cues; assert.deepEqual(bound.map(c => [c.sectionId, c.cueId]), [[bid, String(h.cues[1]!.handle.id)]]);
  assert.notEqual(bound[0]!.cueId, String(b.handle.id)); assert.equal(h.writes(), 0);
  const done = await h.call('live_sync_locators'); assert.equal(done.live?.preview, undefined);
});
test('a replaced same-name cue cannot authorize deletion', async t => {
  const h = await fixture(t);
  const imported = await h.call('live_import_locators'), section = imported.workspace.sections![0]!;
  await h.call('edit', { edits: [{ type: 'remove-section', sectionId: section.id }] });
  await h.call('live_sync_locators'); h.cues.splice(h.cues.indexOf(h.opening), 1); const replacement = h.add(16, 'A');
  await assert.rejects(h.confirm()); await assert.rejects(h.call('live_sync_locators'));
  assert.deepEqual(h.cues, [h.unrelated, replacement]);
});
test('after a created cue rejects its name, recheck uses its returned handle and retry renames it once', async t => {
  const h = await fixture(t);
  await h.call('live_import_locators'); await h.call('edit', { edits: [{ type: 'add-section', at: '2', text: 'Verse' }] });
  await updateSession(h.dir, h.session.id, { approvalMode: 'everything' }); h.failName(true);
  await assert.rejects(h.call('live_sync_locators'));
  assert.equal(h.window.snapshot().live?.status, 'unconfirmed'); const created = h.cues.at(-1)!; assert.equal(created.name, 'New');
  const op = (await h.ledger())!.set!.operation!; assert.equal(op.step?.cueId, String(created.handle.id));
  h.failName(false); await h.window.trustedOperate('live_recheck', { draftId: h.params().draftId });
  await h.call('live_sync_locators'); assert.equal(created.name, 'Verse'); assert.equal(h.cues.length, 3); assert.equal((await h.ledger())?.set?.operation, undefined);
});
test('a disconnected waiting window cannot apply an approved automatic Set write', async t => {
  const h = await fixture(t);
  await updateSession(h.dir, h.session.id, { approvalMode: 'everything' });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const holding = h.queue.run(new AbortController().signal, () => gate);
  const action = h.call('live_set_tempo', { bpm: 96 });
  await waitForScore(()=>sessionMutationFence.hasQueuedOrActive(sessionMutationFenceKey(h.dir,h.session.id),'score-live'));
  h.window.revokeLive(); release(); await holding; await assert.rejects(action);
  assert.equal(h.song.tempo, 120);
});
test('after a move loses its creation, recheck and retry create the remaining cue without deleting an unrelated replacement', async t => {
  const h = await fixture(t);
  const imported = await h.call('live_import_locators'), section = imported.workspace.sections![0]!;
  await h.call('edit', { edits: [{ type: 'update-section', sectionId: section.id, at: '3', text: 'Moved' }] });
  await updateSession(h.dir, h.session.id, { approvalMode: 'everything' }); h.failCreate(true);
  await assert.rejects(h.call('live_sync_locators')); assert.deepEqual(h.cues, [h.unrelated]);
  const replacement = h.add(16, 'A'); h.failCreate(false);
  await h.window.trustedOperate('live_recheck', { draftId: h.params().draftId });
  assert.deepEqual((await h.ledger())!.set!.cues, []); await h.call('live_sync_locators');
  assert.equal(replacement.name, 'A'); assert.ok(h.cues.includes(replacement)); assert.equal(h.cues.filter(c => c.time === 19 && c.name === 'Moved').length, 1);
});
test('a create without its returned handle remains unresolved at an occupied beat across reopen', async t => {
  const h = await fixture(t);
  await h.call('live_import_locators');
  await h.call('edit',{edits:[{type:'add-section',at:'2',text:'Chorus'}]});
  await updateSession(h.dir,h.session.id,{approvalMode:'everything'});
  h.loseHandle(true);
  await assert.rejects(h.call('live_sync_locators'));
  const {draftId} = h.params(), pending = (await h.ledger())!.set!.operation!;
  assert.equal(pending.step?.action.type,'create_cue_point');
  assert.equal(pending.step?.cueId,undefined);
  const atBeat = () => h.cues.filter(c=>c.time===18);
  assert.equal(atBeat().length,1);
  await h.window.close();
  const reopened=await createScoreWindowState({...h.options,source:{kind:'draft',id:draftId}});
  try {
    assert.equal(reopened.snapshot().live?.status,'unconfirmed');
    await assert.rejects(reopened.trustedOperate('live_recheck',{draftId}));
    await assert.rejects(reopened.trustedOperate('live_sync_locators',{draftId,expectedRevision:reopened.snapshot().draft.revision}));
    assert.equal(atBeat().length,1);assert.equal(atBeat()[0]!.name,'New');
    assert.ok(!(await h.ledger())!.set!.cues.some(c=>c.time===18));
  } finally {await reopened.close();}
});
test('cancelling a Set review consumes only the matching review and preserves an active note link', async t => {
  const h=await fixture(t);
  assert.equal((await h.call('live_enable')).live?.linked,true);
  const review=(await h.call('live_set_tempo',{bpm:128})).live!.preview!;
  await assert.rejects(h.call('live_cancel_project',{token:'other-review'}));
  const cancelled=(await h.call('live_cancel_project',{token:review.token})).live!;
  assert.equal(cancelled.preview,undefined);assert.equal(cancelled.linked,true);assert.equal(cancelled.status,'synced');
  await assert.rejects(h.call('live_confirm_project',{token:review.token}));
  assert.equal(h.song.tempo,120);assert.equal(h.writes(),0);
});
for (const interrupted of [false, true]) test(`33 locator moves receive one complete review and preserve all mapped identities on ${interrupted ? 'stage-boundary recovery' : 'completion'}`, async t => {
  const h = await fixture(t);
  for (let i = 1; i < 33; i++) h.add(16 + i / 8, 'Marker ' + i);
  const imported = await h.call('live_import_locators');
  const sections = imported.workspace.sections!;
  assert.equal(sections.length, 33);
  const edits = sections.map((section, i) => ({type: 'update-section', sectionId: section.id, text: section.text, at: (2 * i + 1) + '/16'}));
  await h.call('edit', {edits});
  const review = (await h.call('live_sync_locators')).live!.preview!;
  assert.equal(review.actions?.length, 66);
  assert.equal(h.cues.length, 34);
  if (interrupted) {
    const blockedBeat = 16 + 63 / 16;
    let intervening: CuePoint<'1.0.0'> | undefined;
    const restore = interceptStoredWrites(t, { afterCommit(writes) {
      for (const write of writes) {
        if (intervening || !write.key.includes('/live-project/')) continue;
        const operation = JSON.parse(write.bytes.toString()).set?.operation;
        if (operation?.applied === 64 && !operation.step) intervening = h.add(blockedBeat, 'Outside edit');
      }
    }});
    try { await assert.rejects(h.confirm()); } finally { restore(); }
    assert.ok(intervening);
    assert.equal(intervening.name, 'Outside edit');
    const partial = (await h.ledger())!.set!;
    assert.equal(partial.operation!.applied, 64);
    assert.equal(partial.operation!.total, 66);
    assert.equal(partial.cues.length, 31);
    const ids = partial.cues.map(c => c.cueId);
    await h.window.trustedOperate('live_recheck', {draftId:h.params().draftId});
    const events = await loadSessionRecoveryEvents(h.dir,h.session.id);
    assert.equal(events.filter(e=>e.kind==='apply_result').at(-1)?.applyOperation?.status, 'partial');
    await assert.rejects(h.call('live_sync_locators'));
    assert.ok(h.cues.includes(intervening));
    h.cues.splice(h.cues.indexOf(intervening), 1);
    const retry = (await h.call('live_sync_locators')).live!.preview!;
    assert.equal(retry.actions?.length, 2);
    await h.confirm();
    assert.deepEqual((await h.ledger())!.set!.cues.slice(0,31).map(c=>c.cueId), ids);
  } else {
    await h.confirm();
  }
  const bound=(await h.ledger())!.set!;
  assert.equal(bound.operation, undefined);
  assert.deepEqual(bound.cues.map(c=>c.sectionId),sections.map(s=>s.id));
  assert.deepEqual(bound.cues.map(c=>c.time),sections.map((_,i)=>16+(2*i+1)/16));
  assert.deepEqual(h.cues.map(c=>String(c.handle.id)),[String(h.unrelated.handle.id),...bound.cues.map(c=>c.cueId)]);
  assert.equal((await h.call('live_sync_locators')).live?.preview,undefined);
});

for (const linked of [false, true]) test(`project edits and history retire only the pending review with note linking ${linked ? 'on' : 'off'}`, async t => {
  const h = await fixture(t);
  const initial = await h.call('live_import_locators'), section = initial.workspace.sections![0]!;
  if (linked) await h.call('live_enable');
  const rename = { type: 'update-section', sectionId: section.id, at: section.at };
  const steps = [
    () => h.call('edit', { edits: [{ ...rename, text: 'Verse' }] }),
    () => h.call('history', { direction: 'undo' }),
    () => h.call('edit', { edits: [{ type: 'set-project-tempo', at: '2', bpm: 88 }] }),
    () => h.call('history', { direction: 'undo' }),
    () => h.call('history', { direction: 'redo' }),
    () => h.call('edit', { edits: [{ type: 'move-occurrence', occurrenceId: initial.workspace.occurrences![0]!.id, at: '1' }] }),
  ];
  const currentReview = (await h.call('live_set_tempo', { bpm: 130 })).live!.preview!;
  const unchanged = await h.call('edit', { edits: [{ ...rename, text: section.text }] });
  assert.equal(unchanged.live?.preview?.token, currentReview.token);
  await h.call('live_cancel_project', { token: currentReview.token });
  for (const step of steps) {
    const review = (await h.call('live_set_tempo', { bpm: 130 })).live!.preview!;
    const changed = await step();
    assert.equal(changed.draft.revision, review.revision + 1);
    assert.equal(changed.live?.preview, undefined);
    assert.equal(changed.live?.status, linked ? 'synced' : 'offline');
    assert.equal(changed.live?.linked, linked);
    await assert.rejects(h.call('live_confirm_project', { token: review.token }));
    await assert.rejects(h.call('live_cancel_project', { token: review.token }));
  }
  assert.deepEqual(h.cues.map(c => [c.time, c.name]), [[8, 'Elsewhere'], [16, 'A']]);
  assert.equal(h.song.tempo, 120);
  assert.equal(h.writes(), 0);
  assert.equal(h.setters(), 0);
});

test('an unsaved new revision retires a pending note review and a retry saves the edit offline', async t => {
  const h = await fixture(t);
  const document = h.window.snapshot().workspace.document;
  const note = indexMusicXml(parseMusicXml(document.xml)).view.notes.find(n => n.kind === 'pitched')!;
  await h.call('edit', { edits: [{ type: 'set-pitch', noteId: note.id, pitch: { step: 'D', octave: 4 } }] });
  const review = (await h.call('live_enable')).live!.preview!;
  const restore = interceptStoredWrites(t, { beforeWrite(write) {
    if (write.key.includes('/drafts/')) throw new Error('save failed');
  } });
  try {
    await assert.rejects(h.call('edit', { edits: [{ type: 'set-lyric', noteId: note.id, verse: '1', text: 'First' }] }), /save failed/);
  } finally { restore(); }
  const unsaved = h.window.snapshot();
  assert.equal(unsaved.saveState, 'unsaved');
  assert.equal(unsaved.live?.preview, undefined);
  assert.equal(unsaved.live?.status, 'offline');
  await assert.rejects(h.call('live_confirm', { token: review.token }));
  assert.equal((await h.call('save')).saveState, 'saved');
  assert.equal(h.clipData.notes[0]!.pitch, 60);
  assert.equal(h.writes(), 0);
});
