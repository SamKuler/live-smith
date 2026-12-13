import { saveLibraryPassage, readLibraryPassage } from '../../src/storage/material-library.js';
import { parseScoreClipboard } from '../../src/score/clipboard-validation.js';
import { linkedStaffScore } from '../score/support/layout-selection.js';
import { midiGroup } from '../score/support/performance.js';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execPath } from 'node:process';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createSessionLifecycle } from '../../src/app/session/session-lifecycle.js';
import { sessionSummaries } from '../../src/app/context/session-context.js';
import { createHostAbortController } from '../../src/runtime/host.js';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { appendScoreSource, scoreLayoutView } from '../../src/score/project.js';
import { readScoreArtifact, saveScoreArtifact } from '../../src/storage/score-artifacts.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { importMidiScore } from '../../src/score/midi.js';
import type { ScoreDocument } from '../../src/score/types.js';
import { StorageCommitOutcomeUnknownError } from '../../src/storage/persistence.js';
import { MEDIA_DIRECTORY_NAME } from '../../src/storage/media-files.js';
import { readSessionStorageUsage } from '../../src/storage/session-usage.js';
import { createSession, deleteSession, setSessionArchived } from '../../src/storage/sessions.js';
import { listStoredEntries, readStoredBytes, writeStoredBytes, withStorageDatabase } from '../../src/storage/sqlite.js';
import {
  createScoreDraft, deleteScoreDraft, listScoreDrafts, readScoreDraft, readScoreOriginal,
  rememberScoreDraftView, resumeScoreDraft, saveScoreDraft, SCORE_DRAFT_ROOT,
} from '../../src/storage/score-drafts.js';
import { midiBytes, noteTrack } from '../attachments/support/midi-test-helpers.js';
import { interceptStoredMutationSetup, interceptStoredWrites } from './support/sqlite-fault-test-helpers.js';

async function setup(t: test.TestContext) {
  const directory = await fs.mkdtemp(join(tmpdir(), 'live-smith-score-drafts-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const newSession = () => createSession(directory, {
    title: '', projectKey: 'set', scope: { kind: 'track', identity: '10', label: 'Keys' },
  }, { transient: true });
  return { directory, session: await newSession(), newSession };
}
const emptyScore = () => createScoreDocument({ title: 'Sketch', parts: [{ id: 'P1', name: 'Keys', presetId: 'treble-staff' }], measures: 1, meter: { beats: 4, beatType: 4 } });
const draftKey = (sessionId: string, id = 'draft-1') => `${SCORE_DRAFT_ROOT}/${sessionId}/drafts/${id}.jsonl`;
const originalKey = (sessionId: string, id = 'draft-1') => `${SCORE_DRAFT_ROOT}/${sessionId}/originals/${id}.bin`;

test('repeated project reads revalidate changed content and summary at the same draft revision', async t => {
  const h = await setup(t), leaf = emptyScore(), project = appendScoreSource(leaf, leaf);
  const id = 'draft-1', key = draftKey(h.session.id, id);
  const summary = await createScoreDraft(h.directory, h.session.id, { id, document: project });
  const read = () => readScoreDraft(h.directory, h.session.id, id);
  assert.deepEqual((await read()).document, project);
  const write = (header: typeof summary, body: typeof project) => writeStoredBytes(h.directory, key,
    Buffer.from(JSON.stringify(header) + '\n' + JSON.stringify(body)));
  await write({ ...summary, title: 'Different title' }, project);
  await assert.rejects(read, /draft data/);
  const first = project.occurrences[0]!, second = project.occurrences[1]!;
  await write(summary, { ...project, occurrences: [first, { ...second, sourceId:first.sourceId, laneId:first.id }] });
  await assert.rejects(read, /overlap/);
  await write(summary, project);
  assert.deepEqual((await read()).document, project);
});

