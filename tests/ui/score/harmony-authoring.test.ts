import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { scoreWorkspaceHarness } from './support/workspace.js';

test('chord text shares structure, commits once on Enter, cancels, and keeps invalid or IME drafts local', async t => {
  const h = await scoreWorkspaceHarness(t); await h.view.whenIdle();
  await h.clickNote(inspectScoreDocument(h.editor.snapshot()).notes[0]!.id);
  h.control('Add annotation…').click();
  const category = h.view.element.querySelector<HTMLSelectElement>('[name=annotation-type]')!;
  category.value = 'harmony'; category.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  const input = () => h.view.element.querySelector<HTMLInputElement>('[name=annotation-symbol]')!;
  const edit = (value: string) => { input().value = value; input().dispatchEvent(new h.dom.window.Event('input', { bubbles: true })); };
  const key = (key: string, composing = false) => input().dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key, isComposing: composing, bubbles: true, cancelable: true }));
  edit('F#7(b9)/A#');
  assert.equal(h.view.element.querySelector<HTMLSelectElement>('[name=annotation-root]')!.value, 'F');
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=annotation-alter]')!.value, '1');
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=annotation-degree-value]')!.value, '9');
  key('Enter', true); await h.view.whenIdle(); assert.equal(h.calls.length, 0);
  const pending = Promise.withResolvers<void>(); h.setGate(pending.promise);
  key('Enter'); input().dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  pending.resolve(); await h.view.whenIdle(); h.setGate(); assert.equal(h.calls.length, 1); assert.equal(input().disabled, false);
  const mark = inspectScoreDocument(h.editor.snapshot()).annotations.find(value => value.kind === 'harmony')!;
  assert.ok(mark.kind === 'harmony'); assert.equal(mark.chords[0]!.symbol, 'F#7(b9)/A#'); assert.equal(input().value, 'F#7(b9)/A#');
  const before = h.editor.snapshot();
  edit('C7bad'); assert.equal(input().getAttribute('aria-invalid'), 'true');
  assert.match(h.view.element.querySelector('.score-harmony-status')!.textContent!, /Enter a chord/);
  key('Enter'); await h.view.whenIdle(); assert.equal(h.calls.length, 1); assert.deepEqual(h.editor.snapshot(), before);
  h.dom.window.document.documentElement.lang = 'zh-CN'; h.view.translate(); assert.match(h.view.element.querySelector('.score-harmony-status')!.textContent!, /请输入/);
  edit('Cadd9'); key('Escape'); await h.view.whenIdle(); assert.equal(h.calls.length, 1); assert.deepEqual(h.editor.snapshot(), before);
  h.control('Undo').click(); await h.view.whenIdle(); assert.ok(!inspectScoreDocument(h.editor.snapshot()).annotations.some(value => value.id === mark.id));
  h.control('Redo').click(); await h.view.whenIdle(); assert.deepEqual(inspectScoreDocument(h.editor.snapshot()).annotations, inspectScoreDocument(before).annotations);
});

test('advanced double accidental changes remain editable and are reflected in chord text', async t => {
  const h = await scoreWorkspaceHarness(t); await h.view.whenIdle();
  await h.clickNote(inspectScoreDocument(h.editor.snapshot()).notes[0]!.id); h.control('Add annotation…').click();
  const category = h.view.element.querySelector<HTMLSelectElement>('[name=annotation-type]')!; category.value = 'harmony'; category.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  const symbol = h.view.element.querySelector<HTMLInputElement>('[name=annotation-symbol]')!; symbol.value = 'Cm7'; symbol.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
  const alter = h.view.element.querySelector<HTMLInputElement>('[name=annotation-alter]')!; alter.value = '2'; alter.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
  assert.equal(symbol.value, 'C##m7'); assert.equal(symbol.validity.valid, true);
  h.control('Apply annotation').click(); await h.view.whenIdle();
  const mark = inspectScoreDocument(h.editor.snapshot()).annotations.find(value => value.kind === 'harmony')!;
  assert.ok(mark.kind === 'harmony'); assert.equal(mark.chords[0]!.root!.alter, 2); assert.equal(mark.chords[0]!.symbol, 'C##m7');
});

