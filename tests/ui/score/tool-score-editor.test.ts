import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { createScoreOwnerEditor, createScoreEditor } from '../../../src/score/editor.js';
import { scoreWorkspaceState } from '../../../src/score/workspace-state.js';
import { appendScoreSource, scoreOwnerStructure, type ScoreOwnerDocument } from '../../../src/score/project.js';
import type { ToolScoreState, ToolScoreUpdate } from '../../../src/tools/score-contract.js';
import type { ScoreCanvasInteractions } from '../../../src/ui/client/score/workspace.js';
import type { ScoreEdit, ScoreOwnerEdit, ScorePitchView } from '../../../src/score/types.js';
import type { exportToolEditor } from '../../../src/ui/client/tool-editor-export.js';
import {measureExcerptXml} from '../../../src/score/measure-excerpt.js';
import type { createToolScoreEditor } from '../../../src/ui/client/tool-score-editor.js';

const bundle = (await build({ stdin:{contents:"export {createToolScoreEditor} from './src/ui/client/tool-score-editor.ts'; export {exportToolEditor} from './src/ui/client/tool-editor-export.ts';",resolveDir:process.cwd()}, bundle: true, platform: 'browser', format: 'iife', globalName: 'Carrier', write: false,
  plugins: [{ name: 'dom-canvas', setup(build) { build.onLoad({ filter: /\/score\/canvas\.ts$/ }, () => ({ loader: 'ts', contents: `
    export function createScoreCanvas(select, options) {
      globalThis.testTransform = options.transform; globalThis.testEntry = options.entry;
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
  const editor = await createScoreEditor(createScoreDocument({ title: 'Carrier', parts: [{ id: 'P1', name: 'Piano', presetId: 'treble-staff' }, ...(twoParts ? [{ id: 'P2', name: 'Violin', presetId: 'treble-staff' as const }] : [])], measures: 2, meter: { beats: 4, beatType: 4 } }));
  const original = inspectScoreDocument(editor.snapshot()).notes[0]!.id; await editor.apply([{ type: 'set-pitch', noteId: original, pitch: { step: 'C', octave: 4 } }], 0);
  let sequence = 0, gate: Promise<void> | undefined; const calls: string[] = [];
  const snapshot = () => ({ editorId: 'e', draftId: 'd', sequence: sequence++, workspace: { document: editor.documentView(), canUndo: editor.canUndo, canRedo: editor.canRedo }, saveState: 'unsaved' as const });
  let push: (value: ToolScoreState) => void;
  const carrier = create({ source: { source: { kind: 'score-draft', draftId: 'd' } }, async call(method, params) {
    calls.push(method); const input = params as { edits: ScoreEdit[]; expectedRevision: number; direction: 'undo' | 'redo'; layoutId?: string };
    if (method === 'scoreOpen') return snapshot();
    if (method === 'scoreEdit') { await gate; const { document: _document, ...edit } = await editor.apply(JSON.parse(JSON.stringify(input.edits)), input.expectedRevision, input); return { ...snapshot(), edit }; }
    if (method === 'scoreHistory') { await editor[input.direction](input.expectedRevision); return snapshot(); }
    throw new Error(`Unexpected command: ${method}`);
  }, subscribe(_id, listener) { push = listener; return () => {}; }, opened() {}, release() {} });
  dom.window.document.body.append(carrier.handle.element); await carrier.handle.ready();
  await until(() => !!carrier.handle.element.querySelector(`[data-note-id="${original}"]`));
  t.after(() => { carrier.handle.dispose(); dom.window.close(); });
  const button = (label: string) => carrier.handle.element.querySelector<HTMLButtonElement>(`button[data-label="${label}"],button[data-icon-label="${label}"]`)!;
  const change = (name: string, value: string) => { const field = carrier.handle.element.querySelector<HTMLInputElement>(`[name="${name}"]`)!; field.value = value; field.dispatchEvent(new dom.window.Event('input', { bubbles: true })); return field; };
  const selected = () => [...carrier.handle.element.querySelectorAll<HTMLElement>('[data-note-id][aria-pressed=true]')].map(node => node.dataset.noteId);
  const hold = () => { const deferred = Promise.withResolvers<void>(); gate = deferred.promise; return deferred; };
  return { dom, editor, carrier, original, calls, button, change, selected, hold, push: (snapshot: ToolScoreState) => push(snapshot) };
}

test('renaming an embedded score and undoing it update the full title while preserving the current position', async t => {
  const { carrier, editor } = await harness(t);
  const { handle } = carrier;
  const heading = () => handle.element.querySelector('h1')!;
  const position = () => handle.element.querySelector('.score-current-position')!.textContent;
  const original = heading().textContent;
  const location = position();
  const title = 'Suite for piano & strings — 第二乐章';
  const result = await handle.edit([{ type: 'set-document-info', changes: { title } }], editor.snapshot().revision);
  await until(() => heading().textContent === title);
  assert.equal(heading().title, title);
  assert.equal(position(), location);
  await handle.history('undo', result.workspace.document.revision);
  await until(() => heading().textContent === original);
  assert.equal(heading().title, original);
  assert.equal(position(), location);
});

test('the embedded note property writes the selected attack through the shared score handle', async t => {
  const h = await harness(t);
  h.carrier.handle.element.querySelector<HTMLButtonElement>('[data-note-id="'+h.original+'"]')!.click();
  h.button('Velocity…').click();
  const input=h.change('note-velocity','119');
  input.form!.requestSubmit();
  await until(()=>h.editor.documentView().noteVelocities?.[h.original]===119);
  assert.ok(h.calls.includes('scoreEdit'));
  await until(()=>!h.carrier.handle.element.querySelector('[name="note-velocity"]'));
  h.button('Undo').click();
  await until(()=>h.editor.snapshot().revision===3);
  assert.equal(h.editor.documentView().noteVelocities?.[h.original],undefined);
});

test('embedded editor submits the supplied layout when editing a comment', async t => {
  const { carrier, editor, original } = await harness(t);
  const edits: Extract<ScoreOwnerEdit, {type: 'add-review-comment'}>[] = [{ type: 'add-review-comment', text: 'Entrance', target: [{ kind: 'note', noteId: original }] }];
  const before = editor.snapshot();
  await assert.rejects(carrier.handle.edit(edits, before.revision, undefined, undefined, ''), /layout/i);
  assert.deepEqual(editor.snapshot(), before);
  const full = await carrier.handle.edit(edits, before.revision);
  assert.equal(full.workspace.document.reviewCommentViews?.[0]?.markers[0]?.noteId, original);
});

for (const scenario of ['source before save','layout before save','source after handoff']) test('an embedded excerpt tracks its '+scenario,async t=>{
  const handedOff=scenario==='source after handoff';
  const dom=new JSDOM('<body></body>',{runScripts:'outside-only'}), w=dom.window, doc=w.document;
  Object.assign(w,{TextEncoder,TextDecoder}); w.eval(bundle+'\n;globalThis.api=Carrier;');
  const api=(w as unknown as {api:{createToolScoreEditor:typeof createToolScoreEditor;exportToolEditor:typeof exportToolEditor}}).api;
  const project=appendScoreSource(screenScore(),screenScore());
  project.layouts=[{id:'desk',name:'Desk',partIds:[scoreOwnerStructure(project).parts[0]!.id]}];
  const owner=await createScoreOwnerEditor(project);let seq=0;
  const state=(source?:string,layout?:string,pitch?:ScorePitchView):ToolScoreState=>({editorId:'editor',draftId:'draft',sequence:++seq,saveState:'saved',workspace:scoreWorkspaceState(owner,source,pitch,layout)});
  const waiting=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>(),done=Promise.withResolvers<string>();
  let reads=0,saveId:string|undefined;
  const browser=w as unknown as {webkit:unknown;LiveSmithScoreFiles:{receive(value:unknown):void}};
  browser.webkit={messageHandlers:{scoreFile:{postMessage(file:{id:string}){saveId=file.id; if(handedOff)waiting.resolve();}}}};
  const carrier=api.createToolScoreEditor({source:{source:{kind:'score-draft',draftId:'draft'}},
    async call(method,raw,signal) {
      const params=raw as Parameters<typeof api.exportToolEditor>[0];
      if(method==='scoreOpen'||method==='scoreSourceView')return state(params.sourceId,params.layoutId,params.pitchView);
      assert.equal(method,'scoreExport');
      const result=await api.exportToolEditor(params,{signal:signal!,handoff(){},async midi(){throw Error('unexpected MIDI');},
        async state(target){if(++reads===2&&!handedOff){waiting.resolve();await resume.promise;}
          const snapshot=state(target.sourceId,target.layoutId,target.pitchView), music=snapshot.workspace.document;
          snapshot.workspace.document={...music,xml:measureExcerptXml(music.xml,target.excerpt!)};
          return snapshot;
        }});
      done.resolve(result);return result;
    },subscribe(){return ()=>{};},opened(){},release(){}});
  doc.body.append(carrier.handle.element);
  t.after(()=>{carrier.handle.dispose();dom.window.close();});
  await carrier.handle.ready();
  await until(()=>!!doc.querySelector('[data-note-id]'));
  const click=(label:string)=>[...doc.querySelectorAll('button')].find(b=>b.textContent===label)!.click();
  (doc.querySelector('[role=menu][aria-label=File]')!.previousElementSibling as HTMLButtonElement).click();
  click('Export score');click('Export measure range…');
  doc.querySelector<HTMLButtonElement>('.score-excerpt-form [type=submit]')!.click();await waiting.promise;
  const picker=doc.querySelector<HTMLSelectElement>('[name=score-source]')!;
  if(scenario==='layout before save')doc.querySelector<HTMLButtonElement>('[data-layout-id=desk]')!.click();
  else {picker.value=project.sources[0]!.id;picker.dispatchEvent(new w.Event('change',{bubbles:true}));}
  if(handedOff)browser.LiveSmithScoreFiles.receive({id:saveId,status:'saved'});else resume.resolve();
  assert.equal(await done.promise,handedOff?'saved':'cancelled');
  assert.equal(!!saveId,handedOff);
});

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
  assert.ok(result.edit!.selection!.every(id => h.selected().includes(id))); assert.ok(!h.selected().includes(previous)); assert.equal(h.editor.snapshot().revision, 3);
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

test('embedded excerpts follow a pending edit in the open menu and the subsequent undo and redo', async t => {
  const h = await harness(t), { window } = h.dom, doc = window.document;
  Object.assign(window, { TextEncoder, TextDecoder });
  const file = doc.querySelector<HTMLElement>('[role=menu][aria-label=File]')!.previousElementSibling as HTMLButtonElement;
  function open() {
    file.click(); h.button('Export score').click();
    const menu = doc.querySelector<HTMLElement>('[role=menu][aria-label="Export score"]')!;
    assert.equal(menu.hidden, false);
    return [...menu.querySelectorAll('button')].find(button => button.textContent === 'Export measure range…')!;
  }
  function useRange(button: HTMLButtonElement) {
    assert.equal(button.disabled, false);
    button.click();
    const first = doc.querySelector<HTMLSelectElement>('[name=excerpt-first]')!;
    assert.equal(doc.activeElement, first);
    first.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(doc.activeElement, file);
  }
  doc.querySelector<HTMLButtonElement>('[data-note-id="' + h.original + '"]')!.click();
  h.button('Add annotation…').click(); h.change('annotation-text', 'Breathe');
  const gate = h.hold();
  doc.querySelector<HTMLButtonElement>('[data-score-action=apply-annotation]')!.click();
  await until(() => h.calls.includes('scoreEdit'));
  const range = open();
  try { assert.equal(range.disabled, true); } finally { gate.resolve(); }
  await until(() => h.editor.snapshot().revision === 2 && !h.button('Undo').disabled);
  assert.ok(!range.closest('[hidden]'));
  useRange(range);
  for (const [action, revision, ready] of [['Undo', 3, 'Redo'], ['Redo', 4, 'Undo']] as const) {
    h.button(action).click();
    await until(() => h.editor.snapshot().revision === revision && !h.button(ready).disabled);
    useRange(open());
  }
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
    sources:[{id:'s',document:source}],occurrences:[{id:'o',sourceId:'s'}] });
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

test('embedded screen entry sends the normal score edits and restores score history', async t => {
  const h = await harness(t);
  const root = h.carrier.handle.element;
  const menu = root.querySelector('[role=menu][aria-label=Input]')!;
  (menu.previousElementSibling as HTMLButtonElement).click();
  [...menu.querySelectorAll('button')].find(button => button.textContent === 'Piano keyboard')!.click();
  const key = (name: string) => root.querySelector<HTMLButtonElement>(`.score-screen-input button[aria-label="${name}"]`)!;
  const gate = h.hold();
  key('D4').click(); key('E4').click();
  await until(() => h.calls.includes('scoreEdit'));
  assert.equal(h.calls.filter(method => method === 'scoreEdit').length, 1);
  gate.resolve();
  await until(() => h.carrier.handle.getState().workspace.document.revision === 3);
  const pitched = () => inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind === 'pitched').map(note => [note.at, note.midiPitch]);
  assert.deepEqual(pitched(), [['0', 62], ['1', 64], ['2', 60]]);
  h.button('Undo').click();
  await until(() => h.carrier.handle.getState().workspace.document.revision === 4);
  assert.deepEqual(pitched(), [['0', 62], ['1', 60], ['2', 60]]);
});

const screenScore = () => createScoreDocument({ title: 'Screen carrier', parts: [{ id: 'P1', name: 'Piano', presetId: 'treble-staff' }],
  measures: 2, meter: { beats: 4, beatType: 4 } });

async function screenCarrier(t: test.TestContext, score: ScoreOwnerDocument) {
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only' });
  dom.window.eval(bundle + '\nglobalThis.createCarrier = Carrier.createToolScoreEditor;');
  const host = dom.window as unknown as { createCarrier: typeof createToolScoreEditor; testEntry: NonNullable<ScoreCanvasInteractions['entry']> };
  const editor = await createScoreOwnerEditor(score);
  const calls: number[] = [];
  let sequence = 0, push: (state: ToolScoreState) => void;
  let beforeReply = () => Promise.resolve();
  let beforeView = () => Promise.resolve();
  const snapshot = (sourceId?: string, pitchView?: ScorePitchView, layoutId?: string): ToolScoreState => ({
    editorId: 'screen', draftId: 'draft', sequence, workspace: scoreWorkspaceState(editor, sourceId, pitchView, layoutId), saveState: 'saved',
  });
  const publish = () => { sequence++; push(snapshot()); };
  const carrier = host.createCarrier({
    source: { source: { kind: 'score-draft', draftId: 'draft' } },
    async call(method, params) {
      if (method === 'scoreOpen') return snapshot();
      const input = JSON.parse(JSON.stringify(params)) as {
        edits: ScoreOwnerEdit[]; expectedRevision: number; sourceId?: string; layoutId?: string; pitchView?: ScorePitchView;
      };
      if (method === 'scoreSourceView') {
        const projected = snapshot(input.sourceId, input.pitchView, input.layoutId);
        await beforeView();
        return projected;
      }
      assert.equal(method, 'scoreEdit');
      calls.push(input.expectedRevision);
      const { sourceId, pitchView } = input;
      const result = await editor.apply(input.edits, input.expectedRevision, {
        ...(sourceId ? { sourceId } : {}), ...(pitchView ? { pitchView } : {}),
      });
      sequence++;
      const receipt: ToolScoreUpdate = { ...snapshot(sourceId, sourceId ? pitchView : undefined),
        edit: { selection: result.selection!, cursor: result.cursor! } };
      push(snapshot());
      await beforeReply();
      return receipt;
    },
    subscribe(_id, listener) { push = listener; return () => {}; }, opened() {}, release() {},
  });
  dom.window.document.body.append(carrier.handle.element);
  t.after(() => { carrier.handle.dispose(); dom.window.close(); });
  await carrier.handle.ready();
  const root = carrier.handle.element;
  const canvas = root.querySelector<HTMLElement>('[data-canvas]')!;
  function openPiano() {
    const input = root.querySelector('[role=menu][aria-label=Input]')!;
    (input.previousElementSibling as HTMLButtonElement).click();
    [...input.querySelectorAll('button')].find(button => button.textContent === 'Piano keyboard')!.click();
  }
  function pause() {
    const started = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
    return { started: started.promise, resume: gate.resolve, wait() { started.resolve(); return gate.promise; } };
  }
  return {
    dom, editor, carrier, calls, publish, root, canvas, openPiano,
    async selectSource(sourceId: string) {
      const picker = root.querySelector<HTMLSelectElement>('[name=score-source]')!;
      picker.value = sourceId;
      picker.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      await until(() => !root.querySelector<HTMLButtonElement>('[data-score-command=noteInput]')!.disabled);
    },
    entry: host.testEntry,
    key: (label: string) => root.querySelector<HTMLButtonElement>(`.score-screen-input button[aria-label="${label}"]`)!,
    pauseReply() { const operation = pause(); beforeReply = operation.wait; return operation; },
    pauseView() { const operation = pause(); beforeView = operation.wait; return operation; },
  };
}

async function openScreenTrack(t: test.TestContext, scope: 'full score' | 'source') {
  const initial = screenScore(), project = scope === 'source' ? appendScoreSource(initial, screenScore()) : undefined;
  const sourceId = project?.sources[0]?.id;
  const h = await screenCarrier(t, project ?? initial);
  if (sourceId) await h.selectSource(sourceId);
  h.openPiano();
  const pitches = () => inspectScoreDocument(h.editor.leaf(sourceId)).notes.filter(note => note.pitch).map(note => [note.at, note.midiPitch]);
  const cursorBar = () => h.root.querySelector<HTMLSelectElement>('[name=cursor-measure]')!.value;
  const cursorBeat = () => h.root.querySelector<HTMLInputElement>('[name=cursor-beat]')!.value;
  return { ...h, sourceId, pitches, cursorBar, cursorBeat };
}

for (const scope of ['full score', 'source'] as const) {
  for (const gesture of ['screen', 'canvas'] as const) test(`embedded ${scope} ${gesture} entry continues after its own save broadcast`, async t => {
    const h = await openScreenTrack(t, scope);
    const reply = h.pauseReply();
    h.key('C4').click();
    if (gesture === 'screen') h.key('D4').click();
    else h.entry.commit({ partId: 'P1', staff: 1, measureIndex: 0, offset: '3', kind: 'pitched', pitch: { step: 'B', octave: 4 } });
    await reply.started;
    assert.equal(h.carrier.handle.getState().workspace.document.revision, 1);
    reply.resume(); await until(() => h.editor.snapshot().revision === 2);
    await until(() => h.root.querySelector('.score-workspace')?.getAttribute('aria-busy') === 'false');
    assert.deepEqual(h.calls, [0, 1]);
    assert.deepEqual(h.pitches(), gesture === 'canvas' ? [['0', 60], ['3', 71]] : [['0', 60], ['1', 62]]);
    assert.deepEqual([h.cursorBar(), h.cursorBeat()], gesture === 'canvas' ? ['2', '1'] : ['1', '3']);
  });

  for (const gesture of ['screen', 'letter', 'canvas'] as const) test(`embedded ${scope} ${gesture} entry respects the older receipt after an external revision`, async t => {
    const h = await openScreenTrack(t, scope);
    const reply = h.pauseReply();
    const at = (offset: string) => ({ partId: 'P1', staff: 1, voice: '1', measureIndex: 0, offset });
    const first = h.key('C4');
    first.click();
    if (gesture === 'screen') h.key('D4').click();
    if (gesture === 'letter') h.canvas.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'd', bubbles: true, cancelable: true }));
    if (gesture === 'canvas') h.entry.commit({ ...at('3'), kind: 'pitched', pitch: { step: 'B', octave: 4 } });
    await reply.started;
    assert.equal(h.carrier.handle.getState().workspace.document.revision, 1);
    await h.editor.apply([{ type: 'insert-event', position: at('2'), placement: 'overwrite', duration: { value: 'quarter', dots: 0 },
      content: { kind: 'chord', notes: [{ kind: 'pitched', pitch: { step: 'G', octave: 4 } }] } }], 1,
    h.sourceId ? { sourceId: h.sourceId } : {});
    h.publish();
    const outside = h.dom.window.document.createElement('input'); h.dom.window.document.body.append(outside); outside.focus();
    try {
      assert.equal(h.carrier.handle.getState().workspace.document.revision, 2);
      await until(() => h.key('E4').disabled);
      h.key('E4').click();
    } finally { reply.resume(); }
    if (gesture === 'canvas') await until(() => h.editor.snapshot().revision === 3);
    await until(() => h.root.querySelector('.score-workspace')?.getAttribute('aria-busy') === 'false' && !h.key('E4').disabled);
    assert.deepEqual(h.calls, gesture === 'canvas' ? [0, 2] : [0]);
    assert.deepEqual(h.pitches(), gesture === 'canvas' ? [['0', 60], ['2', 67], ['3', 71]] : [['0', 60], ['2', 67]]);
    assert.deepEqual([h.cursorBar(), h.cursorBeat()], gesture === 'canvas' ? ['2', '1'] : ['1', '1']);
    assert.equal(h.root.querySelector<HTMLSelectElement>('[name=score-source]')!.value, h.sourceId ?? '');
    assert.equal(h.root.querySelector<HTMLElement>('.score-workspace .score-error')!.hidden, true);
    assert.equal(h.dom.window.document.activeElement, outside);
    if (gesture === 'screen') {
      const beat = h.root.querySelector<HTMLInputElement>('[name=cursor-beat]')!;
      beat.value = '2'; beat.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
      h.key('E4').click(); await until(() => h.editor.snapshot().revision === 3);
      assert.deepEqual(h.pitches(), [['0', 60], ['1', 64], ['2', 67]]);
    }
  });
}

for (const moveFocus of [false, true]) test(`embedded named layout respects key focus during its saved projection (move focus: ${moveFocus})`, async t => {
  const leaf = screenScore(), project = appendScoreSource(leaf, screenScore());
  const first = project.sources[0]!, other = project.sources[1]!;
  project.layouts = [{ id: 'solo', name: 'Solo', partIds: [scoreOwnerStructure(project).parts[0]!.id] }];
  const h = await screenCarrier(t, project), outside = h.dom.window.document.createElement('input');
  h.dom.window.document.body.append(outside);
  h.root.querySelector<HTMLButtonElement>('[data-layout-id=solo]')!.click();
  await until(() => !h.root.querySelector<HTMLButtonElement>('[data-score-command=noteInput]')!.disabled);
  h.openPiano();
  const key = h.key('C4'); key.focus();
  const view = h.pauseView(); key.click(); await view.started;
  try {
    assert.equal(h.dom.window.document.activeElement, key);
    assert.equal(key.getAttribute('aria-disabled'), 'true');
    key.click();
    assert.deepEqual(h.calls, [0]);
    if (moveFocus) outside.focus();
  } finally { view.resume(); }
  await until(() => h.root.querySelector('.score-workspace')?.getAttribute('aria-busy') === 'false');
  assert.equal(h.dom.window.document.activeElement, moveFocus ? outside : key);
  assert.notEqual(key.getAttribute('aria-disabled'), 'true');
  if (!moveFocus) {
    key.click();
    await until(() => h.carrier.handle.getState().workspace.document.revision === 2);
  }
  assert.deepEqual(inspectScoreDocument(h.editor.leaf(first.id)).notes.filter(note => note.pitch).map(note => [note.at, note.midiPitch]),
    moveFocus ? [['0', 60]] : [['0', 60], ['1', 60]]);
  assert.equal(h.editor.leaf(other.id).xml, other.document.xml);
});

test('the embedded layout read keeps a cropped source boundary through a page edit and restores the printed break on expansion', async t => {
  const source = createScoreDocument({ title: 'Repeat', parts: [{ id: 'P', name: 'Piano', presetId: 'treble-staff' }],
    measures: 6, meter: { beats: 4, beatType: 4 } });
  const editor = await createScoreOwnerEditor({ format: 'score-project', version: 3, revision: 0, title: 'Repeat',
    sources: [{ id: 's', document: source }], occurrences: [{ id: 'o', sourceId: 's' }] });
  const partId = inspectScoreDocument(editor.documentView()).parts[0]!.id;
  await editor.apply([{ type: 'set-layout', layout: {
    id: 'desk', name: 'Desk', breaks: [{ kind: 'page', partId, measureIndex: 2 }],
    multiMeasureRests: { splitBefore: [{ partId, measureIndex: 2 }] },
  } }], 0);
  const original = editor.layouts[0]!;

  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only' });
  dom.window.eval(bundle + '\nglobalThis.createCarrier = Carrier.createToolScoreEditor;');
  const { createCarrier } = dom.window as unknown as { createCarrier: typeof createToolScoreEditor };
  let sequence = 0;
  function state(layoutId?: string): ToolScoreState {
    return JSON.parse(JSON.stringify({ editorId: 'e', draftId: 'd', sequence: sequence++,
      workspace: scoreWorkspaceState(editor, undefined, undefined, layoutId), saveState: 'saved' }));
  }
  const carrier = createCarrier({
    source: { source: { kind: 'score-draft', draftId: 'd' } },
    async call(method, params) {
      const input = JSON.parse(JSON.stringify(params)) as { edits: ScoreOwnerEdit[]; expectedRevision: number; layoutId?: string };
      if (method === 'scoreOpen') return state();
      if (method === 'scoreSourceView') return state(input.layoutId);
      assert.equal(method, 'scoreEdit');
      await editor.apply(input.edits, input.expectedRevision);
      return state();
    },
    subscribe() { return () => {}; }, opened() {}, release() {},
  });
  t.after(() => { carrier.handle.dispose(); dom.window.close(); });
  const { handle } = carrier;
  dom.window.document.body.append(handle.element);
  await handle.ready();
  const button = (name: string) => handle.element.querySelector<HTMLButtonElement>(`button[data-label="${name}"]`)!;
  const field = (name: string) => handle.element.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`)!;
  const set = (name: string, value: string, event = 'input') => {
    const element = field(name);
    element.value = value;
    element.dispatchEvent(new dom.window.Event(event, { bubbles: true }));
  };
  const hasPageBreak = (xml: string) => new dom.window.DOMParser().parseFromString(xml, 'application/xml')
    .querySelector('print[new-page=yes]')?.parentElement?.getAttribute('number');
  assert.equal(hasPageBreak((await handle.getView(1, { layoutId: 'desk' })).xml), '3');

  button('Arrange sources…').click();
  const range = handle.element.querySelector<HTMLDetailsElement>('.score-arrangement-window')!;
  range.querySelector('summary')!.click();
  set('occurrence-source-start', '0');
  set('occurrence-source-end', '4');
  range.querySelector('form')!.requestSubmit(button('Apply source window'));
  await until(() => handle.getState().workspace.document.revision === 2);
  function readLayout() {
    const item = handle.getState().workspace.layouts![0]!;
    return JSON.parse(JSON.stringify(item)) as typeof item;
  }
  const cropped = readLayout();
  assert.deepEqual(cropped.layout, original.layout);
  assert.equal(cropped.positions.breaks[0]!.measureIndex, undefined);
  assert.equal(cropped.positions.splitBefore[0]!.measureIndex, undefined);
  assert.equal(hasPageBreak((await handle.getView(2, { layoutId: 'desk' })).xml), undefined);

  handle.element.querySelector<HTMLButtonElement>('[data-layout-id=desk]')!.click();
  await until(() => !button('Layout settings…').disabled);
  button('Layout settings…').click();
  for (const name of ['break-measure', 'rest-split-measure']) {
    const item = field(name) as HTMLSelectElement;
    assert.equal(item.checkValidity(), true);
    assert.match(item.selectedOptions[0]!.text, /Outside the current range.*8/);
  }
  set('layout-paper', 'letter', 'change');
  handle.element.querySelector<HTMLButtonElement>('form.score-layout-properties button[data-label=Apply]')!.click();
  await until(() => handle.getState().workspace.document.revision === 3);
  const changed = readLayout().layout;
  assert.equal(changed.page?.paper, 'letter');
  assert.deepEqual(changed.breaks, original.layout.breaks);
  assert.deepEqual(changed.multiMeasureRests, original.layout.multiMeasureRests);

  handle.element.querySelector<HTMLButtonElement>('[data-layout-id=full-score]')!.click();
  await until(() => !button('Arrange sources…').disabled);
  button('Arrange sources…').click();
  if (!range.open) range.querySelector('summary')!.click();
  button('Use full source').click();
  await until(() => handle.getState().workspace.document.revision === 4);
  assert.deepEqual(readLayout().positions, original.positions);
  assert.equal(hasPageBreak((await handle.getView(4, { layoutId: 'desk' })).xml), '3');
});

for (const mixed of [false, true]) test(`public SDK staff receipt uses ${mixed ? 'the domain final cursor' : 'the issuing view position'}`, async t => {
  const h = await harness(t), {handle} = h.carrier;
  handle.element.querySelector<HTMLButtonElement>(`[data-note-id="${h.original}"]`)!.click();
  const field = (name: string) => handle.element.querySelector<HTMLInputElement>(`[name="cursor-${name}"]`)!;
  const details = handle.element.querySelector<HTMLElement>('.score-position')!;
  assert.equal(details.hidden, false);
  const edits: Parameters<typeof handle.edit>[0][number][] = [{type:'add-staff',partId:'P1',referenceStaff:1,side:'above'}];
  if (mixed) edits.push({type:'insert-event',position:{partId:'P1',measureIndex:1,offset:'1',staff:2,voice:'1'},
    duration:{value:'quarter',dots:0},content:{kind:'chord',notes:[{kind:'pitched',pitch:{step:'E',octave:4}}]}});
  const receipt = await handle.edit(edits, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(receipt.edit?.staffChanges)), [{type:'add',partId:'P1',staff:1}]);
  assert.equal(details.hidden, false);
  const cursor = receipt.edit?.cursor;
  if (mixed) {
    assert.equal(cursor?.staff, 2);
    assert.equal(field('measure').value, String(cursor!.measureIndex + 1));
    assert.equal(field('staff').value, '2');
    assert.equal(field('beat').value, String(Number(cursor!.offset) + 1));
  } else {
    assert.equal(cursor, undefined);
    assert.equal(field('measure').value, '1');
    assert.equal(field('staff').value, '1');
    assert.deepEqual(h.selected(), [h.original]);
  }
});

test('a late public SDK staff receipt preserves a newly selected note and takes no caret ownership', async t => {
  const h = await harness(t), {handle} = h.carrier;
  const note = () => handle.element.querySelector<HTMLButtonElement>(`[data-note-id="${h.original}"]`)!;
  const position = handle.element.querySelector<HTMLElement>('.score-position')!;
  note().click();
  const gate = h.hold();
  const adding = handle.edit([{type:'add-staff',partId:'P1',referenceStaff:1,side:'above'}], 1);
  try {
    await until(() => h.calls.includes('scoreEdit'));
    note().click();
  } finally { gate.resolve(); }
  const receipt = await adding;
  assert.equal(receipt.workspace.document.revision, 2);
  assert.equal(inspectScoreDocument(receipt.workspace.document).notes.find(note => note.id === h.original)?.staff, 2);
  assert.deepEqual(h.selected(), [h.original]);
  assert.equal(position.hidden, true);
});

for (const replacement of [false, true]) test(`a delayed staff receipt ${replacement ? 'keeps newer same-revision notation' : 'retains feedback after a save status update'}`, async t => {
  const h = await harness(t), {handle} = h.carrier;
  const before = handle.getState();
  handle.element.querySelector<HTMLButtonElement>(`[data-note-id="${h.original}"]`)!.click();
  const applyReceipt = h.carrier.captureEditReceipt(before.workspace.document.revision);
  const other = await createScoreEditor(h.editor.snapshot());
  const {document, ...edit} = await h.editor.apply([{type:'add-staff',partId:'P1',referenceStaff:1,side:'above'}], before.workspace.document.revision);
  await other.apply([{type:'set-part-name',partId:'P1',name:'Replacement'}], before.workspace.document.revision);
  const originalIds = new Set(inspectScoreDocument(other.snapshot()).notes.map(note => note.id));
  const addedRest = inspectScoreDocument(document).notes.find(note => !originalIds.has(note.id))!;
  const hasAddedRest = () => !!handle.element.querySelector(`[data-note-id="${addedRest.id}"]`);
  const receipt = {...before, sequence:before.sequence + 1, workspace:scoreWorkspaceState(h.editor), edit};
  h.push(receipt);
  await until(hasAddedRest);
  const newest = {...receipt, sequence:receipt.sequence + 1, saveState:'saved' as const,
    workspace:replacement ? scoreWorkspaceState(other) : receipt.workspace};
  h.push(newest);
  await until(() => hasAddedRest() === !replacement);
  const location = handle.element.querySelector<HTMLElement>('.score-position')!;
  assert.equal(location.hidden, true);
  applyReceipt(receipt);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(handle.getState().workspace.document.xml, newest.workspace.document.xml);
  assert.equal(handle.getState().saveState, 'saved');
  assert.equal(hasAddedRest(), !replacement);
  assert.equal(location.hidden, replacement);
  assert.deepEqual(h.selected(), [h.original]);
});
