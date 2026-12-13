import { readLeafDraft as readScoreDraft, readLeafArtifact as readScoreArtifact } from '../../score/support/leaf-storage.js';
import { subscribeMaterialLibraryInvalidations } from '../../../src/app/session/material-library-events.js';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StatementSync } from 'node:sqlite';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import Fraction from 'fraction.js';
import { captureWindowScoreClip } from '../../../src/app/score/live-window.js';
import { createScoreWindowState } from '../../../src/app/score/window-state.js';
import { scoreClipFixture } from '../../live/support/score-clip.test-harness.js';
import { importScoreFile } from '../../../src/score/files.js';
import { importPortableScore,exportScoreOwnerXml, projectFromLeaf } from '../../../src/score/project.js';
import { importScoreDocument,inspectScoreDocument } from '../../../src/score/document.js';
import { contextAt, indexScoreView } from '../../../src/score/index.js';
import { parseMidiPerformance, performanceNotes } from '../../../src/score/midi-performance.js';
import { writeStandardMidi } from '../../../src/attachments/midi-writer.js';
import { createSession, setSessionArchived } from '../../../src/storage/sessions.js';
import { deleteScoreDraft, hasSessionScoreContent, readScoreDraft as readOwnerDraft, readScoreOriginal, listScoreDrafts, SCORE_DRAFT_ROOT } from '../../../src/storage/score-drafts.js';
import { StorageCommitOutcomeUnknownError } from '../../../src/storage/persistence.js';
import { withStorageTransaction } from '../../../src/storage/persistence.js';
import { readScoreArtifact as readOwnerArtifact, listScoreArtifacts, publishScoreDraftVersion } from '../../../src/storage/score-artifacts.js';
import { listLibraryMaterials, inspectLibraryMaterial, MATERIAL_LIBRARY_ROOT } from '../../../src/storage/material-library.js';
import { interceptStoredWrites, interceptStoredMutationSetup } from '../../storage/support/sqlite-fault-test-helpers.js';

async function harness(t: test.TestContext, callbacks: Pick<Parameters<typeof createScoreWindowState>[0], 'assertCurrent'> = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'score-window-state-'));
  const session = await createSession(directory, { title: 'Score', projectKey: 'project', scope: { kind: 'selection', identity: 'set', label: 'Set' } });
  const options = { storageDirectory: directory, sessionId: session.id, projectKey: 'project', uiLanguage: 'zh-CN' as const, ...callbacks };
  const state = await createScoreWindowState(options);
  t.after(async () => { await state.close().catch(() => {}); await rm(directory, { recursive: true, force: true }); });
  const input = () => ({ draftId: state.snapshot().draft.id, expectedRevision: state.snapshot().workspace.document.revision });
  const firstId = () => inspectScoreDocument(state.snapshot().workspace.document).notes[0]!.id;
  const edit = (step: 'C' | 'D', revision = input().expectedRevision) => state.operate('edit', { ...input(), expectedRevision: revision, edits: [{ type: 'set-pitch', noteId: firstId(), pitch: { step, octave: 4 } }] });
  return { directory, session, options, state, input, firstId, edit };
}

for(const kind of ['leaf','project'] as const)test('review content survives closing, publishing and reopening a '+kind,async t=>{
  const h=await harness(t);
  const original=importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Keys</part-name></score-part></part-list><part id="P"><measure number="1"><note id="head"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration></note></measure></part></score-partwise>');
  const owner=kind==='leaf'?original:projectFromLeaf(original,{currentSourceId:'keys'});
  await h.state.importFile('Study.musicxml',Buffer.from(exportScoreOwnerXml(owner)));
  const target=inspectScoreDocument(h.state.snapshot().workspace.document).notes[0]!.id;
  const added=await h.state.operate('edit',{...h.input(),edits:[{type:'add-review-comment',text:'Check attack',target:[{kind:'note',noteId:target}]}]});
  const id=added.edit!.createdCommentIds![0]!;
  assert.deepEqual(added.edit?.selection, []);
  const open=await h.state.operate('publish',h.input());
  const resolved=await h.state.operate('edit',{...h.input(),edits:[{type:'update-review-comment',commentId:id,resolution:'resolved'}]});
  assert.equal(resolved.saveState,'saved');assert.equal(resolved.workspace.document.reviewCommentViews?.[0]?.resolution,'resolved');
  await h.state.operate('history',{...h.input(),direction:'undo'});
  assert.equal(h.state.snapshot().workspace.document.reviewCommentViews?.[0]?.resolution,'open');
  await h.state.operate('history',{...h.input(),direction:'redo'});
  const saved=await h.state.operate('publish',h.input());
  assert.notEqual(saved.draft.published!.id,open.draft.published!.id);
  assert.equal((await h.state.operate('publish',h.input())).draft.published!.id,saved.draft.published!.id);
  assert.equal((await readOwnerDraft(h.directory,h.session.id,saved.draft.id)).document.reviewComments?.[0]?.resolution,'resolved');
  const oldVersion=await readOwnerArtifact(h.directory,h.session.id,open.draft.published!.id);
  assert.equal(oldVersion.document.reviewComments?.[0]?.resolution,undefined);
  await h.state.close();
  for(const source of [{kind:'draft' as const,id:saved.draft.id},{kind:'artifact' as const,id:saved.draft.published!.id}]){
    const reopened=await createScoreWindowState({...h.options,source});
    try {const comment=reopened.snapshot().workspace.document.reviewCommentViews?.[0];
      assert.equal(comment?.id,id);assert.equal(comment?.text,'Check attack');assert.equal(comment?.markers[0]?.noteId,target);assert.equal(comment?.resolution,'resolved');
    }finally{await reopened.close();}
  }
});
test('a new piano draft has two staves and completed edits and history survive reopening', async t => {
  const h = await harness(t);
  assert.equal(h.state.snapshot().draft.title, '');
  assert.deepEqual(new Set(inspectScoreDocument(h.state.snapshot().workspace.document).notes.map(note => note.staff)), new Set([1, 2]));
  const next = await h.edit('C'); assert.equal(next.saveState, 'saved'); assert.equal(next.workspace.canUndo, true);
  assert.equal(inspectScoreDocument((await readScoreDraft(h.directory, h.session.id, next.draft.id)).document).notes[0]!.midiPitch, 60);
  await h.state.operate('history', { ...h.input(), direction: 'undo' });
  assert.equal(inspectScoreDocument(h.state.snapshot().workspace.document).notes[0]!.kind, 'rest');
  await h.state.operate('history', { ...h.input(), direction: 'redo' });
  const reopened = await createScoreWindowState({ ...h.options, source: { kind: 'draft', id: next.draft.id } }); t.after(() => reopened.close());
  assert.equal(inspectScoreDocument(reopened.snapshot().workspace.document).notes[0]!.midiPitch, 60);
});

