import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { ScoreClipSnapshot } from '../../src/live/score-binding.js';
import { importClipScore } from '../../src/score/clip-source.js';
import { createScoreDraft, ScoreDraftRevisionError, ScoreDraftStorageError } from '../../src/storage/score-drafts.js';
import {
  readProjectClipLedger, readProjectClipLedgerInTransaction, scorePublicationDigest, scorePublicationPending, withProjectClipLedger,
  type ScorePublicationIntent,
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
  const sources = imported.group.sources.map(row => ({...row, originHash: null}));
  const identity = { id: 'publish', revision: 0, songId: '1', projectBeat: 0 };
  const output = { targetId: 'output', partId: 'P1', name: 'Phrase', durationBeats: 4, sources };
  const part = { ...output, sessionSlot: { trackId: '12', slotId: '20', slotIndex: 1 } };
  const intent = { ...identity, projectKey, parts: [part] };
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
    { ...h.intent, parts: [{ ...h.output, laneIndex: 0, startBeat: 8 }, { ...h.part, partId: 'P2', targetId: 'other' }] },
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

test('an existing Arrangement destination pins the original project, track and start independently of creation progress', async t => {
  const h = await fixture(t);
  const part = { ...h.output, startBeat: 32, existingArrangement: { projectKey: 'score', trackId: '12' } };
  const publication = { ...h.identity, parts: [part], digest: scorePublicationDigest({ ...h.identity, parts: [part] }) };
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

async function arrangementFixture(t: test.TestContext) {
  const h = await fixture(t);
  const first = { ...h.output, startBeat: 32, existingArrangement: { projectKey: 'score', trackId: '12' } };
  const second = { ...first, targetId: 'other', partId: 'P2', existingArrangement: { projectKey: 'score', trackId: '-13' } };
  return { ...h, first, second, arrangement: { ...h.identity, parts: [first, second] } };
}

test('Arrangement publication reopens each Clip reservation and returned identity under the original track assignments', async t => {
  const h = await arrangementFixture(t);
  const { first, second, arrangement } = h;
  const digest = scorePublicationDigest(arrangement);
  const snapshot = (trackIndex: number): ScoreClipSnapshot => ({
    ...h.createdSnapshot, location: { kind: 'arrangement', trackIndex, clipIndex: 0 }, startTime: 32, endTime: 36,
  });
  const created = { ...first, clipStarted: true as const, clipId: '31', createdSnapshot: snapshot(0) };
  const reserved = { ...second, clipStarted: true as const };
  const returned = { ...reserved, clipId: '32' };
  for (const parts of [
    arrangement.parts, [created, second], [created, reserved], [created, returned], [created, { ...returned, createdSnapshot: snapshot(1) }],
  ]) {
    const publication = { ...arrangement, parts, digest };
    await withProjectClipLedger(h.directory, h.session.id, h.draftId, h.options, async (ledger, _head, _tx, persist) => {
      ledger.publication = publication;
      await persist();
    }, true);
    const stored = (await h.read())!;
    assert.deepEqual(stored.publication, publication);
    assert.ok(scorePublicationPending(stored));
  }
  await h.write({ ...arrangement, digest, parts: [
    { ...first, existingArrangement: second.existingArrangement }, { ...second, existingArrangement: first.existingArrangement },
  ] });
  await assert.rejects(h.read(), ScoreDraftRevisionError);
});

test('Arrangement publication requires distinct parts and main tracks in one project and time range', async t => {
  const { first, second, arrangement, output, part, write, read } = await arrangementFixture(t);
  const takeLane = { laneId: '42', takeLaneIndex: 1, laneName: 'Alternate' };
  const newTrack = { ...output, startBeat: 32, laneIndex: 0 };
  for (const change of [
    { projectKey: 'score' }, { tempo: { before: 120, value: 100 } },
    { parts: [first, { ...second, partId: first.partId }] },
    { parts: [first, { ...second, existingArrangement: first.existingArrangement }] },
    { parts: [first, { ...second, existingArrangement: { ...second.existingArrangement, projectKey: 'other' } }] },
    { parts: [first, { ...second, startBeat: 36 }] },
    { parts: [first, { ...second, durationBeats: 8 }] },
    { parts: [first, { ...second, existingArrangement: { ...second.existingArrangement, takeLane } }] },
    { parts: [{ ...first, existingArrangement: { ...first.existingArrangement, takeLane } }, second] },
    { parts: [second, newTrack] }, { projectKey: 'score', parts: [newTrack, second] },
    { parts: [second, part] }, { projectKey: 'score', parts: [part, second] },
    { parts: [first, { ...second, clipId: '32' }] },
  ]) {
    const invalid: Omit<ScorePublicationIntent, 'digest'> = { ...arrangement, ...change };
    await write({ ...invalid, digest: scorePublicationDigest(invalid) });
    await assert.rejects(read(), ScoreDraftRevisionError);
  }
});

test('Take Lane publication pins its parent and reviewed row', async t => {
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

});


test('publication intents and confirmed targets validate explicit origin evidence on persisted JSON reads',async t=>{
  const h=await fixture(t), key=`live-smith-score-drafts/${h.session.id}/live-project/${h.draftId}.json`;
  const valid='af09'.repeat(16);
  for(const originHash of [undefined,null,valid,{},false,valid.toUpperCase(),valid+'\n']) {
    const sources=h.part.sources.map(({originHash:_old,...row})=>({...row,...(originHash===undefined?{}:{originHash}),...(originHash===valid?{originMembers:['native-head','native-tail']}: {})}));
    const part={...h.part,sources}, publication={...h.intent,parts:[part]};
    // Construct the matching digest for the exact JSON under test, including malformed source fields.
    const digest=scorePublicationDigest(publication as typeof h.intent);
    const baseline={projectKey:'score',identity:{song:'1',track:'12',parent:'20',clip:'5'},sourceRevision:0,documentRevision:0,
      snapshot:{...h.createdSnapshot,notes:h.part.sources.map(({id:_id,originHash:_originHash,...note})=>note)},sources};
    const target={targetId:'target',projection:'notes',sourceId:'source',laneIndex:0,partId:'P1',baseline,projectBeat:0};
    for (const record of [{version:1,targets:[],operations:[],publication:{...publication,digest}},{version:1,targets:[target],operations:[]}]) {
      await writeStoredJson(h.directory,key,record);
      if(originHash===null || originHash===valid) assert.deepEqual(await h.read(),record);
      else await assert.rejects(h.read(),originHash===undefined ? ScoreDraftRevisionError : /origin evidence/);
    }
  }
});


test('confirmed pressure keys round-trip MIDI keys and reject malformed persisted evidence',async t=>{
  const h=await fixture(t);
  for (const keys of [[0,60,127],[-1],[128],[60.5],[62,62],[62,60],'60']) {
    const sources=h.part.sources.map(note=>({...note,originHash:'a'.repeat(64),originMembers:['native-head'],pressureKeys:keys}));
    const intent={...h.intent,parts:[{...h.part,sources}]};
    await h.write({...intent,digest:scorePublicationDigest(intent as unknown as typeof h.intent)});
    if (Array.isArray(keys) && keys.length===3) assert.deepEqual((await h.read())!.publication!.parts[0]!.sources[0]!.pressureKeys,keys);
    else await assert.rejects(h.read(),/pressure keys/);
  }
});
