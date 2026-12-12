import assert from 'node:assert/strict';
import test from 'node:test';
import { hasBeamFlag } from '../../src/score/beam-flags.js';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreOwnerEditor } from '../../src/score/editor.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { exportScoreOwnerXml, importPortableScore, projectFromLeaf, scoreOwnerStructure } from '../../src/score/project.js';
import type { ScoreBeamChange, ScoreBeamEdit } from '../../src/score/types.js';
import { appendElement, child, childElements, directText, parseMusicXml, serializeMusicXml } from '../../src/score/xml.js';

function phrase(staves = [2, 2, 2, 2]) {
  const note = (id: string, i: number) =>
    `<note id="${id}"><pitch><step>${'CDEF'[i]}</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>16th</type><staff>${staves[i]}</staff></note>`;
  const leaf = importScoreDocument(`<score-partwise version="4.0">
    <part-list><score-part id="P"><part-name>Keys</part-name></score-part></part-list>
    <part id="P"><measure number="1"><attributes><divisions>4</divisions><time><beats>2</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>
      <forward><duration>6</duration></forward>${note('a', 0)}${note('b', 1)}
    </measure><measure number="2">${note('c', 2)}${note('d', 3)}<forward><duration>6</duration></forward></measure></part>
  </score-partwise>`);
  return projectFromLeaf(leaf);
}

const heads = (document: { xml: string }) => inspectScoreDocument(document).notes.filter(note => note.pitch);
const ids = (document: { xml: string }) => heads(document).map(n => n.id);
function marks(document: { xml: string }, level = 1) {
  const xml = parseMusicXml(document.xml);
  return ids(document).map(id => childElements(xml.getElementById(id)!, 'beam')
    .filter(b => Number(b.getAttribute('number') ?? 1) === level).map(directText)[0]);
}
const edit = (noteIds: string[], change: ScoreBeamChange = { kind: 'group' }): ScoreBeamEdit => ({ type: 'set-beaming', noteIds, change });
const connected = ['begin', 'continue', 'continue', 'end'];
const separated = ['begin', 'end', 'begin', 'end'];

test('cross-bar beams share primary and secondary breaks between a project and its compacted staff layout', async () => {
  const project = phrase(), partId = scoreOwnerStructure(project).parts[0]!.id;
  project.layouts = [{ id: 'lower', name: 'Lower', partIds: [partId], partSelections: [{ partId, staves: [{ staff: 2, voices: ['1'] }] }] }];
  const editor = await createScoreOwnerEditor(project), sourceId = project.sources[0]!.id;
  const midi = await exportScoreMidi(project);
  const lower = () => editor.documentView(undefined, undefined, 'lower');
  const full = ids(editor.documentView());
  const grouped = await editor.apply([edit(full.toReversed())], 0);
  assert.deepEqual(new Set(grouped.selection), new Set(full));
  assert.deepEqual(heads(lower()).map(n => [n.measureIndex, n.staff]), [[0, 1], [0, 1], [1, 1], [1, 1]]);
  assert.deepEqual(marks(lower(), 2), connected);

  const visible = ids(lower()), beforeNoteId = visible[2]!;
  const split = await editor.apply([edit(visible, { kind: 'split-secondary', beforeNoteId })], 1, { layoutId: 'lower' });
  assert.deepEqual(split.selection, visible);
  assert.deepEqual(marks(editor.documentView(sourceId)), connected);
  assert.deepEqual(marks(editor.documentView(), 2), separated);
  const reopened = importPortableScore(importScoreDocument(exportScoreOwnerXml(split.document)));
  assert.ok(reopened.version === 3);
  assert.deepEqual(marks(reopened.sources[0]!.document, 2), separated);
  assert.deepEqual(await exportScoreMidi(reopened), midi);

  await editor.apply([edit(full, { kind: 'split-primary', beforeNoteId })], 2);
  assert.deepEqual(marks(lower()), separated);
  await editor.undo(3);
  assert.deepEqual(marks(lower()), connected);
  await editor.redo(4);
  assert.deepEqual(marks(lower()), separated);
  const reset = await editor.apply([edit(visible, { kind: 'auto' })], 5, { layoutId: 'lower' });
  assert.deepEqual(editor.documentView(sourceId).xml, project.sources[0]!.document.xml);
  assert.deepEqual(await exportScoreMidi(reset.document), midi);
});

test('a complete cropped visit edits both appearances while a selection spanning their join stays read-only', async () => {
  const project = phrase([1, 2, 1, 2]);
  Object.assign(project.occurrences[0]!, { sourceStart: '3/2', sourceEnd: '5/2', repeatFrom: '3/2', playLength: '2' });
  const editor = await createScoreOwnerEditor(project), shown = ids(editor.documentView());
  const second = shown.slice(4);
  await assert.rejects(editor.apply([edit([shown[1]!, second[2]!])], 0), { code: 'invalid-edit' });
  assert.equal(editor.canUndo, false);
  const grouped = await editor.apply([edit(second)], 0);
  assert.deepEqual(grouped.selection, second);
  assert.deepEqual(marks(editor.documentView()), [...connected, ...connected]);
  await assert.rejects(editor.apply([edit(shown.slice(0, 4), { kind: 'auto' }), edit(second)], 1), { code: 'invalid-edit' });
  assert.deepEqual(editor.snapshot(), grouped.document);
});