test('movement-title summaries reopen in draft and version storage', async t => {
  const h = await setup(t), id = 'draft-1';
  const document = importScoreDocument(emptyScore().xml.replace(
    '<work-title>Sketch</work-title></work>', '<work-number>12</work-number></work><movement-title>Movement only</movement-title>',
  ));
  const summary = await createScoreDraft(h.directory, h.session.id, { id, document });
  const artifact = await saveScoreArtifact(h.directory, h.session.id, { document, label: 'Movement', source: { kind: 'editor' } });
  assert.equal(summary.title, 'Movement only');
  assert.equal(artifact.title, 'Movement only');
  const reopened = await readScoreDraft(h.directory, h.session.id, id);
  assert.equal(reopened.document.version, 2);
  assert.equal(inspectScoreDocument(reopened.document).title, 'Movement only');
  assert.deepEqual((await readScoreArtifact(h.directory, h.session.id, artifact.id)).document, document);
  const editor = await createScoreEditor(reopened.document);
  const changed = await editor.apply([{ type: 'set-document-info', changes: { title: 'New movement' } }], reopened.document.revision);
  const saved = await saveScoreDraft(h.directory, h.session.id, id, { expectedRevision: reopened.document.revision, document: changed.document });
  assert.equal(saved.title, 'New movement');
  assert.equal((await readScoreDraft(h.directory, h.session.id, id)).summary.title, 'New movement');
});

test('original score storage accepts byte views from the extension host realm', async t => {
  const h = await setup(t), document = createScoreDocument({title:'Host',parts:[{id:'P1',name:'Piano',presetId: 'treble-staff'}],measures:1,meter:{beats:4,beatType:4}});
  const bytes = Buffer.from(document.xml), hostBytes = runInNewContext('Uint8Array.from(bytes)', {bytes:[...bytes]}) as Uint8Array;
  const saved = await createScoreDraft(h.directory,h.session.id,{id:'host-original',document,original:{name:'Host.musicxml',mediaType:'application/xml',bytes:hostBytes},projectKey:'set'});
  assert.deepEqual((await readScoreOriginal(h.directory,h.session.id,saved.id))!.bytes,bytes);
});

test('a draft owns exact XML and complete MIDI backing across reopen while preserving original bytes', async t => {
  const h = await setup(t);
  const bytes = midiBytes({ tracks: [noteTrack({ pitch: 60 })] });
  const { document } = await importMidiScore(bytes, { title: 'Performance' });
  const expected = JSON.parse(JSON.stringify(document));
  const originalBytes = Buffer.from(bytes);
  const pending = createScoreDraft(h.directory, h.session.id, {
    id: 'draft-1', document, original: { name: 'Performance.mid', mediaType: 'audio/midi', bytes }, projectKey: 'set',
  });
  bytes.fill(0); document.xml = 'mutated'; midiGroup(document).performance.tracks[0]!.events.length = 0;
  const summary = await pending;
  assert.equal(summary.revision, 0);
  assert.deepEqual(await readScoreDraft(h.directory, h.session.id, summary.id), { summary, document: expected });
  const original = await readScoreOriginal(h.directory, h.session.id, summary.id);
  assert.ok(original); assert.deepEqual(original.bytes, originalBytes); assert.deepEqual(original.metadata, summary.original);
  original.bytes.fill(0);
  assert.deepEqual((await readScoreOriginal(h.directory, h.session.id, summary.id))!.bytes, originalBytes);
  const editor = await createScoreEditor(expected);
  const noteId = expected.bindings[0].noteId;
  const updated = (await editor.apply([{ type: 'set-pitch', noteId, pitch: { step: 'D', octave: 4 } }], 0)).document;
  const saved = await saveScoreDraft(h.directory, h.session.id, summary.id, { expectedRevision: 0, document: updated });
  const restart = `import {readScoreDraft,readScoreOriginal} from './src/storage/score-drafts.ts';
    const [directory,sessionId,id]=process.argv.slice(1);
    console.log(JSON.stringify({draft:await readScoreDraft(directory,sessionId,id),original:Array.from((await readScoreOriginal(directory,sessionId,id)).bytes)}));`;
  const reopened = JSON.parse(execFileSync(execPath, ['--no-sparkplug', '--import', 'tsx', '--input-type=module', '-e', restart, h.directory, h.session.id, summary.id], {
    cwd: fileURLToPath(new URL('../../', import.meta.url)), encoding: 'utf8',
  }));
  assert.deepEqual(reopened.draft, { summary: saved, document: updated });
  assert.deepEqual(reopened.original, Array.from(originalBytes));
  const storage = await withStorageDatabase(h.directory, db => db.prepare('SELECT media_object FROM entries WHERE path LIKE ?').all(`${SCORE_DRAFT_ROOT}/%`));
  assert.equal(storage.length, 2); assert.ok(storage.every(row => typeof row.media_object === 'string'));
});

