import assert from 'node:assert/strict';
import test from 'node:test';
import { createScoreOwnerEditor } from '../../../src/score/editor.js';
import { indexScoreView } from '../../../src/score/index.js';
import { scoreWorkspaceState } from '../../../src/score/workspace-state.js';
import { fragmentTuningProject } from '../../score/support/fragment-tuning.js';
import { markedState, markedWorkspace, propertyControls } from './support/source-fingering.js';
import { scoreWorkspaceHarness } from './support/workspace.js';

function withUnknownAttackString(xml: string) {
  const secondString = '<staff-tuning line="5"><tuning-step>B</tuning-step><tuning-octave>3</tuning-octave></staff-tuning>';
  return xml.replace(secondString,'').replace('<capo>5</capo>',secondString+'<capo>5</capo>');
}

async function projectWorkspace(t: test.TestContext, unknownAttack = false) {
  const {owner, sourceId, localNoteId, displayId} = fragmentTuningProject();
  const document = owner.sources[0]!.document;
  if (unknownAttack) document.xml = withUnknownAttackString(document.xml);
  const editor = await createScoreOwnerEditor(owner);
  const gate = Promise.withResolvers<void>(), committed = Promise.withResolvers<void>();
  const h = await scoreWorkspaceHarness(t, document, undefined, {workspace:scoreWorkspaceState(editor), actions:{
    async sourceView(id, _revision, mode, layoutId) { return scoreWorkspaceState(editor,id,mode,layoutId); },
    async edit(edits, revision, pitchView) {
      const result = await editor.apply(JSON.parse(JSON.stringify(edits)),revision,pitchView ? {pitchView} : {});
      committed.resolve(); await gate.promise;
      return {...scoreWorkspaceState(editor), ...(result.selection ? {edit:{selection:result.selection}} : {})};
    },
    async history(direction, revision) { await editor[direction](revision); return scoreWorkspaceState(editor); },
  }});
  await h.view.whenIdle(); await h.clickNote(displayId);
  const sourceNote = () => indexScoreView(editor.documentView(sourceId),true).notes.get(localNoteId)!.view;
  return {...h, ...propertyControls(h), editor, gate, committed, displayId, sourceNote};
}

test('a local edit resolves the source fingering and preserves newer input across its broadcast and reply', async t => {
  const h = await projectWorkspace(t);
  const reference = h.view.element.querySelector<HTMLElement>('[data-source-fingering]')!;
  assert.equal(reference.textContent,'Source fingering · string 2, fret 3');
  h.set('string','2'); h.set('fret','3','change');
  await h.committed.promise;
  assert.deepEqual([h.sourceNote().midiPitch,h.sourceNote().tab],[67,{string:2,fret:8}]);
  assert.equal(h.field('string').disabled,false); assert.equal(h.field('fret').disabled,false);
  h.set('fret','0','change'); assert.equal(h.editor.documentView().revision,1);
  await h.view.update(scoreWorkspaceState(h.editor));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.field('fret').disabled,false); assert.equal(h.field('fret').value,'0');
  h.gate.resolve(); await h.view.whenIdle();
  assert.ok(reference.closest('[hidden]'));
  assert.deepEqual([h.field('string').value,h.field('fret').value],['2','0']);
  h.submit(); await h.view.whenIdle();
  assert.deepEqual([h.sourceNote().midiPitch,h.sourceNote().tab],[64,{string:2,fret:5}]);
  assert.deepEqual(indexScoreView(h.editor.documentView(),true).notes.get(h.displayId)!.view.tab,{string:2,fret:0});
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(h.sourceNote().midiPitch,67);
});

