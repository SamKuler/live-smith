import assert from 'node:assert/strict';
import test from 'node:test';
import type { OpenSheetMusicDisplay } from 'opensheetmusicdisplay';
import { build } from 'esbuild';
import { JSDOM, VirtualConsole } from 'jsdom';
import { importScoreDocument } from '../../../src/score/document.js';
import { createScoreEditor } from '../../../src/score/editor.js';
import type { createMusicXmlScoreFile } from '../../../src/ui/client/notation/export.js';
import type { createScoreCanvas } from '../../../src/ui/client/score/canvas.js';
import { installNotationDom } from '../tools/support/notation-dom.js';
import { assertBeamGeometry, beamFixture, pageCoordinates } from './support/beam-geometry.js';

const bundle = (await build({
  stdin: { contents: "export { OpenSheetMusicDisplay } from 'opensheetmusicdisplay'; export { createScoreCanvas } from './src/ui/client/score/canvas.ts'; export { createMusicXmlScoreFile } from './src/ui/client/notation/export.ts';", resolveDir: process.cwd() },
  bundle: true, platform: 'browser', format: 'iife', globalName: 'ScorePages', write: false,
})).outputFiles[0]!.text;

function harness(t: test.TestContext) {
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only', virtualConsole: new VirtualConsole() });
  const { window } = dom;
  installNotationDom(window);
  Object.assign(window, { TextEncoder, TextDecoder });
  let width = 960, zoom = 1;
  Object.defineProperty(window.HTMLElement.prototype, 'offsetWidth', { get(this: HTMLElement) { return parseFloat(this.style.width) || width; } });
  for (const dimension of ['width', 'height']) Object.defineProperty(window.SVGSVGElement.prototype, dimension, {
    get(this: SVGSVGElement) { return { baseVal: { value: Number(this.getAttribute(dimension)) } }; },
  });
  window.eval(bundle);
  const api = window.ScorePages as { OpenSheetMusicDisplay: typeof OpenSheetMusicDisplay; createScoreCanvas: typeof createScoreCanvas; createMusicXmlScoreFile: typeof createMusicXmlScoreFile };
  const engine = api.OpenSheetMusicDisplay.prototype, render = engine.render;
  engine.render = function() { this.Zoom = zoom; render.call(this); };
  const canvas = api.createScoreCanvas(() => {});
  Object.defineProperty(canvas.element, 'clientWidth', { get: () => width });
  window.document.body.append(canvas.element);
  t.after(() => { canvas.dispose(); dom.window.close(); });
  return { canvas, resize(scale: number) { zoom = scale; width = Math.round(960 / scale); }, async exported(xml: string) {
    const file = await api.createMusicXmlScoreFile(xml, 'svg', 'Piano');
    return new window.DOMParser().parseFromString(new TextDecoder().decode(file.bytes), 'image/svg+xml');
  } };
}

const upper = beamFixture('alternating').replaceAll('<staff>2', '<staff>1').replaceAll('<octave>3', '<octave>5').replaceAll('<stem>up', '<stem>down');
const ids = ['n0', 'n1', 'n2', 'n3'];

function checkStems(root: ParentNode, beams: number) {
  const lines = assertBeamGeometry(root, 4, beams);
  const heads = Array.from(root.querySelectorAll('.vf-notehead'), shape => {
    const path = pageCoordinates(shape);
    const xs = path.filter((_, i) => i % 2 === 0), ys = path.filter((_, i) => i % 2);
    return { left: Math.min(...xs), right: Math.max(...xs), center: (Math.min(...ys) + Math.max(...ys)) / 2 };
  });
  for (const [x, y] of Array.from(root.querySelectorAll('.vf-stem'), pageCoordinates))
    assert.ok(heads.some(head => head.left <= x! && x! <= head.right && Math.abs(head.center - y!) < .1));
  if (beams === 3) assert.ok(lines[1]![4]! < lines[2]![0]!, 'the written secondary break stays between the second and third stems');
}

