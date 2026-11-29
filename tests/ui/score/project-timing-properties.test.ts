import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { createScoreDocument, indexScoreView } from '../../../src/score/document.js';
import { createScoreOwnerEditor } from '../../../src/score/editor.js';
import { scoreWorkspaceState } from '../../../src/score/workspace-state.js';
import type * as Properties from '../../../src/ui/client/score/project-timing-properties.js';

const script = (await build({ entryPoints: ['src/ui/client/score/project-timing-properties.ts'], bundle: true, platform: 'browser', format: 'iife', globalName: 'Properties', write: false })).outputFiles[0]!.text;
async function harness(t: test.TestContext) {
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only' });
  dom.window.eval(script + '\nglobalThis.properties = Properties;');
  const properties = (dom.window as unknown as { properties: typeof Properties }).properties;
  const editor = await createScoreOwnerEditor(createScoreDocument({ title: 'Timing', parts: [{ id: 'P1', name: 'Piano', presetId: 'treble-staff' }], measures: 4, meter: { beats: 4, beatType: 4 } }));
  let form: ReturnType<typeof Properties.createProjectTimingProperties>;
  let submitted = Promise.resolve();
  function open(category: Properties.ProjectTimingTarget['kind'], id?: string) {
    form?.dispose(); const state = scoreWorkspaceState(editor);
    const target = properties.projectTimingTargets(state.timing, state.timingGlyphs, indexScoreView(state.document, editor.isProject).view).find(target => target.id === id);
    form = properties.createProjectTimingProperties({ category, target, at: '0', onCancel() {}, onReload() {}, onSubmit() {
      submitted = editor.apply(JSON.parse(JSON.stringify(form.edits())), editor.snapshot().revision).then(() => {});
    } });
    dom.window.document.body.append(form.element); return form;
  }
  function field<T extends HTMLElement>(name: string) { return form.element.querySelector<T>(`[name="project-timing-${name}"]`)!; }
  function click(label: string) { form.element.querySelector<HTMLButtonElement>(`button[data-label="${label}"]`)!.click(); }
  async function apply() { click('Apply'); await submitted; }
  t.after(() => { form?.dispose(); dom.window.close(); });
  return { dom, editor, open, field, click, apply };
}

test('project meter controls remove an invalid group, preserve pickup and move the authored event', async t => {
  const h = await harness(t), form = h.open('project-meter');
  h.field<HTMLInputElement>('beats').value = '3'; h.field<HTMLInputElement>('pickup').value = '1';
  h.click('Add group');
  const added = form.element.querySelectorAll<HTMLInputElement>('[name=project-timing-beats]')[1]!;
  added.value = ''; added.closest('.score-property-group')!.querySelector<HTMLButtonElement>('button')!.click();
  await h.apply();
  const event = h.editor.timing!.meter![0]!;
  assert.deepEqual(event.groups, [{ beats: 3, beatType: 4 }]); assert.equal(event.pickup, '1');
  h.open('project-meter', event.id); assert.equal(h.field<HTMLInputElement>('pickup').value, '1');
  h.field<HTMLInputElement>('at').value = '4'; h.field<HTMLInputElement>('at').dispatchEvent(new h.dom.window.Event('input', { bubbles: true })); await h.apply();
  assert.equal(h.editor.timing!.meter!.find(value => value.id === event.id)!.firstBarLength, '1');
  h.open('project-meter', event.id); assert.equal(h.field<HTMLInputElement>('pickup').value, '1');
  h.field<HTMLInputElement>('at').value = '0'; h.field<HTMLInputElement>('at').dispatchEvent(new h.dom.window.Event('input', { bubbles: true })); await h.apply();
  assert.equal(h.editor.timing!.meter!.find(value => value.id === event.id)!.pickup, '1');
  h.open('project-meter', event.id);
  h.field<HTMLInputElement>('pickup').value = ''; await h.apply();
  assert.equal(h.editor.timing!.meter![0]!.pickup, undefined);
  h.open('project-meter', event.id); const at = h.field<HTMLInputElement>('at'); at.value = '4'; at.dispatchEvent(new h.dom.window.Event('input', { bubbles: true })); await h.apply();
  assert.equal(h.editor.timing!.meter!.find(value => value.id === event.id)!.at, '4');
  await h.editor.undo(h.editor.snapshot().revision); assert.equal(h.editor.timing!.meter!.find(value => value.id === event.id)!.at, '0');
});

test('tempo properties retain ramp endpoints and can turn a ramp into a step with stale draft protection', async t => {
  const h = await harness(t); h.open('project-tempo');
  h.field<HTMLInputElement>('bpm').value = '60';
  const gradual = h.field<HTMLInputElement>('gradual'); gradual.checked = true; gradual.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  h.field<HTMLInputElement>('end').value = '7/2'; h.field<HTMLInputElement>('end-bpm').value = '96'; await h.apply();
  const event = h.editor.timing!.tempo![0]!; assert.deepEqual(event.ramp, { endAt: '7/2', endBpm: 96 });
  const form = h.open('project-tempo', event.id); assert.equal(h.field<HTMLInputElement>('end').value, '7/2');
  h.field<HTMLInputElement>('gradual').checked = false; h.field<HTMLInputElement>('gradual').dispatchEvent(new h.dom.window.Event('change', { bubbles: true }));
  h.field<HTMLInputElement>('end-bpm').value = ''; await h.apply(); assert.equal(h.editor.timing!.tempo![0]!.ramp, undefined);
  h.field<HTMLInputElement>('bpm').value = '110'; form.invalidate(); assert.deepEqual(Array.from(form.edits()), []);
});
