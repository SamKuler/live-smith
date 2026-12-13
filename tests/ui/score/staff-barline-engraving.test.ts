import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument } from '../../../src/score/document.js';
import { createScoreEditor } from '../../../src/score/editor.js';
import { prepareScoreEngraving } from '../../../src/ui/client/score/binding.js';
import { beamRenderer } from './support/beam-renderer.js';
import { pageCoordinates } from './support/beam-geometry.js';

function piano(lower: (i: number) => string, ends: string[] = [], staves = 2) {
  return importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list>
    <part id="P">${[1,2,3].map(i => `<measure number="${i}">
    ${i === 1 ? `<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time>
      <staves>${staves}</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef>
      ${staves === 3 ? '<clef number="3"><sign>F</sign><line>4</line></clef>' : ''}</attributes>` : ''}
    <note id="u${i}"><pitch><step>C</step><octave>5</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type><staff>1</staff></note>
    <backup><duration>4</duration></backup>${lower(i)}
    ${ends[i-1] ?? (i === 3 ? '<barline location="right"><bar-style>light-heavy</bar-style></barline>' : '')}</measure>`).join('')}</part></score-partwise>`);
}

const local = { type: 'set-time-signature' as const, scope: 'staff' as const, partId: 'P', measureIndex: 0, offset: '0',
  staff: 2, groups: [{ beats: 3, beatType: 4 }], independentBarlines: true };
function chord(i: number, bottom = 2) {
  return ['C','E'].map(step => `<note id="${step}${i}">${step === 'C' ? '' : '<chord/>'}
    <pitch><step>${step}</step><octave>3</octave></pitch><duration>4</duration><voice>2</voice><type>whole</type><staff>${step === 'C' ? 2 : bottom}</staff></note>`).join('');
}

function bars(root: ParentNode) {
  const lines = [...root.querySelectorAll('rect.vf-stavebarline, .vf-stavebarline rect')];
  const x = (line: Element) => Number(line.getAttribute('x'));
  const byStaff = Map.groupBy(lines, line => Number(line.getAttribute('y')));
  const [top, bottom] = [...byStaff.keys()].sort((a,b) => a-b).map(y => byStaff.get(y)!.map(x).sort((a,b) => a-b));
  const connectors = [...root.querySelectorAll('.vf-connector rect')].map(x).sort((a,b) => a-b);
  return { top: top!, bottom: bottom!, connectors };
}

test('independent downbeats split only their staff’s chord and remain selectable across reflow, SVG and PDF', async t => {
  const { canvas, hits, window, resize, exported, api } = beamRenderer(t);
  const editor = await createScoreEditor(piano(chord));
  const { document } = await editor.apply([local], 0);
  const source = prepareScoreEngraving(document.xml);
  const attacks = (staff: number) => source.renderIndex.notes.filter(note => note.staff === staff && !note.chord)
    .map(note => [source.fragments.get(note.id)!.sharedAt, note.duration]);
  assert.deepEqual(attacks(1), [['0','4'], ['4','4'], ['8','4']]);
  assert.deepEqual(attacks(2), [['0','3'], ['3','1'], ['4','2'], ['6','2'], ['8','1'], ['9','3']]);
  assert.equal(source.index.notes.length, 9);
  for (const [pageView, zoom] of [[false,1], [false,1.3], [true,1]] as const) {
    resize(zoom);
    await canvas.update(document, [], { pageView });
    assert.equal(canvas.unresolvedNotes().length, 0);
    const { top, bottom, connectors } = bars(canvas.element);
    assert.equal(top.length, 4);
    assert.equal(bottom.length, 5);
    assert.deepEqual(bottom.slice(-2), top.slice(-2));
    assert.deepEqual(connectors.slice(1), top.slice(-2));
    assert.ok(connectors[0]! < bottom[0]!);
    for (const [i, x] of bottom.slice(0, 3).entries()) {
      const heads = [...canvas.element.querySelectorAll(`[data-note-id="C${i+1}"]`)];
      assert.equal(heads.length, 2);
      const xs = heads.map(head => pageCoordinates(head).filter((_, j) => j % 2 === 0));
      assert.ok(Math.max(...xs[0]!) < x && x < Math.min(...xs[1]!) && x < top[i]!);
      heads[1]!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      assert.equal((hits.at(-1) as {noteId:string}).noteId, 'C' + (i + 1));
    }
    assert.equal(canvas.element.querySelectorAll('.vf-stavetie path').length, 6);
  }
  const expected = bars(canvas.element);
  assert.deepEqual(bars(await exported(document.xml)), expected);
  Object.defineProperty(window.SVGElement.prototype, 'getBBox', { value(this: SVGElement) {
    return { x: 0, y: 0, width: (this.textContent ?? '').length * 8, height: 12 };
  } });
  let printed: ReturnType<typeof bars> | undefined;
  Object.defineProperty(window.document, 'fonts', { value: { get ready() {
    printed = bars(window.document.querySelector('body > div[aria-hidden=true]')!);
    return Promise.resolve();
  } } });
  await api.createMusicXmlScoreFile(document.xml, 'pdf', 'Piano');
  assert.deepEqual(printed, expected);
});

test('rests and silent passages retain staff downbeats beside repeat signs and explicit double bars', async t => {
  const { canvas } = beamRenderer(t);
  const score = piano(i => i === 2 ? '<forward><duration>4</duration></forward>' :
    `<note id="r${i}"><rest measure="yes"/><duration>4</duration><voice>2</voice><staff>2</staff></note>`, [
    '<barline location="right"><repeat direction="backward"/></barline>',
    '<barline location="right"><bar-style>light-light</bar-style></barline>',
  ]);
  const editor = await createScoreEditor(score);
  const { document } = await editor.apply([local], 0);
  await canvas.update(document, []);
  const { top, bottom, connectors } = bars(canvas.element);
  assert.equal(top.length, 6);
  assert.deepEqual(bottom.filter(x => top.includes(x)), top);
  const interior = bottom.filter(x => !top.includes(x));
  assert.equal(interior.length, 3);
  for (const [i, x] of interior.entries()) assert.ok(x > (top[2*i-1] ?? connectors[0]!) && x < top[2*i]!);
  assert.equal(canvas.element.querySelectorAll('[data-note-id="r1"]').length, 2);
  assert.equal(canvas.element.querySelectorAll('.vf-stavetie').length, 0);
  const reverted = await editor.apply([{ ...local, independentBarlines: false }], 1);
  await canvas.update(reverted.document, []);
  assert.deepEqual(bars(canvas.element).bottom, bars(canvas.element).top);
});

test('a cross-staff chord keeps its longer head, cursor and the connector between coincident staves', async t => {
  const { canvas } = beamRenderer(t);
  const score = piano(i => chord(i, 3).replace(`<note id="E${i}">`, `
    <direction><direction-type><words>fine</words></direction-type><staff>3</staff></direction>
    <note id="E${i}">`), [], 3);
  const editor = await createScoreEditor(score);
  const { document } = await editor.apply([{ ...local, staff: 3 }], 0);
  const source = prepareScoreEngraving(document.xml);
  assert.deepEqual(source.renderIndex.annotations.filter(mark => mark.kind === 'words').map(mark => mark.position.offset), ['4','4','4']);
  await canvas.update(document, []);
  assert.equal(canvas.unresolvedNotes().length, 0);
  assert.equal(canvas.element.querySelectorAll('[data-note-id="C1"]').length, 1);
  assert.equal(canvas.element.querySelectorAll('[data-note-id="E1"]').length, 2);
  const connectors = [...canvas.element.querySelectorAll('.vf-connector rect')];
  const { top, bottom } = bars(canvas.element);
  assert.deepEqual(top.slice(0,2), bottom.slice(0,2));
  const height = (line: Element) => Number(line.getAttribute('height'));
  const full = Math.max(...connectors.map(height));
  const partial = connectors.filter(line => height(line) < full);
  assert.deepEqual(partial.map(line => Number(line.getAttribute('x'))), top.slice(0,2));
});

test('accidentals cross hidden measure boundaries and reset at the next local downbeat', async t => {
  const { canvas } = beamRenderer(t);
  const score = piano(i => [0,1,2,3].map(j => `
    ${i === 1 && j === 2 ? '<attributes><staff-details number="1"><staff-size>80</staff-size></staff-details></attributes>' : ''}
    <note id="f${i}${j}"><pitch><step>F</step>${i === 1 && j === 2 ? '' : '<alter>1</alter>'}<octave>3</octave></pitch>
      <duration>1</duration><voice>2</voice><type>quarter</type><staff>2</staff></note>`).join(''));
  const editor = await createScoreEditor(score);
  const { document } = await editor.apply([local], 0);
  await canvas.update(document, []);
  const signs = [...canvas.element.querySelectorAll('.vf-score-modifier path')];
  assert.deepEqual(signs.map(path => path.closest('.vf-stavenote')?.querySelector('[data-note-id]')?.getAttribute('data-note-id')),
    ['f10', 'f12', 'f13', 'f22', 'f31']);
  const first = bars(canvas.element).bottom[0]!;
  const xs = pageCoordinates(signs[2]!).filter((_, i) => i % 2 === 0);
  assert.ok(first < Math.min(...xs));
});

test('automatic eighth-note beams stop at 3/8 staff boundaries', async t => {
  const { canvas } = beamRenderer(t);
  const score = piano(i => '<attributes><divisions>2</divisions></attributes>' +
    Array.from({ length: 8 }, (_, j) => `<note id="e${i}${j}"><pitch><step>C</step><octave>3</octave></pitch>
      <duration>1</duration><voice>2</voice><type>eighth</type><staff>2</staff></note>`).join('') +
    '<attributes><divisions>1</divisions></attributes>');
  const editor = await createScoreEditor(score);
  const { document } = await editor.apply([{ ...local, groups: [{ beats: 3, beatType: 8 }] }], 0);
  await canvas.update(document, []);
  const lines = bars(canvas.element).bottom.slice(0, -2);
  assert.equal(lines.length, 7);
  const beams = [...canvas.element.querySelectorAll('path.vf-beam')];
  assert.ok(beams.length > 0);
  for (const beam of beams) {
    const xs = pageCoordinates(beam).filter((_, i) => i % 2 === 0);
    assert.ok(!lines.some(x => Math.min(...xs) < x && x < Math.max(...xs)));
  }
});

test('empty measures and cursor-only silence use the same private rest durations as explicit whole rests', async t => {
  const { canvas } = beamRenderer(t);
  const score = importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Flute</part-name></score-part></part-list>
    <part id="P"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes></measure>
    <measure number="2"><forward><duration>4</duration></forward></measure></part></score-partwise>`);
  const editor = await createScoreEditor(score);
  const { document } = await editor.apply([{ ...local, staff: 1 }], 0);
  const source = prepareScoreEngraving(document.xml);
  assert.deepEqual(source.renderIndex.notes.map(note => [note.at, note.duration]), [['0','3'], ['3','1'], ['4','2'], ['6','2']]);
  assert.equal(source.index.notes.length, 0);
  await canvas.update(document, []);
  assert.equal(canvas.element.querySelectorAll('.vf-notehead').length, 4);
  assert.equal(canvas.element.querySelectorAll('[data-note-id]').length, 0);
});

test('an asynchronous part shares columns without drawing its own 2/4 connectors through a 4/4 and 3/4 piano', async t => {
  const { canvas } = beamRenderer(t);
  const flute = Array.from({ length: 6 }, (_, i) => `<measure number="${i+1}" ${i % 2 ? 'non-controlling="yes"' : ''}>
    ${i === 0 ? '<attributes><divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>' : ''}
    <note id="b${i}"><pitch><step>D</step><octave>4</octave></pitch><duration>2</duration><type>half</type></note></measure>`).join('');
  const xml = piano(chord).xml.replace('</part-list>', '<score-part id="B"><part-name>Flute</part-name></score-part></part-list>')
    .replace('</score-partwise>', `<part id="B">${flute}</part></score-partwise>`);
  const editor = await createScoreEditor(importScoreDocument(xml));
  const { document } = await editor.apply([local], 0);
  await canvas.update(document, []);
  assert.equal(canvas.unresolvedNotes().length, 0);
  const { top, bottom, connectors } = bars(canvas.element);
  assert.equal(bottom.length, 5);
  assert.deepEqual(connectors.slice(1), top.slice(-2));
  assert.ok(top[0]! < bottom[1]! && bottom[1]! < top[1]!);
});
