import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM, VirtualConsole } from 'jsdom';
import { WebSocket } from 'ws';
import { interactiveWindowFixture } from '../../app/tools/support/window-fixture.js';
import { waitForCondition as wait } from '../support/chat-dialog.test-harness.js';
import type { InteractiveToolUiSdk } from '../../../src/tools/author-contract.js';
import { listToolPresets, readToolPreset } from '../../../src/storage/tool-artifacts.js';

const waitForCondition = (condition: () => boolean) => wait(condition, 'Tool state did not update');

async function setup(t: test.TestContext, systemLocale = false) {
  const fixture = await interactiveWindowFixture(t);
  if (systemLocale) fixture.state.updateLanguage('system');
  const errors: Error[] = [];
  const console = new VirtualConsole(); console.on('jsdomError', error => errors.push(error));
  const html = await (await fetch(fixture.bridge.url)).text();
  const dom = new JSDOM(html, { url: fixture.bridge.url, runScripts: 'dangerously', virtualConsole: console, beforeParse(window) {
    Object.defineProperty(window.navigator, 'languages', { value: ['zh-CN'] });
    window.WebSocket = class extends WebSocket { constructor(url: string | URL) { super(String(url), { origin: new URL(fixture.bridge.url).origin }); } } as unknown as typeof window.WebSocket;
  } });
  t.after(async () => { dom.window.dispatchEvent(new dom.window.Event('pagehide')); dom.window.close(); });
  await fixture.bridge.ready;
  await waitForCondition(() => dom.window.document.getElementById('toolName')?.textContent === fixture.tool.label);
  const button = (id: string) => dom.window.document.getElementById(id) as HTMLButtonElement;
  return { fixture, dom, button, errors };
}

test('real tool document uses events for preview, preserves input focus across state changes, saves and reopens saved output', async t => {
  const { fixture, dom, button, errors } = await setup(t);
  button('run').click();
  await waitForCondition(() => !button('save').disabled);
  assert.ok(dom.window.document.querySelectorAll('.piano-roll-note').length > 0);
  const name = dom.window.document.getElementById('presetName') as HTMLInputElement; name.value = 'My groove'; name.focus();
  button('savePreset').click();
  await waitForCondition(() => [...dom.window.document.querySelectorAll('#preset option')].some(option => option.textContent === 'My groove'));
  assert.equal(dom.window.document.activeElement, name);
  button('save').click(); await waitForCondition(() => !dom.window.document.getElementById('export')!.hidden);
  assert.equal(fixture.state.snapshot().status, 'saved');
  const versions = dom.window.document.getElementById('version') as HTMLSelectElement;
  versions.value = [...versions.options].find(option => option.value !== fixture.tool.id)!.value;
  versions.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => fixture.state.snapshot().tool.id !== fixture.tool.id);
  assert.equal(fixture.state.snapshot().result, undefined);
  await waitForCondition(() => button('save').disabled);
  assert.deepEqual(errors, []);
});

test('the preset picker creates, updates, applies and removes exact snapshots through real window storage', async t => {
  const { fixture, dom, button, errors } = await setup(t, true);
  const field = <T extends HTMLElement>(id: string) => dom.window.document.getElementById(id) as T;
  const preset = field<HTMLSelectElement>('preset');
  const name = field<HTMLInputElement>('presetName');
  const seed = field<HTMLInputElement>('seed');
  const change = (element: HTMLInputElement | HTMLSelectElement, value: string) => {
    element.value = value;
    element.dispatchEvent(new dom.window.Event('change'));
  };
  const remove = button('removePreset');
  assert.equal(preset.options[0]?.textContent, '新建预设');
  assert.equal(remove.hidden, true);
  name.value = 'Swing';
  button('savePreset').click();
  await waitForCondition(() => preset.value !== '');
  const id = preset.value;
  assert.equal(remove.hidden, false);
  assert.equal(remove.textContent, '移除预设');

  button('run').click();
  await waitForCondition(() => !button('save').disabled);
  const result = fixture.state.snapshot().result;
  change(seed, '81');
  await waitForCondition(() => fixture.state.snapshot().seed === 81);
  name.value = 'Heavy swing';
  button('savePreset').click();
  await waitForCondition(() => preset.selectedOptions[0]?.textContent === 'Heavy swing');
  assert.equal(preset.value, id);
  const saved = await listToolPresets(fixture.directory, fixture.session.id, fixture.tool.id);
  assert.deepEqual(saved.map(item => [item.id, item.name]), [[id, 'Heavy swing']]);
  assert.equal((await readToolPreset(fixture.directory, fixture.session.id, fixture.tool.id, id)).seed, 81);

  change(preset, '');
  assert.equal(name.value, '');
  assert.equal(remove.hidden, true);
  name.value = 'Other groove';
  change(seed, '19');
  await waitForCondition(() => fixture.state.snapshot().seed === 19);
  button('savePreset').click();
  await waitForCondition(() => preset.value !== '' && preset.value !== id);
  const otherId = preset.value;
  change(preset, id);
  await waitForCondition(() => fixture.state.snapshot().seed === 81 && !remove.disabled);
  assert.equal(name.value, 'Heavy swing');

  remove.focus(); remove.click();
  await waitForCondition(() => ![...preset.options].some(option => option.value === id));
  assert.equal(preset.value, '');
  assert.equal(remove.hidden, true);
  assert.equal(dom.window.document.activeElement, preset);
  assert.deepEqual(fixture.state.snapshot().result, result);
  assert.equal(fixture.state.snapshot().seed, 81);
  assert.deepEqual((await listToolPresets(fixture.directory, fixture.session.id, fixture.tool.id)).map(item => item.id), [otherId]);
  assert.deepEqual(errors, []);
});

