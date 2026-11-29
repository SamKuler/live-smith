import assert from 'node:assert/strict';
import test from 'node:test';
import { importClipScore } from '../../src/score/clip-source.js';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { projectFromLeaf, type ScoreOwnerDocument } from '../../src/score/project.js';
import type { ScoreEdit } from '../../src/score/types.js';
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

for (const scope of ['leaf', 'project'] as const) {
  test(`a ${scope} Clip refresh keeps its committed notes and bindings through undo and redo`, async () => {
    const options = { title: 'Take', sourceEndBeat: 4 };
    const initial = await importClipScore([{ pitch: 60, startTime: 0, duration: 1, velocity: 70 }], options);
    const refreshed = await importClipScore([{ pitch: 64, startTime: 0, duration: 1, velocity: 90 }], options);
    const editor = await createScoreOwnerEditor(scope === 'project' ? projectFromLeaf(initial.document) : initial.document);
    const before = editor.snapshot(), sourceId = before.version === 3 ? before.sources[0]!.id : undefined;
    const saved: ScoreOwnerDocument[] = [];
    await editor.refreshSource(refreshed.document, sourceId, 0, async owner => { saved.push(structuredClone(owner)); }, {});
    const committed = saved[0]!;
    assert.equal(committed.revision, 1);
    const leaf = committed.version === 3 ? committed.sources[0]!.document : committed;
    assert.deepEqual(leaf.groups, [refreshed.group]);
    assert.deepEqual(leaf.bindings, refreshed.document.bindings);

    refreshed.group.sources[0]!.velocity = 31;
    refreshed.group.id = 'changed-group';
    refreshed.document.bindings[0]!.source.sourceId = 'changed-note';
    assert.deepEqual(editor.snapshot(), committed);
    const undone = await editor.undo(1);
    assert.deepEqual(undone, { ...before, revision: 2 });
    await assert.rejects(editor.refreshSource(initial.document, sourceId, 2, async () => { throw Error('save failed'); }, {}), /save failed/);
    assert.deepEqual(editor.snapshot(), undone);
    assert.deepEqual(await editor.redo(2), { ...committed, revision: 3 });
  });
}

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

test('in-place note feedback accumulates until an edit explicitly changes the target selection', async () => {
  const note = (id: string, step: string, chord = false) =>
    `<note id="${id}">${chord ? '<chord/>' : ''}<pitch><step>${step}</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>`;
  const leaf = importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Line</part-name></score-part></part-list>
    <part id="P"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
    ${note('a', 'C')}${note('chord', 'E', true)}<forward><duration>1</duration></forward>${note('b', 'G')}${note('last', 'A')}
    </measure></part></score-partwise>`);
  for (const [scope, owner] of [['leaf', leaf], ['project', projectFromLeaf(leaf)]] as const) {
    const editor = await createScoreOwnerEditor(owner);
    const initial = inspectScoreDocument(editor.documentView());
    const id = (local: string) => initial.notes.find(note => note.id === local || note.id.endsWith(`-${local}`))!.id;
    const head = id('a'), second = id('b'), last = id('last'), chord = id('chord');
    const edits: ScoreEdit[] = [
      { type: 'set-pitch', noteId: head, pitch: { step: 'C', alter: 1, octave: 4 } },
      { type: 'set-pitch', noteId: second, pitch: { step: 'G', alter: 1, octave: 4 } },
    ];
    const inPlace = await editor.apply(edits, 0);
    assert.deepEqual(inPlace.selection, [head, second], scope);
    await editor.undo(1);
    const deleted = await editor.apply([...edits, { type: 'delete-note', noteId: chord }], 2);
    assert.deepEqual(deleted.selection, [], scope);
    assert.equal(inspectScoreDocument(editor.documentView()).notes.some(note => note.id === chord), false);
    await editor.undo(3);
    const added = await editor.apply([...edits, { type: 'add-chord-note', noteId: last, input: { kind: 'pitched', pitch: { step: 'E', octave: 4 } } }], 4);
    const newHead = inspectScoreDocument(editor.documentView()).notes.find(note => !initial.notes.some(before => before.id === note.id));
    assert.ok(newHead?.chord, scope);
    assert.deepEqual(added.selection, [newHead.id], scope);
    await editor.undo(5);
    const duration = await editor.apply([...edits, { type: 'set-duration', noteIds: [last], duration: { value: 'eighth', dots: 0 } }], 6);
    assert.deepEqual(duration.selection, [last], scope);
    assert.equal(duration.cursor?.offset, '7/2', scope);
    await editor.undo(7);
    const symbol = await editor.apply([...edits, { type: 'insert-annotation', annotation: { kind: 'words',
      position: { partId: initial.parts[0]!.id, measureIndex: 0, offset: '1', voice: '1', staff: 1 }, placement: 'above', text: 'Dolce' } }], 8);
    assert.deepEqual(symbol.selection, [], scope);
    assert.ok(symbol.annotationSelection, scope);
    await editor.undo(9);
    const resumed = await editor.apply([edits[0]!, { type: 'delete-note', noteId: chord }, edits[1]!], 10);
    assert.deepEqual(resumed.selection, [second], scope);
  }
});
