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
  const item=h.control('Review comments…'),menu=item.closest('[role=menu]')!;
  const trigger=h.view.element.querySelector('[role=menu][aria-label=Score]')!.previousElementSibling as HTMLButtonElement;
  const toggle=()=>{trigger.click();(menu.previousElementSibling as HTMLButtonElement).click();item.click();};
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

test('review filters share navigation, resolve and reopen with exact commands and recover focus through history',async t=>{
  const h=await scoreWorkspaceHarness(t);
  const added=await h.editor.apply([
    {type:'add-review-comment',text:'First',target:[{kind:'note',noteId:'chord'}]},
    {type:'add-review-comment',text:'Second',target:[{kind:'note',noteId:'next'}]},
  ],0);
  const [first,second]=added.createdCommentIds!;
  h.view.update(h.snapshot());await h.view.whenIdle();h.control('Review comments…').click();
  const panel=h.view.element.querySelector<HTMLElement>('.score-review-comments')!,doc=h.dom.window.document;
  const list=panel.querySelector<HTMLSelectElement>('[name=review-comment]')!,filter=panel.querySelector<HTMLSelectElement>('[name=review-filter]')!;
  const text=panel.querySelector('textarea')!,status=panel.querySelector('[role=status]')!;
  assert.ok(filter);assert.equal(filter.value,'all');
  const select=(value:string)=>{filter.value=value;filter.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));};
  const press=async(label:string)=>{const b=h.control(label);b.focus();b.click();await h.view.whenIdle();};
  select('open');await press('Next comment');assert.equal(list.value,second);
  await press('Mark as resolved');assert.equal(list.value,first);assert.equal(doc.activeElement,list);
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls.at(-1)?.edits)),[{type:'update-review-comment',commentId:second,resolution:'resolved'}]);
  assert.equal(text.value,'First');assert.match(status.textContent!,/^Open/);
  await press('Mark as resolved');assert.equal(list.options.length,0);assert.equal(doc.activeElement,filter);
  assert.equal(status.textContent,'No open comments');
  await press('Undo');assert.equal(list.value,first);assert.equal(doc.activeElement,h.view.element.querySelector('[data-canvas]'));assert.equal(filter.value,'open');
  await press('Redo');assert.equal(list.options.length,0);assert.equal(doc.activeElement,h.view.element.querySelector('[data-canvas]'));
  const toolbar=h.control('Undo');toolbar.focus();
  await h.editor.undo(h.editor.snapshot().revision);h.view.update(h.snapshot());await h.view.whenIdle();
  assert.equal(doc.activeElement,toolbar);assert.equal(list.value,first);assert.equal(filter.value,'open');
  await h.editor.redo(h.editor.snapshot().revision);h.view.update(h.snapshot());await h.view.whenIdle();
  assert.equal(doc.activeElement,toolbar);assert.equal(list.options.length,0);
  select('resolved');assert.equal(list.options.length,2);await press('Next comment');assert.equal(list.value,second);
  await press('Reopen comment');assert.equal(list.value,first);assert.equal(doc.activeElement,list);
  assert.equal(h.editor.snapshot().reviewComments!.find(c=>c.id===second)?.resolution,undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls.at(-1)?.edits)),[{type:'update-review-comment',commentId:second,resolution:'open'}]);
  h.interactions().review!.open(second!);assert.equal(filter.value,'all');assert.equal(list.value,second);
  assert.equal(h.decoration().reviewComments?.length,2);
});

test('resolution and filtering preserve text and target drafts across removal, reattachment and stale revisions',async t=>{
  const h=await scoreWorkspaceHarness(t);
  const added=await h.editor.apply([{type:'add-review-comment',text:'Entry',target:[{kind:'note',noteId:'chord'}]}],0);
  h.view.update(h.snapshot());await h.view.whenIdle();h.control('Review comments…').click();
  const panel=h.view.element.querySelector<HTMLElement>('.score-review-comments')!,text=panel.querySelector('textarea')!;
  const filter=panel.querySelector<HTMLSelectElement>('[name=review-filter]')!;
  const type=(value:string)=>{text.value=value;text.dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));};
  const press=async(label:string)=>{h.control(label).click();await h.view.whenIdle();};
  type('Entry\nwait for cue');assert.equal(filter.disabled,true);assert.equal(h.control('Mark as resolved').disabled,true);
  await press('Undo');assert.equal(text.value,'Entry\nwait for cue');assert.equal(filter.disabled,true);
  await press('Redo');assert.equal(text.value,'Entry\nwait for cue');assert.equal(h.control('Mark as resolved').disabled,true);
  await press('Use current selection');assert.equal(filter.disabled,true);assert.equal(h.control('Mark as resolved').disabled,true);
  await press('Save comment');assert.equal(filter.disabled,false);assert.equal(h.control('Mark as resolved').disabled,false);
  const id=added.createdCommentIds![0]!;
  await h.editor.apply([{type:'update-review-comment',commentId:id,resolution:'resolved'}],h.editor.snapshot().revision);
  h.view.update(h.snapshot());await h.view.whenIdle();
  assert.equal(text.value,'Entry\nwait for cue');assert.equal(h.control('Reopen comment').disabled,false);
  await press('Reopen comment');assert.equal(h.calls.at(-1)?.revision,h.editor.snapshot().revision-1);
  await press('Add review comment');type('New cue');assert.equal(filter.disabled,true);
  assert.ok(h.control('Mark as resolved').closest('[hidden]'));
});

