import { readLeafDraft as readScoreDraft } from '../../score/support/leaf-storage.js';
import { midiGroup } from '../../score/support/performance.js';
import { readScoreLiveRecord } from '../../../src/storage/score-live.js';
import { scorePublicationHost, takeLanePublicationHost, score, playedNote } from '../../live/support/score-publication-host.js';
import { scoreEditFixture } from '../../live/support/score-edit.test-harness.js';
import { captureWindowScoreClip } from '../../../src/app/score/live-window.js';
import { LiveMutationQueue } from '../../../src/app/live-mutation-queue.js';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { once } from 'node:events';
import { request } from 'node:http';
import { StatementSync } from 'node:sqlite';
import { setImmediate } from 'node:timers/promises';
import { URL } from 'node:url';
import test, { type TestContext } from 'node:test';
import { WebSocket } from 'ws';
import { parseMidi, writeMidi } from 'midi-file';
import { createScoreWindowState } from '../../../src/app/score/window-state.js';
import { startScoreWindowBridge } from '../../../src/app/score/window-bridge.js';
import { importScoreFile } from '../../../src/score/files.js';
import { exportScoreOwnerXml, importPortableScore, projectFromLeaf, scoreOwnerView } from '../../../src/score/project.js';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { parseMidiPerformance } from '../../../src/score/midi-performance.js';
import { writeStandardMidi } from '../../../src/attachments/midi-writer.js';
import { readScoreOriginal, listScoreDrafts, readScoreDraft as readStoredScoreDraft } from '../../../src/storage/score-drafts.js';
import { saveScoreArtifact } from '../../../src/storage/score-artifacts.js';
import { setSessionArchived } from '../../../src/storage/sessions.js';
import { formatUiMessage } from '../../../src/i18n/ui-message.js';
import { withStorageTransaction } from '../../../src/storage/persistence.js';
import { interceptStoredWrites } from '../../storage/support/sqlite-fault-test-helpers.js';
import { channelUrl, connectScoreWindow, scoreWindowFixture, waitForScore } from './support/window-fixture.js';
import { annotatedScore } from '../../score/support/musicxml.js';
import { fragmentTuningProject } from '../../score/support/fragment-tuning.js';
import { clarinetLayoutProject, clarinetScore, mixedPitchBoundaryProject, transposingProject } from './support/transposing-score.js';

const pitchEdit = (noteId: string, step = 'F') => [{ type: 'set-pitch', noteId, pitch: { step, octave: 4 } }];
const selected = (state: ReturnType<Awaited<ReturnType<typeof createScoreWindowState>>['snapshot']>) => ({ draftId: state.draft.id, expectedRevision: state.workspace.document.revision });
const firstNote = (state: ReturnType<Awaited<ReturnType<typeof createScoreWindowState>>['snapshot']>) => inspectScoreDocument(state.workspace.document).notes[0]!.id;

test('MIDI control pages stay local to the requesting window and use its queued draft revision', async t => {
  const h = await scoreWindowFixture(t), channel = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
  const previous = await channel.call('state'); await h.bridge.ready;
  const bytes = Uint8Array.from(writeMidi({ header: { format: 0, numTracks: 1, ticksPerBeat: 480 }, tracks: [[
    { type: 'controller', deltaTime: 0, channel: 2, controllerType: 11, value: 72 },
    { type: 'noteOn', deltaTime: 0, channel: 2, noteNumber: 62, velocity: 81 },
    { type: 'controller', deltaTime: 120, channel: 2, controllerType: 11, value: 89 },
    { type: 'noteOff', deltaTime: 360, channel: 2, noteNumber: 62, velocity: 21 },
    { type: 'endOfTrack', deltaTime: 0 },
  ]] }));
  const before = await h.state.importFile('Wind.mid', bytes);
  await waitForScore(() => channel.messages.some(message => message.state?.draft.id === before.draft.id));
  const broadcasts = channel.messages.filter(message => !message.id).length;
  const request = { ...selected(before), layoutId: 'full-score', query: { channel: 3, offset: 1, limit: 1 } };
  const { midiControls: page } = await h.state.operate('midi_controls', request);
  assert.deepEqual(await h.state.trustedOperate('midi_controls', request), { midiControls: page });
  assert.deepEqual(await channel.call('midi_controls', request), { midiControls: page });
  assert.equal(page.total, 2);
  assert.deepEqual(page.events.map(event => [event.tick, event.control]), [[120, { kind: 'cc', controller: 11, value: 89 }]]);
  for (const changes of [
    { draftId: previous.draft.id }, { expectedRevision: before.draft.revision + 1 },
    { pitchView: 'written' }, { sourceId: 'foreign' }, { layoutId: 'desk' },
    { query: { trackId: page.trackId } }, { query: { limit: 65 } },
  ]) {
    const reply = await channel.request('midi_controls', { ...request, ...changes });
    assert.ok(reply.error);
    assert.equal(reply.state, undefined);
  }
  assert.equal(channel.messages.filter(message => !message.id).length, broadcasts);
  const edit = { type: 'remove-midi-control', groupId: page.groupId, trackId: page.trackId, eventId: page.events[0]!.eventId };
  const [saved, reread] = await Promise.all([
    channel.call('edit', { ...selected(before), edits: [edit] }),
    channel.call('midi_controls', { ...request, expectedRevision: request.expectedRevision + 1, query: {} }),
  ]);
  assert.equal(saved.saveState, 'saved');
  assert.deepEqual(reread.midiControls.events.map(event => event.tick), [0]);
  await assert.rejects(channel.call('midi_controls', request));
  const output = parseMidi(await h.state.exportMidi(selected(saved)));
  assert.deepEqual(output.tracks.flat().flatMap(e => e.type === 'controller' ? [e.value] : []), [72]);
  assert.deepEqual((await h.state.exportOriginal(saved.draft.id)).bytes, Buffer.from(bytes));
});

test('staff tuning RPC resolves the native position without updating or broadcasting window state', async t => {
  const h = await scoreWindowFixture(t), channel = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
  const previous = await channel.call('state'); await h.bridge.ready;
  const { owner, sourceId } = fragmentTuningProject();
  const before = await h.state.importFile('Guitar.musicxml', Buffer.from(exportScoreOwnerXml(owner)));
  await waitForScore(() => channel.messages.some(message => !message.id && message.state?.draft.id === before.draft.id));
  const broadcasts = channel.messages.filter(message => !message.id).length;
  const position = { partId: inspectScoreDocument(before.workspace.document).parts[0]!.id, measureIndex: 0, offset: '0', staff: 1 };
  const request = { ...selected(before), position, pitchView: 'concert' };
  const projected = (await channel.call('staff_tuning', request)).staffTuning!;
  const nativePosition = { ...position, partId: 'P', offset: '1' };
  assert.deepEqual(projected.position, position);
  assert.deepEqual(projected.source, { sourceId, position: nativePosition });
  assert.deepEqual(projected.capo, { value: 5, declaredHere: true });
  assert.deepEqual(projected.strings[1], { string: 2, pitch: { step: 'B', octave: 3 }, effectiveOpen: 64, declaredHere: false });
  assert.equal(projected.pitchView, 'concert');
  assert.equal(projected.documentRevision, before.workspace.document.revision);
  const direct = (await channel.call('staff_tuning', { ...request, sourceId, position: nativePosition })).staffTuning!;
  assert.deepEqual(direct.strings, projected.strings);
  for (const invalid of [
    { ...request, draftId: previous.draft.id }, { ...request, expectedRevision: request.expectedRevision + 1 },
    { ...request, sourceId: 'foreign' }, { ...request, sourceId, layoutId: 'full-score' },
    { ...request, position: { ...position, voice: '1' } }, { ...request, select: true },
  ]) {
    const reply = await channel.request('staff_tuning', invalid);
    assert.ok(reply.error);
    assert.equal(reply.state, undefined);
  }
  h.setAuthorityCheck(() => { throw new Error('Set changed'); });
  await assert.rejects(channel.call('staff_tuning', request));
  h.setAuthorityCheck(() => {});
  assert.deepEqual(h.state.snapshot(), before);
  assert.equal(channel.messages.filter(message => !message.id).length, broadcasts);
});

test('staff tuning RPC reads the accepted unsaved revision without retrying its save', async t => {
  const h = await scoreWindowFixture(t), channel = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
  await channel.call('state'); await h.bridge.ready;
  const before = await h.state.importFile('Guitar.musicxml', Buffer.from(annotatedScore));
  const position = { partId: 'P1', measureIndex: 1, offset: '0', staff: 1 };
  let writes = 0;
  const restore = interceptStoredWrites(t, { beforeWrite(write) {
    if (write.key.endsWith(`${before.draft.id}.jsonl`)) { writes++; throw new Error('Temporary draft storage failure'); }
  } });
  try {
    const edited = channel.request('edit', { ...selected(before), edits: [{ type: 'set-staff-tuning', position, capo: 2 }] });
    const read = channel.request('staff_tuning', { ...selected(before), expectedRevision: before.draft.revision + 1, position });
    const [failure, reply] = await Promise.all([edited, read]);
    assert.equal(failure.state?.saveState, 'unsaved');
    assert.equal(reply.error, undefined);
    assert.equal(reply.result?.saveState, 'unsaved');
    assert.deepEqual(reply.result?.staffTuning?.capo, { value: 2, declaredHere: true });
    assert.deepEqual(h.state.snapshot(), failure.state);
    assert.equal(writes, 1);
    assert.equal((await readScoreDraft(h.directory, h.session.id, before.draft.id)).document.revision, before.draft.revision);
  } finally { restore(); }
});

