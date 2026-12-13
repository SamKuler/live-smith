import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { createScoreOwnerEditor } from '../../../src/score/editor.js';
import { projectFromLeaf } from '../../../src/score/project.js';
import { scoreWorkspaceState } from '../../../src/score/workspace-state.js';
import { annotatedScore, twoNotePhrase } from '../../score/support/musicxml.js';
import { scoreWorkspaceHarness } from './support/workspace.js';

function search(h: Awaited<ReturnType<typeof scoreWorkspaceHarness>>, language: 'en' | 'zh-CN' = 'en') {
  const { window } = h.dom, { document } = window;
  const name = language === 'en' ? 'Find command…' : '查找命令…';
  const help = h.view.element.querySelector<HTMLElement>(`[role=menu][aria-label="${language === 'en' ? 'Help' : '帮助'}"]`)!;
  const trigger = help.previousElementSibling as HTMLButtonElement;
  const entry = help.querySelector<HTMLButtonElement>('[data-score-command=findCommands]');
  assert.ok(entry, 'The Help menu exposes the command search action');
  const dialog = h.view.element.querySelector<HTMLElement>(`[role=dialog][aria-label="${name}"]`);
  assert.ok(dialog, 'The command search action has a dialog');
  const query = dialog.querySelector<HTMLInputElement>('[role=combobox]')!;
  const canvas = h.view.element.querySelector<HTMLElement>('[data-canvas]')!;
  const key = (target: HTMLElement, key: string, init: KeyboardEventInit = {}) =>
    target.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
  const results = () => [...dialog.querySelectorAll<HTMLElement>('[role=option]')];
  const title = (row: HTMLElement | null | undefined) => row?.firstElementChild?.textContent;
  return {
    name, document, help, entry, trigger, canvas, dialog, query, key, results, title,
    open() {
      trigger.click();
      assert.equal(help.hidden, false);
      entry.click();
      assert.equal(help.hidden, true);
      assert.equal(dialog.hidden, false);
      assert.equal(document.activeElement, query);
    },
    type(value: string) {
      query.value = value;
      query.dispatchEvent(new window.Event('input', { bubbles: true }));
    },
    active: () => document.getElementById(query.getAttribute('aria-activedescendant') ?? ''),
    result: (name: string) => results().find(row => title(row) === name)!,
  };
}

test('command search opens the symbol query in the selected language', async t => {
  const h = await scoreWorkspaceHarness(t, undefined, undefined, { locale: 'zh-CN' });
  await h.view.whenIdle();
  const c = search(h, 'zh-CN');
  c.open(); c.type('查找符号');
  assert.equal(c.title(c.active()), '查找符号…');
  c.key(c.query, 'Enter');
  assert.equal(c.document.activeElement, h.view.element.querySelector('[name=score-symbol-find-kind]'));
  assert.equal(h.view.element.querySelector('[role=search]')?.getAttribute('aria-label'), '查找符号');
});

test('Chinese command search opens the rhythm factors for the currently selected passage',async t=>{
  const h=await scoreWorkspaceHarness(t,undefined,undefined,{locale:'zh-CN'});
  await h.view.whenIdle();await h.clickNote('bass');
  const c=search(h,'zh-CN');c.open();c.type('编辑 乐段 节奏增减值');c.key(c.query,'Enter');
  const factor=h.view.element.querySelector<HTMLSelectElement>('[name=scale-rhythm-factor]')!;
  assert.equal(c.document.activeElement,factor);
  factor.value='half';factor.dispatchEvent(new h.dom.window.Event('change',{bubbles:true}));
  factor.closest('div')!.querySelector<HTMLButtonElement>('button[data-label=Apply]')!.click();
  await h.view.whenIdle();
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls)),[{revision:0,edits:[{type:'scale-rhythm',factor:'half',noteIds:['bass']}]}]);
});

test('Escape backs out of a score submenu without discarding the open passage draft', async t => {
  const h = await scoreWorkspaceHarness(t);
  await h.view.whenIdle(); await h.clickNote('next');
  const c = search(h);
  c.open(); c.type('Passages Copy to'); c.key(c.query, 'Enter');
  const beat = h.view.element.querySelector<HTMLInputElement>('[name=transform-beat]')!;
  beat.value = '2';
  beat.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
  const score = h.view.element.querySelector<HTMLElement>('[role=menu][aria-label=Score]')!;
  const layout = score.querySelector<HTMLElement>('[role=menu][aria-label="Layout and display"]')!;
  const trigger = score.previousElementSibling as HTMLButtonElement;
  const group = layout.previousElementSibling as HTMLButtonElement;
  trigger.click();
  group.focus(); c.key(group, 'ArrowRight');
  assert.ok(layout.contains(c.document.activeElement));
  c.key(c.document.activeElement as HTMLElement, 'Escape');
  assert.equal(c.document.activeElement, group);
  c.key(group, 'Escape');
  assert.equal(c.document.activeElement, trigger);
  assert.equal(beat.isConnected, true);
  assert.equal(beat.value, '2');
  assert.equal(h.calls.length, 0);
});