test('moving and rewriting a harmony reads the destination instrument pitch context in one transaction', async t => {
  const score = importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Doubling</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions><transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose></attributes><harmony id="h"><root><root-step>C</root-step></root><kind>major</kind><bass><bass-step>E</bass-step></bass></harmony><note id="n"><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type></note></measure><measure number="2"><attributes><transpose><diatonic>0</diatonic><chromatic>0</chromatic></transpose></attributes><note id="next"><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type></note></measure></part></score-partwise>');
  const h = await scoreWorkspaceHarness(t, score); await h.view.whenIdle(); h.control('Select annotation…').click(); await h.view.whenIdle();
  const view = inspectScoreDocument(h.editor.snapshot()), picker = h.view.element.querySelector<HTMLSelectElement>('[name=annotation-selection]')!;
  picker.value = String([...view.declarations, ...view.annotations, ...view.directions].findIndex(value => value.id === 'h')); picker.dispatchEvent(new h.dom.window.Event('change', { bubbles: true })); await h.view.whenIdle();
  for (const [name, value] of [['annotation-position-measure', '2'], ['annotation-symbol', 'C/E']]) {
    const control = h.view.element.querySelector<HTMLInputElement | HTMLSelectElement>(`[name=${name}]`)!; control.value = value!; control.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
  }
  h.control('Apply annotation').click(); await h.view.whenIdle();
  assert.equal(h.calls.length, 1);
  const mark = inspectScoreDocument(h.editor.snapshot()).annotations.find(a => a.id === 'h')!; assert.ok(mark.kind === 'harmony');
  assert.equal(mark.position.measureIndex, 1); assert.equal(mark.chords[0]!.symbol, 'C/E');
  h.control('Undo').click(); await h.view.whenIdle(); assert.equal(h.editor.snapshot().xml, score.xml);
});

test('retyping the printed chord commits a different parsed meaning and recognizes a canonical no-op', async t => {
  const source = importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Study</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes><harmony id="h"><root><root-step>C</root-step></root><kind text="7">minor</kind></harmony><note id="n"><rest measure="yes"/><duration>4</duration><voice>1</voice></note></measure></part></score-partwise>');
  const h = await scoreWorkspaceHarness(t, source); await h.view.whenIdle(); h.control('Select annotation…').click(); await h.view.whenIdle();
  const view = inspectScoreDocument(h.editor.snapshot()), picker = h.view.element.querySelector<HTMLSelectElement>('[name=annotation-selection]')!;
  picker.value = String([...view.declarations, ...view.annotations, ...view.directions].findIndex(value => value.id === 'h')); picker.dispatchEvent(new h.dom.window.Event('change', { bubbles: true })); await h.view.whenIdle();
  const type = () => { const field = h.view.element.querySelector<HTMLInputElement>('[name=annotation-symbol]')!; field.value = ''; field.dispatchEvent(new h.dom.window.Event('input', { bubbles: true })); field.value = 'C7'; field.dispatchEvent(new h.dom.window.Event('input', { bubbles: true })); return field; };
  const field = type(); assert.equal(h.control('Apply annotation').disabled, false);
  field.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); await h.view.whenIdle();
  assert.equal(h.calls.length, 1); const mark = inspectScoreDocument(h.editor.snapshot()).annotations.find(a => a.id === 'h')!; assert.ok(mark.kind === 'harmony'); assert.equal(mark.chords[0]!.kind, 'dominant');
  type(); assert.equal(h.control('Apply annotation').disabled, true); h.control('Apply annotation').click(); await h.view.whenIdle(); assert.equal(h.calls.length, 1);
});

