import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument } from '../../../src/score/document.js';
import { projectFromLeaf } from '../../../src/score/project.js';
import { projectNotation } from '../../../src/score/project-notation.js';
import { linkedStaffScore } from '../../score/support/layout-selection.js';
import { interceptStoredWrites } from '../../storage/support/sqlite-fault-test-helpers.js';
import { publicationScore, publicationWindow } from './support/publication-window.js';

test('a scoped Live request rejects every destination before replacing an existing review', async t => {
  const document = importScoreDocument(publicationScore);
  const layout = { id: 'desk', name: 'Desk', partSelections: [{ partId: 'P1', staves: [{ staff: 1, voices: ['1'] }] }] };
  const h = await publicationWindow(t, { ...document, layouts: [layout] });
  const full = { layoutId: 'full-score', partIds: ['P2'], startBeat: 16, syncTempo: false };
  await h.call('live_publish_prepare', full);
  const preview = h.window.snapshot().live!.preview;
  assert.ok(preview);
  const { layoutId: _layoutId, ...unscoped } = full;
  await assert.rejects(h.call('live_publish_prepare', unscoped), /Choose a valid score operation/);
  await assert.rejects(h.call('live_publish_prepare', { ...full, sourceId: 'not-a-source' }), /Choose a valid score operation/);
  for (const destination of [
    { partIds: ['P2', 'P1'], startBeat: 16, syncTempo: false },
    { partIds: ['P1'], startBeat: 16, destination: { kind: 'arrangement-track', token: 'unused' } },
    { partIds: ['P1'], startBeat: 16, destination: { kind: 'take-lane', token: 'unused' } },
    { partIds: ['P1'], destination: { kind: 'session', token: 'unused' } },
  ]) {
    await assert.rejects(h.call('live_publish_prepare', { layoutId: 'desk', ...destination }), /Switch to the full score to send this part to Live/);
    assert.deepEqual(h.window.snapshot().live!.preview, preview);
    assert.deepEqual(h.writes, { create: 0, name: 0, notes: 0 });
  }
  await h.call('live_cancel_project', { token: preview.token });
  await h.call('live_publish_prepare', { ...full, layoutId: 'desk' });
  assert.ok(h.window.snapshot().live!.preview);
});

test('filtered structure edits reject the complete batch before touching a prepared Live review', async t => {
  const document = importScoreDocument(publicationScore);
  const layout = { id: 'desk', name: 'Desk', partSelections: [{ partId: 'P1', staves: [{ staff: 1 }] }] };
  const h = await publicationWindow(t, { ...document, layouts: [layout] });
  await h.call('live_publish_prepare', { layoutId: 'desk', partIds: ['P2'], startBeat: 16, syncTempo: false });
  const before = h.window.snapshot(), written: string[] = [];
  const restore = interceptStoredWrites(t, { beforeWrite(write) { written.push(write.key); } });
  const structural = { type: 'add-section', at: '0', text: 'Verse' };
  const pitch = { type: 'set-pitch', noteId: 'note-P1', pitch: { step: 'D', octave: 4 } };
  try {
    await assert.rejects(h.call('edit', { layoutId: 'desk', edits: [null] }), /Choose a valid score edit/);
    for (const edits of [[structural], [pitch, structural]]) {
      for (const call of [h.call, (method: string, input: object) => h.window.operate(method, { ...h.params(), ...input })]) {
        await assert.rejects(call('edit', { layoutId: 'desk', edits }), /full score or its source/);
        const after = h.window.snapshot();
        assert.deepEqual(after.workspace.document, before.workspace.document);
        assert.equal(after.live!.preview!.token, before.live!.preview!.token);
      }
    }
    assert.deepEqual(written, []);
    assert.deepEqual(h.writes, { create: 0, name: 0, notes: 0 });
  } finally { restore(); }
});

test('a project passage source request verifies the originating layout before returning native IDs', async t => {
  const owner = projectFromLeaf(linkedStaffScore());
  const occurrence = owner.occurrences[0]!, projection = projectNotation(owner);
  const partId = projection.displayId(occurrence.id, 'P1')!, noteId = projection.displayId(occurrence.id, 'attack')!;
  owner.layouts = [{ id: 'desk', name: 'Desk', partSelections: [{ partId, staves: [{ staff: 2 }] }] }];
  const h = await publicationWindow(t, owner);
  const selection = { noteIds: [noteId], anchorNoteId: noteId };
  await assert.rejects(h.call('passage_sources', { ...selection, layoutId: 'desk' }), /use the complete event/i);
  const full = await h.call('passage_sources', selection);
  assert.deepEqual(full.passageSources, [{ sourceId: occurrence.sourceId, noteIds: ['attack'], anchorNoteId: 'attack' }]);
});
