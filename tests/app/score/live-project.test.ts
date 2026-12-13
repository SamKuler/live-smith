import { twoNotePhrase } from '../../score/support/musicxml.js';
import { event, midiBytes, noteTrack } from '../../attachments/support/midi-test-helpers.js';
import { StatementSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ClipSlot, MidiClip, MidiTrack, type Clip, type NoteDescription } from '@ableton-extensions/sdk';
import { parseMidiPerformance, performanceNotes } from '../../../src/score/midi-performance.js';
import { inspectScoreDocument } from '../../../src/score/document.js';
import type { ScoreArrangementEdit, ScoreEdit } from '../../../src/score/types.js';
import { waitForScore } from './support/window-fixture.js';
import { createScoreWindowState } from '../../../src/app/score/window-state.js';
import { captureWindowScoreClip } from '../../../src/app/score/live-window.js';
import { LiveMutationQueue } from '../../../src/app/live-mutation-queue.js';
import { publishSessionEditScopesChange } from '../../../src/app/session/session-edit-scope-events.js';
import { updateSession, createSession, restoreSession } from '../../../src/storage/sessions.js';
import { interceptStoredWrites } from '../../storage/support/sqlite-fault-test-helpers.js';
import { readScoreDraft } from '../../../src/storage/score-drafts.js';
import { readProjectClipLedger } from '../../../src/storage/score-live-project.js';
import { scoreEditFixture } from '../../live/support/score-edit.test-harness.js';

async function fixture(t: test.TestContext, notes?: NoteDescription[], clipRange?: { startMarker: number; endMarker: number; loopStart: number; loopEnd: number; looping: boolean }) {
  const host = scoreEditFixture('arrangement', notes ?? [{ pitch: 60, startTime: 0, duration: 1, velocity: 87, probability: 0.8 }]);
  Object.assign(host.clipData, clipRange);
  const otherTrack = { ...host.trackData, handle: { id: 92n }, name: 'Strings', arrangementClips: [] as Clip<'1.0.0'>[], clipSlots: [], takeLanes: [] };
  const track = host.object(MidiTrack.prototype, otherTrack); host.songData.tracks.push(track);
  const other = { ...host.clipData, handle: { id: 95n }, parent: track, startTime: 20, endTime: 28,
    notes: [{ pitch: 67, startTime: 0.25, duration: 1, velocity: 70, selected: true }] as NoteDescription[] };
  const clip = host.object(MidiClip.prototype, other); otherTrack.arrangementClips.push(clip);
  let writes = 0, groups = 0;
  let setter = (notes: NoteDescription[]) => { other.notes = notes; };
  Object.defineProperty(clip, 'notes', { configurable: true, get: () => other.notes, set: (notes: NoteDescription[]) => { writes++; setter(notes); } });
  Object.defineProperty(host.context, 'withinTransaction', { value: (fn: () => unknown) => { groups++; return fn(); } });
  const directory = await mkdtemp(join(tmpdir(), 'score-live-project-'));
  const session = await createSession(directory, { title: 'Score', projectKey: 'score', scope: { kind: 'selection', identity: 'set', label: 'Set' } });
  const queue = new LiveMutationQueue(), options = { storageDirectory: directory, sessionId: session.id, projectKey: 'score',
    live: { context: host.context, mutationQueue: queue, interaction: { target: {} } as never, track: host.track } };
  const window = await createScoreWindowState({ ...options, initialClip: await captureWindowScoreClip(host.context, host.clip) });
  t.after(async () => { await window.close(); await rm(directory, { recursive: true, force: true }); });
  const params = () => ({ draftId: window.snapshot().draft.id, expectedRevision: window.snapshot().draft.revision });
  const choices = (await window.trustedOperate('live_list', {})).liveClips!;
  assert.deepEqual(choices.map(choice => [choice.trackName, choice.name]), [['Lead', 'Phrase'], ['Strings', 'Phrase']]);
  const original = params();
  const project = await window.trustedOperate('live_append', { ...original, token: choices[1]!.token });
  assert.equal(project.draft.id, original.draftId);
  const ledger = () => readProjectClipLedger(directory, session.id, original.draftId, { projectKey: 'score' });
  return { host, window, options, params, project, ledger, other, queue, groups: () => groups, writes: () => writes, setWrite(fn: typeof setter) { setter = fn; } };
}
test('same-draft capture keeps exact cross-track sources through a cold reopen and portable copies open offline', async t => {
  const h = await fixture(t);
  const targets = (await h.ledger())!.targets;
  assert.deepEqual(targets.map(target => [target.baseline.identity.clip, target.projectBeat, target.baseline.snapshot.startMarker]), [['5', 0, -0.5], ['95', 4, -0.5]]);
  assert.deepEqual(h.project.workspace.sources!.map(s => s.id), targets.map(t => t.sourceId));
  const portable = await h.window.exportFile(h.params(), 'musicxml');
  await h.window.close();
  const reopened = await createScoreWindowState(h.options); t.after(() => reopened.close());
  assert.equal(reopened.snapshot().draft.id, h.params().draftId);
  assert.deepEqual(reopened.snapshot().live!.sources?.map(source => source.available), [true, true]);
  assert.equal(reopened.snapshot().live!.linked, false);
  const copy = await reopened.importFile('Copy.musicxml', portable);
  assert.equal(copy.live?.canLink, undefined); assert.equal(copy.live?.sources, undefined);
  assert.deepEqual([h.host.writes(), h.writes(), h.host.setters()], [0, 0, 0]);
});

function update(h: Awaited<ReturnType<typeof fixture>>, steps: ('C' | 'D' | 'E' | 'F' | 'G' | 'A')[]) {
  const pitched = inspectScoreDocument(h.window.snapshot().workspace.document).notes.filter(note => note.kind === 'pitched');
  const parts = [...new Set(pitched.map(note => note.partId))];
  const edits = steps.map((step, index) => ({ type: 'set-pitch', noteId: pitched.find(note => note.partId === parts[index])!.id, pitch: { step, octave: 4 } }));
  return h.window.trustedOperate('edit', { ...h.params(), edits });
}
async function status(h: Awaited<ReturnType<typeof fixture>>, expected: string) {
  await waitForScore(() => h.window.snapshot().live?.status === expected, JSON.stringify(h.window.snapshot().live));
}