test('creating a score saves ordered duplicate instruments in a separate draft and preserves them on reopen', async t => {
  const h = await harness(t);
  const previous = await h.edit('C');
  h.state.updateLanguage('en');
  const meter = { beats: 3, beatType: 8 };
  const created = await h.state.operate('create', { title: 'Trio', parts: ['clarinet-bb', 'horn-f', 'clarinet-bb'], measures: 2, meter });
  assert.notEqual(created.draft.id, previous.draft.id);
  assert.equal(created.draft.revision, 0);
  assert.equal(created.workspace.document.revision, 0);
  assert.equal(created.saveState, 'saved');
  assert.equal((await readScoreDraft(h.directory, h.session.id, previous.draft.id)).document.xml, previous.workspace.document.xml);

  await h.state.close();
  const reopened = await createScoreWindowState({ ...h.options, source: { kind: 'draft', id: created.draft.id } });
  t.after(() => reopened.close());
  const snapshot = reopened.snapshot();
  assert.equal(snapshot.draft.id, created.draft.id);
  assert.equal(snapshot.draft.title, 'Trio');
  assert.deepEqual(snapshot.workspace.document, created.workspace.document);
  const score = inspectScoreDocument(snapshot.workspace.document);
  assert.deepEqual(score.parts.map(part => [part.id, part.name]), [['P1', 'B♭ Clarinet'], ['P2', 'Horn in F'], ['P3', 'B♭ Clarinet']]);
  assert.deepEqual(score.parts.map(part => part.measures.map(measure => measure.meter)), [[meter, meter], [meter, meter], [meter, meter]]);
});

test('tablature guitar creation preserves its localized name, standard tuning and sounding MIDI input', async t => {
  const h = await harness(t);
  const created = await h.state.operate('create', { title: 'Etude', parts: ['guitar-tab'], measures: 2, meter: { beats: 4, beatType: 4 } });
  const index = indexScoreView(created.workspace.document);
  assert.deepEqual(index.view.parts.map(part => [part.id, part.name]), [['P1', '吉他六线谱']]);
  const staff = contextAt(index.measures[0]!, new Fraction(0), 1);
  assert.equal(staff.clef, 'TAB');
  assert.deepEqual(staff.tuning, [64, 59, 55, 50, 45, 40]);
  const edited = await h.state.operate('edit', { ...h.input(), edits: [{
    type: 'insert-event', position: { partId: 'P1', measureIndex: 0, offset: '0', voice: '1', staff: 1 },
    duration: { value: 'quarter', dots: 0 }, content: { kind: 'chord', notes: [{ kind: 'tab', string: 1, fret: 3 }] },
  }] });
  assert.deepEqual(inspectScoreDocument(edited.workspace.document).notes.find(note => note.kind === 'pitched')?.tab, { string: 1, fret: 3 });
  assert.deepEqual(performanceNotes(parseMidiPerformance(await h.state.exportMidi(h.input()))).map(note => note.pitch), [67]);
});

test('preset creation persists the explicit application language or the resolved system locale', async t => {
  const h = await harness(t);
  const input = { title: '', parts: ['piano'], measures: 1, meter: { beats: 4, beatType: 4 } };
  for (const [language, locale, expected] of [['en', 'zh-CN', 'Piano'], ['system', 'zh-CN', '钢琴'], ['system', undefined, 'Piano']] as const) {
    h.state.updateLanguage(language);
    const created = await h.state.operate('create', { ...input, ...(locale === undefined ? {} : { locale }) });
    const { document } = await readScoreDraft(h.directory, h.session.id, created.draft.id);
    assert.deepEqual(inspectScoreDocument(document).parts.map(part => part.name), [expected]);
  }
});

test('stricter create shapes reject ambiguous, empty and unknown inputs without replacing the draft', async t => {
  const h = await harness(t);
  await h.edit('C');
  const before = h.state.snapshot();
  const input = { title: 'New', measures: 1, meter: { beats: 4, beatType: 4 } };
  for (const invalid of [
    { kind: 'piano', parts: ['piano'] }, { kind: 'piano', locale: 'zh-CN' },
    { parts: ['piano'], locale: 'de' }, { parts: ['piano'], locale: 'system' },
    { parts: [] }, { parts: ['piano', 'not-an-instrument'] },
  ]) await assert.rejects(h.state.operate('create', { ...input, ...invalid }), /Choose a valid score operation/);
  assert.deepEqual(h.state.snapshot().draft, before.draft);
  assert.deepEqual(h.state.snapshot().workspace, before.workspace);
});

test('creation rejects a score above the XML element budget and preserves the active revision', async t => {
  const h = await harness(t);
  await h.edit('C');
  const before = h.state.snapshot();
  const input = { title: 'New', meter: { beats: 4, beatType: 4 } };
  await assert.rejects(h.state.operate('create', { ...input, parts: Array<string>(76).fill('piano'), measures: 1024 }), {
    name: 'ScoreError', code: 'invalid-musicxml', message: 'MusicXML exceeds the document structure limit.',
  });
  assert.equal(h.state.snapshot().draft.id, before.draft.id);
  assert.equal(h.state.snapshot().workspace.document.revision, before.workspace.document.revision);
  assert.deepEqual((await listScoreDrafts(h.directory, h.session.id)).map(draft => draft.id), [before.draft.id]);
  const created = await h.state.operate('create', { ...input, parts: ['piano'], measures: 1 });
  assert.notEqual(created.draft.id, before.draft.id);
  assert.equal(created.saveState, 'saved');
});

const newTrioRequest = { title: 'Trio', parts: ['clarinet-bb', 'horn-f', 'clarinet-bb'], measures: 2, meter: { beats: 3, beatType: 8 } };

async function reopenedDraft(options: Parameters<typeof createScoreWindowState>[0]) {
  const state = await createScoreWindowState(options);
  try { return state.snapshot().draft; }
  finally { await state.close(); }
}

function captureClip() {
  const { context, clip, clipData } = scoreClipFixture();
  clipData.notes = [{ pitch: 60, startTime: 0, duration: 1, velocity: 86 }];
  return captureWindowScoreClip(context, clip);
}

