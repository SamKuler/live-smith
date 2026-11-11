import { saveMidiArtifact } from "../../../src/storage/midi-artifacts.js";
import { createHostAbortController } from "../../../src/runtime/host.js";
import { midiBytes, event, noteTrack } from "../../attachments/support/midi-test-helpers.js";
import { deleteStoredSessionArtifacts } from "../../../src/storage/delete-artifacts.js";
import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM, VirtualConsole } from 'jsdom';
import { WebSocket } from 'ws';
import { interactiveWindowFixture } from '../../app/tools/support/window-fixture.js';
import { waitForCondition as wait } from '../support/chat-dialog.test-harness.js';
import type { InteractiveToolUiSdk } from '../../../src/tools/author-contract.js';
import { listToolPresets, readToolPreset } from '../../../src/storage/tool-artifacts.js';
import { ToolAlgorithmError } from '../../../src/runtime/tool-algorithm-contract.js';

const waitForCondition = (condition: () => boolean) => wait(condition, 'Tool state did not update');

async function setup(t: test.TestContext, systemLocale = false, example = "drum") {
  const fixture = await interactiveWindowFixture(t, example);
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

test('real tool document shows a localized timeout and clears it after retry', async t => {
  const { fixture, dom, button, errors } = await setup(t, true);
  const runtime = fixture.options.runner;
  t.mock.method(runtime, 'run', () => { throw new ToolAlgorithmError('timeout', 'runner diagnostic'); }, { times: 1 });
  const error = dom.window.document.getElementById('error')!;
  button('run').click();
  await waitForCondition(() => error.textContent?.includes('工具运行超时') === true);
  assert.equal(button('save').disabled, true);
  assert.equal(button('run').disabled, false);

  button('run').click();
  await waitForCondition(() => !button('save').disabled);
  assert.equal(error.textContent, '');
  assert.ok(dom.window.document.querySelectorAll('.piano-roll-note').length > 0);
  assert.deepEqual(errors, []);
});

test('real tool document previews, saves and recovers a result in its own version', async t => {
  const { fixture, dom, button, errors } = await setup(t);
  button('run').click();
  await waitForCondition(() => !button('save').disabled);
  assert.ok(dom.window.document.querySelectorAll('.piano-roll-note').length > 0);
  button('save').click(); await waitForCondition(() => !dom.window.document.getElementById('export')!.hidden);
  assert.equal(fixture.state.snapshot().status, 'saved');
  const versions = dom.window.document.getElementById('version') as HTMLSelectElement;
  versions.value = [...versions.options].find(option => option.value !== fixture.tool.id)!.value;
  versions.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => !versions.disabled && fixture.state.snapshot().tool.id !== fixture.tool.id);
  assert.equal(fixture.state.snapshot().result, undefined);
  assert.equal(button('save').disabled, true);
  versions.value = fixture.tool.id;
  versions.dispatchEvent(new dom.window.Event('change'));
  const runs = dom.window.document.getElementById('runs') as HTMLSelectElement;
  await waitForCondition(() => !versions.disabled && runs.options.length > 1);
  dom.window.document.querySelector<HTMLElement>('#savedResults summary')!.click();
  runs.selectedIndex = 1;
  runs.dispatchEvent(new dom.window.Event('change'));
  button('restore').click();
  await waitForCondition(() => !dom.window.document.getElementById('export')!.hidden);
  assert.equal(fixture.state.snapshot().status, 'saved');
  assert.deepEqual(errors, []);
});

