import assert from 'node:assert/strict';
import test from 'node:test';
import { createScoreDocument } from '../../../src/score/document.js';
import { DEFAULT_SCORE_PAGE } from '../../../src/score/layouts.js';
import { scoreWorkspaceHarness } from './support/workspace.js';

type Harness = Awaited<ReturnType<typeof scoreWorkspaceHarness>>;

const duet = () => createScoreDocument({ title: 'Duo', measures: 2, meter: { beats: 4, beatType: 4 }, parts: [
  { id: 'V', name: 'Violin', presetId: 'violin' }, { id: 'C', name: 'Cello', presetId: 'cello' },
] });

function open(h: Harness, creating = false) {
  h.control(creating ? 'New part layout…' : 'Layout settings…').click();
  const form = h.view.element.querySelector<HTMLFormElement>('.score-layout-properties')!;
  const field = (name: string, row = 0) => form.querySelectorAll<HTMLInputElement | HTMLSelectElement>(`[name="layout-${name}"]`)[row]!;
  const change = (name: string, value: string, row = 0) => {
    const input = field(name, row);
    input.value = value;
    input.dispatchEvent(new h.dom.window.Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  };
  const target = (id: string) => form.querySelector<HTMLInputElement>(`[name=layout-target][value="${id}"]`)!;
  const role = (row = 0) => field('override-number', row).closest('label')!.querySelector('.score-layout-page-role')!.textContent;
  const action = (label: string) => form.querySelector<HTMLButtonElement>(`button[data-label="${label}"]`)!;
  const add = action('Add page override'), apply = action('Apply');
  for (const item of form.querySelectorAll('details')) if (!item.open && item.contains(add)) item.querySelector('summary')!.click();
  const remove = (row = 0) => form.querySelectorAll<HTMLButtonElement>('[data-icon-label="Remove page override"]')[row]!;
  const save = async () => {
    assert.equal(apply.disabled, false);
    apply.click(); await h.view.whenIdle();
    assert.equal(form.isConnected, false, h.view.element.querySelector('[role=alert]')?.textContent ?? '');
  };
  return { form, field, change, target, role, add, apply, remove, action, save };
}

test('physical page settings stay with their numbers as the cover and front matter change', async t => {
  const source = duet(), h = await scoreWorkspaceHarness(t, source);
  await h.view.whenIdle();
  const f = open(h);
  f.change('paper', 'letter');
  f.change('left', '18.5');
  f.add.click();
  assert.equal(h.dom.window.document.activeElement, f.field('override-number'));
  assert.equal(f.field('override-paper').value, 'letter');
  assert.equal(f.field('override-left').value, '18.5');
  assert.equal(f.role(), 'Music page 1');
  f.change('override-number', '3');
  f.change('override-paper', 'legal');
  f.change('override-orientation', 'landscape');
  f.change('override-top', '20.25');
  f.add.click(); f.add.click();
  assert.deepEqual([1, 2].map(i => f.field('override-number', i).value), ['1', '2']);
  f.change('override-paper', 'a3', 1);
  f.change('override-right', '21', 1);
  f.change('override-bottom', '10', 2);
  f.field('cover').click();
  f.change('blank-pages', '1');
  assert.deepEqual([0, 1, 2].map(f.role), ['Music page 1', 'Cover page', 'Blank page']);
  f.action('Use document page settings').click();
  await f.save();
  const saved = h.editor.snapshot();
  assert.equal(saved.revision, 1);
  assert.equal(saved.xml, source.xml);
  assert.deepEqual(saved.layouts, [{ id: 'full-score', name: 'Full score', frontMatter: { cover: true, blankPages: 1 }, pageOverrides: [
    { pageNumber: 1, paper: 'a3', orientation: 'portrait', margins: { top: 15, right: 21, bottom: 15, left: 18.5 } },
    { pageNumber: 2, paper: 'letter', orientation: 'portrait', margins: { top: 15, right: 15, bottom: 10, left: 18.5 } },
    { pageNumber: 3, paper: 'legal', orientation: 'landscape', margins: { top: 20.25, right: 15, bottom: 15, left: 18.5 } },
  ] }]);
  assert.equal(h.decoration().pageOverrides, undefined);
  h.control('Page view').click(); await h.view.whenIdle();
  assert.deepEqual(h.decoration().pageOverrides, saved.layouts![0]!.pageOverrides);
  const reopened = open(h);
  assert.equal(reopened.apply.disabled, true);
  reopened.field('cover').click();
  h.dom.window.document.documentElement.lang = 'zh-CN'; h.view.translate();
  assert.deepEqual([0, 1, 2].map(reopened.role), ['空白页', '正文第 1 页', '正文第 2 页']);
  assert.equal(reopened.remove().getAttribute('aria-label'), '移除单页设置');
  reopened.change('override-left', '23');
  reopened.remove(2).click(); reopened.remove(1).click();
  assert.equal(h.dom.window.document.activeElement, reopened.add);
  await reopened.save();
  const edited = h.editor.snapshot();
  assert.deepEqual(edited.layouts![0]!.pageOverrides, [
    { pageNumber: 1, paper: 'a3', orientation: 'portrait', margins: { top: 15, right: 21, bottom: 15, left: 23 } },
  ]);
  const clear = open(h);
  clear.remove().click(); await clear.save();
  assert.equal(h.editor.snapshot().layouts![0]!.pageOverrides, undefined);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.deepEqual(h.editor.snapshot().layouts, edited.layouts);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.deepEqual(h.editor.snapshot().layouts, saved.layouts);
  h.control('Redo').click(); await h.view.whenIdle();
  assert.deepEqual(h.editor.snapshot().layouts, edited.layouts);
});

test('invalid local overrides block submission only while the layout is included in a batch', async t => {
  const source = duet();
  const cover = { pageNumber: 1, paper: 'letter', orientation: 'portrait', margins: DEFAULT_SCORE_PAGE.margins } as const;
  source.layouts = [
    { id: 'full-score', name: 'Full score', frontMatter: { cover: true }, pageOverrides: [cover] },
    { id: 'desk', name: 'Cello', partIds: ['C'], pageOverrides: [{ ...cover, paper: 'legal' }] },
  ];
  const h = await scoreWorkspaceHarness(t, source);
  await h.view.whenIdle();
  const f = open(h);
  f.change('paper', 'a3');
  f.target('desk').click();
  f.add.click();
  for (const value of ['', '-1', '0', '1.2', '1', '9007199254740992']) {
    f.change('override-number', value, 1);
    assert.equal(f.apply.disabled, true);
    f.form.requestSubmit();
  }
  f.change('override-number', '2', 1);
  for (const value of ['', '-1', '300']) {
    f.change('override-left', value, 1);
    assert.equal(f.apply.disabled, true);
    f.form.requestSubmit();
  }
  assert.equal(h.calls.length, 0);
  f.target('full-score').click();
  assert.equal(f.field('override-left', 1).disabled, true);
  assert.equal(f.add.disabled, true);
  assert.equal(f.remove().disabled, true);
  await f.save();
  assert.deepEqual(h.editor.snapshot().layouts!.map(row => [row.page?.paper, row.pageOverrides]), [
    [undefined, source.layouts[0]!.pageOverrides], ['a3', source.layouts[1]!.pageOverrides],
  ]);
  const next = open(h);
  next.change('override-paper', 'a4');
  next.change('paper', 'letter');
  next.target('desk').click();
  await next.save();
  assert.deepEqual(h.editor.snapshot().layouts!.map(row => [row.page?.paper, row.pageOverrides]), [
    ['letter', [{ ...cover, paper: 'a4' }]], ['letter', source.layouts[1]!.pageOverrides],
  ]);
});

test('a new part on imported custom paper can use a standard sheet for just one page', async t => {
  const source = duet();
  source.xml = source.xml.replace('<part-list>', '<defaults><scaling><millimeters>8</millimeters><tenths>40</tenths></scaling>' +
    '<page-layout><page-height>1400</page-height><page-width>1200</page-width></page-layout></defaults><part-list>');
  const h = await scoreWorkspaceHarness(t, source);
  await h.view.whenIdle();
  const f = open(h, true);
  f.change('name', 'Desk');
  assert.equal(f.field('paper').value, 'custom');
  f.add.click();
  assert.equal(f.field('override-paper').value, DEFAULT_SCORE_PAGE.paper);
  f.change('override-paper', 'letter');
  // Letter leaves 7.4 mm here, less than the imported staff height of 8 mm.
  f.change('override-top', '257');
  assert.equal(f.apply.disabled, true);
  f.change('override-top', '15');
  f.change('override-left', '19');
  await f.save();
  const [layout] = h.editor.snapshot().layouts!;
  assert.equal(layout!.page, undefined);
  assert.deepEqual(layout!.pageOverrides, [{ pageNumber: 1, paper: 'letter', orientation: 'portrait',
    margins: { ...DEFAULT_SCORE_PAGE.margins, left: 19 } }]);
  const reopened = open(h);
  assert.equal(reopened.field('paper').value, 'custom');
  assert.equal(reopened.field('override-left').value, '19');
  assert.equal(reopened.apply.disabled, true);
});
