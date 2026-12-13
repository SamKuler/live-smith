import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import test from 'node:test';
import { createScoreWindowState } from '../../../src/app/score/window-state.js';
import { importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { appendScoreSource, exportScoreOwnerXml } from '../../../src/score/project.js';
import { listScoreDrafts, readScoreDraft } from '../../../src/storage/score-drafts.js';
import type { ScoreWindowSnapshot } from '../../../src/ui/score-state.js';
import { connectScoreWindow, loseStructuralSaveAndRead, scoreWindowFixture } from './support/window-fixture.js';

const ref = ({ draft }: ScoreWindowSnapshot) => ({ draftId: draft.id, expectedRevision: draft.revision });
const notes = (state: ScoreWindowSnapshot) => inspectScoreDocument(state.workspace.document).notes;
const edit = (state: ScoreWindowSnapshot) => ({
  ...ref(state), edits: [{ type: 'set-pitch', noteId: notes(state)[0]!.id, pitch: { step: 'B', octave: 4 } }],
});

function movement(name: string, pitches: string) {
  return importScoreDocument(`<score-partwise version="4.0"><work><work-title>${name}</work-title></work>
    <part-list><score-part id="P1"><part-name>Violin</part-name></score-part></part-list>
    <part id="P1">${[...pitches].map((step, i) => `<measure number="${i < 2 ? '1' : '2'}">
      ${i ? '' : '<attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>'}
      <note id="note${i}"><pitch><step>${step}</step><octave>4</octave></pitch><duration>16</duration><type>whole</type></note>
    </measure>`).join('')}</part></score-partwise>`);
}

test('the trusted window extracts by written order, edits the new draft independently and joins across drafts', async t => {
  const h = await scoreWindowFixture(t), client = await connectScoreWindow(h.bridge.url, h.configuration.instanceId);
  await client.call('state'); await h.bridge.ready;
  const original = await h.state.importFile('Etude.musicxml', Buffer.from(movement('Etude', 'CDE').xml));
  const published = await client.call('publish', ref(original));
  const choices = await client.call('movement_sources', ref(published));
  assert.deepEqual(choices, { movementSources: [{ title: 'Etude', bars: ['1', '1', '2'] }] });
  const extracted = await client.call('movement', { ...ref(published), title: '  II  ', first: 1, last: 2 });
  assert.notEqual(extracted.draft.id, original.draft.id);
  assert.equal(extracted.draft.title, 'II');
  assert.equal(extracted.draft.published, undefined);
  assert.equal(extracted.draft.original, undefined);
  assert.equal(extracted.workspace.canUndo, false);
  assert.deepEqual(notes(extracted).map(n => n.pitch?.step), ['D', 'E']);
  const changed = await client.call('edit', edit(extracted));
  const joined = await client.call('movement', { ...ref(changed), title: 'Suite', append: ref(published) });
  assert.deepEqual(notes(joined).map(n => n.pitch?.step), ['B','E','C','D','E']);
  assert.equal(new Set(notes(joined).map(n => n.id)).size, 5);
  const opened = await client.call('open', { draftId: original.draft.id });
  assert.deepEqual(opened.draft, published.draft);
  assert.deepEqual(notes(opened), notes(original));
  const { state } = await h.reopen();
  const saved = await state.operate('open', { draftId: extracted.draft.id });
  assert.deepEqual(notes(saved), notes(changed));
  assert.deepEqual(notes(await state.operate('open', { draftId: joined.draft.id })), notes(joined));
});

test('joining different sources in a project uses their complete native scores and retries under one identity', async t => {
  const h = await scoreWindowFixture(t), { state } = h;
  const project = appendScoreSource(movement('A','CD'), movement('B','FG'), { placement: { at: 2, shift: 0 } });
  const imported = await state.importFile('Suite.musicxml', Buffer.from(exportScoreOwnerXml(project)));
  const original = await state.operate('edit', { ...ref(imported), sourceId: project.sources[0]!.id,
    edits: [{ type: 'add-review-comment', text: 'Legato', target: [{ kind: 'note', noteId: 'note0' }] }] });
  const { movementSources } = await state.trustedOperate('movement_sources', ref(original));
  const [first, second] = movementSources;
  assert.deepEqual(movementSources.map(s => s.title), ['A','B']);
  const input = { ...ref(original), sourceId: second!.sourceId, title: 'B, A',
    append: { ...ref(original), sourceId: first!.sourceId } };
  const restore = loseStructuralSaveAndRead(t);
  try { await assert.rejects(state.trustedOperate('movement', input)); } finally { restore(); }
  assert.deepEqual(state.snapshot().draft, original.draft);
  const result = await state.trustedOperate('movement', input);
  assert.deepEqual(notes(result).map(n => n.pitch?.step), ['F','G','C','D']);
  assert.equal(result.workspace.sources, undefined);
  const [comment] = result.workspace.document.reviewCommentViews!;
  assert.equal(comment?.text, 'Legato');
  assert.deepEqual(comment?.markers.map(m => m.noteId), [notes(result)[2]!.id]);
  const drafts = await listScoreDrafts(h.directory, h.session.id);
  assert.equal(drafts.filter(draft => draft.title === 'B, A').length, 1);
  assert.equal((await readScoreDraft(h.directory, h.session.id, original.draft.id)).document.version, 3);
});

test('invalid ranges, mixed operations and a concurrent source edit leave the current score and history intact', async t => {
  const h = await scoreWindowFixture(t), { state } = h;
  const opened = await state.importFile('A.musicxml', Buffer.from(movement('A','CDE').xml));
  const current = await state.operate('edit', edit(opened));
  const source = ref(current), input = { ...source, title: 'Copy', first: 0, last: 1 };
  const before = await listScoreDrafts(h.directory, h.session.id);
  for (const bad of [{ ...input, first: 2 }, { ...input, title: '  ' }, { ...input, last: 3 },
    { ...input, append: source }, { ...source, title: 'Twice', append: source }]) {
    await assert.rejects(state.trustedOperate('movement', bad));
  }
  assert.deepEqual(await listScoreDrafts(h.directory, h.session.id), before);
  const other = await createScoreWindowState({ ...h.options, source: { kind: 'draft', id: source.draftId } });
  try {
    await other.operate('edit', { ...source, edits: [{ type: 'set-pitch', noteId: notes(current)[1]!.id, pitch: { step: 'F', octave: 4 } }] });
    await assert.rejects(state.trustedOperate('movement', input), { name: 'ScoreDraftRevisionError' });
  } finally { await other.close(); }
  assert.deepEqual(state.snapshot().workspace, current.workspace);
  assert.deepEqual((await listScoreDrafts(h.directory, h.session.id)).map(s => s.id).sort(), before.map(s => s.id).sort());
});
