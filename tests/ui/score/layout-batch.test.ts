import assert from 'node:assert/strict';
import test from 'node:test';
import { createScoreOwnerEditor } from '../../../src/score/editor.js';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { scoreWorkspaceState } from '../../../src/score/workspace-state.js';
import { DEFAULT_SCORE_PAGE, scorePageDimensions } from '../../../src/score/layouts.js';
import { exportScoreOwnerXml, importPortableScore, projectFromLeaf, scoreLayoutView, type ScoreOwnerDocument } from '../../../src/score/project.js';
import type { ScoreDocument, ScorePageSettings, StoredScoreLayout } from '../../../src/score/types.js';
import { resolveScorePageGeometry } from '../../../src/ui/client/notation/layout-rendering.js';
import { scoreWorkspaceHarness } from './support/workspace.js';

const desks: StoredScoreLayout[] = [
  { id: 'violin', name: 'Desk', partIds: ['V'], hiddenWords: [{ annotationId: 'cue-v' }], breaks: [{ target: { kind: 'native', partId: 'V', at: '4' }, kind: 'page' }] },
  { id: 'cello', name: 'Desk', partIds: ['C'], hiddenWords: [{ annotationId: 'cue-c' }], breaks: [{ target: { kind: 'native', partId: 'C', at: '8' }, kind: 'system' }],
    multiMeasureRests: { splitBefore: [{ target: { kind: 'native', partId: 'C', at: '4' } }] } },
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

function exportLayout(document: ScoreOwnerDocument, layout: StoredScoreLayout, original: ScoreOwnerDocument) {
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
  const layout: StoredScoreLayout = {
    ...desks[0]!, name: 'Horn\nin F', partIds: ['C', 'V'],
    breaks: [{ target: { kind: 'native', partId: 'C', at: '4' }, kind: 'system' }, { target: { kind: 'native', partId: 'V', at: '8' }, kind: 'page' }],
    multiMeasureRests: { splitBefore: [{ target: { kind: 'native', partId: 'V', at: '4' } }] },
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
  const edited = { ...written, name: 'Cello cue', partIds: ['C'], page, breaks: [{ target: { kind: 'native', partId: 'C', at: '4' }, kind: 'page' }] };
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

test('reselecting the same authored break and rest split closes the layout form without a history step', async t => {
  const h = await fixture(t);
  await h.choose('cello');
  const before = h.editor.snapshot();
  h.open();
  h.change('break-measure', '3');
  h.change('rest-split-measure', '1');
  assert.equal(h.action('Apply').disabled, false);
  h.action('Apply').click();
  await h.view.whenIdle();

  assert.deepEqual(h.editor.snapshot(), before);
  assert.equal(h.editor.canUndo, false);
  assert.equal(h.editor.canRedo, false);
  assert.equal(h.calls.length, 1);
  assert.equal(h.form(), null);
  assert.equal(h.view.layoutId, 'cello');
});

test('an accepted delayed layout receipt leaves a newly opened form and its draft intact', async t => {
  const h = await fixture(t);
  await h.choose('cello');
  const before = h.editor.snapshot();
  h.open();
  h.change('break-measure', '3');
  const submitted = h.form();
  const reply = Promise.withResolvers<void>();
  h.setReplyGate(reply.promise);
  h.action('Apply').click();
  assert.equal(h.view.element.getAttribute('aria-busy'), 'true');
  submitted.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.equal(h.form(), null);

  let replacement: HTMLFormElement | undefined;
  const observer = new h.dom.window.MutationObserver(() => {
    if (h.view.element.getAttribute('aria-busy') !== 'false') return;
    observer.disconnect();
    h.open();
    replacement = h.form();
    h.change('layout-name', 'New draft');
  });
  observer.observe(h.view.element, { attributes: true, attributeFilter: ['aria-busy'] });
  t.after(() => observer.disconnect());

  reply.resolve();
  await h.view.whenIdle();
  assert.ok(replacement);
  assert.equal(h.form(), replacement);
  assert.equal(h.field('layout-name').value, 'New draft');
  assert.equal(h.dom.window.document.activeElement, h.field('layout-name'));
  assert.deepEqual(h.editor.snapshot(), before);
  assert.equal(h.calls.length, 1);
});

test('deleting the current part layout returns keyboard focus to the Score menu in full score', async t => {
  const h = await fixture(t);
  await h.choose('cello');
  const before = h.editor.snapshot();
  h.open();
  const remove = h.action('Delete layout');
  remove.focus();
  assert.equal(h.dom.window.document.activeElement, remove);
  remove.click();
  await h.view.whenIdle();

  assert.equal(h.editor.snapshot().revision, before.revision + 1);
  assert.deepEqual(h.editor.snapshot().layouts, before.layouts!.filter(layout => layout.id !== 'cello'));
  assert.equal(h.view.element.querySelector('[data-layout-id=cello]'), null);
  assert.equal(h.view.layoutId, 'full-score');
  assert.equal(h.form(), null);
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

function projectWorkspaceHarness(t: test.TestContext, leaf: ScoreDocument, editor: Awaited<ReturnType<typeof createScoreOwnerEditor>>) {
  const workspace = () => scoreWorkspaceState(editor);
  return scoreWorkspaceHarness(t, leaf, undefined, { workspace: workspace(), actions: {
    async edit(edits, revision) { await editor.apply(JSON.parse(JSON.stringify(edits)), revision); return workspace(); },
    async history(direction, revision) { await editor[direction](revision); return workspace(); },
  } });
}

test('layout rows keep dormant targets across page, break and language changes and can relocate or remove them', async t => {
  const leaf = createScoreDocument({ title: 'Rebar', parts: [
    { id: 'P', name: 'Piano', presetId: 'treble-staff' },
    { id: 'Q', name: 'Flute', presetId: 'treble-staff' },
  ], measures: 6, meter: { beats: 4, beatType: 4 } });
  const editor = await createScoreOwnerEditor(projectFromLeaf(leaf));
  const [piano, flute] = inspectScoreDocument(editor.documentView()).parts;
  const partId = piano!.id;
  await editor.apply([{ type: 'set-layout', layout: {
    id: 'full-score', name: 'Full score',
    breaks: [{ partId, measureIndex: 2, kind: 'page' }, { partId, measureIndex: 3, kind: 'system' }],
    multiMeasureRests: { splitBefore: [{ partId, measureIndex: 2 }] },
  } }], 0);
  const saved = editor.layouts[0]!.layout;
  const h = await projectWorkspaceHarness(t, leaf, editor);
  const score = () => new h.dom.window.DOMParser().parseFromString(h.renderedXml(), 'application/xml');
  const breaks = () => Array.from(score().querySelectorAll('print[new-page=yes], print[new-system=yes]'), print => {
    const measure = print.parentElement!;
    return [Array.from(measure.parentElement!.children).indexOf(measure), print.getAttribute('new-page') ? 'page' : 'system'];
  });
  const rests = () => Array.from(score().querySelectorAll('part:first-of-type multiple-rest'), rest => Number(rest.textContent));
  const form = () => h.view.element.querySelector<HTMLFormElement>('.score-layout-properties')!;
  const controls = (name: string) => Array.from(form().querySelectorAll<HTMLSelectElement>(`select[name=${name}]`));
  const action = (label: string) => form().querySelector<HTMLButtonElement>(`button[data-label="${label}"], button[data-icon-label="${label}"]`)!;
  const open = () => h.control('Layout settings…').click();
  function change(select: HTMLSelectElement, value: string) {
    select.value = value;
    select.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  }
  async function apply() {
    const revision = editor.snapshot().revision;
    action('Apply').click();
    await h.view.whenIdle();
    assert.equal(editor.snapshot().revision, revision + 1);
  }
  async function setMeter(beats: number) {
    await editor.apply([{ type: 'set-project-meter', at: '0', groups: [{ beats, beatType: 4 }] }], editor.snapshot().revision);
    await h.view.update(scoreWorkspaceState(editor));
    await h.view.whenIdle();
  }

  await h.view.whenIdle();
  assert.deepEqual(breaks(), [[2, 'page'], [3, 'system']]);
  assert.deepEqual(rests(), [2, 3]);
  await setMeter(3);
  assert.deepEqual(breaks(), [[4, 'system']]);
  const tripleRests = [4, 4];
  assert.deepEqual(rests(), tripleRests);
  open();
  const [dormant, aligned] = controls('break-measure');
  const [split] = controls('rest-split-measure');
  assert.ok(dormant && aligned && split);
  const alignedOriginal = aligned.value;
  assert.match(aligned.selectedOptions[0]!.text, /^4 · Original · .*beat 12$/u);
  assert.match(dormant.selectedOptions[0]!.text!, /Inside a measure.*8/);
  assert.match(split.selectedOptions[0]!.text!, /Inside a measure.*8/);
  assert.equal(dormant.checkValidity(), true);
  assert.equal(split.checkValidity(), true);

  const [part] = controls('break-part');
  change(part!, flute!.id);
  assert.equal(dormant.value, '');
  assert.equal(dormant.checkValidity(), false);
  change(part!, partId);
  assert.equal(dormant.checkValidity(), false);
  const original = Array.from(dormant.options).find(option => /Inside a measure/.test(option.text))!;
  change(dormant, original.value);

  h.dom.window.document.documentElement.lang = 'zh-CN';
  h.view.translate();
  assert.equal(dormant.value, original.value);
  assert.equal(aligned.value, alignedOriginal);
  assert.match(aligned.selectedOptions[0]!.text, /^4 · 原位置 · .*12/u);
  assert.match(dormant.selectedOptions[0]!.text!, /位于小节内.*8/);
  assert.match(split.selectedOptions[0]!.text!, /位于小节内.*8/);

  change(controls('layout-paper')[0]!, 'letter');
  change(controls('break-kind')[1]!, 'page');
  await apply();
  const changed = editor.layouts[0]!.layout;
  assert.deepEqual(changed.breaks, [saved.breaks![0], { ...saved.breaks![1], kind: 'page' }]);
  assert.deepEqual(changed.multiMeasureRests, saved.multiMeasureRests);
  assert.equal(changed.page?.paper, 'letter');
  assert.deepEqual(breaks(), [[4, 'page']]);
  assert.deepEqual(rests(), tripleRests);

  await setMeter(4);
  assert.deepEqual(breaks(), [[2, 'page'], [3, 'page']]);
  open();
  assert.match(controls('break-measure')[0]!.selectedOptions[0]!.text, /^3 · 原位置/u);
  assert.match(controls('rest-split-measure')[0]!.selectedOptions[0]!.text, /^3 · 原位置/u);
  await setMeter(3);
  open();
  change(controls('break-measure')[0]!, '3');
  action('Remove rest split').click();
  await apply();
  assert.deepEqual(breaks(), [[2, 'page'], [4, 'page']]);
  assert.deepEqual(rests(), [2, 2, 4]);
  assert.equal(editor.layouts[0]!.layout.breaks![0]!.target.at, '6');
  assert.deepEqual(editor.layouts[0]!.layout.multiMeasureRests, { splitBefore: [] });
  h.control('Undo').click();
  await h.view.whenIdle();
  assert.deepEqual(editor.layouts[0]!.layout, changed);
  assert.deepEqual(breaks(), [[4, 'page']]);
  assert.deepEqual(rests(), tripleRests);
});

async function repeatLayoutEditor() {
  const initial = createScoreDocument({ title: 'Repeat', parts: [{ id: 'P', name: 'Piano', presetId: 'treble-staff' }],
    measures: 6, meter: { beats: 4, beatType: 4 } });
  const leaf = importScoreDocument(initial.xml
    .replace('<measure number="1">', '<measure number="1"><barline location="left"><repeat direction="forward"/></barline>')
    .replace(/(<measure number="2">[\s\S]*?)(<\/measure>)/u, '$1<barline location="right"><repeat direction="backward"/></barline>$2'));
  const editor = await createScoreOwnerEditor({ format: 'score-project', version: 3, revision: 0, title: 'Repeat',
    sources: [{ id: 's', document: leaf }], occurrences: [{ id: 'o', sourceId: 's', sourceStart: '0', sourceEnd: '15' }] });
  const partId = inspectScoreDocument(editor.documentView()).parts[0]!.id;
  return { leaf, editor, partId };
}

test('authored rows for two repeat passes stay independently editable at one printed bar', async t => {
  const { leaf, editor, partId } = await repeatLayoutEditor();
  await editor.apply([{ type: 'set-layout', layout: {
    id: 'full-score', name: 'Full score',
    breaks: [{ kind: 'system', partId, measureIndex: 1 }, { kind: 'page', partId, measureIndex: 3 }],
  } }], 0);
  const unfolded = editor.layouts[0]!;
  await editor.apply([{ type: 'set-occurrence-window', occurrenceId: 'o', sourceStart: null, sourceEnd: null }], 1);
  const h = await projectWorkspaceHarness(t, leaf, editor);
  await h.view.whenIdle();
  const printCount = (kind: string) => new h.dom.window.DOMParser().parseFromString(h.renderedXml(), 'application/xml')
    .querySelectorAll(`print[new-${kind}=yes]`).length;
  assert.equal(printCount('system'), 0);
  assert.equal(printCount('page'), 1);

  h.control('Layout settings…').click();
  const form = h.view.element.querySelector<HTMLFormElement>('.score-layout-properties')!;
  const choices = Array.from(form.querySelectorAll<HTMLSelectElement>('[name=break-measure]'));
  assert.equal(choices.length, 2);
  assert.match(choices[0]!.selectedOptions[0]!.text, /^2 · .*beat 4$/u);
  assert.match(choices[1]!.selectedOptions[0]!.text, /^2 · .*pass 2$/u);
  choices[1]!.closest('.score-layout-fields')!.querySelector<HTMLButtonElement>('button[data-icon-label="Remove break"]')!.click();
  form.requestSubmit();
  await h.view.whenIdle();
  assert.deepEqual(editor.layouts[0]!.layout.breaks, [unfolded.layout.breaks![0]]);
  assert.equal(printCount('system'), 1);
  assert.equal(printCount('page'), 0);

  h.control('Undo').click();
  await h.view.whenIdle();
  assert.deepEqual(editor.layouts[0]!.layout.breaks, unfolded.layout.breaks);
  await editor.apply([{ type: 'set-occurrence-window', occurrenceId: 'o', sourceStart: '0', sourceEnd: '15' }], 4);
  await h.view.update(scoreWorkspaceState(editor));
  await h.view.whenIdle();
  assert.deepEqual(editor.layouts[0]!.positions, unfolded.positions);
  assert.equal(printCount('system'), 1);
  assert.equal(printCount('page'), 1);
});

test('a single saved later-pass break and rest split can move to the first pass of their displayed bar', async t => {
  const { leaf, editor, partId } = await repeatLayoutEditor();
  await editor.apply([{ type: 'set-layout', layout: {
    id: 'full-score', name: 'Full score',
    breaks: [{ kind: 'page', partId, measureIndex: 3 }],
    multiMeasureRests: { splitBefore: [{ partId, measureIndex: 3 }] },
  } }], 0);
  const later = editor.layouts[0]!;
  assert.equal(later.positions.breaks[0]!.measureIndex, 3);
  assert.equal(later.positions.splitBefore[0]!.measureIndex, 3);
  const [laterBreak] = later.layout.breaks!;
  const [laterSplit] = later.layout.multiMeasureRests!.splitBefore;
  assert.ok(laterBreak?.target.kind === 'occurrence' && laterBreak.target.writtenPass === 1);
  assert.deepEqual(laterSplit!.target, laterBreak.target);
  await editor.apply([{ type: 'set-occurrence-window', occurrenceId: 'o', sourceStart: null, sourceEnd: null }], 1);
  const folded = editor.layouts[0]!;
  assert.equal(folded.positions.breaks[0]!.measureIndex, 1);
  assert.equal(folded.positions.splitBefore[0]!.measureIndex, 1);
  const h = await projectWorkspaceHarness(t, leaf, editor);
  await h.view.whenIdle();

  const open = () => h.control('Layout settings…').click();
  const form = () => h.view.element.querySelector<HTMLFormElement>('.score-layout-properties')!;
  const field = (name: string) => form().querySelector<HTMLSelectElement>(`select[name=${name}]`)!;
  const submit = () => form().querySelector<HTMLButtonElement>('button[data-label=Apply]')!;
  const change = (name: string, value: string) => {
    const select = field(name);
    select.value = value;
    select.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  };
  open();
  change('layout-paper', 'letter');
  submit().click();
  await h.view.whenIdle();
  const withPage = editor.layouts[0]!.layout;
  assert.deepEqual(withPage.breaks, folded.layout.breaks);
  assert.deepEqual(withPage.multiMeasureRests, folded.layout.multiMeasureRests);
  assert.equal(withPage.page?.paper, 'letter');

  open();
  assert.equal(submit().disabled, true);
  change('break-measure', '3');
  change('break-measure', '2');
  change('rest-split-measure', '2');
  change('rest-split-measure', '1');
  assert.equal(submit().disabled, false);
  h.dom.window.document.documentElement.lang = 'zh-CN';
  h.view.translate();
  assert.equal(field('break-measure').value, '2');
  assert.equal(field('rest-split-measure').value, '1');
  submit().click();
  await h.view.whenIdle();

  const { writtenPass: _later, ...firstPass } = laterBreak.target;
  const retargeted = editor.layouts[0]!.layout;
  assert.deepEqual(retargeted.breaks, [{ kind: 'page', target: firstPass }]);
  assert.deepEqual(retargeted.multiMeasureRests, { splitBefore: [{ target: firstPass }] });
  await editor.apply([{ type: 'set-occurrence-window', occurrenceId: 'o', sourceStart: '0', sourceEnd: '15' }], 4);
  await h.view.update(scoreWorkspaceState(editor));
  await h.view.whenIdle();
  const expanded = editor.layouts[0]!;
  assert.equal(expanded.positions.breaks[0]!.measureIndex, 1);
  assert.equal(expanded.positions.splitBefore[0]!.measureIndex, 1);
  const xml = new h.dom.window.DOMParser().parseFromString(h.renderedXml(), 'application/xml');
  const measures = Array.from(xml.querySelectorAll('part measure'));
  const printed = measures.flatMap((measure, index) => measure.querySelector('print[new-page=yes]') ? [index] : []);
  assert.deepEqual(printed, [1]);
});
