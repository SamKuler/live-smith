import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_AGENT_PLAN_ACTIONS } from '../../../src/agent/actions.js';
import { createScoreWindowState } from '../../../src/app/score/window-state.js';
import { captureScoreClip } from '../../../src/live/score-binding.js';
import { ScoreClipEditError } from '../../../src/live/score-edit.js';
import { loadSessionRecoveryEvents } from '../../../src/storage/events.js';
import { withProjectClipLedger } from '../../../src/storage/score-live-project.js';
import { playedNote } from '../../live/support/score-publication-host.js';
import { publicationWindow } from './support/publication-window.js';
import { waitForScore } from './support/window-fixture.js';

const parts = Array.from({length: MAX_AGENT_PLAN_ACTIONS + 1}, (_, i) => 'P' + (i + 1));
const score = '<score-partwise version="4.0"><part-list>' +
  parts.map(id => `<score-part id="${id}"><part-name>${id}</part-name></score-part>`).join('') + '</part-list>' +
  parts.map((id, i) => `<part id="${id}"><measure><attributes><divisions>1</divisions></attributes>${playedNote('note-' + id, 3 + i % 3)}</measure></part>`).join('') +
  '</score-partwise>';

async function fixture(t: test.TestContext, duplicate = false) {
  const h = await publicationWindow(t, score);
  const params = h.params();
  await h.window.close();
  // Each empty Clip is bound to a part that now has a local note waiting for Link approval.
  await withProjectClipLedger(h.dir, h.session.id, params.draftId, {projectKey: 'score'}, async (ledger, _head, _tx, persist) => {
    ledger.leafSourceId = 'local';
    for (const partId of parts) {
      const track = await h.song.createMidiTrack();
      track.name = partId;
      const clip = await track.createMidiClip(16, 1);
      const {snapshot} = captureScoreClip(h.context, clip);
      ledger.targets.push({targetId: 'target-' + partId, sourceId: 'local', projection: 'notes', partId, laneIndex: 0, projectBeat: 0,
        baseline: {projectKey: 'score', sourceRevision: 0, documentRevision: 0, snapshot, sources: [],
          identity: {song: String(h.song.handle.id), track: String(track.handle.id), parent: String(track.handle.id), clip: String(clip.handle.id)}}});
    }
    if (duplicate) ledger.targets.at(-1)!.baseline = ledger.targets[0]!.baseline;
    await persist();
  }, true);
  const window = await createScoreWindowState({...h.options, source: {kind: 'draft', id: params.draftId}});
  t.after(() => window.close());
  const transaction = t.mock.method(h.context, 'withinTransaction');
  const review = async () => (await window.trustedOperate('live_enable', params)).live!.preview!;
  const confirm = (token: string) => window.trustedOperate('live_confirm', {...params, token});
  return {...h, window, review, confirm, transaction};
}

test('linked score edits beyond one plan use one review, one undo group and one complete receipt', async t => {
  const h = await fixture(t);
  const preview = await h.review();
  assert.deepEqual(preview.previews.map(p => p.actionIndex), parts.map((_, i) => i));
  assert.equal(h.writes.notes, 0);
  await h.confirm(preview.token);
  await waitForScore(() => h.window.snapshot().live?.status === 'synced');
  assert.equal(h.transaction.mock.callCount(), 1);
  assert.equal(h.writes.notes, parts.length);
  assert.deepEqual(h.created.map(row => row.notes[0]!.pitch), parts.map((_, i) => 48 + (i % 3) * 12));
  const ledger = (await h.ledger())!;
  assert.equal(ledger.operations.length, 1);
  const op = ledger.operations[0]!;
  assert.equal(op.status, 'applied');
  assert.deepEqual(op.changes.map(c => c.targetId), ledger.targets.map(t => t.targetId));
  assert.ok(op.changes.every(c => c.write === 'confirmed' && c.result === 'candidate'));
  assert.ok(ledger.targets.every(t => t.baseline.sourceRevision === 1));
  const events = (await loadSessionRecoveryEvents(h.dir, h.session.id)).filter(e => e.applyOperation);
  assert.deepEqual(events.map(e => [e.kind, e.applyOperation!.id]), [['apply_requested', op.id], ['apply_result', op.id]]);
});

test('a binding repeated across plans fails before the Link review', async t => {
  const h = await fixture(t, true);
  await assert.rejects(h.review(), (reason: unknown) => reason instanceof ScoreClipEditError && reason.code === 'binding-unavailable');
  assert.equal(h.window.snapshot().live!.preview, undefined);
  assert.equal(h.writes.notes, 0);
});

test('drift in the final plan while queued blocks every setter and leaves no reservation', async t => {
  const h = await fixture(t);
  const preview = await h.review();
  const release = Promise.withResolvers<void>();
  const held = h.queue.run(new AbortController().signal, () => release.promise);
  const queued = t.mock.method(h.queue, 'run');
  try {
    await h.confirm(preview.token);
    await waitForScore(() => queued.mock.callCount() > 0);
    h.created.at(-1)!.clip!.notes = [{pitch: 71, startTime: 0, duration: 1}];
  } finally { release.resolve(); await held; }
  await waitForScore(() => h.window.snapshot().live?.status === 'conflict');
  assert.equal(h.transaction.mock.callCount(), 0);
  assert.equal(h.writes.notes, 1);
  assert.equal(h.created.at(-1)!.notes[0]!.pitch, 71);
  assert.equal((await h.ledger())!.operations.length, 0);
});
