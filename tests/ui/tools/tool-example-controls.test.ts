import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { JSDOM, VirtualConsole } from 'jsdom';
import type { ToolDefinition } from '../../../src/tools/contracts.js';
import type { InteractiveToolState } from '../../../src/tools/author-contract.js';
import { waitForCondition } from '../support/chat-dialog.test-harness.js';

for (const example of ['chord', 'transform']) test(`${example} authored controls remain usable across result and locale updates`, async () => {
  const definition = JSON.parse(await readFile(new URL(`./fixtures/${example}.json`, import.meta.url), 'utf8')) as ToolDefinition;
  const errors: Error[] = [];
  const console = new VirtualConsole(); console.on('jsdomError', error => errors.push(error));
  let listener: ((value: InteractiveToolState) => void) | undefined;
  let runs = 0;
  let state: InteractiveToolState = { locale: 'zh-CN', tool: { id: 'tool-example', name: definition.name, version: { groupId: 'group-example', number: 1 } },
    input: null, parameters: definition.defaults, seed: 0, status: 'idle' };
  const clone = () => JSON.parse(JSON.stringify(state)) as InteractiveToolState;
  const dom = new JSDOM(definition.html, { runScripts: 'dangerously', virtualConsole: console, beforeParse(window) {
    Object.defineProperty(window, 'LiveSmithTool', { value: {
      ui: { mountMidiPreview: () => ({ element: window.document.createElement('div'), dispose() {} }) },
      ready: async () => clone(), onStateChange: (next: typeof listener) => { listener = next; },
      setParameters: async (parameters: InteractiveToolState['parameters']) => { state = { ...state, parameters }; listener?.(clone()); return clone(); },
      run: async () => {
        runs++;
        state = { ...state, status: 'ready', result: { resultId: `result-${runs}`, input: null, parameters: state.parameters, seed: 0,
          midiFile: { version: 1, ticksPerQuarterNote: 960, globalEvents: [] }, output: { durationBeats: 4, tracks: [{ name: 'Piano', channel: 1, notes: [{ pitch: 60, startTime: 0, duration: 1, velocity: 90 }] }] } } };
        listener?.(clone()); return state.result;
      },
    } });
  } });
  try {
    await waitForCondition(() => Boolean(listener), 'Example did not initialize');
    const id = example === 'chord' ? 'octave' : 'transpose';
    const control = dom.window.document.getElementById(id) as HTMLInputElement;
    const value = example === 'chord' ? 4 : 12;
    control.value = String(value);
    control.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    control.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    await waitForCondition(() => runs === 1, 'Control did not regenerate the MIDI');
    assert.equal(state.parameters[id], value);
    assert.equal(control.value, String(value));
    state = { ...state, locale: 'en' }; listener!(clone());
    assert.equal(control.value, String(value));
    assert.equal(dom.window.document.getElementById('summary')!.textContent, '');
    assert.deepEqual(errors, []);
  } finally { dom.window.close(); }
});
