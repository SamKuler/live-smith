import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { createScoreOwnerEditor } from '../../../src/score/editor.js';
import type { ScoreStaffTuningInspection, ScoreStaffTuningPosition, ScoreStaffTuningScope } from '../../../src/score/staff-tuning-types.js';
import { scoreWorkspaceState, type ScoreWorkspaceState } from '../../../src/score/workspace-state.js';
import type { ScoreWorkspaceActions } from '../../../src/ui/client/score/workspace.js';
import { scoreWorkspaceHarness } from './support/workspace.js';
import { fragmentTuningProject } from '../../score/support/fragment-tuning.js';

const tabStaff = '<clef number="2"><sign>TAB</sign><line>5</line></clef><staff-details number="2"><staff-lines>3</staff-lines></staff-details>';
const score = importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Guitar</part-name></score-part></part-list>
  <part id="P"><measure number="1"><attributes><divisions>2</divisions><staves>2</staves>${tabStaff}</attributes>
  <forward><duration>2</duration></forward><note id="selected"><pitch><step>F</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>quarter</type><staff>2</staff></note>
  <note id="later"><pitch><step>E</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>quarter</type><staff>2</staff></note></measure></part></score-partwise>`);
const position: ScoreStaffTuningPosition = { partId: 'P', measureIndex: 0, offset: '1', staff: 2 };
const state: ScoreWorkspaceState = { document: { ...score, version: 1, pitchView: 'written' }, canUndo: false, canRedo: false };

function inspection(where: ScoreStaffTuningPosition, revision = 0, scope: ScoreStaffTuningScope = {}): ScoreStaffTuningInspection {
  return { documentRevision: revision, pitchView: scope.pitchView ?? 'written', position: where, source: { position: where }, lines: 3,
    strings: [
      { string: 1, pitch: { step: 'E', octave: 4 }, effectiveOpen: 68, declaredHere: false },
      { string: 2, pitch: { step: 'D', alter: -1, octave: 3 }, effectiveOpen: 49, declaredHere: true },
      { string: 3, pitch: null, effectiveOpen: null, declaredHere: false },
    ], capo: { value: 4, declaredHere: true },
  };
}

async function tuningWorkspace(t: test.TestContext, actions: Partial<ScoreWorkspaceActions> = {}, initial = state) {
  const h = await scoreWorkspaceHarness(t, score, undefined, { workspace: initial, actions: {
    async inspectStaffTuning(where, revision, scope) { return inspection(where, revision, scope); },
    async edit() { assert.fail('Unexpected edit'); },
    async history() { assert.fail('Unexpected history'); },
    ...actions,
  } });
  await h.view.whenIdle();
  const { window } = h.dom, { document } = window;
  const form = () => h.view.element.querySelector<HTMLElement>('.score-tuning-properties');
  const field = (name: string) => form()!.querySelector<HTMLInputElement>(`[name=tuning-${name}]`)!;
  const button = (name: string) => [...form()!.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => (button.getAttribute('aria-label') ?? button.textContent) === name)!;
  function type(name: string, value: string) {
    const input = field(name); input.value = value; input.dispatchEvent(new window.Event('input', { bubbles: true }));
  }
  function open() {
    menu('Score');
    h.control('Tuning and capo…').click();
  }
  function menu(label: string) {
    const panel = h.view.element.querySelector<HTMLElement>(`[role=menu][aria-label="${label}"]`)!;
    (panel.previousElementSibling as HTMLButtonElement).click();
  }
  return { ...h, document, form, field, button, type, open, menu };
}

test('the tuning menu reads the selected staff and writes only explicit changes in one undo step', async t => {
  const calls: unknown[] = [], history: unknown[] = [], queries: unknown[] = [];
  const h = await tuningWorkspace(t, {
    async inspectStaffTuning(where, revision, scope) { queries.push([where, revision, scope]); return inspection(where, revision, scope); },
    async edit(edits, revision, mode) {
      calls.push(JSON.parse(JSON.stringify([edits, revision, mode])));
      return { ...state, canUndo: true, document: { ...state.document, revision: 1 }, edit: { selection: [] } };
    },
    async history(direction, revision) { history.push([direction, revision]); return { ...state, canRedo: true, document: { ...state.document, revision: 2 } }; },
  });
  await h.clickNote('selected'); h.open(); await h.view.whenIdle();
  assert.deepEqual(JSON.parse(JSON.stringify(queries)), [[position, 0, { pitchView: 'written' }]]);
  assert.deepEqual([h.field('string-1').value, h.field('string-2').value, h.field('string-3').value, h.field('capo').value], ['E4', 'D♭3', '', '4']);
  assert.equal(h.document.activeElement, h.field('string-1'));
  assert.equal(h.button('Restore inheritance for String 1').disabled, true);
  assert.equal(h.button('Apply').disabled, true);
  h.type('string-2', 'Db3');
  assert.equal(h.button('Apply').disabled, true);
  h.type('string-1', 'E4');
  h.type('string-3', 'c##6');
  h.button('Restore inheritance for String 2').click();
  h.button('Restore inheritance for Capo').click();
  h.button('Apply').click(); await h.view.whenIdle();
  assert.deepEqual(calls, [[[{
    type: 'set-staff-tuning', position, strings: [
      { string: 1, pitch: { step: 'E', octave: 4 } }, { string: 2, pitch: null }, { string: 3, pitch: { step: 'C', octave: 6, alter: 2 } },
    ], capo: null,
  }], 0, 'written']]);
  assert.equal(h.form(), null);
  assert.deepEqual(Array.from(h.view.selection()), ['selected']);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.deepEqual(history, [['undo', 1]]);
});

test('open tuning discards a delayed inspection when the selection, revision, pitch view or editor changes', async t => {
  for (const interruption of ['selection', 'revision', 'pitch-view', 'escape', 'readonly'] as const) {
    const response = Promise.withResolvers<ScoreStaffTuningInspection>();
    const h = await tuningWorkspace(t, {
      async inspectStaffTuning() { return response.promise; },
      async sourceView(_sourceId, _revision, pitchView) { return { ...state, document: { ...state.document, pitchView: pitchView ?? 'written' } }; },
    });
    await h.clickNote('selected'); h.open();
    assert.ok(h.form());
    if (interruption === 'selection') await h.clickNote('later');
    if (interruption === 'revision') await h.view.update({ ...state, document: { ...state.document, revision: 1 } });
    if (interruption === 'pitch-view') { h.control('Concert pitch').click(); await h.view.whenIdle(); assert.equal(h.view.pitchView, 'concert'); }
    if (interruption === 'escape') h.button('Cancel').dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    if (interruption === 'readonly') h.view.setReadOnly(true);
    await h.view.whenIdle();
    response.resolve(inspection(position)); await new Promise(resolve => setImmediate(resolve));
    if (interruption === 'revision') {
      assert.equal(h.field('string-1'), null, interruption);
      assert.match(h.form()!.textContent!, /Reload these fields/u);
    } else {
      assert.equal(h.form(), null, interruption);
      if (interruption === 'escape') assert.equal(h.document.activeElement, h.view.element.querySelector('[data-canvas]'));
    }
  }
});

test('Escape closes the active menu and preserves the tuning draft for Apply', async t => {
  const calls: unknown[] = [];
  const h = await tuningWorkspace(t, { async edit(edits) {
    calls.push(JSON.parse(JSON.stringify(edits)));
    return { ...state, document: { ...state.document, revision: 1 } };
  } });
  await h.clickNote('selected'); h.open(); await h.view.whenIdle();
  h.type('capo', '8');
  for (const label of ['Score', 'Edit', 'Help']) {
    const menu = h.view.element.querySelector<HTMLElement>(`[role=menu][aria-label="${label}"]`)!;
    h.menu(label);
    assert.ok(menu.contains(h.document.activeElement));
    h.document.activeElement!.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    assert.equal(menu.hidden, true);
    assert.equal(h.document.activeElement, menu.previousElementSibling);
    assert.equal(h.field('capo').value, '8');
  }
  h.button('Apply').click(); await h.view.whenIdle();
  assert.deepEqual(calls, [[{ type: 'set-staff-tuning', position, capo: 8 }]]);
});

test('Escape on the tuning fields or canvas cancels the draft and returns score focus', async t => {
  const h = await tuningWorkspace(t);
  const canvas = h.view.element.querySelector<HTMLElement>('[data-canvas]')!;
  await h.clickNote('selected');
  for (const destination of ['field', 'canvas']) {
    h.open(); await h.view.whenIdle(); h.type('capo', '8');
    const active = destination === 'field' ? h.field('capo') : canvas;
    active.focus();
    active.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true }));
    assert.equal(h.field('capo').value, '8');
    active.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await h.view.whenIdle();
    assert.equal(h.form(), null);
    assert.equal(h.document.activeElement, canvas);
  }
});

test('the full score and named layout open a cropped beat at its exact editable source position', async t => {
  for (const layoutId of [undefined, 'solo']) {
    const { owner, sourceId, displayId } = fragmentTuningProject();
    const initial = await createScoreOwnerEditor(owner);
    const displayPart = inspectScoreDocument(initial.documentView()).notes.find(note => note.id === displayId)!.partId;
    owner.layouts = [{ id: 'solo', name: 'Guitar solo', partIds: [displayPart] }];
    const editor = await createScoreOwnerEditor(owner), queries: unknown[] = [];
    const h = await tuningWorkspace(t, {
      async sourceView(id, _revision, pitchView, layout) { return scoreWorkspaceState(editor, id, pitchView, layout); },
      async inspectStaffTuning(where, revision, scope) {
        queries.push(JSON.parse(JSON.stringify([where, revision, scope]))); return editor.staffTuningAt(where, scope);
      },
      async edit(edits, revision, pitchView) {
        assert.equal(h.view.sourceId, sourceId);
        const result = await editor.apply(JSON.parse(JSON.stringify(edits)), revision, { sourceId, ...(pitchView ? { pitchView } : {}) });
        return { ...scoreWorkspaceState(editor, sourceId, pitchView), edit: { selection: result.selection ?? [] } };
      },
    }, scoreWorkspaceState(editor));
    if (layoutId) {
      h.view.element.querySelector<HTMLButtonElement>(`[data-layout-id="${layoutId}"]`)!.click(); await h.view.whenIdle();
    }
    await h.clickNote(displayId); h.open(); await h.view.whenIdle();
    assert.equal(h.field('capo').readOnly, true);
    assert.equal(h.field('capo').value, '5');
    assert.equal(h.button('Apply').hidden, true);
    assert.deepEqual(queries, [[{ partId: displayPart, measureIndex: 0, offset: '0', staff: 1 }, 0,
      { ...(layoutId ? { layoutId } : {}), pitchView: 'written' }]]);
    h.button('Open source').click(); await h.view.whenIdle();
    const sourcePosition = { partId: 'P', measureIndex: 0, offset: '1', staff: 1 };
    assert.equal(h.view.sourceId, sourceId);
    assert.deepEqual(h.reveals.at(-1), { ...sourcePosition, voice: '1' });
    assert.deepEqual(queries[1], [sourcePosition, 0, { sourceId, pitchView: 'written' }]);
    assert.equal(h.field('capo').readOnly, false);
    assert.equal(h.button('Restore inheritance for Capo').disabled, false);
    h.type('capo', '0'); h.button('Apply').click(); await h.view.whenIdle();
    assert.equal(editor.snapshot().revision, 1);
    assert.deepEqual(editor.staffTuningAt(sourcePosition, { sourceId }).capo, { value: 0, declaredHere: true });
    assert.equal(h.form(), null);
  }
});

test('command search opens an empty TAB staff and language switching preserves its unfinished fields', async t => {
  const empty = importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Guitar</part-name></score-part></part-list>
    <part id="P"><measure number="1"><attributes><staves>2</staves>${tabStaff}</attributes></measure></part></score-partwise>`);
  const owner = await createScoreOwnerEditor(empty), queries: unknown[] = [];
  const h = await tuningWorkspace(t, {
    async inspectStaffTuning(where, revision, scope) {
      queries.push(JSON.parse(JSON.stringify([where, revision, scope]))); return owner.staffTuningAt(where, scope);
    },
    async edit(edits, revision) { await owner.apply(JSON.parse(JSON.stringify(edits)), revision); return scoreWorkspaceState(owner); },
  }, scoreWorkspaceState(owner));
  h.menu('Help'); h.control('Find command…').click();
  const search = h.view.element.querySelector<HTMLInputElement>('[role=combobox]')!;
  search.value = 'tuning capo'; search.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
  search.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await h.view.whenIdle();
  assert.deepEqual(queries, [[{ ...position, offset: '0' }, 0, { pitchView: 'written' }]]);
  assert.equal(h.field('string-1').placeholder, 'Unknown');
  h.type('string-1', 'F(+0.25)4');
  h.document.documentElement.lang = 'zh-CN'; h.view.translate(); await h.view.whenIdle();
  assert.equal(h.field('string-1').value, 'F(+0.25)4');
  assert.equal(h.field('string-2').placeholder, '未知');
  assert.equal(h.button('恢复变调夹的继承值').disabled, true);
  assert.equal(h.button('应用').disabled, false);
  assert.match(h.form()!.textContent!, /第 1 弦.*变调夹.*继承/u);
  h.button('应用').click(); await h.view.whenIdle();
  const after = owner.staffTuningAt({ ...position, offset: '0' });
  assert.deepEqual(after.strings.map(item => [item.pitch, item.declaredHere]), [
    [{ step: 'F', octave: 4, alter: 0.25 }, true], [null, false], [null, false],
  ]);
  assert.deepEqual(after.capo, { value: 0, declaredHere: false });
});