test('default opening restores the last viewed draft per Session without changing revision or edit order', async t => {
  const h = await harness(t);
  const first = h.state.snapshot().draft;
  const second = (await h.state.operate('create', newTrioRequest)).draft;
  const saved = await listScoreDrafts(h.directory, h.session.id);
  assert.deepEqual(saved.map(draft => draft.id), [second.id, first.id]);
  await h.state.operate('open', { draftId: first.id });
  await assert.rejects(h.state.operate('open', { draftId: 'missing' }));
  await h.state.close();

  const otherSession = await createSession(h.directory, { title: 'Other', projectKey: 'project', scope: { kind: 'selection', identity: 'set', label: 'Set' } });
  await reopenedDraft({ ...h.options, sessionId: otherSession.id });
  assert.deepEqual(await reopenedDraft(h.options), first);
  assert.deepEqual(await listScoreDrafts(h.directory, h.session.id), saved);

  await deleteScoreDraft(h.directory, h.session.id, first.id);
  assert.deepEqual(await reopenedDraft(h.options), second);
  await deleteScoreDraft(h.directory, h.session.id, second.id);
  assert.equal(await hasSessionScoreContent(h.directory, h.session.id), false);
});

test('an explicit artifact opens its exact working copy and a later save in another window preserves that choice', async t => {
  const h = await harness(t);
  const first = (await h.state.operate('publish', h.input())).draft;
  const second = (await h.state.operate('create', newTrioRequest)).draft;
  const target = await reopenedDraft({ ...h.options, source: { kind: 'artifact', id: first.published!.id } });
  assert.equal(target.id, first.id);
  const edited = await h.state.operate('edit', { ...h.input(), edits: [{ type: 'set-document-info', changes: { title: 'Revised' } }] });
  assert.equal(edited.draft.id, second.id);
  await h.state.close();
  assert.equal((await reopenedDraft(h.options)).id, first.id);
  assert.deepEqual(await reopenedDraft({ ...h.options, source: { kind: 'draft', id: second.id } }), edited.draft);
  assert.equal((await reopenedDraft(h.options)).id, first.id);
});

test('opening a specific Clip takes precedence over a newer draft and becomes the next default', async t => {
  const h = await harness(t);
  const blank = h.input().draftId;
  await h.state.close();
  const options = { ...h.options, initialClip: await captureClip() };
  const captured = await createScoreWindowState(options);
  const first = captured.snapshot().draft;
  assert.notEqual(first.id, blank);
  const second = (await captured.operate('create', newTrioRequest)).draft;
  await captured.close();
  assert.deepEqual(await reopenedDraft(h.options), second);
  assert.deepEqual(await reopenedDraft(options), first);
  assert.deepEqual(await reopenedDraft(h.options), first);
});

test('a failed Clip capture leaves the last successfully opened draft selected', async t => {
  const h = await harness(t);
  const previous = h.input().draftId;
  await h.state.close();
  const initialClip = await captureClip();
  const restore = interceptStoredWrites(t, { beforeWrite({ key }) {
    if (key.includes('/live/')) throw new Error('capture storage unavailable');
  } });
  try { await assert.rejects(createScoreWindowState({ ...h.options, initialClip }), /capture storage unavailable/); }
  finally { restore(); }
  assert.equal((await reopenedDraft(h.options)).id, previous);
});

test('a rejected create write leaves the previous score and history available for retry', async t => {
  const h = await harness(t);
  await h.edit('C'); await h.edit('D');
  await h.state.operate('history', { ...h.input(), direction: 'undo' });
  const before = h.state.snapshot();
  const draftPrefix = `${SCORE_DRAFT_ROOT}/${h.session.id}/drafts/`;
  const restore = interceptStoredWrites(t, { beforeWrite(write) {
    if (write.key.startsWith(draftPrefix)) throw new Error('new draft write rejected');
  } });
  try { await assert.rejects(h.state.operate('create', newTrioRequest), /new draft write rejected/); }
  finally { restore(); }
  const after = h.state.snapshot();
  assert.deepEqual(after.draft, before.draft);
  assert.deepEqual(after.workspace, before.workspace);
  assert.equal(after.saveState, 'saved');
  assert.deepEqual((await listScoreDrafts(h.directory, h.session.id)).map(draft => draft.id), [before.draft.id]);

  const retried = await h.state.operate('create', newTrioRequest);
  assert.equal(retried.saveState, 'saved');
  assert.notEqual(retried.draft.id, before.draft.id);
  assert.deepEqual(new Set((await listScoreDrafts(h.directory, h.session.id)).map(draft => draft.id)), new Set([before.draft.id, retried.draft.id]));
});

test('a lost create acknowledgement confirms the saved candidate even when its connection ends at commit', async t => {
  const h = await harness(t);
  const before = h.state.snapshot(), draftPrefix = `${SCORE_DRAFT_ROOT}/${h.session.id}/drafts/`;
  let connected = true, committedKey: string | undefined;
  const restore = interceptStoredWrites(t, { afterCommit(writes) {
    const candidate = writes.find(write => write.key.startsWith(draftPrefix));
    if (!candidate) return;
    committedKey = candidate.key;
    connected = false;
    throw new Error('lost draft acknowledgement');
  } });
  let created;
  try {
    created = await h.state.trustedOperate('create', newTrioRequest, () => { if (!connected) throw new Error('disconnected'); });
  } finally { restore(); }
  assert.equal(committedKey, `${draftPrefix}${created.draft.id}.jsonl`);
  assert.equal(created.saveState, 'saved');
  const reconnected = await h.state.trustedOperate('state', {}, () => {});
  assert.equal(reconnected.draft.id, created.draft.id);
  assert.equal((await readScoreDraft(h.directory, h.session.id, created.draft.id)).document.xml, created.workspace.document.xml);
  assert.deepEqual(new Set((await listScoreDrafts(h.directory, h.session.id)).map(draft => draft.id)), new Set([before.draft.id, created.draft.id]));
});

test('retrying create reuses its reservation when the first commit readback was unavailable', async t => {
  const h = await harness(t);
  const before = h.state.snapshot(), draftPrefix = `${SCORE_DRAFT_ROOT}/${h.session.id}/drafts/`;
  let committedKey: string | undefined, readbackFailed = false;
  const get = StatementSync.prototype.get;
  const lookup = t.mock.method(StatementSync.prototype, 'get', function(this: StatementSync, ...args: unknown[]) {
    if (!readbackFailed && committedKey && args[0] === committedKey && this.sourceSQL.startsWith('SELECT * FROM entries WHERE path=')) {
      readbackFailed = true;
      throw new Error('draft readback unavailable');
    }
    return Reflect.apply(get, this, args);
  });
  const restore = interceptStoredWrites(t, { afterCommit(writes) {
    const candidate = writes.find(write => write.key.startsWith(draftPrefix));
    if (!candidate) return;
    committedKey = candidate.key;
    throw new Error('lost draft acknowledgement');
  } });
  try { await assert.rejects(h.state.operate('create', newTrioRequest), StorageCommitOutcomeUnknownError); }
  finally { lookup.mock.restore(); restore(); }
  assert.equal(readbackFailed, true);
  assert.deepEqual(h.state.snapshot().workspace, before.workspace);
  assert.deepEqual(h.state.snapshot().draft, before.draft);

  const retried = await h.state.operate('create', newTrioRequest);
  assert.equal(committedKey, `${draftPrefix}${retried.draft.id}.jsonl`);
  assert.equal(retried.saveState, 'saved');
  assert.deepEqual(new Set((await listScoreDrafts(h.directory, h.session.id)).map(draft => draft.id)), new Set([before.draft.id, retried.draft.id]));
});

