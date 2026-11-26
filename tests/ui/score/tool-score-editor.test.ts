import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { createScoreOwnerEditor, createScoreEditor } from '../../../src/score/editor.js';
import { scoreWorkspaceState } from '../../../src/score/workspace-state.js';
import { scorePerformanceView } from '../../../src/score/performance-groups.js';
import type { ScoreEdit, ScoreOwnerEdit, ScorePitchView } from '../../../src/score/types.js';
import type { createToolScoreEditor } from '../../../src/ui/client/tool-score-editor.js';

const bundle = (await build({ entryPoints: ['src/ui/client/tool-score-editor.ts'], bundle: true, platform: 'browser', format: 'iife', globalName: 'Carrier', write: false,
  plugins: [{ name: 'dom-canvas', setup(build) { build.onLoad({ filter: /\/score\/canvas\.ts$/ }, () => ({ loader: 'ts', contents: `
    export function createScoreCanvas(select, options) {
      globalThis.testTransform = options.transform;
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

test('the embedded export menu cancels its local wait while the accepted edit can finish', async t => {
  const h = await harness(t);
  h.carrier.handle.element.querySelector<HTMLButtonElement>(`[data-note-id="${h.original}"]`)!.click();
  await until(() => h.selected().includes(h.original));
  const gate = h.hold();
  try {
    h.button('Add annotation…').click(); h.change('annotation-text', 'Export cancellation');
    h.carrier.handle.element.querySelector<HTMLButtonElement>('[data-score-action=apply-annotation]')!.click();
    await until(() => h.calls.includes('scoreEdit'));
    const file = h.carrier.handle.element.querySelector('[role=menu][aria-label="File"]')!;
    (file.previousElementSibling as HTMLButtonElement).click();
    h.button('Export score').click();
    const formats = h.carrier.handle.element.querySelector('[role=menu][aria-label="Export score"]')!;
    [...formats.querySelectorAll('button')].find(button => button.textContent === 'MusicXML')!.click();
    await until(() => !h.button('Cancel export').hidden);
    h.button('Cancel export').click();
    await until(() => !h.button('Export score').disabled);
    assert.equal(h.calls.includes('scoreExport'), false);
    assert.equal(h.carrier.handle.getState().workspace.document.revision, 1);
  } finally { gate.resolve(); }
  await until(() => h.carrier.handle.getState().workspace.document.revision === 2);
  assert.ok(inspectScoreDocument(h.editor.snapshot()).annotations.some(mark => mark.kind === 'words' && mark.text === 'Export cancellation'));
});

test('embedded same-draft rollback keeps the chosen pitch, while a new draft uses its opening pitch', async t => {
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only' });
  dom.window.eval(bundle + '\nglobalThis.createCarrier = Carrier.createToolScoreEditor;');
  const create = (dom.window as unknown as { createCarrier: typeof createToolScoreEditor }).createCarrier;
  const editor = await createScoreOwnerEditor(importScoreDocument(await readFile('tests/ui/score/fixtures/clarinet.musicxml', 'utf8')));
  let draftId = 'first', revision = 1, sequence = 0;
  const reads: Array<{ draftId: string; pitchView?: ScorePitchView }> = [];
  const snapshot = (pitchView?: ScorePitchView) => {
    const view = scoreWorkspaceState(editor, undefined, pitchView);
    return { editorId: 'e', draftId, sequence: ++sequence, saveState: 'saved' as const,
      workspace: { ...view, document: { ...view.document, revision }, openingPitchView: 'concert' as const } };
  };
  let publish: ((value: ReturnType<typeof snapshot>) => void) | undefined;
  const carrier = create({ source: { source: { kind: 'score-draft', draftId } }, async call(method, params) {
    if (method === 'scoreOpen') return snapshot();
    if (method === 'scoreReload') { revision = 0; return snapshot(); }
    if (method === 'scoreSourceView') {
      const target = params as { draftId: string; pitchView?: ScorePitchView };
      reads.push(target);
      return snapshot(target.pitchView);
    }
    throw new Error(`Unexpected command: ${method}`);
  }, subscribe(_id, listener) { publish = listener; return () => {}; }, opened() {}, release() {} });
  dom.window.document.body.append(carrier.handle.element); await carrier.handle.ready();
  t.after(() => { carrier.handle.dispose(); dom.window.close(); });
  const control = (mode: ScorePitchView) => carrier.handle.element.querySelector<HTMLButtonElement>(`[data-pitch-view=${mode}]`)!;
  const checked = (mode: ScorePitchView) => control(mode).getAttribute('aria-checked') === 'true';
  await until(() => checked('concert'));
  (control('written').closest('[role=menu]')!.previousElementSibling as HTMLButtonElement).click(); control('written').click();
  await until(() => checked('written'));
  await carrier.handle.reload();
  await until(() => checked('written'));
  assert.equal(reads.length, 1);
  assert.equal(carrier.handle.getState().workspace.document.revision, 0);

  draftId = 'second'; publish!(snapshot());
  await until(() => checked('concert'));
  assert.deepEqual(reads.map(({ draftId, pitchView }) => [draftId, pitchView]), [['first', 'concert'], ['second', 'concert']]);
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

test('embedded score arrangement and SDK commands crop an occurrence and independently route a grabbed engraving fragment', async t => {
  const source = importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>2</divisions></attributes><forward><duration>6</duration></forward><note id="head"><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration></note><forward><duration>6</duration></forward></measure></part></score-partwise>');
  const editor = await createScoreOwnerEditor({ format:'score-project',version:3,revision:0,title:'Cuts',
    sources:[{id:'s',document:scorePerformanceView(source)}],occurrences:[{id:'o',sourceId:'s'}] });
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts:'outside-only' });
  dom.window.eval(bundle + '\nglobalThis.createCarrier = Carrier.createToolScoreEditor;');
  const create = (dom.window as unknown as { createCarrier:typeof createToolScoreEditor }).createCarrier;
  let sequence = 0;
  const published = () => ({ editorId:'e',draftId:'d',sequence:sequence++,workspace:scoreWorkspaceState(editor),saveState:'saved' as const });
  const calls: ScoreOwnerEdit[][] = [];
  const carrier = create({ source:{source:{kind:'score-draft',draftId:'d'}}, async call(method, params) {
    const input = JSON.parse(JSON.stringify(params)) as { edits:ScoreOwnerEdit[]; expectedRevision:number; direction:'undo'|'redo' };
    if (method === 'scoreOpen') return published();
    if (method === 'scoreHistory') { await editor[input.direction](input.expectedRevision); return published(); }
    assert.equal(method,'scoreEdit'); calls.push(input.edits);
    const result = await editor.apply(input.edits,input.expectedRevision);
    return { ...published(), edit:{selection:result.selection ?? [],...(result.cursor ? {cursor:result.cursor} : {})} };
  }, subscribe() { return ()=>{}; }, opened() {}, release() {} });
  t.after(() => { carrier.handle.dispose(); dom.window.close(); });
  dom.window.document.body.append(carrier.handle.element); await carrier.handle.ready();
  const button = (name: string) => carrier.handle.element.querySelector<HTMLButtonElement>(`[data-label="${name}"],[data-icon-label="${name}"]`)!;
  const field = (name:string) => carrier.handle.element.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
  button('Arrange sources…').click();
  const range = carrier.handle.element.querySelector<HTMLDetailsElement>('.score-arrangement-window')!;
  const summary = range.querySelector('summary')!, form = range.querySelector('form')!;
  assert.equal(range.open,false);
  summary.focus(); summary.click(); assert.equal(range.open,true);
  for (const [fieldName,value] of [['occurrence-source-start','4'],['occurrence-source-end','8']] as const) {
    const input = field(fieldName); input.focus(); input.value = value; input.dispatchEvent(new dom.window.InputEvent('input',{ bubbles:true,data:value }));
  }
  form.requestSubmit(button('Apply source window'));
  await until(()=>carrier.handle.getState().workspace.document.revision===1);
  assert.deepEqual(calls[0],[{type:'set-occurrence-window',occurrenceId:'o',sourceStart:'4',sourceEnd:'8'}]);
  const display = inspectScoreDocument(carrier.handle.getState().workspace.document).notes[0]!;
  assert.deepEqual([display.at,display.duration],['0','1']);
  const transform = (dom.window as unknown as { testTransform:NonNullable<import('../../../src/ui/client/score/workspace.js').ScoreCanvasInteractions['transform']> }).testTransform;
  const ticket = transform.begin(display.id,'move','1/2')!;
  assert.ok(ticket);
  transform.commit(ticket,{partId:display.partId,staff:1,sharedAt:'5/2',pitchIntent:'preserve'});
  await until(()=>carrier.handle.getState().workspace.document.revision===2);
  assert.deepEqual(inspectScoreDocument(editor.leaf('s')).notes.filter(note=>note.kind==='pitched').map(note=>[note.at,note.duration]),[['5','2']]);
  assert.deepEqual(inspectScoreDocument(carrier.handle.getState().workspace.document).notes.filter(note=>note.kind==='pitched').map(note=>[note.at,note.duration]),[['1','2']]);
  await carrier.handle.history('undo',2);
  await until(()=>carrier.handle.getState().workspace.document.revision===3);
  button('Arrange sources…').click();
  assert.equal(range.open,false); assert.equal(summary.textContent,'Source range · 4–8');
  summary.click(); assert.equal(field('occurrence-source-start').value,'4');
  button('Use full source').click();
  await until(()=>carrier.handle.getState().workspace.document.revision===4);
  assert.deepEqual(calls[2],[{type:'set-occurrence-window',occurrenceId:'o',sourceStart:null,sourceEnd:null}]);
  assert.equal(inspectScoreDocument(carrier.handle.getState().workspace.document).notes[0]!.at,'3');
  await carrier.handle.edit([{type:'place-occurrence',sourceId:'s',laneId:'o',at:'8',sourceStart:'4',sourceEnd:'5'}],4);
  const placed = carrier.handle.getState().workspace.occurrences![1]!;
  assert.deepEqual([placed.at,placed.laneId,placed.sourceStart,placed.sourceEnd],['8','o','4','5']);
  button('Arrange sources…').click();
  const occurrence = carrier.handle.element.querySelector<HTMLSelectElement>('[name=score-occurrence]')!;
  assert.equal(button('Use full source').hidden,true);
  occurrence.value=placed.id; occurrence.dispatchEvent(new dom.window.Event('change',{bubbles:true}));
  assert.equal(range.open,false); assert.equal(summary.textContent,'Source range · 4–5');
  summary.click(); assert.equal(button('Use full source').hidden,false);
  assert.equal(field('occurrence-source-end').value,'5');
});
