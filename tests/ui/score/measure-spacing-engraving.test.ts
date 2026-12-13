import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createScoreDocument, importScoreDocument } from '../../../src/score/document.js';
import { layoutXml } from '../../../src/score/layout-xml.js';
import type { ScoreLayout } from '../../../src/score/types.js';
import { beamRenderer } from './support/beam-renderer.js';
import { pageCoordinates } from './support/beam-geometry.js';

const row = (partId: string, measureIndex: number, percent: number) => ({ partId, measureIndex, percent });
const ensemble = createScoreDocument({ title: 'Duo', meter: { beats: 4, beatType: 4 }, measures: 4,
  parts: ['A', 'B'].map(id => ({ id, name: id, presetId: 'treble-staff' })) });

function widths(page: ParentNode) {
  return Array.from(page.querySelectorAll('.osmd-staffline'), line => Array.from(line.querySelectorAll('.vf-stave'), stave => {
    const path = pageCoordinates(stave.querySelector('path')!);
    return Math.round((path[2]! - path[0]!) * 100) / 100;
  }));
}

async function pdfWidths({ window, api }: ReturnType<typeof beamRenderer>, view: Parameters<typeof api.createMusicXmlScoreFile>[0]) {
  Object.defineProperty(window.SVGElement.prototype, 'getBBox', { value(this: SVGElement) {
    return { x: 0, y: 0, width: (this.textContent ?? '').length * 8, height: 12 };
  } });
  let printed: number[][] | undefined;
  Object.defineProperty(window.document, 'fonts', { value: { get ready() {
    printed = widths(window.document.querySelector('body > div[aria-hidden=true]')!);
    return Promise.resolve();
  } } });
  await api.createMusicXmlScoreFile(view, 'pdf', 'Violin');
  return printed;
}

test('sibling parts share the widest explicit spacing and the same revision can tighten or clear a bar', async t => {
  const { canvas, resize } = beamRenderer(t);
  for (const pageView of [false, true]) {
    for (const zoom of pageView ? [1] : [1, .8]) {
      resize(zoom);
      async function render(...measureSpacing: NonNullable<ScoreLayout['measureSpacing']>) {
        await canvas.update({ ...ensemble, measureSpacing }, [], { pageView });
        const lines = widths(canvas.element);
        assert.deepEqual(lines[0], lines[1]);
        return lines[0]!;
      }
      const normal = await render(), wide = await render(row('B', 1, 175)), narrow = await render(row('A', 1, 75));
      assert.ok(wide[1]! > normal[1]! && normal[1]! > narrow[1]!, JSON.stringify({ normal, wide, narrow }));
      assert.deepEqual(await render(row('B', 1, 175), row('A', 1, 75)), wide);
      assert.deepEqual(await render(row('A', 1, 75), row('B', 1, 175)), wide);
      assert.deepEqual(await render(), normal);
    }
  }
});

test('a 4/4 bar and overlapping 3/4 bar apply to every shared fragment exactly once', async t => {
  const { canvas } = beamRenderer(t);
  const score = importScoreDocument(readFileSync('tests/score/support/async-measures/async12.musicxml', 'utf8'));
  async function render(...measureSpacing: NonNullable<ScoreLayout['measureSpacing']>) {
    await canvas.update({ ...score, measureSpacing }, [], { pageView: true });
    assert.equal(canvas.unresolvedNotes().length, 0);
    const [a, b] = widths(canvas.element);
    assert.deepEqual(a, b);
    return a!;
  }
  const normal = await render(), first = await render(row('P1', 1, 150)), second = await render(row('P2', 1, 200));
  const both = await render(row('P1', 1, 150), row('P2', 1, 200));
  assert.equal(normal.length, 6);
  assert.ok(first[2]! > normal[2]! && first[3]! > normal[3]!, JSON.stringify({ normal, first }));
  assert.ok(both[1]! > first[1]! && both[2]! > first[2]!, JSON.stringify({ first, both }));
  assert.ok(Math.abs(both[2]! - second[2]!) < .1);
  assert.ok(Math.abs(both[3]! - first[3]!) < .1);
});