test('archived score reads revoke Live once and repeat refusals without broadcasting the score', async t => {
  const source = scoreEditFixture('arrangement', [{ pitch: 60, startTime: 0, duration: 1 }]);
  const h = await scoreWindowFixture(t, { initialClip: await captureWindowScoreClip(source.context, source.clip),
    live: { context: source.context, mutationQueue: new LiveMutationQueue(), interaction: { target: {} } as never, track: source.track } });
  const channel = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
  const initial = await channel.call('state'); await h.bridge.ready;
  const enabled = await channel.call('live_enable', selected(initial));
  assert.equal(enabled.live?.linked, true);
  const note = inspectScoreDocument(initial.workspace.document).notes.find(note => note.kind === 'pitched')!;
  const edited = await channel.call('edit', { ...selected(enabled), edits: pitchEdit(note.id, 'D') });
  await waitForScore(() => channel.messages.some(message => !message.id && message.state?.draft.revision === edited.draft.revision && message.state.live?.status === 'synced'));
  assert.equal(source.writes(), 1);
  assert.equal(source.clipData.notes[0]!.pitch, 62);

  await setSessionArchived(h.directory, h.session.id, true);
  const before = h.state.snapshot();
  const target = selected(before), position = { partId: note.partId, measureIndex: 0, offset: '0', staff: note.staff };
  const request = { ...target, position }, firstStart = channel.messages.length;
  const first = await channel.request('staff_tuning', request);
  const revoked = h.state.snapshot();
  assert.ok(first.error);
  assert.equal(first.state, undefined);
  assert.equal(revoked.sequence, before.sequence + 1);
  assert.equal(revoked.live?.linked, false);
  assert.equal(revoked.live?.status, 'offline');
  assert.deepEqual(channel.messages.slice(firstStart), [{ state: revoked }, first]);

  // The owner makes the same state request when reconciling a Session change.
  await assert.rejects(h.state.operate('state', {}), /owning Session is unavailable/);
  const offline = h.state.snapshot();
  await waitForScore(() => channel.messages.some(message => !message.id && message.state?.sequence === offline.sequence));
  const repeatStart = channel.messages.length;
  const repeated = [await channel.request('staff_tuning', request), await channel.request('staff_tuning', request)];
  const sourceRead = await channel.request('source_view', target);
  assert.ok(sourceRead.error);
  for (const reply of repeated) {
    assert.deepEqual(reply.error, first.error);
    assert.equal(reply.state, undefined);
    assert.equal(reply.result, undefined);
  }
  assert.deepEqual(channel.messages.slice(repeatStart), [...repeated, sourceRead]);
  assert.deepEqual(h.state.snapshot(), offline);

  await assert.rejects(channel.call('edit', { ...target, edits: pitchEdit(note.id, 'E') }), /owning Session is unavailable/);
  const stored = await readScoreDraft(h.directory, h.session.id, target.draftId);
  assert.equal(stored.document.revision, edited.draft.revision);
  assert.equal(inspectScoreDocument(stored.document).notes.find(value => value.id === note.id)!.midiPitch, 62);
  assert.equal(source.writes(), 1);
});

test('portable score opening carries its file pitch representation in both HTTP and the first window broadcast', async t => {
  const h = await scoreWindowFixture(t), channel = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
  const previous = await channel.call('state'); await h.bridge.ready;
  const xml = exportScoreOwnerXml(importScoreDocument(clarinetScore), undefined, 'concert');
  const url = new URL(h.bridge.url); url.pathname = '/import';
  const response = await fetch(url, { method: 'POST', body: xml, headers: {
    Origin: url.origin, 'Content-Type': 'application/octet-stream', 'X-Score-Filename': 'Clarinet.musicxml',
  } });
  assert.equal(response.status, 200);
  const imported = await response.json() as ReturnType<typeof h.state.snapshot>;
  const newDraftBroadcast = () => channel.messages.find(message => !message.id && message.state?.draft.id === imported.draft.id)?.state;
  await waitForScore(() => !!newDraftBroadcast());
  const first = newDraftBroadcast()!;
  assert.notEqual(imported.draft.id, previous.draft.id);
  assert.equal(first.workspace.openingPitchView, 'concert');
  assert.deepEqual(first, imported);
  assert.equal(imported.workspace.document.pitchView, 'written');
  const before = h.state.snapshot(), count = channel.messages.filter(message => !message.id).length;
  const midiBefore = await h.state.exportMidi(selected(imported));
  const requested = await channel.call('source_view', { ...selected(imported), pitchView: 'concert' });
  assert.equal(requested.workspace.document.pitchView, 'concert');
  assert.deepEqual(inspectScoreDocument(requested.workspace.document).notes[0]!.pitch, { step: 'C', octave: 4 });
  await assert.rejects(channel.call('source_view', { ...selected(imported), pitchView: 'sounding' }));
  for (const format of ['musicxml', 'mxl'] as const) {
    url.pathname = `/export/${format}`;
    const result = await fetch(url, { method: 'POST', headers: { Origin: url.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...selected(imported), layoutId: 'full-score', pitchView: 'concert' }) });
    assert.equal(result.status, 200);
    const output = importScoreFile(new Uint8Array(await result.arrayBuffer()), `Clarinet.${format}`);
    assert.deepEqual(inspectScoreDocument(output).notes[0]!.pitch, { step: 'C', octave: 4 });
    assert.equal(inspectScoreDocument(scoreOwnerView(importPortableScore(output))).notes[0]!.pitch!.step, 'D');
  }
  assert.deepEqual(await h.state.exportMidi(selected(imported)), midiBefore);
  await assert.rejects(h.state.exportMidi({ ...selected(imported), pitchView: 'concert' }));
  assert.deepEqual((await h.state.exportOriginal(imported.draft.id)).bytes, Buffer.from(xml));
  assert.deepEqual(h.state.snapshot(), before);
  assert.equal(channel.messages.filter(message => !message.id).length, count);
});

test('opening a project outside both full-score pitch ranges preserves the current window and original', async t => {
  const h = await scoreWindowFixture(t), channel = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
  await channel.call('state'); await h.bridge.ready;
  const original = Buffer.from(clarinetScore);
  const initial = await h.state.importFile('Clarinet.musicxml', original);
  const changed = await channel.call('edit', { ...selected(initial), edits: pitchEdit('clarinet', 'E') });
  const draftIds = (await listScoreDrafts(h.directory, h.session.id)).map(draft => draft.id);
  const owner = mixedPitchBoundaryProject();
  const diagnostic = /Written: Note \S*concert-limit .*Concert: Note \S*written-limit /;
  const artifact = await saveScoreArtifact(h.directory, h.session.id, { document: owner, label: 'Wind duet', source: { kind: 'editor' } });
  const denied = await channel.request('open_artifact', { artifactId: artifact.id });
  assert.match(formatUiMessage(denied.error!), diagnostic);
  assert.deepEqual(denied.state!.draft, changed.draft);
  assert.deepEqual(denied.state!.workspace, changed.workspace);
  assert.deepEqual((await listScoreDrafts(h.directory, h.session.id)).map(draft => draft.id), draftIds);
  assert.deepEqual((await h.state.exportOriginal(changed.draft.id)).bytes, original);
  const undone = await channel.call('history', { ...selected(changed), direction: 'undo' });
  assert.equal(undone.draft.id, changed.draft.id);
  assert.equal(inspectScoreDocument(undone.workspace.document).notes[0]!.midiPitch, 60);
});

for (const scenario of ['unplaced', 'cropped'] as const) test(`the current ${scenario} MusicXML export restores its source graph and original bytes`, async t => {
  const h = await scoreWindowFixture(t), channel = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
  await channel.call('state'); await h.bridge.ready;
  const file = `${scenario}-source.musicxml`;
  const bytes = Buffer.from(exportScoreOwnerXml(transposingProject(scenario)));
  const url = new URL(h.bridge.url); url.pathname = '/import';
  const response = await fetch(url, { method: 'POST', body: Uint8Array.from(bytes), headers: {
    Origin: url.origin, 'Content-Type': 'application/octet-stream', 'X-Score-Filename': file,
  } });
  const received = await response.json();
  assert.equal(response.status, 200, JSON.stringify(received.error));
  const imported = received as ReturnType<typeof h.state.snapshot>;
  const expectedNotes = scenario === 'unplaced' ? [10] : [10, 62];
  assert.equal(imported.workspace.document.pitchView, 'written');
  assert.deepEqual(inspectScoreDocument(imported.workspace.document).notes.flatMap(note => note.pitch ? [note.midiPitch] : []), expectedNotes);
  const { document } = await readStoredScoreDraft(h.directory, h.session.id, imported.draft.id);
  assert.ok(document.version === 3);
  assert.equal(document.sources.length, 2);
  assert.equal(document.occurrences.length, scenario === 'unplaced' ? 1 : 2);
  const retained = document.sources[1]!;
  const occurrence = document.occurrences.find(item => item.sourceId === retained.id);
  if (scenario === 'cropped') assert.deepEqual([occurrence?.sourceStart, occurrence?.sourceEnd], ['1', '2']);
  else assert.equal(occurrence, undefined);
  const source = await channel.call('source_view', { ...selected(imported), sourceId: retained.id });
  assert.equal(inspectScoreDocument(source.workspace.document).notes.find(note => note.id === 'concert-limit')!.midiPitch, 12);
  assert.deepEqual((await h.state.exportOriginal(imported.draft.id)).bytes, bytes);
  const reexported = await h.state.exportFile(selected(imported), 'musicxml');
  assert.deepEqual(importPortableScore(importScoreFile(reexported, file)), document);
  const artifact = await saveScoreArtifact(h.directory, h.session.id, { document, label: 'Wind duet', source: { kind: 'editor' } });
  const opened = await channel.call('open_artifact', { artifactId: artifact.id });
  assert.deepEqual((await readStoredScoreDraft(h.directory, h.session.id, opened.draft.id)).document, document);
  assert.equal(opened.workspace.document.pitchView, 'written');
});

