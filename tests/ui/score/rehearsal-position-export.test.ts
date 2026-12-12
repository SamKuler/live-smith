import assert from 'node:assert/strict';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import { importScoreDocument } from '../../../src/score/document.js';
import { createScoreEditor } from '../../../src/score/editor.js';
import { exportScoreMidi } from '../../../src/score/midi-export.js';
import { beamRenderer } from './support/beam-renderer.js';

const round = (value: number) => Math.round(value * 1000) / 1000;
const point = (node: Element) => ({ x: round(Number(node.getAttribute('x'))), y: round(Number(node.getAttribute('y'))) });
function drawing(root: ParentNode) {
  return [...root.querySelectorAll('.vf-stavesection tspan')].map(span => ({ text: span.textContent, ...point(span) }));
}

/** Convert the PDF text matrices for these unrotated runs back to the engraving coordinates. */
function printed(bytes: Uint8Array) {
  const pdf = Buffer.from(bytes);
  return [...pdf.toString('latin1').matchAll(/\/Length (\d+)\s*\/Filter \/FlateDecode\s*>>\s*stream\r?\n/gu)].flatMap(stream => {
    const start = stream.index + stream[0].length;
    const body = inflateSync(pdf.subarray(start, start + Number(stream[1]))).toString('latin1');
    return [...body.matchAll(/([-\d.]+) [-\d.]+ [-\d.]+ ([-\d.]+) ([-\d.]+) ([-\d.]+) Tm\s+\((A|17|B)\) Tj/gu)]
      .map(([, sx, sy, x, y, text]) => ({ text, x: round(Number(x) / Number(sx)), y: round(Number(y) / -Number(sy)) }));
  });
}

test('a rehearsal offset moves the frame and both styled runs together in page view, SVG and PDF', async t => {
  const { api, window, canvas, exported, hits } = beamRenderer(t);
  Object.defineProperty(window.SVGElement.prototype, 'getBBox', { value(this: SVGElement) {
    return { x: 0, y: 0, width: (this.textContent ?? '').length * 8, height: 12 };
  } });
  Object.defineProperty(window.document, 'fonts', { value: { ready: Promise.resolve() } });
  const style = window.document.createElement('style');
  style.textContent = 'svg text, svg tspan { font-size: 14px }';
  window.document.head.append(style);
  const note = '<note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>';
  const score = importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Keys</part-name></score-part></part-list>' +
    '<part id="P"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>' +
    '<direction><direction-type><rehearsal id="letter" default-x="48" default-y="36" color="#ab4422">A</rehearsal>' +
    '<rehearsal id="digits" font-style="italic" color="#2244ab">17</rehearsal></direction-type></direction>' + note +
    '</measure><measure number="2"><direction><direction-type><rehearsal default-y="85">B</rehearsal></direction-type></direction>' +
    note + '</measure></part></score-partwise>');
  const editor = await createScoreEditor(score);
  async function render() {
    const view = editor.documentView();
    await canvas.update(view, [], { pageView: true });
    const screen = drawing(canvas.element), svg = await exported(view.xml);
    assert.deepEqual(drawing(svg), screen);
    assert.deepEqual(printed((await api.createMusicXmlScoreFile(view.xml, 'pdf', 'Keys')).bytes), screen);
    const box = point(svg.querySelector('.vf-stavesection rect')!);
    assert.deepEqual(box, point(canvas.element.querySelector('.vf-stavesection rect')!));
    return { screen, box };
  }
  const before = await render();
  assert.deepEqual(before.screen.map(r => r.text), ['A', '17', 'B']);
  const changed = await editor.apply([{ type: 'update-annotation', annotationId: 'letter',
    change: { kind: 'rehearsal', relativeX: 15.25, relativeY: 6.75 } }], 0);
  const after = await render();
  const shifted = ({ x, y }: { x: number; y: number }) => ({ x: round(x + 15.25), y: round(y - 6.75) });
  assert.deepEqual(after.screen, before.screen.map(run => run.text === 'B' ? run : { ...run, ...shifted(run) }));
  assert.deepEqual(after.box, shifted(before.box));
  canvas.element.querySelectorAll('.vf-stavesection tspan')[1]!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.deepEqual(hits.at(-1), { annotationIds: ['letter', 'digits'] });
  assert.deepEqual(await exportScoreMidi(changed.document), await exportScoreMidi(score));
});
