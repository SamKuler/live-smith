import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { scoreWorkspaceHarness } from './support/workspace.js';

type Workspace = Awaited<ReturnType<typeof scoreWorkspaceHarness>>;
const note = (id: string, prefix = '', tie = '', voice = '1') =>
  `<note id="${id}">${prefix}<pitch><step>${prefix === '<chord/>' ? 'E' : 'C'}</step><octave>3</octave></pitch><duration>2</duration>${tie}<voice>${voice}</voice><type>quarter</type></note>`;
function score(content: string) {
  return importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Bass</part-name></score-part></part-list>
    <part id="P"><measure number="1"><attributes><divisions>2</divisions></attributes>${content}</measure></part></score-partwise>`);
}
function columns(h: Workspace) {
  return inspectScoreDocument(h.editor.snapshot()).annotations.filter(a => a.kind === 'figured-bass');
}
function field(h: Workspace, name: string) {
  return h.view.element.querySelector<HTMLInputElement>(`[name="annotation-${name}"]`)!;
}
function change(h: Workspace, name: string, value: string) {
  const input = field(h, name);
  input.value = value;
  input.dispatchEvent(new h.dom.window.Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
}
async function enter(h: Workspace, isComposing = false) {
  field(h, 'figures').dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { bubbles: true, key: 'Enter', isComposing }));
  await h.view.whenIdle();
}

test('palette entry from a chord tone follows regular attacks in its voice and loads existing figures', async t => {
  const initial = score(note('bass', '', '<tie type="start"/>') + note('upper', '<chord/>')
    + note('held', '', '<tie type="stop"/>') + '<note><rest/><duration>2</duration><voice>1</voice></note>'
    + note('cue', '<cue/>') + '<note><grace/><pitch><step>D</step><octave>3</octave></pitch><voice>1</voice></note>'
    + '<figured-bass id="existing"><figure><figure-number>7</figure-number></figure></figured-bass>' + note('next')
    + '<backup><duration>8</duration></backup>' + note('other', '', '', '2'));
  const h = await scoreWorkspaceHarness(t, initial);
  await h.view.whenIdle();
  h.control('Sidebar').click();
  const search = h.view.element.querySelector<HTMLInputElement>('[name="score-symbol-search"]')!;
  search.value = 'figured bass';
  search.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
  h.view.element.querySelector<HTMLButtonElement>('[data-symbol-id="figured-bass"]')!.click();
  await h.clickNote('upper');
  assert.equal(h.dom.window.document.activeElement, field(h, 'figures'));
  change(h, 'figures', '#6 4');
  await enter(h, true);
  assert.equal(h.calls.length, 0);
  h.pushBeforeReply();
  await enter(h);
  const first = columns(h).find(column => column.noteId === 'bass')!;
  assert.deepEqual(first.figures, [{ prefix: 'sharp', number: '6' }, { number: '4' }]);
  assert.equal(h.decoration().annotationId, 'existing');
  assert.equal(h.dom.window.document.activeElement, field(h, 'figures'));
  assert.equal(field(h, 'figures').value, '7');
  change(h, 'figures', '6_');
  await enter(h);
  assert.equal(columns(h).length, 2);
  assert.deepEqual(columns(h).find(column => column.id === 'existing')!.figures, [{ number: '6', extend: 'start' }]);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(columns(h).find(column => column.id === 'existing')!.figures[0]!.number, '7');
});

test('timed columns on one note remain independently editable and removable', async t => {
  const h = await scoreWorkspaceHarness(t, score(note('bass') + note('next')));
  await h.view.whenIdle(); await h.clickNote('bass');
  h.control('Add annotation…').click();
  change(h, 'type', 'figured-bass');
  change(h, 'figures', '4');
  assert.equal(h.control('Add figures on this note').disabled, true);
  change(h, 'duration', '1/2');
  change(h, 'placement', 'above');
  field(h, 'parentheses').click();
  h.control('Add figures on this note').click(); await h.view.whenIdle();
  assert.equal(field(h, 'figures').value, '');
  assert.equal(field(h, 'placement').value, 'above');
  assert.equal(h.dom.window.document.activeElement, field(h, 'figures'));
  change(h, 'figures', '3');
  h.control('Apply annotation').click(); await h.view.whenIdle();
  const [first, second] = columns(h);
  assert.deepEqual(columns(h).map(column => [column.noteId, column.at, column.figures[0]?.number]), [['bass', '0', '4'], ['bass', '1/2', '3']]);
  assert.deepEqual([first!.duration, first!.placement, first!.parentheses], ['1/2', 'above', true]);
  await h.clickAnnotation(second!.id);
  change(h, 'duration', '0.5');
  field(h, 'visible').click();
  h.control('Apply annotation').click(); await h.view.whenIdle();
  assert.deepEqual([columns(h)[1]!.duration, columns(h)[1]!.visible], ['1/2', false]);
  assert.equal(h.control('Add figures on this note').disabled, true);
  change(h, 'duration', '');
  h.control('Apply annotation').click(); await h.view.whenIdle();
  assert.equal(columns(h)[1]!.duration, undefined);
  assert.equal(columns(h)[1]!.visible, false);
  h.control('Delete annotation').click(); await h.view.whenIdle();
  assert.deepEqual(columns(h), [first]);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(columns(h)[1]!.id, second!.id);
});

test('invalid figures keep the current note and cancellation retires a pending continuation', async t => {
  const h = await scoreWorkspaceHarness(t, score(note('a') + note('b')));
  await h.view.whenIdle(); await h.clickNote('a');
  h.control('Add annotation…').click(); change(h, 'type', 'figured-bass');
  change(h, 'figures', 'invalid');
  await enter(h);
  assert.equal(h.calls.length, 0);
  assert.equal(field(h, 'figures').value, 'invalid');
  change(h, 'figures', '6');
  const gate = Promise.withResolvers<void>();
  h.setGate(gate.promise);
  const pending = enter(h);
  h.control('Cancel annotation').click();
  gate.resolve(); await pending;
  assert.equal(columns(h)[0]!.noteId, 'a');
  assert.equal(field(h, 'figures'), null);
});

test('the picker reopens hidden figures and a late reply leaves external keyboard focus alone', async t => {
  const initial = score('<figured-bass id="hidden" print-object="no"><figure><figure-number font-style="italic">6</figure-number></figure></figured-bass>'
    + note('a') + note('b'));
  const h = await scoreWorkspaceHarness(t, initial, undefined, { locale: 'zh-CN' });
  await h.view.whenIdle(); h.control('Select annotation…').click();
  const picker = h.view.element.querySelector<HTMLSelectElement>('[name="annotation-selection"]')!;
  picker.value = [...picker.options].find(option => option.textContent?.includes('数字低音') && option.textContent.includes('6'))!.value;
  picker.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  assert.equal(h.control('Apply annotation').disabled, true);
  field(h, 'visible').click();
  const gate = Promise.withResolvers<void>();
  h.setGate(gate.promise);
  const pending = enter(h);
  const outside = h.dom.window.document.createElement('input');
  h.dom.window.document.body.append(outside); outside.focus();
  gate.resolve(); await pending;
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls[0]!.edits)), [
    { type: 'update-annotation', annotationId: 'hidden', change: { kind: 'figured-bass', visible: true } },
  ]);
  assert.equal(h.dom.window.document.activeElement, outside);
  assert.deepEqual([...h.view.selection()], ['b']);
});
