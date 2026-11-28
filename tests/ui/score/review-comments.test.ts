import test from 'node:test';
import assert from 'node:assert/strict';
import { createScoreOwnerEditor } from '../../../src/score/editor.js';
import { importScoreDocument } from '../../../src/score/document.js';
import { appendScoreSource } from '../../../src/score/project.js';
import { scoreWorkspaceState } from '../../../src/score/workspace-state.js';
import { fragmentTuningProject } from '../../score/support/fragment-tuning.js';
import { annotatedScore } from '../../score/support/musicxml.js';
import { scoreWorkspaceHarness } from './support/workspace.js';

test('closing the review list through the Score menu retires a pending source reveal',async t=>{
  const {owner,sourceId}=fragmentTuningProject(),editor=await createScoreOwnerEditor(owner);
  await editor.apply([{type:'add-review-comment',text:'Hidden beat',target:[{kind:'point',position:{partId:'P',staff:1,measureIndex:0,offset:'0'}}]}],0,{sourceId});
  const gate=Promise.withResolvers<void>(),started=Promise.withResolvers<void>();
  const h=await scoreWorkspaceHarness(t,owner.sources[0]!.document,undefined,{workspace:scoreWorkspaceState(editor),actions:{
    async sourceView(id,_revision,pitch,layout){if(id===sourceId){started.resolve();await gate.promise;}return scoreWorkspaceState(editor,id,pitch,layout);},
    async edit(){throw Error('Unexpected edit');},async history(){throw Error('Unexpected history');}
  }});
  await h.view.whenIdle();
  const item=h.control('Review comments…'),menu=item.closest('[role=menu]')!,trigger=menu.parentElement!.querySelector<HTMLButtonElement>('[aria-haspopup]')!;
  const toggle=()=>{trigger.click();item.click();};
  toggle();const panel=h.view.element.querySelector<HTMLElement>('.score-review-comments')!;
  const locate=[...panel.querySelectorAll('button')].find(b=>b.textContent==='Show location')!;
  locate.focus();locate.click();await started.promise;
  toggle();assert.equal(panel.hidden,true);gate.resolve();await h.view.whenIdle();
  assert.equal(panel.hidden,true);assert.equal(h.reveals.length,0);assert.equal(h.dom.window.document.activeElement,trigger);
});

test('switching to a source with identical local note IDs retires the pending comment reveal',async t=>{
  const leaf=importScoreDocument(annotatedScore),owner=appendScoreSource(leaf,leaf),editor=await createScoreOwnerEditor(owner);
  const [source,other]=owner.sources;
  await editor.apply([{type:'add-review-comment',text:'Only here',target:[{kind:'note',noteId:'chord'}]}],0,{sourceId:source!.id});
  const h=await scoreWorkspaceHarness(t,leaf,undefined,{workspace:scoreWorkspaceState(editor),actions:{
    async sourceView(id,_revision,pitch,layout){return scoreWorkspaceState(editor,id,pitch,layout);},
    async edit(){throw Error('Unexpected edit');},async history(){throw Error('Unexpected history');}
  }});
  await h.view.whenIdle();
  const picker=h.view.element.querySelector<HTMLSelectElement>('select[aria-label="Score source"]')!;
  async function select(id:string){picker.value=id;picker.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));await h.view.whenIdle();}
  await select(source!.id);h.control('Review comments…').click();
  const gate=Promise.withResolvers<void>(),started=Promise.withResolvers<void>();
  h.setUnfoldGate(gate.promise,()=>started.resolve());
  const action=[...h.view.element.querySelectorAll<HTMLButtonElement>('.score-review-comments button')].find(b=>b.textContent==='Show location')!;
  action.click();await started.promise;picker.focus();await select(other!.id);
  gate.resolve();await h.view.whenIdle();await Promise.resolve();
  assert.equal(h.view.sourceId,other!.id);assert.equal(h.reveals.length,0);assert.equal(h.dom.window.document.activeElement,picker);
});