test('the Help menu opens search, arrow navigation runs the same command and yields focus to its form', async t => {
  const h = await scoreWorkspaceHarness(t); await h.view.whenIdle();
  const c = search(h);
  c.open();
  assert.equal(c.query.getAttribute('aria-label'), c.name);
  assert.match(c.entry.getAttribute('aria-keyshortcuts') ?? '', /Control\+Shift\+P/);
  c.type('edit');
  assert.equal(c.title(c.active()), 'Select all');
  assert.equal(c.key(c.query, 'ArrowDown'), false);
  assert.equal(c.title(c.active()), 'Find notes…');
  assert.equal(c.active()?.children[1]?.textContent, 'Edit');
  assert.match(c.active()?.querySelector('kbd')?.textContent ?? '', /F$/);
  assert.equal(c.key(c.query, 'ArrowUp'), false);
  assert.equal(c.title(c.active()), 'Select all');
  c.key(c.query, 'ArrowDown');
  assert.equal(c.key(c.query, 'Enter'), false);
  assert.equal(c.dialog.hidden, true);
  const form = h.view.element.querySelector('[name=score-find-kind]');
  assert.ok(form);
  assert.equal(c.document.activeElement, form);
  h.view.element.querySelector<HTMLButtonElement>('[data-score-find-action=close]')!.click();

  const edit = h.view.element.querySelector<HTMLElement>('[role=menu][aria-label=Edit]')!;
  (edit.previousElementSibling as HTMLButtonElement).click();
  edit.querySelector<HTMLButtonElement>('[data-score-command=findNotes]')!.click();
  assert.equal((c.document.activeElement as HTMLSelectElement)?.name, 'score-find-kind');
  assert.deepEqual(h.calls, []);
});

test('search matches localized and canonical names and clicks the same score action as its menu', async t => {
  const h = await scoreWorkspaceHarness(t, undefined, undefined, { locale: 'zh-CN' });
  await h.view.whenIdle(); await h.clickNote('next');
  const c = search(h, 'zh-CN');
  c.open();
  c.type('编辑 提示音符');
  assert.deepEqual(c.results().map(c.title), ['提示音符']);
  c.type(' ＣＵＥ　ｎｏｔｅ ');
  assert.deepEqual(c.results().map(c.title), ['提示音符']);
  c.result('提示音符').click();
  await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.id === 'next')?.cue, true);
  assert.equal(c.document.activeElement, c.canvas);
  assert.equal(c.dialog.hidden, true);

  const edit = h.view.element.querySelector<HTMLElement>('[role=menu][aria-label=编辑]')!;
  (edit.previousElementSibling as HTMLButtonElement).click();
  const notes = edit.querySelector<HTMLElement>('[role=menu][aria-label=音符]')!;
  (notes.previousElementSibling as HTMLButtonElement).click();
  assert.equal(c.document.activeElement, h.control('Cue note'));
  h.control('Cue note').click();
  await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.id === 'next')?.cue, false);
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls.map(call => call.edits))), [
    [{ type: 'set-cue', noteId: 'next', enabled: true }],
    [{ type: 'set-cue', noteId: 'next', enabled: false }],
  ]);

  c.open(); c.type('Find command');
  assert.equal(c.results().length, 0);
  assert.equal(c.dialog.querySelector('[role=status]')?.textContent, '没有匹配的命令。');
});

test('selection, read-only mode and pending edits update the same command and reject stale clicks', async t => {
  const h = await scoreWorkspaceHarness(t); await h.view.whenIdle();
  const c = search(h);
  c.open(); c.type('Cue note');
  assert.equal(c.active(), null);
  assert.equal(c.result('Cue note').getAttribute('aria-disabled'), 'true');
  c.result('Cue note').click(); c.key(c.query, 'Enter');
  assert.deepEqual(h.calls, []);
  await h.clickNote('next');
  assert.equal(c.result('Cue note').getAttribute('aria-disabled'), 'false');
  const stale = c.result('Cue note');
  h.view.setReadOnly(true);
  stale.click();
  assert.deepEqual(h.calls, []);
  assert.equal(c.result('Cue note').getAttribute('aria-disabled'), 'true');
  h.view.setReadOnly(false);
  await h.view.whenIdle();
  assert.equal(c.result('Cue note').getAttribute('aria-disabled'), 'false');
  const held = Promise.withResolvers<void>(); h.setGate(held.promise);
  c.key(c.query, 'Enter');
  assert.equal(h.calls.length, 1);
  c.open(); c.type('Cue note');
  assert.equal(c.result('Cue note').getAttribute('aria-disabled'), 'true');
  c.key(c.query, 'Enter');
  assert.equal(h.calls.length, 1);
  held.resolve(); await h.view.whenIdle();
  assert.equal(c.result('Cue note').getAttribute('aria-disabled'), 'false');
});

