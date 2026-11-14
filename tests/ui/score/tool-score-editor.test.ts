import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { createScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { createScoreEditor } from '../../../src/score/editor.js';
import type { ScoreEdit } from '../../../src/score/types.js';
import type { createToolScoreEditor } from '../../../src/ui/client/tool-score-editor.js';

const bundle = (await build({ entryPoints: ['src/ui/client/tool-score-editor.ts'], bundle: true, platform: 'browser', format: 'iife', globalName: 'Carrier', write: false,
  plugins: [{ name: 'dom-canvas', setup(build) { build.onLoad({ filter: /\/score\/canvas\.ts$/ }, () => ({ loader: 'ts', contents: `
    export function createScoreCanvas(select) {
      const element = document.createElement('div'); element.tabIndex = 0; element.dataset.canvas = 'true'; let xml = '';
      return { element, async update(documentView, selected) {
        if (xml !== documentView.xml) { xml = documentView.xml; element.replaceChildren(); const doc = new DOMParser().parseFromString(xml, 'application/xml');
          for (const note of doc.querySelectorAll('note[id]')) { const button = document.createElement('button'); button.dataset.noteId = note.getAttribute('id'); button.addEventListener('click', () => select({ noteId: button.dataset.noteId, additive: false, range: false })); element.append(button); } }
        for (const button of element.querySelectorAll('button')) button.setAttribute('aria-pressed', String(selected.includes(button.dataset.noteId)));
      }, unresolvedNotes() { return []; }, focusNote(id) { const note = [...element.querySelectorAll('button')].find(node => node.dataset.noteId === id); (note || element).focus(); }, dispose() { element.remove(); } };
    }` })); } }],
})).outputFiles[0]!.text;

async function until(predicate: () => boolean) { for (let i = 0; i < 200; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 5)); } assert.fail('Condition was not reached'); }
async function harness(t: test.TestContext, twoParts = false) {
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only' });
  dom.window.eval(bundle + '\nglobalThis.createCarrier = Carrier.createToolScoreEditor;');
  const create = (dom.window as unknown as { createCarrier: typeof createToolScoreEditor }).createCarrier;
  const editor = await createScoreEditor(createScoreDocument({ title: 'Carrier', parts: [{ id: 'P1', name: 'Piano', clef: 'treble' }, ...(twoParts ? [{ id: 'P2', name: 'Violin', clef: 'treble' as const }] : [])], measures: 2, meter: { beats: 4, beatType: 4 } }));
  const original = inspectScoreDocument(editor.snapshot()).notes[0]!.id; await editor.apply([{ type: 'set-pitch', noteId: original, pitch: { step: 'C', octave: 4 } }], 0);
  let sequence = 0, gate: Promise<void> | undefined; const calls: string[] = [];
  const snapshot = () => ({ editorId: 'e', draftId: 'd', sequence: sequence++, workspace: { document: editor.documentView(), canUndo: editor.canUndo, canRedo: editor.canRedo }, saveState: 'unsaved' as const });
  const carrier = create({ source: { source: { kind: 'score-draft', draftId: 'd' } }, async call(method, params) {
    calls.push(method); const input = params as { edits: ScoreEdit[]; expectedRevision: number; direction: 'undo' | 'redo' };
    if (method === 'scoreOpen') return snapshot();
    if (method === 'scoreEdit') { await gate; const edit = await editor.apply(JSON.parse(JSON.stringify(input.edits)), input.expectedRevision); return { ...snapshot(), ...(edit.selection ? { edit: { selection: edit.selection, ...(edit.cursor ? { cursor: edit.cursor } : {}), ...(edit.annotationSelection ? { annotationSelection: edit.annotationSelection } : {}) } } : {}) }; }
    if (method === 'scoreHistory') { await editor[input.direction](input.expectedRevision); return snapshot(); }
    throw new Error(`Unexpected command: ${method}`);
  }, subscribe() { return () => {}; }, opened() {}, release() {} });
  dom.window.document.body.append(carrier.handle.element); await carrier.handle.ready();
  await until(() => !!carrier.handle.element.querySelector(`[data-note-id="${original}"]`));
  t.after(() => { carrier.handle.dispose(); dom.window.close(); });
  const button = (label: string) => carrier.handle.element.querySelector<HTMLButtonElement>(`button[data-label="${label}"],button[data-icon-label="${label}"]`)!;
  const change = (name: string, value: string) => { const field = carrier.handle.element.querySelector<HTMLInputElement>(`[name="${name}"]`)!; field.value = value; field.dispatchEvent(new dom.window.Event('input', { bubbles: true })); return field; };
  const selected = () => [...carrier.handle.element.querySelectorAll<HTMLElement>('[data-note-id][aria-pressed=true]')].map(node => node.dataset.noteId);
  const hold = () => { const deferred = Promise.withResolvers<void>(); gate = deferred.promise; return deferred; };
  return { dom, editor, carrier, original, calls, button, change, selected, hold };
}

