import assert from 'node:assert/strict';
import test from 'node:test';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { DEFAULT_SCORE_PAGE, scorePageDimensions } from '../../../src/score/layouts.js';
import { exportScoreOwnerXml, importPortableScore, scoreLayoutView, type ScoreOwnerDocument } from '../../../src/score/project.js';
import type { ScoreLayout, ScorePageSettings } from '../../../src/score/types.js';
import { resolveScorePageGeometry } from '../../../src/ui/client/notation/layout-rendering.js';
import { scoreWorkspaceHarness } from './support/workspace.js';

const desks: ScoreLayout[] = [
  { id: 'violin', name: 'Desk', partIds: ['V'], hiddenWords: [{ annotationId: 'cue-v' }], breaks: [{ partId: 'V', measureIndex: 1, kind: 'page' }] },
  { id: 'cello', name: 'Desk', partIds: ['C'], hiddenWords: [{ annotationId: 'cue-c' }], breaks: [{ partId: 'C', measureIndex: 2, kind: 'system' }],
    multiMeasureRests: { splitBefore: [{ partId: 'C', measureIndex: 1 }] } },
  { id: 'flute', name: 'Flute', partIds: ['F'], page: { ...DEFAULT_SCORE_PAGE, paper: 'legal' } },
];

async function fixture(t: test.TestContext, width = 1050, layouts = desks) {
  const created = createScoreDocument({ title: 'Trio', parts: [
    { id: 'V', name: 'Violin', presetId: 'treble-staff' }, { id: 'C', name: 'Cello', presetId: 'bass-staff' }, { id: 'F', name: 'Flute', presetId: 'treble-staff' },
  ], measures: 3, meter: { beats: 4, beatType: 4 } });
  const xml = created.xml
    .replace('<part-list>', `<defaults><scaling><millimeters>8</millimeters><tenths>40</tenths></scaling><page-layout><page-height>1485</page-height><page-width>${width}</page-width><page-margins type="both"><left-margin>65</left-margin><right-margin>90</right-margin><top-margin>80</top-margin><bottom-margin>70</bottom-margin></page-margins></page-layout><system-layout><system-margins><left-margin>0</left-margin><right-margin>0</right-margin></system-margins><system-distance>55</system-distance></system-layout></defaults><part-list>`)
    .replaceAll('<rest measure="yes"/>', '<pitch><step>C</step><octave>4</octave></pitch>')
    .replace(/(<part id="([VC])">.*?<\/attributes>)/g, (_, attributes: string, id: string) =>
      attributes + `<direction><direction-type><words id="cue-${id.toLowerCase()}">Quietly</words></direction-type></direction>`);
  const initial = importScoreDocument(xml);
  const h = await scoreWorkspaceHarness(t, { ...initial, ...(layouts.length ? { layouts } : {}) });
  const form = () => h.view.element.querySelector<HTMLFormElement>('.score-layout-properties')!;
  const field = (name: string) => form().querySelector<HTMLInputElement>(`[name="${name}"]`)!;
  const target = (id: string) => form().querySelector<HTMLInputElement>(`[name=layout-target][value="${id}"]`)!;
  const action = (label: string) => form().querySelector<HTMLButtonElement>(`button[data-label="${label}"]`)!;
  const change = (name: string, value: string) => {
    field(name).value = value;
    field(name).dispatchEvent(new h.dom.window.Event('input', { bubbles: true }));
  };
  const choose = async (id: string) => {
    h.view.element.querySelector<HTMLButtonElement>(`[data-layout-id="${id}"]`)!.click();
    await h.view.whenIdle();
  };
  const targets = () => form().querySelector<HTMLElement>('summary[data-label="Apply page settings to…"]');
  const open = () => h.control('Layout settings…').click();
  const scoreMenu = h.view.element.querySelector('[role=menu][aria-label=Score]')!.previousElementSibling;
  await h.view.whenIdle();
  return { ...h, form, field, target, action, change, choose, targets, open, scoreMenu };
}

function assertGeometry(xml: string, page: ScorePageSettings) {
  const expected = { ...scorePageDimensions(page), staffSize: page.staffSize, systemDistance: page.systemDistance };
  const geometry = resolveScorePageGeometry(xml);
  for (const key of ['width', 'height', 'staffSize', 'systemDistance'] as const)
    assert.ok(Math.abs(geometry[key] - expected[key]) < 1e-8, key);
  for (const side of ['top', 'right', 'bottom', 'left'] as const)
    assert.ok(Math.abs(geometry.margins[side] - page.margins[side]) < 1e-8, side);
}

function exportLayout(document: ScoreOwnerDocument, layout: ScoreLayout, original: ScoreOwnerDocument) {
  const projected = scoreLayoutView(document, layout.id);
  const xml = exportScoreOwnerXml(document, layout.id);
  assertGeometry(projected.xml, layout.page!);
  assertGeometry(xml, layout.page!);
  const result = inspectScoreDocument({ xml });
  assert.deepEqual(result.parts.map(part => part.id), layout.partIds);
  const before = inspectScoreDocument({ xml: exportScoreOwnerXml(original, layout.id) });
  assert.deepEqual(result.notes, before.notes);
  assert.deepEqual(result.annotations, before.annotations);
  assert.deepEqual(result.declarations, before.declarations);
  const { hiddenWords: _hiddenWords, ...portableLayout } = layout;
  assert.deepEqual(importPortableScore(importScoreDocument(xml)).layouts, [portableLayout]);
}

