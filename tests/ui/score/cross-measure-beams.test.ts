import assert from 'node:assert/strict';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import { importScoreDocument } from '../../../src/score/document.js';
import { createScoreEditor } from '../../../src/score/editor.js';
import { assertBeamGeometry, beamFixture, pageCoordinates } from './support/beam-geometry.js';
import { beamRenderer } from './support/beam-renderer.js';

const ids = ['n0', 'n1', 'n2', 'n3'];
const alternating = beamFixture('alternating').replace('<beat-type>4', '<beat-type>8');
const upper = alternating.replaceAll('<staff>2', '<staff>1').replaceAll('<octave>3', '<octave>5').replaceAll('<stem>up', '<stem>down');
const across = (xml: string, declarations = '') => importScoreDocument(
  xml.replace('<note id="n2">', `</measure><measure number="2">${declarations}<note id="n2">`));

function selected(root: ParentNode) {
  return Array.from(root.querySelectorAll<SVGElement>('.vf-beam')).filter(segment => segment.style.fill === 'rgb(255, 159, 26)');
}

function coveredStems(root: ParentNode) {
  const stems = Array.from(root.querySelectorAll('.vf-stem'), path => pageCoordinates(path)[0]!).sort((a,b) => a - b);
  const spans = Array.from(root.querySelectorAll('.vf-beam'), pageCoordinates).sort((a,b) => a[0]! - b[0]!);
  return spans.map(span => stems.flatMap((x, i) => x >= span[0]! && x <= span[4]! ? [i] : []));
}

async function checkPrint(h: ReturnType<typeof beamRenderer>, xml: string, check: (page: Element) => void) {
  const { window } = h;
  Object.defineProperty(window.SVGElement.prototype, 'getBBox', { value(this: SVGElement) {
    return { x: 0, y: 0, width: (this.textContent ?? '').length * 8, height: 12 };
  } });
  Object.defineProperty(window.document, 'fonts', { value: { ready: Promise.resolve() } });
  const pages = Array.from((await h.exported(xml)).querySelectorAll('svg > svg'));
  assert.ok(pages.length);
  for (const page of pages) check(page);
  const pdf = await h.api.createMusicXmlScoreFile(xml, 'pdf', 'Piano');
  const bytes = Buffer.from(pdf.bytes);
  const content = Array.from(bytes.toString('latin1').matchAll(/\/Length (\d+)\s*\/Filter \/FlateDecode\s*>>\s*stream\r?\n/gu), stream => {
    const start = stream.index + stream[0].length;
    return inflateSync(bytes.subarray(start, start + Number(stream[1]))).toString('latin1');
  });
  assert.equal(content.length, pages.length);
  // svg2pdf keeps the drawing coordinates of each filled quadrilateral in the local page transform.
  for (const [i, page] of pages.entries()) {
    const painted = Array.from(content[i]!.matchAll(/^[-.\d]+ [-.\d]+ m\n(?:[-.\d]+ [-.\d]+ l\n){3}h\nf$/gm),
      path => path[0].match(/[-.\d]+/g)!.map(x => Number(Number(x).toFixed(2))));
    const beams = Array.from(page.querySelectorAll('.vf-beam'), pageCoordinates);
    assert.deepEqual(painted.filter(shape => shape[0] === shape[2] && shape[4] === shape[6] && shape[0] !== shape[4]), beams);
  }
}

for (const [name, xml] of [
  ['transposition', upper],
  ['alternating staves', alternating],
  ['measured cues', alternating.replaceAll('<pitch>', '<cue/><pitch>')],
] as const) test('a written beam crosses a barline with ' + name + ' and keeps the secondary break', async t => {
  const h = beamRenderer(t);
  const score = across(xml, '<attributes><transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose></attributes>');
  function check(root: ParentNode) {
    assertBeamGeometry(root, 4, 3);
    assert.deepEqual(coveredStems(root), [[0,1,2,3],[0,1],[2,3]]);
  }
  for (const pageView of [false, true]) {
    await h.canvas.update(score, ids.slice(0, 2), { pageView });
    assert.equal(h.canvas.unresolvedNotes().length, 0);
    check(h.canvas.element);
    assert.equal(selected(h.canvas.element).length, 0);
    await h.canvas.update(score, ids, { pageView });
    assert.equal(selected(h.canvas.element).length, 3);
    for (const id of ids) {
      h.canvas.element.querySelector(`[data-note-id="${id}"]`)!.dispatchEvent(new h.window.MouseEvent('click', { bubbles: true }));
      assert.deepEqual(h.hits.at(-1), { noteId: id, additive: false, range: false });
    }
  }
  await checkPrint(h, score.xml, check);
});

