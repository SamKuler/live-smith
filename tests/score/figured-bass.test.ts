import assert from 'node:assert/strict';
import test from 'node:test';
import { parseScoreEdits } from '../../src/score/commands.js';
import { importScoreDocument, inspectScoreDocument } from '../../src/score/document.js';
import { createScoreEditor } from '../../src/score/editor.js';
import { indexMusicXml } from '../../src/score/index.js';
import { figuredBassLines } from '../../src/score/figured-bass.js';
import { bookmarkTarget } from '../../src/score/xml-bookmarks.js';
import { child, childElements, parseMusicXml } from '../../src/score/xml.js';

const source = (body: string) => importScoreDocument(`<score-partwise version="4.0">
  <part-list><score-part id="P"><part-name>Continuo</part-name></score-part></part-list>
  <part id="P"><measure number="1"><attributes><divisions>2</divisions><staves>2</staves></attributes>
    ${body}</measure><measure number="2"><note id="last"><rest/><duration>2</duration></note></measure></part>
  </score-partwise>`);
const bass = '<note id="bass"><pitch><step>G</step><octave>2</octave></pitch><duration>4</duration><voice>2</voice><staff>2</staff></note>';
const chord = '<note id="chord"><chord/><pitch><step>D</step><octave>3</octave></pitch><duration>4</duration><voice>2</voice><staff>2</staff></note>';
const grace = '<note id="grace"><grace/><pitch><step>B</step><octave>2</octave></pitch><voice>2</voice><staff>2</staff></note>';
const columns = (doc: ReturnType<typeof source>) => inspectScoreDocument(doc).annotations.filter(a => a.kind === 'figured-bass');
const apply = (editor: Awaited<ReturnType<typeof createScoreEditor>>, ...edits: unknown[]) =>
  editor.apply(parseScoreEdits(edits), editor.snapshot().revision);
const insert = (noteId: string, duration?: string) =>
  ({ type: 'insert-annotation', annotation: { kind: 'figured-bass', noteId, figures: [{ number: '6' }], ...(duration && { duration }) } });
const change = (annotationId: string, fields: object) =>
  ({ type: 'update-annotation', annotationId, change: { kind: 'figured-bass', ...fields } });

test('figures follow XML attacks across staff rewinds, grace notes and divisions changes', async () => {
  const original = source(`<note><rest/><duration>4</duration><voice>1</voice></note><backup><duration>4</duration></backup>
    <figured-bass placement="above" parentheses="yes"><figure><prefix>natural</prefix><figure-number>6</figure-number>
      <suffix>slash</suffix><extend/></figure><figure><prefix>flat</prefix></figure><duration> 1 </duration></figured-bass>
    ${grace}<attributes><divisions>4</divisions></attributes>
    <figured-bass print-object="no"><figure><extend type="continue"/></figure><duration>1</duration></figured-bass>
    <figured-bass><figure><figure-number>5</figure-number><extend type="stop"/></figure></figured-bass>${bass}${chord}`);
  const marks = columns(original);
  assert.deepEqual(marks.map(m => [m.noteId, m.position.staff, m.position.voice, m.at, m.duration]), [
    ['bass', 2, '2', '0', '1/2'], ['bass', 2, '2', '1/2', '1/4'], ['bass', 2, '2', '3/4', undefined],
  ]);
  assert.deepEqual(marks[0]!.figures, [{ prefix: 'natural', number: '6', suffix: 'slash', extend: true }, { prefix: 'flat' }]);
  assert.equal(marks[0]!.parentheses, true);
  assert.equal(marks[0]!.placement, 'above');
  assert.equal(marks[1]!.visible, false);
  assert.deepEqual(columns(importScoreDocument(original.xml)), marks);
  const editor = await createScoreEditor(original);
  await apply(editor, change(marks[0]!.id, { duration: '1/3' }));
  assert.deepEqual(columns(editor.snapshot()).map(m => m.at), ['0', '1/3', '7/12']);
  assert.deepEqual(inspectScoreDocument(editor.snapshot()).notes, inspectScoreDocument(original).notes);
});

test('editing native figure rows retains engraving styles, editorial content and the original note', async () => {
  const original = source(`<figured-bass id="fb" default-x="5"><figure><figure-number color="#112233">4</figure-number>
    <extend type="start" color="#AABBCC"/><footnote>row</footnote></figure><duration>2</duration><footnote>column</footnote></figured-bass>${bass}`);
  const editor = await createScoreEditor(original);
  const figures = [{ prefix: 'sharp', number: '6', suffix: 'plus', extend: true }, { number: '4' }];
  const edited = await apply(editor, change('fb', { figures, visible: false, parentheses: true, placement: 'above' }));
  const element = parseMusicXml(edited.document.xml).getElementById('fb')!;
  assert.deepEqual(childElements(element).map(e => e.localName), ['figure', 'figure', 'duration', 'footnote']);
  const row = child(element, 'figure')!;
  assert.deepEqual(childElements(row).map(e => e.localName), ['prefix', 'figure-number', 'suffix', 'extend', 'footnote']);
  assert.equal(child(row, 'figure-number')!.getAttribute('color'), '#112233');
  assert.equal(child(row, 'extend')!.getAttribute('color'), '#AABBCC');
  assert.equal(child(row, 'footnote')!.textContent, 'row');
  assert.equal(element.getAttribute('default-x'), '5');
  assert.deepEqual(columns(importScoreDocument(edited.document.xml))[0]!.figures, figures);
  await apply(editor, change('fb', { figures: [{ number: '7' }], duration: null }));
  assert.deepEqual(columns(editor.snapshot())[0]!.figures, [{ number: '7' }]);
  assert.equal(columns(editor.snapshot())[0]!.duration, undefined);
  assert.equal((await editor.undo(editor.snapshot().revision)).xml, edited.document.xml);
  assert.equal((await editor.undo(editor.snapshot().revision)).xml, original.xml);
});