test('a saved staff selection reopens from SQLite and preserves the imported file bytes', async t => {
  const h=await setup(t);
  const bytes=await fs.readFile(new URL('../score/support/midi-export/piano-grandstaff.musicxml',import.meta.url));
  const document=importScoreDocument(bytes.toString('utf8')), id='piano-draft';
  await createScoreDraft(h.directory,h.session.id,{id,document,original:{name:'piano.musicxml',mediaType:'application/xml',bytes},projectKey:'set'});
  const editor=await createScoreEditor(document);
  const layout={id:'bass',name:'Bass',frontMatter:{cover:true as const,blankPages:2},
    partSelections:[{partId:'P1',staves:[{staff:2,voices:['2']}]}]};
  const saved=(await editor.apply([{type:'set-layout',layout}],0)).document;
  await saveScoreDraft(h.directory,h.session.id,id,{expectedRevision:0,document:saved});
  const version=await saveScoreArtifact(h.directory,h.session.id,{document:saved,label:'Bass',source:{kind:'editor'}});
  const reopened=await readScoreDraft(h.directory,h.session.id,id);
  assert.deepEqual(reopened.document,saved);
  assert.deepEqual((await readScoreArtifact(h.directory,h.session.id,version.id)).document.layouts,[layout]);
  assert.deepEqual((await readScoreOriginal(h.directory,h.session.id,id))?.bytes,bytes);
  assert.equal(saved.xml,document.xml);
});

test('revision CAS accepts coalesced saves and exact retry, rejecting stale and conflicting writes', async t => {
  const h = await setup(t), document = emptyScore();
  const first = await createScoreDraft(h.directory, h.session.id, { id: 'draft-1', document });
  assert.deepEqual(await createScoreDraft(h.directory, h.session.id, { id: 'draft-1', document }), first);
  const updated = { ...document, revision: 4, xml: document.xml.replace('Sketch', 'Next sketch') };
  const summary = await saveScoreDraft(h.directory, h.session.id, first.id, { expectedRevision: 0, document: updated });
  assert.deepEqual(await saveScoreDraft(h.directory, h.session.id, first.id, { expectedRevision: 0, document: updated }), summary);
  await assert.rejects(saveScoreDraft(h.directory, h.session.id, first.id, { expectedRevision: 0, document: { ...updated, revision: 5 } }), /revision/);
  await assert.rejects(saveScoreDraft(h.directory, h.session.id, first.id, { expectedRevision: 4, document: { ...updated, xml: document.xml } }), /revision/);
  await assert.rejects(saveScoreDraft(h.directory, h.session.id, first.id, { expectedRevision: 4, document }), /revision/);
  assert.deepEqual(await listScoreDrafts(h.directory, h.session.id), [summary]);
  assert.equal(await readScoreOriginal(h.directory, h.session.id, first.id), undefined);
  const results = await Promise.allSettled(['A', 'B'].map(title => saveScoreDraft(h.directory, h.session.id, first.id, {
    expectedRevision: 4, document: { ...updated, revision: 5, xml: updated.xml.replace('Next sketch', title) },
  })));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.filter(result => result.status === 'rejected').length, 1);
  const winner = results.find(result => result.status === 'fulfilled')!;
  if (winner.status !== 'fulfilled') throw new Error('save unavailable');
  assert.deepEqual((await readScoreDraft(h.directory, h.session.id, first.id)).summary, winner.value);
});