test('keyboard beat entry keeps multiline text across a stale revision and admits only the newly confirmed address',async t=>{
  const h=await scoreWorkspaceHarness(t);await h.view.whenIdle();
  h.control('Add review comment').click();
  const panel=h.view.element.querySelector<HTMLElement>('.score-review-comments')!, text=panel.querySelector('textarea')!;
  const inputs=panel.querySelectorAll<HTMLInputElement>('.score-review-position input');
  inputs[1]!.value='2';inputs[2]!.value='3/2';text.value='A\nB';
  text.dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));
  const b=(label:string)=>[...panel.querySelectorAll('button')].find(b=>b.textContent===label)!;
  await h.editor.apply([{type:'add-review-comment',text:'concurrent',target:[{kind:'note',noteId:'bass'}]}],0);
  h.view.update(h.snapshot());await h.view.whenIdle();
  assert.equal(text.value,'A\nB');assert.equal(b('Save comment').disabled,true);
  b('Use current selection').click();b('Save comment').click();await h.view.whenIdle();
  const c=h.editor.snapshot().reviewComments!.find(c=>c.text==='A\nB')!;
  assert.equal(c.anchors[0]!.kind,'staff');assert.deepEqual(c.anchors[0]!.last,{partId:'P1',partName:c.anchors[0]!.last.partName,staff:1,measureIndex:1,offset:'1/2'});
});

test('the open list selects a restored sole comment in the editor and in read-only mode',async t=>{
  const h=await scoreWorkspaceHarness(t);
  await h.view.whenIdle();
  await h.clickNote('chord');
  h.control('Add review comment').click();
  const panel=h.view.element.querySelector<HTMLElement>('.score-review-comments')!;
  const text=panel.querySelector('textarea')!, list=panel.querySelector<HTMLSelectElement>('[name=review-comment]')!;
  const status=panel.querySelector('[role=status]')!, reading=panel.querySelector<HTMLElement>('.score-review-reading')!;
  async function press(label:string){h.control(label).click();await h.view.whenIdle();}
  text.value='Enter together\non beat one';
  text.dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));
  await press('Save comment');
  const saved=h.editor.snapshot().reviewComments![0]!, address=status.textContent;
  await press('Delete comment');
  assert.equal(list.options.length,0);
  await press('Undo');
  assert.equal(list.value,saved.id);
  assert.equal(text.closest('[hidden]'),null);
  assert.equal(text.value,saved.text);
  assert.equal(status.textContent,address);
  await press('Redo');
  assert.equal(list.options.length,0);
  assert.ok(text.closest('[hidden]'));
  assert.equal(status.textContent,'No review comments');

  h.view.setReadOnly(true);
  await h.editor.undo(h.editor.snapshot().revision);
  h.view.update(h.snapshot());await h.view.whenIdle();
  assert.equal(list.value,saved.id);
  assert.equal(reading.closest('[hidden]'),null);
  assert.equal(reading.textContent,saved.text);
  assert.equal(status.textContent,address);
  assert.ok(text.closest('[hidden]'));
});

test('history preserves a new draft and edits to a temporarily removed comment',async t=>{
  const h=await scoreWorkspaceHarness(t);
  const first=await h.editor.apply([{type:'add-review-comment',text:'First cue',target:[{kind:'note',noteId:'chord'}]}],0);
  h.view.update(h.snapshot());await h.view.whenIdle();
  await h.clickNote('chord');
  const panel=h.view.element.querySelector<HTMLElement>('.score-review-comments')!;
  const text=panel.querySelector('textarea')!, list=panel.querySelector<HTMLSelectElement>('[name=review-comment]')!;
  function type(value:string){text.value=value;text.dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));}
  async function press(label:string){h.control(label).click();await h.view.whenIdle();}
  await press('Review comments…');
  await press('Delete comment');
  await press('Add review comment');
  type('Second cue');
  await press('Undo');
  assert.equal(list.options[0]?.value,first.createdCommentIds![0]);
  assert.ok(list.closest('[hidden]'));
  assert.equal(text.value,'Second cue');
  assert.equal(h.control('Save comment').disabled,true);
  await press('Use current selection');
  await press('Save comment');
  const second=h.editor.snapshot().reviewComments!.find(c=>c.text==='Second cue')!;
  assert.equal(list.value,second.id);
  assert.notEqual(second.id,first.createdCommentIds![0]);

  type('Second cue\nwith an upbeat');
  await press('Undo');
  assert.equal(h.editor.snapshot().reviewComments!.length,1);
  assert.equal(list.options[0]?.value,first.createdCommentIds![0]);
  assert.equal(text.closest('[hidden]'),null);
  assert.equal(text.value,'Second cue\nwith an upbeat');
  assert.equal(h.control('Save comment').disabled,true);
  await press('Redo');
  assert.equal(list.value,second.id);
  assert.equal(text.value,'Second cue\nwith an upbeat');
  assert.equal(h.control('Save comment').disabled,true);
  await press('Use current selection');
  await press('Save comment');
  assert.deepEqual(h.editor.snapshot().reviewComments!.map(c=>[c.id,c.text]),[
    [first.createdCommentIds![0],'First cue'],[second.id,'Second cue\nwith an upbeat'],
  ]);
});

