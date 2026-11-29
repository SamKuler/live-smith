import assert from 'node:assert/strict';
import test from 'node:test';
import { createScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { effectiveScoreDeclaration } from '../../../src/score/declaration-index.js';
import { scoreWorkspaceHarness } from './support/workspace.js';

test('symbol search authors G3 on the second staff, edits F2 and octaves, moves and deletes the same declaration', async t => {
  const initial = createScoreDocument({title:'Piano',parts:[{id:'P1',name:'Piano',presetId: 'piano'}],measures:2,meter:{beats:4,beatType:4}});
  const h = await scoreWorkspaceHarness(t,initial); await h.view.whenIdle();
  const set = (name:string,value:string) => {const field=h.view.element.querySelector<HTMLInputElement|HTMLSelectElement>(`[name=${name}]`)!;field.value=value;field.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));return field;};
  h.control('Sidebar').click();
  const search=set('score-symbol-search','G3');search.dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));
  const choice=h.view.element.querySelector<HTMLButtonElement>('[data-symbol-id=clef-G3]')!;
  assert.equal(choice.textContent?.trim(),'G clef on line 3 (G3)');choice.click();
  h.interactions().entry!.commit({partId:'P1',measureIndex:1,offset:'3/2',staff:2,kind:'rest'});
  await h.view.whenIdle();
  set('declaration-octave','2');h.control('Apply annotation').click();await h.view.whenIdle();
  const declarations = () => inspectScoreDocument(h.editor.snapshot()).declarations;
  const authored=declarations().find(d=>d.kind==='clef' && d.measureIndex===1)!;
  assert.deepEqual([authored.staff,authored.offset,authored.value],[2,'3/2',{clef:'G3',octaveChange:2}]);
  h.view.element.querySelector<HTMLButtonElement>(`[data-declaration-id="${authored.id}"]`)!.click();await h.view.whenIdle();
  set('declaration-clef','F2');set('declaration-octave','-2');
  h.dom.window.document.documentElement.lang='zh-CN';h.view.translate();
  assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=declaration-clef]')!.selectedOptions[0]!.textContent,'第 2 线 F 谱号（F2）');
  h.control('Apply annotation').click();await h.view.whenIdle();
  assert.deepEqual(declarations().find(d=>d.id===authored.id)?.value,{clef:'F2',octaveChange:-2});
  const before=h.editor.snapshot().revision;h.control('Apply annotation').click();await h.view.whenIdle();assert.equal(h.editor.snapshot().revision,before);
  h.control('Select annotation…').click();await h.view.whenIdle();
  set('annotation-selection',String(declarations().findIndex(d=>d.id===authored.id)));await h.view.whenIdle();
  h.view.element.querySelector<HTMLButtonElement>('.score-annotation-properties button[data-label="Move…"]')!.click();
  set('declaration-measure','1');set('declaration-beat','2');h.control('Apply annotation').click();await h.view.whenIdle();
  assert.deepEqual(declarations().find(d=>d.id===authored.id)?.offset,'1');
  const context=()=>effectiveScoreDeclaration(declarations(),'clef',{partId:'P1',measureIndex:1,offset:'2',staff:2});
  assert.equal(context()?.id,authored.id);
  await h.key('Delete');assert.deepEqual(context()?.value,{clef:'bass',octaveChange:0});
  h.control('Undo').click();await h.view.whenIdle();assert.equal(context()?.id,authored.id);
  h.control('Redo').click();await h.view.whenIdle();assert.deepEqual(context()?.value,{clef:'bass',octaveChange:0});
});


test('the initial fallback submits an octave-only change through the workspace transaction and keeps cancellation inert',async t=>{
  const source=createScoreDocument({title:'Initial',parts:[{id:'P1',name:'Staff',presetId: 'treble-staff'}],measures:1,meter:{beats:4,beatType:4}});
  const h=await scoreWorkspaceHarness(t,source);await h.view.whenIdle();
  const open=()=>h.interactions().clef!({partId:'P1',staff:1});
  open();
  const form=h.view.element.querySelector<HTMLFormElement>('.score-clef-properties')!;
  const octave=form.querySelector<HTMLSelectElement>('[name=clef-octave]')!;
  octave.value='-2';octave.dispatchEvent(new h.dom.window.Event('change'));
  form.querySelector<HTMLButtonElement>('[type=submit]')!.click();await h.view.whenIdle();
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls)),[{revision:0,edits:[{type:'set-clef',partId:'P1',staff:1, measureIndex: 0, offset: '0',clef:'treble',octaveChange:-2}]}]);
  assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).declarations.find(d=>d.kind==='clef')?.value,{clef:'treble',octaveChange:-2});
  open();const panel=h.view.element.querySelector<HTMLFormElement>('.score-clef-properties')!;
  assert.equal(panel.querySelector<HTMLSelectElement>('[name=clef-octave]')!.value,'-2');
  const clef=panel.querySelector<HTMLSelectElement>('[name=clef]')!;clef.value='C5';clef.dispatchEvent(new h.dom.window.Event('change'));
  panel.querySelector<HTMLButtonElement>('[type=button]')!.click();await h.view.whenIdle();
  assert.equal(h.editor.snapshot().revision,1);
});