for (const kind of ['system','page']) test('a barline beam breaks at a forced ' + kind + ' and rejoins in continuous view', async t => {
  const h = beamRenderer(t), score = across(upper, `<print new-${kind}="yes"/>`);
  await h.canvas.update(score, ids.slice(0,2), { pageView: true });
  const lines = (root: ParentNode) => Array.from(root.querySelectorAll('.osmd-staffline')).filter(row => row.querySelector('.vf-stem'));
  assert.equal(lines(h.canvas.element).length, 2);
  for (const [i, line] of lines(h.canvas.element).entries()) {
    assertBeamGeometry(line, 2, 2);
    assert.equal(selected(line).length, i ? 0 : 2);
  }
  await checkPrint(h, score.xml, page => {
    assert.equal(lines(page).length, kind === 'page' ? 1 : 2);
    for (const row of lines(page)) assertBeamGeometry(row, 2, 2);
  });
  await h.canvas.update(score, ids);
  assertBeamGeometry(h.canvas.element, 4, 3);
});

test('two simultaneous runs using the same voice stay on their own staves across a barline', async t => {
  const h = beamRenderer(t);
  const both = across(upper).xml.replace(/<note id="n[02]">[\s\S]*?<\/note>\s*<note id="n[13]">[\s\S]*?<\/note>/g, phrase =>
    phrase + '<backup><duration>4</duration></backup>' + phrase.replaceAll('id="n','id="m').replaceAll('<staff>1','<staff>2')
      .replaceAll('<octave>5','<octave>3').replaceAll('<stem>down','<stem>up'));
  const score = importScoreDocument(both);
  await h.canvas.update(score, ids);
  assert.equal(h.canvas.unresolvedNotes().length, 0);
  const rows = Array.from(h.canvas.element.querySelectorAll('.osmd-staffline'));
  assert.equal(rows.length, 2);
  for (const row of rows) assertBeamGeometry(row, 4, 3);
  assert.equal(selected(rows[0]!).length, 3);
  assert.equal(selected(rows[1]!).length, 0);
  await h.canvas.update(score, ids.map(id => id.replace('n', 'm')));
  assert.equal(selected(rows[0]!).length, 0);
  assert.equal(selected(rows[1]!).length, 3);
});

test('a longer simultaneous part leaves a written gap while a non-controlling bar stays adjacent', async t => {
  const h = beamRenderer(t);
  const note = (id: string, mark: string) =>
    `<note id="${id}"><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration><voice>melody</voice><type>eighth</type><beam>${mark}</beam></note>`;
  const source = (local: boolean) => importScoreDocument(`<score-partwise><part-list>
    <score-part id="P"><part-name>Flute</part-name></score-part><score-part id="Q"><part-name>Desk</part-name></score-part></part-list>
    <part id="P"><measure number="1"><attributes><divisions>2</divisions><time><beats>1</beats><beat-type>4</beat-type></time></attributes>${note('a','begin')}</measure>
    <measure number="2"${local ? ' non-controlling="yes"' : ''}>${note('b','end')}</measure></part>
    <part id="Q"><measure number="1"><attributes><divisions>2</divisions><time><beats>1</beats><beat-type>4</beat-type></time></attributes>
    <note><rest/><duration>2</duration><type>quarter</type></note></measure></part></score-partwise>`);
  await h.canvas.update(source(true), ['a','b']);
  assertBeamGeometry(h.canvas.element, 2, 1);
  const separated = source(false);
  await h.canvas.update(separated, ['a','b']);
  for (const root of [h.canvas.element, await h.exported(separated.xml)]) {
    assert.equal(root.querySelectorAll('.vf-beam').length, 0);
    assert.equal(root.querySelectorAll('.vf-flag').length, 2);
  }
});

test('the slope of a cross-bar beam above a high middle note fits the continuous canvas', async t => {
  const h = beamRenderer(t), score = across(upper.replaceAll('<stem>down', '<stem>up').replace('<step>D</step><octave>5','<step>D</step><octave>6'));
  await h.canvas.update(score, ids);
  const primary = assertBeamGeometry(h.canvas.element, 4, 3)[0]!;
  assert.ok(primary[1]! >= 0 && primary[7]! >= 0, 'both ends of the primary beam clear the top edge');
});

