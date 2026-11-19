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