test('a chord owns one ordered run of figures with exact lengths and atomic rejection of overlaps', async () => {
  const original = source(grace + bass + chord);
  const editor = await createScoreEditor(original);
  const first = (await apply(editor, insert('chord', '2/3'))).annotationSelection!;
  const second = (await apply(editor, insert('bass'))).annotationSelection!;
  const saved = editor.snapshot();
  assert.deepEqual(columns(saved).map(m => [m.noteId, m.id, m.at]), [['bass', first, '0'], ['bass', second, '2/3']]);
  assert.deepEqual(inspectScoreDocument(saved).notes, inspectScoreDocument(original).notes);
  for (const edit of [insert('grace'), insert('chord'), change(first, { duration: null }), change(second, { duration: '0' }),
    change(first, { duration: '2' }), change(second, { duration: '3/2' })]) {
    await assert.rejects(async () => apply(editor, change(first, { visible: false }), edit), { code: 'invalid-edit' });
    assert.deepEqual(editor.snapshot(), saved);
  }
  await apply(editor, { type: 'delete-annotation', annotationId: first });
  assert.deepEqual(columns(editor.snapshot()).map(m => [m.id, m.at]), [[second, '0']]);
  assert.equal((await editor.undo(editor.snapshot().revision)).xml, saved.xml);
});

test('note and row bookmarks retain their XML targets when columns and accidentals are inserted', async () => {
  const original = source('<bookmark id="row" element="prefix"/><figured-bass id="fb"><figure><figure-number>6</figure-number></figure>'
    + '<figure><prefix>flat</prefix></figure><duration>2</duration></figured-bass><bookmark id="p" element="pitch"/>' + bass);
  const editor = await createScoreEditor(original);
  await apply(editor, insert('bass'), change('fb', { figures: [{ prefix: 'sharp', number: '6' }, { prefix: 'flat' }] }));
  const xml = parseMusicXml(editor.snapshot().xml);
  assert.equal(bookmarkTarget(xml.getElementById('p')!)?.parentElement?.getAttribute('id'), 'bass');
  assert.equal(bookmarkTarget(xml.getElementById('row')!)?.textContent, 'flat');
  const current = editor.snapshot();
  for (const edit of [change('fb', { figures: [{ number: '5' }] }), { type: 'delete-annotation', annotationId: 'fb' }]) {
    await assert.rejects(async () => apply(editor, edit), { code: 'unsupported-musicxml' });
    assert.deepEqual(editor.snapshot(), current);
  }
});

test('a change inside a tied sustain respects another column attached to its continuation', async () => {
  const left = bass.replace('<voice>', '<tie type="start"/><voice>');
  const right = bass.replace('id="bass"', 'id="held"').replace('<voice>', '<tie type="stop"/><voice>');
  const editor = await createScoreEditor(source(left + right));
  const id = (await apply(editor, insert('bass', '3'))).annotationSelection!;
  await assert.rejects(async () => apply(editor, insert('held')), {code:'invalid-edit'});
  await apply(editor, change(id, { duration: '2' }), insert('held'));
  assert.deepEqual(columns(editor.snapshot()).map(m => [m.noteId, m.at]), [['bass', '0'], ['held', '2']]);
  await assert.rejects(async () => apply(editor, change(id, { duration: '3' })), {code:'invalid-edit'});
});

test('extension links use musical order when a MusicXML backup reverses attacks', () => {
  const start = '<figured-bass id="start"><figure><figure-number>6</figure-number><extend type="start"/></figure></figured-bass>';
  const stop = '<figured-bass id="stop"><figure><extend type="stop"/></figure></figured-bass>';
  const next = bass.replace('id="bass"', 'id="lastBass"');
  for (const body of [start + bass + stop + next,
    '<forward><duration>4</duration></forward>' + stop + next + '<backup><duration>8</duration></backup>' + start + bass]) {
    const index = indexMusicXml(parseMusicXml(source(body).xml));
    assert.deepEqual(Array.from(figuredBassLines(index.measures), line => line.map(point => point.note.getAttribute('id'))),
      [['bass', 'lastBass']]);
  }
});
