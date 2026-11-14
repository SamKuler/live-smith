import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { preparePdfPaint } from '../../../src/ui/client/notation/pdf-paint.js';

test('PDF paint preserves transparent and partial-alpha SVG colors and existing opacity', t => {
  const dom = new JSDOM('<svg xmlns="http://www.w3.org/2000/svg"><g fill="#00000000"><path id="a" stroke="#f008" stroke-opacity="0.4"/><path id="b" fill="#12345680" fill-opacity="0.5"/><path id="c" fill="#123456" stroke="none"/></g></svg>');
  t.after(() => dom.window.close());
  const svg = dom.window.document.querySelector('svg')!; preparePdfPaint(svg);
  const parse = (value: string | null) => value?.match(/[\d.]+/g)?.map(Number);
  assert.deepEqual(parse(svg.querySelector('g')!.getAttribute('fill')), [0, 0, 0, 0]);
  assert.deepEqual(parse(svg.querySelector('#a')!.getAttribute('stroke')), [255, 0, 0, 136 / 255]);
  assert.deepEqual(parse(svg.querySelector('#b')!.getAttribute('fill')), [18, 52, 86, 128 / 255]);
  assert.equal(svg.querySelector('#a')!.getAttribute('stroke-opacity'), '0.4'); assert.equal(svg.querySelector('#b')!.getAttribute('fill-opacity'), '0.5');
  assert.equal(svg.querySelector('#c')!.getAttribute('fill'), '#123456'); assert.equal(svg.querySelector('#c')!.getAttribute('stroke'), 'none');
});
