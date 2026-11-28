import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { ScoreClipSnapshot } from '../../src/live/score-binding.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { createScoreDraft, ScoreDraftRevisionError, ScoreDraftStorageError } from '../../src/storage/score-drafts.js';
import {
  readProjectClipLedger, readProjectClipLedgerInTransaction, scorePublicationDigest, withProjectClipLedger,
} from '../../src/storage/score-live-project.js';
import { createSession } from '../../src/storage/sessions.js';
import { writeStoredJson } from '../../src/storage/sqlite.js';

async function fixture(t: test.TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'score-publication-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const projectKey = 'score';
  const session = await createSession(directory, { title: 'Score', projectKey, scope: { kind: 'selection', identity: 'set', label: 'Set' } });
  const draftId = 'draft';
  const imported = await importClipScore([{ pitch: 60, startTime: 1, duration: 1, velocity: 90 }], { title: 'Phrase', sourceEndBeat: 4 });
  await createScoreDraft(directory, session.id, { id: draftId, document: imported.document });
  const { sources } = imported.clipSource;
  const identity = { id: 'publish', revision: 0, songId: '1', projectBeat: 0 };
  const output = { targetId: 'output', partId: 'P1', name: 'Phrase', durationBeats: 4, sources };
  const part = { ...output, sessionSlot: { trackId: '12', slotId: '20', slotIndex: 1 } };
  const intent = { ...identity, parts: [part] };
  const publication = { ...intent, digest: scorePublicationDigest(intent) };
  const createdSnapshot: ScoreClipSnapshot = {
    clipName: '', trackName: 'Piano', location: { kind: 'session', trackIndex: 0, slotIndex: 1 },
    notes: [], startTime: 0, endTime: 4, duration: 4, startMarker: 0, endMarker: 4,
    loopStart: 0, loopEnd: 4, looping: true,
  };
  const options = { projectKey };
  const read = () => readProjectClipLedger(directory, session.id, draftId, options);
  const write = (storedPublication: unknown) => writeStoredJson(directory,
    `live-smith-score-drafts/${session.id}/live-project/${draftId}.json`,
    { version: 1, targets: [], operations: [], publication: storedPublication });
  return { directory, session, draftId, identity, output, part, intent, publication, createdSnapshot, options, read, write };
}

test('Session publication round-trips its reservation, returned Clip ID and creation snapshot under one digest', async t => {
  const h = await fixture(t);
  await withProjectClipLedger(h.directory, h.session.id, h.draftId, h.options, async (ledger, _head, _tx, persist) => {
    ledger.publication = h.publication;
    await persist();
  }, true);
  assert.deepEqual((await h.read())?.publication, h.publication);

  const reserved = { ...h.part, clipStarted: true as const };
  const returned = { ...reserved, clipId: '31' };
  for (const part of [reserved, returned, { ...returned, createdSnapshot: h.createdSnapshot }]) {
    const publication = { ...h.publication, parts: [part] };
    assert.equal(scorePublicationDigest(publication), h.publication.digest);
    await withProjectClipLedger(h.directory, h.session.id, h.draftId, h.options, async (ledger, _head, tx, persist) => {
      ledger.publication = publication;
      await persist();
      delete ledger.publication;
      assert.deepEqual((await readProjectClipLedgerInTransaction(h.directory, h.session.id, h.draftId, tx, h.options))?.publication, publication);
    });
  }
});

test('an in-transaction ledger read checks current draft ownership', async t => {
  const h = await fixture(t);
  await withProjectClipLedger(h.directory, h.session.id, h.draftId, h.options, async (ledger, _head, tx, persist) => {
    ledger.publication = h.publication;
    await persist();
    await assert.rejects(readProjectClipLedgerInTransaction(h.directory, h.session.id, h.draftId, tx,
      { projectKey: 'other-project' }), ScoreDraftStorageError);
  }, true);
});

test('Session publication requires a reservation for a returned ID and an ID for a snapshot', async t => {
  const h = await fixture(t);
  for (const progress of [
    { clipId: '31' },
    { clipStarted: false, clipId: '31' },
    { clipStarted: true, createdSnapshot: h.createdSnapshot },
  ]) {
    await h.write({ ...h.publication, parts: [{ ...h.part, ...progress }] });
    await assert.rejects(h.read(), ScoreDraftRevisionError);
  }
});

