import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { scoreWorkspaceHarness } from './support/workspace.js';

type Harness = Awaited<ReturnType<typeof scoreWorkspaceHarness>>;
const split = 'Split across two staves', merge = 'Merge onto one staff';

function score(staves = 2) {
  const note = (id: string, step: string, octave: number, chord = false) =>
    `<note id="${id}">${chord ? '<chord/>' : ''}<pitch><step>${step}</step><octave>${octave}</octave></pitch>
      <duration>1</duration><voice>1</voice><type>quarter</type><staff>1</staff></note>`;
  const attributes = '<divisions>1</divisions><time><beats>2</beats><beat-type>4</beat-type></time>';
  return importScoreDocument(`<score-partwise><part-list>
    <score-part id="P"><part-name>Keys</part-name></score-part>
    <score-part id="F"><part-name>Flute</part-name></score-part></part-list>
    <part id="P"><measure number="1"><attributes>${attributes}<staves>${staves}</staves>
      <clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>
      ${note('low', 'B', 3)}${note('middle', 'C', 4, true)}${note('high', 'E', 4, true)}${note('next', 'C', 4)}
      <backup><duration>2</duration></backup>
      <note id="rest"><rest measure="yes"/><duration>2</duration><voice>1</voice><staff>2</staff></note>
    </measure></part>
    <part id="F"><measure number="1"><attributes>${attributes}</attributes>
      ${note('flute', 'G', 5)}${note('other', 'A', 5)}
    </measure></part></score-partwise>`);
}

function field(h: Harness, name: string) {
  return h.view.element.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
}

function change(h: Harness, name: string, value: string) {
  const input = field(h, name);
  input.value = value;
  input.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
}

function runCommand(h: Harness, query: string) {
  h.view.element.querySelector<HTMLButtonElement>('[data-score-command=findCommands]')!.click();
  const search = h.view.element.querySelector<HTMLInputElement>('[role=combobox][type=search]')!;
  search.value = query;
  search.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
  search.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
}

function targets(h: Harness) {
  return Object.fromEntries(inspectScoreDocument(h.snapshot().document).notes
    .filter(note => note.partId === 'P' && note.pitch).map(note => [note.id, [note.staff, note.voice]]));
}

test('staff edits split a chord from one head at middle C and merge the resulting selection with undo', async t => {
  const initial = score(), h = await scoreWorkspaceHarness(t, initial);
  await h.view.whenIdle();
  await h.clickNote('middle'); await h.clickNote('rest', { ctrlKey: true });
  assert.equal(h.control(merge + '…').disabled, true);
  const menu = h.view.element.querySelector<HTMLElement>('[role=menu][aria-label=Edit]')!;
  (menu.previousElementSibling as HTMLButtonElement).click();
  menu.querySelector<HTMLElement>(`[data-label="${split}…"]`)!.closest('button')!.click();
  const pitch = field(h, 'split-staves-pitch');
  assert.equal(h.dom.window.document.activeElement, pitch);
  assert.equal(pitch.value, '60');
  assert.match(pitch.form!.textContent!, /\bC4\b/u);
  h.control(split).click(); await h.view.whenIdle();
  const edit = h.calls[0]!.edits[0]!;
  assert.equal(edit.type, 'split-staves');
  assert.deepEqual([...edit.noteIds], ['middle']);
  assert.deepEqual(targets(h), { low: [2, '1'], middle: [1, '1'], high: [1, '1'], next: [1, '1'] });
  assert.equal(pitch.isConnected, false);
  const divided = h.snapshot().document.xml;

  runCommand(h, 'merge staves');
  assert.equal(h.dom.window.document.activeElement, field(h, 'merge-staves-staff'));
  change(h, 'merge-staves-staff', '2');
  change(h, 'merge-staves-voice', ' left ');
  h.control(merge).click(); await h.view.whenIdle();
  assert.deepEqual(targets(h), { low: [2, 'left'], middle: [2, 'left'], high: [2, 'left'], next: [1, '1'] });
  assert.equal(h.control(merge + '…').disabled, true);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(h.snapshot().document.xml, divided);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(h.snapshot().document.xml, initial.xml);
  h.control('Redo').click(); await h.view.whenIdle();
  assert.equal(h.snapshot().document.xml, divided);
});

test('localized command search opens a split with ordered staves, a live pitch name and independent voice labels', async t => {
  const h = await scoreWorkspaceHarness(t, score(3), undefined, { locale: 'zh-CN' });
  await h.view.whenIdle(); await h.clickNote('high');
  runCommand(h, '分到两个谱表');
  const pitch = field(h, 'split-staves-pitch'), apply = h.control(split);
  assert.equal(h.dom.window.document.activeElement, pitch);
  for (const value of ['', '0', '60.5', '128']) {
    change(h, pitch.name, value);
    assert.equal(apply.disabled, true);
  }
  change(h, pitch.name, '64');
  assert.match(pitch.form!.textContent!, /\bE4\b/u);
  change(h, 'split-staves-upper-staff', '2');
  assert.equal(apply.disabled, true);
  change(h, 'split-staves-lower-staff', '4');
  assert.equal(apply.disabled, true);
  change(h, 'split-staves-lower-staff', '3');
  change(h, 'split-staves-upper-voice', '  ');
  assert.equal(apply.disabled, true);
  change(h, 'split-staves-upper-voice', ' treble ');
  change(h, 'split-staves-lower-voice', 'bass');
  assert.equal(apply.disabled, false);
  const gate = Promise.withResolvers<void>();
  h.setGate(gate.promise);
  try {
    apply.click();
    assert.equal(pitch.disabled, true);
    apply.click();
  } finally { gate.resolve(); }
  await h.view.whenIdle();
  assert.equal(h.calls.length, 1);
  assert.deepEqual(targets(h), { low: [3, 'bass'], middle: [3, 'bass'], high: [2, 'treble'], next: [1, '1'] });
});

