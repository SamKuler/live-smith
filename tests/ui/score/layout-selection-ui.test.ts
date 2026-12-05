import assert from 'node:assert/strict';
import test from 'node:test';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { scoreWorkspaceHarness } from './support/workspace.js';
import { createScoreOwnerEditor } from '../../../src/score/editor.js';
import { projectFromLeaf } from '../../../src/score/project.js';
import { scoreWorkspaceState } from '../../../src/score/workspace-state.js';
import { staffRoleXml } from '../../app/score/support/staff-role.js';

test('layout settings select native staves and voices through the existing form', async t => {
  const score = importScoreDocument(staffRoleXml.replace('<voice>2</voice><type>eighth', '<voice>4</voice><type>eighth'));
  const h = await scoreWorkspaceHarness(t, score, undefined, { locale: 'zh-CN' });
  await h.view.whenIdle();
  const box = h.view.element, win = h.dom.window;
  h.control('New part layout…').click();
  const form = box.querySelector<HTMLFormElement>('.score-layout-properties')!;
  const field = (name: string, value?: string) => {
    const control = form.querySelector<HTMLInputElement>(`input[name="${name}"]${value ? '[value="' + value + '"]' : ''}`);
    assert.ok(control, [name, value].filter(Boolean).join(' '));
    return control;
  };
  const name = field('layout-name');
  name.value = '低音';
  name.dispatchEvent(new win.Event('input', { bubbles: true }));
  assert.equal(field('layout-part', 'P').checked, true);
  assert.equal(field('layout-staff', '1').checked, true);
  assert.equal(field('layout-staff', '2').checked, true);
  const upper = field('layout-staff', '1');
  upper.closest('details')!.open = true;
  upper.closest('details')!.parentElement!.closest('details')!.open = true;
  upper.click();
  const voice = field('layout-voice', '4');
  voice.closest('details')!.open = true;
  assert.equal(voice.labels?.[0]?.textContent, '声部 4');
  voice.click();
  assert.equal(field('layout-staff', '2').indeterminate, true);
  assert.equal(field('layout-part', 'P').indeterminate, true);
  form.requestSubmit();
  await h.view.whenIdle();
  assert.equal(h.calls.length, 1);
  const layout = h.editor.snapshot().layouts![0]!;
  assert.deepEqual(layout.partSelections, [{ partId: 'P', staves: [{ staff: 2, voices: ['2'] }] }]);
  assert.equal(h.view.layoutId, layout.id);
  assert.equal(box.querySelector('.score-layout-properties'), null);
  assert.deepEqual(inspectScoreDocument({ xml: h.renderedXml() }).notes.filter(note => note.kind === 'pitched').map(note => [note.id, note.staff, note.voice]), [['lower', 1, '2']]);
  assert.equal(h.editor.snapshot().xml, score.xml);

  await h.clickNote('lower');
  await h.key('ArrowUp');
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.id === 'lower')?.staff, 2);
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.find(note => note.id === 'lower')?.midiPitch, 54);
  assert.deepEqual([...h.view.selection()], ['lower']);

  h.control('Delete note').click(); await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.some(note => note.id === 'lower' && note.kind === 'pitched'), false);
  assert.deepEqual(h.editor.snapshot().layouts![0]!.partSelections, layout.partSelections);
  h.control('Note input').click();
  const entry = h.interactions().entry!.current()!;
  assert.equal(entry.voiceAt({ partId: 'P', staff: 1, measureIndex: 0 }), '2');
  h.interactions().entry!.commit({ partId: 'P', staff: 1, measureIndex: 0, offset: '1/2', kind: 'pitched', pitch: { step: 'D', octave: 3 } });
  await h.view.whenIdle();
  assert.equal(inspectScoreDocument(h.editor.snapshot()).notes.some(note => note.pitch?.step === 'D' && note.staff === 2 && note.voice === '2'), true);
  assert.equal(h.view.layoutId, layout.id);
});

test('whole-row and whole-part actions clear restrictions while shared pages keep each selection', async t => {
  const score = importScoreDocument(staffRoleXml.replace('<voice>2</voice><type>eighth', '<voice>4</voice><type>eighth'));
  const desk = [{ partId: 'P', staves: [{ staff: 2, voices: ['2', '4'] }] }];
  const other = [{ partId: 'P', staves: [{ staff: 1 }] }];
  score.layouts = [{ id: 'desk', name: 'Desk', partSelections: desk }, { id: 'other', name: 'Other', partSelections: other }];
  const h = await scoreWorkspaceHarness(t, score);
  await h.view.whenIdle();
  h.view.element.querySelector<HTMLButtonElement>('[data-layout-id=desk]')!.click();
  await h.view.whenIdle();
  const open = () => {
    h.control('Layout settings…').click();
    return h.view.element.querySelector<HTMLFormElement>('.score-layout-properties')!;
  };
  let form = open();
  const paper = form.querySelector<HTMLSelectElement>('[name=layout-paper]')!;
  paper.value = 'letter';
  paper.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  form.querySelector<HTMLInputElement>('[name=layout-target][value=other]')!.click();
  form.requestSubmit();
  await h.view.whenIdle();
  assert.deepEqual(h.editor.snapshot().layouts!.map(layout => [layout.page?.paper, layout.partSelections]), [['letter', desk], ['letter', other]]);

  form = open();
  const staff = form.querySelector<HTMLInputElement>('[name=layout-staff][value="2"]')!;
  assert.equal(staff.indeterminate, true);
  staff.click();
  form.requestSubmit();
  await h.view.whenIdle();
  assert.deepEqual(h.editor.snapshot().layouts![0]!.partSelections, [{ partId: 'P', staves: [{ staff: 2 }] }]);

  form = open();
  const part = form.querySelector<HTMLInputElement>('[name=layout-part][value=P]')!;
  assert.equal(part.indeterminate, true);
  part.click();
  form.requestSubmit();
  await h.view.whenIdle();
  assert.deepEqual(h.editor.snapshot().layouts!.map(layout => layout.partSelections), [undefined, other]);
  assert.deepEqual(inspectScoreDocument({ xml: h.renderedXml() }).notes.filter(note => note.kind === 'pitched').map(note => note.id), ['upper', 'lower', 'later']);
});