test('changing any Session destination coordinate invalidates an existing publication digest', async t => {
  const h = await fixture(t);
  for (const change of [{ trackId: '13' }, { slotId: '21' }, { slotIndex: 2 }]) {
    await h.write({ ...h.publication, parts: [{ ...h.part, sessionSlot: { ...h.part.sessionSlot, ...change } }] });
    await assert.rejects(h.read(), ScoreDraftRevisionError);
  }
});

test('Session publication rejects Arrangement fields, tempo and multiple outputs', async t => {
  const h = await fixture(t);
  for (const arrangement of [{ startBeat: 0 }, { laneIndex: 0 }, { trackStarted: true }, { trackId: '12' }]) {
    await h.write({ ...h.publication, parts: [{ ...h.part, ...arrangement }] });
    await assert.rejects(h.read(), ScoreDraftRevisionError);
  }
  for (const intent of [
    { ...h.intent, tempo: { before: 120, value: 100 } },
    { ...h.intent, parts: [{ ...h.output, startBeat: 8 }, { ...h.part, partId: 'P2', targetId: 'other' }] },
  ]) {
    await h.write({ ...intent, digest: scorePublicationDigest(intent) });
    await assert.rejects(h.read(), ScoreDraftRevisionError);
  }
});

test('Session publication validates the full Clip timing and slot range', async t => {
  const h = await fixture(t);
  for (const part of [
    { ...h.part, durationBeats: 1.5 },
    { ...h.part, sessionSlot: { ...h.part.sessionSlot, slotIndex: -1 } },
  ]) {
    const intent = { ...h.intent, parts: [part] };
    await h.write({ ...intent, digest: scorePublicationDigest(intent) });
    await assert.rejects(h.read());
  }
});

test('historical Arrangement intents load with or without the explicit primary lane digest entry', async t => {
  const h = await fixture(t);
  for (const lane of [{}, { laneIndex: 0 }]) {
    const part = { ...h.output, startBeat: 12, ...lane };
    const intent = { ...h.identity, parts: [part] };
    const persistedOutput = [part.targetId, part.partId, part.name, part.startBeat, part.durationBeats, part.sources];
    const persistedDigest = createHash('sha256').update(JSON.stringify([
      intent.id, intent.revision, intent.songId, null, intent.projectBeat,
      ['laneIndex' in lane ? [...persistedOutput, 0] : persistedOutput], null,
    ])).digest('hex');
    await h.write({ ...intent, digest: persistedDigest });
    assert.equal(scorePublicationDigest(intent), persistedDigest);
    assert.deepEqual((await h.read())?.publication, { ...intent, digest: persistedDigest });
  }
});

test('an existing Arrangement destination pins the original project, track and start independently of creation progress', async t => {
  const h = await fixture(t);
  const part = { ...h.output, startBeat: 32, existingArrangement: { projectKey: 'score', trackId: '12' } };
  const publication = { ...h.intent, parts: [part], digest: scorePublicationDigest({ ...h.intent, parts: [part] }) };
  await h.write(publication);
  assert.deepEqual((await h.read())?.publication, publication);
  for (const change of [{ projectKey: 'other' }, { trackId: '13' }]) {
    await h.write({ ...publication, parts: [{ ...part, existingArrangement: { ...part.existingArrangement, ...change } }] });
    await assert.rejects(h.read(), ScoreDraftRevisionError);
  }
  for (const progress of [{ sessionSlot: h.part.sessionSlot }, { trackStarted: true }, { trackId: '12' }, { clipId: '31' }, { laneIndex: 0 }]) {
    const parts = [{ ...part, ...progress }];
    await h.write({ ...publication, parts, digest: scorePublicationDigest({ ...publication, parts } as never) });
    await assert.rejects(h.read(), ScoreDraftRevisionError);
  }
});