test('preset options create, update and rename, save as, apply and remove real snapshots', async t => {
  const { fixture, dom, button, errors } = await setup(t, true);
  const field = <T extends HTMLElement>(id: string) => dom.window.document.getElementById(id) as T;
  const preset = field<HTMLSelectElement>('preset');
  const name = field<HTMLInputElement>('presetName');
  const seed = field<HTMLInputElement>('seed');
  const options = field('presetOptions');
  const editor = field<HTMLFormElement>('presetEditor');
  const toggle = button('presetOptionsButton');
  const change = (element: HTMLInputElement | HTMLSelectElement, value: string) => {
    element.value = value;
    element.dispatchEvent(new dom.window.Event('change'));
  };
  const remove = button('removePreset');
  assert.equal(options.hidden, true);
  assert.equal(editor.hidden, true);
  toggle.click();
  assert.equal(remove.hidden, true);
  assert.equal(button('updatePreset').hidden, true);
  button('createPreset').click();
  assert.equal(editor.hidden, false);
  assert.equal(dom.window.document.activeElement, name);
  name.value = 'Swing';
  fixture.state.updateLanguage('en');
  await waitForCondition(() => dom.window.document.documentElement.lang === 'en');
  assert.equal(dom.window.document.activeElement, name);
  assert.equal(name.value, 'Swing');
  button('savePreset').click();
  await waitForCondition(() => preset.value !== '');
  const id = preset.value;
  assert.equal(options.hidden, true);
  assert.equal(dom.window.document.activeElement, toggle);

  button('run').click();
  await waitForCondition(() => !button('save').disabled);
  const result = fixture.state.snapshot().result;
  toggle.click();
  change(seed, '81');
  await waitForCondition(() => fixture.state.snapshot().seed === 81);
  button('updatePreset').click();
  assert.equal(name.value, 'Swing');
  name.value = 'Heavy swing';
  button('savePreset').click();
  await waitForCondition(() => preset.selectedOptions[0]?.textContent === 'Heavy swing');
  assert.equal(preset.value, id);
  const saved = await listToolPresets(fixture.directory, fixture.session.id, fixture.tool.id);
  assert.deepEqual(saved.map(item => [item.id, item.name]), [[id, 'Heavy swing']]);
  assert.equal((await readToolPreset(fixture.directory, fixture.session.id, fixture.tool.id, id)).seed, 81);

  toggle.click();
  assert.equal(remove.hidden, false);
  change(seed, '19');
  await waitForCondition(() => fixture.state.snapshot().seed === 19);
  button('createPreset').click();
  assert.equal(name.value, '');
  name.value = 'Other groove';
  button('savePreset').click();
  await waitForCondition(() => preset.value !== '' && preset.value !== id);
  const otherId = preset.value;
  change(preset, id);
  await waitForCondition(() => fixture.state.snapshot().seed === 81 && !toggle.disabled);

  toggle.click();
  remove.focus(); remove.click();
  await waitForCondition(() => ![...preset.options].some(option => option.value === id));
  assert.equal(preset.value, '');
  assert.equal(options.hidden, true);
  assert.equal(dom.window.document.activeElement, toggle);
  assert.deepEqual(fixture.state.snapshot().result, result);
  assert.equal(fixture.state.snapshot().seed, 81);
  assert.deepEqual((await listToolPresets(fixture.directory, fixture.session.id, fixture.tool.id)).map(item => item.id), [otherId]);
  assert.deepEqual(errors, []);
});