test('switching to a source updates the search while an earlier disabled result remains inert', async t => {
  const leaf = importScoreDocument(annotatedScore), project = projectFromLeaf(leaf);
  const owner = await createScoreOwnerEditor(project);
  const pending = Promise.withResolvers<void>();
  const h = await scoreWorkspaceHarness(t, leaf, undefined, { workspace: scoreWorkspaceState(owner), actions: {
    async sourceView(id, _revision, pitchView, layoutId) {
      if (id) await pending.promise;
      return h.dom.window.JSON.parse(JSON.stringify(scoreWorkspaceState(owner, id, pitchView, layoutId)));
    },
    async edit() { assert.fail('Insert mode must not edit the document'); },
    async history() { assert.fail('Insert mode must not use history'); },
  } });
  await h.view.whenIdle();
  const c = search(h);
  c.open(); c.type('Insert mode');
  const old = c.result('Insert mode');
  assert.equal(old.getAttribute('aria-disabled'), 'true');
  const source = h.view.element.querySelector<HTMLSelectElement>('select[name=score-source]')!;
  source.value = project.sources[0]!.id;
  source.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  old.click();
  assert.equal(h.control('Insert mode').getAttribute('aria-pressed'), 'false');
  pending.resolve(); await h.view.whenIdle();
  assert.equal(c.result('Insert mode').getAttribute('aria-disabled'), 'false');
  c.key(c.query, 'Enter');
  assert.equal(h.control('Insert mode').getAttribute('aria-pressed'), 'true');
  assert.equal(h.view.sourceId, project.sources[0]!.id);
});

test('the shortcut uses actual canvas focus and Escape respects composition and outside focus', async t => {
  const h = await scoreWorkspaceHarness(t); await h.view.whenIdle(); await h.clickNote('next');
  const c = search(h), shortcut = { metaKey: true, shiftKey: true };
  const outside = c.document.createElement('button');
  c.document.body.append(outside);
  outside.focus();
  assert.equal(c.key(c.canvas, 'P', shortcut), true);
  c.canvas.focus();
  assert.equal(c.key(c.canvas, 'P', { ...shortcut, isComposing: true }), true);
  assert.equal(c.key(c.canvas, 'P', { ...shortcut, repeat: true }), true);
  assert.equal(c.key(c.canvas, 'P', { ...shortcut, altKey: true }), true);
  h.control('Note input').click();
  assert.equal(h.control('Note input').getAttribute('aria-pressed'), 'true');
  assert.equal(c.key(c.canvas, 'P', shortcut), false);
  assert.equal(c.document.activeElement, c.query);
  c.type('Find notes');
  c.query.dispatchEvent(new h.dom.window.CompositionEvent('compositionstart', { bubbles: true }));
  assert.equal(c.key(c.query, 'Enter'), true);
  assert.equal(c.key(c.query, 'Escape'), true);
  assert.equal(c.dialog.hidden, false);
  c.query.dispatchEvent(new h.dom.window.CompositionEvent('compositionend', { bubbles: true }));
  assert.equal(c.key(c.query, 'Escape'), false);
  assert.equal(c.dialog.hidden, true);
  assert.equal(c.document.activeElement, c.canvas);
  assert.equal(h.control('Note input').getAttribute('aria-pressed'), 'true');
  c.open(); outside.focus();
  assert.equal(c.dialog.hidden, true);
  assert.equal(c.document.activeElement, outside);
  c.open(); c.key(c.query, 'Escape');
  assert.equal(c.document.activeElement, c.trigger);
});

test('Chinese command search previews the frozen retrograde range and applies a single reversible edit', async t => {
  const leaf = importScoreDocument(twoNotePhrase);
  const h = await scoreWorkspaceHarness(t,leaf,undefined,{locale:'zh-CN'});
  await h.view.whenIdle(); await h.clickNote('last'); await h.clickNote('first',{ctrlKey:true});
  const c = search(h,'zh-CN'); c.open(); c.type('选区逆行'); c.key(c.query,'Enter');
  const form = h.view.element.querySelector<HTMLElement>('.score-rhythm-scale')!;
  assert.match(form.querySelector('output')!.textContent!, /起点.*终点/);
  const submit = form.querySelector<HTMLButtonElement>('button[data-label=Retrograde]')!;
  assert.equal(c.document.activeElement, submit);
  submit.click(); await h.view.whenIdle();
  assert.equal(h.calls.length,1); assert.equal(h.calls[0]!.revision,0);
  const edit = h.calls[0]!.edits[0]!;
  assert.equal(edit.type,'retrograde-events');
  if (edit.type === 'retrograde-events') assert.deepEqual([...edit.noteIds].sort(),['first','last']);
  assert.equal(inspectScoreDocument(h.snapshot().document).notes.find(n=>n.id==='first')!.at,'1');
  h.control('Undo').click(); await h.view.whenIdle(); assert.equal(h.snapshot().document.xml,leaf.xml);
  await h.clickNote('first'); await h.clickNote('last',{ctrlKey:true}); c.open(); c.type('选区逆行'); c.key(c.query,'Enter');
  const stale = h.view.element.querySelector<HTMLButtonElement>('.score-rhythm-scale button[data-label=Retrograde]')!;
  h.view.setReadOnly(true); stale.click();
  assert.equal(h.calls.length,1);
});
