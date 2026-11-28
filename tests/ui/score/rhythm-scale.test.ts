import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument } from '../../../src/score/document.js';
import { scoreWorkspaceHarness } from './support/workspace.js';

test('Edit previews scale collisions, cancels and commits a single revision-bound operation', async t => {
  const leaf = importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Choir</part-name></score-part></part-list><part id="P"><measure number="A-10"><attributes><divisions>1</divisions><time><beats>8</beats><beat-type>8</beat-type></time></attributes>' + ['a', 'b'].map(id => '<note id="' + id + '"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>').join('') + '</measure></part></score-partwise>');
  const h = await scoreWorkspaceHarness(t, leaf); await h.view.whenIdle(); await h.clickNote('a');
  const open = () => {
    h.view.element.querySelector<HTMLButtonElement>('[role=menu][aria-label=Edit]')!.previousElementSibling!.dispatchEvent(new h.dom.window.MouseEvent('click', { bubbles: true }));
    h.control('Scale rhythm…').click();
    const field = h.view.element.querySelector<HTMLSelectElement>('[name=scale-rhythm-factor]')!;
    assert.equal(h.dom.window.document.activeElement, field);
    return { field, apply: field.parentElement!.parentElement!.querySelector<HTMLButtonElement>('button[data-label=Apply]')!, cancel: field.parentElement!.parentElement!.querySelector<HTMLButtonElement>('button[data-label=Cancel]')! };
  };
  const first = open(); assert.equal(first.apply.disabled, true);
  const preview = () => h.view.element.querySelector<HTMLOutputElement>('.score-rhythm-scale output')!.textContent!;
  assert.match(preview(), /Choir, staff 1, voice 1, Measure A-10 · Beat 3 \(1\/8\)/);
  assert.match(preview(), /Start Measure A-10 · Beat 1 \(1\/8\)/);
  first.cancel.click(); assert.deepEqual(h.calls, []); assert.equal(h.editor.canUndo, false);
  const second = open(); second.field.value = 'half'; second.field.dispatchEvent(new h.dom.window.Event('change', { bubbles: true })); assert.equal(second.apply.disabled, false);
  second.apply.click(); await h.view.whenIdle();
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls)), [{ revision: 0, edits: [{ type: 'scale-rhythm', factor: 'half', noteIds: ['a'] }] }]);
  h.control('Undo').click(); await h.view.whenIdle(); assert.equal(h.snapshot().document.xml, leaf.xml);
  await h.clickNote('a'); const stale = open(); stale.field.value = 'half'; stale.field.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  assert.equal(stale.apply.disabled, false); h.view.setReadOnly(true); stale.apply.click();
  assert.equal(h.calls.length, 1); assert.equal(stale.field.isConnected, false);
  h.view.setReadOnly(false); await h.clickNote('a'); const prior = open();
  prior.field.value = 'half'; prior.field.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  await h.editor.apply([{ type: 'set-pitch', noteId: 'b', pitch: { step: 'D', octave: 4 } }], h.editor.snapshot().revision);
  h.view.update(h.snapshot()); await h.view.whenIdle(); prior.apply.click();
  assert.equal(h.calls.length, 1); assert.equal(prior.field.isConnected, false);
});
