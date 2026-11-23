import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { scoreCommandPresentation } from '../../../src/ui/client/score/command-presentation.js';
import type { ScoreCommandId } from '../../../src/ui/client/score/command-presentation.js';

const bundle = (await build({ entryPoints: ['src/ui/client/score/command-presentation.ts'], bundle: true, platform: 'browser', format: 'iife', globalName: 'ScoreCommands', write: false })).outputFiles[0]!.text;

function harness(t: test.TestContext) {
  const dom = new JSDOM('<!doctype html><button type="button" data-label="Copy">Copy</button>', { runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const module = dom.window.eval(bundle + '\nScoreCommands;') as typeof import('../../../src/ui/client/score/command-presentation.js');
  const { document } = dom.window;
  const translations: Record<string, string> = { Copy: '复制', 'Note input': '音符输入', 'Keyboard shortcuts': '键盘快捷键' };
  const translate = (source: string) => document.documentElement.lang === 'zh-CN' ? translations[source] ?? source : source;
  Object.defineProperty(dom.window, 'LiveSmithI18n', { value: { t: translate } });
  return { dom, document, module, translate, button: document.querySelector('button')! };
}

test('command hints match score keyboard bindings on Mac and Windows', () => {
  const bindings: readonly [ScoreCommandId, string, string, string][] = [
    ['undo', '⌘Z', 'Ctrl+Z', 'Control+Z Meta+Z'],
    ['redo', '⇧⌘Z', 'Ctrl+Shift+Z', 'Control+Shift+Z Meta+Shift+Z'],
    ['cut', '⌘X', 'Ctrl+X', 'Control+X Meta+X'],
    ['copy', '⌘C', 'Ctrl+C', 'Control+C Meta+C'],
    ['paste', '⌘V', 'Ctrl+V', 'Control+V Meta+V'],
    ['selectAll', '⌘A', 'Ctrl+A', 'Control+A Meta+A'],
    ['delete', 'Delete / Backspace', 'Delete / Backspace', 'Delete Backspace'],
    ['noteInput', 'N', 'N', 'N'],
    ['endInput', 'Esc', 'Esc', 'Escape'],
    ['enterNote', 'Enter', 'Enter', 'Enter'],
    ['transposeUp', '↑', '↑', 'ArrowUp'],
    ['transposeDown', '↓', '↓', 'ArrowDown'],
    ['octaveUp', '⇧↑', 'Shift+↑', 'Shift+ArrowUp'],
    ['octaveDown', '⇧↓', 'Shift+↓', 'Shift+ArrowDown'],
  ];
  for (const [id, mac, windows, aria] of bindings) {
    const macPresentation = scoreCommandPresentation(id, 'mac');
    const winPresentation = scoreCommandPresentation(id, 'windows');
    assert.equal(macPresentation.shortcut, mac, id);
    assert.equal(winPresentation.shortcut, windows, id);
    assert.equal(winPresentation.ariaKeyShortcuts, aria, id);
    assert.deepEqual(macPresentation.ariaKeyShortcuts.split(' ').sort(), aria.split(' ').sort(), id);
  }
});

test('translation replaces the label while the visual and accessible shortcuts stay attached', t => {
  const { dom, document, module, translate, button } = harness(t);
  Object.defineProperty(dom.window.navigator, 'platform', { value: 'MacIntel' });
  button.title = 'Copy selection to the clipboard';
  button.setAttribute('aria-describedby', 'copy-description');
  button.disabled = true;
  const label = module.decorateScoreCommand(button, 'copy');
  const hint = button.querySelector('kbd')!;
  assert.equal(label.textContent, 'Copy');
  assert.equal(hint.textContent, '⌘C');
  assert.equal(hint.getAttribute('aria-hidden'), 'true');
  assert.equal(button.getAttribute('aria-keyshortcuts'), 'Meta+C Control+C');
  assert.equal(button.getAttribute('aria-describedby'), 'copy-description');
  assert.equal(button.title, 'Copy selection to the clipboard');
  assert.equal(button.disabled, true);

  document.documentElement.lang = 'zh-CN';
  for (const node of document.querySelectorAll<HTMLElement>('[data-label]')) node.textContent = translate(node.dataset.label!);
  assert.equal(label.textContent, '复制');
  assert.equal(button.querySelector('kbd'), hint);
  assert.equal(hint.textContent, '⌘C');
  assert.equal(button.getAttribute('aria-keyshortcuts'), 'Meta+C Control+C');
});

test('shortcut help groups translated command labels with readable keys', t => {
  const { document, module } = harness(t);
  document.documentElement.lang = 'zh-CN';
  const help = module.createScoreShortcutHelp('mac');
  const rows = [...help.querySelectorAll('dt')];
  assert.equal(help.querySelector('h2')!.textContent, '键盘快捷键');
  const keys = (label: string) => rows.find(row => row.textContent === label)!.nextElementSibling!.textContent;
  assert.equal(keys('音符输入'), 'N');
  assert.equal(keys('复制'), 'Command+C');
  assert.equal(keys('Transpose down an octave'), 'Shift+Down Arrow');
  assert.equal(keys('Enter a pitch by letter'), 'A–G');
  assert.equal(keys('Add or remove from the selection'), 'Command+Click');
  assert.equal(keys('Copy selected notes'), 'Option+Drag');
});