test('authorization loss during create storage preparation leaves the existing draft active', async t => {
  const h = await harness(t);
  const before = h.state.snapshot(), draftPrefix = `${SCORE_DRAFT_ROOT}/${h.session.id}/drafts/`;
  let connected = true;
  const check = () => { if (!connected) throw new Error('disconnected'); };
  const hook = interceptStoredMutationSetup(t, key => key.startsWith(draftPrefix), () => { connected = false; });
  try { await assert.rejects(h.state.trustedOperate('create', newTrioRequest, check), /disconnected/); }
  finally { hook.restore(); }
  assert.ok(hook.fired());
  assert.deepEqual(h.state.snapshot().draft, before.draft);
  assert.deepEqual(h.state.snapshot().workspace, before.workspace);
  assert.deepEqual((await listScoreDrafts(h.directory, h.session.id)).map(draft => draft.id), [before.draft.id]);

  connected = true;
  const created = await h.state.trustedOperate('create', newTrioRequest, check);
  assert.equal(created.saveState, 'saved');
  assert.deepEqual(new Set((await listScoreDrafts(h.directory, h.session.id)).map(draft => draft.id)), new Set([before.draft.id, created.draft.id]));
});

test('score import accepts host-realm byte views and preserves their exact original bytes', async t => {
  const h = await harness(t), bytes = Buffer.from(h.state.snapshot().workspace.document.xml);
  const hostBytes = runInNewContext('Uint8Array.from(bytes)', { bytes: [...bytes] }) as Uint8Array;
  const imported = await h.state.importFile('Host.musicxml', hostBytes);
  assert.deepEqual((await readScoreOriginal(h.directory, h.session.id, imported.draft.id))!.bytes, bytes);
  assert.deepEqual(inspectScoreDocument(imported.workspace.document).parts.map(part => part.name), ['钢琴']);
});

test('MIDI import owns the supplied bytes and saves source events without exposing them to the browser', async t => {
  const h = await harness(t);
  const bytes = Buffer.from(writeStandardMidi({ midiFile: { version: 1, ticksPerQuarterNote: 960, globalEvents: [] }, tracks: [{ name: 'Phrase', channel: 1, notes: [{ pitch: 60, startTime: 0.1, duration: 0.9, velocity: 76 }] }], durationBeats: 4 }));
  const original = Buffer.from(bytes), pending = h.state.importFile('Phrase.mid', bytes); bytes.fill(0);
  const imported = await pending;
  assert.equal('midi' in imported.workspace.document, false);
  assert.deepEqual((await readScoreOriginal(h.directory, h.session.id, imported.draft.id))!.bytes, original);
  const sourceId = inspectScoreDocument(imported.workspace.document).notes.find(note => note.kind === 'pitched')!.id;
  await h.state.operate('edit', { ...h.input(), edits: [{ type: 'set-pitch', noteId: sourceId, pitch: { step: 'D', octave: 4 } }] });
  const saved = await readScoreDraft(h.directory, h.session.id, imported.draft.id);
  const group = saved.document.groups[0]!; assert.equal(group.kind, 'midi'); if (group.kind !== 'midi') throw new Error('expected MIDI');
  assert.deepEqual(performanceNotes(group.performance).map(note => [note.pitch, note.startTick, note.endTick, note.velocity]), [[62, 96, 960, 76]]);
  const beforeExport = h.state.snapshot();
  const exported = parseMidiPerformance(await h.state.exportMidi(h.input()));
  assert.deepEqual(performanceNotes(exported), performanceNotes(group.performance));
  assert.deepEqual(h.state.snapshot(), beforeExport);
  for (const input of [{ ...h.input(), draftId: 'other' }, { ...h.input(), expectedRevision: 0 }, { ...h.input(), xml: '<score/>' }]) {
    await assert.rejects(h.state.exportMidi(input));
  }
});

for (const [name, expected] of [
  ['a'.repeat(140) + '.XML', 'a'.repeat(140) + '.XML'],
  [('e\u0301🎼').repeat(50) + '.MusicXML', ('e\u0301🎼').repeat(50) + '.MusicXML'],
  ['a'.repeat(248) + '🎼tail.XML', 'a'.repeat(248) + '🎼t.XML'],
  ['a'.repeat(250) + '🎼.XML', 'a'.repeat(250) + '.XML'],
  ['folder\\segment:score.XML', 'folder_segment_score.XML'],
  ['score\u0085\u200e.XML', 'score__.XML'],
]) test(`original export preserves safe names and bounds unsafe names: ${JSON.stringify(name)}`, async t => {
  const h = await harness(t), bytes = Buffer.from(h.state.snapshot().workspace.document.xml);
  const imported = await h.state.importFile(name!, bytes);
  const retained = await readScoreOriginal(h.directory, h.session.id, imported.draft.id);
  assert.equal(retained!.metadata.name, name);
  const exported = await h.state.exportOriginal(imported.draft.id);
  assert.equal(exported.name, expected);
  assert.ok(exported.name.length <= 255);
  assert.equal(exported.format, 'musicxml');
  assert.deepEqual(exported.bytes, bytes);
});

test('MIDI recovery export uses unsaved in-memory notes without retrying storage or changing history', async t => {
  const h = await harness(t), draftId = h.input().draftId;
  let attempts = 0;
  const restore = interceptStoredWrites(t, { beforeWrite(write) {
    if (write.key.endsWith(`${draftId}.jsonl`)) { attempts++; throw new Error('disk failure'); }
  } });
  try {
    await assert.rejects(h.edit('C'), /disk failure/);
    const before = h.state.snapshot(), writes = attempts;
    const notes = performanceNotes(parseMidiPerformance(await h.state.exportMidi(h.input())));
    assert.deepEqual(notes.map(note => note.pitch), [60]);
    assert.equal(attempts, writes); assert.deepEqual(h.state.snapshot(), before);
    assert.equal((await readScoreDraft(h.directory, h.session.id, draftId)).document.revision, 0);
  } finally { restore(); }
});