test('voice changes keep the new check value and derive empty and partial staff states', async t => {
  const document = importScoreDocument(staffRoleXml.replace('<voice>2</voice><type>eighth', '<voice>4</voice><type>eighth'));
  document.layouts = [{ id: 'desk', name: 'Desk', partSelections: [{ partId: 'P', staves: [{ staff: 1 }, { staff: 2, voices: ['2'] }] }] }];
  const h = await scoreWorkspaceHarness(t, document);
  await h.view.whenIdle();
  h.view.element.querySelector<HTMLButtonElement>('[data-layout-id=desk]')!.click();
  await h.view.whenIdle();
  h.control('Layout settings…').click();
  const form = h.view.element.querySelector<HTMLFormElement>('.score-layout-properties')!;
  const row = (staff: number) => form.querySelector<HTMLInputElement>(`[name=layout-staff][value="${staff}"]`)!;
  const voice = (staff: number, id: string) => row(staff).closest('details')!.querySelector<HTMLInputElement>(`[name=layout-voice][value="${id}"]`)!;
  const upper = voice(1, '1'), added = voice(2, '4');
  added.click();
  assert.equal(added.checked, true);
  assert.equal(row(2).indeterminate, true);
  upper.click();
  assert.deepEqual([upper.checked, row(1).checked, row(1).indeterminate], [false, false, false]);
  upper.click();
  assert.deepEqual([upper.checked, row(1).checked, row(1).indeterminate], [true, false, true]);
  upper.click();
  form.requestSubmit();
  await h.view.whenIdle();
  assert.deepEqual(h.editor.snapshot().layouts![0]!.partSelections, [{ partId: 'P', staves: [{ staff: 2, voices: ['2', '4'] }] }]);
  assert.deepEqual(inspectScoreDocument({ xml: h.renderedXml() }).notes.filter(note => note.kind === 'pitched').map(note => note.id), ['lower', 'later']);
});

test('a staff-filtered project hides project section and project-wide meter entry', async t => {
  const leaf = createScoreDocument({ title: 'Piano', parts: [{ id: 'P', name: 'Piano', presetId: 'piano' }], measures: 2, meter: { beats: 4, beatType: 4 } });
  const editor = await createScoreOwnerEditor(projectFromLeaf(leaf));
  const partId = inspectScoreDocument(editor.documentView()).parts[0]!.id;
  await editor.apply([{ type: 'set-layout', layout: { id: 'desk', name: 'Desk', partSelections: [{ partId, staves: [{ staff: 1 }] }] } }], 0);
  const h = await scoreWorkspaceHarness(t, leaf, undefined, { workspace: scoreWorkspaceState(editor), actions: {
    async sourceView(id, _revision, pitchView, layoutId) { return scoreWorkspaceState(editor, id, pitchView, layoutId); },
    async edit(edits, revision) { await editor.apply(edits, revision); return scoreWorkspaceState(editor); },
    async history(direction, revision) { await editor[direction](revision); return scoreWorkspaceState(editor); },
  } });
  const choose = async (id: string) => {
    h.view.element.querySelector<HTMLButtonElement>(`[data-layout-id="${id}"]`)!.click();
    await h.view.whenIdle();
  };
  const hasSection = () => {
    h.control('Add annotation…').click();
    const select = h.view.element.querySelector<HTMLSelectElement>('[name=annotation-type]')!;
    return [...select.options].some(option => option.value === 'section' && !option.disabled);
  };
  const hasProjectMeter = () => {
    const view = inspectScoreDocument({ xml: h.renderedXml() });
    const time = view.declarations.find(declaration => declaration.kind === 'time-signature')!;
    h.view.cancelDraft();
    h.view.element.querySelector<HTMLButtonElement>(`[data-declaration-id="${time.id}"]`)!.click();
    const select = h.view.element.querySelector<HTMLSelectElement>('[name=declaration-apply-scope]')!;
    assert.ok(select);
    return [...select.options].some(option => option.value === 'project' && !option.disabled);
  };
  await h.view.whenIdle();
  assert.equal(hasSection(), true);
  assert.equal(hasProjectMeter(), true);
  await choose('desk');
  assert.equal(hasSection(), false);
  assert.equal(hasProjectMeter(), false);
  assert.equal(editor.snapshot().revision, 1);
});
