import assert from 'node:assert/strict';
import test from 'node:test';
import { importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { scoreWorkspaceHarness } from './support/workspace.js';

function score(staves = 3) {
  const note = (id: string, step: string, staff: number, chord = false) =>
    `<note id="${id}">${chord ? '<chord/>' : ''}<pitch><step>${step}</step><octave>4</octave></pitch><duration>1</duration><voice>${staff}</voice><type>quarter</type><staff>${staff}</staff></note>`;
  return importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Keys</part-name></score-part></part-list><part id="P">
    <measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>${staves}</staves><clef><sign>G</sign><line>2</line></clef></attributes>
    ${note('upper', 'C', 1)}<forward><duration>3</duration></forward></measure>
    <measure number="2">${note('upper-second', 'D', 1)}<forward><duration>3</duration></forward>
    ${staves > 1 ? `<backup><duration>4</duration></backup><forward><duration>2</duration></forward>${note('middle', 'F', 2)}${note('middle-chord', 'A', 2, true)}<forward><duration>1</duration></forward>` : ''}
    ${staves > 2 ? `<backup><duration>4</duration></backup>${note('lower', 'G', 3)}<forward><duration>3</duration></forward>` : ''}</measure>
    </part></score-partwise>`);
}

type Harness = Awaited<ReturnType<typeof scoreWorkspaceHarness>>;
function field(h: Harness, name: string) {
  return h.view.element.querySelector<HTMLSelectElement>(`select[name="${name}"]`)!;
}
function set(h: Harness, name: string, value: string) {
  const select = field(h, name);
  select.value = value;
  select.dispatchEvent(new h.dom.window.Event('change', {bubbles:true}));
}
function key(h: Harness, element: Element, key: string, isComposing = false) {
  element.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', {key, isComposing, bubbles:true, cancelable:true}));
}
function apply(h: Harness, action: 'add-staff' | 'delete-staff') {
  return h.view.element.querySelector<HTMLButtonElement>(`[data-score-action="${action}"]`)!;
}
const heads = (h: Harness) => inspectScoreDocument(h.editor.snapshot()).notes.filter(note => note.kind !== 'rest');

test('staff addition uses the selected bar and beat, keeps its selected note, and restores positions through undo and redo', async t => {
  const h = await scoreWorkspaceHarness(t, score());
  await h.view.whenIdle();
  await h.clickNote('middle');
  await h.clickNote('middle-chord', {ctrlKey:true});
  h.pushBeforeReply();
  h.control('Add staff…').click();
  assert.equal(field(h, 'add-staff-staff').value, '2');
  set(h, 'add-staff-side', 'above');
  set(h, 'add-staff-clef', 'bass');
  set(h, 'add-staff-octave', '-1');
  assert.equal(h.dom.window.document.activeElement, field(h, 'add-staff-staff'));
  apply(h, 'add-staff').click(); await h.view.whenIdle();
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls[0]!.edits)), [{type:'add-staff',partId:'P',referenceStaff:2,side:'above',clef:{clef:'bass',octaveChange:-1}}]);
  assert.deepEqual([...h.view.selection()], ['middle','middle-chord']);
  assert.equal(heads(h).find(note => note.id === 'middle')?.staff, 3);
  const revealed = h.reveals.at(-1);
  assert.deepEqual({...revealed, voice:undefined}, {partId:'P',measureIndex:1,offset:'2',staff:2,voice:undefined});
  assert.ok(h.dom.window.document.activeElement?.matches('[data-canvas]'));
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(heads(h).find(note => note.id === 'middle')?.staff, 2);
  h.control('Redo').click(); await h.view.whenIdle();
  h.control('Note input').click();
  assert.equal(h.interactions().entry?.current()?.cursor?.staff, 2);
  assert.equal(h.interactions().entry?.current()?.cursor?.offset, '2');
  assert.equal(h.editor.snapshot().revision, 3);
});

test('staff deletion requires an explicit row for a mixed selection and conditionally discloses linked Clip changes', async t => {
  let linked = true;
  const h = await scoreWorkspaceHarness(t, score(), undefined, {liveLinked: () => linked});
  await h.view.whenIdle();
  await h.clickNote('upper-second'); await h.clickNote('middle', {ctrlKey:true});
  h.control('Delete staff…').click();
  assert.equal(field(h, 'delete-staff-staff').value, '');
  assert.equal(apply(h, 'delete-staff').disabled, true);
  set(h, 'delete-staff-staff', '2');
  const summary = () => [...apply(h, 'delete-staff').parentElement!.querySelectorAll('output:not([hidden])')].map(node => node.textContent);
  assert.match(summary()[0]!, /staff 2.*2 notes/u);
  assert.equal(summary().length, 2);
  linked = false;
  h.view.update(h.snapshot());
  assert.equal(summary().length, 1);
  h.dom.window.document.documentElement.lang = 'zh-CN'; h.view.translate();
  assert.match(summary()[0]!, /第 2 条谱表.*2 个音符/u);
  assert.equal(field(h, 'delete-staff-staff').value, '2');
  apply(h, 'delete-staff').click(); await h.view.whenIdle();
  assert.deepEqual([...h.view.selection()], ['upper-second']);
  assert.deepEqual(heads(h).map(note => [note.id, note.staff, note.at]), [['upper',1,'0'], ['upper-second',1,'4'], ['lower',2,'4']]);
  assert.equal(h.reveals.at(-1)?.measureIndex, 1);
});

test('staff deletion of the active last row moves the caret to the preceding staff at the same beat', async t => {
  const h = await scoreWorkspaceHarness(t, score());
  await h.view.whenIdle();
  await h.clickNote('lower');
  h.control('Delete staff…').click();
  assert.equal(field(h, 'delete-staff-staff').value, '3');
  apply(h, 'delete-staff').click(); await h.view.whenIdle();
  assert.deepEqual([...h.view.selection()], []);
  assert.deepEqual({...h.reveals.at(-1), voice:undefined}, {partId:'P',measureIndex:1,offset:'0',staff:2,voice:undefined});
});

test('stale staff selection is reselected on reload and composing Escape leaves the draft open', async t => {
  const h = await scoreWorkspaceHarness(t, score());
  await h.view.whenIdle();
  await h.clickNote('middle'); h.control('Delete staff…').click();
  const select = field(h, 'delete-staff-staff');
  key(h, select, 'Escape', true);
  assert.equal(select.isConnected, true);
  await h.editor.apply([{type:'add-staff',partId:'P',referenceStaff:1,side:'above'}], 0);
  h.view.update(h.snapshot()); await h.view.whenIdle();
  assert.equal(apply(h, 'delete-staff').disabled, true);
  assert.equal(h.control('Reload staff fields').hidden, false);
  h.control('Reload staff fields').click();
  assert.equal(select.value, '');
  assert.equal(h.dom.window.document.activeElement, select);
  key(h, select, 'Escape');
  assert.equal(select.isConnected, false);
  assert.equal(h.calls.length, 0);
});

test('a late staff reply after cancellation preserves focus and a state-only update invalidates the old numeric staff', async t => {
  const h = await scoreWorkspaceHarness(t, score());
  await h.view.whenIdle();
  await h.clickNote('middle');
  const gate = Promise.withResolvers<void>(); h.setReplyGate(gate.promise); h.pushBeforeReply();
  h.control('Add staff…').click(); apply(h, 'add-staff').click();
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  assert.equal(h.editor.snapshot().revision, 1);
  h.view.cancelDraft();
  const outside = h.dom.window.document.createElement('button'); h.dom.window.document.body.append(outside); outside.focus();
  const before = h.reveals.length; gate.resolve(); await h.view.whenIdle();
  assert.equal(h.dom.window.document.activeElement, outside);
  assert.equal(h.reveals.length, before);
  assert.deepEqual([...h.view.selection()], ['middle']);
  assert.equal(h.view.element.querySelector<HTMLDetailsElement>('.score-position')!.hidden, true);
});

test('staff commands are searchable and the last staff cannot be deleted', async t => {
  const h = await scoreWorkspaceHarness(t, score(1));
  await h.view.whenIdle();
  const launcher = h.view.element.querySelector<HTMLButtonElement>('[data-score-command=findCommands]')!;
  launcher.click();
  const search = h.view.element.querySelector<HTMLInputElement>('[role=combobox][type=search]')!;
  search.value = 'delete staff';
  search.dispatchEvent(new h.dom.window.Event('input', {bubbles:true}));
  key(h, search, 'Enter');
  assert.equal(field(h, 'delete-staff-staff').value, '1');
  assert.equal(apply(h, 'delete-staff').disabled, true);
  assert.match(apply(h, 'delete-staff').parentElement!.textContent!, /keep at least one staff/u);
  apply(h, 'delete-staff').click(); await h.view.whenIdle();
  assert.equal(h.calls.length, 0);
});

test('a staff renumbering broadcast invalidates the caret while a competing ordinary edit waits for its reply', async t => {
  const h = await scoreWorkspaceHarness(t, score());
  await h.view.whenIdle(); await h.clickNote('middle');
  const gate = Promise.withResolvers<void>(); h.setGate(gate.promise);
  h.control('Delete note').click();
  assert.equal(h.calls.length, 1);
  const position = h.view.element.querySelector<HTMLElement>('.score-position')!;
  try {
    await h.editor.apply([{type:'add-staff',partId:'P',referenceStaff:1,side:'above'}],0);
    h.view.update(h.snapshot());
    assert.equal(position.hidden, true);
  } finally { gate.resolve(); }
  await h.view.whenIdle();
  assert.equal(h.editor.snapshot().revision, 1);
  assert.equal(heads(h).find(note => note.id === 'middle')?.staff, 3);
  assert.deepEqual([...h.view.selection()], ['middle']);
  assert.equal(position.hidden, true);
  assert.match(h.view.element.querySelector('[role=alert]')!.textContent!, /revision changed/u);
});

test('adding a staff uses a surviving selected note when a peer renumbering cleared the caret', async t => {
  const h = await scoreWorkspaceHarness(t, score());
  await h.view.whenIdle(); await h.clickNote('middle');
  await h.editor.apply([{type:'add-staff',partId:'P',referenceStaff:1,side:'above'}],0);
  h.view.update(h.snapshot()); await h.view.whenIdle();
  assert.equal(h.view.element.querySelector<HTMLElement>('.score-position')!.hidden, true);
  h.control('Add staff…').click();
  assert.equal(field(h, 'add-staff-staff').value, '3');
  apply(h, 'add-staff').click(); await h.view.whenIdle();
  const cursor = h.reveals.at(-1);
  assert.deepEqual([cursor?.measureIndex, cursor?.offset, cursor?.staff], [1, '2', 4]);
  assert.deepEqual([...h.view.selection()], ['middle']);
});

test('a successful ordinary edit keeps its caret when its broadcast arrives before the reply', async t => {
  const h = await scoreWorkspaceHarness(t, score());
  await h.view.whenIdle(); await h.clickNote('middle');
  h.pushBeforeReply();
  const pitch = field(h, 'pitch'); pitch.value = 'G';
  pitch.dispatchEvent(new h.dom.window.Event('change', {bubbles:true}));
  await h.view.whenIdle();
  assert.equal(heads(h).find(note => note.id === 'middle')?.pitch?.step, 'G');
  assert.equal(h.view.element.querySelector<HTMLElement>('.score-position')!.hidden, false);
  assert.equal(h.view.element.querySelector<HTMLInputElement>('[name=cursor-staff]')?.value, '2');
});
