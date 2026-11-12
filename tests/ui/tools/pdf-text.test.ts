import assert from 'node:assert/strict';
import test from 'node:test';
import process from 'node:process';
import * as esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import { jsPDF } from 'jspdf';
import { standardPdfTextSupported } from '../../../src/ui/client/notation/pdf-text.js';
import type * as PdfText from '../../../src/ui/client/notation/pdf-text.js';

test('PDF font coverage retains supported runs and sends Unicode shaping to the browser', () => {
  const pdf = new jsPDF(); pdf.setFont('times', 'italic');
  assert.equal(standardPdfTextSupported('Guitar 123 été œ € —', pdf), true);
  for (const text of ['中文乐谱', 'Theme 🎵', 'e\u0301', '👩‍👩‍👧‍👦', 'العربية']) {
    assert.equal(standardPdfTextSupported(text, pdf), false, text);
  }
  assert.equal(pdf.getFont().fontName, 'times'); assert.equal(pdf.getFont().fontStyle, 'italic');
});

const bundle = (await esbuild.build({ stdin: { contents: `export * from './src/ui/client/notation/pdf-text.ts';`,
  resolveDir: process.cwd(), loader: 'ts' }, bundle: true, platform: 'browser', format: 'iife', globalName: 'PdfText', write: false })).outputFiles[0]!.text;

function harness(t: test.TestContext, options: { width?: number; imageError?: boolean } = {}) {
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const window = dom.window;
  Object.defineProperty(window.document, 'fonts', { value: { ready: Promise.resolve() } });
  window.Image = class {
    src = '';
    async decode() { if (options.imageError) throw new Error('decode failed'); }
  } as unknown as typeof window.Image;
  window.HTMLCanvasElement.prototype.getContext = (() => ({ drawImage() {} })) as never;
  window.HTMLCanvasElement.prototype.toDataURL = () => 'data:image/png;base64,AA==';
  window.eval(`${bundle}\nwindow.PdfText = PdfText;`);
  window.document.body.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 10H100"/>
    <text id="latin">été</text><g transform="translate(20 30)"><text id="unicode" transform="rotate(20)"
      style="font-size:20px;stroke-width:0px"><tspan>春天</tspan><tspan dx="3">🎵</tspan></text></g></svg>`;
  const page = window.document.querySelector('svg')!;
  Object.defineProperty(page, 'viewBox', { value: { baseVal: { width: 794 } } });
  const unicode = page.querySelector('#unicode')!;
  Object.assign(unicode, {
    getBBox: () => ({ x: 10, y: 10, width: options.width ?? 60, height: 20 }),
    getCTM: () => ({ a: 1, b: 0, c: 0, d: 1 }),
  });
  return { window, page, api: (window as unknown as { PdfText: typeof PdfText }).PdfText };
}

test('PDF preparation replaces a complete unsupported run and retains notation and supported text', async t => {
  const { page, api } = harness(t); const path = page.querySelector('path'), latin = page.querySelector('#latin');
  await api.preparePdfText(page, new jsPDF());
  assert.equal(page.querySelector('path'), path); assert.equal(page.querySelector('#latin'), latin);
  assert.equal(page.querySelector('#unicode'), null); assert.equal(page.querySelectorAll('image').length, 1);
  const image = page.querySelector('image')!;
  assert.equal(image.parentElement?.tagName, 'g'); assert.equal(image.getAttribute('transform'), 'rotate(20)');
  assert.equal(image.getAttribute('href'), 'data:image/png;base64,AA==');
});

test('unrenderable and oversized runs reject export without silently dropping their text', async t => {
  for (const options of [{ imageError: true }, { width: 1_000_000 }]) {
    const { page, api } = harness(t, options);
    await assert.rejects(api.preparePdfText(page, new jsPDF()), /score text/);
    assert.equal(page.querySelector('#unicode')?.textContent, '春天🎵');
    assert.equal(page.querySelector('image'), null);
  }
});

test('cancelled PDF preparation retains the page and surfaces cancellation', async t => {
  const { page, api, window } = harness(t); const controller = new window.AbortController(); controller.abort();
  await assert.rejects(api.preparePdfText(page, new jsPDF(), controller.signal), { name: 'AbortError' });
  assert.equal(page.querySelector('#unicode')?.textContent, '春天🎵');
});
