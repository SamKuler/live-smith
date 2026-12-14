import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { installWindowClock } from '../support/window-clock.js';
import type { createInlineHelp } from '../../../src/ui/client/inline-help.js';

const script = (await build({ entryPoints: ['src/ui/client/inline-help.ts'], bundle: true, platform: 'browser', format: 'iife', globalName: 'Help', write: false })).outputFiles[0]!.text;
test('multiple editors share one help surface and detached controls cannot retain a tooltip', async () => {
  const dom = new JSDOM('<!doctype html><body><section id="first"><button class="action-tooltip" data-tooltip="First editor">First</button></section><section id="second"><button class="action-tooltip" data-tooltip="Second editor">Second</button></section></body>', { runScripts: 'outside-only' });
  dom.window.eval(script + '\nglobalThis.createHelp = Help.createInlineHelp;');
  const create = (dom.window as unknown as { createHelp: typeof createInlineHelp }).createHelp;
  const first = create(), second = create(), clock = installWindowClock(dom.window);
  const buttons = dom.window.document.querySelectorAll<HTMLButtonElement>('button');
  try {
    buttons[0]!.dispatchEvent(new dom.window.MouseEvent('pointerover', { bubbles: true }));
    clock.advance(599); assert.equal(dom.window.document.querySelector('[role=tooltip]:not([hidden])'), null);
    clock.advance(1);
    const tip = dom.window.document.querySelector<HTMLElement>('[role=tooltip]')!;
    assert.equal(tip.textContent, 'First editor');
    buttons[1]!.dispatchEvent(new dom.window.MouseEvent('pointerover', { bubbles: true })); clock.advance(600);
    assert.equal(dom.window.document.querySelectorAll('[role=tooltip]').length, 1);
    assert.equal(tip.textContent, 'Second editor'); assert.equal(buttons[0]!.hasAttribute('aria-describedby'), false);
    assert.equal(first.contains(dom.window.document.querySelector('#second')!, tip), true);
    dom.window.document.querySelector('#second')!.remove(); await Promise.resolve(); second.refresh();
    assert.equal(tip.hidden, true); assert.equal(buttons[1]!.hasAttribute('aria-describedby'), false);
    buttons[0]!.focus(); assert.equal(tip.hidden, false); assert.equal(tip.textContent, 'First editor');
    first.close(); assert.equal(tip.hidden, true);
  } finally { first.close(); clock.restore(); dom.window.close(); }
});

test('action help follows the active dialog and returns to the editor when it closes', async () => {
  const dom = new JSDOM('<!doctype html><body><button class="action-tooltip" data-tooltip="Edit">Edit</button><dialog><button class="action-tooltip" data-tooltip="Close">Close</button><input></dialog></body>', { runScripts: 'outside-only' });
  dom.window.eval(script + '\nglobalThis.createHelp = Help.createInlineHelp;');
  const help = (dom.window as unknown as {createHelp: typeof createInlineHelp}).createHelp();
  const {document} = dom.window;
  const dialog = document.querySelector('dialog')!;
  const close = dialog.querySelector('button')!;
  try {
    dialog.open = true;
    close.focus();
    assert.equal(document.querySelector('[role="tooltip"]:not([hidden])'), null);
    dialog.querySelector('input')!.focus();
    close.focus();
    const tip = document.getElementById(close.getAttribute('aria-describedby')!)!;
    assert.equal(tip.closest('dialog'), dialog);
    const escape = new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    close.dispatchEvent(escape);
    assert.equal(escape.defaultPrevented, false);
    assert.equal(tip.hidden, true);
    dialog.querySelector('input')!.focus();
    close.focus();
    assert.equal(tip.hidden, false);
    dialog.open = false;
    await Promise.resolve();
    assert.equal(close.hasAttribute('aria-describedby'), false);
    document.querySelector('button')!.focus();
    assert.equal(tip.closest('dialog'), null);
    assert.equal(tip.hidden, false);
    assert.equal(tip.textContent, 'Edit');
  } finally { help.close(); dom.window.close(); }
});