test('preset options dismiss on Escape, outside click, frame focus and version changes', async t => {
  const { fixture, dom, button, errors } = await setup(t);
  const document = dom.window.document;
  const toggle = button('presetOptionsButton');
  const options = document.getElementById('presetOptions')!;
  const editor = document.getElementById('presetEditor') as HTMLFormElement;
  const name = document.getElementById('presetName') as HTMLInputElement;
  const versions = document.getElementById('version') as HTMLSelectElement;
  toggle.focus();
  toggle.click();
  assert.equal(dom.window.document.activeElement, button('createPreset'));
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  button('createPreset').click();
  name.value = 'Dismissed';
  name.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(options.hidden, true);
  assert.equal(editor.hidden, true);
  assert.equal(dom.window.document.activeElement, toggle);

  toggle.click();
  document.getElementById('toolName')!.click();
  assert.equal(options.hidden, true);
  assert.equal(dom.window.document.activeElement, toggle);

  toggle.click();
  const frame = document.getElementById('generated') as HTMLIFrameElement;
  frame.focus();
  dom.window.dispatchEvent(new dom.window.Event('blur'));
  await waitForCondition(() => options.hidden);
  assert.equal(dom.window.document.activeElement, frame);

  toggle.click();
  button('createPreset').click();
  name.value = 'Old version draft';
  const otherVersion = [...versions.options].find(option => option.value !== fixture.tool.id)!.value;
  versions.value = otherVersion;
  versions.dispatchEvent(new dom.window.Event('change'));
  assert.equal(options.hidden, true);
  editor.dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
  await waitForCondition(() => !toggle.disabled && fixture.state.snapshot().tool.id === otherVersion);
  assert.deepEqual(await listToolPresets(fixture.directory, fixture.session.id, otherVersion), []);
  toggle.click();
  button('createPreset').click();
  assert.equal(name.value, '');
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
  button('presetOptionsButton').click();
  const seed = dom.window.document.getElementById('seed') as HTMLInputElement;
  seed.value = '47';
  seed.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => sdk.getState().seed === 47);
  dom.window.crypto.getRandomValues = array => {
    assert.ok(array instanceof dom.window.Uint32Array);
    array[0] = 81;
    return array;
  };
  button('newSeed').click();
  await waitForCondition(() => sdk.getState().seed === 81);
  const preset = await sdk.savePreset('Before edit');
  assert.equal((await sdk.savePreset('After edit', preset.id)).id, preset.id);
  assert.deepEqual(Array.from(await sdk.listPresets(), ({ id, name }) => [id, name]), [[preset.id, 'After edit']]);
  const result = await sdk.run(); assert.equal(result.seed, 81);
  await sdk.setParameters(ready.parameters, 46); assert.equal(sdk.getState().result!.seed, 81);
  assert.match(dom.window.document.getElementById('status')!.textContent!, /previous preview/);
  const saved = await sdk.save(result.resultId);
  await waitForCondition(() => (dom.window.document.getElementById('runs') as HTMLSelectElement).options.length > 1);
  assert.ok(saved.artifactRef); assert.deepEqual(Object.keys(saved).sort(), ['artifactRef', 'runId']);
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
  button('presetOptionsButton').click();
  button('createPreset').click();
  const name = dom.window.document.getElementById('presetName') as HTMLInputElement;
  name.value = 'Disconnected draft';
  await fixture.bridge.close();
  await waitForCondition(() => button('run').disabled);
  assert.equal(dom.window.document.getElementById('error')!.textContent, chinese
    ? '工具窗口已断开，请从产物库重新打开。'
    : 'This tool window has disconnected. Reopen it from the artifact library.');
  assert.equal(button('save').disabled, true);
  assert.equal(button('presetOptionsButton').disabled, true);
  assert.equal(dom.window.document.getElementById('presetOptions')!.hidden, true);
  assert.equal(name.value, '');
  assert.deepEqual(await listToolPresets(fixture.directory, fixture.session.id, fixture.tool.id), []);
});

test('deletion refreshes the real tool window catalog and clears export controls without recreating output', async t => {
  const { fixture, dom, button, errors } = await setup(t);
  button('run').click();
  await waitForCondition(() => !button('save').disabled);
  button('save').click();
  await waitForCondition(() => !dom.window.document.getElementById('export')!.hidden);
  const saved = fixture.state.snapshot().result!.saved!;
  const runs = dom.window.document.getElementById('runs') as HTMLSelectElement;
  await waitForCondition(() => runs.options.length > 1);
  await deleteStoredSessionArtifacts(fixture.directory, fixture.session.id, { artifact: { kind: 'midi', id: saved.artifactRef }, scope: 'version' }, () => {});
  await fixture.state.reconcileArtifacts();
  await waitForCondition(() => runs.options.length === 1 && dom.window.document.getElementById('export')!.hidden);
  assert.equal(button('save').disabled, true);
  assert.equal(dom.window.document.getElementById('savedResults')!.hidden, true);
  assert.equal(dom.window.document.getElementById('recover')!.hidden, true);
  button('run').click();
  await waitForCondition(() => !button('save').disabled);
  button('save').click();
  await waitForCondition(() => !dom.window.document.getElementById('export')!.hidden);
  assert.notEqual(fixture.state.snapshot().result!.saved!.artifactRef, saved.artifactRef);
  assert.deepEqual(errors, []);
});