async function linkedPassage(t: test.TestContext, notes: NoteDescription[]) {
  const h = await fixture(t, structuredClone(notes), { startMarker: 0, endMarker: 8, loopStart: 0, loopEnd: 8, looping: false });
  const target = (await h.ledger())!.targets[0]!;
  const params = () => ({ ...h.params(), sourceId: target.sourceId });
  const read = async () => {
    const source = await h.window.trustedOperate('source_view', { ...params(), pitchView: 'concert' });
    return inspectScoreDocument(source.workspace.document).notes.filter(n => n.kind === 'pitched').sort((a, b) => a.midiPitch! - b.midiPitch!);
  };
  const before = await read();
  const position = { partId: before[0]!.partId, measureIndex: 0, offset: '1', staff: 1 };
  const midi = async () => parseMidiPerformance(await h.window.exportFile(h.params(), 'midi'));
  await h.window.trustedOperate('live_enable', h.params());
  const edit = async (command: ScoreEdit) => {
    await h.window.trustedOperate('edit', { ...params(), edits: [command] });
    await status(h, 'synced');
  };
  const undo = async () => {
    await h.window.trustedOperate('history', { ...params(), direction: 'undo' });
    await status(h, 'synced');
  };
  return { ...h, target, position, before, read, midi, edit, undo };
}

test('a linked ossia mutes only its passage and undo restores the original captured notes, including prior mutes', async t => {
  const notes = [
    { pitch: 60, startTime: 0, duration: 1, velocity: 84 },
    { pitch: 64, startTime: 1, duration: 1, velocity: 91.25, releaseVelocity: 28.5, probability: 0.75, selected: true, muted: false },
    { pitch: 69, startTime: 2, duration: 1, velocity: 78, muted: true },
  ];
  const h = await linkedPassage(t, notes);
  const pitches = async () => performanceNotes(await h.midi()).map(n => n.pitch).sort((a, b) => a - b);
  assert.deepEqual(await pitches(), [60, 64, 67]);
  await h.edit({ type: 'set-staff-role', position: h.position, role: 'ossia', size: 75 });
  assert.deepEqual(await pitches(), [60, 67]);
  assert.deepEqual(h.host.clipData.notes, notes.map(n => n.startTime >= 1 ? { ...n, muted: true } : n));
  assert.deepEqual((await h.ledger())!.targets[0]!.baseline.sources,
    h.target.baseline.sources.map(n => n.startTime >= 1 ? { ...n, muted: true } : n));
  await h.undo();
  assert.deepEqual(await pitches(), [60, 64, 67]);
  assert.deepEqual(h.host.clipData.notes, notes);
  assert.deepEqual((await h.ledger())!.targets[0]!.baseline.sources, h.target.baseline.sources);
  assert.deepEqual([h.groups(), h.host.writes(), h.writes(), h.host.setters()], [2, 2, 0, 0]);
});

test('voice distribution and instrument changes on a linked chord preserve the captured performance without Live writes', async t => {
  const h = await linkedPassage(t, [
    { pitch: 60, startTime: 1, duration: 1, velocity: 68, releaseVelocity: 23 },
    { pitch: 67, startTime: 1, duration: 1, velocity: 97, releaseVelocity: 51 },
  ]);
  const noteIds = h.before.map(n => n.id);
  const performance = async () => {
    const midi = await h.midi(), ppq = midi.ticksPerQuarterNote;
    const notes = performanceNotes(midi).map(n => [n.pitch, n.velocity, n.releaseVelocity, n.startTick / ppq, n.endTick / ppq]);
    const changes = midi.tracks.flatMap(track => track.events.flatMap(e =>
      e.kind === 'channel' && (e.status & 0xf0) === 0xc0 && e.tick > 0 ? [[e.tick / ppq, e.data[0]]] : []));
    return { notes, changes };
  };
  const initial = await performance();
  await h.edit({ type: 'split-voices', noteIds });
  const split = await h.read();
  assert.deepEqual(split.map(n => [n.id, n.voice]), [[noteIds[0], '2'], [noteIds[1], '1']]);
  await h.edit({ type: 'set-instrument-change', position: h.position, presetId: 'clarinet-bb' });
  const clarinet = { notes: initial.notes, changes: [[1, 71]] };
  assert.deepEqual(await performance(), clarinet);
  await h.edit({ type: 'merge-voices', noteIds });
  assert.deepEqual((await h.read()).map(n => [n.id, n.voice]), noteIds.map(id => [id, '1']));
  assert.deepEqual(await performance(), clarinet);
  await h.undo();
  await h.undo();
  assert.deepEqual(await h.read(), split);
  assert.deepEqual(await performance(), initial);
  await h.undo();
  assert.deepEqual(await h.read(), h.before);
  assert.deepEqual([h.groups(), h.host.writes(), h.writes(), h.host.setters(), (await h.ledger())!.operations.length], [0, 0, 0, 0, 0]);
});