for (const [name, xml, staff] of [
  ['on the resized staff', upper, 1],
  ['on an unchanged staff', upper, 2],
  ['across both staves', beamFixture('alternating'), 2],
] as const) test('a written beam survives an interior staff-size change ' + name, async t => {
  const { canvas, resize, exported } = harness(t);
  const editor = await createScoreEditor(importScoreDocument(xml));
  const position = { partId: 'P', measureIndex: 0, offset: '1/2', staff };
  const { document } = await editor.apply([{ type: 'set-staff-role', position, role: 'ossia', size: 50 }], 0);
  for (const zoom of [1, 1.35, 1]) {
    resize(zoom);
    await canvas.update(document, ids);
    assert.equal(canvas.unresolvedNotes().length, 0);
    checkStems(canvas.element, 3);
    assert.ok(Array.from(canvas.element.querySelectorAll<SVGElement>('.vf-beam')).every(path => path.style.fill === 'rgb(255, 159, 26)'));
  }
  await canvas.update(document, ids.slice(0, 2));
  assert.ok(Array.from(canvas.element.querySelectorAll<SVGElement>('.vf-beam')).every(path => path.style.fill !== 'rgb(255, 159, 26)'));
  checkStems(await exported(document.xml), 3);
});

test('a staff change inside a beamed note keeps its tied fragments in the written group', async t => {
  const { canvas, exported } = harness(t);
  const editor = await createScoreEditor(importScoreDocument(upper));
  const position = { partId: 'P', measureIndex: 0, offset: '3/8', staff: 2 };
  const { document } = await editor.apply([{ type: 'set-staff-role', position, role: 'ossia', size: 65 }], 0);
  await canvas.update(document, ids);
  assert.equal(canvas.element.querySelectorAll('[data-note-id="n1"]').length, 2);
  for (const root of [canvas.element, await exported(document.xml)]) {
    const lines = assertBeamGeometry(root, 5, 4);
    const x = Array.from(root.querySelectorAll('.vf-stem'), path => pageCoordinates(path)[0]!).sort((a,b) => a - b);
    assert.ok(lines[1]![4]! > x[2]! && lines[1]![4]! < x[3]!, 'the secondary beam ends after both halves of the cut note');
  }
});

test('returning to automatic beaming follows the original beat through another staff’s change', async t => {
  const { canvas, exported } = harness(t);
  const editor = await createScoreEditor(importScoreDocument(upper));
  const position = { partId: 'P', measureIndex: 0, offset: '1/4', staff: 2 };
  const { document } = await editor.apply([
    { type: 'set-beaming', noteIds: ids, change: { kind: 'auto' } },
    { type: 'set-staff-role', position, role: 'ossia', size: 65 },
  ], 0);
  await canvas.update(document, ids);
  checkStems(canvas.element, 2);
  checkStems(await exported(document.xml), 2);
});

for (const octave of [3, 4]) test('an up-stem beam from C' + octave + ' clears the reduced heads and fits the system after reflow', async t => {
  const { canvas, resize, exported } = harness(t);
  const xml = upper.replaceAll('<octave>5', '<octave>' + octave).replaceAll('<stem>down', '<stem>up');
  const editor = await createScoreEditor(importScoreDocument(xml));
  const position = { partId: 'P', measureIndex: 0, offset: '1/4', staff: 1 };
  const { document } = await editor.apply([{ type: 'set-staff-role', position, role: 'ossia', size: 50 }], 0);
  const clear = (root: ParentNode) => {
    checkStems(root, 3);
    for (const beam of Array.from(root.querySelectorAll('.vf-beam'), pageCoordinates))
      assert.ok(beam.every((coordinate, i) => !(i % 2) || coordinate >= 0), 'the beam stays inside the page');
    for (const [, start, , end] of Array.from(root.querySelectorAll('.vf-stem'), pageCoordinates))
      assert.ok(start! - end! > 12.5, 'the up-stem clears both beams above the notehead');
  };
  await canvas.update(document, ids);
  clear(canvas.element);
  resize(2.1);
  await canvas.update(document, ids);
  const lines = canvas.element.querySelectorAll('.osmd-staffline');
  assert.equal(lines.length, 4);
  assert.equal(lines[0]!.querySelectorAll('.vf-flag').length, 1);
  assertBeamGeometry(lines[2]!, 3, 3);
  resize(1);
  await canvas.update(document, ids);
  clear(canvas.element);
  clear(await exported(document.xml));
});