test('a property receipt keeps Undo available when the focused source control disappears and respects outside focus', async t => {
  for (const destination of ['canvas','outside','another window']) {
    const h = await projectWorkspace(t), page = h.dom.window.document;
    let windowFocused = true;
    Object.defineProperty(page,'hasFocus',{value:()=>windowFocused});
    const outside = page.createElement('input'); page.body.append(outside);
    h.set('string','2'); h.field('fret').focus(); h.set('fret','3','change');
    h.control('Go to source note').focus();
    if (destination === 'outside') outside.focus();
    if (destination === 'another window') {
      windowFocused = false;
      h.dom.window.dispatchEvent(new h.dom.window.Event('blur'));
    }
    h.gate.resolve(); await h.view.whenIdle();
    const canvas = h.view.element.querySelector<HTMLElement>('[data-canvas]')!;
    if (!windowFocused) { assert.notEqual(page.activeElement,canvas); continue; }
    assert.equal(page.activeElement,destination === 'outside' ? outside : canvas);
    page.activeElement!.dispatchEvent(new h.dom.window.KeyboardEvent('keydown',{key:'z',metaKey:true,bubbles:true}));
    await h.view.whenIdle();
    assert.equal(h.sourceNote().midiPitch,destination === 'outside' ? 67 : 62);
  }
});

test('explicit property Enter and toolbar history hand off keyboard focus for the next score command', async t => {
  const h = await projectWorkspace(t), page=h.dom.window.document;
  Object.defineProperty(page,'hasFocus',{value:()=>true});
  const fret=h.field('fret'), canvas=h.view.element.querySelector<HTMLElement>('[data-canvas]')!;
  const key=(value:string, mods: KeyboardEventInit = {}) => page.activeElement!.dispatchEvent(new h.dom.window.KeyboardEvent('keydown',{key:value,bubbles:true,cancelable:true,...mods}));
  h.set('string','2'); fret.focus(); h.set('fret','3');
  assert.equal(key('z',{metaKey:true}),true); assert.equal(page.activeElement,fret);
  key('Enter'); await h.committed.promise;
  await new Promise(resolve => setTimeout(resolve,20));
  h.gate.resolve(); await h.view.whenIdle();
  assert.equal(page.activeElement,canvas);
  key('z',{metaKey:true}); await h.view.whenIdle(); assert.equal(h.sourceNote().midiPitch,62);
  key('z',{metaKey:true,shiftKey:true}); await h.view.whenIdle(); assert.equal(h.sourceNote().midiPitch,67);
  const undo=h.control('Undo'); undo.focus(); undo.click(); await h.view.whenIdle();
  assert.equal(page.activeElement,canvas); assert.equal(h.sourceNote().midiPitch,62);
  key('z',{metaKey:true,shiftKey:true}); await h.view.whenIdle(); assert.equal(h.sourceNote().midiPitch,67);
  h.control('Add annotation…').click();
  const cancel = h.control('Cancel annotation'); cancel.focus(); assert.equal(page.activeElement,cancel);
  key('z',{metaKey:true}); await h.view.whenIdle();
  assert.equal(cancel.isConnected,false); assert.equal(page.activeElement,canvas); assert.equal(h.sourceNote().midiPitch,62);
});

test('unavailable source strings report their source location and leave a usable duration edit and correction', async t => {
  const h = await projectWorkspace(t,true); h.gate.resolve();
  const before = h.editor.snapshot();
  h.set('string','2'); h.set('fret','0','change'); await h.view.whenIdle();
  assert.deepEqual(h.editor.snapshot(),before);
  assert.match(h.view.element.querySelector('[role=alert]')!.textContent!, /source 1, Measure 1 · [^,]+, staff 1 \(Guitar\)/);
  h.set('dots','1','change'); await h.view.whenIdle();
  assert.equal(h.editor.documentView().revision,1, [h.field('note-value').value, h.field('dots').value, h.view.element.querySelector('[role=alert]')!.textContent].join(' / '));
  assert.equal(h.sourceNote().duration,'3/2');
  h.set('string','3'); h.set('fret','2','change'); await h.view.whenIdle();
  assert.deepEqual([h.sourceNote().midiPitch,h.sourceNote().tab],[62,{string:3,fret:7}]);
});

test('a new rhythm draft stays with the target whose local pitch receipt resolves the reference', async t => {
  const h = await projectWorkspace(t);
  h.set('string','2'); h.set('fret','3','change');
  await h.committed.promise;
  assert.equal(h.field('dots').disabled,false);
  h.set('dots','1','change');
  h.gate.resolve(); await h.view.whenIdle();
  assert.equal(h.editor.documentView().sourceFingerings,undefined);
  assert.equal(h.sourceNote().duration,'2');
  assert.equal(h.field('dots').value,'1');
  h.submit(); await h.view.whenIdle();
  assert.deepEqual([h.sourceNote().midiPitch,h.sourceNote().duration],[67,'3/2']);
});