test('splitting and merging staves preserves linked Clip notes and their edit targets across undo', async t => {
  const notes = [
    { pitch: 48, startTime: 1, duration: 1, velocity: 76, releaseVelocity: 16 },
    { pitch: 60, startTime: 1, duration: 1, velocity: 75.5, releaseVelocity: 21, probability: 0.8, selected: true },
    { pitch: 67, startTime: 1, duration: 1, velocity: 94, releaseVelocity: 46 },
  ];
  const h = await linkedPassage(t, notes);
  const [low, middle, high] = h.before;
  const initial = performanceNotes(await h.midi());
  assert.deepEqual(h.before.map(n => n.staff), [2, 1, 1]);
  await h.edit({ type: 'split-staves', noteIds: [low!.id, high!.id], upperStaff: 1, lowerStaff: 2, splitPitch: 67 });
  const split = await h.read();
  assert.deepEqual(split.map(n => [n.id, n.staff]), [[low!.id, 2], [middle!.id, 2], [high!.id, 1]]);
  assert.deepEqual(performanceNotes(await h.midi()), initial);
  await h.edit({ type: 'merge-staves', noteIds: split.map(n => n.id), staff: 1 });
  assert.deepEqual((await h.read()).map(n => n.staff), [1, 1, 1]);
  await h.undo();
  assert.deepEqual(await h.read(), split);
  assert.deepEqual([h.groups(), h.host.writes(), h.writes(), h.host.setters(), (await h.ledger())!.operations.length], [0, 0, 0, 0, 0]);

  await h.edit({ type: 'set-note-velocity', noteId: middle!.id, velocity: 89 });
  assert.deepEqual(h.host.clipData.notes, [notes[0], { ...notes[1], velocity: 89 }, notes[2]]);
  await h.undo();
  await h.undo();
  assert.deepEqual(await h.read(), h.before);
  assert.deepEqual(h.host.clipData.notes, notes);
  assert.deepEqual([h.groups(), h.host.writes(), h.writes()], [2, 2, 0]);
});

for (const written of [false, true]) test(`${written ? 'Written' : 'Recorded'} MIDI controls keep a linked project local until its Clip notes change`, async t => {
  const h = await fixture(t);
  const project = written
    ? await h.window.importFile('Cello.musicxml', new TextEncoder().encode(twoNotePhrase), h.params())
    : await h.window.importFile('Keys.mid', midiBytes({ tracks: [[...event(0, 0xb0, 11, 64), ...noteTrack()]] }), h.params());
  const sourceId = project.workspace.sources!.at(-1)!.id;
  await h.window.trustedOperate('live_enable', h.params());
  await status(h, 'synced');
  const read = async () => (await h.window.trustedOperate('midi_controls', { ...h.params(), sourceId, query: {} })).midiControls;
  const { groupId, trackId, events, tracks } = await read();
  const edit = written
    ? { type: 'insert-midi-control', groupId, trackId, channel: tracks[0]!.channels[0], tick: 480, control: { kind: 'cc', controller: 11, value: 64 } }
    : { type: 'remove-midi-control', groupId, trackId, eventId: events[0]!.eventId };
  const changed = await h.window.trustedOperate('edit', { ...h.params(), sourceId, edits: [edit] });
  assert.equal(changed.live?.status, 'synced');
  const verifyEvents = async (present: boolean) => {
    assert.equal((await read()).total, present ? 1 : 0);
    const performance = parseMidiPerformance(await h.window.exportFile(h.params(), 'midi'));
    assert.equal(performance.tracks.some(track => track.events.some(e =>
      e.kind === 'channel' && (e.status & 0xf0) === 0xb0 && e.data[0] === 11 && e.data[1] === 64)), present);
  };
  await verifyEvents(written);
  for (const direction of ['undo', 'redo']) {
    const result = await h.window.trustedOperate('history', { ...h.params(), direction, sourceId });
    assert.equal(result.live?.linked, true);
    assert.equal(result.live?.status, 'synced');
    await verifyEvents(direction === 'undo' ? !written : written);
  }
  assert.deepEqual([h.groups(), h.host.writes(), h.writes()], [0, 0, 0]);
  await update(h, ['D']); await status(h, 'synced');
  assert.deepEqual([h.groups(), h.host.writes(), h.writes()], [1, 1, 0]);
});

test('one saved gesture writes both exact Clips in a synchronous Live undo group, score undo restores both', async t => {
  const h = await fixture(t), a = structuredClone(h.host.clipData.notes), b = structuredClone(h.other.notes);
  await h.window.trustedOperate('live_enable', h.params());
  await update(h, ['D', 'A']); await status(h, 'synced');
  assert.deepEqual(h.host.clipData.notes, a.map(n => ({ ...n, pitch: 62 })));
  assert.deepEqual(h.other.notes, b.map(n => ({ ...n, pitch: 69 })));
  assert.deepEqual([h.groups(), h.host.writes(), h.writes(), h.host.setters()], [1, 1, 1, 0]);
  await h.window.trustedOperate('history', { ...h.params(), direction: 'undo' }); await status(h, 'synced');
  assert.deepEqual(h.host.clipData.notes, a); assert.deepEqual(h.other.notes, b);
  await update(h, ['F']); await status(h, 'synced');
  assert.deepEqual([h.groups(), h.host.writes(), h.writes(), h.host.setters()], [3, 3, 2, 0]);
  const ops = (await h.ledger())!.operations;
  assert.deepEqual(ops.map(op => [op.status, op.changes.length, op.eventRecorded]), [['applied', 2, true], ['applied', 2, true], ['applied', 1, true]]);
});
for (const applied of [false, true]) test('second setter exception records individual results, recheck settles without replay (' + applied + ')', async t => {
  const h = await fixture(t);
  h.setWrite(notes => { if (applied) h.other.notes = notes; throw new Error('lost acknowledgement'); });
  await h.window.trustedOperate('live_enable', h.params());
  await update(h, ['D','A']); await status(h, 'unconfirmed');
  const pending = (await h.ledger())!.operations[0]!;
  assert.deepEqual(pending.changes.map(c => c.result), ['candidate', applied ? 'candidate' : 'baseline']);
  const readback = await h.window.trustedOperate('live_recheck', { draftId: h.params().draftId });
  assert.deepEqual(readback.live!.lastResult?.targets.map(target => target.outcome), ['candidate', applied ? 'candidate' : 'baseline']);
  const resolved = (await h.ledger())!.operations[0]!;
  assert.equal(resolved.status, applied ? 'applied' : 'partial'); assert.equal(resolved.eventRecorded, true);
  assert.deepEqual([h.groups(), h.host.writes(), h.writes()], [1, 1, 1]);
});

