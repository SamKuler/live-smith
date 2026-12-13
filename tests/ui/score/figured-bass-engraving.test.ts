import assert from 'node:assert/strict';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import { pageCoordinates } from './support/beam-geometry.js';
import { importScoreDocument } from '../../../src/score/document.js';
import { beamRenderer } from './support/beam-renderer.js';

const note = (id: string, duration: number, extra = '') =>
  `<note id="${id}"><pitch><step>G</step><octave>3</octave></pitch><duration>${duration}</duration><type>${duration === 1 ? 'quarter' : duration === 2 ? 'half' : 'whole'}</type>${extra}</note>`;
const score = (music: string) => importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Bass</part-name></score-part></part-list>
  <part id="P"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time>
  <clef><sign>F</sign><line>4</line></clef></attributes>${music}</measure></part></score-partwise>`);
const num = (node: Element, name: string) => Number(node.getAttribute(name));
function drawing(root: ParentNode) {
  return [...root.querySelectorAll('.score-figured-bass')].map(group => ({
    rows: [...group.querySelectorAll('text')].map(text => ({ text: text.textContent, x: num(text, 'x'), y: num(text, 'y') })),
    lines: [...group.querySelectorAll('line')].map(line => ({ from: num(line, 'x1'), to: num(line, 'x2'), y: num(line, 'y1') })),
    brackets: [...group.querySelectorAll('path')].map(path => path.getAttribute('d')),
  }));
}

test('timed figured bass stacks, accidentals and extensions retain separate hit targets through page view and SVG', async t => {
  const { canvas, hits, window, exported } = beamRenderer(t);
  const doc = score(`<figured-bass id="first" parentheses="yes"><figure><prefix>sharp</prefix><figure-number>6</figure-number><extend type="start"/></figure>
    <figure><figure-number>4</figure-number><suffix>plus</suffix></figure><duration>2</duration></figured-bass>
    <figured-bass id="second"><figure><figure-number>5</figure-number></figure><figure><prefix>flat</prefix></figure><duration>1</duration></figured-bass>
    <figured-bass id="hidden" print-object="no"><figure><figure-number>3</figure-number></figure></figured-bass>${note('bass', 4, '<lyric><text>La</text></lyric>')}`);
  await canvas.update(doc, [], { pageView: true });
  const root = canvas.element;
  assert.ok(num(root.querySelector('.osmd-lyrics text')!, 'y') < num(root.querySelector('.score-figured-bass rect')!, 'y'));
  assert.equal(canvas.unresolvedNotes().length, 0);
  const stacks = drawing(root);
  assert.deepEqual(stacks.map(s => s.rows.map(row => row.text)), [['♯6','4+'], ['5','♭']]);
  const [first, second] = stacks;
  assert.equal(first!.brackets.length, 2);
  assert.ok(first!.rows[0]!.y < first!.rows[1]!.y);
  assert.equal(first!.rows[0]!.y, second!.rows[0]!.y);
  const line = first!.lines[0]!;
  assert.ok(first!.rows[0]!.x < line.from && line.from < line.to && line.to < second!.rows[0]!.x);
  const one = root.querySelector<SVGGElement>('[data-annotation-id="first"]')!;
  const two = root.querySelector<SVGGElement>('[data-annotation-id="second"]')!;
  one.querySelector('line')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  two.querySelector('rect')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.deepEqual(hits, [{ annotationIds: ['first'] }, { annotationIds: ['second'] }]);
  await canvas.update(doc, [], { pageView: true, annotationId: 'first' });
  assert.equal(one.querySelector('line')!.style.stroke, 'rgb(255, 159, 26)');
  assert.equal(one.querySelector('text')!.style.fill, 'rgb(255, 159, 26)');
  assert.equal(two.querySelector('text')!.style.fill, '');
  assert.deepEqual(drawing(await exported(doc.xml)), stacks);
});

function pdfFigures(bytes: Uint8Array) {
  const pdf = Buffer.from(bytes);
  return [...pdf.toString('latin1').matchAll(/\/Length (\d+)\s*\/Filter \/FlateDecode\s*>>\s*stream\r?\n/gu)].flatMap(stream => {
    const start = stream.index + stream[0].length;
    const body = inflateSync(pdf.subarray(start, start + Number(stream[1]))).toString('latin1');
    return [...body.matchAll(/([-\d.]+) [-\d.]+ [-\d.]+ ([-\d.]+) ([-\d.]+) ([-\d.]+) Tm\s+\(([645])\) Tj/gu)]
      .map(([, sx, sy, x, y, text]) => ({ text, x: Number(x) / Number(sx), y: Number(y) / -Number(sy) }));
  });
}

test('continuation rows join at the carrier and print at the page coordinates in PDF', async t => {
  const { canvas, api, window, hits } = beamRenderer(t);
  const doc = score(`<figured-bass id="start"><figure><figure-number>6</figure-number><extend type="start"/></figure>
    <figure><figure-number>4</figure-number></figure></figured-bass>${note('a', 1)}
    <figured-bass id="mid"><figure><extend type="continue"/></figure></figured-bass>${note('b', 1)}
    <figured-bass id="stop"><figure><extend type="stop"/></figure></figured-bass>${note('c', 1)}
    <figured-bass id="above" placement="above"><figure><figure-number>5</figure-number></figure></figured-bass>${note('d', 1)}`);
  await canvas.update(doc, [], { pageView: true });
  const stacks = drawing(canvas.element);
  const lines = stacks.flatMap(s => s.lines);
  assert.equal(lines.length, 3);
  assert.equal(lines[0]!.to, lines[1]!.from);
  assert.equal(lines[1]!.to, lines[2]!.from);
  assert.ok(lines.every(line => line.from < line.to && line.y === lines[0]!.y));
  const above = stacks.at(-1)!.rows[0]!;
  const head = pageCoordinates(canvas.element.querySelector('[data-note-id="d"]')!);
  assert.ok(above.y < head[1]! && lines[0]!.y > head[1]!);
  assert.ok(canvas.focusAnnotation!('mid'));
  window.document.activeElement!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  assert.deepEqual(hits.at(-1), { annotationIds: ['mid'] });
  Object.defineProperty(window.SVGElement.prototype, 'getBBox', { value(this: SVGElement) {
    return { x: 0, y: 0, width: (this.textContent ?? '').length * 8, height: 12 };
  } });
  Object.defineProperty(window.document, 'fonts', { value: { ready: Promise.resolve() } });
  const style = window.document.createElement('style');
  style.textContent = 'svg text { font-size: 15.8px }';
  window.document.head.append(style);
  const printed = pdfFigures((await api.createMusicXmlScoreFile(doc.xml, 'pdf', 'Bass')).bytes);
  const rows = stacks.flatMap(s => s.rows);
  assert.deepEqual(printed.map(row => row.text), rows.map(row => row.text));
  printed.forEach(({ x, y }, index) => {
    assert.ok(Math.abs(x - rows[index]!.x) < .01);
    assert.ok(Math.abs(y - rows[index]!.y) < .01);
  });
});

test('slashed numbers retain their center and scale through a mid-bar staff-size change', async t => {
  const { canvas, exported, resize } = beamRenderer(t);
  const marks = ['slash', 'back-slash', 'vertical'].map((suffix, i) =>
    `<figure><figure-number>${7-i}</figure-number><suffix>${suffix}</suffix></figure>`).join('');
  const doc = score(`<figured-bass id="full">${marks}</figured-bass>${note('a', 2)}
    <attributes><staff-details><staff-size>60</staff-size></staff-details></attributes>
    <figured-bass id="small">${marks}</figured-bass>${note('b', 2)}`);
  for (const pageView of [false, true]) {
    resize(pageView ? 1 : .8);
    await canvas.update(doc, [], { pageView });
    const root = canvas.element;
    const stacks = drawing(root);
    assert.deepEqual(stacks.map(s => s.rows.map(r => r.text)), [['7', '6', '5'], ['7', '6', '5']]);
    const spacing = stacks.map(s => s.rows[1]!.y - s.rows[0]!.y);
    assert.ok(Math.abs(spacing[1]! / spacing[0]! - .6) < .001);
    for (const [i, stack] of stacks.entries()) {
      const marks = [...root.querySelectorAll('.score-figured-bass')[i]!.querySelectorAll('line')];
      assert.deepEqual(marks.map(line => Math.sign(num(line,'y2') - num(line,'y1'))), [-1, 1, -1]);
      for (const [j, row] of stack.rows.entries()) {
        const line = marks[j]!;
        const from = num(line, 'x1'), to = num(line, 'x2');
        assert.equal(from === to, j === 2);
        assert.ok(Math.abs((from + to)/2 - (row.x + 4)) < .001);
      }
    }
    if (pageView) assert.deepEqual(drawing(await exported(doc.xml)), stacks);
  }
});

test('only paired rows bridge unmarked attacks and the following barline', async t => {
  const { canvas } = beamRenderer(t);
  for (const lead of [note('c', 2), '<forward><duration>2</duration></forward>']) {
    const doc = score(`<figured-bass id="start"><figure><figure-number>6</figure-number><extend type="start"/></figure>
      <figure><figure-number>4</figure-number><extend/></figure></figured-bass>${note('a', 2)}${note('b', 2)}
      </measure><measure number="2">${lead}
      <figured-bass id="last"><figure><extend type="stop"/></figure></figured-bass>${note('d', 2)}`);
    await canvas.update(doc, [], { annotationId: 'start' });
    const stacks = drawing(canvas.element);
    const lines = stacks.flatMap(s => s.lines);
    assert.deepEqual(stacks.map(s => s.rows.map(r => r.text)), [['6', '4'], [], []]);
    assert.equal(lines.length, 4);
    assert.ok(lines[1]!.to < lines[0]!.to);
    assert.ok(Math.abs(lines[0]!.to - lines[2]!.from) < .01);
    assert.equal(lines[2]!.to, lines[3]!.from);
    assert.equal(lines[0]!.y, lines[2]!.y);
    assert.equal(lines[2]!.y, lines[3]!.y);
    const groups = [...canvas.element.querySelectorAll('.score-figured-bass')];
    assert.deepEqual(groups.map(group => [group.getAttribute('data-annotation-id'),group.getAttribute('aria-pressed')]),
      [['start','true'],['start','true'],['last','false']]);
  }
});

test('a delayed change follows its original attack across a temporary engraving cut', async t => {
  const { canvas, exported } = beamRenderer(t);
  const doc = score(`<figured-bass id="initial"><figure><figure-number>6</figure-number><extend/></figure><duration>3</duration></figured-bass>
    <figured-bass id="change"><figure><figure-number>5</figure-number></figure></figured-bass>${note('a', 4)}
    <backup><duration>2</duration></backup>
    <attributes><staff-details><staff-size>70</staff-size></staff-details></attributes><forward><duration>2</duration></forward>`);
  await canvas.update(doc, [], { pageView: true });
  const stacks = drawing(canvas.element);
  assert.deepEqual(stacks.map(s => s.rows.map(r => r.text)), [['6'], [], ['5']]);
  assert.ok(stacks[1]!.lines[0]!.from < stacks[1]!.lines[0]!.to);
  assert.ok(stacks[1]!.lines[0]!.to < stacks[2]!.rows[0]!.x);
  const heads = [...canvas.element.querySelectorAll('[data-note-id="a"]')].map(head => pageCoordinates(head)[0]!);
  assert.equal(heads.length, 2);
  assert.ok(heads[0]! < stacks[1]!.lines[0]!.from && heads[1]! < stacks[2]!.rows[0]!.x);
  assert.deepEqual(drawing(await exported(doc.xml)), stacks);
});

test('timed changes over a centered measure rest follow beat order', async t => {
  const { canvas } = beamRenderer(t);
  const marks = [6, 5, 4, 3].map(value => `<figured-bass><figure><figure-number>${value}</figure-number><extend/></figure>
    <duration>1</duration></figured-bass>`).join('');
  const doc = score(marks + '<note><rest measure="yes"/><duration>4</duration><type>whole</type></note>');
  await canvas.update(doc, []);
  const stacks = drawing(canvas.element);
  assert.deepEqual(stacks.map(stack => stack.rows[0]!.text), ['6', '5', '4', '3']);
  for (const [i, stack] of stacks.entries()) {
    assert.equal(stack.rows[0]!.y, stacks[0]!.rows[0]!.y);
    if (i) assert.ok(stacks[i - 1]!.lines[0]!.to < stack.rows[0]!.x);
  }
});

test('an implicit last figure starts inside a tied continuation and fills its remaining beat', async t => {
  const { canvas, exported } = beamRenderer(t);
  const first = note('first', 2).replace('<type>', '<tie type="start"/><type>');
  const last = note('last', 2).replace('<type>', '<tie type="stop"/><type>');
  const doc = score(`<figured-bass id="six"><figure><figure-number>6</figure-number></figure><duration>3</duration></figured-bass>
    <figured-bass id="five"><figure><figure-number>5</figure-number><extend/></figure></figured-bass>${first}${last}`);
  await canvas.update(doc, [], { pageView: true });
  const root = canvas.element, change = root.querySelector('[data-annotation-id="five"]')!;
  const continuation = pageCoordinates(root.querySelector('[data-note-id="last"]')!);
  assert.ok(num(change.querySelector('text')!, 'x') > continuation[0]!);
  const boundary = pageCoordinates(root.querySelector('.vf-stave path')!)[2]!;
  const line = change.querySelector('line')!;
  assert.ok(num(line, 'x1') < num(line, 'x2'));
  assert.ok(Math.abs(num(line, 'x2') - boundary) < 2);
  assert.deepEqual(drawing(await exported(doc.xml)), drawing(root));
});

test('simultaneous voices keep separate extension baselines and end each line at its own continuation', async t => {
  const { canvas } = beamRenderer(t);
  for (const continued of [false, true]) {
    const voice2 = (id: string) => note(id, 2).replace('<type>', '<voice>2</voice><type>').replace('>G<','>C<');
    const doc = score(`<figured-bass id="first"><figure><figure-number>6</figure-number><extend type="start"/></figure></figured-bass>${note('a', 2)}
      <figured-bass id="next"><figure><extend type="stop"/></figure></figured-bass>${note('b', 2)}
      <backup><duration>4</duration></backup>
      <figured-bass id="other"><figure><figure-number>4</figure-number>${continued ? '<extend type="start"/>' : ''}</figure></figured-bass>${voice2('c')}
      ${continued ? '<figured-bass id="stop"><figure><figure-number>3</figure-number><extend type="stop"/></figure></figured-bass>' : ''}${voice2('d')}`);
    await canvas.update(doc, []);
    const line = (id: string) => canvas.element.querySelector(`[data-annotation-id="${id}"] line`)!;
    assert.equal(num(line('first'), 'y1'), num(line('next'), 'y1'));
    assert.equal(num(line('first'), 'x2'), num(line('next'), 'x1'));
    if (continued) {
      assert.notEqual(num(line('first'),'y1'), num(line('other'),'y1'));
      assert.equal(num(line('other'),'y1'), num(line('stop'),'y1'));
      assert.ok(num(line('other'),'x2') < num(line('stop'),'x1'));
    }
  }
});