test('Take Lane publication pins its parent and reviewed row without changing historical Arrangement digests', async t => {
  const h = await fixture(t);
  const takeLane = {laneId: '42', takeLaneIndex: 1, laneName: 'Alternate'};
  const part = {...h.output, startBeat: 32, existingArrangement: {projectKey: 'score', trackId: '12', takeLane}};
  const intent = {...h.identity, parts: [part]};
  const publication = {...intent, digest: scorePublicationDigest(intent)};
  await h.write(publication);
  assert.deepEqual((await h.read())?.publication, publication);
  for (const change of [{laneId: '43'}, {takeLaneIndex: 2}, {laneName: 'Renamed'}]) {
    await h.write({...publication, parts: [{...part, existingArrangement: {...part.existingArrangement, takeLane: {...takeLane, ...change}}}]});
    await assert.rejects(h.read(), ScoreDraftRevisionError);
  }
  for (const invalid of [{laneId: 'name'}, {takeLaneIndex: -1}, {takeLaneIndex: 0.5}, {laneName: 7}]) {
    const parts = [{...part, existingArrangement: {...part.existingArrangement, takeLane: {...takeLane, ...invalid}}}];
    await h.write({...intent, parts, digest: scorePublicationDigest({...intent, parts} as never)});
    await assert.rejects(h.read());
  }
  const snapshot = {...h.createdSnapshot, location: {kind: 'take-lane' as const, trackIndex: 0, laneIndex: 1, laneName: 'Alternate', clipIndex: 0}, startTime: 32, endTime: 36};
  for (const progress of [{clipStarted: true}, {clipStarted: true, clipId: '45'}, {clipStarted: true, clipId: '45', createdSnapshot: snapshot}]) {
    await h.write({...publication, parts: [{...part, ...progress}]});
    assert.equal((await h.read())?.publication?.digest, publication.digest);
  }
  const legacy = {...part, existingArrangement: {projectKey: 'score', trackId: '12'}};
  const legacyDigest = createHash('sha256').update(JSON.stringify([intent.id, intent.revision, intent.songId, null, intent.projectBeat,
    [['arrangement-track', legacy.targetId, legacy.partId, legacy.name, 'score', '12', 32, legacy.durationBeats, legacy.sources]], null])).digest('hex');
  await h.write({...intent, parts: [legacy], digest: legacyDigest});
  assert.equal((await h.read())?.publication?.digest, legacyDigest);
});


test('publication intents and confirmed targets validate the optional origin hash on persisted JSON reads',async t=>{
  const h=await fixture(t), key=`live-smith-score-drafts/${h.session.id}/live-project/${h.draftId}.json`;
  const valid='af09'.repeat(16);
  for(const originHash of [undefined,null,valid,{},false,valid.toUpperCase(),valid+'\n']) {
    const sources=h.part.sources.map(row=>({...row,...(originHash===undefined?{}:{originHash})}));
    const part={...h.part,sources}, publication={...h.intent,parts:[part]};
    // Construct the matching digest for the exact JSON under test, including malformed source fields.
    const digest=scorePublicationDigest(publication as typeof h.intent);
    const baseline={projectKey:'score',identity:{song:'1',track:'12',parent:'20',clip:'5'},sourceRevision:0,documentRevision:0,
      snapshot:{...h.createdSnapshot,notes:h.part.sources.map(({id:_id,...note})=>note)},sources};
    const target={targetId:'target',projection:'notes',sourceId:'source',partId:'P1',baseline,projectBeat:0};
    for (const record of [{version:1,targets:[],operations:[],publication:{...publication,digest}},{version:1,targets:[target],operations:[]}]) {
      await writeStoredJson(h.directory,key,record);
      if(originHash===undefined || originHash===null || originHash===valid) assert.deepEqual(await h.read(),record);
      else await assert.rejects(h.read(),/origin evidence/);
    }
  }
});


test('confirmed pressure keys round-trip MIDI keys and reject malformed persisted evidence',async t=>{
  const h=await fixture(t);
  for (const keys of [[0,60,127],[-1],[128],[60.5],[62,62],[62,60],'60']) {
    const sources=h.part.sources.map(note=>({...note,originHash:'a'.repeat(64),pressureKeys:keys}));
    const intent={...h.intent,parts:[{...h.part,sources}]};
    await h.write({...intent,digest:scorePublicationDigest(intent as typeof h.intent)});
    if (Array.isArray(keys) && keys.length===3) assert.deepEqual((await h.read())!.publication!.parts[0]!.sources[0]!.pressureKeys,keys);
    else await assert.rejects(h.read(),/pressure keys/);
  }
});
