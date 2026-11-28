import assert from 'node:assert/strict';
import test from 'node:test';
import { markedState, markedWorkspace } from './support/source-fingering.js';

async function navigation(t: test.TestContext, localNoteId = 'other') {
  const {state, document} = markedState();
  const requests: string[] = [], gate = Promise.withResolvers<void>();
  const h = await markedWorkspace(t, { async sourceView(id, revision) {
    if (!id) return state;
    requests.push(id);
    if (requests.length === 1) await gate.promise;
    return {...state, sourceId:id, document:{...document, revision, version:1, pitchView:'written'}};
  }});
  const marks = state.document.sourceFingerings!;
  h.view.update({...state,document:{...state.document,sourceFingerings:{...marks,tail:{...marks.tail!,localNoteId}}}});
  await h.clickNote('tail');
  Object.defineProperty(h.dom.window.document,'hasFocus',{value:()=>true});
  const go = h.control('Go to source note');
  assert.match(go.getAttribute('aria-label')!, /Go to source note.*Source 2.*bar in source order 1.*staff 1.*Guitar/u);
  go.focus(); go.click();
  return {...h, gate, requests};
}

test('source navigation resolves the exact source and local note and gives unbound notes the selection list', async t => {
  for (const fallback of [false,true]) {
    const h = await navigation(t);
    if (fallback) h.setUnresolved(['other']);
    assert.deepEqual(h.requests,['second']);
    h.gate.resolve(); await h.view.whenIdle();
    assert.deepEqual(Array.from(h.view.selection()),['other']);
    const target = fallback ? h.field('note-selection') : h.view.element.querySelector('[data-note-id=other]');
    assert.equal(h.dom.window.document.activeElement,target);
    assert.equal(h.field('score-source').value,'second');
    assert.equal(h.reveals.at(-1)?.offset,'2');
    h.set('score-source','first','change'); await h.view.whenIdle();
    assert.deepEqual(Array.from(h.view.selection()),[]);
  }
});

test('a pending source jump follows only its unchanged owner locator', async t => {
  for (const change of ['reordered','metadata','removed','reverted']) {
    const h = await navigation(t), marks=h.state.document.sourceFingerings!;
    const old=marks.tail!, ordered={staff:old.staff,measureIndex:old.measureIndex,localNoteId:old.localNoteId,sourceId:old.sourceId};
    const changed={...old,sourceId:'first',localNoteId:'plain'};
    const {tail:_tail,...rest}=marks;
    const locators=change==='removed'?rest:{...rest,tail:change==='reordered'?ordered:changed};
    const pending=h.view.update({...h.state,document:{...h.state.document,sourceFingerings:locators}});
    if (change==='reverted') h.view.update(h.state);
    h.dom.window.document.documentElement.lang='zh-CN'; h.view.translate();
    h.gate.resolve(); await pending; await h.view.whenIdle();
    const kept=change==='reordered';
    assert.deepEqual(Array.from(h.view.selection()),kept ? ['other'] : [],change);
    assert.equal(h.reveals.length,Number(kept),change);
    assert.equal(h.dom.window.document.activeElement?.getAttribute('data-note-id'),kept ? 'other' : null,change);
  }
});

test('a tied source target keeps its exact segment as the fallback selection and cursor', async t => {
  const h = await navigation(t,'tail'); h.setUnresolved(['first','tail']);
  h.gate.resolve(); await h.view.whenIdle(); h.view.translate(); await h.view.whenIdle();
  assert.deepEqual(Array.from(h.view.selection()),['first','tail']);
  assert.equal(h.field('note-selection').value,'tail');
  assert.equal(h.field('cursor-beat').value,'2');
  assert.equal(h.dom.window.document.activeElement,h.field('note-selection'));
});

test('late source queries respect focus changes, new source visits, revision changes and disposal', async t => {
  for (const interruption of ['focus','revisit','revision','dispose']) {
    const h = await navigation(t);
    const outside = h.dom.window.document.createElement('button');
    h.dom.window.document.body.append(outside);
    if (interruption === 'focus') outside.focus();
    if (interruption === 'revisit') {
      h.set('score-source','first','change'); h.set('score-source','second','change');
    }
    if (interruption === 'revision') await h.view.update({...h.state,document:{...h.state.document,revision:1}});
    if (interruption === 'dispose') h.view.dispose();
    h.gate.resolve(); await h.view.whenIdle();
    assert.equal(h.reveals.length,0,interruption); assert.deepEqual(Array.from(h.view.selection()),[],interruption);
    if (interruption === 'focus') assert.equal(h.dom.window.document.activeElement,outside);
  }
});

test('focus transferred during source engraving or unfolding stays with the new control', async t => {
  for (const phase of ['render','unfold']) {
    const h = await navigation(t), delayed = Promise.withResolvers<void>(), started = Promise.withResolvers<void>();
    if (phase === 'render') h.setRenderGate(delayed.promise);
    else h.setUnfoldGate(delayed.promise,started.resolve);
    h.gate.resolve();
    if (phase === 'unfold') await started.promise;
    else await new Promise(resolve => setImmediate(resolve));
    const outside = h.dom.window.document.createElement('input'); h.dom.window.document.body.append(outside); outside.focus();
    delayed.resolve(); await h.view.whenIdle();
    assert.equal(h.dom.window.document.activeElement,outside); assert.equal(h.reveals.length,0);
    assert.deepEqual(Array.from(h.view.selection()),phase === 'render' ? [] : ['other']);
  }
});