test('lost commit acknowledgements reconcile reserved IDs without overwriting original data', async t => {
  const h = await setup(t), document = emptyScore();
  const request = { id: 'draft-1', document, original: { name: 'source.musicxml', mediaType: 'application/xml', bytes: Buffer.from(document.xml) } };
  let interrupted = originalKey(h.session.id);
  const restore = interceptStoredWrites(t, { afterCommit(writes) {
    if (interrupted && writes.some(write => write.key === interrupted)) { interrupted = ''; throw new Error('lost acknowledgement'); }
  } });
  try {
    await assert.rejects(createScoreDraft(h.directory, h.session.id, request), StorageCommitOutcomeUnknownError);
    assert.deepEqual(await listScoreDrafts(h.directory, h.session.id), []);
    interrupted = draftKey(h.session.id);
    await assert.rejects(createScoreDraft(h.directory, h.session.id, request), StorageCommitOutcomeUnknownError);
    const created = await createScoreDraft(h.directory, h.session.id, request);
    assert.equal((await listScoreDrafts(h.directory, h.session.id)).length, 1);
    const updated = { ...document, revision: 1 };
    interrupted = draftKey(h.session.id);
    await assert.rejects(saveScoreDraft(h.directory, h.session.id, created.id, { expectedRevision: 0, document: updated }), StorageCommitOutcomeUnknownError);
    assert.equal((await saveScoreDraft(h.directory, h.session.id, created.id, { expectedRevision: 0, document: updated })).revision, 1);
    assert.deepEqual((await readScoreOriginal(h.directory, h.session.id, created.id))!.bytes, request.original.bytes);
    await assert.rejects(createScoreDraft(h.directory, h.session.id, { ...request, document: updated, original: { ...request.original, bytes: Buffer.from('different') } }), /different/);
  } finally { restore(); }
});

test('writable Session ownership, project and current checks reject publication', async t => {
  const h = await setup(t), document = emptyScore();
  const request = { id: 'draft-1', document, original: { name: 'original.xml', mediaType: 'application/xml', bytes: Buffer.from(document.xml) } };
  await assert.rejects(createScoreDraft(h.directory, 'deleted-session', request), /Session/);
  await assert.rejects(createScoreDraft(h.directory, h.session.id, { ...request, projectKey: 'other' }), /Session/);
  await assert.rejects(createScoreDraft(h.directory, h.session.id, { ...request, assertCurrent() { throw new Error('obsolete'); } }), /obsolete/);
  assert.deepEqual(await listStoredEntries(h.directory, SCORE_DRAFT_ROOT), []);
  await createScoreDraft(h.directory, h.session.id, request);
  await setSessionArchived(h.directory, h.session.id, true);
  assert.equal((await listScoreDrafts(h.directory, h.session.id)).length, 1);
  await assert.rejects(saveScoreDraft(h.directory, h.session.id, 'draft-1', { expectedRevision: 0, document: { ...document, revision: 1 } }), /Session/);
  await assert.rejects(deleteScoreDraft(h.directory, h.session.id, 'draft-1'), /Session/);
});

test('freshness is checked after async file staging immediately before SQLite publication', async t => {
  const h = await setup(t), document = emptyScore();
  for (const match of [originalKey(h.session.id), draftKey(h.session.id)]) {
    let current = true;
    const interception = interceptStoredMutationSetup(t, key => key === match, () => { current = false; });
    try {
      await assert.rejects(createScoreDraft(h.directory, h.session.id, { id: 'draft-1', document,
        original: { name: 'original.xml', mediaType: 'application/xml', bytes: Buffer.from(document.xml) },
        assertCurrent() { if (!current) throw new Error('obsolete publication'); },
      }), /obsolete publication/);
      assert.equal(interception.fired(), true);
      assert.deepEqual(await listStoredEntries(h.directory, SCORE_DRAFT_ROOT), []);
    } finally { interception.restore(); }
  }
});

test('failed record publication preserves the previous complete document and original', async t => {
  const h = await setup(t), document = emptyScore();
  const summary = await createScoreDraft(h.directory, h.session.id, { id: 'draft-1', document,
    original: { name: 'original.xml', mediaType: 'application/xml', bytes: Buffer.from(document.xml) } });
  const restore = interceptStoredWrites(t, { beforeWrite(write) { if (write.key === draftKey(h.session.id)) throw new Error('disk failure'); } });
  try {
    await assert.rejects(saveScoreDraft(h.directory, h.session.id, summary.id, { expectedRevision: 0, document: { ...document, revision: 1 } }), /disk failure/);
    assert.deepEqual(await readScoreDraft(h.directory, h.session.id, summary.id), { summary, document });
    assert.deepEqual((await readScoreOriginal(h.directory, h.session.id, summary.id))!.bytes, Buffer.from(document.xml));
  } finally { restore(); }
});