test('MIDI export waiting on an admitted edit cancels independently and later exports use the saved revision', async t => {
  const h = await harness(t), held = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const lock = withStorageTransaction(h.directory, async () => { held.resolve(); await release.promise; });
  await held.promise;
  const edit = h.edit('C');
  const controller = new AbortController();
  const cancelled = assert.rejects(h.state.exportMidi(h.input(), controller.signal), { name: 'AbortError' });
  controller.abort();
  try { await cancelled; } finally { release.resolve(); await lock; }
  await edit;
  assert.equal(performanceNotes(parseMidiPerformance(await h.state.exportMidi(h.input())))[0]!.pitch, 60);
  await h.state.close(); await assert.rejects(h.state.exportMidi(h.input()));
});

test('edit replies return exact selected identities without moving selection in background snapshots', async t => {
  const h = await harness(t);
  const initial = await h.edit('C');
  const noteId = inspectScoreDocument(initial.workspace.document).notes.find(note => note.kind === 'pitched')!.id;
  const result = await h.state.operate('edit', { ...h.input(), edits: [{ type: 'add-chord-note', noteId, input: { kind: 'pitched', pitch: { step: 'E', octave: 4 } } }] });
  const added = inspectScoreDocument(result.workspace.document).notes.find(note => note.kind === 'pitched' && note.id !== noteId)!;
  assert.deepEqual(result.edit?.selection, [added.id]);
  assert.equal('edit' in h.state.snapshot(), false);
  assert.equal('edit' in await h.state.operate('state', {}), false);
  assert.equal('midi' in result.workspace.document, false);
});

test('publishing and favoriting exact draft revisions preserve immutable versions and expose only view metadata', async t => {
  const h = await harness(t);
  await h.edit('C');
  const first = await h.state.operate('publish', h.input()), published = first.draft.published!;
  assert.equal(published.version.number, 1); assert.equal(published.documentRevision, 1);
  assert.deepEqual(Object.keys(published).sort(), ['documentRevision', 'id', 'version']);
  assert.equal('pendingPublication' in first.draft, false); assert.equal('lastPublished' in first.draft, false);
  assert.equal((await h.state.operate('publish', h.input())).draft.published!.id, published.id);
  await h.edit('D');
  assert.equal(inspectScoreDocument((await readScoreArtifact(h.directory, h.session.id, published.id)).document).notes[0]!.midiPitch, 60);
  const favorited = await h.state.operate('favorite', h.input());
  assert.equal(favorited.draft.published!.version.number, 2); assert.equal(favorited.draft.published!.version.derivedFromId, published.id);
  const item = await inspectLibraryMaterial(h.directory, favorited.favoriteId!, new AbortController().signal);
  assert.equal(item.entry.kind, 'score'); assert.ok('score' in item);
  assert.ok(item.score.document.version !== 3);
  assert.equal(inspectScoreDocument(item.score.document).notes[0]!.midiPitch, 62);
  assert.equal((await h.state.operate('favorite', h.input())).favoriteId, favorited.favoriteId);
  assert.equal((await listScoreArtifacts(h.directory, h.session.id)).artifacts.length, 2);
});

test('opening an immutable score preserves an edited draft and reuses only an unchanged working copy', async t => {
  const h = await harness(t); await h.edit('C');
  const first = await h.state.operate('publish', h.input()), artifactId = first.draft.published!.id, editedDraftId = first.draft.id;
  await h.edit('D');
  const opened = await h.state.operate('open_artifact', { artifactId });
  assert.notEqual(opened.draft.id, editedDraftId); assert.equal(inspectScoreDocument(opened.workspace.document).notes[0]!.midiPitch, 60);
  assert.equal((await h.state.operate('open_artifact', { artifactId })).draft.id, opened.draft.id);
  assert.equal(inspectScoreDocument((await readScoreDraft(h.directory, h.session.id, editedDraftId)).document).notes[0]!.midiPitch, 62);
  await h.state.operate('open', { draftId: editedDraftId });
  const resumed = await h.state.operate('publish', h.input());
  assert.equal(resumed.draft.published!.version.number, 2); assert.equal(resumed.draft.published!.version.groupId, artifactId);
  await assert.rejects(h.state.operate('publish', { ...h.input(), expectedRevision: 0 }));
  assert.equal((await listScoreArtifacts(h.directory, h.session.id)).artifacts.length, 2);
});

test('an unknown version publication reconciles before later autosave without republishing the new edit', async t => {
  const h = await harness(t); await h.edit('C');
  let publishing = false, failed = false;
  const restore = interceptStoredWrites(t, {
    beforeWrite(write) { if (write.key.includes('live-smith-score-artifacts/') && write.key.includes('/versions/')) publishing = true; },
    afterCommit() { if (publishing && !failed) { failed = true; throw new Error('lost publication acknowledgement'); } },
  });
  try { await assert.rejects(h.state.operate('publish', h.input()), StorageCommitOutcomeUnknownError); }
  finally { restore(); }
  assert.equal(failed, true);
  await h.edit('D');
  const artifacts = (await listScoreArtifacts(h.directory, h.session.id)).artifacts;
  assert.equal(artifacts.length, 1);
  assert.equal(inspectScoreDocument((await readScoreArtifact(h.directory, h.session.id, artifacts[0]!.id)).document).notes[0]!.midiPitch, 60);
  const stored = await readScoreDraft(h.directory, h.session.id, h.input().draftId);
  assert.equal(stored.summary.pendingPublication, undefined); assert.equal(stored.summary.lastPublished!.id, artifacts[0]!.id);
  assert.equal(inspectScoreDocument(stored.document).notes[0]!.midiPitch, 62);
});

test('autosave discovers a peer publication reservation and preserves the original compare-and-swap revision', async t => {
  const h = await harness(t); await h.edit('C');
  const peer = await createScoreWindowState(h.options); t.after(() => peer.close());
  const initial = peer.snapshot();
  await peer.operate('edit', { draftId: initial.draft.id, expectedRevision: initial.draft.revision,
    edits: [{ type: 'set-pitch', noteId: h.firstId(), pitch: { step: 'G', octave: 4 } }] });
  let publishing = false, failed = false;
  const restore = interceptStoredWrites(t, {
    beforeWrite(write) { if (write.key.includes('live-smith-score-artifacts/') && write.key.includes('/versions/')) publishing = true; },
    afterCommit() { if (publishing && !failed) { failed = true; throw new Error('lost publication acknowledgement'); } },
  });
  try { await assert.rejects(publishScoreDraftVersion(h.directory, h.session.id, initial.draft.id, { expectedRevision: 2, label: 'Peer' }), StorageCommitOutcomeUnknownError); }
  finally { restore(); }
  await assert.rejects(h.edit('D'), /revision changed/);
  assert.equal(h.state.snapshot().saveState, 'unsaved');
  assert.equal(inspectScoreDocument(h.state.snapshot().workspace.document).notes[0]!.midiPitch, 62);
  assert.equal(inspectScoreDocument((await readScoreDraft(h.directory, h.session.id, initial.draft.id)).document).notes[0]!.midiPitch, 67);
});