test('generated SDK requests reach only its current frame, preserves snapshots, and reports script errors without disabling host controls', async t => {
  const { fixture, dom, button } = await setup(t);
  const frame = dom.window.document.getElementById('generated') as HTMLIFrameElement;
  const origin = new URL(frame.src).origin;
  const ui = new JSDOM('<input id="control">', { runScripts: 'outside-only', url: 'about:blank' }); t.after(async () => ui.window.close());
  const proxy = { postMessage(data: unknown) { dom.window.dispatchEvent(new dom.window.MessageEvent('message', { source: frame.contentWindow!, origin, data })); } };
  Object.defineProperty(ui.window, 'parent', { value: proxy });
  frame.contentWindow!.postMessage = (data: unknown) => { ui.window.dispatchEvent(new ui.window.MessageEvent('message', { source: proxy as unknown as Window, origin: 'null', data })); };
  ui.window.eval(fixture.document.sdk);
  const sdk = (ui.window as unknown as { LiveSmithTool: InteractiveToolUiSdk }).LiveSmithTool;
  const ready = await sdk.ready(); assert.equal(ready.tool.id, fixture.tool.id); assert.equal(Object.isFrozen(sdk), true);
  const copy = sdk.getState(); copy.seed = 98; assert.equal(sdk.getState().seed, 0);
  await sdk.setParameters(ready.parameters, 45);
  const preset = await sdk.savePreset('Before edit');
  assert.equal((await sdk.savePreset('After edit', preset.id)).id, preset.id);
  assert.deepEqual(Array.from(await sdk.listPresets(), ({ id, name }) => [id, name]), [[preset.id, 'After edit']]);
  const result = await sdk.run(); assert.equal(result.seed, 45);
  await sdk.setParameters(ready.parameters, 46); assert.equal(sdk.getState().result!.seed, 45);
  assert.match(dom.window.document.getElementById('status')!.textContent!, /previous preview/);
  const saved = await sdk.save(result.resultId); assert.ok(saved.artifactRef); assert.deepEqual(Object.keys(saved).sort(), ['artifactRef', 'runId']);
  fixture.state.updateLanguage('zh-CN'); await waitForCondition(() => sdk.getState().locale === 'zh-CN');
  assert.equal(button('run').textContent, '运行');
  assert.equal(dom.window.document.getElementById('generated'), frame);
  await sdk.stop(); assert.equal(fixture.state.snapshot().result, undefined);
  const before = fixture.state.snapshot().seed;
  dom.window.dispatchEvent(new dom.window.MessageEvent('message', { source: ui.window as unknown as Window, origin, data: { jsonrpc: '2.0', id: 123, method: 'tool/parameters', params: { parameters: ready.parameters, seed: 88 } } }));
  assert.equal(fixture.state.snapshot().seed, before);
  ui.window.dispatchEvent(new ui.window.ErrorEvent('error', { message: 'Broken control' }));
  assert.match(dom.window.document.getElementById('uiError')!.textContent!, /Broken control/);
  assert.equal(button('run').disabled, false);
  button('reload').click();
  dom.window.dispatchEvent(new dom.window.MessageEvent('message', { source: frame.contentWindow!, origin, data: { jsonrpc: '2.0', id: 124, method: 'tool/run', params: {} } }));
  assert.equal(fixture.state.snapshot().status, 'idle');
});

test('system language resolves through the existing browser locale into both trusted controls and the authored SDK', async t => {
  const { dom, button } = await setup(t, true);
  assert.equal(button('run').textContent, '运行');
  const frame = dom.window.document.getElementById('generated') as HTMLIFrameElement;
  let locale: string | undefined;
  frame.contentWindow!.postMessage = (message: { params?: { locale?: string } }) => { locale = message.params?.locale; };
  dom.window.dispatchEvent(new dom.window.MessageEvent('message', { source: frame.contentWindow!, origin: new URL(frame.src).origin, data: { jsonrpc: '2.0', method: 'tool/ready', params: {} } }));
  assert.equal(locale, 'zh-CN');
});

for (const chinese of [false, true]) test(`actual socket disconnect retains ${chinese ? 'Chinese' : 'English'} artifact-library recovery guidance`, async t => {
  const { fixture, dom, button } = await setup(t, chinese);
  await fixture.bridge.close();
  await waitForCondition(() => button('run').disabled);
  assert.equal(dom.window.document.getElementById('error')!.textContent, chinese
    ? '工具窗口已断开，请从产物库重新打开。'
    : 'This tool window has disconnected. Reopen it from the artifact library.');
  assert.equal(button('save').disabled, true);
});
