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
  input.value = value;
  input.dispatchEvent(new h.dom.window.Event(name === 'type' ? 'change' : 'input', { bubbles: true }));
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
  assert.equal(field(h, 'relative-x'), null);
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