test('failed save keeps the edit and its undo history in memory until an exact retry succeeds', async t => {
  const h = await harness(t), id = h.input().draftId;
  const restore = interceptStoredWrites(t, { beforeWrite(write) { if (write.key.endsWith(`${id}.jsonl`)) throw new Error('disk failure'); } });
  try { await assert.rejects(h.edit('C'), /disk failure/); }
  finally { restore(); }
  assert.equal(h.state.snapshot().saveState, 'unsaved'); assert.equal(h.state.snapshot().workspace.canUndo, true);
  assert.equal(inspectScoreDocument(h.state.snapshot().workspace.document).notes[0]!.midiPitch, 60);
  assert.equal((await readScoreDraft(h.directory, h.session.id, id)).summary.revision, 0);
  const retry = await h.state.operate('save', h.input()); assert.equal(retry.saveState, 'saved');
  assert.equal((await readScoreDraft(h.directory, h.session.id, id)).summary.revision, 1);
});

test('an unknown import publication can accept another edit and reconcile under the same reserved draft ID', async t => {
  const h = await harness(t); let target = '', writing = false, failed = false;
  const previous = h.input().draftId;
  const restore = interceptStoredWrites(t, {
    beforeWrite(write) { if (!failed && write.key.includes('/drafts/') && !write.key.endsWith(`${previous}.jsonl`)) { writing = true; target = write.key; } },
    afterCommit() { if (writing && !failed) { writing = false; failed = true; throw new Error('lost acknowledgement'); } },
  });
  // The controller switches to the imported document before publishing it.
  const bytes = Buffer.from(writeStandardMidi({ midiFile: { version: 1, ticksPerQuarterNote: 960, globalEvents: [] }, tracks: [{ name: 'Import', channel: 1, notes: [{ pitch: 60, startTime: 0, duration: 1, velocity: 80 }] }], durationBeats: 4 }));
  try { await h.state.importFile('Import.mid', bytes); }
  catch (error) { assert.ok(error instanceof StorageCommitOutcomeUnknownError); }
  finally { restore(); }
  if (!failed) assert.fail('Expected the stored publication fault to be exercised');
  const id = h.input().draftId; assert.notEqual(id, previous); assert.ok(target.endsWith(`${id}.jsonl`));
  await h.edit('D');
  assert.equal(h.state.snapshot().draft.id, id); assert.equal(h.state.snapshot().saveState, 'saved');
  assert.equal((await listScoreDrafts(h.directory, h.session.id)).length, 2);
  assert.equal(inspectScoreDocument((await readScoreDraft(h.directory, h.session.id, id)).document).notes.find(note => note.kind === 'pitched')!.midiPitch, 62);
  await h.state.close();
  assert.equal((await reopenedDraft(h.options)).id, id);
});

test('queued stale edits fail without changing the accepted score and closed windows reject further work', async t => {
  const h = await harness(t);
  const results = await Promise.allSettled([h.edit('C', 0), h.edit('D', 0)]);
  assert.equal(results[0]!.status, 'fulfilled'); assert.equal(results[1]!.status, 'rejected');
  assert.equal(inspectScoreDocument(h.state.snapshot().workspace.document).notes[0]!.midiPitch, 60);
  await h.state.close(); await assert.rejects(h.edit('D'), /closed/i);
});

test('another edit reconciles an unacknowledged saved revision before publishing the newer revision', async t => {
  const h = await harness(t); let committing = false, failed = false;
  const restore = interceptStoredWrites(t, {
    beforeWrite(write) { if (!failed && write.key.endsWith(`${h.input().draftId}.jsonl`)) committing = true; },
    afterCommit() { if (committing && !failed) { committing = false; failed = true; throw new Error('lost acknowledgement'); } },
  });
  try { await assert.rejects(h.edit('C'), StorageCommitOutcomeUnknownError); }
  finally { restore(); }
  assert.equal((await readScoreDraft(h.directory, h.session.id, h.input().draftId)).summary.revision, 1);
  assert.equal(h.state.snapshot().saveState, 'unsaved');
  await h.edit('D');
  assert.equal(h.state.snapshot().saveState, 'saved');
  const saved = await readScoreDraft(h.directory, h.session.id, h.input().draftId);
  assert.equal(saved.document.revision, 2); assert.equal(inspectScoreDocument(saved.document).notes[0]!.midiPitch, 62);
});

test('failed close retains an editable owner and exact save recovery remains available', async t => {
  const h = await harness(t);
  const restore = interceptStoredWrites(t, { beforeWrite(write) { if (write.key.endsWith(`${h.input().draftId}.jsonl`)) throw new Error('disk failure'); } });
  try { await assert.rejects(h.edit('C'), /disk failure/); await assert.rejects(h.state.close(), /disk failure/); }
  finally { restore(); }
  assert.equal(h.state.snapshot().saveState, 'unsaved');
  await h.state.operate('save', h.input());
  assert.equal(h.state.snapshot().saveState, 'saved'); await h.state.close();
});

test('close drains an already admitted save and later archive prevents publication', async t => {
  const h = await harness(t), key = `${SCORE_DRAFT_ROOT}/${h.session.id}/drafts/${h.input().draftId}.jsonl`;
  let closing: Promise<void> | undefined;
  const hook = interceptStoredMutationSetup(t, value => value === key, () => { closing = h.state.close(); });
  try { await h.edit('C'); await closing; }
  finally { hook.restore(); }
  assert.equal(inspectScoreDocument((await readScoreDraft(h.directory, h.session.id, h.input().draftId)).document).notes[0]!.midiPitch, 60);
  const second = await createScoreWindowState(h.options); t.after(() => second.close().catch(() => {}));
  await setSessionArchived(h.directory, h.session.id, true);
  await assert.rejects(second.operate('create', { title: 'Denied', parts: ['piano'], measures: 4, meter: { beats: 4, beatType: 4 } }), /Session/);
  assert.equal((await listScoreDrafts(h.directory, h.session.id)).length, 1);
});


