import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import type { ScoreClef } from '../../../src/score/clefs.js';
import type { createClefProperties } from '../../../src/ui/client/score/clef-properties.js';

const bundle = (await build({
  entryPoints: ['src/ui/client/score/clef-properties.ts'],
  bundle: true, platform: 'browser', format: 'iife', globalName: 'ClefProperties', write: false,
})).outputFiles[0]!.text;

test('clef properties keep a staff without an explicit clef and block pending submits', t => {
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const { document, Event } = dom.window;
  const create = dom.window.eval(bundle + '\nClefProperties.createClefProperties;') as typeof createClefProperties;
  const submitted: ScoreClef[] = [];
  let canceled = false;
  const panel = create({
    current: undefined,
    labels: {
      t: text => text,
      field(label, input) {
        const field = document.createElement('label');
        field.append(label, input);
        return field;
      },
      button(label) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        return button;
      },
    },
    onSubmit(clef) { submitted.push(clef); },
    onCancel() { canceled = true; },
  });
  const { element } = panel;
  document.body.append(element);
  const select = element.querySelector('select')!;
  const apply = element.querySelector<HTMLButtonElement>('button[type=submit]')!;
  const cancel = element.querySelector<HTMLButtonElement>('button[type=button]')!;
  const submit = () => element.dispatchEvent(new Event('submit', { cancelable: true }));
  panel.focus();
  assert.equal(document.activeElement, select);
  assert.equal(apply.disabled, true);
  submit();
  select.value = 'treble';
  select.dispatchEvent(new Event('change'));
  assert.equal(apply.disabled, false);

  panel.setBusy(true);
  assert.equal(select.disabled, true);
  assert.equal(apply.disabled, true);
  submit();
  cancel.click();
  assert.deepEqual(submitted, []);
  assert.equal(canceled, false);

  panel.setBusy(false);
  apply.click();
  assert.deepEqual(submitted, ['treble']);
  cancel.click();
  assert.equal(canceled, true);
  panel.dispose();
  assert.equal(document.contains(element), false);
});


test('initial clef fields edit line and octave independently and preserve an imported unsupported octave until explicitly chosen', t => {
  const dom = new JSDOM('<!doctype html><body></body>',{runScripts:'outside-only'});
  t.after(()=>dom.window.close());
  const {document,Event} = dom.window;
  const create = dom.window.eval(bundle+'\nClefProperties.createClefProperties;') as typeof createClefProperties;
  const submitted: [ScoreClef,number|undefined][] = [];
  const labels = {t:(text:string,values:Record<string,string>={})=>Object.entries(values).reduce((s,[key,value])=>s.replaceAll(`{${key}}`,value),text),
    field(label:string,input:HTMLElement) {const node=document.createElement('label');node.append(label,input);return node;},
    button(label:string) {const node=document.createElement('button');node.type='button';node.textContent=label;return node;}};
  for (const raw of ['-2','7']) {
    const panel=create({current:{sign:'G',line:'3',octaveChange:raw},labels,onSubmit:(clef,octave)=>submitted.push([clef,octave]),onCancel(){}});
    document.body.append(panel.element);
    const clef=panel.element.querySelector<HTMLSelectElement>('[name=clef]')!;
    const octave=panel.element.querySelector<HTMLSelectElement>('[name=clef-octave]')!;
    const apply=panel.element.querySelector<HTMLButtonElement>('[type=submit]')!;
    assert.equal(clef.value,'G3'); assert.equal(octave.value,raw==='7'?'':raw); assert.equal(apply.disabled,true);
    clef.value='F2';clef.dispatchEvent(new Event('change'));apply.click();
    assert.deepEqual(submitted.at(-1),['F2',undefined]);
    clef.value='G3';clef.dispatchEvent(new Event('change'));
    octave.value='0';octave.dispatchEvent(new Event('change'));apply.click();
    assert.deepEqual(submitted.at(-1),['G3',0]);
    panel.setBusy(true); assert.equal(octave.disabled,true);
    panel.dispose();
  }
});
