import assert from 'node:assert/strict';
import test from 'node:test';
import { createScoreEditor } from '../../../src/score/editor.js';
import { createScoreDocument, importScoreDocument } from '../../../src/score/document.js';
import { assertBeamGeometry, pageCoordinates } from './support/beam-geometry.js';
import { beamRenderer } from './support/beam-renderer.js';

function triplet(cut: number, written: boolean, lineBreak = '') {
  const notes = ['C','D','E'].map((step,i) => {
    const beam = written ? `<beam>${['begin','continue','end'][i]}</beam>` : '';
    const tuplet = i === 1 ? '' : `<notations><tuplet type="${i ? 'stop' : 'start'}" bracket="yes"/></notations>`;
    return (i === cut ? `</measure><measure number="2">${lineBreak}` : '') +
      `<note id="n${i}"><pitch><step>${step}</step><octave>5</octave></pitch><duration>1</duration><voice>melody</voice>
       <type>eighth</type><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>
       <stem>down</stem>${beam}${tuplet}</note>`;
  });
  return importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Violin</part-name></score-part></part-list>
    <part id="P"><measure number="1"><attributes><divisions>3</divisions><time><beats>1</beats><beat-type>4</beat-type></time></attributes>
    ${notes.join('')}</measure></part></score-partwise>`);
}

function checkBracket(root: ParentNode, count: number) {
  const stems = Array.from(root.querySelectorAll('.vf-stem'), stem => pageCoordinates(stem)[0]!);
  assert.equal(stems.length, count);
  const brackets = root.querySelectorAll('.vf-tuplet');
  assert.equal(brackets.length, 1);
  const edges = Array.from(brackets[0]!.querySelectorAll('rect'), r => Number(r.getAttribute('x')));
  const left = Math.min(...edges), right = Math.max(...edges);
  assert.ok(left < Math.min(...stems) && right > Math.max(...stems), 'the bracket spans every stem on its line');
  const digit = pageCoordinates(brackets[0]!.querySelector('path')!).filter((_,i) => i % 2 === 0);
  assert.ok(Math.abs((Math.max(...digit) + Math.min(...digit) - right - left) / 2) < 1, 'the number is centered over the bracket');
}

for (const manual of [true, false]) test('a ' + (manual ? 'written' : 'meter-independent automatic') + ' triplet spans either side of the barline', async t => {
  const h = beamRenderer(t);
  for (const cut of [-1,1,2]) {
    const doc = triplet(cut, manual);
    for (const pageView of [false,true]) {
      await h.canvas.update(doc, [], { pageView });
      assert.equal(h.canvas.unresolvedNotes().length, 0);
      assertBeamGeometry(h.canvas.element, 3, 1);
      checkBracket(h.canvas.element, 3);
      const bracket = h.canvas.element.querySelector<SVGElement>('[data-tuplet-id]')!;
      bracket.dispatchEvent(new h.window.MouseEvent('click', { bubbles: true }));
      assert.deepEqual(h.hits.at(-1), { tupletId: bracket.dataset.tupletId });
    }
    const exported = await h.exported(doc.xml);
    assertBeamGeometry(exported, 3, 1);
    checkBracket(exported, 3);
  }
});

for (const cut of [1,2]) test('the triplet fragment containing one note keeps its number and selection at a break after ' + cut, async t => {
  const h = beamRenderer(t), doc = triplet(cut, true, '<print new-page="yes"/>');
  await h.canvas.update(doc, []);
  const tupletId = h.canvas.element.querySelector<SVGElement>('[data-tuplet-id]')!.dataset.tupletId!;
  await h.canvas.update(doc, [], { pageView: true, tupletId });
  const pages = h.canvas.element.querySelectorAll('svg');
  assert.equal(pages.length, 2);
  for (const [i, page] of pages.entries()) {
    const count = i ? 3 - cut : cut;
    checkBracket(page, count);
    if (count === 1) assert.equal(page.querySelectorAll('.vf-flag').length, 1);
    else assertBeamGeometry(page, 2, 1);
    const mark = page.querySelector<SVGElement>('[data-tuplet-id]')!;
    assert.equal(mark.getAttribute('aria-pressed'), 'true');
    mark.dispatchEvent(new h.window.MouseEvent('click', { bubbles: true }));
    assert.deepEqual(h.hits.at(-1), { tupletId });
  }
  const print = await h.exported(doc.xml);
  for (const [i, page] of print.querySelectorAll('svg > svg').entries()) checkBracket(page, i ? 3 - cut : cut);
  await h.canvas.update(doc, []);
  checkBracket(h.canvas.element, 3);
});

test('splitting the inner triplet or either side of the outer tail preserves both runs', async t => {
  const h = beamRenderer(t);
  const editor = await createScoreEditor(createScoreDocument({
    title: 'Study', parts: [{ id: 'P', presetId: 'piano' }], measures: 1, meter: { beats: 4, beatType: 4 },
  }));
  const position = { partId: 'P', measureIndex: 0, staff: 1, voice: '1', offset: '0' };
  await editor.apply([
    { type: 'create-tuplet', position, actual: 5, normal: 4, unit: { value: 'eighth', dots: 0 } },
    { type: 'create-tuplet', position: { ...position, offset: '2/5' }, actual: 3, normal: 2, unit: { value: '16th', dots: 0 } },
  ], 0);
  const base = importScoreDocument(editor.snapshot().xml.replaceAll('<rest/>', '<pitch><step>C</step><octave>4</octave></pitch>'));
  for (const offset of ['8/15','2/3','6/5','8/5']) {
    const edit = await createScoreEditor(base);
    const { document } = await edit.apply([{ type: 'set-staff-role', position: { partId: 'P', measureIndex: 0, staff: 2, offset }, role: 'ossia', size: 65 }], 0);
    await h.canvas.update(document, []);
    for (const root of [h.canvas.element, await h.exported(document.xml)]) {
      const stems = Array.from(root.querySelectorAll('.vf-stem'), path => pageCoordinates(path)[0]!).sort((a,b) => a - b);
      const beams = Array.from(root.querySelectorAll('.vf-beam'), pageCoordinates).sort((a,b) => a[0]! - b[0]!);
      assert.deepEqual(beams.map(b => stems.flatMap((x,i) => b[0]! <= x && x <= b[4]! ? [i] : [])), [[1,2,3],[1,2,3],[4,5,6]]);
    }
  }
});