test('resolving preserves later user focus while the exact edit is pending',async t=>{
  const h=await scoreWorkspaceHarness(t);
  await h.editor.apply([{type:'add-review-comment',text:'Entry',target:[{kind:'note',noteId:'chord'}]}],0);
  h.view.update(h.snapshot());await h.view.whenIdle();h.control('Review comments…').click();
  const panel=h.view.element.querySelector<HTMLElement>('.score-review-comments')!,filter=panel.querySelector<HTMLSelectElement>('[name=review-filter]')!;
  filter.value='open';filter.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
  const gate=Promise.withResolvers<void>();h.setGate(gate.promise);
  const resolve=h.control('Mark as resolved');resolve.focus();resolve.click();
  assert.equal(h.dom.window.document.activeElement,panel);assert.equal(filter.disabled,true);
  const close=h.control('Close');close.focus();gate.resolve();await h.view.whenIdle();
  assert.equal(h.dom.window.document.activeElement,close);assert.equal(panel.querySelector('[role=status]')!.textContent,'No open comments');
});

test('filtering to an empty result retires a pending source reveal without reopening its comment',async t=>{
  const {owner,sourceId}=fragmentTuningProject(),editor=await createScoreOwnerEditor(owner);
  await editor.apply([{type:'add-review-comment',text:'Hidden beat',target:[{kind:'point',position:{partId:'P',staff:1,measureIndex:0,offset:'0'}}]}],0,{sourceId});
  const gate=Promise.withResolvers<void>(),started=Promise.withResolvers<void>();
  const h=await scoreWorkspaceHarness(t,owner.sources[0]!.document,undefined,{workspace:scoreWorkspaceState(editor),actions:{
    async sourceView(id,_revision,pitch,layout){if(id===sourceId){started.resolve();await gate.promise;}return scoreWorkspaceState(editor,id,pitch,layout);},
    async edit(){throw Error('Unexpected edit');},async history(){throw Error('Unexpected history');}
  }});
  await h.view.whenIdle();h.control('Review comments…').click();
  const panel=h.view.element.querySelector<HTMLElement>('.score-review-comments')!,filter=panel.querySelector<HTMLSelectElement>('[name=review-filter]')!;
  h.control('Show location').click();await started.promise;
  filter.focus();filter.value='resolved';filter.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
  gate.resolve();await h.view.whenIdle();
  assert.equal(filter.value,'resolved');assert.equal(h.reveals.length,0);assert.equal(h.dom.window.document.activeElement,filter);
  assert.equal(panel.querySelector('[role=status]')!.textContent,'No resolved comments');
});

for(const draft of ['text','new','reattach'] as const)test('external markers and comment navigation preserve a '+draft+' draft until save or close',async t=>{
  const h=await scoreWorkspaceHarness(t);
  const added=await h.editor.apply([{type:'add-review-comment',text:'Resolved entry',target:[{kind:'note',noteId:'chord'}]},
    {type:'add-review-comment',text:'Open cue',target:[{kind:'note',noteId:'next'}]}],0);
  const [first,second]=added.createdCommentIds!;
  await h.editor.apply([{type:'update-review-comment',commentId:first!,resolution:'resolved'}],1);
  h.view.update(h.snapshot());await h.view.whenIdle();h.control('Review comments…').click();
  const panel=h.view.element.querySelector<HTMLElement>('.score-review-comments')!,text=panel.querySelector('textarea')!;
  const filter=panel.querySelector<HTMLSelectElement>('[name=review-filter]')!,list=panel.querySelector<HTMLSelectElement>('[name=review-comment]')!;
  filter.value='resolved';filter.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
  const position={partId:'P1',staff:1,measureIndex:1,offset:'1'};
  if(draft==='new')h.control('Add review comment').click();
  if(draft==='reattach'){h.control('Use current selection').click();h.interactions().review!.pick!({kind:'point',position});}
  text.value=draft+' draft\nkeep the breath';text.dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));
  const before={text:text.value,id:list.value,status:panel.querySelector('[role=status]')!.textContent};
  h.interactions().review!.open(second!);
  assert.equal(filter.value,'resolved');assert.equal(text.value,before.text);assert.equal(list.value,before.id);
  assert.equal(list.disabled,true);assert.equal(h.control('Previous comment').disabled,true);assert.equal(h.control('Next comment').disabled,true);
  list.value=first!;list.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
  h.control('Add review comment').click();
  assert.equal(text.value,before.text);assert.equal(list.value,before.id);assert.equal(panel.querySelector('[role=status]')!.textContent,before.status);
  h.control('Save comment').click();await h.view.whenIdle();
  const saved=h.editor.snapshot().reviewComments!.find(c=>c.text===before.text)!;assert.ok(saved);
  assert.equal(saved.id===first,draft!=='new');assert.equal(saved.resolution,draft==='new'?undefined:'resolved');
  if(draft==='reattach')assert.deepEqual(saved.anchors[0]!.last,{...position,partName:saved.anchors[0]!.last.partName});
  h.interactions().review!.open(second!);assert.equal(filter.value,'all');assert.equal(list.value,second);assert.equal(text.value,'Open cue');
  text.value='Discard on close';text.dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));
  panel.querySelector<HTMLButtonElement>('[data-icon-label=Close]')!.click();h.interactions().review!.open(first!);
  assert.equal(list.value,first);assert.equal(text.value,h.editor.snapshot().reviewComments!.find(c=>c.id===first)!.text);
});