test('a hidden out-of-range part leaves the selected layout readable, editable and exportable', async t => {
  const h = await scoreWindowFixture(t), channel = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
  await channel.call('state'); await h.bridge.ready;
  const owner = clarinetLayoutProject(), layoutId = owner.layouts![0]!.id;
  const artifact = await saveScoreArtifact(h.directory, h.session.id, { document: owner, label: 'Clarinet solo', source: { kind: 'editor' } });
  const opened = await channel.call('open_artifact', { artifactId: artifact.id });
  assert.equal(opened.workspace.document.pitchView, 'concert');
  const base = h.state.snapshot(), broadcasts = channel.messages.filter(message => !message.id).length;
  const notes = (document: { xml: string }) => inspectScoreDocument(document).notes.filter(note => note.pitch);
  assert.equal(notes(base.workspace.document).length, 2);
  const query = { ...selected(opened), layoutId };
  const written = await channel.call('source_view', { ...query, pitchView: 'written' });
  assert.equal(written.workspace.document.pitchView, 'written');
  assert.deepEqual(notes(written.workspace.document).map(note => [note.pitch!.step, note.midiPitch]), [['D', 60]]);
  assert.equal((await channel.call('source_view', query)).workspace.document.pitchView, 'written');
  await assert.rejects(channel.call('source_view', { ...query, sourceId: owner.sources[0]!.id }));
  await assert.rejects(channel.call('source_view', { ...query, layoutId: 'missing' }));
  await assert.rejects(channel.call('source_view', { ...query, expectedRevision: query.expectedRevision + 1 }));
  assert.deepEqual(h.state.snapshot(), base);
  assert.equal(channel.messages.filter(message => !message.id).length, broadcasts);

  const url = new URL(h.bridge.url); const headers = { Origin: url.origin, 'Content-Type': 'application/json' };
  for (const route of ['view', 'musicxml', 'mxl']) {
    url.pathname = `/export/${route}`;
    const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ ...query, pitchView: 'written' }) });
    assert.equal(response.status, 200);
    const file = route === 'view' ? Buffer.from((await response.json()).xml) : new Uint8Array(await response.arrayBuffer());
    const doc = importScoreFile(file, route === 'mxl' ? 'solo.mxl' : 'solo.musicxml');
    assert.deepEqual(notes(doc).map(note => [note.pitch!.step, note.midiPitch]), [['D', 60]]);
  }

  const noteId = notes(written.workspace.document)[0]!.id, edits = pitchEdit(noteId, 'E');
  const hiddenId = notes(base.workspace.document).find(note => note.id !== noteId)!.id;
  await assert.rejects(channel.call('edit', { ...query, pitchView: 'written', edits: pitchEdit(hiddenId, 'E') }));
  const after = await channel.call('edit', { ...query, pitchView: 'written', edits });
  assert.equal(after.workspace.document.pitchView, 'concert');
  assert.deepEqual(notes(after.workspace.document).map(note => note.midiPitch), [62, 12]);
  const checked = await channel.call('source_view', { ...selected(after), layoutId });
  assert.deepEqual(notes(checked.workspace.document).map(note => [note.pitch!.step, note.midiPitch]), [['E', 62]]);
});

test('real score socket correlates edits and history with persisted drafts and refresh retains its owner', async t => {
  const h = await scoreWindowFixture(t), channel = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
  const initial = await channel.call('state'); await h.bridge.ready;
  const noteId = firstNote(initial), draftId = initial.draft.id;
  const edited = await channel.call('edit', { ...selected(initial), edits: pitchEdit(noteId) });
  assert.equal(edited.saveState, 'saved'); assert.equal(edited.workspace.canUndo, true);
  const saved = await readScoreDraft(h.directory, h.session.id, draftId);
  assert.equal(inspectScoreDocument(saved.document).notes[0]!.midiPitch, 65);
  assert.equal(saved.summary.revision, edited.workspace.document.revision);
  assert.ok(channel.messages.some(message => !message.id && message.state?.draft.revision === saved.summary.revision));
  const closed = once(channel.socket, 'close'); channel.socket.close(); await closed;
  const refreshed = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
  const retained = await refreshed.call('state');
  assert.equal(retained.draft.id, draftId); assert.equal(retained.workspace.canUndo, true);
  const undone = await refreshed.call('history', { ...selected(retained), direction: 'undo' });
  assert.equal(inspectScoreDocument(undone.workspace.document).notes[0]!.kind, 'rest');
  assert.equal((await readScoreDraft(h.directory, h.session.id, draftId)).document.xml, undone.workspace.document.xml);
  const replaced = once(refreshed.socket, 'close');
  const replacement = await connectScoreWindow(h.bridge.url, h.configuration.instanceId); await replaced;
  assert.equal((await replacement.call('state')).draft.id, draftId);
  assert.equal((await listScoreDrafts(h.directory, h.session.id)).length, 1);
});

test('HTTP and socket admission reject foreign authority and malformed envelopes without edits', async t => {
  const h = await scoreWindowFixture(t), before = h.state.snapshot();
  const wrongToken = new URL(h.bridge.url); wrongToken.searchParams.set('token', 'wrong');
  assert.equal((await fetch(wrongToken)).status, 403);
  const extraQuery = new URL(h.bridge.url); extraQuery.searchParams.set('sessionId', h.session.id);
  assert.equal((await fetch(extraQuery)).status, 403);
  const foreignHost = await new Promise<number | undefined>((resolve, reject) => {
    const req = request(h.bridge.url, { headers: { Host: 'foreign.example' } }, response => { response.resume(); resolve(response.statusCode); }); req.on('error', reject); req.end();
  });
  assert.equal(foreignHost, 403);
  for (const [url, origin] of [[channelUrl(h.bridge.url), 'https://foreign.example'], [channelUrl(wrongToken.href), new URL(h.bridge.url).origin]] as const) {
    const socket = new WebSocket(url, { origin });
    await new Promise<void>((resolve, reject) => { socket.once('error', () => resolve()); socket.once('open', () => reject(new Error('Unauthorized socket opened'))); });
  }
  for (const envelope of [
    { id: '1', instanceId: 'foreign', method: 'edit', params: { ...selected(before), edits: pitchEdit(firstNote(before)) } },
    { id: '1', instanceId: h.configuration.instanceId, method: 'state', params: {}, sessionId: h.session.id },
    { id: 1, instanceId: h.configuration.instanceId, method: 'state', params: {} },
    '{',
  ]) {
    const channel = await connectScoreWindow(h.bridge.url, h.configuration.instanceId), closed = once(channel.socket, 'close');
    channel.socket.send(typeof envelope === 'string' ? envelope : JSON.stringify(envelope));
    assert.equal((await closed)[0], 1008);
  }
  assert.deepEqual(h.state.snapshot(), before);
  assert.equal((await readScoreDraft(h.directory, h.session.id, before.draft.id)).document.revision, 0);
});

test('actual MIDI upload retains its original while invalid imports preserve the active score', async t => {
  const h = await scoreWindowFixture(t);
  const bytes = Buffer.from(writeStandardMidi({ midiFile: { version: 1, ticksPerQuarterNote: 960, globalEvents: [] }, durationBeats: 4, tracks: [{ name: 'Piano', channel: 1, notes: [{ pitch: 60, startTime: 0, duration: 1, velocity: 90 }] }] }));
  const url = new URL(h.bridge.url); url.pathname = '/import';
  const headers = { Origin: url.origin, 'Content-Type': 'application/octet-stream', 'X-Score-Filename': encodeURIComponent('Piano 🎵.mid') };
  for (const override of [{ Origin: 'https://foreign.example' }, { Origin: '' }]) {
    assert.equal((await fetch(url, { method: 'POST', headers: { ...headers, ...override }, body: bytes })).status, 403);
  }
  assert.equal((await listScoreDrafts(h.directory, h.session.id)).length, 1);
  const imported = await fetch(url, { method: 'POST', headers, body: bytes }); assert.equal(imported.status, 200);
  const snapshot = await imported.json() as ReturnType<typeof h.state.snapshot>;
  const original = await readScoreOriginal(h.directory, h.session.id, snapshot.draft.id);
  assert.deepEqual(original!.bytes, Buffer.from(bytes)); assert.equal(original!.metadata.name, 'Piano 🎵.mid');
  assert.equal(inspectScoreDocument(snapshot.workspace.document).notes.some(note => note.midiPitch === 60), true);
  assert.deepEqual(Object.keys(snapshot.workspace.document).sort(), ['format', 'pitchView', 'revision', 'version', 'xml']);
  const stored = (await readScoreDraft(h.directory, h.session.id, snapshot.draft.id)).document;
  assert.deepEqual(midiGroup(stored).performance, parseMidiPerformance(bytes));
  for (const [name, body] of [['empty.xml', Buffer.alloc(0)], ['invalid.xml', Buffer.from('<score-partwise/>')]] as const) {
    const invalid = await fetch(url, { method: 'POST', headers: { ...headers, 'X-Score-Filename': name }, body });
    assert.equal(invalid.status, 400); const reply = await invalid.json() as { state: typeof snapshot };
    assert.equal(reply.state.draft.id, snapshot.draft.id); assert.equal(reply.state.workspace.document.xml, snapshot.workspace.document.xml);
  }
  const invalidName = await fetch(url, { method: 'POST', headers: { ...headers, 'X-Score-Filename': '%' }, body: bytes });
  assert.equal(invalidName.status, 400);
  assert.equal((await listScoreDrafts(h.directory, h.session.id)).length, 2);
});

test('MIDI download admits only the authenticated selected revision and returns a decodable file', async t => {
  const h = await scoreWindowFixture(t), initial = h.state.snapshot();
  const edited = await h.state.operate('edit', { ...selected(initial), edits: pitchEdit(firstNote(initial)) });
  const beforeExport = h.state.snapshot();
  const url = new URL(h.bridge.url); url.pathname = '/export/midi';
  const headers = { Origin: url.origin, 'Content-Type': 'application/json' };
  const body = JSON.stringify(selected(edited));
  for (const origin of ['', 'https://foreign.example']) {
    assert.equal((await fetch(url, { method: 'POST', headers: { ...headers, Origin: origin }, body })).status, 403);
  }
  const wrongToken = new URL(url); wrongToken.searchParams.set('token', 'wrong');
  assert.equal((await fetch(wrongToken, { method: 'POST', headers, body })).status, 403);
  const result = await fetch(url, { method: 'POST', headers, body });
  assert.equal(result.status, 200); assert.equal(result.headers.get('content-type'), 'audio/midi');
  const bytes = new Uint8Array(await result.arrayBuffer()), parsed = parseMidi(bytes);
  assert.deepEqual(parsed.tracks.flat().filter(event => event.type === 'noteOn').map(event => event.noteNumber), [65]);
  assert.equal(Number(result.headers.get('content-length')), bytes.byteLength);
  for (const invalid of [JSON.stringify(selected(initial)), JSON.stringify({ ...selected(edited), bytes: [] }), 'x'.repeat(4097)]) {
    assert.equal((await fetch(url, { method: 'POST', headers, body: invalid })).status, 400);
  }
  assert.equal((await fetch(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'text/plain' }, body })).status, 400);
  assert.deepEqual(h.state.snapshot(), beforeExport);
});

