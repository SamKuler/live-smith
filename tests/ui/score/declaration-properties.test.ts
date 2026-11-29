import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { createScoreDocument, indexScoreView, inspectScoreDocument } from '../../../src/score/document.js';
import { createScoreEditor } from '../../../src/score/editor.js';
import type { ScoreDeclaration } from '../../../src/score/declaration-types.js';
import type { createDeclarationProperties } from '../../../src/ui/client/score/declaration-properties.js';

const script = (await build({ entryPoints: ['src/ui/client/score/declaration-properties.ts'], bundle: true, platform: 'browser', format: 'iife', globalName: 'Properties', write: false })).outputFiles[0]!.text;
async function harness(t: test.TestContext) {
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only' });
  dom.window.eval(script + '\nglobalThis.createProperties = Properties.createDeclarationProperties;');
  const factory = (dom.window as unknown as { createProperties: typeof createDeclarationProperties }).createProperties;
  const score = createScoreDocument({ title: 'Score', parts: [{ id: 'P1', name: 'Piano', presetId: 'piano' }], measures: 3, meter: { beats: 4, beatType: 4 } });
  score.xml = score.xml.replaceAll('<measure number="1">', '<measure number="10">');
  const editor = await createScoreEditor(score);
  let form: ReturnType<typeof createDeclarationProperties>;
  let submitted = Promise.resolve(), failure: unknown;
  function open(category: ScoreDeclaration['kind'], target?: ScoreDeclaration, moving = false) {
    form?.dispose();
    form = factory({ index: indexScoreView(editor.snapshot(), true), target, category, moving, position: { partId: 'P1', measureIndex: 1, offset: '0', staff: 2, voice: '2' },
      onMove: () => open(category, target, true), onCancel: () => form.dispose(), onReload: () => {},
      onSubmit() { const edits = JSON.parse(JSON.stringify(form.edits())); submitted = editor.apply(edits, editor.snapshot().revision).then(() => {}, error => { failure = error; }); },
    });
    dom.window.document.body.append(form.element); return form;
  }
  function set(name: string, value: string) { const field = form.element.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="declaration-${name}"]`)!; field.value = value; field.dispatchEvent(new dom.window.Event('input', { bubbles: true })); field.dispatchEvent(new dom.window.Event('change', { bubbles: true })); return field; }
  function click(label: string) { form.element.querySelector<HTMLButtonElement>(`button[data-label="${label}"]`)!.click(); }
  async function apply() { click('Apply'); await submitted; if (failure) throw failure; }
  t.after(() => { form?.dispose(); dom.window.close(); });
  return { dom, editor, open, set, click, apply };
}

test('declaration controls create, update and move the selected staff clef through real transactions', async t => {
  const h = await harness(t);
  h.open('clef'); h.set('clef', 'alto'); h.set('octave', '-1'); await h.apply();
  let selected = inspectScoreDocument(h.editor.snapshot()).declarations.find(value => value.kind === 'clef' && value.measureIndex === 1)!;
  assert.equal(selected.staff, 2); assert.deepEqual(selected.value, { clef: 'alto', octaveChange: -1 });
  h.open('clef', selected); h.set('clef', 'tenor'); await h.apply();
  selected = inspectScoreDocument(h.editor.snapshot()).declarations.find(value => value.id === selected.id)!;
  assert.deepEqual(selected.value, { clef: 'tenor', octaveChange: -1 });
  h.open('clef', selected); h.click('Move…');
  const measure = h.set('measure', '1') as HTMLSelectElement;
  assert.equal(measure.selectedOptions[0]!.textContent, '10');
  measure.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  assert.equal(inspectScoreDocument(h.editor.snapshot()).declarations.find(value => value.id === selected.id)!.measureIndex, 1);
  h.set('beat', '2'); await h.apply();
  const moved = inspectScoreDocument(h.editor.snapshot()).declarations.find(value => value.id === selected.id)!;
  assert.equal(moved.measureIndex, 0); assert.equal(moved.offset, '1'); assert.equal(moved.staff, 2);
  await h.editor.undo(h.editor.snapshot().revision);
  assert.equal(inspectScoreDocument(h.editor.snapshot()).declarations.find(value => value.id === selected.id)!.measureIndex, 1);
});

test('key scope and grouped meter controls submit canonical notation without changing notes', async t => {
  const h = await harness(t);
  const before = inspectScoreDocument(h.editor.snapshot()).notes.map(note => [note.at, note.duration]);
  h.open('key-signature'); h.set('staff-scope', 'staff'); h.set('mode', 'minor'); h.set('fifths', '-3'); await h.apply();
  const key = inspectScoreDocument(h.editor.snapshot()).declarations.find(value => value.kind === 'key-signature' && value.measureIndex === 1)!;
  assert.equal(key.staff, 2); assert.deepEqual(key.value, { fifths: -3, mode: 'minor' });
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).notes.map(note => [note.at, note.duration]), before);
  const form = h.open('time-signature'); h.set('beats', '3'); h.set('beat-type', '8'); h.click('Add group');
  const inputs = form.element.querySelectorAll<HTMLInputElement>('[name=declaration-beats]'); inputs[1]!.value = '2';
  await h.apply();
  const meter = inspectScoreDocument(h.editor.snapshot()).declarations.find(value => value.kind === 'time-signature' && value.measureIndex === 1)!;
  assert.equal(meter.kind, 'time-signature');
  if (meter.kind === 'time-signature') assert.deepEqual(meter.value?.groups, [{ beats: 3, beatType: 8 }, { beats: 2, beatType: 8 }]);
});

test('generated and stale declarations cannot submit edits, while cancel and reload remain available', async t => {
  const h = await harness(t), index = inspectScoreDocument(h.editor.snapshot());
  const target = index.declarations.find(value => value.kind === 'clef')!;
  const form = h.open('clef', { ...target, generated: true });
  h.set('clef', 'bass'); assert.deepEqual(Array.from(form.edits()), []);
  h.click('Apply'); assert.equal(h.editor.snapshot().revision, 0);
  const editing = h.open('clef', target); h.set('clef', 'bass'); assert.equal(editing.edits().length, 1);
  editing.invalidate(); assert.deepEqual(Array.from(editing.edits()), []);
  assert.equal(editing.element.querySelector<HTMLButtonElement>('[data-label="Reload fields"]')!.disabled, false);
  h.click('Cancel'); assert.equal(editing.element.isConnected, false);
});