for (const mode of ['annotation', 'transform'] as const) test(`tool editor cancelled ${mode} keeps its selection and accepts the write and undo`, async t => {
  const h = await harness(t); h.carrier.handle.element.querySelector<HTMLButtonElement>(`[data-note-id="${h.original}"]`)!.click();
  await until(() => h.selected().includes(h.original)); const before = h.selected();
  if (mode === 'annotation') { h.button('Add annotation…').click(); h.change('annotation-text', 'Delayed carrier').focus(); }
  else { h.button('Copy to…').click(); h.change('transform-measure', '2'); h.change('transform-beat', '3'); }
  const gate = h.hold();
  if (mode === 'annotation') h.carrier.handle.element.querySelector<HTMLButtonElement>('[data-score-action=apply-annotation]')!.click();
  else h.carrier.handle.element.querySelector<HTMLButtonElement>('.score-transform-properties [data-label=Apply]')!.click();
  await until(() => h.calls.includes('scoreEdit')); h.carrier.cancelDraft();
  const outside = h.dom.window.document.createElement('input'); h.dom.window.document.body.append(outside); outside.focus(); gate.resolve();
  await until(() => h.carrier.handle.getState().workspace.document.revision === 2);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(h.editor.snapshot().revision, 2); assert.deepEqual(h.selected(), before); assert.equal(h.dom.window.document.activeElement, outside);
  assert.equal(h.carrier.handle.element.querySelector('[name=annotation-text]'), null);
  if (mode === 'annotation') assert.ok(inspectScoreDocument(h.editor.snapshot()).annotations.some(value => value.kind === 'words' && value.text === 'Delayed carrier'));
  else assert.ok(inspectScoreDocument(h.editor.snapshot()).notes.some(value => value.id !== h.original && value.kind === 'pitched'));
  h.button('Undo').click(); await until(() => h.carrier.handle.getState().workspace.document.revision === 3);
  if (mode === 'annotation') assert.equal(inspectScoreDocument(h.editor.snapshot()).annotations.some(value => value.kind === 'words' && value.text === 'Delayed carrier'), false);
  else assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.filter(value => value.kind === 'pitched').length, 1);
});

test('tool editor normal UI feedback and public edit both select the resulting score objects', async t => {
  const h = await harness(t); h.carrier.handle.element.querySelector<HTMLButtonElement>(`[data-note-id="${h.original}"]`)!.click(); await until(() => h.selected().includes(h.original));
  h.button('Copy to…').click(); h.change('transform-measure', '2'); h.change('transform-beat', '3'); h.carrier.handle.element.querySelector<HTMLButtonElement>('.score-transform-properties [data-label=Apply]')!.click();
  await until(() => h.carrier.handle.getState().workspace.document.revision === 2 && h.selected().some(id => id !== h.original));
  const previous = h.selected()[0]!; const target = h.original; assert.ok(!h.selected().includes(target)); const result = await h.carrier.handle.edit([{ type: 'set-pitch', noteId: target, pitch: { step: 'D', octave: 4 } }], 2);
  assert.ok(result.edit); await until(() => h.selected().includes(target));
  assert.ok(result.edit!.selection.every(id => h.selected().includes(id))); assert.ok(!h.selected().includes(previous)); assert.equal(h.editor.snapshot().revision, 3);
});


test('tool editor accepts a cancelled delete part without feedback and keeps surviving selection', async t => {
  const h = await harness(t, true); h.carrier.handle.element.querySelector<HTMLButtonElement>(`[data-note-id="${h.original}"]`)!.click(); await until(() => h.selected().includes(h.original));
  h.button('Delete part…').click(); const select = h.carrier.handle.element.querySelector<HTMLSelectElement>('[name=delete-part]')!;
  select.value = 'P2'; select.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  const gate = h.hold(); h.carrier.handle.element.querySelector<HTMLButtonElement>('[data-score-action=delete-part]')!.click(); await until(() => h.calls.includes('scoreEdit'));
  h.carrier.cancelDraft(); const outside = h.dom.window.document.createElement('input'); h.dom.window.document.body.append(outside); outside.focus(); gate.resolve();
  await until(() => h.carrier.handle.getState().workspace.document.revision === 2); await until(() => h.selected().includes(h.original));
  assert.equal(inspectScoreDocument(h.editor.snapshot()).parts.length, 1); assert.equal(h.dom.window.document.activeElement, outside);
  assert.equal(h.carrier.handle.element.querySelector('[name=delete-part]'), null);
  h.button('Undo').click(); await until(() => h.carrier.handle.getState().workspace.document.revision === 3); assert.equal(inspectScoreDocument(h.editor.snapshot()).parts.length, 2);
});