test('an uninterrupted run crosses two barlines and keeps its middle systems independent on reflow', async t => {
  const h = beamRenderer(t);
  const notes = ['C','D','E','F','G','A'].map((step,i) =>
    `<note id="n${i}"><pitch><step>${step}</step><octave>4</octave></pitch><duration>1</duration><voice>melody</voice><type>eighth</type><beam>${i === 0 ? 'begin' : i === 5 ? 'end' : 'continue'}</beam></note>`);
  const measures = [0,1,2].map(i => `<measure number="${i+1}">${i === 0 ? '<attributes><divisions>2</divisions><time><beats>1</beats><beat-type>4</beat-type></time></attributes>' : '<print new-system="yes"/>'}${notes.slice(i*2, i*2+2).join('')}</measure>`);
  const score = importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Flute</part-name></score-part></part-list>
    <part id="P">${measures.join('')}</part></score-partwise>`);
  await h.canvas.update(score, []);
  assertBeamGeometry(h.canvas.element, 6, 1);
  await h.canvas.update(score, ['n2','n3'], { pageView: true });
  const rows = Array.from(h.canvas.element.querySelectorAll('.osmd-staffline'));
  assert.equal(rows.length, 3);
  for (const row of rows) assertBeamGeometry(row, 2, 1);
  assert.deepEqual(rows.map(row => selected(row).length), [0,1,0]);
});

test('editing just the barline pair preserves both outside stems through split, undo and auto', async t => {
  const h = beamRenderer(t), plain = across(upper.replaceAll(/<beam [^>]*>.*?<\/beam>/g, ''));
  const editor = await createScoreEditor(plain), noteIds = ['n1','n2'];
  const update = async () => {
    await h.canvas.update(editor.documentView(), noteIds);
    return coveredStems(h.canvas.element);
  };
  await editor.apply([{ type: 'set-beaming', noteIds, change: { kind: 'group' } }], 0);
  assert.deepEqual(await update(), [[1,2],[1,2]]);
  assert.equal(selected(h.canvas.element).length, 2);
  await editor.apply([{ type: 'set-beaming', noteIds, change: { kind: 'split-primary', beforeNoteId: 'n2' } }], 1);
  assert.deepEqual(await update(), []);
  assert.equal(h.canvas.element.querySelectorAll('.vf-flag').length, 4);
  await editor.undo(2);
  assert.deepEqual(await update(), [[1,2],[1,2]]);
  await editor.apply([{ type: 'set-beaming', noteIds, change: { kind: 'auto' } }], 3);
  assert.deepEqual(await update(), [[0,1],[0,1],[2,3],[2,3]]);
});

for (const direction of ['up','down']) test('TAB rhythm stems stay half a line outside the strings across a barline, ' + direction, async t => {
  const h = beamRenderer(t);
  let fret = 0;
  const tab = upper.replace('<sign>G</sign><line>2</line></clef>', '<sign>TAB</sign><line>5</line></clef><staff-details number="1"><staff-lines>6</staff-lines></staff-details>')
    .replaceAll(/<beam [^>]*>.*?<\/beam>/g, '').replaceAll('<stem>down', '<stem>' + direction)
    .replaceAll('</note>', () => `<notations><technical><string>2</string><fret>${++fret}</fret></technical></notations></note>`);
  const check = (root: ParentNode) => {
    assertBeamGeometry(root, 4, 2);
    const lines = Array.from(root.querySelectorAll('.vf-stave')[0]!.querySelectorAll('path'), path => pageCoordinates(path)[1]!);
    const space = lines[1]! - lines[0]!;
    const edge = direction === 'up' ? lines[0]! - space/2 : lines.at(-1)! + space/2;
    for (const [, y] of Array.from(root.querySelectorAll('.vf-stem'), pageCoordinates)) assert.ok(Math.abs(y! - edge) < .05);
    assert.deepEqual(coveredStems(root), [[0,1,2,3],[0,1,2,3]]);
  };
  const original = importScoreDocument(tab);
  for (const source of [original, across(tab)]) {
    const editor = await createScoreEditor(source);
    const { document } = await editor.apply([{ type: 'set-beaming', noteIds: ids, change: { kind: 'group' } }], 0);
    for (const pageView of [false,true]) {
      await h.canvas.update(document, ids, { pageView });
      check(h.canvas.element);
      assert.equal(selected(h.canvas.element).length, 2);
    }
    if (source === original) check(await h.exported(document.xml));
    else await checkPrint(h, document.xml, check);
  }
});
