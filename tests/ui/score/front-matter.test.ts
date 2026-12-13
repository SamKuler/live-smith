import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument } from '../../../src/score/document.js';
import { layoutXml } from '../../../src/score/layout-xml.js';
import type { ScoreLayout } from '../../../src/score/types.js';
import { twoNotePhrase } from '../../score/support/musicxml.js';
import { documentInfoScore } from '../../score/support/document-info.js';
import { beamRenderer } from './support/beam-renderer.js';

const scoreXml = documentInfoScore.slice(0, documentInfoScore.indexOf('<part-list>')) + twoNotePhrase.slice(twoNotePhrase.indexOf('<part-list>'));
const layout: ScoreLayout = {
  id: 'print', name: 'Print',
  page: { paper: 'letter', orientation: 'landscape', margins: { top: 16, right: 30, bottom: 14, left: 12 }, staffSize: 7, systemDistance: 10 },
  frontMatter: { cover: true, blankPages: 2 },
};
const finalBar = '<measure number="2"><print new-page="yes"/><note id="later"><pitch><step>E</step><octave>4</octave></pitch>' +
  '<duration>8</duration><voice>1</voice><type>whole</type></note></measure>';
const pages = (root: ParentNode) => [...root.querySelectorAll('svg')];
const words = (page: Element) => [...page.querySelectorAll('text')].map(text => text.textContent);
const positions = (page: Element) => [...page.querySelectorAll('text')].map(text => [text.textContent, text.getAttribute('x'), text.getAttribute('y')]);

test('cover credits and blank leaves precede the same clickable music in page view and SVG', async t => {
  const { api, canvas, window, hits } = beamRenderer(t);
  const original = importScoreDocument(scoreXml.replaceAll('Original\nTitle', '春江花月夜\nMoonlit River')
    .replace('</part>', finalBar + '</part>'));
  const score = { ...original, xml: layoutXml(original.xml, layout) };
  await canvas.update(score, [], { pageView: true, frontMatter: layout.frontMatter! });
  const screen = pages(canvas.element);
  assert.equal(screen.length, 5);
  const [cover, blank1, blank2, music, continuation] = screen;
  assert.ok(music && music.querySelector('.vf-notehead'));
  for (const text of ['春江花月夜', 'Moonlit River', 'Original subtitle', 'Ada Bell', 'Dorothy Reed', 'Jean Brown', 'Copyright 2010']) {
    assert.ok(words(cover!).includes(text), text);
    assert.ok(!words(music).includes(text), text);
  }
  for (const blank of [blank1!, blank2!]) {
    assert.equal(blank.querySelector('path, rect, text, image, line'), null);
    assert.equal(blank.getAttribute('height'), music.getAttribute('height'));
    assert.equal(blank.getAttribute('width'), music.getAttribute('width'));
  }
  for (const [page, noteId] of [[music, 'first'], [continuation!, 'later']] as const) {
    const head = page.querySelector<SVGElement>(`[data-note-id="${noteId}"]`)!;
    head.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    assert.deepEqual(hits.at(-1), { noteId, additive: false, range: false });
  }
  for (const file of [
    await api.createMusicXmlScoreFile(original.xml, 'svg', 'Parts', undefined, layout),
    await api.createMusicXmlScoreFile({ xml: score.xml, frontMatter: layout.frontMatter! }, 'svg', 'Parts'),
  ]) {
    const svg = new window.DOMParser().parseFromString(new TextDecoder().decode(file.bytes), 'image/svg+xml');
    const exported = pages(svg.documentElement);
    assert.equal(exported.length, screen.length);
    assert.deepEqual(positions(exported[0]!), positions(cover!));
    assert.equal(exported[3]!.querySelector('.vf-stave path')!.getAttribute('d'), music.querySelector('.vf-stave path')!.getAttribute('d'));
    assert.ok(Math.abs(parseFloat(svg.documentElement.getAttribute('height')!) - screen.length * 215.9) < .001);
  }
});