for (const outcome of ['success', 'unknown', 'rejected'] as const) test(`Library notifications follow a score favorite storage outcome: ${outcome}`, async t => {
  const h = await harness(t); await h.edit('C'); await h.state.operate('publish', h.input());
  const observed: Array<Promise<string[]>> = [];
  const unsubscribe = subscribeMaterialLibraryInvalidations(h.directory, () => {
    observed.push(listLibraryMaterials(h.directory, { offset: 0, signal: new AbortController().signal }).then(page => page.entries.map(entry => entry.id)));
  });
  t.after(unsubscribe);
  let attempted = false;
  const restore = interceptStoredWrites(t, {
    beforeWrite(write) {
      if (!write.key.startsWith(MATERIAL_LIBRARY_ROOT + '/')) return;
      assert.equal(observed.length, 0, 'Library reads cannot start before the storage outcome');
      attempted = true;
      if (outcome === 'rejected') throw new Error('Library write rejected');
    },
    afterCommit(writes) {
      if (outcome === 'unknown' && writes.some(write => write.key.startsWith(MATERIAL_LIBRARY_ROOT + '/') && write.key.endsWith('/item.json'))) throw new Error('Library receipt lost');
    },
  });
  let favoriteId: string | undefined;
  try {
    if (outcome === 'success') favoriteId = (await h.state.operate('favorite', h.input())).favoriteId;
    else await assert.rejects(h.state.operate('favorite', h.input()), outcome === 'unknown' ? StorageCommitOutcomeUnknownError : /Library write rejected/);
  } finally { restore(); }
  assert.equal(attempted, true);
  const committed = await listLibraryMaterials(h.directory, { offset: 0, signal: new AbortController().signal });
  assert.equal(observed.length, outcome === 'rejected' ? 0 : 1);
  assert.equal(committed.total, outcome === 'rejected' ? 0 : 1);
  if (outcome !== 'rejected') assert.deepEqual(await observed[0], [favoriteId ?? committed.entries[0]!.id]);
});

test('annotation command feedback forwards one persistent selection while background state remains selection-free', async t=>{
  const h=await harness(t),result=await h.state.operate('edit',{...h.input(),edits:[{type:'insert-annotation',annotation:{kind:'words',position:{partId:'P1',measureIndex:0,offset:'1/3',staff:1,voice:null},placement:'above',text:'dolce'}}]});
  const annotation=inspectScoreDocument(result.workspace.document).annotations.find(value=>value.kind==='words')!;
  assert.deepEqual(result.edit,{selection:[],annotationSelection:annotation.id});assert.equal('edit' in h.state.snapshot(),false);
  const saved=await readScoreDraft(h.directory,h.session.id,result.draft.id);assert.equal(inspectScoreDocument(saved.document).annotations[0]!.id,annotation.id);
});

for(const position of [{measureIndex:1,offset:'0'},{sharedAt:'4'}])test(`clipboard operations bind revision, preserve history and save one paste at ${'sharedAt' in position?'shared':'measure'} time`, async t => {
  const h = await harness(t); await h.edit('C');
  const noteId = h.firstId(), fixed = h.input();
  const prepared = await h.state.trustedOperate('clipboard_prepare', { ...fixed, noteIds: [noteId], anchorNoteId: noteId });
  assert.ok(prepared.clipboard && 'text' in prepared.clipboard);
  const text = (prepared.clipboard as { text: string }).text;
  const target = { partId: 'P1', ...position, voice: '1', staff: 1 };
  await assert.rejects(h.state.trustedOperate('clipboard_inspect',{...fixed,text,target:{...target,sharedAt:'4',measureIndex:1,offset:'0'}}),/valid score operation/i);
  const inspected = await h.state.trustedOperate('clipboard_inspect', { ...fixed, text, target });
  assert.ok(inspected.clipboard && 'anchorLane' in inspected.clipboard);
  const result = await h.state.trustedOperate('clipboard_paste', { ...fixed, text, target });
  assert.equal(result.saveState, 'saved'); assert.equal(result.edit!.selection!.length, 1);
  assert.equal(inspectScoreDocument(result.workspace.document).notes.filter(note => note.kind === 'pitched').length, 2);
  await assert.rejects(h.state.trustedOperate('clipboard_cut', { ...fixed, noteIds: [noteId], anchorNoteId: noteId }), /revision changed/i);
  await h.state.trustedOperate('history', { ...h.input(), direction: 'undo' });
  assert.equal(inspectScoreDocument(h.state.snapshot().workspace.document).notes.filter(note => note.kind === 'pitched').length, 1);
});

test('clipboard intent checks connection at execution and drains accepted saves', async t => {
  const h = await harness(t); await h.edit('C');
  const noteId = h.firstId(), input = h.input();
  const selected = { ...input, noteIds: [noteId], anchorNoteId: noteId };
  const ready = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const held = withStorageTransaction(h.directory, async () => { ready.resolve(); await release.promise; }); await ready.promise;
  const earlier = h.state.operate('state', {});
  let connected = true;
  const pending = h.state.clipboardOperate('clipboard_cut', selected, () => { if (!connected) throw new Error('disconnected'); });
  connected = false; release.resolve(); await held; await earlier;
  await assert.rejects(pending, /disconnected/);
  assert.equal(h.state.snapshot().workspace.document.revision, input.expectedRevision);
  connected = true;
  const restore = interceptStoredWrites(t, { beforeWrite(write) { if (write.key.endsWith(`${input.draftId}.jsonl`)) connected = false; } });
  try {
    const cut = await h.state.clipboardOperate('clipboard_cut', selected, () => { if (!connected) throw new Error('disconnected'); });
    assert.equal(cut.saveState, 'saved'); assert.equal(connected, false);
    assert.equal(inspectScoreDocument((await readScoreDraft(h.directory, h.session.id, input.draftId)).document).notes.filter(note => note.kind === 'pitched').length, 0);
  } finally { restore(); }
});

test('closing during editor preparation preserves the published draft and its complete redo history', async t => {
  let check = () => {};
  const h = await harness(t, { assertCurrent() { check(); } });
  await h.edit('C'); await h.state.operate('history', { ...h.input(), direction: 'undo' });
  const before = h.state.snapshot();
  let checks = 0, closing: Promise<void> | undefined;
  check = () => { if (++checks === 2) queueMicrotask(() => { closing = h.state.close(); }); };
  await assert.rejects(h.edit('D'), /abort/i);
  assert.ok(closing); await closing;
  const after = h.state.snapshot();
  assert.deepEqual(after.workspace, before.workspace); assert.deepEqual(after.draft, before.draft); assert.equal(after.saveState, 'saved');
  assert.deepEqual((await readScoreDraft(h.directory, h.session.id, before.draft.id)).document.xml, before.workspace.document.xml);
});