test('original download preserves imported XML bytes and its filename after notation edits', async t => {
  const h = await scoreWindowFixture(t), bytes = Buffer.from(annotatedScore);
  const imported = await h.state.importFile('原谱.XML', bytes);
  await h.state.operate('edit', { ...selected(imported), edits: pitchEdit('melody') });
  const before = h.state.snapshot();
  const url = new URL(h.bridge.url); url.pathname = `/original/${imported.draft.id}`;
  const response = await fetch(url);
  assert.equal(response.status, 200); assert.equal(response.headers.get('x-score-format'), 'musicxml');
  assert.equal(decodeURIComponent(response.headers.get('x-score-filename')!), '原谱.XML');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes); assert.deepEqual(h.state.snapshot(), before);
  const wrong = new URL(url); wrong.searchParams.set('token', 'foreign'); assert.equal((await fetch(wrong)).status, 403);
  const stale = new URL(url); stale.pathname = '/original/other_draft'; assert.equal((await fetch(stale)).status, 400);
  await h.state.operate('create', { title: 'New', parts: ['piano'], measures: 1, meter: { beats: 4, beatType: 4 } });
  assert.equal((await fetch(url)).status, 400);
});

test('abandoning a MIDI download cancels its projection without closing the editor', async t => {
  const h = await scoreWindowFixture(t), entered = Promise.withResolvers<void>(), aborted = Promise.withResolvers<void>();
  const hook = t.mock.method(h.state, 'exportMidi', async (_input: unknown, signal?: AbortSignal) => {
    entered.resolve();
    await new Promise<void>((_resolve, reject) => signal!.addEventListener('abort', () => { aborted.resolve(); reject(signal!.reason); }, { once: true }));
    return new Uint8Array();
  });
  const url = new URL(h.bridge.url); url.pathname = '/export/midi';
  const controller = new AbortController();
  const rejected = assert.rejects(fetch(url, { method: 'POST', headers: { Origin: url.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(selected(h.state.snapshot())), signal: controller.signal }), { name: 'AbortError' });
  await entered.promise; controller.abort(); await rejected; await aborted.promise; hook.mock.restore();
  assert.equal((await fetch(h.bridge.url)).status, 200);
});

test('notation download selects the same layout and pitch view without packaging performance backing', async t => {
  const h = await scoreWindowFixture(t);
  const midi = writeStandardMidi({ midiFile: { version: 1, ticksPerQuarterNote: 960, globalEvents: [] }, durationBeats: 4, tracks: [{ name: 'Rhythm', channel: 1, notes: [{ pitch: 72, startTime: 0.13, duration: 1.37, velocity: 77 }] }] });
  const imported = await h.state.importFile('Rhythm.mid', midi);
  const project = await h.state.importFile('Clarinet.musicxml', Buffer.from(clarinetScore), selected(imported));
  const clarinet = inspectScoreDocument(project.workspace.document).parts.find(part => part.name === 'B-flat Clarinet')!;
  const layoutId = 'clarinet-layout';
  const measureSpacing = [{ partId: clarinet.id, measureIndex: 0, percent: 150 }];
  const pageOverrides = [{ pageNumber: 2, paper: 'letter', orientation: 'landscape', margins: { left: 8, top: 12, right: 8, bottom: 15 } }];
  const current = await h.state.operate('edit', { ...selected(project), edits: [{ type: 'set-layout',
    layout: { id: layoutId, name: 'Clarinet', partIds: [clarinet.id], frontMatter: { cover: true }, pageOverrides, measureSpacing } }] });
  const url = new URL(h.bridge.url), headers = { Origin: url.origin, 'Content-Type': 'application/json' };
  const post = (route: string, params: unknown, origin = url.origin) => {
    url.pathname = `/export/${route}`;
    return fetch(url, { method: 'POST', headers: { ...headers, Origin: origin }, body: JSON.stringify(params) });
  };
  const read = async (route: string, layoutId: string) => {
    const response = await post(route, { ...selected(current), layoutId, pitchView: 'concert' });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), route === 'view' ? 'application/json' : 'application/vnd.recordare.musicxml+xml');
    const bytes = new Uint8Array(await response.arrayBuffer());
    assert.equal(bytes.byteLength, Number(response.headers.get('content-length')));
    if (route === 'view') {
      const { xml, ...settings } = JSON.parse(new TextDecoder().decode(bytes));
      assert.deepEqual(settings, layoutId === 'full-score' ? {} : { frontMatter: { cover: true }, pageOverrides, measureSpacing });
      return importScoreFile(Buffer.from(xml), 'score.musicxml');
    }
    return importScoreFile(bytes, 'score.musicxml');
  };
  const part = await read('view', layoutId);
  const partIndex = inspectScoreDocument(part);
  assert.deepEqual(partIndex.parts.map(part => part.id), [clarinet.id]);
  const note = partIndex.notes.find(note => note.kind === 'pitched')!;
  assert.deepEqual([note.pitch, note.midiPitch], [{ step: 'C', octave: 4 }, 60]);

  const view = await read('view', 'full-score'), portable = await read('musicxml', 'full-score');
  const visibleNotes = (document: typeof view) => inspectScoreDocument(document).notes.map(({ pitch, midiPitch }) => [pitch, midiPitch]);
  assert.deepEqual(visibleNotes(view), visibleNotes(portable));
  const importedView = importPortableScore(view), importedPortable = importPortableScore(portable);
  assert.ok(importedView.version === 2);
  assert.deepEqual(importedView.groups, []);
  assert.ok(importedPortable.version === 3);
  const performance = importedPortable.sources.flatMap(source => source.document.groups).find(group => group.kind === 'midi');
  assert.ok(performance);
  assert.deepEqual(performance.performance, parseMidiPerformance(midi));

  for (const params of [selected(project), { ...selected(current), layoutId: 'absent' }, { ...selected(current), pitchView: 'sounding' }]) {
    assert.equal((await post('view', params)).status, 400);
  }
  assert.equal((await post('view', selected(current), 'https://foreign.example')).status, 403);
  assert.deepEqual(h.state.snapshot(), current);
});

test('an orchestral excerpt accepts the complete set of project part addresses', async t => {
  const h = await scoreWindowFixture(t);
  const score = createScoreDocument({ title: 'Tutti', meter: { beats: 4, beatType: 4 }, measures: 2,
    parts: Array.from({ length: 80 }, (_, i) => ({ id: 'winds-' + i, name: 'Wind ' + i, presetId: 'flute' })) });
  const current = await h.state.importFile('Orchestra.musicxml', Buffer.from(exportScoreOwnerXml(projectFromLeaf(score))));
  const partIds = inspectScoreDocument(current.workspace.document).parts.map(part => part.id);
  const url = new URL(h.bridge.url); url.pathname = '/export/view';
  const response = await fetch(url, { method: 'POST', headers: { Origin: url.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...selected(current), layoutId: 'full-score', excerpt: { first: 0, last: 0, partIds } }) });
  assert.equal(response.status, 200);
  const printed = inspectScoreDocument(importScoreDocument((await response.json()).xml));
  assert.deepEqual(printed.parts.map(part => part.id), partIds);
  assert.ok(printed.parts.every(part => part.measures.length === 1));
});

test('disconnecting a notation download cancels its wait behind an admitted edit', async t => {
  const h = await scoreWindowFixture(t), before = h.state.snapshot();
  const locked = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>();
  const lock = withStorageTransaction(h.directory, async () => { locked.resolve(); await release.promise; });
  await locked.promise;
  const edit = h.state.operate('edit', { ...selected(before), edits: pitchEdit(firstNote(before)) });
  const exportView = h.state.exportNotationView.bind(h.state);
  let error: unknown;
  const hook = t.mock.method(h.state, 'exportNotationView', async (...args: Parameters<typeof exportView>) => {
    entered.resolve();
    try { return await exportView(...args); }
    catch (reason) { error = reason; throw reason; }
  });
  const url = new URL(h.bridge.url); url.pathname = '/export/view';
  const controller = new AbortController();
  try {
    const disconnected = assert.rejects(fetch(url, { method: 'POST', headers: { Origin: url.origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...selected(before), pitchView: 'concert' }), signal: controller.signal }), { name: 'AbortError' });
    await Promise.race([entered.promise, disconnected]); controller.abort(); await disconnected;
    await waitForScore(() => error instanceof Error && error.name === 'AbortError', 'Notation export retained its wait after disconnect');
  } finally { hook.mock.restore(); release.resolve(); await lock; }
  assert.equal((await edit).draft.revision, before.draft.revision + 1);
  assert.equal((await fetch(h.bridge.url)).status, 200);
});