test('two queued project gestures use their own saved heads and successive Live baselines', async t => {
  const h = await fixture(t); await h.window.trustedOperate('live_enable', h.params());
  const pitches: number[] = [];
  h.host.setWrite(notes => { pitches.push(notes[0]!.pitch); h.host.clipData.notes = notes; });
  h.setWrite(notes => { pitches.push(notes[0]!.pitch); h.other.notes = notes; });
  let release!: () => void;
  const held = h.queue.run(new AbortController().signal, () => new Promise<void>(done => { release = done; }));
  await waitForScore(() => !!release);
  try { await update(h, ['D','A']); await update(h, ['E','F']); }
  finally { release(); await held; }
  await status(h, 'synced');
  const operations = (await h.ledger())!.operations;
  assert.deepEqual(pitches, [62,69,64,65]);
  assert.deepEqual(operations.map(op => op.status === 'pending' ? null : op.changes.map(change => [change.beforeRevision,change.afterRevision])), [[[0,1],[0,1]],[[1,2],[1,2]]]);
  assert.deepEqual([h.groups(), h.host.writes(), h.writes()], [2, 2, 2]);
});
test('connection revocation cancels the waiting gesture and the new connection must approve its saved edits', async t => {
  const h = await fixture(t); await h.window.trustedOperate('live_enable', h.params());
  let release!: () => void;
  const held = h.queue.run(new AbortController().signal, () => new Promise<void>(done => { release = done; }));
  await waitForScore(() => !!release);
  try { await update(h, ['D','A']); h.window.revokeLive(); }
  finally { release(); await held; }
  await h.window.close();
  const reopened = await createScoreWindowState(h.options); t.after(() => reopened.close());
  assert.equal(reopened.snapshot().live?.linked, false);
  const reviewed = await reopened.trustedOperate('live_enable', h.params());
  assert.deepEqual([h.groups(), h.host.writes(), h.writes()], [0, 0, 0]);
  assert.equal(reviewed.live?.preview?.previews.length, 2);
  await reopened.trustedOperate('live_confirm', { ...h.params(), token: reviewed.live!.preview!.token });
  await waitForScore(() => reopened.snapshot().live?.status === 'synced');
  assert.deepEqual([h.groups(), h.host.writes(), h.writes()], [1, 1, 1]);
});
test('external write between setters preserves the confirmed first target and keeps external notes pending on recheck', async t => {
  const h = await fixture(t);
  h.host.setWrite(notes => { h.host.clipData.notes = notes; h.other.notes[0]!.pitch = 71; });
  await h.window.trustedOperate('live_enable', h.params()); await update(h, ['D','A']);
  await status(h, 'unconfirmed');
  assert.deepEqual([h.host.writes(), h.writes()], [1, 0]);
  await assert.rejects(h.window.trustedOperate('live_recheck', { draftId: h.params().draftId }));
  assert.deepEqual((await h.ledger())!.operations[0]!.changes.map(c => [c.result,c.write]), [['candidate','confirmed'],['external','unattempted']]);
  assert.equal(h.other.notes[0]!.pitch, 71);
  await h.window.trustedOperate('history', { ...h.params(), direction: 'undo' });
  await h.window.trustedOperate('history', { ...h.params(), direction: 'undo' });
  assert.equal(h.window.snapshot().workspace.sources, undefined);
  await h.window.close();
  const reopened = await createScoreWindowState(h.options); t.after(() => reopened.close());
  assert.equal(reopened.snapshot().live?.status, 'unconfirmed');
  h.other.notes[0]!.pitch = 67;
  await reopened.trustedOperate('live_recheck', { draftId: h.params().draftId });
  assert.deepEqual([h.host.writes(), h.writes()], [1, 0]);
});
test('undoing a captured source and redoing the addition revokes Link and retains its exact source ID', async t => {
  const h = await fixture(t);
  const targets = h.project.live!.sources!.map(source => source.sourceId);
  await h.window.trustedOperate('live_enable', h.params());
  const leaf = await h.window.trustedOperate('history', { ...h.params(), direction: 'undo' });
  assert.equal(leaf.workspace.sources, undefined); assert.equal(leaf.live!.linked, false);
  const project = await h.window.trustedOperate('history', { ...h.params(), direction: 'redo' });
  assert.deepEqual(project.live!.sources!.map(source => source.sourceId), targets);
  assert.equal(project.live!.linked, false);
  assert.deepEqual([h.groups(), h.host.writes(), h.writes()], [0, 0, 0]);
});
test('earlier Arrangement capture extends the private origin, undo restores prior positions, Session chooses its own project beat', async t => {
  const h = await fixture(t), f = h.host;
  const early = f.object(MidiClip.prototype, { ...f.clipData, parent: f.track, handle: { id: 25n }, startTime: 8, endTime: 16 });
  f.trackData.arrangementClips.push(early);
  const add = async (clipIndex: number, beat?: number) => {
    const choices = (await h.window.trustedOperate('live_list', {})).liveClips!;
    return h.window.trustedOperate('live_append', { ...h.params(), token: choices[clipIndex]!.token, ...(beat !== undefined ? { projectBeat: beat } : {}) });
  };
  const expanded = await add(1);
  assert.deepEqual(expanded.live!.sources!.map(s => s.projectBeat), [8, 12, 0]);
  await assert.rejects(add(1), /already a source/);
  const restored = await h.window.trustedOperate('history', { ...h.params(), direction: 'undo' });
  assert.deepEqual(restored.live!.sources!.map(s => s.projectBeat), [0,4]);
  const slotData = { ...f.slotData, parent: f.track, handle: { id: 49n } };
  const slot = f.object(ClipSlot.prototype, slotData);
  slotData.clip = f.object(MidiClip.prototype, { ...f.clipData, parent: slot, handle: { id: 50n }, startTime: 0 });
  f.trackData.clipSlots.push(slot);
  await assert.rejects(add(2));
  const placed = await add(2, 6.5);
  assert.deepEqual(placed.live!.sources!.map(s => s.projectBeat), [0,4,6.5]);
  assert.deepEqual(placed.workspace.occurrences!.map(item => item.at), ['0','4','13/2']);
  assert.equal((await h.ledger())!.targets.at(-1)!.baseline.snapshot.location.kind, 'session');
  assert.deepEqual([h.host.writes(),h.writes(),h.host.setters()], [0,0,0]);
});
test('earlier capture shifts visible occurrences and a manual repeat together in one undoable revision', async t => {
  const h = await fixture(t, undefined, { startMarker: 0, endMarker: 8, loopStart: 0, loopEnd: 8, looping: false });
  const host = h.host;
  const places = () => h.window.snapshot().workspace.occurrences!.map(occurrence => occurrence.at);
  const midi = async () => {
    const file = parseMidiPerformance(await h.window.exportFile(h.params(), 'midi'));
    return performanceNotes(file).map(note => [note.pitch, note.startTick / file.ticksPerQuarterNote])
      .sort((a, b) => a[1]! - b[1]!);
  };
  assert.deepEqual(places(), ['0', '4']);
  const second = h.project.workspace.occurrences![1]!;
  await h.window.trustedOperate('edit', { ...h.params(), edits: [
    { type: 'place-occurrence', sourceId: second.sourceId, laneId: second.id, at: '24' }
  ] });
  const before = await midi();
  assert.deepEqual(before, [[60, 0], [67, 4.25], [67, 24.25]]);
  const early = host.object(MidiClip.prototype, { ...host.clipData, parent: host.track, handle: { id: 31n },
    startTime: 8, endTime: 16, notes: [{ pitch: 72, startTime: 0, duration: 1, velocity: 90 }] });
  host.trackData.arrangementClips.push(early);
  const choices = (await h.window.trustedOperate('live_list', {})).liveClips!;
  await h.window.trustedOperate('live_append', { ...h.params(), token: choices[1]!.token });
  assert.deepEqual(places(), ['8', '12', '32', '0']);
  assert.deepEqual(await midi(), [[72, 0], [60, 8], [67, 12.25], [67, 32.25]]);
  await h.window.trustedOperate('history', { ...h.params(), direction: 'undo' });
  assert.deepEqual(places(), ['0', '4', '24']);
  assert.deepEqual(await midi(), before);
  assert.deepEqual([host.writes(), h.writes(), host.setters()], [0, 0, 0]);
});

