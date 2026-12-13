import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument } from '../../../src/score/document.js';
import { beamRenderer } from './support/beam-renderer.js';

function score(notes: string) {
  return importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Voice</part-name></score-part></part-list>
    <part id="P"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
    ${notes}</measure></part></score-partwise>`);
}
function note(step: string, content = '', chord = false, voice = 'vocal') {
  return `<note id="n${step}">${chord ? '<chord/>' : ''}<pitch><step>${step}</step><octave>4</octave></pitch><duration>1</duration>
    <voice>${voice}</voice><type>quarter</type>${content}</note>`;
}
const offset = 'relative-x="20" relative-y="15"';
const round = (value: number) => Math.round(value * 1000) / 1000;
function ink(root: ParentNode) {
  return [...root.querySelectorAll('.osmd-lyrics text, .osmd-dash text')].map(label => ({
    text: label.textContent, x: round(Number(label.getAttribute('x'))), y: round(Number(label.getAttribute('y'))),
  }));
}

for (const chord of [true, false]) test(`simultaneous lyrics on ${chord ? 'chord heads' : 'separate voices'} have individual baselines, hit targets and offsets`, async t => {
  const { canvas, hits, window, exported } = beamRenderer(t);
  const song = (moved: string) => score(note('C', `<lyric id="first" ${moved === 'first' ? offset : ''}><text>up</text></lyric>`)
    + (chord ? '' : '<backup><duration>1</duration></backup>')
    + note('E', `<lyric id="second" number="1" ${moved === 'second' ? offset : ''}><text>down</text></lyric>`, chord, chord ? 'vocal' : 'alto')
    + note('D', '<lyric id="other" number="2"><text>next</text></lyric>'));
  async function render(moved = '') {
    const doc = song(moved);
    await canvas.update(doc, [], { pageView: true });
    assert.deepEqual(ink(await exported(doc.xml)), ink(canvas.element));
    const points = new Map<string, number[]>();
    for (const [id, text] of [['first', 'up'], ['second', 'down'], ['other', 'next']] as const) {
      const glyph = canvas.annotationBindings().glyphs.find(g => g.ids.includes(id));
      assert.ok(glyph, id);
      const label = glyph.element.querySelector('text')!;
      assert.equal(label.textContent, text);
      label.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      assert.deepEqual(hits.at(-1), { annotationIds: [id] });
      points.set(id, [Number(label.getAttribute('x')), Number(label.getAttribute('y'))]);
    }
    return points;
  }
  const initial = await render();
  assert.equal(new Set([...initial.values()].map(p => p[1])).size, 3);
  for (const selected of ['first', 'second']) {
    const placed = await render(selected);
    for (const [id, before] of initial) {
      assert.deepEqual(placed.get(id)!.map((p, i) => round(p - before[i]!)), id === selected ? [20, -15] : [0, 0]);
    }
  }
});

test('lyric dashes track both syllables and stay between individually shifted endpoints after reflow', async t => {
  const { canvas, exported, resize } = beamRenderer(t);
  const song = (start: string, end: string) => score(
    note('C', `<lyric id="first" ${start}><syllabic>begin</syllabic><text>can</text></lyric>`)
    + note('D', `<lyric id="second" ${end}><syllabic>end</syllabic><text>to</text></lyric>`)
    + note('E') + note('F'));
  for (const pageView of [false, true]) {
    async function render(start = '', end = '') {
      const doc = song(start, end);
      await canvas.update(doc, [], { pageView });
      const labels = ink(canvas.element);
      if (pageView) assert.deepEqual(ink(await exported(doc.xml)), labels);
      return labels;
    }
    const before = await render();
    assert.equal(before.filter(value => value.text === '-').length, 1);
    const both = await render(offset, offset);
    assert.deepEqual(both, before.map(({ text, x, y }) => ({ text, x: round(x + 20), y: round(y - 15) })));
    resize(1.2);
    const right = await render('', offset);
    const dash = (labels: typeof right) => labels.find(v => v.text === '-')!;
    assert.deepEqual(dash(right), { text: '-', x: round(dash(before).x + 10), y: round(dash(before).y - 7.5) });
    resize(1);
  }
});