test('an explicit filtered-out marker retires an older source reveal and keeps the newly selected ID',async t=>{
  const {owner,sourceId}=fragmentTuningProject(),editor=await createScoreOwnerEditor(owner);
  const added=await editor.apply([{type:'add-review-comment',text:'A hidden open',target:[{kind:'point',position:{partId:'P',staff:1,measureIndex:0,offset:'0'}}]},
    {type:'add-review-comment',text:'B visible resolved',target:[{kind:'point',position:{partId:'P',staff:1,measureIndex:0,offset:'1'}}]}],0,{sourceId});
  const [a,b]=added.createdCommentIds!;await editor.apply([{type:'update-review-comment',commentId:b!,resolution:'resolved'}],1);
  const gate=Promise.withResolvers<void>(),started=Promise.withResolvers<void>();t.after(()=>gate.resolve());
  const h=await scoreWorkspaceHarness(t,owner.sources[0]!.document,undefined,{workspace:scoreWorkspaceState(editor),actions:{
    async sourceView(id,_revision,pitch,layout){if(id===sourceId){started.resolve();await gate.promise;}return scoreWorkspaceState(editor,id,pitch,layout);},
    async edit(){throw Error('Unexpected edit');},async history(){throw Error('Unexpected history');}
  }});
  await h.view.whenIdle();h.control('Review comments…').click();
  const panel=h.view.element.querySelector<HTMLElement>('.score-review-comments')!,filter=panel.querySelector<HTMLSelectElement>('[name=review-filter]')!,list=panel.querySelector<HTMLSelectElement>('[name=review-comment]')!;
  filter.value='open';filter.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));assert.equal(list.value,a);
  h.control('Show location').click();await started.promise;h.interactions().review!.open(b!);
  assert.equal(filter.value,'all');assert.equal(list.value,b);const focused=h.dom.window.document.activeElement;
  gate.resolve();await h.view.whenIdle();
  assert.equal(list.value,b);assert.equal(filter.value,'all');assert.equal(h.reveals.length,0);assert.equal(h.dom.window.document.activeElement,focused);
});

for(const during of ['stay','move','close'] as const)test('failed resolution restores its available trigger and respects '+during+' focus',async t=>{
  const document=importScoreDocument(annotatedScore),editor=await createScoreOwnerEditor(document);
  const added=await editor.apply([{type:'add-review-comment',text:'Entry',target:[{kind:'note',noteId:'chord'}]}],0),id=added.createdCommentIds![0]!;
  await editor.apply([{type:'update-review-comment',commentId:id,resolution:'resolved'}],1);
  const started=Promise.withResolvers<void>(),gate=Promise.withResolvers<void>();t.after(()=>gate.resolve());let attempts=0;
  const h=await scoreWorkspaceHarness(t,document,undefined,{workspace:scoreWorkspaceState(editor),actions:{
    async edit(edits,revision){if(++attempts===1){started.resolve();await gate.promise;throw Error('Synthetic revision conflict');}await editor.apply(JSON.parse(JSON.stringify(edits)),revision);return scoreWorkspaceState(editor);},
    async history(){throw Error('Unexpected history');}
  }});
  await h.view.whenIdle();h.control('Review comments…').click();
  const panel=h.view.element.querySelector<HTMLElement>('.score-review-comments')!,button=h.control('Reopen comment');
  button.focus();button.click();await started.promise;
  if(during!=='stay'){panel.querySelector<HTMLButtonElement>('[data-icon-label=Close]')!.focus();if(during==='close')panel.querySelector<HTMLButtonElement>('[data-icon-label=Close]')!.click();}
  const other=h.dom.window.document.activeElement;gate.resolve();await h.view.whenIdle();
  assert.equal(editor.snapshot().reviewComments?.[0]?.resolution,'resolved');
  if(during==='stay'){
    assert.equal(button.disabled,false);assert.equal(h.dom.window.document.activeElement,button);
    button.click();await h.view.whenIdle();assert.equal(attempts,2);assert.equal(editor.snapshot().reviewComments?.[0]?.resolution,undefined);
    assert.equal(h.dom.window.document.activeElement,h.control('Mark as resolved'));
  }else {assert.equal(h.dom.window.document.activeElement,other);assert.equal(panel.hidden,during==='close');}
});