test('copy, split and join preserve both captured Clips through history and route a reopened copy to its source', async t => {
  const note = { pitch: 60, startTime: 1.5, duration: 0.5, velocity: 87.5, releaseVelocity: 21, probability: 0.8 };
  const h = await fixture(t, [note]);
  const ledger = await h.ledger();
  const sources = async () => {
    const { document } = await readScoreDraft(h.options.storageDirectory, h.options.sessionId, h.project.draft.id);
    assert.equal(document.version, 3);
    return document.sources;
  };
  const before = await sources();
  const linked = await h.window.trustedOperate('live_enable', h.params());
  const arrange = async (edit: ScoreArrangementEdit) => {
    const result = await h.window.trustedOperate('edit', { ...h.params(), edits: [edit] });
    assert.equal(result.live?.linked, true);
    assert.equal(result.live?.status, 'synced');
    return result.workspace.occurrences!;
  };
  const original = linked.workspace.occurrences!;
  const copy = await arrange({ type: 'copy-project-range', start: '3', end: '7', at: '16' });
  const lead = copy.find(item => item.at === '16')!;
  assert.equal(lead.sourceId, original[0]!.sourceId);
  assert.equal(copy.find(item => item.at === '17')!.sourceId, original[1]!.sourceId);
  const wrap = '71/4'; // Lead reaches its loop end at 4.75, shifted by 13 project beats.
  const split = await arrange({ type: 'split-occurrence', occurrenceId: lead.id, at: wrap });
  const right = split.find(item => item.at === wrap && item.sourceId === lead.sourceId)!;
  const joined = await arrange({ type: 'join-occurrences', firstId: lead.id, secondId: right.id });
  assert.deepEqual(joined, copy);
  for (const direction of ['undo', 'redo']) {
    for (const occurrences of direction === 'undo' ? [split, copy, original] : [copy, split, joined]) {
      const result = await h.window.trustedOperate('history', { ...h.params(), direction });
      assert.deepEqual(result.workspace.occurrences, occurrences);
      assert.deepEqual(result.live?.sources, linked.live?.sources);
      assert.equal(result.live?.linked, true);
      assert.equal(result.live?.status, 'synced');
    }
  }
  const params = h.params();
  await h.window.close();
  const reopened = await createScoreWindowState(h.options); t.after(() => reopened.close());
  assert.deepEqual(reopened.snapshot().workspace.occurrences, joined);
  assert.equal(reopened.snapshot().live?.linked, false);
  assert.equal((await reopened.trustedOperate('live_list', {})).liveClips!.length, 2);
  const relinked = await reopened.trustedOperate('live_enable', params);
  assert.deepEqual(relinked.live?.sources, linked.live?.sources);
  assert.equal(relinked.live?.linked, true);
  assert.deepEqual(await sources(), before);
  assert.deepEqual(await h.ledger(), ledger);
  assert.deepEqual([h.groups(), h.host.writes(), h.writes(), h.host.setters()], [0, 0, 0, 0]);

  const notes = inspectScoreDocument(relinked.workspace.document).notes;
  const copied = notes.find(n => n.midiPitch === 60 && n.at === '19')!;
  const edited = await reopened.trustedOperate('edit', { ...params, edits: [
    { type: 'set-pitch', noteId: copied.id, pitch: { step: 'D', octave: 4 } },
  ] });
  await waitForScore(() => reopened.snapshot().live?.status === 'synced');
  assert.deepEqual(h.host.clipData.notes, [{ ...note, pitch: 62 }]);
  assert.deepEqual([h.groups(), h.host.writes(), h.writes(), h.host.setters()], [1, 1, 0, 0]);
  const midi = parseMidiPerformance(await reopened.exportFile({ ...params, expectedRevision: edited.draft.revision }, 'midi'));
  assert.deepEqual(performanceNotes(midi).map(n => [n.pitch, n.startTick / midi.ticksPerQuarterNote]).sort((a, b) => a[1]! - b[1]!),
    [[62, 2], [67, 4.75], [62, 6], [67, 8.75], [67, 17.75], [62, 19]]);
});