test('text replaces imported accidental placement once while preserving the native inversion', async t => {
  const source = importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Study</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes><harmony id="h"><root><root-step>F</root-step><root-alter location="left">1</root-alter></root><kind text="7" use-symbols="no">dominant</kind><inversion text="⁶">1</inversion><bass><bass-step>A</bass-step><bass-alter location="left">1</bass-alter></bass></harmony><note id="n"><rest measure="yes"/><duration>4</duration><voice>1</voice></note></measure></part></score-partwise>');
  const h = await scoreWorkspaceHarness(t, source); await h.view.whenIdle(); h.control('Select annotation…').click(); await h.view.whenIdle();
  const view = inspectScoreDocument(h.editor.snapshot()), picker = h.view.element.querySelector<HTMLSelectElement>('[name=annotation-selection]')!;
  picker.value = String([...view.declarations, ...view.annotations, ...view.directions].findIndex(value => value.id === 'h')); picker.dispatchEvent(new h.dom.window.Event('change', { bubbles: true })); await h.view.whenIdle();
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=annotation-symbol]')!.value, '#F7⁶/#A');
  let written = '';
  for (let pass = 0; pass < 3; pass++) {
    const field = h.view.element.querySelector<HTMLInputElement>('[name=annotation-symbol]')!; field.value = 'F#7/A#'; field.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
    assert.equal(h.view.element.querySelector('.score-harmony-status')!.textContent, 'F#7⁶/A#');
    assert.equal(h.control('Apply annotation').disabled, pass > 0);
    field.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); await h.view.whenIdle();
    assert.equal(h.calls.length, 1); assert.equal(h.editor.snapshot().revision, 1);
    if (pass === 0) written = h.editor.snapshot().xml; else assert.equal(h.editor.snapshot().xml, written);
    const mark = inspectScoreDocument(h.editor.snapshot()).annotations.find(a => a.id === 'h')!; assert.ok(mark.kind === 'harmony'); assert.equal(mark.chords[0]!.symbol, 'F#7⁶/A#');
  }
});

test('native harmony drafts preserve untouched spelling and read-only functional roots through save', async t => {
  const doc = importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Study</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes><harmony id="native"><root><root-step text="Do">C</root-step></root><kind text="">major</kind><bass><bass-separator> over </bass-separator><bass-step text="Mi">E</bass-step></bass></harmony><harmony id="functional"><numeral><numeral-root text="V">5</numeral-root></numeral><kind text="">major</kind><inversion text="6">1</inversion></harmony><note id="n"><rest measure="yes"/><duration>4</duration><voice>1</voice></note></measure></part></score-partwise>');
  const h = await scoreWorkspaceHarness(t, doc); await h.view.whenIdle();
  async function selectMark(id: string) {
    h.control('Select annotation…').click(); await h.view.whenIdle();
    const view = inspectScoreDocument(h.editor.snapshot()), picker = h.view.element.querySelector<HTMLSelectElement>('[name=annotation-selection]')!;
    picker.value = String([...view.declarations, ...view.annotations, ...view.directions].findIndex(mark => mark.id === id));
    picker.dispatchEvent(new h.dom.window.Event('change', { bubbles: true })); await h.view.whenIdle();
  }
  const symbol = () => h.view.element.querySelector<HTMLInputElement>('[name=annotation-symbol]')!;
  const status = () => h.view.element.querySelector('.score-harmony-status')!.textContent;
  await selectMark('functional');
  assert.deepEqual([symbol().value, status(), symbol().disabled], ['V6', 'V6', true]);
  await selectMark('native');
  assert.deepEqual([symbol().value, status()], ['Do over Mi', 'Do over Mi']);
  const root = h.view.element.querySelector<HTMLSelectElement>('[name=annotation-root]')!;
  root.value = 'D'; root.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
  assert.equal(symbol().value, 'D over Mi'); assert.equal(status(), symbol().value);
  const draft = symbol().value; h.control('Apply annotation').click(); await h.view.whenIdle();
  const saved = inspectScoreDocument(h.editor.snapshot()).annotations.find(mark => mark.id === 'native')!;
  assert.ok(saved.kind === 'harmony'); assert.equal(saved.chords[0]!.symbol, draft);
  assert.equal(h.calls.length, 1);
});