test('a queued window switch to a deleted draft leaves the previous selection intact', async t => {
  const { directory, session } = await setup(t);
  const document = emptyScore();
  for (const id of ['viewed', 'deleted', 'newest']) await createScoreDraft(directory, session.id, { id, document });
  const select = (id: string) => rememberScoreDraftView(directory, session.id, id, { projectKey: 'set' });
  await select('viewed');
  await Promise.all([deleteScoreDraft(directory, session.id, 'deleted'), select('deleted')]);
  const { draft, drafts } = await resumeScoreDraft(directory, session.id);
  assert.equal(drafts[0]?.id, 'newest');
  assert.equal(draft?.summary.id, 'viewed');
});

test('interrupted draft deletion retains the original until the same deletion is retried', async t => {
  const h = await setup(t), document = emptyScore();
  await createScoreDraft(h.directory, h.session.id, { id: 'draft-1', document,
    original: { name: 'original.xml', mediaType: 'application/xml', bytes: Buffer.from(document.xml) } });
  let deletingDraft = false, interrupted = false;
  const restore = interceptStoredWrites(t, {
    beforeDelete(key) { if (!interrupted && key === draftKey(h.session.id)) deletingDraft = true; },
    afterCommit() { if (deletingDraft) { deletingDraft = false; interrupted = true; throw new Error('lost delete acknowledgement'); } },
  });
  try {
    await assert.rejects(deleteScoreDraft(h.directory, h.session.id, 'draft-1'), StorageCommitOutcomeUnknownError);
    assert.deepEqual(await listScoreDrafts(h.directory, h.session.id), []);
    assert.deepEqual(await readStoredBytes(h.directory, originalKey(h.session.id)), Buffer.from(document.xml));
    assert.equal(await deleteScoreDraft(h.directory, h.session.id, 'draft-1'), true);
    assert.deepEqual(await listStoredEntries(h.directory, SCORE_DRAFT_ROOT), []);
  } finally { restore(); }
});

test('catalogue reads stay bounded and original recovery survives a damaged score body', async t => {
  const h = await setup(t), document = emptyScore();
  const summary = await createScoreDraft(h.directory, h.session.id, { id: 'draft-1', document,
    original: { name: 'original.xml', mediaType: 'application/xml', bytes: Buffer.from(document.xml) } });
  const bytes = await readStoredBytes(h.directory, draftKey(h.session.id));
  const split = bytes.indexOf(10);
  await writeStoredBytes(h.directory, draftKey(h.session.id), Buffer.concat([bytes.subarray(0, split + 1), Buffer.from('x'.repeat(200_000))]), { storage: 'file' });
  const probe = await fs.open(join(h.directory, 'read-probe'), 'w+');
  const prototype = Object.getPrototypeOf(probe) as { read(...args: unknown[]): Promise<unknown> };
  const read = prototype.read;
  await probe.close();
  const ranges: Array<{ length: number; offset: number }> = [];
  const interception = t.mock.method(prototype, 'read', function(this: unknown, ...args: unknown[]) {
    ranges.push({ length: Number(args[2]), offset: Number(args[3]) });
    return Reflect.apply(read, this, args);
  });
  try {
    assert.deepEqual(await listScoreDrafts(h.directory, h.session.id), [summary]);
    assert.deepEqual(ranges, [{ length: 8192, offset: 0 }]);
  } finally { interception.mock.restore(); }
  await assert.rejects(readScoreDraft(h.directory, h.session.id, summary.id));
  assert.deepEqual((await readScoreOriginal(h.directory, h.session.id, summary.id))!.bytes, Buffer.from(document.xml));
});