for (const drift of [false, true]) test(`copying a range behind a queued pitch edit ${drift ? 'preserves external Clip changes' : 'writes only the queued edit'}`, async t => {
  const h = await fixture(t);
  await h.window.trustedOperate('live_enable', h.params());
  let release!: () => void;
  const held = h.queue.run(new AbortController().signal, () => new Promise<void>(done => { release = done; }));
  await waitForScore(() => !!release);
  const pending = t.mock.method(h.queue, 'run');
  try {
    await update(h, ['D']);
    await waitForScore(() => pending.mock.callCount() === 1);
    const copy = await h.window.trustedOperate('edit', { ...h.params(), edits: [
      { type: 'copy-project-range', start: '0', end: '6', at: '16' },
    ] });
    assert.equal(copy.live?.status, 'pending');
    assert.equal(copy.saveState, 'saved');
    if (drift) h.other.notes[0]!.pitch = 71;
  } finally { release(); await held; }
  await status(h, drift ? 'conflict' : 'synced');
  assert.equal(h.window.snapshot().live?.linked, !drift);
  assert.equal(h.host.clipData.notes[0]!.pitch, drift ? 60 : 62);
  assert.equal(h.other.notes[0]!.pitch, drift ? 71 : 67);
  assert.deepEqual([h.groups(), h.host.writes(), h.writes(), (await h.ledger())!.operations.length],
    drift ? [0, 0, 0, 0] : [1, 1, 0, 1]);
});

test('scope changes at the second setter boundary keep the second target untouched', async t => {
  const h = await fixture(t);
  h.host.setWrite(notes => { h.host.clipData.notes = notes;
    publishSessionEditScopesChange(h.options.storageDirectory, { sessionId: h.options.sessionId, editScopes: [], updatedAt: new Date().toISOString() }); });
  await h.window.trustedOperate('live_enable', h.params()); await update(h, ['D','A']); await status(h, 'unconfirmed');
  assert.deepEqual([h.host.writes(),h.writes()], [1,0]);
  await h.window.trustedOperate('live_recheck', { draftId: h.params().draftId });
  assert.equal((await h.ledger())!.operations[0]!.status, 'partial');
});
test('scope removed while the project waits in the mutation queue prevents the complete batch', async t => {
  const h = await fixture(t);
  await h.window.trustedOperate('live_enable', h.params());
  let release!: () => void;
  const held = h.queue.run(new AbortController().signal, () => new Promise<void>(done => { release = done; }));
  await waitForScore(() => !!release);
  try { await update(h, ['D','A']); await updateSession(h.options.storageDirectory,h.options.sessionId,{ editScopes: [] }); }
  finally { release(); await held; }
  await status(h,'conflict'); assert.deepEqual([h.host.writes(),h.writes()], [0,0]);
});
test('a paper-only gesture retains the local annotation without a Live setter or receipt', async t => {
  const h = await fixture(t); await h.window.trustedOperate('live_enable',h.params());
  const partId = inspectScoreDocument(h.window.snapshot().workspace.document).parts[0]!.id;
  const position = { partId, measureIndex: 0, offset: '0', voice: '1', staff: 1 };
  const result = await h.window.trustedOperate('edit',{ ...h.params(), edits: [{ type: 'insert-annotation', annotation: { kind: 'words', position, placement: 'above', text: 'piano' } }] });
  await status(h,'synced'); assert.ok(inspectScoreDocument(result.workspace.document).annotations.some(a => a.kind === 'words' && a.text === 'piano'));
  assert.deepEqual([h.host.writes(),h.writes(),(await h.ledger())!.operations.length], [0,0,0]);
});
for (const phase of ['before', 'after'] as const) test('capture owner and private target ledger agree across a ' + phase + '-commit exception', async t => {
  const h = await fixture(t), f = h.host;
  const third = f.object(MidiClip.prototype, { ...f.clipData, handle: { id: 30n }, startTime: 18, endTime: 26 });
  f.trackData.arrangementClips.push(third);
  const choices = (await h.window.trustedOperate('live_list',{})).liveClips!;
  let hit = false;
  const fail = () => { hit = true; throw new Error('capture acknowledgement'); };
  interceptStoredWrites(t, phase === 'before' ? { beforeWrite(write) { if (!hit && write.key.includes('/drafts/')) fail(); } }
    : { afterCommit(writes) { if (!hit && writes.some(w => w.key.includes('/live-project/')) && writes.some(w => w.key.includes('/drafts/'))) fail(); } });
  const result = h.window.trustedOperate('live_append',{ ...h.params(), token: choices[1]!.token });
  if (phase === 'before') await assert.rejects(result); else await result;
  assert.ok(hit); const ids = (await h.ledger())!.targets.map(target => target.sourceId);
  assert.deepEqual(h.window.snapshot().workspace.sources!.map(s => s.id),ids); assert.equal(ids.length,phase === 'before' ? 2 : 3);
});

test('settling edits on a 112-note Clip retains one current baseline and bounded per-target receipts', async t => {
  const notes = Array.from({ length: 112 }, (_, index) => ({ pitch: 60 + index % 12, startTime: index / 8, duration: 0.125, velocity: 90 }));
  const h = await fixture(t, notes);
  await h.window.trustedOperate('live_enable', h.params());
  const before = Buffer.byteLength(JSON.stringify(await h.ledger()));
  for (const pitch of ['D', 'E', 'F', 'G'] as const) { await update(h, [pitch]); await status(h, 'synced'); }
  const ledger = (await h.ledger())!;
  assert.equal(ledger.targets[0]!.baseline.sources.length, 112);
  assert.equal(ledger.targets[0]!.baseline.sourceRevision, 4);
  assert.equal(ledger.operations.length, 4);
  for (const op of ledger.operations) {
    assert.equal(op.status, 'applied'); assert.equal(op.changes.length, 1);
    assert.ok(Buffer.byteLength(JSON.stringify(op)) < 768);
  }
  const after = Buffer.byteLength(JSON.stringify(ledger));
  assert.ok(after - before < 4 * 768);
  t.diagnostic('112-note project ledger: ' + before + ' bytes before, ' + after + ' bytes after four settled gestures.');
});

