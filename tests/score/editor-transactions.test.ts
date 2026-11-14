import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { applyLeafScoreEdits, cutLeafScoreClipboard, pasteLeafScoreClipboard } from '../../src/score/leaf-transaction.js';
import { annotatedScore } from './support/musicxml.js';

const lyric = (text: string) => ({ type: 'set-lyric' as const, noteId: 'melody', verse: '1', text });
const target = { partId: 'P1', measureIndex: 1, offset: '0', voice: '1', staff: 1 };

test('ready initialization rejects cancellation and owner changes before exposing an editor', async () => {
  const initial = importScoreDocument(annotatedScore), controller = new AbortController();
  const aborted = createScoreEditor(initial, { signal: controller.signal });
  controller.abort(new Error('closed'));
  await assert.rejects(aborted, /closed/);
  let current = true;
  const stale = createScoreEditor(initial, { assertCurrent() { if (!current) throw new Error('owner changed'); } });
  current = false;
  await assert.rejects(stale, /owner changed/);
  assert.deepEqual((await createScoreEditor(initial)).snapshot(), initial);
});

test('a pending batch leaves synchronous document, view, clipboard and history reads at the published revision', async () => {
  const editor = await createScoreEditor(importScoreDocument(annotatedScore));
  const before = editor.snapshot(), view = editor.documentView();
  const pending = editor.apply([lyric('ready'), { type: 'set-pitch', noteId: 'bass', pitch: { step: 'G', octave: 2 } }], 0);
  assert.deepEqual(editor.snapshot(), before); assert.deepEqual(editor.documentView(), view);
  const clipboard = editor.prepareClipboard(['bass'], 'bass', 0);
  const copied = pasteLeafScoreClipboard(before, clipboard.text, target, undefined);
  assert.equal(inspectScoreDocument(copied.document).notes.find(note => copied.selection.includes(note.id))!.midiPitch, 40);
  assert.equal(editor.canUndo, false); assert.equal(editor.canRedo, false);
  view.xml = ''; before.xml = '';
  const result = await pending;
  assert.equal(result.document.revision, 1); assert.equal(editor.documentView().xml, result.document.xml);
  assert.deepEqual(result.selection, ['bass']); assert.equal(editor.canUndo, true);
  assert.equal(inspectScoreDocument(result.document).notes.find(note => note.id === 'bass')!.midiPitch, 43);
  assert.equal((await editor.undo(1)).xml, importScoreDocument(annotatedScore).xml);
});

for (const kind of ['apply', 'paste', 'cut'] as const) {
  test(`${kind} cancellation after candidate calculation preserves the complete redo branch`, async () => {
    const initial = importScoreDocument(annotatedScore), editor = await createScoreEditor(initial);
    const changed = (await editor.apply([lyric('history')], 0)).document;
    await editor.undo(1);
    const before = editor.snapshot(), clipboard = editor.prepareClipboard(['bass'], 'bass', 2);
    const controller = new AbortController(), work = { signal: controller.signal };
    const pending = kind === 'apply' ? editor.apply([lyric('discard')], 2, work)
      : kind === 'paste' ? editor.pasteClipboard(clipboard.text, target, undefined, 2, work)
        : editor.cutClipboard(['bass'], 'bass', 2, work);
    assert.deepEqual(editor.snapshot(), before);
    controller.abort(new Error('cancel candidate'));
    await assert.rejects(pending, /cancel candidate/);
    assert.deepEqual(editor.snapshot(), before); assert.equal(editor.canUndo, false); assert.equal(editor.canRedo, true);
    assert.deepEqual(await editor.redo(2), { ...changed, revision: 3 });
  });
}

test('a changed owner rejects a prepared batch without consuming history or future', async () => {
  const editor = await createScoreEditor(importScoreDocument(annotatedScore));
  const changed = (await editor.apply([lyric('history')], 0)).document;
  await editor.undo(1);
  const before = editor.snapshot(); let current = true;
  const pending = editor.apply([lyric('discard')], 2, { assertCurrent() { if (!current) throw new Error('owner changed'); } });
  current = false;
  await assert.rejects(pending, /owner changed/);
  assert.deepEqual(editor.snapshot(), before); assert.equal(editor.canUndo, false); assert.equal(editor.canRedo, true);
  assert.deepEqual(await editor.redo(2), { ...changed, revision: 3 });
});

test('owner cleanup cancelling the work at the final guard prevents publication', async () => {
  const initial = importScoreDocument(annotatedScore), editor = await createScoreEditor(initial);
  const controller = new AbortController(); let checks = 0;
  await assert.rejects(editor.apply([lyric('discard')], 0, { signal: controller.signal, assertCurrent() {
    if (++checks === 2) controller.abort(new Error('owner closed'));
  } }), /owner closed/);
  assert.deepEqual(editor.snapshot(), initial); assert.equal(editor.canUndo, false); assert.equal(editor.canRedo, false);
});

