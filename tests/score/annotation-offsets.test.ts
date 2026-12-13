import assert from 'node:assert/strict';
import test from 'node:test';
import { isPositionableAnnotation, type AnnotationChange } from '../../src/score/annotation-types.js';
import { parseScoreEdits } from '../../src/score/commands.js';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../src/score/editor.js';
import { exportScoreMidi } from '../../src/score/midi-export.js';
import { exportScoreOwnerXml, projectFromLeaf } from '../../src/score/project.js';
import { parseMusicXml } from '../../src/score/xml.js';

function score(annotations = '', notation = '') {
  return importScoreDocument(`<score-partwise version="4.0" xmlns:x="urn:publisher">
    <part-list><score-part id="P"><part-name>Cello</part-name></score-part></part-list>
    <part id="P"><measure number="1">
      <attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
      ${annotations}
      <note id="n"><pitch><step>G</step><octave>3</octave></pitch><duration>16</duration><type>whole</type>${notation}</note>
    </measure></part></score-partwise>`);
}
const patch = (annotationId: string, change: AnnotationChange) => ({ type: 'update-annotation' as const, annotationId, change });

test('a repeated insertion shares position between visits while separate marks at one beat keep their own offsets', async () => {
  const owner = projectFromLeaf(score()), editor = await createScoreOwnerEditor(owner);
  const sourceId = owner.sources[0]!.id;
  await editor.apply([{ type: 'place-occurrence', sourceId, laneId: owner.occurrences[0]!.id, at: '4' }], 0);
  const partId = inspectScoreDocument(editor.documentView()).parts[0]!.id;
  const add = (measureIndex: number, relativeX: number) => ({
    type: 'insert-annotation', annotation: { kind: 'words', text: 'solo', placement: 'above', relativeX,
      position: { partId, measureIndex, offset: '0', staff: 1, voice: null } },
  } as const);
  await assert.rejects(editor.apply([add(0, 35), add(1, 45)], 1), /different edits/);
  assert.equal(editor.revision, 1);
  await editor.apply([add(0, 35), add(0, 45), add(1, 35), add(1, 45)], 1);
  const marks = inspectScoreDocument(editor.documentView(sourceId)).annotations.filter(mark => mark.kind === 'words');
  assert.deepEqual(marks.map(m => m.relativeX).sort(), [35, 45]);
});

test('offset-only edits affect just the chosen native attributes across a compound direction, note and harmony', async () => {
  const original = score(`
    <direction id="dir" placement="above">
      <direction-type><words id="w" default-x="7" relative-x="+2.50" font-style="italic">dolce<x:style/></words><words id="tail" relative-x="9"> sempre</words></direction-type>
      <direction-type><dynamics id="d" relative-y="6"><mf/><other-dynamics font-weight="bold">subito</other-dynamics></dynamics></direction-type>
      <direction-type><metronome id="t" parentheses="yes"><beat-unit>quarter</beat-unit><beat-unit>eighth</beat-unit></metronome></direction-type>
      <offset sound="yes">4</offset><sound tempo="92" dynamics="65"><offset>2</offset></sound><listening><offset>1</offset></listening>
    </direction>
    <harmony id="h" arrangement="vertical" default-y="10"><root><root-step text="Sol">G</root-step></root><kind text="M">major</kind>
      <function>V</function><kind>dominant</kind><frame><frame-strings>6</frame-strings><frame-frets>4</frame-frets></frame></harmony>
    <figured-bass id="f" relative-x="-3"><figure><figure-number font-size="9">6</figure-number></figure><duration>8</duration></figured-bass>`,
    `<notations><dynamics id="nd" placement="below"><p/><!--keep--></dynamics>
      <dynamics id="nf" placement="above" relative-x="4"><f/></dynamics></notations>
     <lyric id="l" number="2" relative-y="2"><text xml:lang="fr">mon</text><elision> </elision><text>ami</text></lyric>`);
  const editor = await createScoreEditor(original);
  const moved = await editor.apply(parseScoreEdits([
    patch('w', { kind: 'words', relativeY: -3.25 }), patch('d', { kind: 'dynamics', relativeY: null }),
    patch('nd', { kind: 'dynamics', relativeX: 0 }), patch('nf', { kind: 'dynamics', relativeY: 12 }),
    patch('t', { kind: 'tempo', relativeX: 4 }),
    patch('h', { kind: 'harmony', chordIndex: 1, relativeY: 8 }), patch('f', { kind: 'figured-bass', relativeY: -6 }),
    patch('l', { kind: 'lyric', relativeX: 2, relativeY: null }),
  ]), 0);
  const expected = parseMusicXml(original.xml);
  expected.getElementById('w')!.setAttribute('relative-y', '-3.25');
  expected.getElementById('d')!.removeAttribute('relative-y');
  expected.getElementById('nd')!.setAttribute('relative-x', '0');
  expected.getElementById('nf')!.setAttribute('relative-y', '12');
  expected.getElementById('t')!.setAttribute('relative-x', '4');
  expected.getElementById('h')!.setAttribute('relative-y', '8');
  expected.getElementById('f')!.setAttribute('relative-y', '-6');
  expected.getElementById('l')!.setAttribute('relative-x', '2');
  expected.getElementById('l')!.removeAttribute('relative-y');
  assert.ok(parseMusicXml(moved.document.xml).documentElement!.isEqualNode(expected.documentElement!));
  const reopened = importScoreDocument(exportScoreOwnerXml(moved.document)), view = inspectScoreDocument(reopened);
  assert.deepEqual(view.directions, inspectScoreDocument(original).directions);
  assert.deepEqual(view.annotations.filter(a => a.kind === 'dynamics').map(a => [a.owner, a.relativeX, a.relativeY]), [
    [{ kind: 'direction', directionId: 'dir' }, undefined, undefined],
    [{ kind: 'note', noteId: 'n' }, 0, undefined], [{ kind: 'note', noteId: 'n' }, 4, 12],
  ]);
  assert.deepEqual(Object.fromEntries(view.annotations.filter(isPositionableAnnotation)
    .filter(mark => mark.editableFields.includes('relativeX')).map(mark => [mark.id, [mark.relativeX, mark.relativeY]])), {
    w: [2.5, -3.25], d: [undefined, undefined], nd: [0, undefined], nf: [4, 12], t: [4, undefined],
    h: [undefined, 8], f: [-3, -6], l: [2, undefined],
  });
  assert.deepEqual(await exportScoreMidi(reopened), await exportScoreMidi(original));
});