test('accepted unsaved notation remains exportable when Session storage cannot be read', async t => {
  const h = await scoreWindowFixture(t), channel = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
  const initial = await channel.call('state');
  const restoreWrites = interceptStoredWrites(t, { beforeWrite(write) {
    if (write.key.includes('/drafts/')) throw new Error('Draft write unavailable');
  } });
  let unsaved: ReturnType<typeof h.state.snapshot>;
  try {
    const failed = await channel.request('edit', { ...selected(initial), edits: pitchEdit(firstNote(initial)) });
    assert.ok(failed.error); unsaved = failed.state!;
  } finally { restoreWrites(); }
  assert.equal(unsaved.saveState, 'unsaved');
  assert.equal(unsaved.draft.revision, initial.draft.revision + 1);
  const originalRead = StatementSync.prototype.get;
  const unavailable = t.mock.method(StatementSync.prototype, 'get', function (this: StatementSync, ...args: Parameters<typeof originalRead>) {
    if (args.some(arg => String(arg).endsWith('sessions.json'))) throw new Error('Session read unavailable');
    return Reflect.apply(originalRead, this, args);
  });
  const url = new URL(h.bridge.url), headers = { Origin: url.origin, 'Content-Type': 'application/json' };
  try {
    for (const route of ['view', 'musicxml']) {
      url.pathname = `/export/${route}`;
      const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ ...selected(unsaved), layoutId: 'full-score', pitchView: 'concert' }) });
      assert.equal(response.status, 200);
      const bytes = route === 'view' ? Buffer.from((await response.json()).xml) : new Uint8Array(await response.arrayBuffer());
      const document = importScoreFile(bytes, 'Recovered.musicxml');
      assert.equal(inspectScoreDocument(document).notes[0]!.midiPitch, 65);
    }
  } finally { unavailable.mock.restore(); }
  assert.deepEqual(h.state.snapshot(), unsaved);
  assert.equal((await readScoreDraft(h.directory, h.session.id, unsaved.draft.id)).document.revision, initial.draft.revision);
});

test('stale edits and concurrent owners preserve the stored winner and recover by reload', async t => {
  const h = await scoreWindowFixture(t), channel = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
  const initial = await channel.call('state'), noteId = firstNote(initial);
  const other = await createScoreWindowState({ ...h.options, changed() {} }); t.after(() => other.close());
  const winner = await other.operate('edit', { ...selected(initial), edits: pitchEdit(noteId, 'G') });
  const lost = await channel.request('edit', { ...selected(initial), edits: pitchEdit(noteId, 'F') });
  assert.match(formatUiMessage(lost.error!), /Another window changed/); assert.equal(lost.state!.saveState, 'unsaved');
  assert.equal(inspectScoreDocument((await readScoreDraft(h.directory, h.session.id, initial.draft.id)).document).notes[0]!.midiPitch, 67);
  const reloaded = await channel.call('reload', { draftId: initial.draft.id });
  assert.equal(reloaded.workspace.document.xml, winner.workspace.document.xml); assert.equal(reloaded.saveState, 'saved');
  const changed = await channel.call('edit', { ...selected(reloaded), edits: pitchEdit(noteId, 'A') });
  const stale = await channel.request('edit', { ...selected(reloaded), edits: pitchEdit(noteId, 'B') });
  assert.ok(stale.error);
  assert.equal(stale.state!.workspace.document.xml, changed.workspace.document.xml);
});

test('bridge close drains a mutation admitted to saving and closes its socket and listener', async t => {
  const h = await scoreWindowFixture(t), channel = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
  const initial = await channel.call('state'), closed = once(channel.socket, 'close');
  let closing: Promise<void> | undefined;
  interceptStoredWrites(t, { beforeWrite(write) { if (write.key.endsWith(`${initial.draft.id}.jsonl`)) closing ??= h.bridge.close(); } });
  const operation = channel.call('edit', { ...selected(initial), edits: pitchEdit(firstNote(initial)) });
  const saved = await operation; assert.equal(saved.saveState, 'saved');
  await closed; assert.ok(closing); await closing; await h.bridge.closed;
  assert.equal(inspectScoreDocument((await readScoreDraft(h.directory, h.session.id, initial.draft.id)).document).notes[0]!.midiPitch, 65);
  await assert.rejects(fetch(h.bridge.url));
});

// The client close event can precede the server's disconnect handler. Advance
// the fake clock only after the server has retired the connection.
async function disconnectEditor(t: TestContext, state: Awaited<ReturnType<typeof createScoreWindowState>>, socket: WebSocket) {
  const retired = Promise.withResolvers<void>();
  const revoke = state.revokeLive.bind(state);
  const observed = t.mock.method(state, 'revokeLive', () => { revoke(); retired.resolve(); });
  try {
    const closed = once(socket, 'close');
    socket.terminate();
    await Promise.all([closed, retired.promise]);
  } finally { observed.mock.restore(); }
}

test('unadmitted startup and disconnected editor release their listener at their deadlines', async t => {
  const h = await scoreWindowFixture(t);
  const unopened = await createScoreWindowState({ ...h.options, changed() {} });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const startup = await startScoreWindowBridge({ state: unopened, sessionId: h.session.id, native: false });
  t.after(() => startup.close());
  let startupClosed = false; void startup.closed.then(() => { startupClosed = true; });
  t.mock.timers.tick(29_999); await Promise.resolve(); assert.equal(startupClosed, false);
  t.mock.timers.tick(1); await startup.closed; await assert.rejects(startup.ready, /closed/);
  t.mock.timers.reset();
  const channel = await connectScoreWindow(h.bridge.url, h.configuration.instanceId); await channel.call('state');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await disconnectEditor(t, h.state, channel.socket);
  let editorClosed = false; void h.bridge.closed.then(() => { editorClosed = true; });
  t.mock.timers.tick(14_999); await Promise.resolve(); assert.equal(editorClosed, false);
  t.mock.timers.tick(1); await h.bridge.closed;
  t.mock.timers.reset();
  await assert.rejects(fetch(h.bridge.url)); await assert.rejects(fetch(startup.url));
});

test('failed idle cleanup retains a dirty owner for same-URL reconnect and save retry', async t => {
  const h = await scoreWindowFixture(t), channel = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
  const initial = await channel.call('state'), cleanupAttempt = Promise.withResolvers<void>();
  let fail = true, writes = 0, closed = false;
  void h.bridge.closed.then(() => { closed = true; });
  const restore = interceptStoredWrites(t, { beforeWrite(write) {
    if (fail && write.key.includes('/drafts/')) {
      if (++writes >= 2) cleanupAttempt.resolve();
      throw new Error('Fixture score save failed');
    }
  } });
  try {
    const failed = await channel.request('edit', { ...selected(initial), edits: pitchEdit(firstNote(initial)) });
    assert.ok(failed.error); assert.equal(failed.state!.saveState, 'unsaved');
    assert.equal((await readScoreDraft(h.directory, h.session.id, initial.draft.id)).document.revision, 0);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    await disconnectEditor(t, h.state, channel.socket);
    t.mock.timers.tick(15_000); await cleanupAttempt.promise;
    await assert.rejects(h.bridge.close(), /Fixture score save failed/);
    assert.equal(closed, false);
    t.mock.timers.reset();
    const refreshed = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
    const retained = await refreshed.call('state');
    assert.equal(retained.draft.id, initial.draft.id); assert.equal(retained.saveState, 'unsaved');
    assert.equal(inspectScoreDocument(retained.workspace.document).notes[0]!.midiPitch, 65);
    fail = false;
    const saved = await refreshed.call('save', selected(retained));
    assert.equal(saved.saveState, 'saved');
    assert.equal(inspectScoreDocument((await readScoreDraft(h.directory, h.session.id, initial.draft.id)).document).notes[0]!.midiPitch, 65);
  } finally { restore(); t.mock.timers.reset(); }
});

test('a delayed state result from a disconnected client preserves its idle cleanup deadline', async t => {
  const h = await scoreWindowFixture(t), channel = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
  await channel.call('state');
  const held = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>(), completed = Promise.withResolvers<void>();
  const storage = withStorageTransaction(h.directory, async () => { held.resolve(); await release.promise; });
  await held.promise;
  const operate = h.state.trustedOperate;
  const hook = t.mock.method(h.state, 'trustedOperate', (method: string, params: unknown) => {
    const result = operate(method, params);
    if (method === 'state') { entered.resolve(); return result.finally(() => completed.resolve()); }
    return result;
  });
  let closed = false; void h.bridge.closed.then(() => { closed = true; });
  try {
    const result = channel.call('state'); const rejected = assert.rejects(result, /socket closed/);
    await entered.promise;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    await disconnectEditor(t, h.state, channel.socket); await rejected;
    release.resolve(); await storage; await completed.promise; await setImmediate();
    t.mock.timers.tick(15_000); t.mock.timers.reset();
    await waitForScore(() => closed, 'Late disconnected state reply cancelled the idle cleanup deadline');
    await assert.rejects(fetch(h.bridge.url));
  } finally { release.resolve(); await storage; hook.mock.restore(); t.mock.timers.reset(); }
});

for (const replacement of ['disconnect', 'takeover'] as const) test(`queued old-connection enable and local edit remain unpublished after ${replacement}`, async t => {
  const source = scoreEditFixture('arrangement', [{ pitch: 60, startTime: 0, duration: 1 }]);
  const h = await scoreWindowFixture(t, { initialClip: await captureWindowScoreClip(source.context, source.clip),
    live: { context: source.context, mutationQueue: new LiveMutationQueue(), interaction: { target: {} } as never, track: source.track } });
  const old = await connectScoreWindow(h.bridge.url, h.configuration.instanceId); const initial = await old.call('state'); await h.bridge.ready;
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const held = withStorageTransaction(h.directory, async () => { entered.resolve(); await release.promise; }); await entered.promise;
  const earlierRead = h.state.operate('state', {});
  const admitted = Promise.withResolvers<void>(), operate = h.state.trustedOperate;
  const hook = t.mock.method(h.state, 'trustedOperate', (method: string, params: unknown, assertConnection?: () => void) => {
    const work = operate(method, params, assertConnection); if (method === 'edit') admitted.resolve(); return work;
  });
  const enabling = old.call('live_enable', selected(initial)).catch(() => undefined);
  const localEdit = old.call('edit', { ...selected(initial), edits: pitchEdit(firstNote(initial), 'D') }).catch(() => undefined);
  let next: Awaited<ReturnType<typeof connectScoreWindow>> | undefined;
  try {
    await admitted.promise;
    if (replacement === 'disconnect') { const disconnected = once(old.socket, 'close'); old.socket.terminate(); await disconnected; }
    next = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
    const nextRead = next.call('state');
    release.resolve(); await held; await earlierRead; await enabling; await localEdit;
    const retained = await nextRead;
    assert.equal(retained.live?.linked, false);
    assert.equal(retained.saveState, 'saved'); assert.deepEqual(retained.workspace, initial.workspace);
    assert.equal((await readScoreDraft(h.directory, h.session.id, initial.draft.id)).document.revision, initial.workspace.document.revision);
    await next.call('edit', { ...selected(retained), edits: pitchEdit(firstNote(retained), 'E') });
    await h.bridge.close(); assert.equal(source.writes(), 0);
  } finally { release.resolve(); await held; await earlierRead.catch(() => {}); hook.mock.restore(); next?.socket.terminate(); old.socket.terminate(); }
});

