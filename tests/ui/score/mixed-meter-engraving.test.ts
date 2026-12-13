import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument } from '../../../src/score/document.js';
import { createScoreEditor } from '../../../src/score/editor.js';
import { beamRenderer } from './support/beam-renderer.js';
import { pageCoordinates } from './support/beam-geometry.js';

const fraction = (n: string, d: number) => `<beats>${n}</beats><beat-type>${d}</beat-type>`;
const eighths = fraction('3', 8), grouped = fraction('2+3', 8), quarters = fraction('2', 4), single = fraction('1', 4);
function score(first: string, lower: string, second?: string) {
  const notes = (n: number) => [1, 2].map(staff => (staff === 1 ? '' : '<backup><duration>7</duration></backup>') +
    `<note id="n${n}-${staff}"><pitch><step>C</step><octave>${staff === 1 ? 5 : 3}</octave></pitch><duration>7</duration><voice>${staff}</voice><type>half</type><dot/><dot/><staff>${staff}</staff></note>`).join('');
  return importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Keys</part-name></score-part></part-list>
    <part id="P"><measure number="1"><attributes><divisions>2</divisions><time id="shared">${first}</time>
    <time number="2" id="lower">${lower}</time><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef>
    <clef number="2"><sign>F</sign><line>4</line></clef></attributes>${notes(1)}</measure>
    ${second ? `<measure number="2"><print new-page="yes"/><attributes><time id="next">${second}</time></attributes>${notes(2)}</measure>` : ''}
    </part></score-partwise>`);
}

const signatures = (root: ParentNode) => [...root.querySelectorAll('.vf-timesignature')];
const outlines = (signature: Element) => [...signature.querySelectorAll('path')].map(path => path.getAttribute('d')!.replace(/[^a-z]/gi, ''));
function bounds(path: Element) {
  const xy = pageCoordinates(path), xs = xy.filter((_, i) => !(i % 2)), ys = xy.filter((_, i) => i % 2);
  return { left: Math.min(...xs), right: Math.max(...xs), middle: (Math.min(...ys) + Math.max(...ys)) / 2 };
}

test('mixed staff meters retain original numerators and denominators in one aligned and selectable signature', async t => {
  const { canvas, window, hits, resize } = beamRenderer(t);
  await canvas.update(score(eighths, grouped), []);
  const [three, additive] = signatures(canvas.element).map(outlines);
  const plus = additive![1]!;
  await canvas.update(score(quarters, single), []);
  const [two, one] = signatures(canvas.element).map(outlines);
  const mixed = score(eighths + quarters, grouped + single);
  for (const [pageView, zoom] of [[false, 1], [false, 1.5], [true, 1]] as const) {
    resize(zoom);
    await canvas.update(mixed, [], { pageView });
    const printed = signatures(canvas.element);
    assert.deepEqual(printed.map(outlines), [[...three!, plus, ...two!], [...additive!, plus, ...one!]]);
    const starts = printed.map((signature, i) => {
      const paths = [...signature.querySelectorAll('path')], separator = i ? 4 : 2;
      const first = paths.slice(0, separator).map(bounds), cross = bounds(paths[separator]!), last = paths.slice(separator + 1).map(bounds);
      assert.ok(Math.max(...first.map(box => box.right)) < cross.left && cross.right < Math.min(...last.map(box => box.left)));
      assert.ok(Math.abs(cross.middle - (last[0]!.middle + last[1]!.middle) / 2) < 1);
      const note = bounds(signature.closest('.vf-measure')!.querySelector('.vf-notehead')!);
      assert.ok(Math.max(...last.map(box => box.right)) < note.left);
      for (const path of [paths[0]!, paths[separator]!, paths.at(-1)!]) {
        const before = hits.length;
        path.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
        assert.deepEqual(hits.slice(before), [i ? { declarationIds: ['lower'] } : { declarationIds: ['shared'], staff: 1 }]);
      }
      return note.left;
    });
    assert.equal(starts[0], starts[1]);
  }
});

test('a staff edit retains its mixed meter on the preceding page and in the printed SVG', async t => {
  const { canvas, window, exported, hits } = beamRenderer(t);
  await canvas.update(score(grouped, single), []);
  const [first, second] = signatures(canvas.element).map(outlines);
  const simple = fraction('7', 8);
  const editor = await createScoreEditor(score(simple, simple, simple));
  const result = await editor.apply([{ type: 'set-time-signature', scope: 'staff', staff: 2, partId: 'P', measureIndex: 1, offset: '0',
    groups: [{ beats: 2, beatType: 8 }, { beats: 3, beatType: 8 }, { beats: 1, beatType: 4 }] }], 0);
  await canvas.update(result.document, [], { pageView: true });
  const pages = [...canvas.element.querySelectorAll('svg')];
  assert.equal(pages.length, 2);
  const courtesy = signatures(pages[0]!).at(-1)!, main = signatures(pages[1]!).at(-1)!;
  assert.deepEqual(outlines(courtesy), [...first!, first![1]!, ...second!]);
  assert.deepEqual(outlines(courtesy), outlines(main));
  for (const signature of [courtesy, main]) signature.querySelector('path:last-child')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.deepEqual(hits, [{ declarationIds: [result.declarationSelection] }, { declarationIds: [result.declarationSelection] }]);
  const paths = (root: ParentNode) => signatures(root).map(signature => [...signature.querySelectorAll('path')].map(pageCoordinates));
  assert.deepEqual(paths(await exported(result.document.xml)), paths(canvas.element));
});