test('concurrent writes at one revision admit exactly one batch and one undo entry', async () => {
  const initial = importScoreDocument(annotatedScore), editor = await createScoreEditor(initial);
  const results = await Promise.allSettled([editor.apply([lyric('first')], 0), editor.apply([lyric('second')], 0)]);
  assert.equal(results[0]!.status, 'fulfilled'); assert.equal(results[1]!.status, 'rejected');
  if (results[1]!.status === 'rejected') assert.equal(results[1].reason.code, 'revision-conflict');
  if (results[0]!.status === 'fulfilled') assert.deepEqual(editor.snapshot(), results[0].value.document);
  assert.equal(editor.snapshot().revision, 1);
  assert.deepEqual(await editor.undo(1), { ...initial, revision: 2 });
  assert.equal(editor.canUndo, false); assert.equal(editor.canRedo, true);
});

test('empty and normalized unchanged batches retain the original format and redo branch', async () => {
  const initial = importScoreDocument(annotatedScore), editor = await createScoreEditor(initial);
  const changed = (await editor.apply([lyric('history')], 0)).document;
  await editor.undo(1);
  for (const edits of [[], [lyric('été')]]) {
    const result = await editor.apply(edits, 2);
    assert.deepEqual(result.document, { ...initial, revision: 2 });
    assert.equal(editor.canUndo, false); assert.equal(editor.canRedo, true);
  }
  assert.deepEqual(await editor.redo(2), { ...changed, revision: 3 });
});

test('Undo and Redo move their stacks only after preparation succeeds and support retry', async () => {
  const initial = importScoreDocument(annotatedScore), editor = await createScoreEditor(initial);
  const changed = (await editor.apply([lyric('history')], 0)).document;
  for (const direction of ['undo', 'redo'] as const) {
    const before = editor.snapshot(), canUndo = editor.canUndo, canRedo = editor.canRedo;
    const controller = new AbortController(), pending = editor[direction](before.revision, { signal: controller.signal });
    assert.deepEqual(editor.snapshot(), before);
    controller.abort(new Error('cancel history'));
    await assert.rejects(pending, /cancel history/);
    assert.deepEqual(editor.snapshot(), before); assert.equal(editor.canUndo, canUndo); assert.equal(editor.canRedo, canRedo);
    assert.deepEqual(await editor[direction](before.revision), { ...(direction === 'undo' ? initial : changed), revision: before.revision + 1 });
  }
});

test('failed batches and clipboard operations leave the whole redo state available', async () => {
  const initial = importScoreDocument(annotatedScore), editor = await createScoreEditor(initial);
  const changed = (await editor.apply([lyric('history')], 0)).document;
  await editor.undo(1);
  const before = editor.snapshot();
  await assert.rejects(editor.apply([lyric('discard'), { type: 'delete-note', noteId: 'missing' }], 2));
  await assert.rejects(editor.pasteClipboard('invalid clipboard', target, undefined, 2));
  await assert.rejects(editor.cutClipboard(['missing'], 'missing', 2));
  assert.deepEqual(editor.snapshot(), before); assert.equal(editor.canUndo, false); assert.equal(editor.canRedo, true);
  assert.deepEqual(await editor.redo(2), { ...changed, revision: 3 });
});

test('leaf candidates retain input revision and isolate complete notation while returning editing feedback', async () => {
  const initial = importScoreDocument(annotatedScore), retained = structuredClone(initial);
  const editor = await createScoreEditor(initial), text = editor.prepareClipboard(['bass'], 'bass', 0).text;
  const changed = applyLeafScoreEdits(initial, [lyric('candidate')]);
  const pasted = pasteLeafScoreClipboard(initial, text, target, undefined);
  const cut = cutLeafScoreClipboard(initial, ['bass'], 'bass');
  assert.deepEqual(initial, retained);
  for (const candidate of [changed, pasted, cut]) assert.equal(candidate.document.revision, initial.revision);
  assert.deepEqual(changed.selection, ['melody']); assert.deepEqual(cut.selection, []);
  assert.equal(inspectScoreDocument(pasted.document).notes.filter(note => pasted.selection.includes(note.id)).length, 1);
  assert.equal(inspectScoreDocument(cut.document).notes.some(note => note.id === 'bass' && note.kind === 'pitched'), false);
  assert.deepEqual((await editor.apply([lyric('candidate')], 0)).document, { ...changed.document, revision: 1 });
});