test('later beats retain their original automatic groups after a cut halfway through the first beat', async t => {
  const { canvas, exported } = harness(t);
  const eighths = [...'CDEFGA'].map((step, i) =>
    `<note id="n${i}"><pitch><step>${step}</step><octave>5</octave></pitch><duration>4</duration><voice>1</voice><type>eighth</type><staff>1</staff></note>`).join('');
  const source = upper.replace('<beats>1', '<beats>3').replace(/<note [\s\S]*<\/note>/, eighths);
  const editor = await createScoreEditor(importScoreDocument(source));
  const position = { partId: 'P', measureIndex: 0, offset: '1/2', staff: 2 };
  const { document } = await editor.apply([{ type: 'set-staff-role', position, role: 'ossia', size: 65 }], 0);
  await canvas.update(document, []);
  for (const root of [canvas.element, await exported(document.xml)]) {
    const stems = Array.from(root.querySelectorAll('.vf-stem'), path => pageCoordinates(path)[0]!).sort((a,b) => a - b);
    const spans = Array.from(root.querySelectorAll('.vf-beam'), pageCoordinates).sort((a,b) => a[0]! - b[0]!);
    const groups = spans.map(span => stems.flatMap((x, i) => x >= span[0]! && x <= span[4]! ? [i] : []));
    assert.deepEqual(groups, [[0,1],[2,3],[4,5]]);
  }
});

test('a written rest stays inside its beam across columns', async t => {
  const { canvas, exported } = harness(t);
  const source = upper.replace(/(<note id="n1">)<pitch>.*?<\/pitch>/, '$1<rest/>');
  const editor = await createScoreEditor(importScoreDocument(source));
  const position = { partId: 'P', measureIndex: 0, offset: '1/2', staff: 2 };
  const { document } = await editor.apply([{ type: 'set-staff-role', position, role: 'ossia', size: 65 }], 0);
  await canvas.update(document, ids);
  for (const root of [canvas.element, await exported(document.xml)]) assertBeamGeometry(root, 3, 3);
});

test('a cut inside an automatic run carries both tied stems even with an implicit meter', async t => {
  const { canvas, exported } = harness(t);
  const source = upper.replace(/<time>.*?<\/time>/, '').replaceAll(/<beam [^>]*>.*?<\/beam>/g, '');
  const editor = await createScoreEditor(importScoreDocument(source));
  const position = { partId: 'P', measureIndex: 0, offset: '3/8', staff: 2 };
  const { document } = await editor.apply([{ type: 'set-staff-role', position, role: 'ossia', size: 65 }], 0);
  await canvas.update(document, ids);
  for (const root of [canvas.element, await exported(document.xml)]) assertBeamGeometry(root, 5, 3);
});

test('dotted eighths exceeding a quarter keep their individual flags on either side of a cut', async t => {
  const { canvas, exported } = harness(t);
  const notes = [6,6,4].map((duration, i) =>
    `<note id="n${i}"><pitch><step>C</step><octave>5</octave></pitch><duration>${duration}</duration><type>eighth</type>${duration === 6 ? '<dot/>' : ''}</note>`).join('');
  const source = upper.replace('<beats>1', '<beats>2').replace(/<note [\s\S]*<\/note>/, notes);
  for (const offset of ['3/4', '3/2']) {
    const editor = await createScoreEditor(importScoreDocument(source));
    const position = { partId: 'P', measureIndex: 0, offset, staff: 2 };
    const { document } = await editor.apply([{ type: 'set-staff-role', position, role: 'ossia', size: 65 }], 0);
    await canvas.update(document, []);
    for (const root of [canvas.element, await exported(document.xml)]) {
      assert.equal(root.querySelectorAll('.vf-flag').length, 3);
      assert.equal(root.querySelectorAll('.vf-beam').length, 0);
    }
  }
});
