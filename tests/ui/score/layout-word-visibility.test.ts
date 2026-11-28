import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument } from '../../../src/score/document.js';
import { exportScoreOwnerXml, importPortableScore } from '../../../src/score/project.js';
import { scoreWorkspaceHarness } from './support/workspace.js';

test('hide and restore a specific duplicate word in a part layout and return keyboard focus to the score menu', async t => {
  const score = importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Violin</part-name></score-part></part-list><part id="P"><measure number="0012"><attributes><divisions>1</divisions></attributes><direction><direction-type><words id="a">Solo</words><words id="b">Solo</words></direction-type></direction><note><rest/><duration>4</duration></note></measure></part></score-partwise>');
  score.layouts = [{id:'desk',name:'Desk'},{id:'other',name:'Other'}];
  const h = await scoreWorkspaceHarness(t,score,undefined,{locale:'zh-CN'});
  const box=h.view.element, win=h.dom.window, doc=win.document;
  const scoreMenu=h.control('Select annotation…').closest('[role=menu]')!.parentElement!.querySelector<HTMLButtonElement>('[aria-haspopup=menu]')!;
  const chooseLayout=async(id:string)=>{box.querySelector<HTMLButtonElement>(`[data-layout-id="${id}"]`)!.click();await h.view.whenIdle();};
  function picker() { h.control('Select annotation…').click(); return box.querySelector<HTMLSelectElement>('[name=annotation-selection]')!; }
  function pick(select:HTMLSelectElement, option:HTMLOptionElement) {
    select.value=option.value; select.dispatchEvent(new win.Event('change',{bubbles:true}));
  }
  const words=(select:HTMLSelectElement)=>[...select.options].filter(o=>o.textContent!.startsWith('文字 · Solo') || o.textContent!.startsWith('文本 · Solo'));
  const hidden=(select:HTMLSelectElement)=>[...select.options].filter(o=>o.textContent!.startsWith('已在此分谱隐藏'));
  const action=(name:string)=>box.querySelector<HTMLButtonElement>(`[data-score-action="${name}"]`);
  const escape=(node:HTMLElement)=>node.dispatchEvent(new win.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  await chooseLayout('desk');
  let select=picker();
  assert.equal(words(select).length,2); assert.notEqual(words(select)[0]!.textContent,words(select)[1]!.textContent);
  pick(select,words(select)[1]!);
  let hide=action('hide-layout-word')!;
  assert.equal(hide.textContent,'在此分谱隐藏');
  hide.focus(); hide.click(); await h.view.whenIdle();
  assert.equal(h.view.layoutId,'desk'); assert.deepEqual(h.editor.snapshot().layouts![0]!.hiddenWords,[{annotationId:'b'}]);
  assert.equal(doc.activeElement,scoreMenu);
  assert.deepEqual(h.calls.map(call=>call.edits[0]?.type),['set-layout']);
  h.control('Layout settings…').click();
  const form=box.querySelector<HTMLFormElement>('.score-layout-properties')!;
  const name=form.querySelector<HTMLInputElement>('[name=layout-name]')!;
  name.value='First desk';name.dispatchEvent(new win.Event('input',{bubbles:true}));
  form.dispatchEvent(new win.Event('submit',{bubbles:true,cancelable:true}));await h.view.whenIdle();
  assert.equal(h.editor.snapshot().layouts![0]!.name,'First desk');
  select=picker(); assert.equal(words(select).length,1);assert.equal(hidden(select).length,1);
  assert.match(hidden(select)[0]!.textContent!, /第 0012 小节/);
  pick(select,hidden(select)[0]!);
  const restore=action('restore-layout-word')!;
  assert.equal(doc.activeElement,restore);escape(restore);
  assert.equal(doc.activeElement,scoreMenu); assert.equal(h.editor.snapshot().revision,2);
  restore.click(); assert.equal(h.calls.length,2);
  select=picker();pick(select,hidden(select)[0]!);
  const stale=action('restore-layout-word')!; await chooseLayout('other'); stale.click();
  assert.equal(h.calls.length,2);select=picker();assert.equal(hidden(select).length,0);assert.equal(words(select).length,2);
  await chooseLayout('full-score'); select=picker();pick(select,words(select)[1]!);assert.equal(action('hide-layout-word'),null);
  await chooseLayout('desk');select=picker();pick(select,hidden(select)[0]!);
  h.view.setReadOnly(true);assert.equal(action('restore-layout-word'),null);h.view.setReadOnly(false);
  select=picker();pick(select,hidden(select)[0]!);action('restore-layout-word')!.click();await h.view.whenIdle();
  assert.equal(h.editor.snapshot().layouts![0]!.hiddenWords,undefined);assert.equal(h.editor.snapshot().revision,3);
  assert.equal(doc.activeElement,scoreMenu);
  h.control('Undo').click();await h.view.whenIdle();select=picker();assert.equal(hidden(select).length,1);
  h.control('Redo').click();await h.view.whenIdle();select=picker();assert.equal(hidden(select).length,0);
  pick(select,words(select)[0]!);hide=action('hide-layout-word')!;
  await h.editor.apply([{type:'update-annotation',annotationId:'b',change:{kind:'words',text:'Tutti'}}],5);
  await h.view.update(h.snapshot());hide.click();assert.equal(h.calls.length,3);
});

test('baked and editable part pickers keep playback and listening groups while excluding empty word slots',async t=>{
  const leaf=importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>P</part-name></score-part></part-list><part id="P"><measure number="1"><direction><direction-type><words id="cue">Quietly</words></direction-type><sound tempo="90"><offset>1</offset></sound><listening><offset>2</offset></listening></direction><direction><direction-type><words id="empty"></words></direction-type></direction><direction><direction-type><words id="extra">Side</words></direction-type><direction-type><other-direction>Variant</other-direction></direction-type></direction><note><rest/><duration>4</duration></note></measure></part></score-partwise>');
  leaf.layouts=[{id:'desk',name:'Desk',hiddenWords:[{annotationId:'cue'},{annotationId:'extra'}]}];
  const reopened=importPortableScore(importScoreDocument(exportScoreOwnerXml(leaf,'desk')));assert.ok(reopened.version!==3);
  for(const score of [leaf,reopened]){
    const h=await scoreWorkspaceHarness(t,score), box=h.view.element;
    box.querySelector<HTMLButtonElement>('[data-layout-id=desk]')!.click();await h.view.whenIdle();
    h.control('Select annotation…').click();
    const picker=box.querySelector<HTMLSelectElement>('[name=annotation-selection]')!;
    const groups=[...picker.options].filter(o=>o.textContent!.startsWith('Marking group'));
    assert.equal(groups.length,2);
    assert.ok([...picker.options].every(o=>!o.textContent!.startsWith('Text ·')));
    picker.value=groups[0]!.value;picker.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
    const info=box.querySelector('.score-annotation-properties details output')!;
    assert.match(info.textContent!,/Playback · Tempo 90/);assert.match(info.textContent!,/Listening settings/);
    h.control('Select annotation…').click();
    const other=box.querySelector<HTMLSelectElement>('[name=annotation-selection]')!;other.value=groups[1]!.value;
    other.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
    assert.match(box.querySelector('.score-annotation-properties details output')!.textContent!,/other-direction/);
  }
});