test('whole document and original reads reject same-size corrupted media through their saved digests', async t => {
  const h = await setup(t), document = emptyScore();
  const summary = await createScoreDraft(h.directory, h.session.id, { id: 'draft-1', document,
    original: { name: 'original.xml', mediaType: 'application/xml', bytes: Buffer.from(document.xml) } });
  const entry = (await listStoredEntries(h.directory, `${SCORE_DRAFT_ROOT}/${h.session.id}/drafts`))[0]!;
  const bytes = await readStoredBytes(h.directory, entry.key);
  const corrupted = Buffer.from(bytes.toString().replace('work-title>Sketch', 'work-title>Alter!'));
  assert.equal(corrupted.length, bytes.length);
  await fs.writeFile(join(h.directory, MEDIA_DIRECTORY_NAME, entry.sha256), corrupted);
  await assert.rejects(readScoreDraft(h.directory, h.session.id, summary.id));
  const original = Buffer.from(document.xml.replace('work-title>Sketch', 'work-title>Alter!'));
  await fs.writeFile(join(h.directory, MEDIA_DIRECTORY_NAME, summary.original!.sha256), original);
  await assert.rejects(readScoreOriginal(h.directory, h.session.id, summary.id));
});

test('Session usage, empty-state detection, draft deletion and orphan cleanup own all draft files', async t => {
  const h = await setup(t), document = emptyScore();
  const summary = await createScoreDraft(h.directory, h.session.id, { id: 'draft-1', document,
    original: { name: 'original.xml', mediaType: 'application/xml', bytes: Buffer.from(document.xml) } });
  assert.equal((await sessionSummaries(h.directory, [h.session]))[0]!.hasContent, true);
  const usage = await readSessionStorageUsage(h.directory); assert.equal(usage.available, true);
  if (!usage.available) throw new Error('usage unavailable');
  const entries = await listStoredEntries(h.directory, `${SCORE_DRAFT_ROOT}/${h.session.id}`);
  assert.equal(usage.sessions[0]!.mediaBytes, entries.reduce((sum, entry) => sum + entry.byteLength, 0));
  assert.equal(await deleteScoreDraft(h.directory, h.session.id, summary.id), true);
  assert.equal(await deleteScoreDraft(h.directory, h.session.id, summary.id), false);
  assert.deepEqual(await listStoredEntries(h.directory, `${SCORE_DRAFT_ROOT}/${h.session.id}`), []);
  await createScoreDraft(h.directory, h.session.id, { id: summary.id, document });
  const lifecycle = createSessionLifecycle({ storageDirectory: h.directory,
    withSessionMutation: async (_id, _signal, operation) => operation(), notifySessionStateChanged() {} });
  await lifecycle.remove(h.session.id, createHostAbortController().signal, () => {});
  assert.deepEqual(await listStoredEntries(h.directory, SCORE_DRAFT_ROOT), []);
  const sibling = await h.newSession();
  await createScoreDraft(h.directory, sibling.id, { id: 'orphan', document });
  await deleteSession(h.directory, sibling.id);
  await lifecycle.reconcileStartupOrphans();
  assert.deepEqual(await listStoredEntries(h.directory, SCORE_DRAFT_ROOT), []);
  assert.deepEqual(await readSessionStorageUsage(h.directory), { available: true, sessions: [], media: [] });
});

test('invalid structural documents and unsafe identities cannot publish storage records', async t => {
  const h = await setup(t), document = emptyScore();
  for (const bad of [{ ...document, revision: -1 }, { ...document, format: 'other' }, { ...document, version: 1 }, { ...document, xml: '<broken>' }]) {
    await assert.rejects(createScoreDraft(h.directory, h.session.id, { id: 'draft-1', document: bad as ScoreDocument }));
  }
  await assert.rejects(createScoreDraft(h.directory, h.session.id, { id: '../escape', document }));
  assert.deepEqual(await listStoredEntries(h.directory, SCORE_DRAFT_ROOT), []);
});

test('draft creation keeps the original byte-array admission boundary before reserving ownership', async t => {
  const h = await setup(t), document = emptyScore();
  await assert.rejects(createScoreDraft(h.directory, h.session.id, { id: 'invalid-original', document,
    original: { name: 'source.xml', mediaType: 'application/xml', bytes: document.xml as unknown as Uint8Array } }));
  assert.deepEqual(await listScoreDrafts(h.directory, h.session.id), []);
});

