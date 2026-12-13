import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { parseMusicXml } from '../../../src/score/xml.js';
import { scoreWorkspaceHarness } from './support/workspace.js';

type Harness = Awaited<ReturnType<typeof scoreWorkspaceHarness>>;

function score(runs = '') {
  return importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Strings</part-name></score-part></part-list>
    <part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes>
    ${runs && `<direction placement="above"><direction-type>${runs}</direction-type></direction>`}
    <note id="beat"><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>
    </measure></part></score-partwise>`);
}

function field(h: Harness, name: string) {
  return h.view.element.querySelector<HTMLInputElement>(`[name="annotation-${name}"]`)!;
}
function change(h: Harness, name: string, value: string) {
  const input = field(h, name);
  const details = input.closest('details');
  if (details && !details.open) details.querySelector('summary')!.click();
  input.value = value;
  input.dispatchEvent(new h.dom.window.Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
}
async function apply(h: Harness) {
  const button = h.control('Apply annotation');
  assert.equal(button.disabled, false);
  button.click(); await h.view.whenIdle();
  return JSON.parse(JSON.stringify(h.calls.at(-1)!.edits[0]));
}

test('inserting a rehearsal mark converts signed staff spaces to MusicXML tenths and supports undo', async t => {
  const initial = score(), h = await scoreWorkspaceHarness(t, initial);
  await h.view.whenIdle(); await h.clickNote('beat');
  h.control('Add annotation…').click();
  change(h, 'relative-x', '3');
  change(h, 'type', 'rehearsal');
  assert.equal(field(h, 'relative-x').value, '');
  assert.equal(field(h, 'relative-y').value, '');
  change(h, 'text', 'Trio');
  change(h, 'relative-x', '-0.07');
  change(h, 'relative-y', '2.125');
  await apply(h);
  const saved = h.editor.snapshot();
  const mark = inspectScoreDocument(saved).annotations.find(annotation => annotation.kind === 'rehearsal')!;
  assert.deepEqual([mark.text, mark.relativeX, mark.relativeY], ['Trio', -0.7, 21.25]);
  await h.clickAnnotation(mark.id);
  assert.equal(field(h, 'relative-x').value, '-0.07');
  assert.equal(field(h, 'relative-y').value, '2.125');
  assert.equal(h.control('Apply annotation').disabled, true);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(h.editor.snapshot().xml, initial.xml);
  h.control('Redo').click(); await h.view.whenIdle();
  assert.equal(h.editor.snapshot().xml, saved.xml);
});

test('editing one axis preserves untouched decimal precision and multiline text, and clearing removes only that axis', async t => {
  const initial = score('<rehearsal id="lead" default-x="15" relative-x="1.30" relative-y="-18.12345678912345678900">A&#10;1</rehearsal>');
  const h = await scoreWorkspaceHarness(t, initial, undefined, { locale: 'zh-CN' });
  const native = () => parseMusicXml(h.editor.snapshot().xml).getElementById('lead')!;
  await h.view.whenIdle(); await h.clickAnnotation('lead');
  assert.equal(field(h, 'relative-x').value, '0.13');
  change(h, 'relative-x', '0.130');
  assert.equal(h.control('Apply annotation').disabled, true);
  change(h, 'relative-x', '1e308');
  h.control('Apply annotation').click(); await h.view.whenIdle();
  assert.equal(h.calls.length, 0, 'overflow in tenths would serialize as a request to clear the offset');
  change(h, 'relative-x', '0');
  assert.deepEqual(await apply(h), { type: 'update-annotation', annotationId: 'lead', change: { kind: 'rehearsal', relativeX: 0 } });
  assert.equal(native().getAttribute('relative-y'), '-18.12345678912345678900');
  assert.equal(native().textContent, 'A\n1');
  await h.clickAnnotation('lead');
  assert.equal(field(h, 'relative-x').value, '0');
  change(h, 'relative-y', '');
  assert.deepEqual(await apply(h), { type: 'update-annotation', annotationId: 'lead', change: { kind: 'rehearsal', relativeY: null } });
  assert.equal(native().hasAttribute('relative-y'), false);
  assert.equal(native().getAttribute('relative-x'), '0');
  assert.equal(native().getAttribute('default-x'), '15');
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(native().getAttribute('relative-y'), '-18.12345678912345678900');
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(h.editor.snapshot().xml, initial.xml);
});

test('only the first rehearsal run offers offset fields, and renaming a run only writes text', async t => {
  const initial = score('<rehearsal id="label" relative-x="1.2000">A</rehearsal><rehearsal id="number" relative-y="25">1</rehearsal>');
  const h = await scoreWorkspaceHarness(t, initial);
  await h.view.whenIdle(); await h.clickAnnotation('number');
  assert.equal(field(h, 'relative-x'), null);
  assert.equal(field(h, 'relative-y'), null);
  change(h, 'text', '2');
  assert.deepEqual(await apply(h), { type: 'update-annotation', annotationId: 'number', change: { kind: 'rehearsal', text: '2' } });
  await h.clickAnnotation('label');
  assert.equal(field(h, 'relative-x').value, '0.12');
  assert.equal(field(h, 'relative-y').value, '');
  change(h, 'text', 'B');
  assert.deepEqual(await apply(h), { type: 'update-annotation', annotationId: 'label', change: { kind: 'rehearsal', text: 'B' } });
  const document = parseMusicXml(h.editor.snapshot().xml);
  assert.equal(document.getElementById('label')!.getAttribute('relative-x'), '1.2000');
  assert.equal(document.getElementById('number')!.getAttribute('relative-y'), '25');
});

test('text offsets reset together without changing the following run, and apply only on submit', async t => {
  const initial = score('<words id="lead" relative-x="0" relative-y="-12.5">con&#10;moto</words><words id="suffix" relative-y="20">!</words>');
  const h = await scoreWorkspaceHarness(t, initial);
  await h.view.whenIdle(); await h.clickAnnotation('suffix');
  assert.equal(field(h, 'relative-y'), null);
  await h.clickAnnotation('lead');
  assert.equal(field(h, 'relative-x').value, '0');
  assert.equal(field(h, 'relative-y').value, '-1.25');
  h.control('Reset offsets').click();
  assert.equal(field(h, 'relative-x').value, '');
  assert.equal(field(h, 'relative-y').value, '');
  assert.equal(h.control('Reset offsets').disabled, true);
  assert.equal(h.calls.length, 0);
  assert.deepEqual(await apply(h), { type: 'update-annotation', annotationId: 'lead', change: { kind: 'words', relativeX: null, relativeY: null } });
  const doc = parseMusicXml(h.editor.snapshot().xml);
  assert.equal(doc.getElementById('lead')!.hasAttribute('relative-x'), false);
  assert.equal(doc.getElementById('lead')!.hasAttribute('relative-y'), false);
  assert.equal(doc.getElementById('lead')!.textContent, 'con\nmoto');
  assert.equal(doc.getElementById('suffix')!.getAttribute('relative-y'), '20');
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(h.editor.snapshot().xml, initial.xml);
});

test('new text, directions, chord symbols and figures save the entered offset and omit the automatic axis', async t => {
  const h = await scoreWorkspaceHarness(t, score());
  await h.view.whenIdle();
  for (const kind of ['words', 'dynamics', 'tempo', 'harmony', 'figured-bass'] as const) {
    await h.clickNote('beat');
    h.control('Add annotation…').click();
    if (kind !== 'words') change(h, 'type', kind);
    if (kind === 'words') change(h, 'text', 'legato');
    if (kind === 'figured-bass') change(h, 'figures', '6');
    assert.equal(h.control('Reset offsets').disabled, true);
    change(h, 'relative-y', '-1.375');
    assert.equal(h.control('Reset offsets').disabled, false);
    await apply(h);
    const mark = inspectScoreDocument(h.editor.snapshot()).annotations.find(entry => entry.kind === kind);
    assert.ok(mark, kind);
    const native = parseMusicXml(h.editor.snapshot().xml).getElementById(mark.id)!;
    assert.equal(native.hasAttribute('relative-x'), false, kind);
    assert.equal(native.getAttribute('relative-y'), '-13.75', kind);
    await h.clickAnnotation(mark.id);
    assert.equal(field(h, 'relative-y').value, '-1.375');
    assert.equal(h.control('Apply annotation').disabled, true);
  }
});

test('offset-only edits retain imported relationships, chord groups and note annotations', async t => {
  const initial = importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Voice</part-name></score-part></part-list>
    <part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes>
    <direction><direction-type><metronome id="metric"><beat-unit>quarter</beat-unit><beat-unit>eighth</beat-unit></metronome></direction-type></direction>
    <direction><direction-type><metronome id="rate"><beat-unit>quarter</beat-unit><per-minute> 120.0 </per-minute></metronome></direction-type></direction>
    <harmony id="chords"><root><root-step>C</root-step></root><kind>major</kind><root><root-step>G</root-step></root><kind>minor</kind></harmony>
    <figured-bass id="figures"><figure><figure-number>6</figure-number></figure></figured-bass>
    <note id="beat"><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type>
      <notations><dynamics id="dynamic"><mf/><other-dynamics>subito&#10;piano</other-dynamics></dynamics></notations>
      <lyric id="verse"><text>vo&#10;ce</text><elision>‿</elision><text>e</text></lyric>
    </note></measure></part></score-partwise>`);
  const h = await scoreWorkspaceHarness(t, initial);
  await h.view.whenIdle();
  for (const [id, kind] of [['metric', 'tempo'], ['rate', 'tempo'], ['chords', 'harmony'], ['figures', 'figured-bass'], ['dynamic', 'dynamics'], ['verse', 'lyric']] as const) {
    await h.clickAnnotation(id);
    if (kind === 'harmony') change(h, 'chord', '1');
    if (id === 'rate') assert.equal(field(h, 'per-minute').value, '120.0');
    assert.equal(h.control('Apply annotation').disabled, true, kind);
    change(h, 'relative-x', '-0.07');
    const changeSet = { kind, ...(kind === 'harmony' && { chordIndex: 1 }), relativeX: -0.7 };
    assert.deepEqual(await apply(h), { type: 'update-annotation', annotationId: id, change: changeSet });
    const native = parseMusicXml(h.editor.snapshot().xml).getElementById(id)!;
    assert.equal(native.getAttribute('relative-x'), '-0.7');
    native.removeAttribute('relative-x');
    assert.equal(native.toString(), parseMusicXml(initial.xml).getElementById(id)!.toString());
  }
});