test('connection retirement after the setter starts preserves its exact durable result', async t => {
  const source = scoreEditFixture('arrangement', [{ pitch: 60, startTime: 0, duration: 1 }]);
  const h = await scoreWindowFixture(t, { initialClip: await captureWindowScoreClip(source.context, source.clip),
    live: { context: source.context, mutationQueue: new LiveMutationQueue(), interaction: { target: {} } as never, track: source.track } });
  const old = await connectScoreWindow(h.bridge.url, h.configuration.instanceId); const initial = await old.call('state'); await h.bridge.ready;
  await old.call('live_enable', selected(initial));
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let held: Promise<void> | undefined;
  source.setWrite(notes => {
    source.clipData.notes = notes;
    held = withStorageTransaction(h.directory, async () => { entered.resolve(); await release.promise; });
    old.socket.terminate();
  });
  let next: Awaited<ReturnType<typeof connectScoreWindow>> | undefined;
  try {
    const existing = inspectScoreDocument(initial.workspace.document).notes.find(note => note.kind === 'pitched')!;
    await old.call('edit', { ...selected(initial), edits: pitchEdit(existing.id, 'D') });
    await entered.promise; await waitForScore(() => !h.state.snapshot().live?.linked);
    next = await connectScoreWindow(h.bridge.url, h.configuration.instanceId); const refreshed = next.call('state');
    release.resolve(); await held; await refreshed;
    await h.bridge.close();
    const saved = await readScoreLiveRecord(h.directory, h.session.id, initial.draft.id);
    assert.equal(saved!.pending, undefined); assert.equal(saved!.receipts.length, 1);
    assert.equal(saved!.receipts[0]!.status, 'applied'); assert.equal(saved!.receipts[0]!.eventRecorded, true);
    assert.equal(source.writes(), 1); assert.equal(source.clipData.notes[0]!.pitch, 62);
  } finally { release.resolve(); await held; next?.socket.terminate(); old.socket.terminate(); }
});

test('score socket bounds clipboard frames and preserves large ordinary responses', async t => {
  const h = await scoreWindowFixture(t), channel = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
  t.after(() => channel.socket.terminate());
  const initial = await channel.call('state'); await h.bridge.ready;
  const base = h.state.trustedOperate.bind(h.state);
  let text = 'x'.repeat(1024 * 1024 - 1024);
  const mock = t.mock.method(h.state, 'trustedOperate', (method: string, params: unknown, authority?: () => void) => method === 'clipboard_prepare'
    ? Promise.resolve({ ...h.state.snapshot(), clipboard: { text } }) : base(method, params, authority));
  const args = { ...selected(initial), noteIds: [firstNote(initial)], anchorNoteId: firstNote(initial) };
  const near = await channel.request('clipboard_prepare', args);
  assert.equal((near.result as unknown as { text: string }).text.length, text.length);
  text = 'x'.repeat(1024 * 1024);
  const oversized = await channel.request('clipboard_prepare', args);
  assert.ok(oversized.error);
  mock.mock.restore();
  for (const method of ['clipboard_inspect', 'clipboard_paste']) {
    const params = { ...selected(initial), target: { partId: 'P1', measureIndex: 0, offset: '0', voice: '1', staff: 1 }, text: '🎼'.repeat(261900) };
    const wire = Buffer.byteLength(JSON.stringify({ id: '999', instanceId: h.configuration.instanceId, method, params }));
    assert.ok(wire < 1024 * 1024 && wire > 1024 * 1024 - 2048);
    assert.ok((await channel.request(method, params)).error);
    assert.equal((await channel.call('state')).workspace.document.revision, initial.workspace.document.revision);
  }
  const large = { ...h.state.snapshot(), workspace: { ...h.state.snapshot().workspace, document: { ...h.state.snapshot().workspace.document, xml: 'x'.repeat(1024 * 1024 + 1) } } };
  const stateMock = t.mock.method(h.state, 'trustedOperate', (method: string, params: unknown, authority?: () => void) => method === 'state' ? Promise.resolve(large) : base(method, params, authority));
  assert.equal((await channel.call('state')).workspace.document.xml.length, 1024 * 1024 + 1);
  stateMock.mock.restore();
  assert.equal((await channel.call('state')).workspace.document.revision, initial.workspace.document.revision);
  const closed = once(channel.socket, 'close');
  channel.socket.send(JSON.stringify({ id: '9999', instanceId: h.configuration.instanceId, method: 'clipboard_paste', params: { ...selected(initial), text: '🎼'.repeat(262144), target: { partId: 'P1', measureIndex: 0, offset: '0', voice: '1', staff: 1 } } }));
  await closed;
  const reconnected = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
  t.after(() => reconnected.socket.terminate());
  assert.equal((await reconnected.call('state')).workspace.document.revision, initial.workspace.document.revision);
});

test('standalone MIDI HTTP export retains the same located score diagnostic and current revision', async t => {
  const h = await scoreWindowFixture(t);
  const xml = '<score-partwise><part-list><score-part id="P"><part-name>Flute</part-name></score-part></part-list><part id="P"><measure number="A"><sound fine="3.5"/></measure></part></score-partwise>';
  const state = await h.state.importFile('jump.musicxml', Buffer.from(xml));
  const url = new URL(h.bridge.url); url.pathname = '/export/midi';
  const response = await fetch(url, { method: 'POST', headers: { Origin: url.origin, 'Content-Type': 'application/json' }, body: JSON.stringify(selected(state)) });
  assert.equal(response.status, 400); assert.match(response.headers.get('content-type')!, /application\/json/);
  const body = await response.json() as { error: import('../../../src/i18n/ui-message.js').UiMessage; state: typeof state };
  assert.equal(formatUiMessage(body.error), 'Part Flute (P), measure A, beat offset 0: This Fine duration (3.5) is not yet supported. Export MusicXML to preserve it.');
  assert.equal(body.state.workspace.document.revision, state.workspace.document.revision);
  assert.deepEqual(h.state.snapshot(), state);
});

test('binary append keeps both source files on one versioned score and exports both independently edited parts', async t => {
  const h = await scoreWindowFixture(t), page = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
  t.after(() => page.socket.terminate());
  const url = new URL(h.bridge.url), headers = { Origin: url.origin, 'Content-Type': 'application/octet-stream' };
  const upload = async (path: string, name: string, bytes: Buffer, revision?: number, id?: string) => {
    url.pathname = path;
    return fetch(url, { method: 'POST', body: Uint8Array.from(bytes), headers: { ...headers, 'X-Score-Filename': encodeURIComponent(name),
      ...(revision !== undefined ? { 'X-Score-Draft': id!, 'X-Score-Revision': String(revision) } : {}) } });
  };
  const midi = Buffer.from(writeStandardMidi({ midiFile: { version: 1, ticksPerQuarterNote: 960, globalEvents: [] }, durationBeats: 6, tracks: [{ name: 'Keys', channel: 1, notes: [{ pitch: 60, startTime: 0.1, duration: .83, velocity: 74 }] }] }));
  const imported = await upload('/import', 'Music.mid', midi); assert.equal(imported.status, 200);
  const first = h.state.snapshot(), id = first.draft.id;
  const common = inspectScoreDocument(first.workspace.document).notes.find(n => n.kind === 'pitched')!;
  const xml = '<score-partwise><work><work-title>Voice</work-title></work><part-list><score-part id="' + common.partId + '"><part-name>Song</part-name></score-part></part-list><part id="' + common.partId + '"><measure number="1"><attributes><divisions>1</divisions><key><fifths>-2</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>F</sign><line>4</line></clef></attributes><direction><direction-type><words>dolce</words></direction-type></direction><note id="' + common.id + '"><pitch><step>E</step><octave>3</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type><lyric><text>春</text></lyric></note><note><rest/><duration>3</duration><voice>1</voice></note></measure></part></score-partwise>';
  const { zipSync, strToU8 } = await import('fflate/browser');
  const mxl = Buffer.from(zipSync({ 'META-INF/container.xml': strToU8('<container><rootfiles><rootfile full-path="main.xml"/></rootfiles></container>'), 'main.xml': strToU8(xml) }));
  assert.equal((await upload('/append', 'bad.mxl', Buffer.from('bad'), 0, id)).status, 400);
  assert.equal((await upload('/append', 'Music.mxl', mxl, 0, id)).status, 200);
  assert.equal((await upload('/append', 'Music.mxl', mxl, 0, id)).status, 400);
  const project = h.state.snapshot(); assert.equal(project.draft.id, id);
  assert.deepEqual(inspectScoreDocument(project.workspace.document).parts.map(p => p.name), ['Keys', 'Song']);
  const [keys, song] = project.workspace.sources!;
  const read = async (sourceId: string, expectedRevision: number) => (await page.call('source_view', { draftId: id, expectedRevision, sourceId })).workspace.document;
  assert.equal(inspectScoreDocument(await read(song!.id, 1)).notes.find(n => n.id === common.id)!.midiPitch, 52);
  await page.call('edit', { draftId: id, expectedRevision: 1, sourceId: song!.id, edits: [{ type: 'set-pitch', noteId: common.id, pitch: { step: 'F', octave: 3 } }] });
  assert.equal(inspectScoreDocument(await read(keys!.id, 2)).notes.find(n => n.id === common.id)!.midiPitch, 60);
  const exported = await h.state.exportMidi({ draftId: id, expectedRevision: 2 });
  const { performanceNotes, parseMidiPerformance } = await import('../../../src/score/midi-performance.js');
  const perf = parseMidiPerformance(exported), notes = performanceNotes(perf);
  assert.deepEqual(notes.map(n => n.pitch).sort(), [53, 60]);
  const key = notes.find(n => n.pitch === 60)!;
  assert.deepEqual([key.startTick, key.endTick].map(tick => tick * 960 / perf.ticksPerQuarterNote), [96, 893]);
  assert.equal(Math.max(...perf.tracks.flatMap(track => track.events.map(event => event.tick))) / perf.ticksPerQuarterNote, 6);
  await page.call('history', { draftId: id, expectedRevision: 2, direction: 'undo' });
  assert.equal(inspectScoreDocument(await read(song!.id, 3)).notes.find(n => n.id === common.id)!.midiPitch, 52);
  for (const item of project.draft.originals!) {
    url.pathname = '/original/' + id + '/' + item.id;
    const original = await fetch(url); assert.equal(original.status, 200);
    assert.deepEqual(Buffer.from(await original.arrayBuffer()), item.metadata.name === 'Music.mid' ? midi : mxl);
  }
  const saved = await page.call('publish', { draftId: id, expectedRevision: 3 });
  const { readScoreArtifactOriginal } = await import('../../../src/storage/score-artifacts.js');
  const { libraryScoreOriginal } = await import('../../../src/storage/material-library.js');
  const favorite = await h.state.operate('favorite', { draftId: id, expectedRevision: 3 });
  for (const item of project.draft.originals!) {
    const expected = item.metadata.name === 'Music.mid' ? midi : mxl;
    assert.deepEqual((await readScoreArtifactOriginal(h.directory, h.session.id, saved.draft.published!.id, undefined, item.id))?.bytes, expected);
    assert.deepEqual((await libraryScoreOriginal(h.directory, favorite.favoriteId!, new AbortController().signal, item.id))?.bytes, expected);
  }
  await page.call('reload', { draftId: id });
  assert.deepEqual((await page.call('state')).workspace, h.state.snapshot().workspace);
  const portable = await h.state.exportFile({ draftId: id, expectedRevision: 3 }, 'musicxml');
  const copy = await upload('/import', 'Project.musicxml', Buffer.from(portable)); assert.equal(copy.status, 200);
  const importedProject = h.state.snapshot();
  assert.deepEqual(importedProject.workspace.sources?.map(s => s.id), [keys!.id, song!.id]);
  url.pathname = '/original/' + importedProject.draft.id + '/' + project.draft.originals![1]!.id;
  assert.equal((await fetch(url)).status, 400);
});