test('changing only front matter refreshes page view and leaves continuous editing and MusicXML intact', async t => {
  const { api, canvas } = beamRenderer(t);
  const score = importScoreDocument(scoreXml);
  await canvas.update(score, [], { pageView: true });
  const original = pages(canvas.element).map(words), first = pages(canvas.element)[0]!.querySelector('.vf-stave path')!.getAttribute('d');
  await canvas.update(score, [], { pageView: true, frontMatter: { cover: true } });
  assert.equal(pages(canvas.element).length, original.length + 1);
  await canvas.update(score, [], { pageView: true, frontMatter: { blankPages: 1 } });
  const blankOnly = pages(canvas.element);
  assert.equal(blankOnly.length, original.length + 1);
  assert.deepEqual(words(blankOnly[0]!), []);
  assert.equal(blankOnly[1]!.querySelector('.vf-stave path')!.getAttribute('d'), first);
  await canvas.update(score, [], { pageView: true });
  assert.deepEqual(pages(canvas.element).map(words), original);
  await canvas.update(score, [], { frontMatter: layout.frontMatter! });
  assert.ok(pages(canvas.element)[0]!.querySelector('.vf-notehead'));
  const file = await api.createMusicXmlScoreFile({ xml: score.xml, frontMatter: layout.frontMatter! }, 'musicxml', 'Parts');
  assert.equal(new TextDecoder().decode(file.bytes), score.xml);
});

test('a part name supplies a missing cover title and PDF keeps the page count and paper size', async t => {
  const { api, canvas, window } = beamRenderer(t);
  const score = importScoreDocument(twoNotePhrase);
  await canvas.update(score, [], { pageView: true, frontMatter: layout.frontMatter! });
  assert.deepEqual(words(pages(canvas.element)[0]!), ['Cello']);
  installPdfMetrics(window);
  const pdf = await api.createMusicXmlScoreFile(score.xml, 'pdf', 'Parts', undefined, layout);
  assert.deepEqual(pdfPaperSizes(pdf.bytes), Array(4).fill([279.4, 215.9]));
});

function installPdfMetrics(window: ReturnType<typeof beamRenderer>['window']) {
  Object.defineProperty(window.SVGElement.prototype, 'getBBox', { value(this: SVGElement) {
    return { x: 0, y: 0, width: (this.textContent ?? '').length * 8, height: 12 };
  } });
  Object.defineProperty(window.document, 'fonts', { value: { ready: Promise.resolve() } });
}

function pdfPaperSizes(bytes: Uint8Array) {
  const boxes = new TextDecoder('latin1').decode(bytes).matchAll(/\/MediaBox\s*\[\s*0\.?\s+0\.?\s+([\d.]+)\s+([\d.]+)\s*\]/gu);
  const mm = (points: string) => Math.round(Number(points) * 25.4 / 72 * 100) / 100;
  return Array.from(boxes, box => [mm(box[1]!), mm(box[2]!)]);
}