test('tuning uses the current note-entry position and a late reply leaves focus with the next control', async t => {
  const requested = Promise.withResolvers<ScoreStaffTuningPosition>(), reply = Promise.withResolvers<ScoreStaffTuningInspection>();
  const h = await tuningWorkspace(t, { async inspectStaffTuning(where) { requested.resolve(where); return reply.promise; } });
  await h.clickNote('selected'); await h.key('n'); await h.key('ArrowRight');
  assert.deepEqual(Array.from(h.view.selection()), []);
  h.open();
  const target = JSON.parse(JSON.stringify(await requested.promise));
  assert.deepEqual(target, { ...position, offset: '2' });
  const external = h.document.createElement('button'); h.document.body.append(external); external.focus();
  reply.resolve(inspection(target)); await h.view.whenIdle();
  assert.equal(h.field('string-1').value, 'E4');
  assert.equal(h.document.activeElement, external);
});

test('an unavailable or superseded source view cannot launch an editor for the wrong view', async t => {
  for (const sourceViewAvailable of [false, true]) {
    const { owner, sourceId, displayId } = fragmentTuningProject();
    const editor = await createScoreOwnerEditor(owner), started = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
    const queries: (string | undefined)[] = [];
    const h = await tuningWorkspace(t, {
      async inspectStaffTuning(where, _revision, scope) { queries.push(scope.sourceId); return editor.staffTuningAt(where, scope); },
      ...(sourceViewAvailable ? { async sourceView(id, _revision, pitchView, layout) {
        if (id === sourceId) { started.resolve(); await gate.promise; }
        return scoreWorkspaceState(editor, id, pitchView, layout);
      } } : {}),
    }, scoreWorkspaceState(editor));
    await h.clickNote(displayId); h.open(); await h.view.whenIdle();
    if (!sourceViewAvailable) {
      assert.equal(h.button('Open source').hidden, true);
      assert.equal(h.field('capo').value, '5');
      assert.equal(h.form()!.querySelector('[role=status]')?.textContent, 'The linked score source is unavailable.');
      continue;
    }
    h.button('Open source').click(); await started.promise;
    const source = h.view.element.querySelector<HTMLSelectElement>('[name=score-source]')!;
    source.value = ''; source.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
    await h.view.whenIdle(); gate.resolve(); await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(queries, [undefined]);
    assert.deepEqual(h.reveals, []);
    assert.equal(h.form(), null);
    assert.equal(h.view.sourceId, undefined);
  }
});