test('real transformer document localizes source rejection and retains the original artifact', async t => {
  const { fixture, dom, errors } = await setup(t, true, 'transform');
  const source = await saveMidiArtifact(fixture.directory, fixture.session.id, { source: { kind: 'model', profileId: 'p', model: 'm' },
    serverId: 'host', toolName: 'source', label: 'Sensitive source name', signal: createHostAbortController().signal,
    bytes: midiBytes({ tracks: [[...event(0, 0xb0, 64, 127), ...noteTrack()]] }) });
  fixture.bridge.publish(true);
  const picker = dom.window.document.getElementById('input') as HTMLSelectElement;
  await waitForCondition(() => [...picker.options].some(option => option.value === source.id));
  picker.value = source.id; picker.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => dom.window.document.getElementById('error')!.textContent?.includes('控制器事件') === true);
  assert.equal(fixture.state.snapshot().input, null);
  assert.equal(fixture.state.snapshot().result, undefined);
  assert.deepEqual(errors, []);
});

for (const chinese of [false, true]) test(`transformer requires input and preserves admitted state after failed selection (${chinese ? 'zh-CN' : 'en'})`, async t => {
  const { fixture, dom, button, errors } = await setup(t, chinese, 'transform');
  const document = dom.window.document;
  const picker = document.getElementById('input') as HTMLSelectElement;
  assert.equal(button('run').disabled, true);
  assert.equal(document.getElementById('status')!.textContent, chinese ? '选择 MIDI 后运行工具。' : 'Choose MIDI to run this tool.');
  await assert.rejects(fixture.state.operate('run', {}), /Choose MIDI/);
  assert.equal(fixture.state.snapshot().status, 'idle');
  picker.selectedIndex = 1; picker.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => !button('run').disabled);
  button('run').click(); await waitForCondition(() => !button('save').disabled);
  const before = fixture.state.snapshot();
  const source = await saveMidiArtifact(fixture.directory, fixture.session.id, { source: { kind: 'model', profileId: 'p', model: 'm' },
    serverId: 'host', toolName: 'source', label: 'Unsupported source', signal: createHostAbortController().signal,
    bytes: midiBytes({ tracks: [[...event(0, 0xb0, 64, 127), ...noteTrack()]] }) });
  await fixture.state.reconcileArtifacts();
  await waitForCondition(() => [...picker.options].some(option => option.value === source.id));
  picker.value = source.id; picker.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => Boolean(document.getElementById('error')!.textContent));
  assert.deepEqual(fixture.state.snapshot(), before);
  assert.equal(picker.value, before.input!.ref.id);
  assert.equal(button('save').disabled, false);
  button('save').click(); await waitForCondition(() => fixture.state.snapshot().status === 'saved');
  assert.deepEqual(errors, []);
});

test('shared save notifications refresh SDK history and preserve a valid selected run', async t => {
  const { fixture, dom, button, errors } = await setup(t);
  const document = dom.window.document;
  const runs = document.getElementById('runs') as HTMLSelectElement;
  const first = await fixture.state.operate('run', {}) as { resultId: string };
  await fixture.state.operate('save', { resultId: first.resultId });
  await waitForCondition(() => runs.options.length === 2);
  runs.value = first.resultId; runs.dispatchEvent(new dom.window.Event('change'));
  const next = await saveMidiArtifact(fixture.directory, fixture.session.id, { source: { kind: 'model', profileId: 'p', model: 'm' },
    serverId: 'host', toolName: 'source', label: 'New phrase', signal: createHostAbortController().signal, bytes: midiBytes({ tracks: [noteTrack()] }) });
  await fixture.state.reconcileArtifacts();
  await waitForCondition(() => [...(document.getElementById('input') as HTMLSelectElement).options].some(option => option.value === next.id));
  assert.equal(runs.value, first.resultId);
  assert.equal(button('restore').disabled, false);
  const second = await fixture.state.operate('run', {}) as { resultId: string };
  await fixture.state.operate('save', { resultId: second.resultId });
  await waitForCondition(() => runs.options.length === 3);
  assert.equal(runs.value, first.resultId);
  assert.equal('outputMidiId' in (await fixture.state.page()).runs[0]!, false);
  assert.deepEqual(errors, []);
});

