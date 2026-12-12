import assert from 'node:assert/strict';
import test from 'node:test';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { createScoreOwnerEditor } from '../../../src/score/editor.js';
import { scoreWorkspaceState } from '../../../src/score/workspace-state.js';
import { scoreWorkspaceHarness } from './support/workspace.js';

type Harness = Awaited<ReturnType<typeof scoreWorkspaceHarness>>;

const duet = () => createScoreDocument({ title: 'Duo', measures: 4, meter: { beats: 4, beatType: 4 }, parts: [
  { id: 'V', name: 'Violin', presetId: 'violin' }, { id: 'C', name: 'Cello', presetId: 'cello' },
] });
const native = (partId: string, at: string) => ({ kind: 'native' as const, partId, at });

function open(h: Harness) {
  h.control('Layout settings…').click();
  const form = h.view.element.querySelector<HTMLFormElement>('.score-layout-properties')!;
  const summary = form.querySelector<HTMLElement>('summary[data-label="Measure spacing"]')!;
  summary.click();
  const field = (name: string, row = 0) => form.querySelectorAll<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`)[row]!;
  const change = (name: string, value: string, row = 0) => {
    const node = field(name, row);
    node.value = value;
    node.dispatchEvent(new h.dom.window.Event(node.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  };
  const target = (id: string) => form.querySelector<HTMLInputElement>(`[name=layout-target][value="${id}"]`)!;
  const action = (label: string) => form.querySelector<HTMLButtonElement>(`button[data-label="${label}"]`)!;
  const remove = (row = 0) => form.querySelectorAll<HTMLButtonElement>('[data-icon-label="Remove measure spacing"]')[row]!;
  const add = action('Add measure spacing'), apply = action('Apply');
  const save = async () => {
    assert.equal(apply.disabled, false);
    apply.click(); await h.view.whenIdle();
    assert.equal(form.isConnected, false, h.view.element.querySelector('[role=alert]')?.textContent ?? '');
  };
  return { form, field, change, target, action, summary, remove, add, apply, save };
}

test('spacing accepts whole percentages and different parts at one bar alongside page breaks and rest splits', async t => {
  const initial = duet(), h = await scoreWorkspaceHarness(t, initial);
  await h.view.whenIdle();
  const f = open(h);
  f.add.click();
  assert.equal(h.dom.window.document.activeElement, f.field('measure-spacing-part'));
  assert.equal(f.field('measure-spacing-percent').value, '125');
  f.change('measure-spacing-measure', '2');
  for (const value of ['', '74', '125.5', '301']) {
    f.change('measure-spacing-percent', value);
    assert.equal(f.apply.disabled, true);
    f.form.requestSubmit();
  }
  f.change('measure-spacing-percent', '75');
  assert.equal(f.apply.disabled, false);
  f.add.click(); f.change('measure-spacing-measure', '2', 1);
  assert.equal(f.apply.disabled, true);
  assert.ok(f.summary.parentElement!.querySelector('[role=status]:not([hidden])')?.textContent);
  f.form.requestSubmit();
  assert.equal(h.calls.length, 0);
  f.change('measure-spacing-part', 'C', 1);
  assert.equal(f.apply.disabled, true);
  f.change('measure-spacing-measure', '2', 1);
  f.change('measure-spacing-percent', '300', 1);
  f.field('layout-custom-breaks').click(); f.action('Add break').click();
  f.change('break-measure', '2'); f.change('break-kind', 'page');
  f.field('layout-multi-rests').click(); f.action('Add rest split').click();
  f.change('rest-split-measure', '1');
  await f.save();
  const saved = h.editor.snapshot();
  assert.equal(saved.revision, 1);
  assert.equal(saved.xml, initial.xml);
  assert.deepEqual(saved.layouts, [{ id: 'full-score', name: 'Full score',
    measureSpacing: [{ target: native('V', '4'), percent: 75 }, { target: native('C', '4'), percent: 300 }],
    breaks: [{ kind: 'page', target: native('V', '4') }], multiMeasureRests: { splitBefore: [{ target: native('V', '4') }] },
  }]);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.deepEqual(h.editor.snapshot().layouts, initial.layouts);
  h.control('Redo').click(); await h.view.whenIdle();
  assert.deepEqual(h.editor.snapshot().layouts, saved.layouts);
});

test('editing and removing a saved row preserves its layout scope, independent page targets and translated anchor', async t => {
  const source = duet();
  source.layouts = [
    { id: 'full-score', name: 'Full score', measureSpacing: [{ target: native('V', '4'), percent: 125 }] },
    { id: 'desk', name: 'Cello', partIds: ['C'], measureSpacing: [{ target: native('C', '8'), percent: 165 }] },
  ];
  const h = await scoreWorkspaceHarness(t, source);
  await h.view.whenIdle();
  h.view.element.querySelector<HTMLButtonElement>('[data-layout-id=desk]')!.click(); await h.view.whenIdle();
  const f = open(h);
  const measure = f.field('measure-spacing-measure') as HTMLSelectElement;
  const stored = measure.value;
  assert.match(measure.selectedOptions[0]!.text, /Original .*8/u);
  assert.equal(f.field('measure-spacing-percent').value, '165');
  assert.equal(f.apply.disabled, true);
  f.add.click(); f.change('measure-spacing-measure', '3', 1);
  assert.equal(f.apply.disabled, true);
  f.remove(1).click();
  assert.equal(h.dom.window.document.activeElement, f.add);
  f.change('measure-spacing-percent', '100');
  h.dom.window.document.documentElement.lang = 'zh-CN'; h.view.translate();
  assert.equal(measure.value, stored);
  assert.match(measure.selectedOptions[0]!.text, /原位置.*8/u);
  assert.equal(f.remove().getAttribute('aria-label'), '移除小节间距');
  f.target('full-score').click(); f.change('layout-paper', 'letter');
  await f.save();
  assert.deepEqual(h.editor.snapshot().layouts!.map(row => [row.page?.paper, row.measureSpacing]), [
    ['letter', source.layouts[0]!.measureSpacing], ['letter', [{ target: native('C', '8'), percent: 100 }]],
  ]);
  const batch = open(h);
  batch.change('measure-spacing-percent', '95.5');
  batch.target('desk').click(); batch.target('full-score').click();
  assert.equal(batch.field('measure-spacing-percent').disabled, true);
  assert.equal(batch.add.disabled, true);
  batch.change('layout-paper', 'a3');
  await batch.save();
  assert.deepEqual(h.editor.snapshot().layouts!.map(row => [row.page?.paper, row.measureSpacing]), [
    ['a3', source.layouts[0]!.measureSpacing], ['letter', [{ target: native('C', '8'), percent: 100 }]],
  ]);
  const next = open(h);
  assert.equal(next.field('measure-spacing-percent').value, '100');
  next.remove().click();
  await next.save();
  assert.equal(h.editor.snapshot().layouts![1]!.measureSpacing, undefined);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.equal(h.editor.snapshot().layouts![1]!.measureSpacing![0]!.percent, 100);
});

test('two repeat passes sharing a printed bar keep their distinct spacing targets during edits', async t => {
  const leaf = importScoreDocument(duet().xml
    .replaceAll('<measure number="1">', '<measure number="1"><barline location="left"><repeat direction="forward"/></barline>')
    .replace(/(<measure number="2">[\s\S]*?)(<\/measure>)/gu, '$1<barline location="right"><repeat direction="backward"/></barline>$2'));
  const editor = await createScoreOwnerEditor({ format: 'score-project', version: 3, revision: 0, title: 'Repeat',
    sources: [{ id: 's', document: leaf }], occurrences: [{ id: 'o', sourceId: 's', sourceStart: '0', sourceEnd: '15' }] });
  const partId = inspectScoreDocument(editor.documentView()).parts[0]!.id;
  await editor.apply([{ type: 'set-layout', layout: { id: 'full-score', name: 'Full score', measureSpacing: [
    { partId, measureIndex: 1, percent: 110 }, { partId, measureIndex: 3, percent: 140 },
  ] } }], 0);
  const saved = editor.layouts[0]!.layout.measureSpacing!;
  const h = await scoreWorkspaceHarness(t, leaf, undefined, { workspace: scoreWorkspaceState(editor), actions: {
    async edit(edits, revision) { await editor.apply(JSON.parse(JSON.stringify(edits)), revision); return scoreWorkspaceState(editor); },
    async history(direction, revision) { await editor[direction](revision); return scoreWorkspaceState(editor); },
  } });
  await h.view.whenIdle();
  const expandedForm = open(h);
  expandedForm.add.click();
  expandedForm.change('measure-spacing-measure', '4', 2);
  assert.equal(expandedForm.apply.disabled, true);
  expandedForm.change('measure-spacing-measure', '3', 2);
  assert.equal(expandedForm.apply.disabled, false);
  expandedForm.action('Cancel').click();
  await editor.apply([{ type: 'set-occurrence-window', occurrenceId: 'o', sourceStart: null, sourceEnd: null }], 1);
  assert.deepEqual(editor.layouts[0]!.positions.measureSpacing!.map(position => position.measureIndex), [1, 1]);
  await h.view.update(scoreWorkspaceState(editor)); await h.view.whenIdle();
  const f = open(h);
  f.change('measure-spacing-percent', '175', 1);
  await f.save();
  assert.deepEqual(editor.layouts[0]!.layout.measureSpacing, [saved[0], { ...saved[1], percent: 175 }]);
});