test('draft and artifact storage retain an author page while its beat is inside a rebarred measure',async t=>{
  const h=await setup(t), doc=createScoreDocument({title:'Page study',parts:[{id:'P',name:'Keys',presetId:'treble-staff'}],
    measures:6,meter:{beats:4,beatType:4}});
  const editor=await createScoreEditor(doc);
  await editor.apply([{type:'set-layout',layout:{id:'part',name:'Keys',breaks:[{partId:'P',measureIndex:2,kind:'page'}]}}],0);
  const meter=(beats:number)=>({type:'set-time-signature' as const,partId:'P',scope:'score' as const,measureIndex:0,offset:'0',groups:[{beats,beatType:4}]});
  const {document}=await editor.apply([meter(3)],1);
  assert.deepEqual(document.layouts![0]!.breaks,[{kind:'page',target:{kind:'native',partId:'P',at:'8'}}]);
  const draft=await createScoreDraft(h.directory,h.session.id,{id:'page-study',document});
  const version=await saveScoreArtifact(h.directory,h.session.id,{document,label:'Parts',source:{kind:'editor'}});
  for(const stored of [(await readScoreDraft(h.directory,h.session.id,draft.id)).document,(await readScoreArtifact(h.directory,h.session.id,version.id)).document]) {
    assert.equal(stored.version,2);
    assert.deepEqual(stored.layouts,document.layouts);
    const reopened=await createScoreEditor(stored);
    const restored=await reopened.apply([meter(4)],stored.revision);
    assert.deepEqual(scoreLayoutView(restored.document,'part').layout.breaks,[{partId:'P',measureIndex:2,kind:'page'}]);
  }
});

test('staff edits save the complete native candidate and preserve the imported original on exact retry', async t => {
  const h = await setup(t), original = emptyScore(), bytes = Buffer.from(original.xml);
  const draft = await createScoreDraft(h.directory,h.session.id,{id:'staff-edits',document:original,
    original:{name:'Original.musicxml',mediaType:'application/xml',bytes}});
  const editor = await createScoreEditor(original);
  const added = (await editor.apply([{type:'add-staff',partId:'P1',referenceStaff:1,side:'above'}],0)).document;
  const save = () => saveScoreDraft(h.directory,h.session.id,draft.id,{expectedRevision:0,document:added});
  const summary = await save();
  assert.deepEqual(await save(),summary);
  const reopened = (await readScoreDraft(h.directory,h.session.id,draft.id)).document;
  assert.equal(reopened.version,2);
  assert.deepEqual(reopened,added);
  assert.deepEqual(inspectScoreDocument(reopened).notes.map(n=>n.staff).sort(),[1,2]);
  assert.deepEqual((await readScoreOriginal(h.directory,h.session.id,draft.id))!.bytes,bytes);
});

test('the Library captures a complete visible event and rejects a hidden continuation before storing it',async t=>{
  const h=await setup(t),document=linkedStaffScore(),editor=await createScoreEditor(document);
  const saved=(await editor.apply([{type:'set-layout',layout:{id:'lower',name:'Lower',partSelections:[{partId:'P1',staves:[{staff:2}]}]}}],0)).document;
  const draft=await createScoreDraft(h.directory,h.session.id,{id:'score',document:saved});
  const input={sessionId:h.session.id,projectKey:'set',owner:{kind:'draft' as const,id:draft.id},expectedRevision:1,
    noteIds:['attack'],anchorNoteId:'attack',label:'Tie',signal:createHostAbortController().signal,assertCurrent(){}};
  await assert.rejects(saveLibraryPassage(h.directory,{...input,layoutId:'lower'}),/complete event/);
  const entry=await saveLibraryPassage(h.directory,input);
  const text=await readLibraryPassage(h.directory,entry.id,input.signal);
  const fragment=parseScoreClipboard(text);
  assert.deepEqual(fragment.events[0]?.segments.map(s=>s.duration),['1','1']);
  assert.deepEqual(fragment.lanes.map(l=>l.staff),[2,1]);
});