test('Stop quietly retires its pending Run while current algorithm failures remain visible', async t => {
  const { fixture, dom, button, errors } = await setup(t);
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<import('../../../src/runtime/tool-algorithm-contract.js').ToolAlgorithmJson>();
  t.mock.method(fixture.options.runner, 'run', ({ signal }: Parameters<typeof fixture.options.runner.run>[0]) => {
    signal!.addEventListener('abort', () => finish.reject(new ToolAlgorithmError('cancelled', 'stopped')), { once: true });
    started.resolve(); return finish.promise;
  }, { times: 1 });
  button('run').click(); await started.promise;
  await waitForCondition(() => button('run').textContent === 'Stop');
  button('run').click();
  await waitForCondition(() => fixture.state.snapshot().status === 'idle');
  await waitForCondition(() => button('run').textContent === 'Run');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(dom.window.document.getElementById('error')!.textContent, '');
  button('run').click(); await waitForCondition(() => !button('save').disabled);
  assert.deepEqual(errors, []);
});

for (const chinese of [false, true]) test(`zero-note output keeps Run primary with a localized empty result (${chinese ? 'zh-CN' : 'en'})`, async t => {
  const { fixture, dom, button, errors } = await setup(t, chinese);
  t.mock.method(fixture.options.runner, 'run', async () => ({ durationBeats: 1, tracks: [{ name: 'Empty', channel: 1, notes: [] }] }));
  button('run').click(); await waitForCondition(() => fixture.state.snapshot().status === 'ready');
  assert.equal(dom.window.document.getElementById('status')!.textContent, chinese ? '没有生成音符' : 'No notes generated');
  assert.equal(button('run').disabled, false);
  assert.equal(button('save').disabled, true);
  assert.deepEqual(errors, []);
});

for (const cancel of ['source', 'version', 'disconnect'] as const) test(`pending Run retires quietly on ${cancel} and releases its runner`, async t => {
  const { fixture, dom, button, errors } = await setup(t, false, cancel === 'source' ? 'transform' : 'drum');
  const document = dom.window.document;
  const picker = document.getElementById('input') as HTMLSelectElement;
  if (cancel === 'source') {
    picker.selectedIndex = 1; picker.dispatchEvent(new dom.window.Event('change'));
    await waitForCondition(() => !button('run').disabled);
  }
  const started = Promise.withResolvers<void>(), aborted = Promise.withResolvers<void>();
  t.mock.method(fixture.options.runner, 'run', ({ signal }: Parameters<typeof fixture.options.runner.run>[0]) => new Promise((_, reject) => {
    signal!.addEventListener('abort', () => { aborted.resolve(); reject(new ToolAlgorithmError('cancelled', 'retired')); }, { once: true });
    started.resolve();
  }));
  button('run').click(); await started.promise;
  if (cancel === 'source') { picker.value = ''; picker.dispatchEvent(new dom.window.Event('change')); }
  else if (cancel === 'version') {
    const versions = document.getElementById('version') as HTMLSelectElement;
    versions.value = [...versions.options].find(option => option.value !== fixture.tool.id)!.value;
    versions.dispatchEvent(new dom.window.Event('change'));
  } else await fixture.bridge.close();
  await aborted.promise;
  await waitForCondition(() => cancel === 'disconnect' ? button('run').disabled && Boolean(document.getElementById('error')!.textContent) : fixture.state.snapshot().status === 'idle');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(document.getElementById('error')!.textContent, cancel === 'disconnect'
    ? 'This tool window has disconnected. Reopen it from the artifact library.' : '');
  assert.equal(fixture.state.snapshot().result, undefined);
  assert.deepEqual(errors, []);
});