test('a folded rest takes its widest member and expansion restores the individual measures', async t => {
  const { canvas } = beamRenderer(t);
  const layout: ScoreLayout = { id: 'full-score', name: 'Duo', multiMeasureRests: { splitBefore: [{ partId: 'A', measureIndex: 2 }] } };
  const score = { ...ensemble, xml: layoutXml(ensemble.xml, layout) };
  await canvas.update(score, []);
  const normal = widths(canvas.element)[0]!;
  const measureSpacing = [row('A', 0, 75), row('B', 1, 175)];
  await canvas.update({ ...score, measureSpacing }, []);
  const folded = widths(canvas.element)[0]!;
  assert.equal(folded.length, 2);
  assert.ok(folded[0]! > normal[0]! && Math.abs(folded[1]! - normal[1]!) < .1, JSON.stringify({ normal, folded }));
  await canvas.setRestExpansion!(true);
  const expanded = widths(canvas.element)[0]!;
  assert.equal(expanded.length, 4);
  assert.ok(expanded[1]! > expanded[2]!, JSON.stringify(expanded));
  await canvas.setRestExpansion!(false);
  assert.deepEqual(widths(canvas.element)[0], folded);
});

test('an internal ossia cut preserves spacing across both fragments in the editor, SVG and PDF', async t => {
  const renderer = beamRenderer(t), { canvas, api, window, hits } = renderer;
  const bars = Array.from({ length: 3 }, (_, i) => {
    const attributes = i ? '' : '<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>';
    const notes = ['C','D','E','F'].map((step, j) => {
      const change = i === 1 && j === 2 ? '<attributes><staff-details><staff-type>ossia</staff-type><staff-size>65</staff-size></staff-details></attributes>' : '';
      return change + `<note id="m${i}n${j}"><pitch><step>${step}</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>`;
    }).join('');
    return `<measure number="${i + 1}">${attributes}${notes}</measure>`;
  }).join('');
  const score = importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Violin</part-name></score-part></part-list><part id="P">${bars}</part></score-partwise>`);
  const measureSpacing = [row('P', 1, 175)], view = { ...score, measureSpacing };
  const heads = (root: ParentNode) => Array.from(root.querySelectorAll('.vf-notehead'), shape => pageCoordinates(shape)[0]!);
  await canvas.update(score, [], { pageView: true });
  const baseline = widths(canvas.element)[0]!, before = heads(canvas.element);
  await canvas.update(view, [], { pageView: true });
  const printed = widths(canvas.element), positions = heads(canvas.element);
  assert.equal(baseline.length, 4);
  assert.ok(printed[0]![1]! > baseline[1]! && printed[0]![2]! > baseline[2]!);
  assert.ok(positions[7]! - positions[4]! > before[7]! - before[4]!);
  const target = canvas.element.querySelector('[data-note-id="m1n3"]')!;
  target.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.deepEqual(hits.at(-1), { noteId: 'm1n3', additive: false, range: false });
  for (const output of [
    await api.createMusicXmlScoreFile(view, 'svg', 'Violin'),
    await api.createMusicXmlScoreFile(score.xml, 'svg', 'Violin', undefined, { id: 'full-score', name: 'Violin', measureSpacing }),
  ]) {
    const svg = new window.DOMParser().parseFromString(new TextDecoder().decode(output.bytes), 'image/svg+xml');
    assert.deepEqual(widths(svg), printed);
    assert.deepEqual(heads(svg), positions);
  }
  assert.deepEqual(await pdfWidths(renderer, view), printed);
  const xml = await api.createMusicXmlScoreFile(view, 'musicxml', 'Violin');
  assert.equal(new TextDecoder().decode(xml.bytes), score.xml);
});

test('the spacing factor participates in automatic system breaks and survives a zoom change', async t => {
  const { canvas, resize } = beamRenderer(t);
  const score = createScoreDocument({ title: 'Spacing', meter: { beats: 4, beatType: 4 }, measures: 20,
    parts: [{ id: 'P', name: 'Violin', presetId: 'treble-staff' }] });
  const measureSpacing = Array.from({ length: 20 }, (_, index) => row('P', index, 300));
  for (const scale of [1, 1.2]) {
    resize(scale);
    await canvas.update(score, []);
    const normal = widths(canvas.element);
    await canvas.update({ ...score, measureSpacing }, []);
    const wide = widths(canvas.element);
    assert.ok(wide.length > normal.length && wide[0]!.length < normal[0]!.length);
    assert.equal(wide.flat().length, 20);
  }
});

test('automatic endings share measured space in preview and print while written breaks retain their bars', async t => {
  const renderer = beamRenderer(t), { canvas, hits, api, window } = renderer;
  const bars = Array.from({ length: 16 }, (_, i) => {
    const attributes = i ? '' : '<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>';
    const notes = ['C', 'D', 'E', 'F'].map((step, j) => `<note id="m${i}n${j}"><pitch><step>${step}</step><octave>4</octave></pitch>
      <duration>1</duration><voice>1</voice><type>quarter</type></note>`).join('');
    return `<measure number="${i + 1}">${attributes}${notes}</measure>`;
  }).join('');
  const score = importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Violin</part-name></score-part></part-list><part id="P">${bars}</part></score-partwise>`);
  await canvas.update(score, [], { pageView: true });
  const lines = widths(canvas.element);
  assert.equal(lines.length, 3);
  assert.ok(lines.every(line => line.length >= 4), JSON.stringify(lines.map(line => line.length)));
  const heads = Array.from(canvas.element.querySelectorAll('.vf-notehead[data-note-id]'));
  assert.deepEqual(heads.map(head => head.getAttribute('data-note-id')), Array.from({ length: 64 }, (_, i) => `m${Math.floor(i / 4)}n${i % 4}`));
  heads[52]!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.deepEqual(hits.at(-1), { noteId: 'm13n0', additive: false, range: false });
  const svg = await api.createMusicXmlScoreFile(score, 'svg', 'Violin');
  assert.deepEqual(widths(new window.DOMParser().parseFromString(new TextDecoder().decode(svg.bytes), 'image/svg+xml')), lines);
  assert.deepEqual(await pdfWidths(renderer, score), lines);

  await canvas.update({ ...score, measureSpacing: [row('P', 12, 300)] }, [], { pageView: true });
  const spread = widths(canvas.element), final = spread.at(-1)!;
  assert.ok(final.length < lines.at(-1)!.length && final.length > 1);
  assert.ok(spread.flat()[12]! > 2 * spread.flat()[13]!);
  await canvas.update(score, [], { pageView: true });
  assert.deepEqual(widths(canvas.element), lines);

  for (const kind of ['system', 'page'] as const) {
    const xml = layoutXml(score.xml, { id: 'full-score', name: 'Violin', breaks: [{ partId: 'P', measureIndex: 15, kind }] });
    await canvas.update({ ...score, xml }, [], { pageView: true });
    assert.equal(widths(canvas.element).at(-1)!.length, 1);
    assert.equal(canvas.element.querySelectorAll('svg').length, kind === 'page' ? 2 : 1);
  }
});