for(const scenario of [
  {action:'new',outcome:'success',reopen:'B'}, {action:'new',outcome:'failure',reopen:'B'},
  {action:'resolution',outcome:'success',reopen:'B'}, {action:'resolution',outcome:'failure',reopen:'B'},
  {action:'resolution',outcome:'success',reopen:'A'}, {action:'resolution',outcome:'failure',reopen:'A'},
] as const)test('late '+scenario.action+' '+scenario.outcome+' receipt preserves the reopened '+scenario.reopen+' form',async t=>{
  const h=await scoreWorkspaceHarness(t);
  const added=await h.editor.apply([{type:'add-review-comment',text:'A',target:[{kind:'note',noteId:'chord'}]},
    {type:'add-review-comment',text:'B',target:[{kind:'note',noteId:'next'}]}],0),[a,b]=added.createdCommentIds!;
  await h.editor.apply([{type:'update-review-comment',commentId:a!,resolution:'resolved'}],1);
  h.view.update(h.snapshot());await h.view.whenIdle();h.interactions().review!.open(a!);
  const panel=h.view.element.querySelector<HTMLElement>('.score-review-comments')!,text=panel.querySelector('textarea')!,status=panel.querySelector('[role=status]')!;
  const list=panel.querySelector<HTMLSelectElement>('[name=review-comment]')!,gate=Promise.withResolvers<void>();h.setGate(gate.promise);t.after(()=>gate.resolve());
  if(scenario.outcome==='failure')h.reject();
  if(scenario.action==='new'){
    h.control('Add review comment').click();text.value='Created A';text.dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));h.control('Save comment').click();
  }else{const button=h.control('Reopen comment');button.focus();button.click();}
  assert.equal(h.calls.length,1);
  const close=panel.querySelector<HTMLButtonElement>('[data-icon-label=Close]')!;close.click();h.interactions().review!.open(scenario.reopen==='A'?a!:b!);
  close.focus();const before={id:list.value,text:text.value,status:status.textContent,focus:h.dom.window.document.activeElement};
  gate.resolve();await h.view.whenIdle();
  assert.equal(list.value,before.id);assert.equal(text.value,before.text);assert.equal(h.dom.window.document.activeElement,before.focus);
  assert.equal(status.textContent,scenario.action==='resolution'&&scenario.outcome==='success'&&scenario.reopen==='A'?before.status!.replace(/^Resolved/,'Open'):before.status);
  const saved=h.editor.snapshot().reviewComments!;
  if(scenario.action==='new')assert.equal(saved.some(c=>c.text==='Created A'),scenario.outcome==='success');
  else assert.equal(saved.find(c=>c.id===a)?.resolution,scenario.outcome==='success'?undefined:'resolved');
});

test('denied comment creation preserves hidden markers and the current draft',async t=>{
  const h=await scoreWorkspaceHarness(t);
  const added=await h.editor.apply([{type:'add-review-comment',text:'Entry',target:[{kind:'note',noteId:'chord'}]}],0);
  h.view.update(h.snapshot());await h.view.whenIdle();h.interactions().review!.open(added.createdCommentIds![0]!);
  const panel=h.view.element.querySelector<HTMLElement>('.score-review-comments')!,text=panel.querySelector('textarea')!,toggle=h.control('Show comment markers');
  text.value='Keep this draft';text.dispatchEvent(new h.dom.window.Event('input',{bubbles:true}));toggle.click();await h.view.whenIdle();
  assert.equal(toggle.getAttribute('aria-checked'),'false');assert.equal(h.decoration().reviewComments,undefined);
  h.control('Add review comment').click();await h.view.whenIdle();
  assert.equal(text.value,'Keep this draft');assert.equal(toggle.getAttribute('aria-checked'),'false');assert.equal(h.decoration().reviewComments,undefined);
  h.control('Save comment').click();await h.view.whenIdle();h.control('Add review comment').click();await h.view.whenIdle();
  assert.equal(toggle.getAttribute('aria-checked'),'true');assert.equal(h.decoration().reviewComments?.length,1);assert.equal(text.value,'');
});
