import assert from 'node:assert/strict';
import test from 'node:test';
import { createScoreDocument } from '../../../src/score/document.js';
import { scoreWorkspaceHarness } from './support/workspace.js';

type Harness = Awaited<ReturnType<typeof scoreWorkspaceHarness>>;

const duet = () => createScoreDocument({ title: 'Duet', measures: 2, meter: { beats: 4, beatType: 4 }, parts: [
  { id: 'V', name: 'Violin', presetId: 'violin' }, { id: 'C', name: 'Cello', presetId: 'cello' },
] });

function open(h: Harness, creating = false) {
  h.control(creating ? 'New part layout…' : 'Layout settings…').click();
  const form = h.view.element.querySelector<HTMLFormElement>('.score-layout-properties')!;
  const cover = form.querySelector<HTMLInputElement>('[name=layout-cover]')!;
  const blank = form.querySelector<HTMLInputElement>('[name=layout-blank-pages]')!;
  const apply = form.querySelector<HTMLButtonElement>('button[type=submit]')!;
  const target = (id: string) => form.querySelector<HTMLInputElement>(`[name=layout-target][value="${id}"]`)!;
  const change = (name: string, value: string) => {
    const input = form.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="layout-${name}"]`)!;
    input.value = value;
    input.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
  };
  const save = async () => {
    apply.click(); await h.view.whenIdle();
    assert.equal(form.isConnected, false, h.view.element.querySelector('[role=alert]')?.textContent ?? '');
  };
  return { form, cover, blank, apply, change, target, save };
}

test('front matter saves and clears independently of full-score page geometry and follows undo and redo', async t => {
  const initial = duet(), h = await scoreWorkspaceHarness(t, initial);
  await h.view.whenIdle();
  const fields = open(h);
  assert.equal(fields.cover.checked, false);
  assert.equal(fields.blank.value, '0');
  fields.cover.click();
  for (const value of ['', '-1', '1.5', '9']) {
    fields.change('blank-pages', value);
    assert.equal(fields.apply.disabled, true);
    fields.form.requestSubmit();
  }
  assert.equal(h.calls.length, 0);
  fields.change('blank-pages', '8');
  await fields.save();
  const saved = h.editor.snapshot();
  assert.deepEqual(saved.layouts, [{ id: 'full-score', name: 'Full score', frontMatter: { cover: true, blankPages: 8 } }]);
  assert.equal(saved.xml, initial.xml);
  assert.equal(h.decoration().frontMatter, undefined);
  h.control('Page view').click(); await h.view.whenIdle();
  assert.deepEqual(h.decoration().frontMatter, { cover: true, blankPages: 8 });
  h.control('Undo').click(); await h.view.whenIdle();
  assert.deepEqual(h.editor.snapshot().layouts, initial.layouts);
  assert.equal(h.decoration().frontMatter, undefined);
  h.control('Redo').click(); await h.view.whenIdle();
  assert.deepEqual(h.decoration().frontMatter, { cover: true, blankPages: 8 });
  const restored = open(h);
  assert.equal(restored.cover.checked, true);
  assert.equal(restored.blank.value, '8');
  assert.equal(restored.apply.disabled, true);
  restored.cover.click();
  restored.change('blank-pages', '0');
  await restored.save();
  assert.deepEqual(h.editor.snapshot().layouts, [{ id: 'full-score', name: 'Full score' }]);
});

test('a new part can use its own cover or blank pages on inherited custom paper', async t => {
  const source = duet();
  source.xml = source.xml.replace('<part-list>', '<defaults><scaling><millimeters>8</millimeters><tenths>40</tenths></scaling>' +
    '<page-layout><page-height>1400</page-height><page-width>1200</page-width></page-layout></defaults><part-list>');
  source.layouts = [{ id: 'full-score', name: 'Full score', frontMatter: { blankPages: 1 } }];
  const h = await scoreWorkspaceHarness(t, source, undefined, { locale: 'zh-CN' });
  await h.view.whenIdle();
  h.control('Page view').click(); await h.view.whenIdle();
  assert.deepEqual(h.decoration().frontMatter, { blankPages: 1 });
  const fields = open(h, true);
  fields.change('name', '小提琴');
  fields.cover.closest('details')!.open = true;
  assert.equal(fields.form.querySelector<HTMLSelectElement>('[name=layout-paper]')!.value, 'custom');
  assert.equal(fields.blank.value, '0');
  fields.cover.click();
  await fields.save();
  const created = h.editor.snapshot().layouts!;
  assert.equal(h.view.layoutId, created[1]!.id);
  assert.deepEqual(created[1]!.frontMatter, { cover: true });
  assert.equal(created[1]!.page, undefined);
  assert.deepEqual(h.decoration().frontMatter, { cover: true });
  const reopened = open(h);
  reopened.cover.click();
  reopened.change('blank-pages', '2');
  await reopened.save();
  assert.deepEqual(h.editor.snapshot().layouts, [source.layouts[0], { ...created[1], frontMatter: { blankPages: 2 } }]);
  assert.deepEqual(h.decoration().frontMatter, { blankPages: 2 });
  h.control('Undo').click(); await h.view.whenIdle();
  assert.deepEqual(h.editor.snapshot().layouts, created);
});

test('page batches retain each destination’s cover and blank pages and ignore excluded local drafts', async t => {
  const source = duet();
  source.layouts = [
    { id: 'full-score', name: 'Full score', frontMatter: { cover: true } },
    { id: 'violin', name: 'Violin', partIds: ['V'], frontMatter: { blankPages: 2 } },
    { id: 'cello', name: 'Cello', partIds: ['C'] },
  ];
  const h = await scoreWorkspaceHarness(t, source);
  await h.view.whenIdle();
  h.view.element.querySelector<HTMLButtonElement>('[data-layout-id=violin]')!.click();
  await h.view.whenIdle();
  const fields = open(h);
  fields.change('paper', 'letter');
  fields.cover.click();
  fields.change('blank-pages', '3');
  fields.target('full-score').click(); fields.target('cello').click();
  await fields.save();
  const after = h.editor.snapshot();
  assert.equal(after.revision, 1);
  assert.deepEqual(after.layouts!.map(layout => [layout.page?.paper, layout.frontMatter]), [
    ['letter', { cover: true }], ['letter', { cover: true, blankPages: 3 }], ['letter', undefined],
  ]);
  const batch = open(h);
  batch.change('blank-pages', '');
  batch.target('violin').click(); batch.target('full-score').click();
  assert.equal(batch.cover.disabled, true);
  assert.equal(batch.blank.disabled, true);
  batch.change('paper', 'legal');
  await batch.save();
  assert.deepEqual(h.editor.snapshot().layouts!.map(layout => [layout.page?.paper, layout.frontMatter]), [
    ['legal', { cover: true }], ['letter', { cover: true, blankPages: 3 }], ['letter', undefined],
  ]);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.deepEqual(h.editor.snapshot().layouts, after.layouts);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.deepEqual(h.editor.snapshot().layouts, source.layouts);
});
