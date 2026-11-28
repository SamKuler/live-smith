import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import type { createScoreSymbolPalette } from '../../../src/ui/client/score/symbol-palette.js';

const script = (await build({ entryPoints: ['src/ui/client/score/symbol-palette.ts'], bundle: true, platform: 'browser', format: 'iife', globalName: 'Symbols', write: false })).outputFiles[0]!.text;
function harness(t: test.TestContext) {
  const dom = new JSDOM('<!doctype html><html lang="en"><body></body></html>', { runScripts: 'outside-only' });
  const labels: Record<string, string> = { Clefs: '谱号', Dynamics: '力度', 'Treble clef': '高音谱号', 'Bass clef': '低音谱号', Piano: '弱', Forte: '强' };
  Object.defineProperty(dom.window, 'LiveSmithI18n', { value: { t: (value: string) => dom.window.document.documentElement.lang === 'zh-CN' ? labels[value] ?? value : value } });
  dom.window.eval(script + '\nglobalThis.createPalette = Symbols.createScoreSymbolPalette;');
  const factory = (dom.window as unknown as { createPalette: typeof createScoreSymbolPalette }).createPalette;
  const chosen: string[] = [], drawn: string[] = [], disposed: string[] = [];
  const choices = [
      { id: 'treble', category: 'clefs', label: 'Treble clef' }, { id: 'bass', category: 'clefs', label: 'Bass clef' },
      { id: 'p', category: 'dynamics', label: 'Piano', keywords: ['soft'] }, { id: 'f', category: 'dynamics', label: 'Forte', keywords: ['loud'] },
    ];
  const palette = factory({
    categories: [{ id: 'clefs', label: 'Clefs' }, { id: 'dynamics', label: 'Dynamics' }],
    choices,
    preview(choice) { drawn.push(choice.id); const element = dom.window.document.createElement('span'); return { element, dispose() { disposed.push(choice.id); } }; },
    onChoose(choice) { chosen.push(choice.id); },
  });
  dom.window.document.body.append(palette.element);
  t.after(() => { palette.dispose(); dom.window.close(); });
  const button = (id: string) => palette.element.querySelector<HTMLButtonElement>(`[data-symbol-id="${id}"]`)!;
  const category = (id: string) => palette.element.querySelector<HTMLButtonElement>(`[data-symbol-category="${id}"]`)!;
  const visible = () => [...palette.element.querySelectorAll<HTMLButtonElement>('.score-symbol-results > button')].map(button => button.dataset.symbolId);
  const search = (query: string) => { const input = palette.element.querySelector('input')!; input.value = query; input.dispatchEvent(new dom.window.Event('input', { bubbles: true })); };
  return { dom, palette, choices, chosen, drawn, disposed, button, category, visible, search };
}

test('symbol categories and localized search select real choices and reuse their previews', t => {
  const h = harness(t);
  assert.deepEqual(h.visible(), ['treble', 'bass']);
  h.search('soft'); assert.deepEqual(h.visible(), ['p']); h.button('p').click();
  assert.deepEqual(h.chosen, ['p']);
  h.dom.window.document.documentElement.lang = 'zh-CN'; h.palette.translate();
  h.search('谱号'); assert.deepEqual(h.visible(), ['treble', 'bass']);
  h.button('bass').click(); assert.deepEqual(h.chosen, ['p', 'bass']);
  h.search('高音'); assert.deepEqual(h.visible(), ['treble']);
  h.category('dynamics').click(); assert.deepEqual(h.visible(), ['p', 'f']);
  h.category('clefs').click();
  assert.equal(h.drawn.filter(id => id === 'treble').length, 1);
  assert.equal(h.button('bass').textContent, '低音谱号');
});

test('recent choices are deduplicated and selection, busy state and disposal preserve admission', t => {
  const h = harness(t);
  assert.equal(h.category('recent').hidden, true);
  h.button('treble').click(); h.button('bass').click(); h.button('treble').click();
  h.category('recent').click(); assert.deepEqual(h.visible(), ['treble', 'bass']);
  h.palette.setSelected('bass'); assert.equal(h.button('bass').getAttribute('aria-pressed'), 'true');
  h.palette.setEnabled(false); const count = h.chosen.length; h.button('bass').click(); assert.equal(h.chosen.length, count);
  h.category('dynamics').click(); h.search('loud'); assert.deepEqual(h.visible(), ['f']);
  assert.equal(h.button('f').disabled, true);
  h.palette.setEnabled(true); h.button('f').click(); assert.equal(h.chosen.at(-1), 'f');
  h.palette.setSelected(undefined); assert.equal(h.button('f').getAttribute('aria-pressed'), 'false');
  const detached = h.button('f'); h.palette.dispose(); detached.click();
  assert.equal(h.chosen.length, count + 1);
  assert.deepEqual([...h.disposed].sort(), [...h.drawn].sort());
});


test('a cached symbol excluded by the current source view adopts the active language when restored',t=>{
  const h=harness(t);
  h.palette.setChoices(h.choices.filter(choice=>choice.id!=='bass'));
  h.dom.window.document.documentElement.lang='zh-CN';h.palette.translate();
  h.palette.setChoices(h.choices);
  assert.equal(h.button('bass').textContent,'低音谱号');
  h.button('bass').click();assert.deepEqual(h.chosen,['bass']);
  assert.equal(h.drawn.filter(id=>id==='bass').length,1);
});