test('the layout form applies edited page settings to checked parts in one history step', async t => {
  const h = await fixture(t);
  const before = h.editor.snapshot();
  await h.choose('violin'); h.open();
  assert.equal(h.dom.window.document.activeElement, h.field('layout-name'));
  assert.equal(h.target('violin').checked, true);
  assert.equal(h.target('cello').checked, false);
  assert.equal(h.action('Apply').disabled, true);
  assert.notEqual(h.target('violin').labels![0]!.textContent, h.target('cello').labels![0]!.textContent);
  assert.equal(h.targets()?.parentElement?.hasAttribute('open'), false);
  h.targets()?.click();
  h.target('cello').click();
  h.change('layout-paper', 'a3');
  h.change('layout-orientation', 'landscape');
  h.change('layout-left', '21');
  h.change('layout-staff-size', '5.5');
  h.change('layout-system-distance', '18');
  const page: ScorePageSettings = { paper: 'a3', orientation: 'landscape', margins: { top: 16, right: 18, bottom: 14, left: 21 }, staffSize: 5.5, systemDistance: 18 };
  h.action('Apply').focus(); h.action('Apply').click(); await h.view.whenIdle();

  const after = h.editor.snapshot();
  const chosen = desks.slice(0, 2).map(layout => ({ ...layout, page }));
  assert.equal(after.revision, before.revision + 1);
  assert.equal(h.calls.length, 1);
  assert.deepEqual(Array.from(h.calls[0]!.edits, edit => edit.type === 'set-layout' && edit.layout.id), ['violin', 'cello']);
  assert.deepEqual(after.layouts, [...chosen, desks[2]]);
  assert.equal(after.xml, before.xml);
  assert.equal(h.form(), null);
  assert.equal(h.dom.window.document.activeElement, h.scoreMenu);
  assert.equal(h.view.layoutId, 'violin');
  for (const layout of chosen) exportLayout(after, layout, before);
  for (const id of ['full-score', 'flute']) assert.equal(scoreLayoutView(after, id).xml, scoreLayoutView(before, id).xml);

  h.control('Undo').click(); await h.view.whenIdle();
  assert.deepEqual(h.editor.snapshot().layouts, before.layouts);
  h.control('Redo').click(); await h.view.whenIdle();
  assert.deepEqual(h.editor.snapshot().layouts, after.layouts);
  await h.choose('cello'); h.open(); h.change('layout-bottom', '17'); h.action('Apply').click(); await h.view.whenIdle();
  const [violin, cello] = h.editor.snapshot().layouts!;
  assert.deepEqual(violin!.page, page);
  assert.deepEqual(cello!.page, { ...page, margins: { ...page.margins, bottom: 17 } });
  assert.equal(h.calls.at(-1)!.edits.length, 1);
});

test('page-only batches preserve stored local values and reverting a local control clears the change', async t => {
  const layout: ScoreLayout = {
    ...desks[0]!, name: 'Horn\nin F', partIds: ['C', 'V'],
    breaks: [{ partId: 'C', measureIndex: 1, kind: 'system' }, { partId: 'V', measureIndex: 2, kind: 'page' }],
    multiMeasureRests: { splitBefore: [{ partId: 'V', measureIndex: 1 }] },
  };
  const h = await fixture(t, 1050, [layout, ...desks.slice(1)]);
  const before = h.editor.snapshot();
  await h.choose(layout.id); h.open();
  const projectedName = h.field('layout-name').value;
  assert.equal(projectedName, 'Hornin F');
  assert.equal(h.action('Apply').disabled, true);
  const violin = () => h.form().querySelector<HTMLInputElement>('[name=layout-part][value=V]')!;
  h.change('layout-name', 'Temporary name');
  assert.equal(h.action('Apply').disabled, false);
  h.change('layout-name', projectedName);
  violin().click(); violin().click();
  h.change('break-kind', 'page'); h.change('break-kind', 'system');
  h.field('layout-custom-breaks').click(); h.field('layout-custom-breaks').click();
  h.field('layout-multi-rests').click(); h.field('layout-multi-rests').click();
  assert.equal(h.action('Apply').disabled, true);
  assert.deepEqual(h.editor.snapshot(), before);

  h.targets()?.click(); h.target('cello').click();
  h.change('layout-left', '19');
  h.action('Apply').click(); await h.view.whenIdle();
  const after = h.editor.snapshot();
  const page: ScorePageSettings = {
    paper: 'a4', orientation: 'portrait', margins: { top: 16, right: 18, bottom: 14, left: 19 }, staffSize: 8, systemDistance: 11,
  };
  assert.equal(after.revision, before.revision + 1);
  assert.deepEqual(after.layouts, [{ ...layout, page }, { ...desks[1], page }, desks[2]]);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.deepEqual(h.editor.snapshot().layouts, before.layouts);
  h.control('Redo').click(); await h.view.whenIdle();
  assert.deepEqual(h.editor.snapshot().layouts, after.layouts);

  h.open();
  h.change('layout-name', 'Cello cue');
  violin().click();
  h.change('break-kind', 'page');
  h.field('layout-multi-rests').click();
  h.action('Apply').click(); await h.view.whenIdle();
  const { multiMeasureRests: _rests, ...written } = layout;
  const edited = { ...written, name: 'Cello cue', partIds: ['C'], page, breaks: [{ partId: 'C', measureIndex: 1, kind: 'page' }] };
  assert.deepEqual(h.editor.snapshot().layouts, [edited, { ...desks[1], page }, desks[2]]);
  h.open(); h.action('Use document page settings').click();
  h.action('Apply').click(); await h.view.whenIdle();
  const { page: _page, ...inherited } = edited;
  assert.deepEqual(h.editor.snapshot().layouts, [inherited, { ...desks[1], page }, desks[2]]);
});