test('tight spacing preserves measured lyric runs while plain quarter notes still move closer', async t => {
  const { canvas, api, window } = beamRenderer(t);
  const melody = (lyric: string) => {
    const bars = Array.from({ length: 3 }, (_, i) => {
      const attributes = i ? '' : '<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>';
      const notes = ['C', 'D', 'E', 'F'].map(step => `<note><pitch><step>${step}</step><octave>4</octave></pitch>
        <duration>1</duration><voice>1</voice><type>quarter</type>${lyric}</note>`).join('');
      return `<measure number="${i + 1}">${attributes}${notes}</measure>`;
    }).join('');
    return importScoreDocument(`<score-partwise><part-list><score-part id="V"><part-name>Voice</part-name></score-part></part-list><part id="V">${bars}</part></score-partwise>`);
  };
  const plain = melody(''), vocal = melody('<lyric><syllabic>single</syllabic><text>beautiful</text></lyric>');
  const tight = { measureSpacing: [row('V', 1, 75)] };
  const metrics = window.document.createElement('canvas').getContext('2d')!;
  function gaps(root: ParentNode) {
    const words = [...root.querySelectorAll('.osmd-lyrics text')].slice(4, 8);
    assert.equal(words.length, 4);
    return words.slice(1).map((word, i) => Number(word.getAttribute('x')) - Number(words[i]!.getAttribute('x')) - metrics.measureText(words[i]!.textContent!).width);
  }
  for (const pageView of [false, true]) {
    await canvas.update(plain, [], { pageView });
    const normal = widths(canvas.element)[0]![1]!;
    await canvas.update({ ...plain, ...tight }, [], { pageView });
    assert.ok(widths(canvas.element)[0]![1]! < normal);
    await canvas.update({ ...vocal, ...tight }, [], { pageView });
    assert.ok(gaps(canvas.element).every(gap => gap > 0), JSON.stringify(gaps(canvas.element)));
  }
  const file = await api.createMusicXmlScoreFile({ ...vocal, ...tight }, 'svg', 'Voice');
  const exported = new window.DOMParser().parseFromString(new TextDecoder().decode(file.bytes), 'image/svg+xml');
  assert.deepEqual(gaps(exported), gaps(canvas.element));
});
