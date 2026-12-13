import assert from 'node:assert/strict';
import test from 'node:test';
import { LiveMutationQueue } from '../../../src/app/live-mutation-queue.js';
import { captureWindowScoreClip } from '../../../src/app/score/live-window.js';
import { inspectScoreDocument } from '../../../src/score/document.js';
import { scoreEditFixture } from '../../live/support/score-edit.test-harness.js';
import { connectScoreWindow, scoreWindowFixture, waitForScore } from './support/window-fixture.js';

test('linked Clip keeps its original timing and expression through staff meter edits and a later velocity write', async t => {
  const bass = { pitch: 48, startTime: 0.037, duration: 1.013, velocity: 78, releaseVelocity: 32, probability: 0.7 };
  const melody = { pitch: 65, startTime: 4.026, duration: 0.97, velocity: 91.5, releaseVelocity: 13.5 };
  const host = scoreEditFixture('arrangement', [{ ...bass }, { ...melody }]);
  Object.assign(host.clipData, { startMarker: 0, endMarker: 8, loopStart: 0, loopEnd: 8, looping: false });
  const capture = await captureWindowScoreClip(host.context, host.clip);
  const { state, bridge, configuration } = await scoreWindowFixture(t, {
    initialClip: capture,
    live: { context: host.context, mutationQueue: new LiveMutationQueue(), interaction: { target: {} } as never, track: host.track },
  });
  const channel = await connectScoreWindow(bridge.url, configuration.instanceId);
  t.after(() => channel.socket.terminate());
  const { draft, workspace } = await channel.call('state');
  const noteId = inspectScoreDocument(workspace.document).notes.find(n => n.midiPitch === melody.pitch)!.id;
  const params = () => ({ draftId: draft.id, expectedRevision: state.snapshot().draft.revision });
  const synced = () => waitForScore(() => state.snapshot().live?.status === 'synced');
  const original = await state.exportMidi(params());
  await channel.call('live_enable', params());
  const edit = {
    type: 'set-time-signature', scope: 'staff', staff: 1, partId: capture.targetPartId,
    measureIndex: 1, offset: '0', groups: [{ beats: 7, beatType: 8 }], independentBarlines: true,
  };
  await channel.call('edit', { ...params(), edits: [edit] });
  await synced();
  assert.deepEqual(await state.exportMidi(params()), original);
  for (const direction of ['undo', 'redo']) {
    await channel.call('history', { ...params(), direction });
    await synced();
  }
  const restored = inspectScoreDocument(state.snapshot().workspace.document);
  assert.deepEqual(restored.declarations.find(d => d.kind === 'time-signature' && d.staff === edit.staff)?.value,
    { groups: edit.groups, independentBarlines: true });
  assert.equal(host.writes(), 0);
  await channel.call('edit', { ...params(), edits: [{ type: 'set-note-velocity', noteId, velocity: 104 }] });
  await synced();
  assert.equal(host.writes(), 1);
  assert.deepEqual(host.clipData.notes, [bass, { ...melody, velocity: 104 }]);
});