test('Review comment menu captures a chord member, discrete heads and keyboard beats; list edits and navigates the saved marker',async t=>{
  const h=await scoreWorkspaceHarness(t),root=h.view.element,w=h.dom.window;
  const panel=root.querySelector<HTMLElement>('.score-review-comments')!;
  const action=(label:string)=>[...panel.querySelectorAll('button')].find(b=>(b.getAttribute('aria-label')??b.textContent)===label&&!b.closest('[hidden]'));
  const press=async(label:string)=>{const control=action(label);assert.ok(control,label);control.click();await h.view.whenIdle();};
  const text=panel.querySelector('textarea')!;
  async function add(value:string){
    h.control('Add review comment').click();
    assert.equal(w.document.activeElement,text);assert.ok(panel.querySelector('[name=review-comment]')!.closest('[hidden]'));
    for(const unavailable of ['Delete comment','Previous comment','Show location'])assert.equal(action(unavailable),undefined);
    text.value=value;text.dispatchEvent(new w.Event('input',{bubbles:true}));
    await press('Save comment');
  }
  await h.view.whenIdle();await h.clickNote('chord');await add('<b>chord</b>');
  const first=h.editor.snapshot().reviewComments![0]!;
  assert.deepEqual(first.anchors.map(a=>a.kind==='note'&&a.noteId),['chord']);
  assert.equal(panel.querySelector('select')?.value,first.id);assert.equal(text.value,'<b>chord</b>');
  await press('Close');await h.clickNote('melody');await h.clickNote('next',{ctrlKey:true});await add('separate');
  assert.deepEqual(h.editor.snapshot().reviewComments![1]!.anchors.map(a=>a.kind==='note'&&a.noteId),['melody','next']);
  await press('Previous comment');assert.equal(text.value,'<b>chord</b>');assert.equal(h.reveals.at(-1)?.partId,'P1');
  await press('Use current selection');h.interactions().review!.pick!({kind:'point',position:{partId:'P1',staff:1,measureIndex:1,offset:'2'}});
  text.value='empty beat';text.dispatchEvent(new w.Event('input',{bubbles:true}));await press('Save comment');
  const updated=h.editor.snapshot().reviewComments!.find(c=>c.id===first.id)!;
  assert.equal(updated.text,'empty beat');assert.equal(updated.anchors[0]?.kind,'staff');
  await press('Delete comment');assert.equal(h.editor.snapshot().reviewComments?.length,1);
  h.control('Undo').click();await h.view.whenIdle();assert.equal(h.editor.snapshot().reviewComments?.find(c=>c.id===first.id)?.text,'empty beat');
  h.control('Redo').click();await h.view.whenIdle();assert.equal(h.editor.snapshot().reviewComments?.find(c=>c.id===first.id),undefined);
  h.control('Show comment markers').click();await h.view.whenIdle();assert.equal(h.decoration().reviewComments,undefined);
  h.control('Show comment markers').click();await h.view.whenIdle();assert.equal(h.decoration().reviewComments?.length,1);
});