test('adding Live to a file draft retains its exact original and excludes unchanged or offline sources from writeback', async t => {
  const h = await fixture(t), f = h.host;
  const bytes = Buffer.from('<?xml version="1.0"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Paper</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note><rest/><duration>4</duration><type>whole</type></note></measure></part></score-partwise>');
  const file = await h.window.importFile('paper.musicxml',bytes);
  const third = f.object(MidiClip.prototype, { ...f.clipData, handle: { id: 30n }, startTime: 18, endTime: 26 });
  f.trackData.arrangementClips.push(third);
  let thirdWrites = 0;
  Object.defineProperty(third,'notes',{get: () => f.notes.slice(0,1),set: () => { thirdWrites++; }});
  const add = async (index: number, projectBeat?: number) => {
    const choices = (await h.window.trustedOperate('live_list',{})).liveClips!;
    return h.window.trustedOperate('live_append',{ ...h.params(),token: choices[index]!.token,...(projectBeat === undefined ? {} : {projectBeat}) });
  };
  await add(0,0.1); await add(2); const project = await add(1);
  assert.deepEqual(project.live!.sources!.map(source => source.projectBeat), [0.1,4.1,2.1]);
  assert.deepEqual(project.workspace.occurrences!.map(item => item.at), ['0','1/10','41/10','21/10']);
  assert.deepEqual(Buffer.from((await h.window.exportOriginal(file.draft.id)).bytes),bytes);
  assert.equal(project.workspace.sources?.length,4);
  await h.window.trustedOperate('live_enable',h.params()); await update(h,['D']); await status(h,'synced');
  assert.deepEqual([f.writes(),h.writes(),thirdWrites,f.setters()], [1,0,0,0]);
});

test('a partial final readback releases Link before the next saved paper gesture', async t => {
  const h = await fixture(t), original = structuredClone(h.host.clipData.notes);
  h.setWrite(notes => { h.other.notes = notes; h.host.clipData.notes = structuredClone(original); });
  await h.window.trustedOperate('live_enable', h.params());
  await update(h, ['D', 'A']); await status(h, 'offline');
  assert.equal(h.window.snapshot().live?.linked, false);
  const receipt = (await h.ledger())!.operations[0]!;
  assert.deepEqual([receipt.status, ...receipt.changes.map(c => c.result)], ['partial','baseline','candidate']);
  const partId = inspectScoreDocument(h.window.snapshot().workspace.document).parts[0]!.id;
  await h.window.trustedOperate('edit', { ...h.params(), edits: [{ type: 'insert-annotation', annotation: { kind: 'words',
    position: { partId, measureIndex: 0, offset: '0', voice: '1', staff: 1 }, placement: 'above', text: 'piano' } }] });
  assert.deepEqual([h.host.writes(), h.writes(), (await h.ledger())!.operations.length], [1,1,1]);
});
test('returning to the original leaf shares the last confirmed baseline through cold reopen and reconversion', async t => {
  const h = await fixture(t);
  await h.window.trustedOperate('live_enable', h.params()); await update(h, ['D','A']); await status(h, 'synced');
  await h.window.trustedOperate('live_off', { draftId: h.params().draftId });
  await h.window.trustedOperate('history', { ...h.params(), direction: 'undo' });
  const leaf = await h.window.trustedOperate('history', { ...h.params(), direction: 'undo' });
  assert.equal(leaf.workspace.sources, undefined); await h.window.close();
  const reopened = await createScoreWindowState(h.options); t.after(() => reopened.close());
  const preview = await reopened.trustedOperate('live_enable', h.params());
  assert.equal(preview.live?.preview?.previews.length, 1);
  await reopened.trustedOperate('live_confirm', { ...h.params(), token: preview.live!.preview!.token });
  await waitForScore(() => reopened.snapshot().live?.status === 'synced');
  assert.equal(h.host.clipData.notes[0]!.pitch,60); assert.equal(h.writes(),1);
  const choices = (await reopened.trustedOperate('live_list',{})).liveClips!;
  const again = await reopened.trustedOperate('live_append', { ...h.params(), token: choices[1]!.token });
  assert.equal(again.workspace.sources![0]!.id, h.project.workspace.sources![0]!.id);
  const latest = (await h.ledger())!.targets.find(t => t.sourceId === again.workspace.sources![0]!.id)!;
  assert.equal(latest.baseline.sources[0]!.pitch,60); assert.equal(latest.baseline.sourceRevision,2);
});
test('a settled outbox receipt can complete its Session event with every Clip unavailable', async t => {
  const h = await fixture(t); await h.window.trustedOperate('live_enable',h.params()); let hit=false;
  const run = StatementSync.prototype.run;
  const patch = t.mock.method(StatementSync.prototype,'run',function(this: StatementSync,...args: unknown[]) {
    if (!hit && this.sourceSQL.includes('INSERT INTO session_event_records') && args[2] === 'apply_result') { hit=true; throw new Error('event write unavailable'); }
    return Reflect.apply(run,this,args);
  });
  await update(h,['D','A']); await status(h,'unconfirmed'); patch.mock.restore(); assert.ok(hit);
  await h.window.close(); h.host.songData.tracks.length = 0;
  const reopened = await createScoreWindowState(h.options); t.after(() => reopened.close());
  assert.equal(reopened.snapshot().live?.canReadSource,false); assert.equal(reopened.snapshot().live?.canRecheck,true);
  await reopened.trustedOperate('live_recheck',{ draftId: h.params().draftId });
  assert.equal((await h.ledger())!.operations[0]!.eventRecorded,true); assert.deepEqual([h.host.writes(),h.writes()],[1,1]);
});
test('read-only scope refuses Link before preview or confirmation', async t => {
  const h = await fixture(t); await update(h,['D','A']);
  await updateSession(h.options.storageDirectory,h.options.sessionId,{editScopes:[]});
  await assert.rejects(h.window.trustedOperate('live_enable',h.params()));
  assert.equal(h.window.snapshot().live?.preview,undefined); assert.equal(h.window.snapshot().live?.linked,false);
  assert.deepEqual([h.host.writes(),h.writes()],[0,0]);
});
test('recheck reacquires a returning Clip through SDK-issued handles and publishes fresh observations', async t => {
  const h = await fixture(t); h.setWrite(notes => { h.other.notes = notes; throw new Error('acknowledgement'); });
  await h.window.trustedOperate('live_enable',h.params()); await update(h,['D','A']); await status(h,'unconfirmed'); await h.window.close();
  const valid = new Set([...h.host.objects.values()].map(object => object.handle));
  const original = h.host.context.getObjectFromHandle.bind(h.host.context); let invented = 0;
  t.mock.method(h.host.context,'getObjectFromHandle',(handle: Parameters<typeof original>[0], type: Parameters<typeof original>[1]) => {
    if (!valid.has(handle)) { invented++; throw new Error('SDK-issued handles only'); }
    return original(handle,type);
  });
  const saved = h.host.objects.get(95n)!; h.host.objects.delete(95n);
  const reopened = await createScoreWindowState(h.options); t.after(() => reopened.close());
  assert.deepEqual(reopened.snapshot().live?.sources?.map(s => s.available),[true,false]);
  await assert.rejects(reopened.trustedOperate('live_recheck',{ draftId: h.params().draftId }));
  assert.deepEqual(reopened.snapshot().live!.lastResult?.targets.map(t => t.outcome),['candidate','unavailable']);
  h.host.objects.set(95n,saved); await reopened.trustedOperate('live_recheck',{draftId:h.params().draftId});
  assert.equal((await h.ledger())!.operations[0]!.status,'applied'); assert.equal(invented,0);
  assert.deepEqual([h.host.writes(),h.writes()],[1,1]);
});
test('settled source selection follows the observed Clip when an edit creates duplicate notes', async t => {
  const h = await fixture(t,[{ pitch:60,startTime:0,duration:1,velocity:80,selected:true },{ pitch:62,startTime:0,duration:1,velocity:80,selected:false }]);
  await h.window.trustedOperate('live_enable',h.params()); h.host.clipData.notes[0]!.selected = false;
  const changed = inspectScoreDocument(h.window.snapshot().workspace.document).notes.find(note => note.midiPitch === 62)!;
  await h.window.trustedOperate('edit',{ ...h.params(), edits: [{ type: 'set-pitch', noteId: changed.id, pitch: { step:'C', octave:4 } }] });
  await status(h,'synced');
  assert.deepEqual((await h.ledger())!.targets[0]!.baseline.sources.map(n => n.selected),[false,false]);
  await update(h,['F']); await status(h,'synced'); assert.equal(h.host.writes(),2);
});

