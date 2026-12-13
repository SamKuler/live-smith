import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { indexMusicXml } from '../../src/score/index.js';
import { measureExcerptXml } from '../../src/score/measure-excerpt.js';
import { measureKey } from '../../src/score/measure-timeline.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { projectFromLeaf } from '../../src/score/project.js';
import { staffBarlines } from '../../src/score/staff-barlines.js';
import { parseMusicXml } from '../../src/score/xml.js';

function piano(thirdOpening = '', secondEnd = '') {
  return importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list>
    <part id="P">${[0, 1, 2, 3].map(i => `<measure number="${i+1}">
      ${i === 0 ? `<attributes><divisions>1</divisions><time id="opening" number="1"><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>` : i === 2 ? thirdOpening : ''}
      <note id="n${i}"><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type><staff>1</staff></note>
      ${i === 1 ? secondEnd : ''}
    </measure>`).join('')}</part></score-partwise>`);
}

const local = {
  type: 'set-time-signature' as const, scope: 'staff' as const, partId: 'P', measureIndex: 0, offset: '0', staff: 2,
  groups: [{ beats: 3, beatType: 4 }], independentBarlines: true,
};

function boundaries(xml: string) {
  const index = indexMusicXml(parseMusicXml(xml, true));
  const rows = staffBarlines(index);
  return index.measures.flatMap(({ partId, measureIndex }) =>
    [...rows.get(measureKey(partId, measureIndex)) ?? []].map(([staff, row]) =>
      [measureIndex, staff, row.offsets.map(at => at.toFraction()), row.hideRight]));
}

test('independent 3/4 spans shared 4/4 measures and preserves the imported first staff clock, notes and MIDI', async () => {
  const source = piano(), editor = await createScoreEditor(source);
  const edit = { ...local, staff: 1, declarationId: 'opening' };
  const { document } = await editor.apply([edit], 0);
  const reopened = importScoreDocument(document.xml);
  const before = inspectScoreDocument(source), after = inspectScoreDocument(reopened);
  assert.deepEqual(after.parts, before.parts);
  assert.deepEqual(after.notes, before.notes);
  assert.deepEqual(await exportScoreMidi(reopened), await exportScoreMidi(source));
  assert.deepEqual(after.declarations.find(d => d.id === 'opening')?.value, { groups: local.groups, independentBarlines: true });
  assert.deepEqual(boundaries(reopened.xml), [
    [0, 1, ['3'], true], [1, 1, ['2'], true], [2, 1, ['1'], false], [3, 1, ['3'], false],
  ]);
  const { independentBarlines: _, ...update } = edit;
  const revised = await editor.apply([{ ...update, groups: [{ beats: 2, beatType: 4 }] }], 1);
  assert.deepEqual(boundaries(revised.document.xml), [0,1,2,3].map(i => [i, 1, ['2'], false]));
  const disabled = await editor.apply([{ ...edit, independentBarlines: false }], 2);
  assert.deepEqual(boundaries(disabled.document.xml), []);
  assert.deepEqual(inspectScoreDocument(disabled.document).declarations.find(d => d.id === 'opening')?.value, { groups: local.groups });
  assert.equal((await editor.undo(3)).xml, revised.document.xml);
  assert.equal((await editor.redo(4)).xml, disabled.document.xml);
});

test('an exact mixed denominator cycle starts mid-measure, follows a move and ends on a staff or part change', async () => {
  const source = piano('<attributes><time><beats>4</beats><beat-type>4</beat-type></time></attributes>');
  const editor = await createScoreEditor(source);
  const mixed = { ...local, offset: '1/3', groups: [{ beats: 3, beatType: 8 }, { beats: 1, beatType: 4 }] };
  const first = await editor.apply([mixed], 0);
  assert.deepEqual(boundaries(first.document.xml), [
    [0, 2, ['1/3', '17/6'], true], [1, 2, ['4/3', '23/6'], false],
  ]);
  const position = { partId: 'P', staff: 1, measureIndex: 0, offset: '3/2' };
  const moved = await editor.apply([{ type: 'move-declaration', declarationId: first.declarationSelection!, position }], 1);
  assert.deepEqual(boundaries(moved.document.xml), [[0, 1, ['3/2'], false], [1, 1, ['5/2'], false]]);
  const { independentBarlines: _, ...ordinary } = local;
  const stopped = await editor.apply([{ ...ordinary, staff: 1, measureIndex: 1, offset: '1' }], 2);
  assert.deepEqual(boundaries(stopped.document.xml), [[0, 1, ['3/2'], false], [1, 1, ['1'], false]]);
  const deleted = await editor.apply([{ type: 'delete-declaration', declarationId: first.declarationSelection! }], 3);
  assert.deepEqual(boundaries(deleted.document.xml), []);
});

test('nested measure excerpts and repeated project windows keep the elapsed portion of the opening local bar', async () => {
  const editor = await createScoreEditor(piano());
  const { document } = await editor.apply([local], 0);
  const excerpt = (xml: string, last: number) => measureExcerptXml(xml, { first: 1, last, partIds: ['P'] });
  const first = excerpt(document.xml, 3);
  assert.deepEqual(boundaries(first), [[0, 2, ['2'], true], [1, 2, ['1'], false], [2, 2, ['3'], false]]);
  assert.deepEqual(boundaries(excerpt(first, 2)), [[0, 2, ['1'], false], [1, 2, ['3'], false]]);

  const project = await createScoreOwnerEditor(projectFromLeaf(document, { currentSourceId:'piano',
    playback: { current: { sourceStart: '1/2', sourceEnd: '7', repeatFrom: '1/2', playLength: '13' } } }));
  assert.deepEqual(boundaries(project.documentView().xml), [
    [0, 2, ['5/2'], true], [1, 2, ['2'], false], [2, 2, ['5/2'], true], [3, 2, ['2'], false],
  ]);
});

test('independent barlines are restricted to staff meter edits, with implicit revisions preserving the setting', async () => {
  const editor = await createScoreEditor(piano());
  const { staff: _, ...withoutStaff } = local;
  for (const invalid of [{ ...withoutStaff, scope: 'part' }, { ...withoutStaff, scope: 'score', independentBarlines: false },
    { ...local, independentBarlines: 'yes' }, { ...local, pickup: '1' }]) {
    await assert.rejects(editor.apply(JSON.parse(JSON.stringify([invalid])), 0), { code: 'invalid-edit' });
  }
  const { independentBarlines: _flag, ...ordinary } = local;
  const initial = await editor.apply([ordinary], 0);
  assert.deepEqual(boundaries(initial.document.xml), []);
  const updated = await editor.apply([local, { ...ordinary, groups: [{ beats: 5, beatType: 8 }] }], 1);
  assert.equal(updated.declarationSelection, initial.declarationSelection);
  assert.deepEqual(boundaries(updated.document.xml)[0], [0, 2, ['5/2'], true]);
});

test('the following downbeat overrides a closing declaration at the same beat without stopping the other staff', async () => {
  const mark = (id: string) => `<attributes><time number="2" id="${id}"><beats>3</beats><beat-type>4</beat-type></time></attributes>`;
  const source = piano(mark('open'), mark('close'));
  const editor = await createScoreEditor(source);
  const { document } = await editor.apply([local, { ...local, staff: 1, groups: [{ beats: 5, beatType: 8 }] },
    { ...local, measureIndex: 2, offset: '0', declarationId: 'close' }], 0);
  assert.deepEqual(boundaries(document.xml), [
    [0, 1, ['5/2'], true], [0, 2, ['3'], true],
    [1, 1, ['1', '7/2'], true], [1, 2, ['2'], false],
    [2, 1, ['2'], true], [3, 1, ['1/2', '3'], false],
  ]);
});

test('local bars span a shorter part’s shared padding, including an excerpt that starts after the gap', async () => {
  const source = importScoreDocument(`<score-partwise>
    <part-list><score-part id="P"><part-name>Piano</part-name></score-part><score-part id="Q"><part-name>Flute</part-name></score-part></part-list>
    ${['P', 'Q'].map(part => `<part id="${part}">
      <measure number="1"><attributes><time><beats>${part === 'P' ? 2 : 4}</beats><beat-type>4</beat-type></time><staves>2</staves></attributes></measure>
      <measure number="2"/><measure number="3"/></part>`).join('')}
    </score-partwise>`);
  const editor = await createScoreEditor(source);
  const { document } = await editor.apply([{ ...local, groups: [{ beats: 7, beatType: 8 }] }], 0);
  assert.deepEqual(boundaries(document.xml), [[0, 2, ['7/2'], true], [1, 2, ['3'], true], [2, 2, ['5/2'], false]]);
  const excerpt = measureExcerptXml(document.xml, { first: 1, last: 2, partIds: ['P', 'Q'] });
  assert.deepEqual(boundaries(excerpt), [[0, 2, ['3'], true], [1, 2, ['5/2'], false]]);
});
