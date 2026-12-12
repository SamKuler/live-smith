import assert from 'node:assert/strict';
import test from 'node:test';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { createScoreEditor, createScoreOwnerEditor } from '../../../src/score/editor.js';
import { projectFromLeaf } from '../../../src/score/project.js';
import { scoreWorkspaceState } from '../../../src/score/workspace-state.js';
import { scoreWorkspaceHarness } from './support/workspace.js';

type Harness = Awaited<ReturnType<typeof scoreWorkspaceHarness>>;

const note = (id: string, pitch: string, chord = false) => `<note id="${id}">${chord ? '<chord/>' : ''}<pitch><step>${pitch}</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type></note>`;
const score = importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Winds</part-name>
  <score-instrument id="Fl"><instrument-name>Flute</instrument-name></score-instrument>
  <midi-instrument id="Fl"><midi-channel>1</midi-channel><midi-program>74</midi-program></midi-instrument>
  </score-part></part-list><part id="P"><measure number="10">
  <attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
  ${note('start', 'D')}${note('bottom', 'C')}${note('top', 'G', true)}${note('middle', 'E', true)}${note('next', 'A')}${note('last', 'B')}
  </measure></part></score-partwise>`);

function open(h: Harness, menu: 'Edit' | 'Score', label: string) {
  const list = h.view.element.querySelector<HTMLElement>(`[role=menu][aria-label="${menu}"]`)!;
  (list.previousElementSibling as HTMLButtonElement).click();
  const item = h.control(label);
  assert.ok(list.contains(item));
  assert.equal(item.disabled, false);
  item.click();
}

function change(h: Harness, field: HTMLInputElement | HTMLSelectElement, value: string) {
  field.value = value;
  field.dispatchEvent(new h.dom.window.Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
}

function voices(h: Harness) {
  return Object.fromEntries(inspectScoreDocument(h.snapshot().document).notes.filter(note => note.pitch).map(note => [note.id, note.voice]));
}

test('split ranks the full chord behind one selected head and merge uses the selected voices', async t => {
  const h = await scoreWorkspaceHarness(t, score);
  await h.view.whenIdle();
  await h.clickNote('middle');
  assert.equal(h.control('Merge voices…').disabled, true);
  open(h, 'Edit', 'Split into voices…');
  const inputs = [...h.view.element.querySelectorAll<HTMLInputElement>('input[name^=split-voices-]')];
  assert.equal(h.dom.window.document.activeElement, inputs[0]);
  assert.deepEqual(inputs.map(field => field.value), ['1', '2', '3']);
  change(h, inputs[1]!, ' 1 ');
  assert.equal(h.control('Split into voices').disabled, true);
  change(h, inputs[1]!, 'alto');
  h.control('Split into voices').click();
  await h.view.whenIdle();
  assert.deepEqual(voices(h), { start: '1', top: '1', middle: 'alto', bottom: '3', next: '1', last: '1' });
  assert.equal(inputs[0]!.isConnected, false);
  assert.equal(h.calls.length, 1);

  await h.clickNote('bottom');
  await h.clickNote('top', { ctrlKey: true });
  await h.clickNote('middle', { ctrlKey: true });
  open(h, 'Edit', 'Merge voices…');
  const target = h.view.element.querySelector<HTMLInputElement>('[name=merge-voices-target]')!;
  assert.equal(target.value, '1');
  change(h, target, ' 4 ');
  h.control('Merge voices').click();
  await h.view.whenIdle();
  assert.deepEqual(voices(h), { start: '1', bottom: '4', middle: '4', top: '4', next: '1', last: '1' });
  assert.equal(h.calls.length, 2);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.deepEqual(voices(h), { start: '1', top: '1', middle: 'alto', bottom: '3', next: '1', last: '1' });
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(h.snapshot().document.xml, score.xml);
  h.control('Redo').click(); await h.view.whenIdle();
  assert.equal(voices(h).middle, 'alto');
});

test('instrument changes use the selected beat, preserve a printed label and support removal with undo', async t => {
  const h = await scoreWorkspaceHarness(t, score);
  await h.view.whenIdle();
  await h.clickNote('next');
  const picker = () => h.view.element.querySelector<HTMLSelectElement>('[name=instrument-change-preset]')!;
  const label = () => h.view.element.querySelector<HTMLInputElement>('[name=instrument-change-label]')!;
  open(h, 'Score', 'Instrument change…');
  assert.equal(h.dom.window.document.activeElement, picker());
  assert.equal(h.control('Change instrument').disabled, true);
  change(h, picker(), 'clarinet-bb');
  assert.equal(label().placeholder, 'B♭ Clarinet');
  change(h, label(), '  Cl.  ');
  h.control('Change instrument').click(); await h.view.whenIdle();
  const position = { partId: 'P', measureIndex: 0, offset: '2', staff: 1 };
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls)), [
    { edits: [{ type: 'set-instrument-change', position, presetId: 'clarinet-bb', label: 'Cl.' }], revision: 0 },
  ]);
  assert.equal(h.snapshot().document.revision, 1, h.view.element.querySelector('[role=alert]')?.textContent);
  const changed = h.snapshot().document.xml;
  const mark = inspectScoreDocument(h.snapshot().document).annotations.find(mark => mark.kind === 'words')!;
  await h.clickNote('start');
  await h.clickAnnotation(mark.id);
  assert.equal(picker().value, 'clarinet-bb');
  assert.equal(label().value, 'Cl.');
  assert.equal(h.control('Change instrument').disabled, true);
  change(h, picker(), 'cello');
  assert.equal(label().value, '');
  change(h, picker(), 'clarinet-bb');
  assert.equal(label().value, 'Cl.');
  h.control('Remove instrument change').click(); await h.view.whenIdle();
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls[1])), { revision: 1, edits: [{ type: 'set-instrument-change', position, presetId: null }] });
  assert.equal(h.snapshot().document.revision, 2);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(h.snapshot().document.xml, changed);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(h.snapshot().document.xml, score.xml);
});

test('a change at the entry caret uses a translated default, and busy controls cannot resubmit', async t => {
  const h = await scoreWorkspaceHarness(t, score);
  await h.view.whenIdle();
  await h.clickNote('next');
  await h.key('n'); await h.key('ArrowRight');
  open(h, 'Score', 'Instrument change…');
  const picker = h.view.element.querySelector<HTMLSelectElement>('[name=instrument-change-preset]')!;
  const label = h.view.element.querySelector<HTMLInputElement>('[name=instrument-change-label]')!;
  const apply = h.control('Change instrument');
  change(h, picker, 'baritone-saxophone');
  change(h, label, 'a'.repeat(121));
  assert.equal(apply.disabled, true);
  change(h, label, '𝄞'.repeat(120));
  assert.equal(apply.disabled, false);
  change(h, label, '');
  h.dom.window.document.documentElement.lang = 'zh-CN';
  h.view.translate();
  assert.equal(label.placeholder, '降 E 上低音萨克斯管');
  const gate = Promise.withResolvers<void>();
  h.setGate(gate.promise);
  apply.click();
  assert.equal(picker.disabled, true);
  assert.equal(apply.disabled, true);
  apply.click();
  gate.resolve(); await h.view.whenIdle();
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls)), [{ revision: 0, edits: [{
    type: 'set-instrument-change', position: { partId: 'P', staff: 1, measureIndex: 0, offset: '3' }, presetId: 'baritone-saxophone', label: '降 E 上低音萨克斯管',
  }] }]);
  assert.equal(h.snapshot().document.revision, 1);
});

test('switching selections and read-only state retires the voice form, and filtered staves never submit', async t => {
  const scoreWithLayout = { ...score, layouts: [{ id: 'desk', name: 'Desk', partSelections: [{ partId: 'P', staves: [{ staff: 1, voices: ['1'] }] }] }] };
  const h = await scoreWorkspaceHarness(t, scoreWithLayout);
  await h.view.whenIdle(); await h.clickNote('middle');
  open(h, 'Edit', 'Split into voices…');
  const first = h.control('Split into voices');
  await h.clickNote('next');
  assert.equal(first.isConnected, false);
  first.click();
  assert.equal(h.control('Split into voices…').disabled, true);
  await h.clickNote('top');
  open(h, 'Edit', 'Split into voices…');
  const second = h.control('Split into voices');
  h.view.setReadOnly(true);
  second.click();
  assert.equal(second.isConnected, false);
  assert.equal(h.control('Instrument change…').disabled, true);
  assert.equal(h.control('Split into voices…').disabled, true);
  h.view.setReadOnly(false);
  h.view.element.querySelector<HTMLButtonElement>('[data-layout-id=desk]')!.click();
  await h.view.whenIdle(); await h.clickNote('top');
  assert.equal(h.view.layoutId, 'desk');
  for (const label of ['Instrument change…', 'Split into voices…', 'Merge voices…']) {
    const item = h.control(label);
    assert.equal(item.disabled, true);
    item.click();
  }
  assert.equal(h.calls.length, 0);
});

test('the instrument picker is unavailable on multi-staff, percussion and tablature parts', async t => {
  const leaf = createScoreDocument({ title: 'Trio', measures: 1, meter: { beats: 4, beatType: 4 }, parts: [
    { id: 'P', name: 'Piano', presetId: 'piano' }, { id: 'D', name: 'Drums', presetId: 'drum-kit' },
    { id: 'G', name: 'Guitar', presetId: 'guitar-tab' },
  ] });
  const h = await scoreWorkspaceHarness(t, leaf);
  await h.view.whenIdle();
  for (const part of inspectScoreDocument(leaf).parts) {
    await h.clickNote(inspectScoreDocument(leaf).notes.find(note => note.partId === part.id)!.id);
    assert.equal(h.control('Instrument change…').disabled, true, part.name);
  }
});

test('project voices use the projected selection and instrument edits use the original source', async t => {
  const project = projectFromLeaf(score), sourceId = project.sources[0]!.id;
  const editor = await createScoreOwnerEditor(project);
  const scopes: (string | undefined)[] = [];
  const h = await scoreWorkspaceHarness(t, score, undefined, { workspace: scoreWorkspaceState(editor), actions: {
    async sourceView(id, _revision, pitch, layout) { return scoreWorkspaceState(editor, id, pitch, layout); },
    async edit(edits, revision, pitch) {
      const id = h.view.sourceId;
      scopes.push(id);
      await editor.apply(JSON.parse(JSON.stringify(edits)), revision, { ...(id && { sourceId: id }), ...(pitch && { pitchView: pitch }) });
      await h.view.update(scoreWorkspaceState(editor));
      return scoreWorkspaceState(editor, id, pitch);
    },
    async history(direction, revision) { await editor[direction](revision); return scoreWorkspaceState(editor, h.view.sourceId); },
  } });
  await h.view.whenIdle();
  const projected = inspectScoreDocument(editor.documentView()).notes.find(note => note.midiPitch === 67)!;
  await h.clickNote(projected.id);
  assert.equal(h.control('Instrument change…').disabled, true);
  open(h, 'Edit', 'Split into voices…');
  h.control('Split into voices').click();
  await h.view.whenIdle();
  assert.equal(inspectScoreDocument(editor.documentView(sourceId)).notes.find(note => note.id === 'bottom')!.voice, '3');
  change(h, h.view.element.querySelector<HTMLSelectElement>('[name=score-source]')!, sourceId);
  await h.view.whenIdle(); await h.clickNote('next');
  open(h, 'Score', 'Instrument change…');
  change(h, h.view.element.querySelector<HTMLSelectElement>('[name=instrument-change-preset]')!, 'cello');
  h.control('Change instrument').click();
  await h.view.whenIdle();
  assert.deepEqual(scopes, [undefined, sourceId]);
  const marks = inspectScoreDocument(editor.documentView(sourceId)).annotations.filter(mark => mark.kind === 'words');
  assert.equal(marks.length, 1);
  assert.equal(marks[0]!.position.offset, '2');
  change(h, h.view.element.querySelector<HTMLSelectElement>('[name=score-source]')!, '');
  await h.view.whenIdle();
  const projectedMark = inspectScoreDocument(editor.documentView()).annotations.find(mark => mark.kind === 'words')!;
  await h.clickNote(projected.id);
  await h.clickAnnotation(projectedMark.id);
  assert.equal(h.view.element.querySelector('[name=instrument-change-preset]'), null);
  assert.equal(h.decoration().annotationId, projectedMark.id);
  assert.deepEqual([...h.view.selection()], []);
  await h.key('Delete');
  assert.deepEqual(scopes, [undefined, sourceId]);
});

test('a part layout selects an instrument marking without deleting notes or changing the source when hiding it', async t => {
  const editor = await createScoreEditor({ ...score, layouts: [{ id: 'part', name: 'Part' }] });
  await editor.apply([{ type: 'set-instrument-change', position: { partId: 'P', staff: 1, measureIndex: 0, offset: '2' }, presetId: 'viola' }], 0);
  const initial = editor.snapshot();
  const h = await scoreWorkspaceHarness(t, initial, editor);
  await h.view.whenIdle();
  h.view.element.querySelector<HTMLButtonElement>('[data-layout-id=part]')!.click();
  await h.view.whenIdle();
  const mark = inspectScoreDocument(initial).annotations.find(item => item.kind === 'words')!;
  await h.clickNote('start');
  await h.clickAnnotation(mark.id);
  assert.equal(h.decoration().annotationId, mark.id);
  assert.deepEqual([...h.view.selection()], []);
  await h.key('Delete');
  assert.equal(h.calls.length, 0);
  h.control('Hide in this layout').click(); await h.view.whenIdle();
  assert.deepEqual(h.calls.map(call => call.edits[0]?.type), ['set-layout']);
  assert.deepEqual(editor.snapshot().layouts![0]!.hiddenWords, [{ annotationId: mark.id }]);
  assert.equal(editor.snapshot().xml, initial.xml);
  assert.equal(inspectScoreDocument({ xml: h.renderedXml() }).annotations.some(item => item.kind === 'words' && item.text), false);
});

test('instrument and staff playback edits use the latest selected marking instead of the previous note cursor', async t => {
  const leaf = importScoreDocument(score.xml.replace('<note id="bottom"', '<direction><direction-type><words id="solo">Solo</words></direction-type><staff>1</staff></direction><note id="bottom"'));
  const editor = await createScoreOwnerEditor(leaf);
  const positions: unknown[] = [];
  const h = await scoreWorkspaceHarness(t, leaf, undefined, { workspace: scoreWorkspaceState(editor), actions: {
    async inspectStaffRole(position, _revision, scope) {
      positions.push(JSON.parse(JSON.stringify(position)));
      return editor.staffRoleAt(position, scope);
    },
    async edit(edits, revision) {
      const command = edits[0]!;
      assert.equal(command.type, 'set-instrument-change');
      positions.push(JSON.parse(JSON.stringify(command.position)));
      await editor.apply(JSON.parse(JSON.stringify(edits)), revision);
      return scoreWorkspaceState(editor);
    },
    async history(direction, revision) { await editor[direction](revision); return scoreWorkspaceState(editor); },
  } });
  await h.view.whenIdle();
  await h.clickNote('start'); await h.clickAnnotation('solo');
  open(h, 'Score', 'Staff playback…'); await h.view.whenIdle();
  await h.clickNote('start'); await h.clickAnnotation('solo');
  open(h, 'Score', 'Instrument change…');
  change(h, h.view.element.querySelector<HTMLSelectElement>('[name=instrument-change-preset]')!, 'viola');
  h.control('Change instrument').click(); await h.view.whenIdle();
  const position = { partId: 'P', measureIndex: 0, offset: '1', staff: 1 };
  assert.deepEqual(positions, [position, position]);
  assert.equal(editor.revision, 1);
});

test('the written and concert views share a single change at its clef and words', async t => {
  const h = await scoreWorkspaceHarness(t, score);
  await h.view.whenIdle(); await h.clickNote('next');
  const picker = () => h.view.element.querySelector<HTMLSelectElement>('[name=instrument-change-preset]')!;
  open(h, 'Score', 'Instrument change…');
  change(h, picker(), 'clarinet-bb');
  h.control('Change instrument').click(); await h.view.whenIdle();
  const clef = inspectScoreDocument(h.snapshot().document).declarations.find(d => d.kind === 'clef' && d.offset === '2')!;
  h.view.element.querySelector<HTMLButtonElement>(`[data-declaration-id="${clef.id}"]`)!.click();
  assert.equal(picker().value, 'clarinet-bb');
  h.control('Concert pitch').click(); await h.view.whenIdle();
  assert.equal(h.view.pitchView, 'concert');
  const words = inspectScoreDocument({ xml: h.renderedXml() }).annotations.find(entry => entry.kind === 'words')!;
  await h.clickAnnotation(words.id);
  assert.equal(picker().value, 'clarinet-bb');
  change(h, picker(), 'horn-f');
  h.control('Change instrument').click(); await h.view.whenIdle();
  assert.equal(h.snapshot().document.revision, 2);
  assert.equal(h.view.pitchView, 'concert');
  const updated = inspectScoreDocument(h.snapshot().document);
  assert.equal(updated.annotations.filter(entry => entry.kind === 'words').length, 1);
  assert.equal(updated.notes.find(note => note.id === 'next')!.midiPitch, 69);
});