test('lost write evidence keeps setter attempts unknown after recheck settles exact notes', async t => {
  const h = await fixture(t);
  h.setWrite(() => { throw new Error('second setter failed'); });
  let hit = false;
  const restore = interceptStoredWrites(t, { beforeWrite(row) {
    if (hit || !row.key.includes('/live-project/')) return;
    if (JSON.parse(row.bytes.toString()).operations.at(-1)?.changes.some((change: { write: string }) => change.write === 'confirmed')) {
      hit = true; throw new Error('receipt storage interrupted');
    }
  } });
  await h.window.trustedOperate('live_enable',h.params()); await update(h,['D','A']); await status(h,'unconfirmed');
  assert.ok(hit); restore(); await h.window.close();
  const reopened = await createScoreWindowState(h.options); t.after(() => reopened.close());
  await reopened.trustedOperate('live_recheck',{draftId:h.params().draftId});
  await reopened.trustedOperate('live_recheck',{draftId:h.params().draftId});
  const receipt = (await h.ledger())!.operations[0]!;
  assert.equal(receipt.status,'partial');
  assert.deepEqual(receipt.changes.map(change => [change.result,change.write]),[['candidate','unknown'],['baseline','unknown']]);
  assert.deepEqual([h.host.writes(),h.writes()],[1,1]);
});

test('moving a captured project across activations leaves its sources offline and a fresh capture may reuse their handle numbers',async t=>{
  const h=await fixture(t), params=h.params(), identities=(await h.ledger())!.targets.map(t=>t.baseline.identity);
  await h.window.close();
  await restoreSession(h.options.storageDirectory,h.options.sessionId,{projectKey:'second',scope:{kind:'selection',identity:'set',label:'Set'}});
  const fresh=scoreEditFixture('arrangement',[{pitch:72,startTime:0,duration:1}]);
  fresh.trackData.name='Current instrument';fresh.clipData.name='Other composition';
  Object.assign(fresh.clipData,{startTime:100,endTime:108});
  const initialReads=fresh.resolutions.length;
  const window=await createScoreWindowState({...h.options,projectKey:'second',source:{kind:'draft',id:params.draftId},
    live:{...h.options.live,context:fresh.context,track:fresh.track}});t.after(()=>window.close());
  const unavailable=window.snapshot().live!;
  assert.deepEqual(unavailable.sources!.map(s=>s.available),[false,false]);
  assert.equal(unavailable.canLink,false);assert.equal(unavailable.canImportLocators,false);
  await assert.rejects(window.trustedOperate('live_enable',params));
  await assert.rejects(window.trustedOperate('live_capture_new',{...params,targetId:unavailable.sources![0]!.targetId}));
  assert.equal(fresh.resolutions.length,initialReads);assert.equal(fresh.writes(),0);
  const token=(await window.trustedOperate('live_list',{})).liveClips![0]!.token;
  await window.trustedOperate('live_append',{...params,token});
  const stored=await readProjectClipLedger(h.options.storageDirectory,h.options.sessionId,params.draftId,{projectKey:'second'});
  assert.deepEqual(stored!.targets[2]!.baseline.identity,identities[0]);
  assert.equal(stored!.targets[2]!.projectBeat,0);
  assert.deepEqual(stored!.targets.map(t=>t.baseline.projectKey),['score','score','second']);
  assert.deepEqual(window.snapshot().live!.sources!.map(s=>s.available),[false,false,true]);
  await window.trustedOperate('live_enable',{draftId:params.draftId,expectedRevision:window.snapshot().draft.revision});
  assert.equal(window.snapshot().live?.linked,true);assert.equal(fresh.writes(),0);
});
