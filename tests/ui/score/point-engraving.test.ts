import assert from 'node:assert/strict';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import { importScoreDocument } from '../../../src/score/document.js';
import { parseScoreEdits } from '../../../src/score/commands.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../../src/score/editor.js';
import { beamRenderer } from './support/beam-renderer.js';
import { pageCoordinates } from './support/beam-geometry.js';

const score = (body: string, setup = '') => importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Keys</part-name></score-part></part-list>
  <part id="P"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time>${setup}</attributes>${body}</measure></part></score-partwise>`);
const note = (step: string, extra = '') => `<note id="n${step}"><pitch><step>${step}</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type>${extra}</note>`;
const direction = (symbol: string) => '<direction><direction-type>' + symbol + '</direction-type></direction>';
const tempo = (id: string) => `<metronome id="${id}"><beat-unit>quarter</beat-unit><per-minute>112</per-minute></metronome>`;
const round = (n: number) => Math.round(n * 1000) / 1000;
const delta = (a: number[], b: number[]) => b.map((value, i) => round(value - a[i]!));

// Resolve the page position of the text or diagram point through the SVG groups.
function point(node: Element, horizontal = 'x', vertical = 'y') {
  let x = Number(node.getAttribute(horizontal)), y = Number(node.getAttribute(vertical));
  for (let parent = node.parentElement; parent && parent.localName !== 'svg'; parent = parent.parentElement) {
    const transform = parent.getAttribute('transform');
    if (!transform) continue;
    const numbers = transform.match(/-?[\d.]+/gu)!.map(Number);
    if (transform.startsWith('matrix')) {
      x = x * numbers[0]! + numbers[4]!; y = y * numbers[3]! + numbers[5]!;
    } else {
      x = numbers[0]! + x * numbers[2]!; y = numbers[1]! + y * numbers[2]!;
    }
  }
  return [round(x), round(y)];
}

function printed(bytes: Uint8Array) {
  const pdf = Buffer.from(bytes);
  const rows = [...pdf.toString('latin1').matchAll(/\/Length (\d+)\s*\/Filter \/FlateDecode\s*>>\s*stream\r?\n/gu)].flatMap(stream => {
    const start = stream.index + stream[0].length;
    const body = inflateSync(pdf.subarray(start, start + Number(stream[1]))).toString('latin1');
    return [...body.matchAll(/([-\d.]+) [-\d.]+ [-\d.]+ ([-\d.]+) ([-\d.]+) ([-\d.]+) Tm\s+\((Dolce|mf| = 112|Hope|Next|6|D)\) Tj/gu)]
      .map(([, sx, sy, x, y, text]) => [text, [round(Number(x) / Number(sx)), round(Number(y) / -Number(sy))]]);
  });
  return Object.fromEntries(rows);
}

test('position edits move only the owned marks, with matching ink in page view, SVG and PDF', async t => {
  const { canvas, hits, window, api, exported } = beamRenderer(t);
  Object.defineProperty(window.SVGElement.prototype, 'getBBox', { value(this: SVGElement) {
    return { x: 0, y: 0, width: (this.textContent ?? '').length * 8, height: 12 };
  } });
  Object.defineProperty(window.document, 'fonts', { value: { ready: Promise.resolve() } });
  const style = window.document.createElement('style');
  style.textContent = 'svg text { font-size: 14px }'; window.document.head.append(style);
  const editor = await createScoreEditor(score(
    direction('<words id="word" default-y="-35">Dolce</words>') + direction('<dynamics id="dyn" default-y="-35"><mf/></dynamics>') +
    direction(tempo('speed')) + '<harmony id="chord"><root><root-step>D</root-step></root><kind>major</kind></harmony>' +
    '<figured-bass id="stack" parentheses="yes"><figure><figure-number>6</figure-number><suffix>slash</suffix></figure></figured-bass>' +
    note('C', '<lyric id="lyric"><text>Hope</text><extend type="start"/></lyric>') + note('D', '<lyric><extend type="stop"/></lyric>') +
    note('E', '<lyric><text>Next</text></lyric>') + note('F')));
  function drawing(root: ParentNode) {
    const labels = [...root.querySelectorAll('text')].filter(node => ['Dolce','mf',' = 112','D','Hope','Next','6'].includes(node.textContent!));
    const path = (selector: string) => pageCoordinates(root.querySelector(selector)!);
    return { text: Object.fromEntries(labels.map(label => [label.textContent!, point(label)])),
      beat: path('.vf-stavetempo path'), line: path('.osmd-extender path'), heads: [...root.querySelectorAll('.vf-notehead path, path.vf-notehead')].map(pageCoordinates),
      slash: point(root.querySelector('.score-figured-bass line')!, 'x1', 'y1') };
  }
  async function render() {
    const view = editor.documentView();
    await canvas.update(view, [], { pageView: true });
    const screen = drawing(canvas.element);
    assert.deepEqual(drawing(await exported(view.xml)), screen);
    assert.deepEqual(printed((await api.createMusicXmlScoreFile(view.xml, 'pdf', 'Keys')).bytes), screen.text);
    return { ...screen, target: point(canvas.element.querySelector('.score-figured-bass rect')!) };
  }
  const before = await render();
  const marks = [
    ['word','words','Dolce',12.25,18.5], ['dyn','dynamics','mf',-11,9.25], ['speed','tempo',' = 112',17,8],
    ['chord','harmony','D',-6.5,-8], ['lyric','lyric','Hope',7.5,-6], ['stack','figured-bass','6',-5,-12],
  ] as const;
  await editor.apply(parseScoreEdits(marks.map(([annotationId, kind,, relativeX, relativeY]) => ({
    type: 'update-annotation', annotationId, change: { kind, relativeX, relativeY, ...(kind === 'harmony' ? { chordIndex: 0 } : {}) },
  }))), 0);
  const after = await render();
  for (const [id,,label,x,y] of marks) {
    assert.deepEqual(delta(before.text[label]!, after.text[label]!), [x,-y], label);
    canvas.element.querySelector(`[data-annotation-id="${id}"] text`)!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    assert.deepEqual(hits.at(-1), { annotationIds: [id] });
  }
  assert.deepEqual(delta(before.beat, after.beat).slice(0,2), [17,-8]);
  assert.deepEqual(delta(before.line, after.line).slice(0,4), [7.5,6,0,6]);
  assert.deepEqual(delta(before.target, after.target), [-5,12]);
  assert.deepEqual(delta(before.slash, after.slash), [-5,12]);
  assert.deepEqual(after.text.Next, before.text.Next);
  assert.equal(after.heads.length, 4); assert.deepEqual(after.heads, before.heads);
  await editor.undo(1);
  assert.deepEqual(await render(), before);
});

test('moving a stacked harmony carries its dividers, fretboard and selection area through zoom and print', async t => {
  const { canvas, hits, window, exported, resize } = beamRenderer(t);
  Object.defineProperty(window.SVGSVGElement.prototype, 'viewBox', { get(this: SVGSVGElement) {
    const [x, y, width, height] = this.getAttribute('viewBox')!.split(' ').map(Number);
    return { baseVal: { x, y, width, height } };
  } });
  Object.defineProperty(window.SVGElement.prototype, 'getBBox', { value(this: SVGElement) {
    return { x: 0, y: 0, width: (this.textContent ?? '').length * 8, height: 12 };
  } });
  const doc = score(`<harmony id="frame"><root><root-step>D</root-step></root><kind>major</kind>
    <root><root-step>F</root-step></root><kind>minor</kind>
    <frame><frame-strings>4</frame-strings><frame-frets>4</frame-frets><frame-note><string>2</string><fret>3</fret></frame-note></frame></harmony>` +
    note('C') + note('D') + note('E') + note('F'));
  const moved = { ...doc, xml: doc.xml.replace('id="frame"', 'id="frame" relative-x="11.5" relative-y="7"') };
  function ink(root: ParentNode) {
    const chord = root.querySelector('.osmd-chord-symbol')!;
    return [point(chord.querySelector('text')!), point(chord.querySelector('.finger-circle')!, 'cx', 'cy'),
      pageCoordinates(chord.querySelector('.vf-line path')!).slice(0,2)];
  }
  for (const pageView of [false, true]) {
    resize(pageView ? 1 : .8);
    await canvas.update(doc, [], { pageView });
    const before = ink(canvas.element);
    const target = () => canvas.element.querySelector('.score-harmony-frame rect[pointer-events="all"]')!;
    const hit = point(target());
    await canvas.update(moved, [], { pageView });
    const after = ink(canvas.element);
    for (const [i, point] of after.entries()) assert.deepEqual(delta(before[i]!, point), [11.5,-7]);
    assert.deepEqual(delta(hit, point(target())), [11.5,-7]);
    target().dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    assert.deepEqual(hits.at(-1), { annotationIds: ['frame'] });
    if (pageView) assert.deepEqual(ink(await exported(moved.xml)), after);
  }
});

test('independent offsets separate simultaneous words, dynamics and identical metronomes while keeping formatted runs together', async t => {
  const { canvas, hits, window, exported } = beamRenderer(t);
  const doc = score(direction('<words id="first">Cal</words><words id="tail">mo</words>') +
    direction('<words id="second">Quiet</words>') + direction(tempo('slow')) + direction(tempo('same')) +
    note('C') + direction('<dynamics id="soft"><p/></dynamics>') + note('D', '<notations><dynamics id="loud"><f/></dynamics></notations>') +
    note('E') + note('F'), '<staff-details><staff-size>60</staff-size></staff-details>');
  await canvas.update(doc, [], { pageView: true });
  const base = (id: string) => point(canvas.annotationBindings().glyphs.find(g => g.ids.includes(id))!.element.querySelector('text')!);
  const words = base('first'), metronome = base('slow'), dynamics = base('soft'), loud = base('loud');
  const moved = { ...doc, xml: doc.xml.replace(/id="(first|slow|loud)"/gu, 'id="$1" relative-x="-10" relative-y="20"') };
  await canvas.update(moved, [], { pageView: true });
  const runs = (root: ParentNode) => [...root.querySelectorAll('.osmd-words text, .osmd-dynamic text, .vf-stavetempo text')].map(label => [label.textContent, ...point(label)]);
  assert.deepEqual(runs(await exported(moved.xml)), runs(canvas.element));
  assert.deepEqual(delta(words, base('first')), [-10,-20]);
  assert.deepEqual(delta(words, base('second')), [48,0]); // The harness measures "Calmo " at 8 units per character.
  assert.deepEqual(delta(metronome, base('slow')), [-10,-20]);
  assert.deepEqual(base('same'), metronome);
  assert.deepEqual(base('soft'), dynamics);
  assert.deepEqual(delta(loud, base('loud')), [-10,-20]);
  for (const ids of [['first','tail'],['second'],['slow'],['same'],['soft'],['loud']]) {
    const group = canvas.annotationBindings().glyphs.find(g => g.ids.includes(ids[0]!))!;
    group.element.querySelector('text')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    assert.deepEqual(hits.at(-1), { annotationIds: ids });
  }
});

test('metric modulation and numeric tempos keep separate source identities across compact and paginated layouts', async t => {
  const { canvas, exported, hits, window } = beamRenderer(t);
  const metric = '<metronome id="metric"><beat-unit>quarter</beat-unit><beat-unit>eighth</beat-unit></metronome>';
  const part = (id: string, symbols: string) => `<part id="${id}"><measure number="1"><attributes><divisions>1</divisions></attributes>${symbols}
    <note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note></measure></part>`;
  const doc = importScoreDocument('<score-partwise><part-list><score-part id="A"><part-name>Flute</part-name></score-part>' +
    '<score-part id="B"><part-name>Bass</part-name></score-part></part-list>' +
    part('A', direction(tempo('flute')).replace('</direction>', '<sound tempo="112"><offset>1</offset></sound></direction>') + direction(metric)) + part('B', direction(tempo('bass'))) + '</score-partwise>');
  const moved = { ...doc, xml: doc.xml.replace('id="metric"', 'id="metric" relative-x="36"')
    .replace('id="flute"', 'id="flute" relative-x="12"').replace('id="bass"', 'id="bass" relative-x="24"') };
  const ink = (root: ParentNode) => [...root.querySelectorAll('.vf-stavetempo text')].map(label => [label.textContent, ...point(label)]);
  for (const pageView of [false, true]) {
    await canvas.update(doc, [], { pageView });
    const location = (id: string) => point(canvas.annotationBindings().glyphs.find(g => g.ids.includes(id))!.element.querySelector('text')!);
    const speed = location('flute'), equation = location('metric');
    await canvas.update(moved, [], { pageView });
    assert.equal(ink(canvas.element).length, 3);
    for (const [id, before, dx] of [['flute',speed,12], ['bass',speed,24], ['metric',equation,36]] as const) {
      const group = canvas.element.querySelector(`[data-annotation-id="${id}"]`)!;
      assert.equal(group.textContent, id === 'metric' ? '=' : ' = 112');
      assert.deepEqual(delta(before, location(id)), [dx,0]);
      group.querySelector('path')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      assert.deepEqual(hits.at(-1), { annotationIds: [id] });
    }
    if (pageView) assert.deepEqual(ink(await exported(moved.xml)), ink(canvas.element));
  }
});

test('multiline words and multiple note dynamics retain separate positions and honor hidden notation layers', async t => {
  const { canvas, exported } = beamRenderer(t);
  const doc = score(direction('<words id="line">con&#10;fuoco</words>') + direction('<words id="next">molto</words>') +
    note('C', '<notations><dynamics id="dp" placement="above"><p/></dynamics><dynamics id="df" placement="below"><f/></dynamics></notations>' +
      '<notations print-object="no"><dynamics id="hidden"><mp/></dynamics></notations>') + note('D') + note('E') + note('F'));
  const labels = (root: ParentNode) => Object.fromEntries([...root.querySelectorAll('.osmd-words text, .osmd-dynamic text')].map(label => [label.textContent!, point(label)]));
  await canvas.update(doc, [], { pageView: true });
  const before = labels(canvas.element);
  const moved = { ...doc, xml: doc.xml.replace('id="line"', 'id="line" relative-y="-5.5"')
    .replace('id="next"', 'id="next" relative-x="12.5"').replace('id="df"', 'id="df" relative-x="7"') };
  await canvas.update(moved, [], { pageView: true });
  const after = labels(canvas.element);
  assert.deepEqual(labels(await exported(moved.xml)), after);
  assert.deepEqual(Object.keys(after).sort(), ['con','f','fuoco','molto','p']);
  assert.deepEqual(delta(before.con!, after.con!), [0,5.5]);
  assert.deepEqual(delta(before['fuoco molto']!, after.fuoco!), [0,5.5]);
  assert.deepEqual(delta(before['fuoco molto']!, after.molto!), [60.5,0]);
  assert.deepEqual(after.p, before.p);
  assert.deepEqual(delta(before.f!, after.f!), [7,0]);
  assert.ok(canvas.annotationBindings().unrendered.includes('hidden'));
});

test('a layout can hide the first words run while keeping the position and selection of the remaining ink', async t => {
  const { canvas, window, hits, exported } = beamRenderer(t);
  const doc = score(direction('<words id="lead">con</words><words id="tail" relative-y="12"> forza</words>') +
    direction('<dynamics id="soft"><p/></dynamics><dynamics id="loud" relative-x="25"><f/></dynamics>') +
    note('C') + note('D') + note('E') + note('F'));
  const editor = await createScoreOwnerEditor(doc);
  await editor.apply([{ type: 'set-layout', layout: { id: 'desk', name: 'Desk', hiddenWords: [{ annotationId: 'lead' }] } }], 0);
  async function show() {
    const view = editor.documentView(undefined, undefined, 'desk');
    await canvas.update(view, [], { pageView: true });
    const ink = (root: ParentNode) => ['.osmd-words text', '.osmd-dynamic text'].map(selector => {
      const node = root.querySelector(selector)!;
      return { text: node.textContent, location: point(node) };
    });
    const screen = ink(canvas.element);
    assert.deepEqual(screen.map(label => label.text), ['forza', 'p f']);
    assert.deepEqual(ink(await exported(view.xml)), screen);
    return screen;
  }
  const before = await show();
  await editor.apply([{ type: 'update-annotation', annotationId: 'lead', change: { kind: 'words', relativeX: 18 } },
    { type: 'update-annotation', annotationId: 'soft', change: { kind: 'dynamics', relativeY: -10 } }], 1);
  const after = await show();
  assert.deepEqual(delta(before[0]!.location, after[0]!.location), [18,0]);
  assert.deepEqual(delta(before[1]!.location, after[1]!.location), [0,10]);
  for (const selector of ['.osmd-words text', '.osmd-dynamic text'])
    canvas.element.querySelector(selector)!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.deepEqual(hits, [{ annotationIds: ['tail'] }, { annotationIds: ['soft','loud'] }]);
});