test('project barlines can move between stems but cannot turn a clipped head into an editable stem', async () => {
  const project = phrase(), editor = await createScoreOwnerEditor(project);
  await editor.apply([{ type: 'set-project-meter', at: '0', groups: [{ beats: 7, beatType: 16 }] }], 0);
  assert.deepEqual(heads(editor.documentView()).map(n => n.measureIndex), [0, 1, 1, 1]);
  await editor.apply([edit(ids(editor.documentView()))], 1);
  assert.deepEqual(marks(editor.documentView(project.sources[0]!.id)), connected);
  const cut = phrase();
  cut.timing = { meter: [{ id: 'odd', at: '0', groups: [{ beats: 15, beatType: 32 }] }] };
  const clipped = await createScoreOwnerEditor(cut), visible = ids(clipped.documentView());
  assert.equal(visible.length, 5);
  for (const pair of [visible.slice(0, 2), visible.slice(2, 4)])
    await assert.rejects(clipped.apply([edit(pair)], 0), { code: 'invalid-edit' });
  assert.deepEqual(clipped.snapshot(), cut);
  assert.equal(clipped.canUndo, false);
  const sourceId = cut.sources[0]!.id;
  await clipped.apply([edit(['a', 'b', 'c', 'd'])], 0, { sourceId });
  assert.deepEqual(marks(clipped.documentView()), ['begin', 'continue', 'continue', 'continue', 'end']);
  assert.deepEqual(marks(clipped.documentView(sourceId)), connected);
});

test('a staff layout cannot release a cross-bar beam whose first member is hidden on another staff', async () => {
  const project = phrase([1, 2, 2, 2]), partId = scoreOwnerStructure(project).parts[0]!.id;
  project.layouts = [{ id: 'lower', name: 'Lower', partSelections: [{ partId, staves: [{ staff: 2 }] }] }];
  const editor = await createScoreOwnerEditor(project);
  const original = await editor.apply([edit(ids(editor.documentView()))], 0);
  const lower = editor.documentView(undefined, undefined, 'lower');
  assert.deepEqual(marks(lower), ['begin', 'continue', 'end']);
  await assert.rejects(editor.apply([edit(ids(lower), { kind: 'auto' })], 1, { layoutId: 'lower' }), { code: 'invalid-edit' });
  assert.deepEqual(editor.snapshot(), original.document);
});

test('looping a clipped middle of a beam closes both ends inside each visit', async () => {
  const project = phrase();
  Object.assign(project.occurrences[0]!, { sourceStart: '7/4', sourceEnd: '9/4', repeatFrom: '7/4', playLength: '1' });
  const editor = await createScoreOwnerEditor(project);
  const sourceId = project.sources[0]!.id;
  const grouped = await editor.apply([edit(['a', 'b', 'c', 'd'])], 0, { sourceId });
  const visible = editor.documentView();
  assert.deepEqual(marks(visible), separated);
  assert.deepEqual(marks(visible, 2), separated);
  assert.deepEqual(marks(editor.documentView(sourceId)), connected);
  await assert.rejects(editor.apply([edit(ids(visible).slice(0, 2), { kind: 'auto' })], 1), { code: 'invalid-edit' });
  assert.deepEqual(editor.snapshot(), grouped.document);
});

test('cropped chord heads mirror the visible beam edges while the source retains its fan and extension', async () => {
  const project = phrase(), source = project.sources[0]!.document;
  const xml = parseMusicXml(source.xml);
  for (const [i, id] of ['a', 'b', 'c', 'd'].entries()) {
    const note = xml.getElementById(id)!;
    const primary = appendElement(note, 'beam', connected[i]!);
    appendElement(note, 'beam', connected[i]!).setAttribute('number', '2');
    const other = note.cloneNode(true) as typeof note;
    other.setAttribute('id', id + '-chord');
    other.insertBefore(appendElement(other, 'chord'), other.firstChild);
    child(child(other, 'pitch')!, 'octave')!.textContent = '5';
    note.parentNode!.insertBefore(other, note.nextSibling);
    if (id === 'c') {
      primary.setAttribute('fan', 'accel');
      primary.appendChild(xml.createElementNS('urn:engraving', 'engraving:style'));
    }
  }
  source.xml = serializeMusicXml(xml);
  const visit = project.occurrences[0]!;
  Object.assign(visit, { sourceStart: '7/4', sourceEnd: '9/4' });
  const pair = await createScoreOwnerEditor(project);
  for (const level of [1, 2]) assert.deepEqual(marks(pair.documentView(), level), ['begin', 'begin', 'end', 'end']);
  const ending = parseMusicXml(pair.documentView().xml).getElementsByTagNameNS('urn:engraving', 'style')[0]!.parentElement!;
  assert.equal(ending.hasAttribute('fan'), false);
  visit.sourceStart = '2';
  const single = await createScoreOwnerEditor(project), view = single.documentView();
  assert.deepEqual(marks(view), [undefined, undefined]);
  assert.ok(hasBeamFlag(parseMusicXml(view.xml).getElementById(ids(view)[0]!)!));
  const retained = parseMusicXml(single.documentView(project.sources[0]!.id).xml).getElementById('c')!;
  assert.equal(child(retained, 'beam')!.getAttribute('fan'), 'accel');
  assert.equal(retained.getElementsByTagNameNS('urn:engraving', 'style').length, 1);
});