test('MXL download binds the selected revision and layout while preserving the imported original', async t => {
  const h = await scoreWindowFixture(t);
  const score = createScoreDocument({ title: '合奏', parts: [{ id: 'V', name: 'Violin', presetId: 'violin' }, { id: 'C', name: 'Cello', presetId: 'cello' }], measures: 2, meter: { beats: 3, beatType: 4 } });
  const original = Buffer.from(score.xml), imported = await h.state.importFile('ensemble.musicxml', original);
  await h.state.operate('edit', { ...selected(imported), edits: [{ type: 'set-layout', layout: { id: 'cello', name: '大提琴', partIds: ['C'] } }] });
  const before = h.state.snapshot(), url = new URL(h.bridge.url); url.pathname = '/export/mxl';
  const headers = { Origin: url.origin, 'Content-Type': 'application/json' };
  for (const [layoutId, parts] of [['cello', ['C']], ['full-score', ['V', 'C']]] as const) {
    const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ ...selected(before), layoutId }) });
    assert.equal(response.status, 200); assert.equal(response.headers.get('content-type'), 'application/vnd.recordare.musicxml');
    const bytes = new Uint8Array(await response.arrayBuffer());
    assert.equal(Number(response.headers.get('content-length')), bytes.byteLength);
    const reopened = importPortableScore(importScoreFile(bytes, 'ensemble.mxl'));
    assert.deepEqual(inspectScoreDocument(scoreOwnerView(reopened)).parts.map(part => part.id), parts);
  }
  for (const params of [selected(imported), { ...selected(before), layoutId: 'missing' }, { ...selected(before), bytes: [] }])
    assert.equal((await fetch(url, { method: 'POST', headers, body: JSON.stringify(params) })).status, 400);
  assert.equal((await fetch(url, { method: 'POST', headers: { ...headers, Origin: 'https://foreign.example' }, body: JSON.stringify(selected(before)) })).status, 403);
  const wrongToken = new URL(url); wrongToken.searchParams.set('token', 'wrong');
  assert.equal((await fetch(wrongToken, { method: 'POST', headers, body: JSON.stringify(selected(before)) })).status, 403);
  assert.deepEqual(h.state.snapshot(), before);
  assert.deepEqual((await readScoreOriginal(h.directory, h.session.id, before.draft.id))!.bytes, original);
});

test('the window downloads a named MIDI part at the admitted revision and preserves the source and history', async t => {
  const h = await scoreWindowFixture(t);
  const bytes = Uint8Array.from(writeMidi({header:{format:0,numTracks:1,ticksPerBeat:480},tracks:[[
    {type:'noteOn',deltaTime:11,channel:2,noteNumber:62,velocity:81},{type:'noteOn',deltaTime:1,channel:3,noteNumber:71,velocity:98},
    {type:'noteOff',deltaTime:449,channel:2,noteNumber:62,velocity:21},{type:'noteOff',deltaTime:1,channel:3,noteNumber:71,velocity:12},{type:'endOfTrack',deltaTime:18},
  ]]}));
  const opened = await h.state.importFile('Duet.mid',bytes);
  const before = await h.state.operate('edit',{...selected(opened),edits:[{type:'set-layout',layout:{id:'solo',name:'Solo',partIds:['P2']}}]});
  const url = new URL(h.bridge.url); url.pathname='/export/midi';
  const fetchPart = (params:Record<string,unknown>) => fetch(url,{method:'POST',headers:{Origin:url.origin,'Content-Type':'application/json'},body:JSON.stringify({...selected(before),...params})});
  const response = await fetchPart({layoutId:'solo'});
  assert.equal(response.status,200);
  const output = parseMidi(new Uint8Array(await response.arrayBuffer()));
  assert.deepEqual(output.tracks.flat().flatMap(e=>e.type==='noteOn'?[[e.noteNumber,e.velocity,e.channel]]:[]),[[71,98,3]]);
  for (const invalid of [{layoutId:'missing'}, {layoutId:'solo',pitchView:'written'}, {layoutId:'solo',expectedRevision:0}]) {
    assert.equal((await fetchPart(invalid)).status,400);
  }
  const cancel = new AbortController(); cancel.abort();
  await assert.rejects(h.state.exportMidi({...selected(before),layoutId:'solo'}, cancel.signal),{name:'AbortError'});
  assert.deepEqual(h.state.snapshot(),before);
  assert.deepEqual((await h.state.exportOriginal(before.draft.id)).bytes,Buffer.from(bytes));
});

test('track form replies carry only the draft revision and track choices over the socket',async t=>{
  const host=scorePublicationHost(),track=await host.song.createMidiTrack();track.name='Piano';
  const h=await scoreWindowFixture(t,{live:{context:host.context,mutationQueue:new LiveMutationQueue(),interaction:{target:{}} as never}});
  const channel=await connectScoreWindow(h.bridge.url,h.configuration.instanceId);t.after(()=>channel.socket.terminate());
  await channel.call('state');await h.bridge.ready;
  const measures=Array.from({length:32},(_,m)=>'<measure number="'+(m+1)+'">'+(m===0?'<attributes><divisions>2</divisions></attributes>':'')+
    Array.from({length:8},(_,n)=>'<note id="n'+m+'x'+n+'"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><type>eighth</type></note>').join('')+'</measure>').join('');
  const state=await h.state.importFile('Piano.musicxml',Buffer.from('<score-partwise><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1">'+measures+'</part></score-partwise>'));
  await waitForScore(()=>channel.messages.some(message=>message.state?.draft.id===state.draft.id));
  const form={...selected(state),partId:'P1',layoutId:'full-score'}, broadcasts=channel.messages.filter(m=>!m.id).length;
  const wire=new Map<string,Buffer>();
  channel.socket.on('message',(bytes:Buffer)=>{const msg=JSON.parse(bytes.toString());if(msg.id)wire.set(msg.id,bytes);});
  const read=await channel.request('live_publish_tracks',form);
  const check=(id:string)=>{
    const bytes=wire.get(id)!;
    const result=JSON.parse(bytes.toString()).result as import('../../../src/ui/score-state.js').ScoreTrackFormReply;
    assert.deepEqual(result,{...selected(state),publicationTracks:result.publicationTracks});
    return {result,bytes:bytes.byteLength};
  };
  const list=check(read.id!),token=list.result.publicationTracks.choices[0]!.token;
  const save=await channel.request('live_publish_binding',{...form,token}),saved=check(save.id!);
  assert.equal(saved.result.publicationTracks.saved?.choiceToken,saved.result.publicationTracks.choices[0]!.token);
  assert.equal(channel.messages.filter(m=>!m.id).length,broadcasts);
  assert.deepEqual(host.writes,{create:0,name:0,notes:0});
  const stale=await channel.request('live_publish_tracks',{...form,expectedRevision:form.expectedRevision+1});
  assert.ok(stale.error);assert.equal(stale.state?.draft.id,state.draft.id);
  t.diagnostic('32 measures, 256 notes, 1 track. WebSocket bytes: read '+list.bytes+', save '+saved.bytes);
});