test('the editor, SVG and PDF count covers and blank pages when applying paper and margins', async t => {
  const { api, canvas, window, hits, resize } = beamRenderer(t);
  const original = importScoreDocument(twoNotePhrase.replace('</part>', finalBar + '</part>'));
  const margins = { top: 22, right: 12, bottom: 15, left: 36 };
  const mixed = {
    ...layout,
    pageOverrides: [
      { pageNumber: 1, paper: 'a3', orientation: 'portrait', margins },
      { pageNumber: 3, paper: 'legal', orientation: 'landscape', margins },
      { pageNumber: 5, paper: 'a4', orientation: 'portrait', margins },
    ],
  } satisfies ScoreLayout;
  const score = { ...original, xml: layoutXml(original.xml, mixed) };
  const plain = { pageView: true, frontMatter: mixed.frontMatter! };
  const decorated = { ...plain, pageOverrides: mixed.pageOverrides };
  const mm = (units: number) => Math.round(units * layout.page!.staffSize / 40 * 100) / 100;
  const sizes = (root: ParentNode) => pages(root).map(page => page.getAttribute('viewBox')!.split(' ').slice(2).map(n => mm(Number(n))));
  const expected: [number, number][] = [[297, 420], [279.4, 215.9], [355.6, 215.9], [279.4, 215.9], [210, 297]];
  await canvas.update(score, [], plain);
  await canvas.update(score, [], decorated);
  assert.deepEqual(sizes(canvas.element), expected);
  const screen = pages(canvas.element);
  assert.equal(mm(Number(screen[0]!.querySelector('text')!.getAttribute('x'))), (297 + margins.left - margins.right) / 2);
  const staffOrigin = (page: Element) => mm(Number(page.querySelector('.vf-stave path')!.getAttribute('d')!.match(/^M([\d.]+)/u)![1]));
  const margin = staffOrigin(screen[4]!);
  assert.ok(Math.abs(margin - margins.left) < .2, `Left staff edge at ${margin} mm`);
  const mirrored = mixed.pageOverrides.map(row => row.pageNumber === 5
    ? { ...row, margins: { ...margins, left: margins.right, right: margins.left } } : row);
  await canvas.update(score, [], { ...decorated, pageOverrides: mirrored });
  assert.ok(Math.abs(staffOrigin(pages(canvas.element)[4]!) - margins.right) < .2);
  await canvas.update(score, [], decorated);
  const host = canvas.element.querySelector<HTMLElement>('.score-canvas')!;
  host.getBoundingClientRect = () => new window.DOMRect(0, 0, canvas.element.clientWidth, 0);
  resize(2);
  await canvas.update(score, [], decorated);
  assert.deepEqual(sizes(canvas.element), expected);
  const resized = pages(canvas.element);
  for (const [index, page] of resized.entries()) {
    const width = expected[index]![0] / 355.6 * canvas.element.clientWidth;
    assert.ok(Math.abs(Number(page.getAttribute('width')) - width) < .001);
  }
  resized[4]!.querySelector('[data-note-id="later"]')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.deepEqual(hits.at(-1), { noteId: 'later', additive: false, range: false });
  await canvas.update(score, [], { ...decorated, frontMatter: { cover: true } });
  assert.deepEqual(sizes(canvas.element), expected.slice(0, 3));
  assert.ok(pages(canvas.element)[2]!.querySelector('[data-note-id="later"]'));
  await canvas.update(score, [], plain);
  assert.deepEqual(sizes(canvas.element), Array(5).fill([279.4, 215.9]));
  const file = await api.createMusicXmlScoreFile(original.xml, 'svg', 'Parts', undefined, mixed);
  const svg = new window.DOMParser().parseFromString(new TextDecoder().decode(file.bytes), 'image/svg+xml').documentElement;
  assert.deepEqual(sizes(svg), expected);
  assert.equal(staffOrigin(pages(svg)[4]!), margin);
  assert.equal(Number.parseFloat(svg.getAttribute('width')!), 355.6);
  assert.ok(Math.abs(Number.parseFloat(svg.getAttribute('height')!) - 1364.7) < .001);
  const scale = Number(svg.getAttribute('viewBox')!.split(' ')[2]) / 355.6;
  let y = 0;
  for (const [index, page] of pages(svg).entries()) {
    const [width, height] = expected[index]!;
    assert.ok(Math.abs(Number(page.getAttribute('x')) / scale - (355.6 - width) / 2) < .001);
    assert.ok(Math.abs(Number(page.getAttribute('y')) / scale - y) < .001);
    assert.ok(Math.abs(Number(page.getAttribute('width')) / scale - width) < .001);
    assert.ok(Math.abs(Number(page.getAttribute('height')) / scale - height) < .001);
    y += height;
  }
  installPdfMetrics(window);
  const pdf = await api.createMusicXmlScoreFile({ xml: score.xml, frontMatter: mixed.frontMatter!, pageOverrides: mixed.pageOverrides }, 'pdf', 'Parts');
  assert.deepEqual(pdfPaperSizes(pdf.bytes), expected);
});

test('a cover preserves multilingual creators, licensed rights and composed print credits on import', async t => {
  const { api, canvas, window } = beamRenderer(t);
  const credits = `<identification>
    <creator type="composer" xml:lang="zh">曲作者林</creator>
    <creator type="lyricist" xml:lang="en">Original Lyric Author</creator>
    <rights type="music">Copyright 2030 Quartet</rights></identification>
    <credit page="1"><credit-type>title</credit-type><credit-words id="work">Spring</credit-words><credit-words font-style="italic"> Suite</credit-words></credit>
    <credit page="1"><credit-type>subtitle</credit-type><credit-words id="subtitle">春之组曲</credit-words></credit>`;
  const score = importScoreDocument(twoNotePhrase.replace('<part-list>', credits + '<part-list>'));
  await canvas.update(score, [], { pageView: true });
  const printed = words(pages(canvas.element)[0]!);
  await canvas.update(score, [], { pageView: true, frontMatter: { cover: true } });
  const [cover, music] = pages(canvas.element);
  assert.deepEqual(words(cover!), ['曲作者林', 'Spring Suite', '春之组曲', 'Original Lyric Author', 'Copyright 2030 Quartet']);
  assert.deepEqual(words(music!), ['Cello']);
  const file = await api.createMusicXmlScoreFile({ xml: score.xml, frontMatter: { cover: true } }, 'svg', 'Parts');
  const svg = new window.DOMParser().parseFromString(new TextDecoder().decode(file.bytes), 'image/svg+xml');
  assert.deepEqual(positions(pages(svg.documentElement)[0]!), positions(cover!));
  await canvas.update(score, [], { pageView: true });
  assert.deepEqual(words(pages(canvas.element)[0]!), printed);
});