test('an inherited page can be saved into other layouts with its source excluded', async t => {
  const h = await fixture(t);
  await h.choose('violin'); h.open(); h.targets()?.click();
  h.target('violin').click();
  assert.equal(h.action('Apply').disabled, true);
  assert.equal(h.field('layout-name').disabled, true);
  h.target('full-score').click();
  h.target('cello').click();
  assert.equal(h.action('Apply').disabled, false);

  const before = h.editor.snapshot();
  const expected: ScorePageSettings = { paper: 'a4', orientation: 'portrait', margins: { top: 16, right: 18, bottom: 14, left: 13 }, staffSize: 8, systemDistance: 11 };
  h.action('Apply').click(); await h.view.whenIdle();
  const after = h.editor.snapshot();
  assert.deepEqual(after.layouts, [desks[0], { ...desks[1], page: expected }, desks[2], { id: 'full-score', name: 'Full score', page: expected }]);
  assert.deepEqual(Array.from(h.calls[0]!.edits, edit => edit.type === 'set-layout' && edit.layout.id), ['full-score', 'cello']);
  assert.equal(scoreLayoutView(after, 'violin').xml, scoreLayoutView(before, 'violin').xml);
  assertGeometry(exportScoreOwnerXml(after), expected);
  assert.deepEqual(importPortableScore(importScoreDocument(exportScoreOwnerXml(after))).layouts, after.layouts);
  assert.equal(h.view.layoutId, 'violin');

  h.open(); h.targets()?.click(); h.target('cello').click();
  h.change('layout-paper', 'letter');
  h.target('cello').focus();
  h.target('cello').dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.deepEqual(h.editor.snapshot(), after);
  assert.equal(h.dom.window.document.activeElement, h.scoreMenu);
});

test('a removed target invalidates the captured batch and its pending form', async t => {
  const h = await fixture(t);
  h.open(); h.targets()?.click(); h.target('cello').click(); h.change('layout-paper', 'letter');
  const old = h.editor.snapshot(), pendingForm = h.form();
  const gate = Promise.withResolvers<void>();
  h.setGate(gate.promise);
  h.action('Apply').click();
  assert.equal(h.calls[0]!.revision, old.revision);

  await h.editor.apply([{ type: 'remove-layout', layoutId: 'cello' }], old.revision);
  const current = h.editor.snapshot();
  h.view.update(h.snapshot());
  assert.equal(h.form(), null);
  const outside = h.dom.window.document.createElement('button');
  h.dom.window.document.body.append(outside); outside.focus();
  pendingForm.dispatchEvent(new h.dom.window.Event('submit', { bubbles: true, cancelable: true }));
  gate.resolve();
  await h.view.whenIdle();
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.editor.snapshot(), current);
  assert.equal(h.dom.window.document.activeElement, outside);
  h.control('Undo').click(); await h.view.whenIdle();
  assert.deepEqual(h.editor.snapshot().layouts, old.layouts);
});

test('custom imported paper keeps its existing contract and one-layout scores skip the picker', async t => {
  const h = await fixture(t, 1200);
  h.open(); h.targets()?.click();
  assert.equal(h.field('layout-paper').value, 'custom');
  h.target('cello').click();
  assert.equal(h.action('Apply').disabled, true);
  assert.ok(h.form().querySelector('[role=status]:not([hidden])'));
  h.change('layout-paper', 'letter');
  assert.equal(h.action('Apply').disabled, false);
  assert.equal(h.form().querySelector('[role=status]:not([hidden])'), null);
  h.action('Cancel').click();

  const single = await fixture(t, 1050, []);
  single.open();
  assert.equal(single.targets(), null);
  single.change('layout-paper', 'legal');
  single.action('Apply').click(); await single.view.whenIdle();
  assert.deepEqual(single.editor.snapshot().layouts?.map(layout => [layout.id, layout.page?.paper]), [['full-score', 'legal']]);
});
