import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import type { createScoreActionMenu } from '../../../src/ui/client/score/action-menu.js';

const bundle = (await build({ entryPoints: ['src/ui/client/score/action-menu.ts'], bundle: true, platform: 'browser', format: 'iife', globalName: 'ScoreMenu', write: false })).outputFiles[0]!.text;

function harness(t: test.TestContext) {
  const dom = new JSDOM('<!doctype html><button id="outside">Outside</button>', { runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  dom.window.eval(bundle + '\nglobalThis.createMenu = ScoreMenu.createScoreActionMenu;');
  const createMenu = (dom.window as unknown as { createMenu: typeof createScoreActionMenu }).createMenu;
  const { document } = dom.window;
  const outside = document.querySelector<HTMLButtonElement>('#outside')!;
  const item = (label: string) => {
    const button = document.createElement('button');
    button.type = 'button'; button.textContent = label;
    return button;
  };
  const key = (target: Element, key: string, options: KeyboardEventInit = {}) =>
    target.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));
  return { dom, document, outside, createMenu, item, key };
}

test('a grouped menu keeps its arrow focus on visible enabled actions', t => {
  const { document, createMenu, item, key } = harness(t);
  const undo = item('Undo'), redo = item('Redo'), cut = item('Cut'), copy = item('Copy');
  redo.disabled = true;
  cut.hidden = true;
  const menu = createMenu('Edit', [undo, redo, 'separator', cut, 'separator', copy, 'separator']);
  document.body.append(menu.element);
  menu.button.focus();
  key(menu.button, 'ArrowDown');
  assert.equal(menu.button.getAttribute('aria-expanded'), 'true');
  assert.equal(document.activeElement, undo);
  assert.equal(undo.tabIndex, 0);
  assert.equal(copy.tabIndex, -1);
  const separators = [...menu.menu.querySelectorAll<HTMLElement>('[role=separator]:not([hidden])')];
  assert.equal(separators.length, 1);
  assert.equal(redo.getAttribute('role'), 'menuitem');
  key(undo, 'ArrowDown');
  assert.equal(document.activeElement, copy);
  assert.equal(undo.tabIndex, -1);
  assert.equal(copy.tabIndex, 0);
  key(copy, 'ArrowDown');
  assert.equal(document.activeElement, undo);
  key(undo, 'ArrowUp');
  assert.equal(document.activeElement, copy);
  key(copy, 'Home');
  assert.equal(document.activeElement, undo);
  key(undo, 'End');
  assert.equal(document.activeElement, copy);
  assert.equal(key(copy, 'Escape', { isComposing: true }), true);
  assert.equal(document.activeElement, copy);
  assert.equal(key(copy, 'Escape'), false);
  assert.equal(menu.menu.hidden, true);
  assert.equal(document.activeElement, menu.button);
});

test('outside pointer and focus dismiss, while Tab returns focus to the trigger for native navigation', t => {
  const { dom, document, outside, createMenu, item, key } = harness(t);
  const undo = item('Undo'), copy = item('Copy');
  const menu = createMenu('Edit', [undo, copy]);
  document.body.append(menu.element);
  menu.button.focus();
  key(menu.button, 'ArrowUp');
  assert.equal(document.activeElement, copy);
  outside.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true }));
  assert.equal(menu.menu.hidden, true);
  menu.button.click();
  outside.focus();
  assert.equal(menu.menu.hidden, true);
  assert.equal(document.activeElement, outside);
  menu.button.click();
  assert.equal(key(undo, 'Tab'), true);
  assert.equal(menu.menu.hidden, true);
  assert.equal(document.activeElement, menu.button);
});

test('focus falling back to the body after a divider or disabled-item pointer press dismisses the menu', t => {
  const { dom, document, createMenu, item, key } = harness(t);
  const undo = item('Undo'), redo = item('Redo'), copy = item('Copy');
  redo.disabled = true;
  const menu = createMenu('Edit', [undo, redo, 'separator', copy]);
  document.body.append(menu.element);
  const divider = menu.menu.querySelector('[role=separator]')!;
  for (const target of [divider, redo]) {
    menu.button.focus();
    key(menu.button, 'ArrowDown');
    assert.equal(document.activeElement, undo);
    key(undo, 'ArrowDown');
    assert.equal(document.activeElement, copy);
    assert.equal(menu.menu.hidden, false);
    target.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true }));
    // JSDOM requires an explicit blur to reproduce the browser's pointer focus loss.
    copy.blur();
    assert.equal(document.activeElement, document.body);
    assert.equal(menu.menu.hidden, true);
    assert.equal(menu.button.getAttribute('aria-expanded'), 'false');
  }
});

test('activating a grouped action closes before its callback and replacing open entries restores trigger focus', t => {
  const { document, createMenu, item } = harness(t);
  const undo = item('Undo'), copy = item('Copy');
  const label = document.createElement('span');
  label.textContent = 'Copy'; copy.replaceChildren(label);
  const menu = createMenu('Edit', [undo, 'separator', copy]);
  document.body.append(menu.element);
  let calls = 0;
  copy.addEventListener('click', () => {
    calls++;
    assert.equal(menu.menu.hidden, true);
    assert.equal(document.activeElement, menu.button);
  });
  menu.button.click(); label.click();
  assert.equal(calls, 1);
  menu.button.click(); menu.setItems([copy]);
  assert.equal(menu.menu.hidden, true);
  assert.equal(document.activeElement, menu.button);
  copy.disabled = true;
  menu.button.click();
  assert.equal(menu.menu.hidden, true);
  assert.equal(calls, 1);
});