test('a replacement source with the same projection cannot receive drafts from a pending property edit', async t => {
  const {owner, sourceId, localNoteId, displayId} = fragmentTuningProject();
  const document = owner.sources[0]!.document;
  document.xml = withUnknownAttackString(document.xml);
  const original = await createScoreOwnerEditor(owner);
  document.xml = document.xml.replace('id="'+localNoteId+'"','id="replacement"');
  const replacement = await createScoreOwnerEditor(owner);
  const initial = scoreWorkspaceState(original), next = scoreWorkspaceState(replacement);
  assert.equal(initial.document.xml,next.document.xml); assert.equal(initial.document.revision,next.document.revision);
  assert.deepEqual([initial,next].map(snapshot => snapshot.document.sourceFingerings?.[displayId]?.localNoteId),[localNoteId,'replacement']);
  const rejected = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let active = original, calls = 0;
  const h = await scoreWorkspaceHarness(t,document,undefined,{workspace:initial,actions:{
    async sourceView(id,_revision,mode,layoutId) { return scoreWorkspaceState(active,id,mode,layoutId); },
    async edit(edits,revision,pitchView) {
      const editor = active;
      calls++;
      try {
        const result = await editor.apply(JSON.parse(JSON.stringify(edits)),revision,pitchView ? {pitchView} : {});
        return {...scoreWorkspaceState(editor),edit:{selection:result.selection ?? []}};
      } catch (error) { rejected.resolve(); await release.promise; throw error; }
    },
    async history(direction,revision) { await active[direction](revision); return scoreWorkspaceState(active); },
  }});
  const controls = propertyControls(h);
  await h.view.whenIdle(); await h.clickNote(displayId);
  controls.set('string','2'); controls.set('fret','0','change'); await rejected.promise;
  assert.equal(controls.field('dots').disabled,false);
  controls.set('dots','1','change'); controls.set('fret','4');
  active = replacement;
  await h.view.update(next);
  release.resolve(); await h.view.whenIdle();
  controls.submit(); await h.view.whenIdle();
  const note = (editor: typeof original, id: string) => indexScoreView(editor.documentView(sourceId),true).notes.get(id)!.view;
  assert.deepEqual([note(original,localNoteId).duration,note(replacement,'replacement').duration],['2','2']);
  assert.deepEqual([calls,original.documentView().revision,replacement.documentView().revision],[1,0,0]);
  assert.deepEqual([controls.field('string').value,controls.field('fret').value,controls.field('dots').value],['','','0']);
});

test('a cleared destination fret stays empty when note entry starts', async t => {
  const h = await markedWorkspace(t); await h.clickNote('other');
  h.set('fret',''); h.set('string','2');
  h.control('Note input').click(); await h.key('Enter');
  assert.equal(h.commands.length,0); assert.equal(h.field('fret').value,'');
});

test('partial and rejected destination frets leave duration changes independent, including a zero fret', async t => {
  const h = await markedWorkspace(t); await h.clickNote('tail');
  assert.equal(h.field('note-input-mode').value, 'tab');
  assert.deepEqual([h.field('string').value, h.field('fret').value], ['', '']);
  h.set('fret','0','change'); await h.view.whenIdle();
  h.set('note-value','quarter','change'); await h.view.whenIdle();
  assert.deepEqual(h.commands.map(group => group.map(edit => edit.type)), [['set-duration']]);
  h.set('string','2','change'); await h.view.whenIdle();
  assert.deepEqual(h.commands.at(-1), [{type:'set-tab', noteId:'tail', string:2, fret:0}]);
  h.set('note-value','eighth','change'); await h.view.whenIdle();
  assert.deepEqual(h.commands.at(-1)?.map(edit => edit.type), ['set-duration']);
  h.set('fret','3'); h.submit(); await h.view.whenIdle();
  assert.deepEqual(h.commands.at(-1)?.map(edit => edit.type), ['set-tab','set-duration']);
});