test('Lane form errors stay compact while current-editor revision conflicts refresh the actual snapshot', async t => {
  const host = await takeLanePublicationHost();
  const h = await scoreWindowFixture(t, {live: {context: host.context, mutationQueue: new LiveMutationQueue(), interaction: {target: {}} as never}});
  await h.state.importFile('Larger.musicxml', Buffer.from(score(Array.from({length: 128}, (_, i) => playedNote('bass-' + i)).join(''))));
  const channel = await connectScoreWindow(h.bridge.url, h.configuration.instanceId); t.after(() => channel.socket.terminate());
  await channel.call('state'); await h.bridge.ready;
  const initial = h.state.snapshot(), form = {...selected(initial), partId: 'P2', layoutId: 'full-score'};
  const tracks = (await channel.request('live_publish_tracks', form)).result as unknown as import('../../../src/ui/score-state.js').ScoreTrackFormReply;
  const token = tracks.publicationTracks.choices[0]!.token;
  const ok = await channel.request('live_publish_lanes', {...form, token});
  assert.deepEqual(Object.keys(ok.result!).sort(), ['draftId','expectedRevision','publicationLanes']);
  await channel.call('live_publish_tracks', form);
  const expired = await channel.request('live_publish_lanes', {...form, token});
  const binding = await channel.request('live_publish_binding', {...form, token});
  assert.ok(expired.error); assert.ok(binding.error);
  assert.equal(expired.state, undefined); assert.equal(binding.state, undefined);
  assert.deepEqual(Object.keys(expired).sort(), ['error','id']);
  assert.deepEqual(expired.error, binding.error);
  const changed = await channel.call('edit', {...selected(initial), edits: [{type: 'set-pitch', noteId: 'bass-0', pitch: {step: 'G', octave: 4}}]});
  const conflict = await channel.request('live_publish_lanes', {...form, token});
  assert.ok(conflict.error); assert.equal(conflict.state?.draft.revision, changed.draft.revision);
  assert.equal(conflict.state?.workspace.document.xml, changed.workspace.document.xml);
  assert.notEqual(conflict.state?.workspace.document.xml, initial.workspace.document.xml);
  assert.deepEqual(host.writes, {create: 0, name: 0, notes: 0});
  t.diagnostic(JSON.stringify({successBytes: Buffer.byteLength(JSON.stringify(ok)), expiredBytes: Buffer.byteLength(JSON.stringify(expired)),
    storedRevision: changed.draft.revision, refreshedRevision: conflict.state?.draft.revision}));
});

test('a peer revision conflict reports a reload without labeling the old window snapshot as current', async t => {
  const host = await takeLanePublicationHost();
  const h = await scoreWindowFixture(t, {live: {context: host.context, mutationQueue: new LiveMutationQueue(), interaction: {target: {}} as never}});
  await h.state.importFile('Duo.musicxml', Buffer.from(score(playedNote('bass'))));
  const channel = await connectScoreWindow(h.bridge.url, h.configuration.instanceId); t.after(() => channel.socket.terminate());
  await channel.call('state'); await h.bridge.ready;
  const initial = h.state.snapshot(), form = {...selected(initial), partId: 'P2', layoutId: 'full-score'};
  const tracks = (await channel.request('live_publish_tracks', form)).result as unknown as import('../../../src/ui/score-state.js').ScoreTrackFormReply;
  const {changed: _changed, ...peerOptions} = h.options;
  const peer = await createScoreWindowState({...peerOptions, source: {kind: 'draft', id: initial.draft.id}});
  t.after(() => peer.close());
  await peer.operate('edit', {...selected(initial), edits: [{type: 'set-pitch', noteId: 'bass', pitch: {step: 'G', octave: 4}}]});
  assert.equal((await readStoredScoreDraft(h.directory, h.session.id, initial.draft.id)).document.revision, 1);
  const rejected = await channel.request('live_publish_lanes', {...form, token: tracks.publicationTracks.choices[0]!.token});
  assert.ok(rejected.error); assert.equal(rejected.result, undefined); assert.equal(rejected.state, undefined);
  assert.equal(h.state.snapshot().draft.revision, 0);
  const reloaded = await channel.call('reload', {draftId: initial.draft.id});
  assert.equal(reloaded.draft.revision, 1);
  const currentForm = {...form, ...selected(reloaded)};
  const current = (await channel.request('live_publish_tracks', currentForm)).result as unknown as import('../../../src/ui/score-state.js').ScoreTrackFormReply;
  const lanes = (await channel.request('live_publish_lanes', {...currentForm, token: current.publicationTracks.choices[0]!.token})).result as unknown as import('../../../src/ui/score-state.js').ScoreLaneFormReply;
  assert.equal(lanes.expectedRevision, 1); assert.equal(lanes.publicationLanes.length, 2);
  assert.deepEqual(host.writes, {create: 0, name: 0, notes: 0});
});

test('an occupied Arrangement range returns its user diagnostic through the socket and retry choices preserve the exact track', async t => {
  const host = scorePublicationHost(), first = await host.song.createMidiTrack(), selectedTrack = await host.song.createMidiTrack();
  first.name = selectedTrack.name = 'Lead';
  const clip = await selectedTrack.createMidiClip(32, 4); clip.name = 'Piano';
  const before = {...host.writes};
  const h = await scoreWindowFixture(t, {live:{context:host.context,mutationQueue:new LiveMutationQueue(),interaction:{target:{}} as never}});
  const channel = await connectScoreWindow(h.bridge.url,h.configuration.instanceId);t.after(()=>channel.socket.terminate());
  const state = await channel.call('state');await h.bridge.ready;
  const partId=inspectScoreDocument(state.workspace.document).parts[0]!.id;
  const form={...selected(state),partId,layoutId:'full-score'};
  const tracks=async()=>((await channel.request('live_publish_tracks',form)).result as unknown as import('../../../src/ui/score-state.js').ScoreTrackFormReply).publicationTracks;
  const params=(token:string,startBeat:number)=>({...selected(state),layoutId:'full-score',partIds:[partId],startBeat,destination:{kind:'arrangement-track',token}});
  const firstChoice=(await tracks()).choices[1]!.token;
  await assert.rejects(h.state.trustedOperate('live_publish_prepare',params(firstChoice,32)),error=>{
    assert.ok(error instanceof Error);t.diagnostic('state error: '+error.message);return /not empty/.test(error.message);
  });
  const used=(await tracks()).choices[1]!.token;
  const blocked=await channel.request('live_publish_prepare',params(used,32));
  assert.ok(blocked.error);t.diagnostic('bridge error: '+JSON.stringify(blocked.error));
  assert.match(formatUiMessage(blocked.error),/not empty.*32.*Piano/);
  const retry=blocked.trackRetry!;
  assert.equal(retry.tracks.saved,undefined);assert.notEqual(retry.selectedToken,used);
  assert.deepEqual(retry.tracks.choices.map(c=>[c.trackName,c.trackIndex]),[['Lead',0],['Lead',1]]);
  assert.equal(retry.tracks.choices[1]!.token,retry.selectedToken);
  const prepared=await channel.call('live_publish_prepare',params(retry.selectedToken,36));
  const preview=prepared.live!.preview!;
  assert.equal(preview.arrangementDestination!.trackIndex,1);
  assert.deepEqual(host.writes,before);
  const added=await selectedTrack.createMidiClip(37,1);added.name='Later occupant';
  const changed={...host.writes};
  const confirm={...selected(state),token:preview.token};
  const refused=await channel.request('live_confirm_project',confirm);
  assert.ok(refused.error);assert.match(formatUiMessage(refused.error),/not empty.*36.*Later occupant/);
  assert.equal(refused.trackRetry,undefined);assert.deepEqual(host.writes,changed);
  await assert.rejects(channel.call('live_confirm_project',confirm));
  for(const spent of [used,retry.selectedToken]){
    const rejected=await channel.request('live_publish_prepare',params(spent,64));
    assert.ok(rejected.error);assert.match(formatUiMessage(rejected.error),/current MIDI track/);assert.equal(rejected.trackRetry,undefined);
  }
  assert.deepEqual(host.writes,changed);
  const fresh=(await tracks()).choices[1]!.token;
  const next=await channel.call('live_publish_prepare',params(fresh,64));
  await channel.call('live_confirm_project',{...selected(state),token:next.live!.preview!.token});
  assert.deepEqual([first.arrangementClips.length,selectedTrack.arrangementClips.map(c=>c.startTime)],[0,[32,37,64]]);
  assert.deepEqual(host.writes,{create:changed.create+1,name:changed.name+1,notes:changed.notes+1});
});

test('full-score reads retain front matter and an imported part opens on its own layout', async t => {
  const h = await scoreWindowFixture(t);
  const score = createScoreDocument({ title: 'Piano and Flute', measures: 2, meter: {beats:4, beatType:4},
    parts: [{id:'K', presetId:'piano'}, {id:'F', presetId:'flute'}] });
  const full = {cover:true, blankPages:1} as const, solo = {blankPages:2} as const;
  score.layouts = [{id:'full-score',name:'Full score',frontMatter:full},{id:'solo',name:'Flute',partIds:['F'],frontMatter:solo}];
  const opened = await h.state.importFile('duo.musicxml', Buffer.from(exportScoreOwnerXml(score)));
  const read = await h.state.trustedOperate('source_view', selected(opened));
  assert.deepEqual(opened.workspace.document.frontMatter, full);
  assert.deepEqual(read.workspace.document.frontMatter, full);
  assert.equal(opened.workspace.openingLayoutId, undefined);
  const part = await h.state.importFile('flute.musicxml', Buffer.from(exportScoreOwnerXml(score,'solo')));
  assert.equal(part.workspace.openingLayoutId, 'solo');
  const exported = await h.state.exportNotationView({ ...selected(part),layoutId:part.workspace.openingLayoutId },false);
  assert.deepEqual(exported.workspace.document.frontMatter, solo);
  const removed = await h.state.operate('edit',{...selected(part), edits:[{type:'remove-layout',layoutId:'solo'}]});
  assert.equal(removed.workspace.openingLayoutId, undefined);
  assert.equal(removed.workspace.document.frontMatter, undefined);
});