test('connection loss during preparation rejects an offline edit while Live revocation keeps editing available', async t => {
  const h = await harness(t), before = h.state.snapshot();
  let connected = true, queued = false;
  await assert.rejects(h.state.trustedOperate('edit', { ...h.input(), edits: [{ type: 'set-pitch', noteId: h.firstId(), pitch: { step: 'D', octave: 4 } }] }, () => {
    if (!connected) throw new Error('disconnected');
    if (!queued) { queued = true; queueMicrotask(() => { connected = false; }); }
  }), /disconnected/);
  assert.deepEqual(h.state.snapshot().workspace, before.workspace);
  queued = false;
  const edited = await h.state.trustedOperate('edit', { ...h.input(), edits: [{ type: 'set-pitch', noteId: h.firstId(), pitch: { step: 'D', octave: 4 } }] }, () => {
    if (!queued) { queued = true; queueMicrotask(() => h.state.revokeLive()); }
  });
  assert.equal(edited.workspace.document.revision, 1); assert.equal(edited.saveState, 'saved');
});

test('replacement failure before readiness leaves the active draft and its history usable', async t => {
  const h = await harness(t); await h.edit('C');
  const before = h.state.snapshot();
  await assert.rejects(h.state.importFile('broken.musicxml', Buffer.from('<score-partwise><part-list/></score-partwise>')));
  assert.deepEqual(h.state.snapshot().workspace, before.workspace); assert.deepEqual(h.state.snapshot().draft, before.draft);
  await h.state.operate('history', { ...h.input(), direction: 'undo' });
  assert.equal(h.state.snapshot().workspace.canRedo, true);
});


test('initialization cancellation before editor readiness keeps the existing saved draft available', async t => {
  const h = await harness(t), before = h.state.snapshot(), controller = new AbortController();
  const opening = createScoreWindowState({ ...h.options, assertCurrent() {
    queueMicrotask(() => controller.abort(new Error('startup cancelled')));
  } }, controller.signal);
  await assert.rejects(opening, /startup cancelled/);
  assert.deepEqual(h.state.snapshot(), before);
  const drafts = await listScoreDrafts(h.directory, h.session.id);
  assert.deepEqual(drafts.map(draft => draft.id), [before.draft.id]);
  assert.equal((await readScoreDraft(h.directory, h.session.id, before.draft.id)).document.revision, before.workspace.document.revision);
  assert.equal((await h.edit('C')).saveState, 'saved');
});

test('relisting and reopening a project reads its bounded header and the complete original file manifest', async t => {
  const h = await harness(t), name = '谱'.repeat(290) + '.musicxml';
  const xml = Buffer.from('<score-partwise><part-list><score-part id="P1"><part-name>Part</part-name></score-part></part-list><part id="P1"><measure number="1"><note><rest/><duration>1</duration></note></measure></part></score-partwise>');
  const imported = await h.state.importFile(name, xml), draftId = imported.draft.id;
  for (let index = 0; index < 9; index++) await h.state.importFile(name, xml, { draftId, expectedRevision: index });
  const current = h.state.snapshot();
  assert.ok(Buffer.byteLength(JSON.stringify(current.draft.originals)) > 8192);
  const listed = (await listScoreDrafts(h.directory, h.session.id)).find(row => row.id === draftId)!;
  assert.ok(Buffer.byteLength(JSON.stringify(listed)) < 8192);
  assert.equal(listed.originalManifest!.count, 10);
  const reopened = await createScoreWindowState({ ...h.options, source: { kind: 'draft', id: draftId } }); t.after(() => reopened.close());
  assert.deepEqual(reopened.snapshot().draft.originals, current.draft.originals);
  for (const file of current.draft.originals!) assert.deepEqual((await reopened.exportOriginal(draftId, undefined, file.id)).bytes, xml);
});

test('MusicXML export projects a saved layout at its exact draft revision',async t=>{
  const h=await harness(t);
  const referencePartId=inspectScoreDocument(h.state.snapshot().workspace.document).parts[0]!.id;
  await h.state.operate('edit',{...h.input(),edits:[{type:'add-part',partId:'cello',name:'Cello',presetId: 'bass-staff',referencePartId, referenceStaff: 1 }]});
  const old=h.input(), layout={id:'cello-score',name:'Cello',partIds:['cello']};
  await h.state.operate('edit',{...old,edits:[{type:'set-layout',layout}]});
  const file=await h.state.exportFile({...h.input(),layoutId:layout.id},'musicxml');
  assert.deepEqual(inspectScoreDocument({xml:Buffer.from(file).toString()}).parts.map(p=>p.id),['cello']);
  await assert.rejects(h.state.exportFile({...old,layoutId:layout.id},'musicxml'));
  await assert.rejects(h.state.exportFile({...h.input(),layoutId:'missing'},'musicxml'));
  const empty = parseMidiPerformance(await h.state.exportMidi({...h.input(),layoutId:layout.id}));
  const full = parseMidiPerformance(await h.state.exportMidi(h.input()));
  const length = (midi: typeof full) => Math.max(...midi.tracks.map(track => track.events.at(-1)!.tick)) / midi.ticksPerQuarterNote;
  assert.deepEqual(performanceNotes(empty),[]);
  assert.equal(length(empty),length(full));
});

test('a saved part hide reopens with a recoverable word, portable part files and exact imported bytes',async t=>{
  const h=await harness(t);
  const original=Buffer.from('<score-partwise><part-list><score-part id="P"><part-name>Desk</part-name></score-part></part-list><part id="P"><measure number="1"><direction><direction-type><words id="cue">Quietly</words></direction-type></direction><note><rest/><duration>4</duration></note></measure></part></score-partwise>');
  const opened=await h.state.importFile('Piece.musicxml',original);
  const layout={id:'desk',name:'First desk',hiddenWords:[{annotationId:'cue'}]};
  await h.state.operate('edit',{...h.input(),edits:[{type:'set-layout',layout}]});
  await h.state.close();
  const state=await createScoreWindowState({...h.options,source:{kind:'draft',id:opened.draft.id}});t.after(()=>state.close());
  const input={draftId:opened.draft.id,expectedRevision:1};
  const read=await state.operate('source_view',{...input,layoutId:layout.id});
  assert.deepEqual(read.workspace.document.layoutWords!.hidden.map(word=>[word.text,word.displayIds]),[['Quietly',['cue']]]);
  assert.deepEqual((await state.exportOriginal(opened.draft.id)).bytes,original);
  for (const format of ['musicxml','mxl'] as const) {
    const full=importPortableScore(importScoreFile(await state.exportFile(input,format),'full.'+format));
    assert.deepEqual(full.layouts,[layout]);
    const scoped=importPortableScore(importScoreFile(await state.exportFile({...input,layoutId:layout.id},format),'desk.'+format));
    assert.deepEqual(scoped.layouts,[{id:'desk',name:'First desk'}]);
    assert.ok(scoped.version!==3);
    const word=inspectScoreDocument(scoped).annotations.find(a=>a.id==='cue')!;
    assert.ok(word.kind==='words'); assert.equal(word.text,'');
  }
});