test('group positions belong to the first native run even in a part where that run is hidden', async () => {
  const original = score(`<direction><direction-type><words id="first">con</words><words id="next"> brio</words></direction-type>
    <direction-type><dynamics id="p"><p/></dynamics><dynamics id="other"><f/></dynamics></direction-type></direction>`);
  const editor = await createScoreOwnerEditor(original);
  const place = patch('first', { kind: 'words', relativeX: 4 });
  for (const invalid of [patch('next', { kind: 'words', relativeY: 2 }), patch('other', { kind: 'dynamics', relativeX: null })]) {
    await assert.rejects(editor.apply([place, invalid], 0), { code: 'invalid-edit' });
    assert.deepEqual(editor.snapshot(), original);
  }
  await editor.apply([place, patch('next', { kind: 'words', text: ' forza' })], 0);
  await editor.apply([{ type: 'set-layout', layout: { id: 'desk', name: 'Desk', hiddenWords: [{ annotationId: 'first' }] } }], 1);
  const part = inspectScoreDocument(editor.documentView(undefined, undefined, 'desk'));
  assert.deepEqual(part.annotations.filter(a => a.kind === 'words')
    .map(a => [a.text, a.relativeX, a.editableFields.includes('relativeX')]), [['', 4, true], [' forza', undefined, false]]);
});

test('new point marks preserve their offsets through content edits and per-axis resets', async () => {
  const editor = await createScoreEditor(score());
  const position = { partId: 'P', measureIndex: 0, offset: '1/3', staff: 1 };
  const direction = { position: { ...position, voice: null }, placement: 'above' };
  const inserts = [
    { kind: 'words', text: 'dolce', ...direction }, { kind: 'dynamics', marks: [{ symbol: 'mp' }], ...direction },
    { kind: 'tempo', beat: { value: 'quarter', dots: 0 }, perMinute: '72', ...direction },
    { kind: 'harmony', symbol: 'Cm7', position, placement: 'above' },
    { kind: 'figured-bass', noteId: 'n', figures: [{ number: '6' }] },
  ].map(annotation => ({ type: 'insert-annotation', annotation: { ...annotation, relativeX: 0, relativeY: -1.75 } }));
  const inserted = await editor.apply(parseScoreEdits(inserts), 0);
  const marks = inspectScoreDocument(inserted.document).annotations.filter(isPositionableAnnotation);
  assert.equal(marks.length, inserts.length);
  for (const mark of marks) assert.deepEqual([mark.relativeX, mark.relativeY], [0, -1.75]);
  const updated = await editor.apply(parseScoreEdits(marks.map(mark => patch(mark.id,
    mark.kind === 'harmony' ? { kind: mark.kind, chordIndex: 0, symbol: 'Dm7', relativeX: null } :
    mark.kind === 'words' ? { kind: mark.kind, text: 'meno', relativeX: null } :
    { kind: mark.kind, relativeX: null }))), 1);
  const changed = inspectScoreDocument(updated.document).annotations.filter(isPositionableAnnotation);
  for (const mark of changed) assert.deepEqual([mark.relativeX, mark.relativeY], [undefined, -1.75]);
  assert.deepEqual(changed.filter(a => a.kind === 'harmony').map(a => a.chords[0]!.symbol), ['Dm7']);
  assert.deepEqual(changed.filter(a => a.kind === 'words').map(a => a.text), ['meno']);
});