test('a single C4 on the upper staff needs a different destination before splitting', async t => {
  const h = await scoreWorkspaceHarness(t, score());
  await h.view.whenIdle(); await h.clickNote('next');
  h.control(split + '…').click();
  const apply = h.control(split), status = apply.form!.querySelector<HTMLOutputElement>('output[aria-live]')!;
  assert.equal(apply.disabled, true);
  assert.ok(!status.hidden && status.value);
  change(h, 'split-staves-lower-voice', 'bass');
  assert.equal(apply.disabled, true);
  change(h, 'split-staves-upper-voice', 'melody');
  assert.equal(apply.disabled, false);
  assert.equal(status.hidden, true);
  change(h, 'split-staves-upper-voice', ' 1 ');
  assert.equal(apply.disabled, true);
  apply.click(); await h.view.whenIdle();
  assert.equal(h.calls.length, 0);
  assert.equal(h.snapshot().canUndo, false);
  change(h, 'split-staves-pitch', '61');
  apply.click(); await h.view.whenIdle();
  assert.deepEqual(targets(h).next, [2, 'bass']);
  assert.equal(h.snapshot().document.revision, 1);
});

test('separating one cross-staff chord still changes the notation when both heads are already on their target rows', async t => {
  const initial = importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Keys</part-name></score-part></part-list>
    <part id="P"><measure number="1"><attributes><divisions>1</divisions><time><beats>1</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>
    <note id="top"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><staff>1</staff></note>
    <note id="bottom"><chord/><pitch><step>B</step><octave>3</octave></pitch><duration>1</duration><voice>1</voice><staff>2</staff></note>
    </measure></part></score-partwise>`);
  const h = await scoreWorkspaceHarness(t, initial);
  await h.view.whenIdle(); await h.clickNote('bottom');
  h.control(split + '…').click();
  assert.equal(h.control(split).disabled, false);
  h.control(split).click(); await h.view.whenIdle();
  const notes = inspectScoreDocument(h.snapshot().document).notes.filter(note => note.pitch);
  assert.deepEqual(notes.map(note => [note.staff, note.chord]).sort(), [[1, false], [2, false]]);
  h.control(split + '…').click();
  assert.equal(h.control(split).disabled, true);
});

test('repeating a voice split recognizes the existing pitch ranks and accepts a changed voice', async t => {
  const h = await scoreWorkspaceHarness(t, score());
  await h.view.whenIdle(); await h.clickNote('middle');
  h.control('Split into voices…').click();
  h.control('Split into voices').click(); await h.view.whenIdle();
  assert.deepEqual(targets(h), { low: [1, '3'], middle: [1, '2'], high: [1, '1'], next: [1, '1'] });
  h.control('Split into voices…').click();
  const apply = h.control('Split into voices'), status = apply.form!.querySelector<HTMLOutputElement>('output[aria-live]')!;
  assert.equal(apply.disabled, true);
  assert.ok(!status.hidden && status.value);
  apply.click(); await h.view.whenIdle();
  assert.equal(h.calls.length, 1);
  change(h, 'split-voices-2', 'inner');
  assert.equal(apply.disabled, false);
  assert.equal(status.hidden, true);
  apply.click(); await h.view.whenIdle();
  assert.deepEqual(targets(h).middle, [1, 'inner']);
  assert.equal(h.snapshot().document.revision, 2);
});

test('a rest, a single staff, mixed parts and a filtered layout do not admit staff distribution', async t => {
  const h = await scoreWorkspaceHarness(t, { ...score(), layouts: [
    { id: 'desk', name: 'Desk', partSelections: [{ partId: 'P', staves: [{ staff: 1 }, { staff: 2 }] }] },
  ] });
  await h.view.whenIdle();
  const disabled = () => {
    for (const label of [split, merge]) assert.equal(h.control(label + '…').disabled, true);
  };
  await h.clickNote('rest'); disabled();
  await h.clickNote('flute'); disabled();
  await h.clickNote('middle', { ctrlKey: true }); disabled();
  await h.clickNote('low'); h.control(split + '…').click();
  const stale = h.control(split);
  await h.clickNote('next'); stale.click();
  assert.equal(stale.isConnected, false);
  h.view.element.querySelector<HTMLButtonElement>('[data-layout-id=desk]')!.click();
  await h.view.whenIdle(); await h.clickNote('middle');
  assert.equal(h.view.layoutId, 'desk');
  disabled();
  assert.equal(h.calls.length, 0);
});