test('same-number destination is submitted for each selected sustain representative', async t => {
  const h = await markedWorkspace(t); await h.clickNote('tail'); await h.clickNote('other', {ctrlKey:true});
  const reference = h.view.element.querySelector<HTMLElement>('[data-source-fingering]')!;
  assert.equal(reference.textContent,'Source fingerings: 1');
  assert.equal(h.control('Go to source note').hidden,true);
  h.set('string','2'); h.set('fret','3','change'); await h.view.whenIdle();
  assert.deepEqual(h.commands.at(-1), ['first','other'].map(noteId => ({type:'set-tab',noteId,string:2,fret:3})));
});

test('reference drafts follow exact note selection, language, revision and input mode', async t => {
  const h = await markedWorkspace(t); await h.clickNote('tail');
  h.set('fret','8');
  h.dom.window.document.documentElement.lang='zh-CN'; h.view.translate(); h.view.update(h.state); await h.view.whenIdle();
  assert.equal(h.field('fret').value,'8');
  const reference = h.view.element.querySelector<HTMLElement>('[data-source-fingering]')!;
  assert.equal(reference.textContent,'来源指法 · 2 弦 3 品');
  await h.clickNote('other'); assert.equal(h.field('fret').value,'');
  h.set('string','1'); h.set('fret','4'); h.set('note-input-mode','pitched','change');
  h.set('note-value','eighth','change'); await h.view.whenIdle();
  assert.deepEqual(h.commands.at(-1)?.map(edit => edit.type),['set-duration']);
  h.set('note-input-mode','tab','change');
  h.set('fret','6');
  h.view.update({...h.state, document: {...h.state.document, revision:1}}); await h.view.whenIdle();
  assert.equal(h.field('fret').value,'');
  await h.clickNote('plain'); assert.deepEqual([h.field('string').value,h.field('fret').value],['2','3']);
  assert.ok(reference.closest('[hidden]'));
});

test('a changed source locator retires its draft even when selection, XML and revision match', async t => {
  const h = await markedWorkspace(t); h.setUnresolved(['tail','plain']);
  await h.clickNote('tail'); h.set('string','1'); h.set('fret','8');
  const options = Array.from((h.field('note-selection') as HTMLSelectElement).options);
  assert.match(options.find(node => node.value === 'tail')!.textContent!, /Source fingering · string 2, fret 3/);
  assert.doesNotMatch(options.find(node => node.value === 'plain')!.textContent!, /Source fingering/);
  const marks = h.state.document.sourceFingerings!;
  h.view.update({...h.state, document:{...h.state.document,sourceFingerings:{...marks,tail:{...marks.tail!,sourceId:'first'}}}});
  await h.view.whenIdle();
  assert.deepEqual([h.field('string').value,h.field('fret').value],['','']);
  h.submit(); await h.view.whenIdle(); assert.equal(h.commands.length,0);
});

test('a new destination typed before a resolving receipt keeps its original selection scope', async t => {
  const {state, document} = markedState(), gate = Promise.withResolvers<void>();
  const h = await markedWorkspace(t, {async edit() {
    await gate.promise;
    return {...state,document:{...document,version:1,revision:1,pitchView:'written'},edit:{selection:['other']}};
  }});
  await h.clickNote('other');
  h.set('string','2'); h.set('fret','5','change'); h.set('fret','8');
  gate.resolve(); await h.view.whenIdle(); assert.equal(h.field('fret').value,'8');
  await h.clickNote('plain'); assert.equal(h.field('fret').value,'3');
});

test('chord entry waits for an explicit target and sends a reference-number match to the editor', async t => {
  const h = await markedWorkspace(t); await h.clickNote('tail');
  h.control('Add chord tone').click();
  assert.equal(h.field('fret').value,''); await h.key('Enter'); assert.equal(h.commands.length,0);
  h.set('string','2'); h.set('fret','3'); await h.key('Enter');
  assert.deepEqual(h.commands.at(-1),[{type:'add-chord-note', noteId:'tail', input:{kind:'tab',string:2,fret:3}}]);
});