test('Enter applies a figured bass offset in place and advances from the main entry fields', async t => {
  const initial = importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Bass</part-name></score-part></part-list>
    <part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes>
    <figured-bass id="figures"><figure><figure-number>6</figure-number></figure></figured-bass>
    <note id="first"><pitch><step>D</step><octave>3</octave></pitch><duration>1</duration><type>quarter</type></note>
    <note id="next"><pitch><step>E</step><octave>3</octave></pitch><duration>1</duration><type>quarter</type></note>
    </measure></part></score-partwise>`);
  const h = await scoreWorkspaceHarness(t, initial);
  await h.view.whenIdle(); await h.clickAnnotation('figures');
  change(h, 'figures', '7');
  change(h, 'relative-y', '-1.5');
  field(h, 'relative-y').dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await h.view.whenIdle();
  assert.equal(h.decoration().annotationId, 'figures');
  const [mark] = inspectScoreDocument(h.editor.snapshot()).annotations;
  assert.ok(mark?.kind === 'figured-bass');
  assert.deepEqual([mark.noteId, mark.figures, mark.relativeY], ['first', [{ number: '7' }], -15]);
  field(h, 'duration').dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await h.view.whenIdle();
  assert.deepEqual([...h.view.selection()], ['next']);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(h.editor.snapshot().xml, initial.xml);
});
