import { readFile } from 'node:fs/promises';
import { importPortableScore, scoreOwnerStructure, scoreOwnerView } from '../../../src/score/project.js';
import { importScoreFile } from '../../../src/score/files.js';
import { exportScoreMidi } from '../../../src/score/midi-export.js';
import { createScoreDocument, importScoreDocument, inspectScoreDocument } from '../../../src/score/document.js';
import { saveMidiArtifact } from "../../../src/storage/midi-artifacts.js";
import { createHostAbortController } from "../../../src/runtime/host.js";
import { waitForPromiseWithSignal } from '../../../src/runtime/cancellation.js';
import { midiBytes, event, noteTrack } from "../../attachments/support/midi-test-helpers.js";
import { deleteStoredSessionArtifacts } from "../../../src/storage/delete-artifacts.js";
import assert from 'node:assert/strict';
import test from 'node:test';
import { TextEncoder } from 'node:util';
import { Buffer } from 'node:buffer';
import { JSDOM, VirtualConsole } from 'jsdom';
import { WebSocket } from 'ws';
import { MessageChannel } from 'node:worker_threads';
import { interactiveWindowFixture } from '../../app/tools/support/window-fixture.js';
import { waitForCondition as wait } from '../support/chat-dialog.test-harness.js';
import type { InteractiveToolUiSdk } from '../../../src/tools/author-contract.js';
import type { ScorePitchView } from '../../../src/score/types.js';
import { listToolPresets, readToolPreset } from '../../../src/storage/tool-artifacts.js';
import { ToolAlgorithmError } from '../../../src/runtime/tool-algorithm-contract.js';
import { writeStandardMidi } from '../../../src/attachments/midi-writer.js';
import { withStorageTransaction } from '../../../src/storage/persistence.js';
import { installNotationDom } from './support/notation-dom.js';
import { clarinetLayoutProject } from '../../app/score/support/transposing-score.js';
import { staffRoleXml } from '../../app/score/support/staff-role.js';
import { twoNotePhrase } from '../../score/support/musicxml.js';
import { fragmentTuningProject } from '../../score/support/fragment-tuning.js';

const waitForCondition = (condition: () => boolean) => wait(condition, 'Tool state did not update');

test('authored SDK inserts measures with exact cursor feedback and atomically rejects stale revisions',async t=>{
  const {fixture,dom}=await setup(t,false,'transform');
  const picker=dom.window.document.getElementById('input') as HTMLSelectElement;picker.selectedIndex=1;picker.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(()=>Boolean(fixture.state.snapshot().input));
  const {ui,sdk}=await connectAuthoredSdk(t,dom,fixture);await sdk.ready();await waitForCondition(()=>Boolean(sdk.getState().input));
  const editor=sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!,{source:{kind:'midi-input',artifactRef:sdk.getState().input!.ref.id}});
  const opened=await editor.ready();t.after(()=>editor.dispose());const before=inspectScoreDocument(opened.workspace.document),partId=before.parts[0]!.id;
  const edit={type:'insert-measures' as const,partId,staff:1,voice:'2',beforeMeasureIndex:0,count:1};
  const result=await editor.edit([edit],0);assert.deepEqual(JSON.parse(JSON.stringify(result.edit)),{selection:[],cursor:{partId,measureIndex:0,offset:'0',voice:'2',staff:1}});
  assert.equal(inspectScoreDocument(result.workspace.document).parts[0]!.measures.length,before.parts[0]!.measures.length+1);
  await assert.rejects(editor.edit([edit],0));assert.equal(editor.getState().workspace.document.revision,1);
});

async function setup(t: test.TestContext, systemLocale = false, example = "drum") {
  const fixture = await interactiveWindowFixture(t, example);
  if (systemLocale) fixture.state.updateLanguage('system');
  const errors: Error[] = [];
  const console = new VirtualConsole(); console.on('jsdomError', error => errors.push(error));
  const html = await (await fetch(fixture.bridge.url)).text();
  const origin = new URL(fixture.bridge.url).origin;
  const dom = new JSDOM(html, { url: fixture.bridge.url, runScripts: 'dangerously', virtualConsole: console, beforeParse(window) {
    Object.defineProperty(window, 'TextEncoder', { value: TextEncoder });
    Object.defineProperty(window.navigator, 'languages', { value: ['zh-CN'] });
    window.WebSocket = class extends WebSocket { constructor(url: string | URL) { super(String(url), { origin }); } } as unknown as typeof window.WebSocket;
    window.fetch = async (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set('Origin', origin);
      const controller = new AbortController(), signal = init?.signal;
      const cancel = () => controller.abort();
      signal?.addEventListener('abort', cancel, { once: true });
      if (signal?.aborted) cancel();
      try { return await fetch(new URL(String(input), origin), { ...init, headers, signal: controller.signal }); }
      finally { signal?.removeEventListener('abort', cancel); }
    };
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

test('overlapping MIDI notes stay localized in the tool window and SDK through a language change and retry', async t => {
  const { fixture, dom, button, errors } = await setup(t, true);
  const { sdk, ui } = await connectAuthoredSdk(t, dom, fixture);
  const ready = await sdk.ready();
  t.mock.method(fixture.options.runner, 'run', async () => ({ durationBeats: 8, tracks: [
    { name: 'Private.mid', channel: 1, notes: [
      { pitch: 50, velocity: 72, startTime: 4, duration: 3.75 },
      { pitch: 50, velocity: 73, startTime: 4, duration: 0.81 },
    ] },
  ] }), { times: 1 });
  const alert = dom.window.document.getElementById('error')!;
  await assert.rejects(sdk.run(), reason => {
    assert.ok(reason instanceof ui.window.Error);
    assert.match(reason.message, /音高 50.*0\.81.*3\.75/);
    assert.equal(reason.message, alert.textContent);
    return true;
  });
  assert.equal(sdk.getState().error, alert.textContent);
  assert.equal((await sdk.setParameters(ready.parameters, 1)).error, alert.textContent);
  assert.equal(button('save').disabled, true);
  fixture.state.updateLanguage('en');
  await waitForCondition(() => sdk.getState().locale === 'en');
  assert.equal(sdk.getState().error, alert.textContent);
  assert.match(alert.textContent!, /pitch 50.*0\.81.*3\.75/);
  assert.doesNotMatch(alert.textContent!, /Private\.mid/);
  await sdk.run();
  assert.equal(button('save').disabled, false);
  assert.equal(alert.textContent, '');
  assert.equal(sdk.getState().error, undefined);
  assert.deepEqual(errors, []);
});

test('real tool document previews, saves and recovers a result in its own version', async t => {
  const { fixture, dom, button, errors } = await setup(t);
  const status = dom.window.document.getElementById('status')!;
  button('run').click();
  await waitForCondition(() => !button('save').disabled);
  assert.ok(dom.window.document.querySelectorAll('.piano-roll-note').length > 0);
  button('save').click(); await waitForCondition(() => !dom.window.document.getElementById('export')!.hidden);
  assert.equal(fixture.state.snapshot().status, 'saved');
  assert.ok(status.textContent);
  await waitForCondition(() => !status.textContent);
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
  assert.equal(status.textContent, '');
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
  await waitForCondition(() => fixture.state.snapshot().seed === 81 && !remove.disabled);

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
  Object.defineProperty(ui.window, 'TextEncoder', { value: TextEncoder });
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

async function connectAuthoredSdk(t: test.TestContext, dom: JSDOM, fixture: Awaited<ReturnType<typeof interactiveWindowFixture>>, trustedKeyboard = false) {
  const document = dom.window.document;
  const frame = document.getElementById('generated') as HTMLIFrameElement;
  const sourceWindow = frame.contentWindow!;
  const origin = new URL(frame.src).origin;
  const errors: Error[] = [];
  const virtualConsole = new VirtualConsole(); virtualConsole.on('jsdomError', error => errors.push(error));
  const ui = new JSDOM('<div id="first"></div><div id="second"></div>', { runScripts: 'outside-only', url: 'about:blank', virtualConsole });
  const channels = new Map<HTMLIFrameElement, MessageChannel>();
  const registrations: Array<{ type: string; nonce: string }> = [];
  let disconnectObserver = () => {};
  t.after(async () => {
    disconnectObserver(); ui.window.dispatchEvent(new ui.window.Event('pagehide')); ui.window.close();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(errors, []);
  });
  const proxy = { postMessage(data: unknown) { dom.window.dispatchEvent(new dom.window.MessageEvent('message', { source: sourceWindow, origin, data })); } };
  Object.defineProperty(ui.window, 'TextEncoder', { value: TextEncoder });
  Object.defineProperty(ui.window, 'parent', { value: proxy });
  const removeElement = ui.window.Element.prototype.remove;
  ui.window.Element.prototype.remove = function () {
    if (this instanceof ui.window.HTMLIFrameElement && this.contentWindow) this.contentWindow.dispatchEvent(new ui.window.Event('pagehide'));
    removeElement.call(this);
  };
  ui.window.postMessage = ((data: unknown, _target: string, ports?: Transferable[]) => {
    if ((data as { type?: string })?.type === 'score-component-register') registrations.push(data as { type: string; nonce: string });
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', { source: sourceWindow, origin: 'null', data, ports: ports as unknown as MessagePort[] }));
  }) as typeof ui.window.postMessage;
  const hydrated = new WeakSet<HTMLIFrameElement>();
  const observer = new ui.window.MutationObserver(() => {
    for (const element of ui.window.document.querySelectorAll<HTMLIFrameElement>('iframe[src]')) {
      if (hydrated.has(element)) continue; hydrated.add(element);
      void (async () => {
        const response = await fetch(element.src), html = await response.text();
        const child = element.contentWindow! as unknown as typeof ui.window;
        child.document.open(); child.document.write('<!doctype html><html><head></head><body></body></html>'); child.document.close();
        Object.defineProperty(child, 'TextEncoder', { value: TextEncoder });
        Object.defineProperty(child, 'MessageChannel', { value: class extends MessageChannel { constructor() { super(); channels.set(element, this); } } });
        if (trustedKeyboard) {
          Object.defineProperty(child.document, 'hasFocus', { value: () => true });
          const add = child.EventTarget.prototype.addEventListener;
          child.EventTarget.prototype.addEventListener = function (type, listener, options) {
            if (type !== 'keydown' || typeof listener !== 'function') return add.call(this, type, listener, options);
            return add.call(this, type, event => listener.call(this, new Proxy(event, { get(target, key) { if (key === 'isTrusted') return true; const value = Reflect.get(target, key, target); return typeof value === 'function' ? value.bind(target) : value; } })), options);
          };
        }
        installNotationDom(child);
        const parsed = new ui.window.DOMParser().parseFromString(html, 'text/html');
        for (const script of parsed.querySelectorAll('script')) child.eval(script.textContent!);
      })().catch(error => { errors.push(error); });
    }
  });
  observer.observe(ui.window.document, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
  disconnectObserver = () => observer.disconnect();
  sourceWindow.postMessage = (data: unknown) => { ui.window.dispatchEvent(new ui.window.MessageEvent('message', { source: proxy as unknown as Window, origin: 'null', data })); };
  const config = (dom.window as unknown as { __LIVE_SMITH_TOOL__: { i18n: string } }).__LIVE_SMITH_TOOL__;
  ui.window.eval(config.i18n); ui.window.eval(fixture.document.sdk);
  const sdk = (ui.window as unknown as { LiveSmithTool: InteractiveToolUiSdk }).LiveSmithTool;
  return { ui, sdk, proxy, channels, registrations };
}

function scoreDoc(element: HTMLElement): Document { return (element as HTMLIFrameElement).contentDocument!; }

test('disposing an embedded preview cancels its parent export before saving and releases the export for a new component', async t => {
  const { fixture, dom } = await setup(t, true, 'transform');
  Object.defineProperty(dom.window, 'TextEncoder', { value: TextEncoder });
  const saved: Array<{ id: string; name: string; base64: string }> = [];
  Object.defineProperty(dom.window, 'webkit', { value: { messageHandlers: { scoreFile: { postMessage(value: { id: string; name: string; base64: string }) {
    saved.push(value);
    (dom.window as unknown as { LiveSmithScoreFiles: { receive(value: unknown): void } }).LiveSmithScoreFiles.receive({ id: value.id, status: 'saved' });
  } } } } });
  const input = dom.window.document.getElementById('input') as HTMLSelectElement;
  input.selectedIndex = 1; input.dispatchEvent(new dom.window.Event('change'));
  const { ui, sdk, proxy } = await connectAuthoredSdk(t, dom, fixture); installNotationDom(ui.window);
  await sdk.ready(); await waitForCondition(() => !!sdk.getState().input);
  const sent: Array<{ method?: string; id?: number; params?: { requestId?: number } }> = [];
  const send = proxy.postMessage;
  t.mock.method(proxy, 'postMessage', (value: Parameters<typeof proxy.postMessage>[0]) => { sent.push(value as typeof sent[number]); send(value); });
  const frame = dom.window.document.getElementById('generated') as HTMLIFrameElement;
  const replies: Array<{ id?: number }> = [];
  const respond = frame.contentWindow!.postMessage;
  frame.contentWindow!.postMessage = ((value: { id?: number }) => { replies.push(value); respond(value, '*'); }) as typeof respond;
  const mount = () => sdk.ui.mountMidiPreview(ui.window.document.getElementById('first')!, { view: 'staff' });
  const exportXml = (preview: ReturnType<typeof mount>) => {
    (preview.element.querySelector('.score-export > button') as HTMLButtonElement).click();
    const item = [...preview.element.querySelectorAll<HTMLButtonElement>('[role=menuitem]')].find(button => button.textContent === 'MusicXML')!;
    item.click();
  };
  const first = mount(); exportXml(first); first.dispose();
  const request = sent.find(message => message.method === 'tool/exportScore')!;
  assert.ok(request.id);
  assert.equal(sent.find(message => message.method === 'tool/cancelScoreExport')?.params?.requestId, request.id);
  await waitForCondition(() => replies.some(reply => reply.id === request.id));
  assert.equal(saved.length, 0);
  const second = mount(); exportXml(second);
  await waitForCondition(() => saved.length === 1);
  assert.equal(saved[0]!.name.endsWith('.musicxml'), true);
  assert.match(Buffer.from(saved[0]!.base64, 'base64').toString('utf8'), /<score-partwise/);
  await waitForCondition(() => !(second.element.querySelector('.score-export > button') as HTMLButtonElement).disabled);
  second.dispose();
});

test('embedded SDK previews share state and locale, keep independent views, and restore the host preview on disposal or reload', async t => {
  const { fixture, dom, button, errors } = await setup(t, true, 'transform');
  const document = dom.window.document;
  const picker = document.getElementById('input') as HTMLSelectElement;
  picker.selectedIndex = 1; picker.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => !button('run').disabled);
  const { ui, sdk, proxy } = await connectAuthoredSdk(t, dom, fixture);
  const ready = await sdk.ready();
  await sdk.setParameters({ ...ready.parameters, transpose: 12, timeScale: 2, humanize: 0 });
  const result = await sdk.run();
  assert.equal(document.getElementById('preview')!.hidden, false);
  assert.throws(() => sdk.ui.mountMidiPreview(ui.window.document.createElement('div')), /connected element/);
  const shadowHost = ui.window.document.createElement('div'); ui.window.document.body.append(shadowHost);
  const shadow = shadowHost.attachShadow({ mode: 'open' });
  const shadowTarget = ui.window.document.createElement('div'); shadow.append(shadowTarget);
  assert.throws(() => sdk.ui.mountMidiPreview(shadowTarget), /light DOM/);
  const first = sdk.ui.mountMidiPreview(ui.window.document.getElementById('first')!);
  const second = sdk.ui.mountMidiPreview(ui.window.document.getElementById('second')!);
  assert.equal(document.getElementById('preview')!.hidden, true);
  const pitches = (element: HTMLElement) => [...element.querySelectorAll('.piano-roll-note')].map(note => Number(note.getAttribute('data-pitch')));
  const choice = (element: HTMLElement, side: string) => element.querySelector<HTMLButtonElement>(`button[id$="-${side}"]`)!;
  assert.deepEqual(pitches(first.element), [72, 76, 79]);
  assert.equal(choice(first.element, 'original').textContent, '原始 MIDI');
  choice(first.element, 'original').click();
  assert.deepEqual(pitches(first.element), [60, 64, 67]);
  assert.deepEqual(pitches(second.element), [72, 76, 79]);
  first.element.querySelector<HTMLButtonElement>('.piano-roll-zoom-in')!.click();
  const span = first.element.querySelector('.piano-roll-span')!.textContent;
  assert.notEqual(span, second.element.querySelector('.piano-roll-span')!.textContent);
  await sdk.save(result.resultId);
  assert.equal(first.element.querySelector('.piano-roll-span')!.textContent, span);
  assert.equal(choice(first.element, 'original').getAttribute('aria-pressed'), 'true');
  fixture.state.updateLanguage('en');
  await waitForCondition(() => choice(second.element, 'original').textContent === 'Original MIDI');
  assert.equal(choice(first.element, 'original').textContent, 'Original MIDI');
  ui.window.document.getElementById('first')!.remove();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(document.getElementById('preview')!.hidden, true);
  fixture.state.updateLanguage('zh-CN');
  await waitForCondition(() => choice(second.element, 'original').textContent === '原始 MIDI');
  assert.equal(choice(first.element, 'original').textContent, 'Original MIDI');
  first.dispose(); second.dispose(); second.dispose();
  assert.equal(document.getElementById('preview')!.hidden, false);
  assert.deepEqual(pitches(document.getElementById('preview')!), [72, 76, 79]);
  const moved = sdk.ui.mountMidiPreview(ui.window.document.getElementById('second')!);
  shadow.append(moved.element);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(moved.element.isConnected, false);
  assert.equal(document.getElementById('preview')!.hidden, false);
  sdk.ui.mountMidiPreview(ui.window.document.getElementById('second')!);
  assert.equal(document.getElementById('preview')!.hidden, true);
  button('reload').click();
  assert.equal(document.getElementById('preview')!.hidden, false);
  proxy.postMessage({ jsonrpc: '2.0', method: 'tool/ui', params: { midiPreview: true } });
  assert.equal(document.getElementById('preview')!.hidden, false);
  assert.equal(document.getElementById('export')!.hidden, false);
  assert.deepEqual(errors, []);
});

test('staff previews show one real tool part and remember original and result choices independently', async t => {
  const { fixture, dom, errors } = await setup(t, false, 'transform');
  const source = await saveMidiArtifact(fixture.directory, fixture.session.id, {
    source: { kind: 'model', profileId: 'fixture', model: 'fixture' }, serverId: 'host', toolName: 'fixture', label: 'Two parts',
    signal: createHostAbortController().signal,
    bytes: writeStandardMidi({ midiFile: { version: 1, ticksPerQuarterNote: 960, globalEvents: [] }, durationBeats: 4, tracks: [
      { name: 'First', channel: 1, notes: [{ pitch: 60, startTime: 0, duration: 1, velocity: 90 }] },
      { name: 'Second', channel: 2, notes: [{ pitch: 67, startTime: 0, duration: 1, velocity: 90 }] },
    ] }),
  });
  await fixture.state.reconcileArtifacts();
  const input = dom.window.document.getElementById('input') as HTMLSelectElement;
  await waitForCondition(() => [...input.options].some(option => option.value === source.id));
  input.value = source.id; input.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => fixture.state.snapshot().input?.ref.id === source.id);
  const { ui, sdk } = await connectAuthoredSdk(t, dom, fixture); installNotationDom(ui.window);
  await sdk.ready();
  const preview = sdk.ui.mountMidiPreview(ui.window.document.getElementById('first')!, { view: 'staff' });
  const mode = preview.element.querySelector<HTMLSelectElement>('.midi-preview-mode')!;
  const part = preview.element.querySelector<HTMLSelectElement>('.midi-preview-part')!;
  const change = (select: HTMLSelectElement, value: string) => { select.value = value; select.dispatchEvent(new ui.window.Event('change', { bubbles: true })); };
  const scorePitches = () => [...new Set([...preview.element.querySelectorAll(`.midi-staff[data-score-view="${mode.value}"] [data-score-pitches]`)]
    .flatMap(note => (note.getAttribute('data-score-pitches') || '').split(',').filter(Boolean).map(Number)))].sort((a, b) => a - b);
  const waitPitches = (expected: number) => waitForCondition(() => JSON.stringify(scorePitches()) === JSON.stringify([expected]));
  const side = (value: string) => preview.element.querySelector<HTMLButtonElement>(`button[id$="-${value}"]`)!.click();
  await waitForCondition(() => sdk.getState().input?.ref.id === source.id && !preview.element.hidden);
  const state = sdk.getState();
  assert.equal(part.hidden, false); assert.equal(part.value, '0'); assert.equal(part.options[0]!.disabled, true);
  await waitPitches(60);
  change(part, '1'); await waitPitches(67);
  change(mode, 'guitar-tab'); assert.equal(part.value, '1'); assert.equal(part.options[0]!.disabled, true); await waitPitches(67);
  await sdk.setParameters({ ...state.parameters, transpose: 12, timeScale: 1, humanize: 0 });
  const result = await sdk.run();
  await waitForCondition(() => sdk.getState().result?.resultId === result.resultId);
  assert.equal(part.value, '0'); await waitPitches(72);
  change(part, '1'); await waitPitches(79);
  side('original'); assert.equal(part.value, '1'); await waitPitches(67);
  change(part, '0'); await waitPitches(60);
  side('result'); assert.equal(part.value, '1'); await waitPitches(79);
  change(mode, 'piano-roll');
  assert.equal(part.options[0]!.disabled, false); assert.equal(part.value, '1');
  assert.deepEqual([...preview.element.querySelectorAll('.piano-roll-note')].map(note => Number(note.getAttribute('data-pitch'))), [79]);
  change(part, '');
  assert.deepEqual([...preview.element.querySelectorAll('.piano-roll-note')].map(note => Number(note.getAttribute('data-pitch'))), [72, 79]);
  change(mode, 'staff'); assert.equal(part.value, '0'); await waitPitches(72);
  side('original'); assert.equal(part.value, '0'); await waitPitches(60);
  assert.deepEqual(sdk.getState().input, state.input);
  assert.deepEqual(sdk.getState().result?.input, state.input?.midi);
  preview.dispose(); assert.deepEqual(errors, []);
});

test('embedded Guitar views preserve independent modes and beat position while comparing captured input with output', async t => {
  const { fixture, dom, button, errors } = await setup(t, true, 'transform');
  const picker = dom.window.document.getElementById('input') as HTMLSelectElement;
  picker.selectedIndex = 1; picker.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => !button('run').disabled);
  const { ui, sdk } = await connectAuthoredSdk(t, dom, fixture); installNotationDom(ui.window);
  const ready = await sdk.ready();
  await sdk.setParameters({ ...ready.parameters, transpose: 12, timeScale: 2, humanize: 0 });
  await sdk.run();
  const savedState = JSON.stringify(sdk.getState());
  const first = sdk.ui.mountMidiPreview(ui.window.document.getElementById('first')!, { view: 'guitar-fretboard' });
  const second = sdk.ui.mountMidiPreview(ui.window.document.getElementById('second')!, { view: 'guitar-tab' });
  const mode = (element: HTMLElement) => element.querySelector<HTMLSelectElement>('.midi-preview-mode')!;
  const change = (element: HTMLInputElement | HTMLSelectElement, value: string) => {
    element.value = value; element.dispatchEvent(new ui.window.Event('change'));
  };
  const shownPitches = (element: HTMLElement) => [...element.querySelectorAll('[data-pitch]')].map(note => Number(note.getAttribute('data-pitch')));
  const fretboard = first.element.querySelector<HTMLElement>('.guitar-fretboard')!;
  const tab = first.element.querySelector<HTMLElement>('.midi-staff[data-score-view="guitar-tab"]')!;
  assert.equal(mode(first.element).value, 'guitar-fretboard');
  assert.equal(mode(second.element).value, 'guitar-tab');
  assert.deepEqual(shownPitches(fretboard), [72]);
  const beat = fretboard.querySelector<HTMLInputElement>('input[type="number"]')!;
  change(beat, '3');
  assert.deepEqual(shownPitches(fretboard), [76]);
  first.element.querySelector<HTMLButtonElement>('button[id$="-original"]')!.click();
  assert.equal(beat.value, '3');
  assert.deepEqual(shownPitches(fretboard), [67]);
  change(mode(first.element), 'guitar-tab');
  assert.equal(fretboard.hidden, true);
  const scorePitches = (element: HTMLElement) => [...new Set([...element.querySelectorAll('[data-score-pitches]')].flatMap(note => note.getAttribute('data-score-pitches')!.split(',').map(Number)))].sort((a, b) => a - b);
  await waitForCondition(() => tab.getAttribute('aria-busy') === 'false' && JSON.stringify(scorePitches(tab)) === '[60,64,67]');
  assert.equal(tab.hidden, false);
  const secondTab = second.element.querySelector<HTMLElement>('.midi-staff[data-score-view="guitar-tab"]')!;
  await waitForCondition(() => secondTab.getAttribute('aria-busy') === 'false' && JSON.stringify(scorePitches(secondTab)) === '[72,76,79]');
  assert.deepEqual(scorePitches(tab), [60, 64, 67]);
  assert.deepEqual(scorePitches(secondTab), [72, 76, 79]);
  change(mode(first.element), 'piano-roll');
  assert.deepEqual(shownPitches(first.element.querySelector<HTMLElement>('.midi-piano-roll')!), [60, 64, 67]);
  change(mode(first.element), 'guitar-fretboard');
  assert.equal(beat.value, '3');
  assert.deepEqual(shownPitches(fretboard), [67]);
  assert.equal(JSON.stringify(sdk.getState()), savedState);
  fixture.state.updateLanguage('en');
  await waitForCondition(() => mode(first.element).getAttribute('aria-label') === 'MIDI view');
  assert.equal(mode(first.element).selectedOptions[0]!.textContent, 'Guitar fretboard');
  assert.equal(mode(second.element).selectedOptions[0]!.textContent, 'Guitar tablature');
  assert.equal(beat.value, '3');
  first.dispose(); second.dispose();
  assert.equal(dom.window.document.getElementById('preview')!.hidden, false);
  assert.deepEqual(errors, []);
});

test('only the current authored frame can publish the exact embedded-preview notification', async t => {
  const { dom, button, errors } = await setup(t);
  button('run').click(); await waitForCondition(() => !button('save').disabled);
  const frame = dom.window.document.getElementById('generated') as HTMLIFrameElement;
  const origin = new URL(frame.src).origin;
  const preview = dom.window.document.getElementById('preview')!;
  const message = { jsonrpc: '2.0', method: 'tool/ui', params: { midiPreview: true } };
  const send = (data: unknown, source = frame.contentWindow!, from = origin) => dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data, source, origin: from }));
  send(message, dom.window as unknown as Window);
  send(message, frame.contentWindow!, 'https://foreign.example');
  send({ ...message, id: 1 });
  send({ ...message, params: { midiPreview: true, extra: true } });
  send({ ...message, params: { midiPreview: 'true' } });
  assert.equal(preview.hidden, false);
  send(message); assert.equal(preview.hidden, true);
  send({ ...message, params: { midiPreview: false } }); assert.equal(preview.hidden, false);
  assert.deepEqual(errors, []);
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
    ? '工具窗口已断开，请从「产物」重新打开。'
    : 'This tool window has disconnected. Reopen it from Artifacts.');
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
  assert.equal(dom.window.document.getElementById('preview')!.hidden, true);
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

for (const chinese of [false, true]) test(`transformer compares original and result in one shared note viewport (${chinese ? 'zh-CN' : 'en'})`, async t => {
  const { fixture, dom, button, errors } = await setup(t, chinese, 'transform');
  const document = dom.window.document;
  const picker = document.getElementById('input') as HTMLSelectElement;
  const pitches = () => [...document.querySelectorAll('.piano-roll-note')].map(note => Number(note.getAttribute('data-pitch')));
  picker.selectedIndex = 1; picker.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => pitches().length === 3);
  assert.deepEqual(pitches(), [60, 64, 67]);
  assert.equal(document.getElementById('tool-midi-preview-comparison')!.hidden, true);
  const input = fixture.state.snapshot().input;
  await fixture.state.operate('parameters', { parameters: { ...fixture.state.snapshot().parameters, transpose: 12, timeScale: 2, humanize: 0 }, seed: 0 });
  button('run').click(); await waitForCondition(() => !button('save').disabled);
  assert.deepEqual(pitches(), [72, 76, 79]);
  assert.equal(document.getElementById('tool-midi-preview-comparison')!.hidden, false);
  assert.equal(button('tool-midi-preview-original').textContent, chinese ? '原始 MIDI' : 'Original MIDI');
  assert.equal(button('tool-midi-preview-result').textContent, chinese ? '结果' : 'Result');
  document.querySelector<HTMLButtonElement>('.piano-roll-full')!.click();
  const resultScale = document.querySelector('.piano-roll-scale')!.textContent;
  button('tool-midi-preview-original').click();
  assert.deepEqual(pitches(), [60, 64, 67]);
  assert.equal(button('tool-midi-preview-original').getAttribute('aria-pressed'), 'true');
  assert.equal(document.querySelector('.piano-roll-scale')!.textContent, resultScale);
  document.querySelector<HTMLButtonElement>('.piano-roll-zoom-in')!.click();
  const zoomed = document.querySelector('.piano-roll-scale')!.textContent;
  button('tool-midi-preview-result').click();
  assert.equal(document.querySelector('.piano-roll-scale')!.textContent, zoomed);
  assert.equal(button('tool-midi-preview-result').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(fixture.state.snapshot().input, input);
  button('save').click(); await waitForCondition(() => !document.getElementById('export')!.hidden);
  assert.equal(document.getElementById('tool-midi-preview-comparison')!.hidden, false);
  picker.value = ''; picker.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => button('run').disabled);
  assert.equal(document.getElementById('preview')!.hidden, true);
  assert.deepEqual(errors, []);
});

test('restoring a result compares its captured input while the next run keeps the current input selection', async t => {
  const { fixture, dom, button, errors } = await setup(t, false, 'transform');
  const document = dom.window.document;
  const picker = document.getElementById('input') as HTMLSelectElement;
  picker.selectedIndex = 1; picker.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => !button('run').disabled);
  const original = fixture.state.snapshot().input!;
  button('run').click(); await waitForCondition(() => !button('save').disabled);
  button('save').click(); await waitForCondition(() => !document.getElementById('export')!.hidden);
  const saved = fixture.state.snapshot().result!.saved!;
  const other = await saveMidiArtifact(fixture.directory, fixture.session.id, { source: { kind: 'model', profileId: 'p', model: 'm' },
    serverId: 'host', toolName: 'source', label: 'Other source', signal: createHostAbortController().signal,
    bytes: midiBytes({ tracks: [noteTrack({ pitch: 36 })] }) });
  await fixture.state.reconcileArtifacts();
  await waitForCondition(() => [...picker.options].some(option => option.value === other.id));
  picker.value = other.id; picker.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => fixture.state.snapshot().input?.ref.id === other.id);
  await deleteStoredSessionArtifacts(fixture.directory, fixture.session.id, { artifact: { kind: 'midi', id: original.ref.id }, scope: 'version' }, () => {});
  await fixture.state.reconcileArtifacts();
  const runs = document.getElementById('runs') as HTMLSelectElement;
  runs.value = saved.runId; runs.dispatchEvent(new dom.window.Event('change'));
  button('restore').click();
  await waitForCondition(() => !document.getElementById('export')!.hidden);
  button('tool-midi-preview-original').click();
  assert.deepEqual([...document.querySelectorAll('.piano-roll-note')].map(note => Number(note.getAttribute('data-pitch'))), [60, 64, 67]);
  assert.deepEqual(fixture.state.snapshot().result!.input, original.midi);
  assert.equal(picker.value, other.id);
  button('run').click(); await waitForCondition(() => !button('save').disabled);
  assert.deepEqual(fixture.state.snapshot().result!.input, fixture.state.snapshot().input!.midi);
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

test('tool history preserves the selected run through language changes and shared saves', async t => {
  const { fixture, dom, button, errors } = await setup(t);
  const document = dom.window.document;
  const runs = document.getElementById('runs') as HTMLSelectElement;
  const first = await fixture.state.operate('run', {}) as { resultId: string };
  await fixture.state.operate('save', { resultId: first.resultId });
  await waitForCondition(() => runs.options.length === 2);
  runs.value = first.resultId; runs.dispatchEvent(new dom.window.Event('change'));
  const saved = (await fixture.state.page()).runs[0]!;
  fixture.state.updateLanguage('zh-CN');
  await waitForCondition(() => document.documentElement.lang === 'zh-CN');
  assert.equal(runs.value, first.resultId);
  assert.equal(runs.selectedOptions[0]!.label, new Date(saved.createdAt).toLocaleString('zh-CN'));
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

for (const chinese of [false, true]) test(`Stop quietly retires its pending Run while current algorithm failures remain visible (${chinese ? 'zh-CN' : 'en'})`, async t => {
  const { fixture, dom, button, errors } = await setup(t, chinese);
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<import('../../../src/runtime/tool-algorithm-contract.js').ToolAlgorithmJson>();
  t.mock.method(fixture.options.runner, 'run', ({ signal }: Parameters<typeof fixture.options.runner.run>[0]) => {
    signal!.addEventListener('abort', () => finish.reject(new ToolAlgorithmError('cancelled', 'stopped')), { once: true });
    started.resolve(); return finish.promise;
  }, { times: 1 });
  button('run').click(); await started.promise;
  await waitForCondition(() => button('run').textContent === (chinese ? '停止' : 'Stop'));
  button('run').click();
  await waitForCondition(() => fixture.state.snapshot().status === 'idle');
  await waitForCondition(() => button('run').textContent === (chinese ? '运行' : 'Run'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(dom.window.document.getElementById('error')!.textContent, '');
  button('run').click(); await waitForCondition(() => !button('save').disabled);
  assert.deepEqual(errors, []);
});

for (const chinese of [false, true]) test(`zero-note output keeps Run primary with a localized empty result (${chinese ? 'zh-CN' : 'en'})`, async t => {
  const { fixture, dom, button, errors } = await setup(t, chinese);
  t.mock.method(fixture.options.runner, 'run', async () => ({ durationBeats: 1, tracks: [{ name: 'Empty', channel: 1, notes: [] }] }));
  button('run').click(); await waitForCondition(() => fixture.state.snapshot().status === 'ready');
  const expectedStatus = chinese ? '没有生成音符' : 'No notes generated';
  await waitForCondition(() => dom.window.document.getElementById('status')!.textContent === expectedStatus);
  assert.equal(dom.window.document.getElementById('status')!.textContent, expectedStatus);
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
    ? 'This tool window has disconnected. Reopen it from Artifacts.' : '');
  assert.equal(fixture.state.snapshot().result, undefined);
  assert.deepEqual(errors, []);
});

test('the score SDK and mounted editor share MIDI control edits without changing the algorithm input', async t => {
  const { fixture, dom } = await setup(t, false, 'transform');
  const picker = dom.window.document.getElementById('input') as HTMLSelectElement;
  picker.selectedIndex = 1; picker.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => Boolean(fixture.state.snapshot().input));
  const { ui, sdk } = await connectAuthoredSdk(t, dom, fixture);
  await sdk.ready(); await waitForCondition(() => Boolean(sdk.getState().input));
  const input = sdk.getState().input!;
  const handle = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, { source: { kind: 'midi-input', artifactRef: input.ref.id } });
  const before = await handle.ready(); t.after(() => handle.dispose());
  assert.equal(before.workspace.hasMidiTracks, true);
  const revision = before.workspace.document.revision;
  let notices = 0;
  handle.onStateChange(() => { notices++; });
  const { groupId, trackId, total } = await handle.getMidiControls({}, revision, { layoutId: 'full-score' });
  assert.equal(total, 0);
  await assert.rejects(handle.getMidiControls({}, revision, { layoutId: 'other' }));
  assert.equal(notices, 0);
  const event = { type: 'insert-midi-control' as const, groupId, trackId, tick: 120, channel: 1, control: { kind: 'cc' as const, controller: 11, value: 91 } };
  const saved = await handle.edit([event], revision);
  const current = saved.workspace.document.revision;
  await assert.rejects(handle.getMidiControls({}, revision));
  await assert.rejects(handle.edit([event], revision));
  const pane = scoreDoc(handle.element), child = pane.defaultView!;
  Object.assign(child.HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true; },
    close(this: HTMLDialogElement) { this.open = false; this.dispatchEvent(new child.Event('close')); },
  });
  const menu = pane.querySelector<HTMLElement>('[role=menu][aria-label="Edit"]')!;
  const button = menu.querySelector('[data-label="MIDI events…"]')!.closest('button')!;
  await waitForCondition(() => !button.hidden && !button.disabled);
  (menu.previousElementSibling as HTMLButtonElement).click();
  button.click();
  const value = () => pane.querySelector<HTMLInputElement>('[name=midi-value]');
  await waitForCondition(() => value()?.value === '91');
  value()!.value = '84';
  value()!.dispatchEvent(new child.Event('input', { bubbles: true }));
  value()!.form!.requestSubmit();
  await waitForCondition(() => handle.getState().workspace.document.revision === current + 1);
  const reread = await handle.getMidiControls({ groupId, trackId, kind: 'cc', controller: 11 }, current + 1);
  assert.equal(reread.total, 1);
  assert.equal(reread.events[0]!.eventId, saved.edit?.midiControlSelection);
  assert.equal(reread.events[0]!.control.value, 84);
  assert.deepEqual(sdk.getState().input, input);
});

test('embedded score workspace edits shared host drafts with independent selection and trusted complete exports', async t => {
  const { fixture, dom, errors } = await setup(t, false, 'transform');
  const picker = dom.window.document.getElementById('input') as HTMLSelectElement;
  picker.selectedIndex = 1; picker.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => Boolean(fixture.state.snapshot().input));
  const { ui, sdk } = await connectAuthoredSdk(t, dom, fixture); installNotationDom(ui.window);
  await sdk.ready(); await waitForCondition(() => Boolean(sdk.getState().input));
  const initial = sdk.getState();
  const source = { kind: 'midi-input' as const, artifactRef: initial.input!.ref.id };
  const first = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, { source });
  const second = sdk.ui.mountScoreEditor(ui.window.document.getElementById('second')!, { source });
  const [a, b] = await Promise.all([first.ready(), second.ready()]);
  assert.equal(a.editorId, b.editorId);
  fixture.state.updateLanguage('zh-CN'); await waitForCondition(() => first.element.title === '乐谱编辑器' && second.element.title === '乐谱编辑器');
  fixture.state.updateLanguage('en'); await waitForCondition(() => first.element.title === 'Score editor' && second.element.title === 'Score editor');
  await waitForCondition(() => scoreDoc(first.element).querySelectorAll('[data-note-id]').length >= 3 && scoreDoc(second.element).querySelectorAll('[data-note-id]').length >= 3);
  const heads = [...scoreDoc(first.element).querySelectorAll<SVGElement>('[data-note-id]')];
  heads[0]!.dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
  const otherHead = scoreDoc(second.element).querySelector<SVGElement>(`[data-note-id="${heads[1]!.dataset.noteId}"]`)!;
  otherHead.dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
  const noteId = heads[0]!.dataset.noteId!;
  const pitchControl = scoreDoc(first.element).querySelector<HTMLSelectElement>('select[name="pitch"]')!;
  pitchControl.value = 'D'; pitchControl.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
  scoreDoc(first.element).querySelector<HTMLButtonElement>('button[data-label="Apply"]')!.click();
  await waitForCondition(() => first.getState().workspace.document.revision === 1 && second.getState().workspace.document.revision === 1);
  const changed = first.getState();
  assert.equal(scoreDoc(first.element).querySelector(`[data-note-id="${noteId}"]`)?.getAttribute('aria-pressed'), 'true');
  assert.equal(scoreDoc(second.element).querySelector(`[data-note-id="${otherHead.dataset.noteId}"]`)?.getAttribute('aria-pressed'), 'true');
  assert.equal(first.getState().saveState, 'saved');
  await second.history('undo', changed.workspace.document.revision);
  await waitForCondition(() => first.getState().workspace.document.revision === 2);
  await waitForCondition(() => scoreDoc(first.element).querySelector(`[data-note-id="${noteId}"]`)?.getAttribute('aria-label')?.includes('C4') === true);
  const fileButton = [...scoreDoc(first.element).querySelectorAll<HTMLButtonElement>('button[aria-haspopup=menu]')].find(button => button.textContent?.startsWith('File'))!;
  const publication = scoreDoc(first.element).querySelector<HTMLButtonElement>('button[data-label="Save version"]')!;
  assert.equal(publication.closest<HTMLElement>('[role=menu]')!.hidden, true);
  fileButton.click(); assert.equal(publication.closest<HTMLElement>('[role=menu]')!.hidden, false); publication.click();
  assert.equal(scoreDoc(first.element).activeElement, fileButton); assert.equal(scoreDoc(first.element).activeElement!.closest('[hidden]'), null);
  await waitForCondition(() => first.getState().published?.documentRevision === 2);
  assert.ok(first.getState().published!.artifactRef);
  const exported: Array<{ id: string; name: string; base64: string }> = [];
  Object.defineProperty(dom.window, 'webkit', { value: { messageHandlers: { scoreFile: { postMessage(value: { id: string; name: string; base64: string }) {
    exported.push(value);
    (dom.window as unknown as { LiveSmithScoreFiles: { receive(value: unknown): void } }).LiveSmithScoreFiles.receive({ id: value.id, status: 'saved' });
  } } } } });
  assert.equal(await first.export('musicxml', 2), 'saved');
  const recovered = importPortableScore(importScoreFile(Buffer.from(exported[0]!.base64, 'base64'), exported[0]!.name));
  assert.equal(scoreOwnerView(recovered).xml, first.getState().workspace.document.xml);
  assert.equal(recovered.version, 2);
  assert.equal(await first.export('midi', 2), 'saved');
  assert.deepEqual(Buffer.from(exported[1]!.base64, 'base64'), Buffer.from(await exportScoreMidi(recovered)));
  first.dispose(); first.dispose();
  const still = second.getState(); await second.history('redo', still.workspace.document.revision);
  assert.equal(second.getState().workspace.document.revision, 3);
  const current = JSON.stringify(sdk.getState().input);
  await sdk.run(); assert.equal(JSON.stringify(sdk.getState().input), current); assert.equal(second.getState().workspace.document.revision, 3);
  const list = await sdk.ui.listScoreDrafts(); assert.equal(list[0]!.draftId, a.draftId);
  second.dispose();
  const reopened = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, { source });
  assert.equal((await reopened.ready()).workspace.document.revision, 3); reopened.dispose();
  assert.deepEqual(errors, []);
});

test('editor export cancellation after native handoff preserves the real save result', async t => {
  const { fixture, dom } = await setup(t, false, 'transform');
  const picker = dom.window.document.getElementById('input') as HTMLSelectElement;
  picker.selectedIndex = 1; picker.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => Boolean(fixture.state.snapshot().input));
  const { ui, sdk } = await connectAuthoredSdk(t, dom, fixture); installNotationDom(ui.window);
  await sdk.ready(); await waitForCondition(() => Boolean(sdk.getState().input));
  const state = sdk.getState();
  const editor = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, { source: { kind: 'midi-input', artifactRef: state.input!.ref.id } });
  await editor.ready();
  let request: { id: string } | undefined;
  Object.defineProperty(dom.window, 'webkit', { value: { messageHandlers: { scoreFile: { postMessage(value: { id: string }) { request = value; } } } } });
  const controller = new ui.window.AbortController();
  let settled = false;
  const exported = editor.export('musicxml', 0, { signal: controller.signal }).then(result => { settled = true; return result; });
  await waitForCondition(() => Boolean(request)); controller.abort(); editor.dispose();
  await new Promise(resolve => setImmediate(resolve)); assert.equal(settled, false);
  (dom.window as unknown as { LiveSmithScoreFiles: { receive(value: unknown): void } }).LiveSmithScoreFiles.receive({ id: request!.id, status: 'saved' });
  assert.equal(await exported, 'saved');
});

test('score editor specimen consumes the real SDK and restores its persisted draft after an authored frame reload', async t => {
  const { readFile } = await import('node:fs/promises');
  const { fixture, dom, button } = await setup(t, false, 'score-editor');
  const picker = dom.window.document.getElementById('input') as HTMLSelectElement;
  picker.selectedIndex = 1; picker.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => Boolean(fixture.state.snapshot().input));
  const definition = JSON.parse(await readFile('tests/ui/tools/fixtures/score-editor.json', 'utf8')) as { html: string };
  async function authored() {
    const connected = await connectAuthoredSdk(t, dom, fixture); installNotationDom(connected.ui.window);
    const parsed = new connected.ui.window.DOMParser().parseFromString(definition.html, 'text/html');
    connected.ui.window.document.body.innerHTML = parsed.body.innerHTML;
    for (const script of parsed.querySelectorAll('script')) connected.ui.window.eval(script.textContent!);
    return connected;
  }
  const first = await authored(); await first.sdk.ready();
  await first.sdk.run();
  await waitForCondition(() => Boolean(first.ui.window.document.querySelector('#source option[value^="result:"]')));
  const choice = first.ui.window.document.getElementById('source') as HTMLSelectElement;
  choice.value = choice.querySelector<HTMLOptionElement>('option[value^="result:"]')!.value;
  choice.dispatchEvent(new first.ui.window.Event('change'));
  first.ui.window.document.getElementById('open')!.click();
  await waitForCondition(() => Boolean(first.ui.window.document.querySelector('iframe')?.contentDocument?.querySelector('.score-workspace')));
  const list = await first.sdk.ui.listScoreDrafts(); assert.equal(list.length, 1);
  first.ui.window.dispatchEvent(new first.ui.window.Event('pagehide')); button('reload').click();
  const next = await authored();
  await waitForCondition(() => Boolean(next.ui.window.document.querySelector('iframe')?.contentDocument?.querySelector('.score-workspace')));
  await waitForCondition(() => (next.ui.window.document.getElementById('source') as HTMLSelectElement).value === `draft:${list[0]!.draftId}` && !(next.ui.window.document.getElementById('open') as HTMLButtonElement).disabled);
  assert.equal((await next.sdk.ui.listScoreDrafts()).length, 1);
  const currentSource = next.ui.window.document.getElementById('source') as HTMLSelectElement;
  currentSource.value = currentSource.querySelector<HTMLOptionElement>('option[value^="result:"]')!.value;
  currentSource.dispatchEvent(new next.ui.window.Event('change'));
  next.ui.window.document.querySelector<HTMLElement>('.source-options > summary')!.click();
  next.ui.window.document.getElementById('fresh')!.click();
  await waitForCondition(() => currentSource.value.startsWith('draft:') && currentSource.value !== `draft:${list[0]!.draftId}` && !(next.ui.window.document.getElementById('open') as HTMLButtonElement).disabled);
  assert.equal((await next.sdk.ui.listScoreDrafts()).length, 2);
});

test('SDK and trusted parent reject oversized Unicode score edits with the same atomic byte limit', async t => {
  const { fixture, dom } = await setup(t, false, 'transform');
  const picker = dom.window.document.getElementById('input') as HTMLSelectElement;
  picker.selectedIndex = 1; picker.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => Boolean(fixture.state.snapshot().input));
  const { ui, sdk, proxy } = await connectAuthoredSdk(t, dom, fixture); installNotationDom(ui.window);
  await sdk.ready(); await waitForCondition(() => Boolean(sdk.getState().input));
  const state = sdk.getState();
  const editor = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, { source: { kind: 'midi-input', artifactRef: state.input!.ref.id } });
  const opened = await editor.ready();
  const edits = [{ type: 'set-lyric' as const, noteId: 'note', verse: '1', text: '中🎵'.repeat(150000) }];
  await assert.rejects(editor.edit(edits, 0), /1 MiB/);
  const reply = new Promise<{ error: { message: string } }>(resolve => {
    ui.window.addEventListener('message', event => { if (event.data?.id === 999999) resolve(event.data); });
  });
  proxy.postMessage({ jsonrpc: '2.0', id: 999999, method: 'tool/scoreEdit', params: { editorId: opened.editorId, draftId: opened.draftId, expectedRevision: 0, edits } });
  assert.match((await reply).error.message, /1 MiB/);
  assert.equal(editor.getState().workspace.document.revision, 0); editor.dispose();
});

test('two real SDK score views retain independent annotation selection and publish only their current revision', async t => {
  const { fixture, dom, errors } = await setup(t, false, 'transform');
  const picker = dom.window.document.getElementById('input') as HTMLSelectElement; picker.selectedIndex = 1; picker.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => Boolean(fixture.state.snapshot().input));
  const { ui, sdk } = await connectAuthoredSdk(t, dom, fixture); installNotationDom(ui.window); await sdk.ready(); await waitForCondition(() => Boolean(sdk.getState().input));
  const source = { kind: 'midi-input' as const, artifactRef: sdk.getState().input!.ref.id };
  const first = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, { source }), second = sdk.ui.mountScoreEditor(ui.window.document.getElementById('second')!, { source });
  await Promise.all([first.ready(), second.ready()]);
  t.after(() => { first.dispose(); second.dispose(); });
  await waitForCondition(() => Boolean(scoreDoc(first.element).querySelector('[data-note-id]')) && Boolean(scoreDoc(second.element).querySelector('[data-note-id]')));
  const other = scoreDoc(second.element).querySelector<SVGElement>('[data-note-id]')!; const otherId = other.dataset.noteId!;
  other.dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
  const viewport = scoreDoc(second.element).querySelector<HTMLElement>('.score-canvas-scroll')!; viewport.scrollTop = 42; viewport.scrollLeft = 17;
  const published = await first.saveVersion(0); assert.equal(published.documentRevision, 0);
  const status = () => scoreDoc(first.element).querySelector<HTMLOutputElement>('.score-file-controls > output')!.textContent!;
  await waitForCondition(() => status().includes(`v${published.version.number}`));
  assert.match(status(), new RegExp(`v${published.version.number}`));
  const button = (label: string) => label === 'Apply annotation' ? scoreDoc(first.element).querySelector<HTMLButtonElement>('[data-score-action=apply-annotation]')! : scoreDoc(first.element).querySelector<HTMLButtonElement>(`button[data-label="${label}"]`)!;
  button('Add annotation…').click();
  const text = scoreDoc(first.element).querySelector<HTMLInputElement>('[name=annotation-text]')!; text.value = 'cantabile'; text.dispatchEvent(new ui.window.Event('input', { bubbles: true })); button('Apply annotation').click();
  await waitForCondition(() => first.getState().workspace.document.revision === 1 && second.getState().workspace.document.revision === 1 && Boolean(scoreDoc(first.element).querySelector('[data-annotation-id][aria-pressed=true]')));
  const selected = scoreDoc(first.element).querySelector<SVGElement>('[data-annotation-id][aria-pressed=true]')!.dataset.annotationId!;
  assert.equal(scoreDoc(first.element).querySelector('[data-note-id][aria-pressed=true]'), null);
  assert.equal(scoreDoc(second.element).querySelector(`[data-note-id="${otherId}"]`)!.getAttribute('aria-pressed'), 'true');
  assert.equal(scoreDoc(second.element).querySelector('[data-annotation-id][aria-pressed=true]'), null);
  assert.equal(viewport.scrollTop, 42); assert.equal(viewport.scrollLeft, 17); assert.equal(status(), '');
  const next = await first.saveVersion(1); assert.equal(next.documentRevision, 1); assert.notEqual(next.artifactRef, published.artifactRef); await waitForCondition(() => status().includes(`v${next.version.number}`)); assert.match(status(), new RegExp(`v${next.version.number}`));
  const changed = scoreDoc(first.element).querySelector<HTMLInputElement>('[name=annotation-text]')!; changed.value = 'dolce'; changed.dispatchEvent(new ui.window.Event('input', { bubbles: true })); button('Apply annotation').click();
  await waitForCondition(() => first.getState().workspace.document.revision === 2 && second.getState().workspace.document.revision === 2 && !button('Add annotation…').disabled);
  assert.equal(scoreDoc(first.element).querySelector(`[data-annotation-id="${selected}"]`)!.getAttribute('aria-pressed'), 'true');
  assert.equal(scoreDoc(second.element).querySelector(`[data-note-id="${otherId}"]`)!.getAttribute('aria-pressed'), 'true');
  button('Add annotation…').click();
  const category = scoreDoc(first.element).querySelector<HTMLSelectElement>('[name=annotation-type]')!; category.value = 'slur'; category.dispatchEvent(new ui.window.Event('change', { bubbles: true })); button('Pick end').click();
  await first.reload(); assert.equal(scoreDoc(first.element).querySelector('[name=annotation-type]'), null);
  assert.deepEqual(errors, []);
});

test('the mounted SDK score menu copies into a new measure and keeps its sibling view selection through undo', async t => {
  const { fixture, dom, errors } = await setup(t, false, 'transform');
  const picker = dom.window.document.getElementById('input') as HTMLSelectElement; picker.selectedIndex = 1; picker.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => Boolean(fixture.state.snapshot().input));
  const { ui, sdk } = await connectAuthoredSdk(t, dom, fixture); installNotationDom(ui.window);
  await sdk.ready(); await waitForCondition(() => Boolean(sdk.getState().input));
  const source = { kind: 'midi-input' as const, artifactRef: sdk.getState().input!.ref.id };
  const first = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, { source }), second = sdk.ui.mountScoreEditor(ui.window.document.getElementById('second')!, { source });
  await Promise.all([first.ready(), second.ready()]);
  await waitForCondition(() => scoreDoc(first.element).querySelectorAll('[data-note-id]').length >= 3 && scoreDoc(second.element).querySelectorAll('[data-note-id]').length >= 3);
  const heads = [...scoreDoc(first.element).querySelectorAll<SVGElement>('[data-note-id]')], originalId = heads[0]!.dataset.noteId!, siblingId = heads[1]!.dataset.noteId!;
  heads[0]!.dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
  scoreDoc(second.element).querySelector(`[data-note-id="${siblingId}"]`)!.dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
  const initial = inspectScoreDocument(first.getState().workspace.document), part = initial.parts.find(part => part.id === initial.notes.find(note => note.id === originalId)!.partId)!;
  const menu = [...scoreDoc(first.element).querySelectorAll<HTMLButtonElement>('button[aria-haspopup=menu]')].find(button => button.textContent?.startsWith('Edit'))!; menu.click();
  const passages = [...scoreDoc(first.element).querySelectorAll<HTMLButtonElement>('[role=menuitem][aria-haspopup=menu]')]
    .find(button => button.textContent === 'Passages')!;
  passages.click();
  const copy = scoreDoc(first.element).querySelector<HTMLButtonElement>('[data-label="Copy to…"]')!;
  assert.equal(copy.closest('[hidden]'), null);
  copy.click();
  scoreDoc(first.element).querySelector<HTMLInputElement>('[name=transform-measure]')!.value = String(part.measures.length + 1);
  scoreDoc(first.element).querySelector<HTMLInputElement>('[name=transform-beat]')!.value = '1';
  scoreDoc(first.element).querySelector<HTMLButtonElement>('.score-transform-properties [data-label=Apply]')!.click();
  await waitForCondition(() => first.getState().workspace.document.revision === 1 && !scoreDoc(first.element).querySelector('.score-transform-properties'));
  await waitForCondition(() => Boolean(scoreDoc(first.element).querySelector('[data-note-id][aria-pressed=true]')));
  const selected = scoreDoc(first.element).querySelector<SVGElement>('[data-note-id][aria-pressed=true]')!.dataset.noteId!;
  assert.notEqual(selected, originalId); assert.ok(inspectScoreDocument(first.getState().workspace.document).notes.some(note => note.id === originalId));
  await waitForCondition(() => scoreDoc(second.element).querySelector(`[data-note-id="${siblingId}"]`)?.getAttribute('aria-pressed') === 'true');
  const undo = scoreDoc(first.element).querySelector<HTMLButtonElement>('[data-icon-label=Undo]')!; await waitForCondition(() => !undo.disabled); undo.click();
  await waitForCondition(() => first.getState().workspace.document.revision === 2 && !scoreDoc(first.element).querySelector<HTMLButtonElement>('[data-icon-label=Redo]')!.disabled);
  await waitForCondition(() => scoreDoc(first.element).querySelector(`[data-note-id="${originalId}"]`)?.getAttribute('aria-pressed') === 'true');
  first.dispose(); second.dispose(); assert.deepEqual(errors, []);
});

test('child cut waits for write and reports stale or unknown outcomes without retry', async t => {
  const { fixture, dom } = await setup(t, false, 'transform');
  const picker = dom.window.document.getElementById('input') as HTMLSelectElement; picker.selectedIndex = 1; picker.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => Boolean(fixture.state.snapshot().input));
  const { ui, sdk } = await connectAuthoredSdk(t, dom, fixture, true); await sdk.ready(); await waitForCondition(() => Boolean(sdk.getState().input));
  const editor = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, { source: { kind: 'midi-input', artifactRef: sdk.getState().input!.ref.id } });
  const opened = await editor.ready(); t.after(() => editor.dispose());
  const note = inspectScoreDocument(opened.workspace.document).notes.find(value => value.kind === 'pitched')!, doc = scoreDoc(editor.element);
  class Item { constructor(readonly items: Record<string, Promise<Blob>>) {} }
  Object.defineProperty(dom.window, 'ClipboardItem', { value: Item });
  let mode: 'fail' | 'hold' | 'ok' = 'fail', started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  Object.defineProperty(dom.window.navigator, 'clipboard', { value: { async write(items: Item[]) {
    await items[0]!.items['text/plain']; started.resolve(); if (mode === 'fail') throw new Error('denied'); if (mode === 'hold') await release.promise;
  } } });
  const error = () => [...doc.querySelectorAll<HTMLElement>('.score-error:not([hidden])')].map(node => node.textContent).join(' ');
  async function startCut() {
    await waitForCondition(() => doc.querySelector('.score-workspace')?.getAttribute('aria-busy') === 'false' && Boolean(doc.querySelector(`[data-note-id="${note.id}"]`)));
    const head = doc.querySelector<SVGElement>(`[data-note-id="${note.id}"]`)!; head.focus(); head.dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
    await waitForCondition(() => head.getAttribute('aria-pressed') === 'true');
    head.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'x', metaKey: true, bubbles: true, cancelable: true }));
  }
  await startCut(); await waitForCondition(() => error().includes('clipboard could not be accessed')); assert.equal(editor.getState().workspace.document.revision, 0);
  mode = 'hold'; started = Promise.withResolvers(); release = Promise.withResolvers(); await startCut(); await started.promise;
  await editor.edit([{ type: 'set-pitch', noteId: note.id, pitch: { step: 'D', octave: 4 } }], 0);
  await waitForCondition(() => doc.querySelector(`[data-note-id="${note.id}"]`)?.getAttribute('aria-label')?.includes('D4') === true);
  release.resolve(); await waitForCondition(() => error().includes('Copied, but the score changed'));
  assert.equal(editor.getState().workspace.document.revision, 1); assert.ok(inspectScoreDocument(editor.getState().workspace.document).notes.some(value => value.id === note.id));
  const { ToolScoreOperationError } = await import('../../../src/app/tools/interactive-scores.js');
  const operation = fixture.state.scores.clipboardOperation.bind(fixture.state.scores); let attempts = 0, failure: 'before' | 'after' = 'before';
  t.mock.method(fixture.state.scores, 'clipboardOperation', (...args: Parameters<typeof fixture.state.scores.clipboardOperation>) => { const [scope, method, params] = args;
    if (method === 'clipboard_cut') { attempts++; if (failure === 'before') return Promise.reject(new ToolScoreOperationError(new Error('lost reply'), editor.getState())); return operation(scope, method, params).then(value => { throw new ToolScoreOperationError(new Error('lost reply'), value as import('../../../src/tools/score-contract.js').ToolScoreState); }); }
    return operation(scope, method, params);
  });
  mode = 'ok'; await startCut(); await waitForCondition(() => error().includes('cut result could not be confirmed')); assert.equal(attempts, 1);
  const insert = doc.querySelector<HTMLButtonElement>('button[data-label="Insert mode"]')!;
  await waitForCondition(() => !insert.disabled); insert.click(); assert.equal(insert.getAttribute('aria-pressed'), 'true');
  failure = 'after'; await startCut(); await waitForCondition(() => attempts === 2 && editor.getState().workspace.document.revision === 2);
  await waitForCondition(() => error().includes('cut result could not be confirmed'));
  const remaining = inspectScoreDocument(editor.getState().workspace.document).notes.filter(value => value.kind === 'pitched');
  assert.deepEqual(remaining.map(value => [value.midiPitch, value.at]), [[64, '0'], [67, '1']]);
});
test('private component consumes its nonce once and rejects forged public clipboard requests', async t => {
  const { fixture, dom } = await setup(t, false, 'transform');
  const picker = dom.window.document.getElementById('input') as HTMLSelectElement;
  picker.selectedIndex = 1; picker.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => Boolean(fixture.state.snapshot().input));
  const { ui, sdk, proxy, registrations } = await connectAuthoredSdk(t, dom, fixture);
  await sdk.ready(); await waitForCondition(() => Boolean(sdk.getState().input));
  const editor = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, { source: { kind: 'midi-input', artifactRef: sdk.getState().input!.ref.id } });
  await editor.ready(); t.after(() => editor.dispose());
  assert.equal(registrations.length, 1);
  for (const nonce of [registrations[0]!.nonce, 'wrong-nonce']) {
    const forged = new MessageChannel(), closed = new Promise<void>(resolve => forged.port1.once('close', resolve));
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', { origin: 'null', data: { type: 'score-component-register', nonce }, ports: [forged.port2 as unknown as MessagePort] }));
    await closed; forged.port1.close();
  }
  const reply = new Promise<{ error: { message: string } }>(resolve => ui.window.addEventListener('message', event => { if (event.data?.id === 987654) resolve(event.data); }));
  proxy.postMessage({ jsonrpc: '2.0', id: 987654, method: 'tool/clipboard_read', params: {} });
  assert.match((await reply).error.message, /Unknown tool operation/);
});

test('disposing one score view before clipboard write finishes prevents cut and keeps its sibling owner', async t => {
  const { fixture, dom } = await setup(t, false, 'transform');
  const picker = dom.window.document.getElementById('input') as HTMLSelectElement; picker.selectedIndex = 1; picker.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => Boolean(fixture.state.snapshot().input));
  const { ui, sdk, channels, proxy } = await connectAuthoredSdk(t, dom, fixture, true); await sdk.ready(); await waitForCondition(() => Boolean(sdk.getState().input));
  const source = { kind: 'midi-input' as const, artifactRef: sdk.getState().input!.ref.id };
  const first = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, { source }), second = sdk.ui.mountScoreEditor(ui.window.document.getElementById('second')!, { source });
  const [opened] = await Promise.all([first.ready(), second.ready()]); t.after(() => { first.dispose(); second.dispose(); });
  const note = inspectScoreDocument(opened.workspace.document).notes.find(value => value.kind === 'pitched')!, doc = scoreDoc(first.element);
  class Item { constructor(readonly items: Record<string, Promise<Blob>>) {} }
  Object.defineProperty(dom.window, 'ClipboardItem', { value: Item });
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), finished = Promise.withResolvers<void>();
  Object.defineProperty(dom.window.navigator, 'clipboard', { value: { async write(items: Item[]) { await items[0]!.items['text/plain']; started.resolve(); await release.promise; finished.resolve(); } } });
  const original = fixture.state.scores.clipboardOperation.bind(fixture.state.scores); let cuts = 0;
  t.mock.method(fixture.state.scores, 'clipboardOperation', (...args: Parameters<typeof fixture.state.scores.clipboardOperation>) => { const [scope, method, params] = args; if (method === 'clipboard_cut') cuts++; return original(scope, method, params); });
  await waitForCondition(() => Boolean(doc.querySelector(`[data-note-id="${note.id}"]`)));
  const head = doc.querySelector<SVGElement>(`[data-note-id="${note.id}"]`)!; head.focus(); head.dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
  await waitForCondition(() => head.getAttribute('aria-pressed') === 'true');
  head.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'x', metaKey: true, bubbles: true, cancelable: true })); await started.promise;
  const port = channels.get(first.element as HTMLIFrameElement)!.port1, sendPort = port.postMessage.bind(port), sendProxy = proxy.postMessage.bind(proxy);
  let childDisposeHeld = false; const held: unknown[] = [];
  port.postMessage = ((value: unknown) => { if ((value as { type?: string })?.type === 'dispose') { childDisposeHeld = true; return; } sendPort(value); }) as typeof port.postMessage;
  proxy.postMessage = value => { if ((value as { method?: string })?.method === 'tool/scoreComponentDispose') held.push(value); else sendProxy(value); };
  const localClosed = new Promise<void>(resolve => port.once('close', resolve));
  first.dispose(); release.resolve(); await finished.promise; await localClosed;
  await second.edit([{ type: 'set-pitch', noteId: note.id, pitch: { step: 'D', octave: 4 } }], 0);
  assert.equal(childDisposeHeld, true); assert.equal(held.length, 1); assert.equal(cuts, 0); assert.equal(second.getState().workspace.document.revision, 1);
  for (const value of held) sendProxy(value);
});
test('private clipboard inspection and multi-lane paste preserve the anchor and one-step undo', async t => {
  const { fixture, dom } = await setup(t, false, 'transform');
  const picker = dom.window.document.getElementById('input') as HTMLSelectElement;
  picker.selectedIndex = 1; picker.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => Boolean(fixture.state.snapshot().input));
  const { ui, sdk, channels } = await connectAuthoredSdk(t, dom, fixture); await sdk.ready(); await waitForCondition(() => Boolean(sdk.getState().input));
  const editor = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, { source: { kind: 'midi-input', artifactRef: sdk.getState().input!.ref.id } });
  const opened = await editor.ready(); t.after(() => editor.dispose());
  const { importScoreDocument } = await import('../../../src/score/document.js');
  const { createScoreEditor } = await import('../../../src/score/editor.js');
  const source = importScoreDocument('<score-partwise><part-list><score-part id="S1"><part-name>One</part-name></score-part><score-part id="S2"><part-name>Two</part-name></score-part></part-list><part id="S1"><measure><attributes><divisions>1</divisions></attributes><note id="a"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice></note></measure></part><part id="S2"><measure><attributes><divisions>1</divisions></attributes><note id="b"><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice></note></measure></part></score-partwise>');
  const sourceEditor = await createScoreEditor(source);
  const text = sourceEditor.prepareClipboard(['a', 'b'], 'b', 0).text;
  const destination = inspectScoreDocument(opened.workspace.document).parts[0]!.id;
  const target = { partId: destination, measureIndex: 0, offset: '3', voice: '1', staff: 1 };
  type Reply = { id?: number; error?: string; result: import('../../../src/tools/score-contract.js').ToolScoreUpdate & import('../../../src/score/clipboard-inspect.js').ScoreClipboardInspection };
  const send = (id: number, method: string, params: unknown) => new Promise<Reply>(resolve => {
    const port = channels.get(editor.element as HTMLIFrameElement)!.port1, listener = (value: Reply) => { if (value.id === id) { port.off('message', listener); resolve(value); } };
    port.on('message', listener); port.postMessage({ id, method, params });
  });
  const params = { draftId: opened.draftId, expectedRevision: 0, text, target };
  const inspection = (await send(701, 'clipboard_inspect', params)).result;
  assert.equal(inspection.lanes.length, 2);
  const lanes = inspection.lanes.map((lane: { id: string }) => ({ lane: lane.id, to: { partId: destination, voice: lane.id === inspection.anchorLane ? '1' : '2', staff: 1 } }));
  const pasted = await send(702, 'clipboard_paste', { ...params, lanes });
  assert.equal(pasted.error, undefined); assert.equal(pasted.result.workspace.document.revision, 1);
  assert.equal(inspectScoreDocument(pasted.result.workspace.document).notes.find(value => value.id === pasted.result.edit!.selection![0])!.midiPitch, 67);
  const undone = await editor.history('undo', 1); assert.equal(undone.workspace.document.revision, 2);
  assert.deepEqual(inspectScoreDocument(undone.workspace.document).notes.map(note => note.midiPitch), inspectScoreDocument(opened.workspace.document).notes.map(note => note.midiPitch));
  const overlay = { ...params, expectedRevision: 2, cue: {}, target: { ...target, offset: '0' } };
  assert.ok((await send(703,'clipboard_paste',overlay)).error);
  const one = { ...overlay, text: sourceEditor.prepareClipboard(['b'],'b',0).text };
  assert.equal((await send(704,'clipboard_inspect',one)).result.cue?.label,'Two');
  const added = (await send(705,'clipboard_paste',one)).result;
  const cue = inspectScoreDocument(added.workspace.document).notes.find(value=>value.id===added.edit!.selection![0])!;
  assert.ok(cue.cue); assert.notEqual(cue.voice,target.voice);
});

test('embedded score keyboard paste focuses the new anchor after its rendered state arrives', async t => {
  const { fixture, dom } = await setup(t, false, 'transform');
  const picker = dom.window.document.getElementById('input') as HTMLSelectElement;
  picker.selectedIndex = 1; picker.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => Boolean(fixture.state.snapshot().input));
  const { ui, sdk } = await connectAuthoredSdk(t, dom, fixture, true); await sdk.ready(); await waitForCondition(() => Boolean(sdk.getState().input));
  const editor = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, { source: { kind: 'midi-input', artifactRef: sdk.getState().input!.ref.id } });
  const opened = await editor.ready(); t.after(() => editor.dispose());
  const { createScoreEditor } = await import('../../../src/score/editor.js');
  const sourceId = inspectScoreDocument(opened.workspace.document).notes.find(note => note.kind === 'pitched')!.id;
  const text = (await createScoreEditor(importScoreDocument(opened.workspace.document.xml))).prepareClipboard([sourceId], sourceId, 0).text;
  Object.defineProperty(dom.window.navigator, 'clipboard', { value: { async readText() { return text; } } });
  const rest = inspectScoreDocument(opened.workspace.document).notes.find(note => note.kind === 'rest')!;
  const doc = scoreDoc(editor.element); await waitForCondition(() => Boolean(doc.querySelector(`[data-note-id="${rest.id}"]`)));
  const target = doc.querySelector<SVGElement>(`[data-note-id="${rest.id}"]`)!; target.focus(); target.dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
  await waitForCondition(() => target.getAttribute('aria-pressed') === 'true');
  target.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'v', metaKey: true, bubbles: true, cancelable: true }));
  await waitForCondition(() => editor.getState().workspace.document.revision === 1);
  await waitForCondition(() => doc.activeElement?.getAttribute('data-note-id') !== null && doc.activeElement?.getAttribute('aria-pressed') === 'true');
  const selected = doc.activeElement!.getAttribute('data-note-id'); assert.notEqual(selected, rest.id);
  await editor.history('undo', 1); await waitForCondition(() => editor.getState().workspace.document.revision === 2);
});

test('public score export cancels before handoff on dispose and rejects concurrent or later exports', async t => {
  const { fixture, dom } = await setup(t, false, 'transform');
  const picker = dom.window.document.getElementById('input') as HTMLSelectElement; picker.selectedIndex = 1; picker.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => Boolean(fixture.state.snapshot().input));
  const { ui, sdk } = await connectAuthoredSdk(t, dom, fixture); await sdk.ready(); await waitForCondition(() => Boolean(sdk.getState().input));
  const source = { kind: 'midi-input' as const, artifactRef: sdk.getState().input!.ref.id };
  const first = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, { source }), second = sdk.ui.mountScoreEditor(ui.window.document.getElementById('second')!, { source });
  await Promise.all([first.ready(), second.ready()]); t.after(() => { first.dispose(); second.dispose(); });
  const started = Promise.withResolvers<void>(), aborted = Promise.withResolvers<void>();
  const request = dom.window.fetch;
  dom.window.fetch = (input, init) => {
    if (!String(input).startsWith('/export/midi?')) return request(input, init);
    return new Promise((_resolve, reject) => {
      started.resolve(); init!.signal!.addEventListener('abort', () => { aborted.resolve(); reject(new Error('aborted')); }, { once: true });
    });
  };
  const exporting = first.export('midi', 0); await started.promise;
  await assert.rejects(first.export('musicxml', 0), /already in progress/);
  first.dispose(); await aborted.promise; assert.equal(await exporting, 'cancelled');
  await assert.rejects(first.export('musicxml', 0), /disposed/);
  assert.equal(second.getState().workspace.document.revision, 0);
});

for (const phase of ['initial', 'final'] as const) test(`tool notation export cancels its ${phase} host read while an accepted edit is waiting to save`, { timeout: 15_000 }, async t => {
  const { fixture, dom } = await setup(t, false, 'transform');
  const picker = dom.window.document.getElementById('input') as HTMLSelectElement;
  picker.selectedIndex = 1; picker.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => Boolean(fixture.state.snapshot().input));
  const { ui, sdk, channels } = await connectAuthoredSdk(t, dom, fixture);
  await sdk.ready();
  await waitForCondition(() => Boolean(sdk.getState().input));
  const editor = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, { source: { kind: 'midi-input', artifactRef: sdk.getState().input!.ref.id } });
  const opened = await editor.ready(); t.after(() => editor.dispose());
  const note = inspectScoreDocument(opened.workspace.document).notes.find(node => !!node.pitch)!;
  const locked = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const editIssued = Promise.withResolvers<void>(), readEntered = Promise.withResolvers<void>(), readSettled = Promise.withResolvers<void>();
  const operation = fixture.state.scores.operation.bind(fixture.state.scores);
  t.mock.method(fixture.state.scores, 'operation', (...args: Parameters<typeof operation>) => {
    const task = operation(...args);
    if (args[1] === 'scoreEdit') editIssued.resolve();
    return task;
  });
  const read = fixture.state.scores.exportState.bind(fixture.state.scores);
  let reads = 0, editFinished = false, readCancelled = false, arrivals = 0;
  let held: Promise<void> | undefined, edit: ReturnType<typeof editor.edit> | undefined;
  async function holdEdit() {
    held = withStorageTransaction(fixture.directory, async () => { locked.resolve(); await release.promise; });
    await locked.promise;
    edit = editor.edit([{ type: 'set-pitch', noteId: note.id, pitch: { step: 'A', octave: 4 } }], 0);
    void edit.then(() => { editFinished = true; }, () => { editFinished = true; });
    await editIssued.promise;
  }
  t.mock.method(fixture.state.scores, 'exportState', async (...args: Parameters<typeof read>) => {
    const readNumber = ++reads;
    if (phase === 'final' && readNumber === 1) {
      const snapshot = await read(...args);
      await holdEdit();
      return snapshot;
    }
    const pending = read(...args);
    readEntered.resolve();
    try { return await pending; }
    catch (error) { readCancelled = args[2]?.aborted === true; throw error; }
    finally { readSettled.resolve(); }
  });
  Object.defineProperty(dom.window, 'webkit', { value: { messageHandlers: { scoreFile: { postMessage() { arrivals++; } } } } });
  async function exportAndCancel() {
    if (phase === 'initial') {
      const controller = new ui.window.AbortController();
      const exporting = editor.export('svg', 0, { pitchView: 'concert', signal: controller.signal });
      await waitForPromiseWithSignal(Promise.race([readEntered.promise, exporting.then(() => assert.fail('Export completed before the expected host read'))]), t.signal);
      controller.abort();
      assert.equal(await waitForPromiseWithSignal(exporting, t.signal), 'cancelled');
      return;
    }
    const port = channels.get(editor.element as HTMLIFrameElement)!.port1;
    const receipt = Promise.withResolvers<void>();
    const receive = (value: { result?: unknown }) => { if (value.result === 'cancelled') receipt.resolve(); };
    port.on('message', receive);
    try {
      const pane = scoreDoc(editor.element);
      const file = () => pane.querySelector('[role=menu][aria-label=File]');
      await waitForCondition(() => Boolean(file()));
      (file()!.previousElementSibling as HTMLButtonElement).click();
      file()!.querySelector<HTMLButtonElement>('[data-label="Export score"]')!.click();
      const formats = pane.querySelector('[role=menu][aria-label="Export score"]')!;
      [...formats.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'MusicXML')!.click();
      await waitForPromiseWithSignal(readEntered.promise, t.signal);
      pane.querySelector<HTMLButtonElement>('[data-label="Cancel export"]')!.click();
      await waitForPromiseWithSignal(receipt.promise, t.signal);
    } finally { port.off('message', receive); }
  }
  try {
    if (phase === 'initial') await holdEdit();
    await exportAndCancel();
    await waitForPromiseWithSignal(readSettled.promise, t.signal);
    assert.equal(readCancelled, true);
    assert.equal(editFinished, false);
    assert.equal(arrivals, 0);
    assert.equal(reads, phase === 'initial' ? 1 : 2);
  } finally {
    release.resolve();
    await held;
    if (edit) assert.equal((await edit).workspace.document.revision, 1);
  }
});

test('a throwing score subscriber is reported without interrupting commands or sibling updates', async t => {
  const { fixture, dom } = await setup(t, false, 'transform');
  const picker = dom.window.document.getElementById('input') as HTMLSelectElement; picker.selectedIndex = 1; picker.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => Boolean(fixture.state.snapshot().input));
  const { ui, sdk } = await connectAuthoredSdk(t, dom, fixture); await sdk.ready(); await waitForCondition(() => Boolean(sdk.getState().input));
  const source = { kind: 'midi-input' as const, artifactRef: sdk.getState().input!.ref.id };
  const first = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, { source }), second = sdk.ui.mountScoreEditor(ui.window.document.getElementById('second')!, { source });
  const opened = await first.ready(); await second.ready(); t.after(() => { first.dispose(); second.dispose(); });
  let notified = 0, sameHandle = 0; first.onStateChange(() => { throw new ui.window.Error('subscriber boom'); }); first.onStateChange(() => { sameHandle++; }); second.onStateChange(() => { notified++; });
  const note = inspectScoreDocument(opened.workspace.document).notes.find(value => value.kind === 'pitched')!;
  const changed = await first.edit([{ type: 'set-pitch', noteId: note.id, pitch: { step: 'D', octave: 4 } }], 0);
  assert.equal(changed.workspace.document.revision, 1); await waitForCondition(() => second.getState().workspace.document.revision === 1);
  assert.ok(notified > 0); assert.ok(sameHandle > 0); assert.match(dom.window.document.getElementById('uiError')!.textContent!, /subscriber boom/);
});

test('authored score command search uses its local File menu and survives sibling disposal', async t => {
  const { fixture, dom } = await setup(t, false, 'transform');
  const picker = dom.window.document.getElementById('input') as HTMLSelectElement;
  picker.selectedIndex = 1; picker.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => Boolean(fixture.state.snapshot().input));
  const { ui, sdk } = await connectAuthoredSdk(t, dom, fixture);
  await sdk.ready(); await waitForCondition(() => Boolean(sdk.getState().input));
  const source = { kind: 'midi-input' as const, artifactRef: sdk.getState().input!.ref.id };
  const first = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, { source });
  const second = sdk.ui.mountScoreEditor(ui.window.document.getElementById('second')!, { source });
  t.after(() => { first.dispose(); second.dispose(); });
  await Promise.all([first.ready(), second.ready()]);
  const entrySelector = '[data-score-command=findCommands]';
  await waitForCondition(() => [first, second].every(view => !!scoreDoc(view.element).querySelector(entrySelector)));
  const open = (view: typeof first, value: string) => {
    const document = scoreDoc(view.element);
    const find = document.querySelector<HTMLButtonElement>(entrySelector)!;
    (find.closest('[role=menu]')!.previousElementSibling as HTMLButtonElement).click();
    find.click();
    const query = document.querySelector<HTMLInputElement>('[role=combobox][aria-label="Find command…"]')!;
    query.value = value;
    query.dispatchEvent(new document.defaultView!.Event('input', { bubbles: true }));
    assert.equal(document.activeElement, query);
    return { document, query };
  };
  const a = open(first, 'File save version');
  assert.equal(a.document.getElementById(a.query.getAttribute('aria-activedescendant')!)?.firstElementChild?.textContent, 'Save version');
  const b = open(second, 'File export score');
  first.dispose();
  assert.equal(first.element.isConnected, false);
  assert.equal(b.document.activeElement, b.query);
  (b.document.getElementById(b.query.getAttribute('aria-activedescendant')!) as HTMLElement).click();
  const exportMenu = b.document.querySelector<HTMLElement>('[role=menu][aria-label="Export score"]')!;
  assert.equal(exportMenu.hidden, false);
  assert.equal(b.document.activeElement?.parentElement, exportMenu);
  assert.equal(second.getState().workspace.document.revision, 0);
});

test('parent disconnect settles pending clipboard work and disables the remaining child view', async t => {
  const { fixture, dom } = await setup(t, false, 'transform');
  const picker = dom.window.document.getElementById('input') as HTMLSelectElement; picker.selectedIndex = 1; picker.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => Boolean(fixture.state.snapshot().input));
  const { ui, sdk } = await connectAuthoredSdk(t, dom, fixture, true); await sdk.ready(); await waitForCondition(() => Boolean(sdk.getState().input));
  const editor = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, { source: { kind: 'midi-input', artifactRef: sdk.getState().input!.ref.id } });
  const opened = await editor.ready(); t.after(() => editor.dispose());
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<string>();
  Object.defineProperty(dom.window.navigator, 'clipboard', { value: { readText() { started.resolve(); return release.promise; } } });
  const rest = inspectScoreDocument(opened.workspace.document).notes.find(note => note.kind === 'rest')!;
  const doc = scoreDoc(editor.element); await waitForCondition(() => Boolean(doc.querySelector(`[data-note-id="${rest.id}"]`)));
  const target = doc.querySelector<SVGElement>(`[data-note-id="${rest.id}"]`)!; target.focus(); target.dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
  target.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'v', metaKey: true, bubbles: true, cancelable: true })); await started.promise;
  await fixture.bridge.close();
  await waitForCondition(() => doc.querySelector<HTMLElement>('.score-workspace')?.inert === true && doc.querySelector<HTMLElement>('.score-error:not([hidden])')?.textContent?.includes('disconnected') === true);
  await waitForCondition(() => doc.querySelector('.score-workspace')?.getAttribute('aria-busy') === 'false');
  release.resolve('LiveSmith-Score-Clipboard/1;deflate-base64\ninvalid'); await new Promise(resolve => setImmediate(resolve));
  assert.equal(editor.getState().workspace.document.revision, 0);
});

test('disconnect reports an in-flight child mutation as unknown and releases workspace busy state', async t => {
  const { fixture, dom } = await setup(t, false, 'transform');
  const picker = dom.window.document.getElementById('input') as HTMLSelectElement; picker.selectedIndex = 1; picker.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => Boolean(fixture.state.snapshot().input));
  const { ui, sdk } = await connectAuthoredSdk(t, dom, fixture); await sdk.ready(); await waitForCondition(() => Boolean(sdk.getState().input));
  const editor = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, { source: { kind: 'midi-input', artifactRef: sdk.getState().input!.ref.id } });
  await editor.ready(); t.after(() => editor.dispose());
  const operation = fixture.state.scores.operation.bind(fixture.state.scores), started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  t.mock.method(fixture.state.scores, 'operation', async (...args: Parameters<typeof fixture.state.scores.operation>) => {
    if (args[1] === 'scoreEdit') { started.resolve(); await release.promise; }
    return operation(...args);
  });
  const doc = scoreDoc(editor.element); await waitForCondition(() => Boolean(doc.querySelector('[data-note-id]')));
  const note = doc.querySelector<SVGElement>('[data-note-id]')!; note.dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
  const pitch = doc.querySelector<HTMLSelectElement>('[name="pitch"]')!; pitch.value = 'D'; pitch.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
  doc.querySelector<HTMLButtonElement>('button[data-label="Apply"]')!.click(); await started.promise;
  const channel = new URL(fixture.bridge.url); channel.pathname = '/channel'; channel.protocol = 'ws:';
  const replacement = new WebSocket(channel, { origin: new URL(fixture.bridge.url).origin });
  await new Promise<void>((resolve, reject) => { replacement.once('open', resolve); replacement.once('error', reject); });
  t.after(() => replacement.terminate());
  await waitForCondition(() => doc.querySelector<HTMLElement>('.score-workspace')?.inert === true && doc.querySelector('.score-workspace')?.getAttribute('aria-busy') === 'false');
  assert.match([...doc.querySelectorAll<HTMLElement>('.score-error:not([hidden])')].map(node => node.textContent).join(' '), /result could not be confirmed/);
  release.resolve();
});

test('a child export handed to the system receives its actual result after parent disconnect', async t => {
  const { fixture, dom } = await setup(t, false, 'transform');
  const picker = dom.window.document.getElementById('input') as HTMLSelectElement; picker.selectedIndex = 1; picker.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => Boolean(fixture.state.snapshot().input));
  const { ui, sdk, channels } = await connectAuthoredSdk(t, dom, fixture); await sdk.ready(); await waitForCondition(() => Boolean(sdk.getState().input));
  const editor = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, { source: { kind: 'midi-input', artifactRef: sdk.getState().input!.ref.id } });
  await editor.ready(); t.after(() => editor.dispose());
  let save: { id: string } | undefined;
  Object.defineProperty(dom.window, 'webkit', { value: { messageHandlers: { scoreFile: { postMessage(value: { id: string }) { save = value; } } } } });
  const doc = scoreDoc(editor.element), file = () => doc.querySelector<HTMLElement>('[role=menu][aria-label=File]');
  await waitForCondition(() => !!file());
  (file()!.previousElementSibling as HTMLButtonElement).click();
  file()!.querySelector<HTMLButtonElement>('button[data-label="Export score"]')!.click();
  const formats = doc.querySelector<HTMLElement>('[role=menu][aria-label="Export score"]')!;
  assert.equal(formats.hidden, false);
  [...formats.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(node => node.textContent === 'MusicXML')!.click();
  await waitForCondition(() => Boolean(save));
  const result = new Promise<{ result?: string }>(resolve => { const listener = (value: { result?: string }) => { if (value.result === 'saved') { channels.get(editor.element as HTMLIFrameElement)!.port1.off('message', listener); resolve(value); } }; channels.get(editor.element as HTMLIFrameElement)!.port1.on('message', listener); });
  const channel = new URL(fixture.bridge.url); channel.pathname = '/channel'; channel.protocol = 'ws:';
  const replacement = new WebSocket(channel, { origin: new URL(fixture.bridge.url).origin });
  await new Promise<void>((resolve, reject) => { replacement.once('open', resolve); replacement.once('error', reject); }); t.after(() => replacement.terminate());
  await waitForCondition(() => doc.querySelector<HTMLElement>('.score-workspace')?.inert === true);
  (dom.window as unknown as { LiveSmithScoreFiles: { receive(value: unknown): void } }).LiveSmithScoreFiles.receive({ id: save!.id, status: 'saved' });
  assert.equal((await result).result, 'saved');
});

test('public reload cancels a child cut still waiting for clipboard write', async t => {
  const { fixture, dom } = await setup(t, false, 'transform');
  const picker = dom.window.document.getElementById('input') as HTMLSelectElement; picker.selectedIndex = 1; picker.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => Boolean(fixture.state.snapshot().input));
  const { ui, sdk } = await connectAuthoredSdk(t, dom, fixture, true); await sdk.ready(); await waitForCondition(() => Boolean(sdk.getState().input));
  const editor = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, { source: { kind: 'midi-input', artifactRef: sdk.getState().input!.ref.id } });
  const opened = await editor.ready(); t.after(() => editor.dispose());
  const doc = scoreDoc(editor.element), note = inspectScoreDocument(opened.workspace.document).notes.find(value => value.kind === 'pitched')!;
  class Item { constructor(readonly items: Record<string, Promise<Blob>>) {} }
  Object.defineProperty(dom.window, 'ClipboardItem', { value: Item });
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(); let writes = 0, cuts = 0;
  Object.defineProperty(dom.window.navigator, 'clipboard', { value: { async write(items: Item[]) { writes++; await items[0]!.items['text/plain']; started.resolve(); await release.promise; } } });
  const original = fixture.state.scores.clipboardOperation.bind(fixture.state.scores);
  t.mock.method(fixture.state.scores, 'clipboardOperation', (...args: Parameters<typeof fixture.state.scores.clipboardOperation>) => { if (args[1] === 'clipboard_cut') cuts++; return original(...args); });
  await waitForCondition(() => Boolean(doc.querySelector(`[data-note-id="${note.id}"]`)));
  const head = doc.querySelector<SVGElement>(`[data-note-id="${note.id}"]`)!; head.focus(); head.dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
  await waitForCondition(() => head.getAttribute('aria-pressed') === 'true');
  head.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'x', metaKey: true, bubbles: true, cancelable: true })); await started.promise;
  await editor.reload(); release.resolve(); await waitForCondition(() => doc.querySelector('.score-workspace')?.getAttribute('aria-busy') === 'false');
  assert.equal(writes, 1); assert.equal(cuts, 0); assert.equal(editor.getState().workspace.document.revision, 0);
});

test('clipboard validation errors reach the embedded score in Chinese and a later paste recovers', async t => {
  const { fixture, dom } = await setup(t, false, 'transform');
  const picker = dom.window.document.getElementById('input') as HTMLSelectElement; picker.selectedIndex = 1; picker.dispatchEvent(new dom.window.Event('change'));
  await waitForCondition(() => Boolean(fixture.state.snapshot().input));
  const { ui, sdk } = await connectAuthoredSdk(t, dom, fixture, true); await sdk.ready(); await waitForCondition(() => Boolean(sdk.getState().input));
  const editor = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, { source: { kind: 'midi-input', artifactRef: sdk.getState().input!.ref.id } });
  const opened = await editor.ready(); t.after(() => editor.dispose());
  const doc = scoreDoc(editor.element), note = inspectScoreDocument(opened.workspace.document).notes.find(value => value.kind === 'pitched')!, rest = inspectScoreDocument(opened.workspace.document).notes.find(value => value.kind === 'rest')!;
  const { createScoreEditor } = await import('../../../src/score/editor.js');
  const valid = (await createScoreEditor(importScoreDocument(opened.workspace.document.xml))).prepareClipboard([note.id], note.id, 0).text;
  let clipboard = 'LiveSmith-Score-Clipboard/1;deflate-base64\nprivate-invalid-payload';
  Object.defineProperty(dom.window.navigator, 'clipboard', { value: { async readText() { return clipboard; } } });
  fixture.state.updateLanguage('zh-CN'); await waitForCondition(() => doc.documentElement.lang === 'zh-CN');
  async function paste() {
    await waitForCondition(() => Boolean(doc.querySelector(`[data-note-id="${rest.id}"]`)) && doc.querySelector('.score-workspace')?.getAttribute('aria-busy') === 'false');
    const head = doc.querySelector<SVGElement>(`[data-note-id="${rest.id}"]`)!; head.focus(); head.dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
    await waitForCondition(() => head.getAttribute('aria-pressed') === 'true');
    head.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'v', metaKey: true, bubbles: true, cancelable: true }));
  }
  await paste(); await waitForCondition(() => [...doc.querySelectorAll<HTMLElement>('.score-error:not([hidden])')].some(value => value.textContent?.includes('乐谱剪贴板内容无效')));
  assert.ok(!doc.body.textContent?.includes('private-invalid-payload')); assert.equal(editor.getState().workspace.document.revision, 0);
  fixture.state.updateLanguage('en'); await waitForCondition(() => doc.documentElement.lang === 'en');
  await paste(); await waitForCondition(() => [...doc.querySelectorAll<HTMLElement>('.score-error:not([hidden])')].some(value => value.textContent?.includes('The score clipboard fragment is invalid')));
  assert.ok(!doc.body.textContent?.includes('private-invalid-payload')); clipboard = valid;
  await paste(); await waitForCondition(() => editor.getState().workspace.document.revision === 1);
});

for (const [instruction, expected] of [
  ['fine="3.5"', '分部 Flute (P) 第 A 小节内偏移 0 拍：Fine 时值 3.5 暂未支持。请导出 MusicXML 保留原始内容。'],
  ['dalsegno="MISSING"', '分部 Flute (P) 第 A 小节内偏移 0 拍：播放跳转 D.S.（从记号反复） 缺少匹配的命名目标 MISSING。'],
] as const) test(`both authored SDK and component menu MIDI exports display the safe localized HTTP diagnostic: ${instruction}`, async t => {
  const { fixture, dom, errors } = await setup(t, true, 'transform');
  const { createScoreDraft, readScoreDraft } = await import('../../../src/storage/score-drafts.js');
  const { importScoreDocument } = await import('../../../src/score/document.js');
  const document = importScoreDocument(`<score-partwise><part-list><score-part id="P"><part-name>Flute</part-name></score-part></part-list><part id="P"><measure number="A"><attributes><divisions>1</divisions></attributes><sound ${instruction}/><note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note></measure></part></score-partwise>`);
  const draft = await createScoreDraft(fixture.directory, fixture.session.id, { id: 'export_diagnostic', document, projectKey: 'fixture' });
  const { ui, sdk } = await connectAuthoredSdk(t, dom, fixture); installNotationDom(ui.window); await sdk.ready();
  const editor = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, { source: { kind: 'score-draft', draftId: draft.id } });
  await editor.ready(); t.after(() => editor.dispose());
  const responses: number[] = []; let malformed = false;
  const request = dom.window.fetch;
  dom.window.fetch = async (input, init) => {
    if (!String(input).startsWith('/export/midi?')) return request(input, init);
    if (malformed) return new Response(JSON.stringify({ error: { source: 12, values: {} }, cause: 'secret' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
    const response = await request(input, init); responses.push(response.status); return response;
  };
  await assert.rejects(editor.export('midi', 0), error => { assert.equal((error as Error).message, expected); return true; });
  const component = editor.element as HTMLIFrameElement, view = component.contentDocument!;
  await waitForCondition(() => [...view.querySelectorAll('button')].some(button => button.textContent === 'MIDI'));
  const file = [...view.querySelectorAll<HTMLButtonElement>('button[aria-haspopup=menu]')].find(button => button.textContent?.includes('文件'))!;
  file.click(); [...view.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.startsWith('导出乐谱'))!.click();
  [...view.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'MIDI')!.click();
  await waitForCondition(() => [...view.querySelectorAll('[role=alert]')].some(alert => alert.textContent === expected));
  assert.deepEqual(responses, [400, 400]);
  malformed = true;
  await assert.rejects(editor.export('midi', 0), error => { assert.equal((error as Error).message, '乐谱操作未能完成，请重试。'); return true; });
  assert.deepEqual((await readScoreDraft(fixture.directory, fixture.session.id, draft.id)).document, document);
  assert.deepEqual(errors, []);
});

test('two authored score mounts inspect and edit a project source through the public handle', async t => {
  const { fixture, dom } = await setup(t, false, 'transform');
  const { appendScoreSource } = await import('../../../src/score/project.js');
  const { importScoreDocument, inspectScoreDocument } = await import('../../../src/score/document.js');
  const { createScoreDraft } = await import('../../../src/storage/score-drafts.js');
  const leaf = importScoreDocument('<score-partwise><part-list><score-part id="P1"><part-name>Voice</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions></attributes><note id="shared"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration></note></measure></part></score-partwise>');
  const project = appendScoreSource(leaf, leaf);
  const draft = await createScoreDraft(fixture.directory, fixture.session.id, { id: 'two_source_score', document: project, projectKey: 'fixture' });
  const { ui, sdk } = await connectAuthoredSdk(t, dom, fixture); installNotationDom(ui.window); await sdk.ready();
  const source = { kind: 'score-draft' as const, draftId: draft.id };
  const a = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, { source });
  const b = sdk.ui.mountScoreEditor(ui.window.document.getElementById('second')!, { source });
  const [initial] = await Promise.all([a.ready(), b.ready()]);
  const [left, right] = initial.workspace.sources!;
  const view = await b.getSourceView(right!.id, 0);
  assert.equal(inspectScoreDocument(view).notes[0]!.id, 'shared');
  assert.equal(view.pitchView, 'written');
  const update = await b.edit([{ type: 'set-pitch', noteId: 'shared', pitch: { step: 'F', octave: 4 } }], 0, right!.id);
  assert.equal(update.workspace.sourceId, right!.id);
  await waitForCondition(() => a.getState().workspace.document.revision === 1);
  assert.equal(a.getState().workspace.sourceId, undefined);
  assert.equal(inspectScoreDocument(await a.getSourceView(left!.id, 1)).notes[0]!.midiPitch, 60);
  assert.equal(inspectScoreDocument(await b.getSourceView(right!.id, 1)).notes[0]!.midiPitch, 65);
  const [firstId, secondId] = inspectScoreDocument(a.getState().workspace.document).notes.map(note => note.id);
  const head = (view: typeof a, id: string) => scoreDoc(view.element).querySelector<SVGElement>(`[data-note-id="${id}"]`);
  await waitForCondition(() => !!head(a, firstId!) && !!head(b, secondId!));
  head(a, firstId!)!.dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
  head(b, secondId!)!.dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
  const batch = await b.edit([firstId!, secondId!].map(noteId => ({ type: 'set-pitch' as const, noteId, pitch: { step: 'G' as const, octave: 4 } })), 1);
  assert.deepEqual([...batch.edit!.selection!], [firstId, secondId]);
  await waitForCondition(() => a.getState().workspace.document.revision === 2 && head(a, firstId!)?.getAttribute('aria-pressed') === 'true');
  assert.equal(head(a, secondId!)?.getAttribute('aria-pressed'), 'false');
  assert.deepEqual(inspectScoreDocument(batch.workspace.document).notes.map(n => n.midiPitch), [67, 67]);
  await a.history('undo', 2);
  await waitForCondition(() => b.getState().workspace.document.revision === 3);
  assert.deepEqual(inspectScoreDocument(b.getState().workspace.document).notes.map(n => n.midiPitch), [60, 65]);
  await assert.rejects(a.getSourceView(right!.id, 0));
  a.dispose(); b.dispose();
});

test('embedded score shortcuts follow saved preferences through the private component channel', async t => {
  const { fixture, dom } = await setup(t, false, 'transform');
  const { importScoreDocument } = await import('../../../src/score/document.js');
  const { saveScoreShortcutPreferences } = await import('../../../src/storage/score-shortcuts.js');
  const { createScoreDraft } = await import('../../../src/storage/score-drafts.js');
  const owner = importScoreDocument(await readFile('tests/ui/score/fixtures/clarinet.musicxml', 'utf8'));
  const draft = await createScoreDraft(fixture.directory, fixture.session.id, { id: 'shortcut-score', document: owner, projectKey: 'fixture' });
  const config = (key: string) => ({ version: 1, overrides: { transposeUp: [{ key, shift: true }] } });
  await saveScoreShortcutPreferences(fixture.directory, 0, config('H'), () => {});

  const { ui, sdk } = await connectAuthoredSdk(t, dom, fixture);
  await sdk.ready();
  const handle = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, { source: { kind: 'score-draft', draftId: draft.id } });
  const before = await handle.ready(); t.after(() => handle.dispose());
  const pane = scoreDoc(handle.element), child = pane.defaultView!;
  const first = inspectScoreDocument(before.workspace.document).notes.find(note => note.pitch)!;
  const note = () => [...pane.querySelectorAll<SVGElement>('[data-note-id]')].find(item => item.dataset.noteId === first.id);
  const hint = () => pane.querySelector('[data-score-command=transposeUp]')?.getAttribute('aria-keyshortcuts');
  await waitForCondition(() => Boolean(note()) && hint() === 'Shift+H');
  assert.equal(Object.hasOwn(before, 'shortcutPreferences'), false);
  let notices = 0;
  handle.onStateChange(() => { notices++; });

  await saveScoreShortcutPreferences(fixture.directory, 1, config('J'), () => {});
  await waitForCondition(() => hint() === 'Shift+J');
  assert.deepEqual(handle.getState(), before);
  assert.equal(notices, 0);
  const hit = () => note()!;
  hit().dispatchEvent(new child.MouseEvent('click', { bubbles: true }));
  hit().focus();
  const key = (name: string, shiftKey = false) => hit().dispatchEvent(new child.KeyboardEvent('keydown', { key: name, shiftKey, bubbles: true, cancelable: true }));
  assert.equal(key('ArrowUp'), true);
  assert.equal(key('H', true), true);
  assert.equal(key('J', true), false);
  await waitForCondition(() => inspectScoreDocument(handle.getState().workspace.document).notes.find(note => note.id === first.id)?.midiPitch === first.midiPitch! + 1);
});

test('embedded tuning reads stay private and Apply supports project history in the current layout', async t => {
  const { fixture, dom } = await setup(t, false, 'transform');
  const { owner, sourceId } = fragmentTuningProject();
  const { id: noteId, partId, measureIndex, staff } = inspectScoreDocument(scoreOwnerView(owner)).notes[0]!;
  const visiblePosition = { partId, measureIndex, offset: '0', staff };
  const layoutId = 'solo';
  owner.layouts = [{ id: layoutId, name: 'Guitar solo', partIds: [partId] }];
  const { createScoreDraft } = await import('../../../src/storage/score-drafts.js');
  const draft = await createScoreDraft(fixture.directory, fixture.session.id, { id: 'embedded-tuning', document: owner, projectKey: 'fixture' });
  const commands: Record<string, unknown>[] = [];
  const operation = fixture.state.scores.operation.bind(fixture.state.scores);
  t.mock.method(fixture.state.scores, 'operation', (...args: Parameters<typeof operation>) => {
    if (args[1] === 'scoreEdit') commands.push(args[2] as Record<string, unknown>);
    return operation(...args);
  });
  const { ui, sdk } = await connectAuthoredSdk(t, dom, fixture); installNotationDom(ui.window); await sdk.ready();
  const handle = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, { source: { kind: 'score-draft', draftId: draft.id } });
  const before = await handle.ready(); t.after(() => handle.dispose());
  let notifications = 0;
  handle.onStateChange(() => { notifications++; });
  const position = { partId: 'P', measureIndex: 0, offset: '1', staff: 1 }, revision = before.workspace.document.revision;
  const read = await handle.getStaffTuning(position, revision, { sourceId });
  assert.deepEqual(JSON.parse(JSON.stringify(read.source)), { sourceId, position });
  assert.equal(read.capo.value, 5);
  await assert.rejects(handle.getStaffTuning(position, revision + 1, { sourceId }));

  const pane = scoreDoc(handle.element);
  const note = () => pane.querySelector<SVGElement>(`[data-note-id="${noteId}"]`);
  const layout = () => pane.querySelector<HTMLButtonElement>(`[data-layout-id="${layoutId}"]`)!;
  const concert = pane.querySelector<HTMLButtonElement>('[data-pitch-view=concert]')!;
  const score = [...pane.querySelectorAll<HTMLButtonElement>('button[aria-haspopup=menu]')].find(button => button.textContent?.startsWith('Score'))!;
  const tuning = pane.querySelector<HTMLButtonElement>('button:has([data-label="Tuning and capo…"])')!;
  const openTuning = () => { score.click(); tuning.click(); };
  const capo = () => pane.querySelector<HTMLInputElement>('.score-tuning-properties [name="tuning-capo"]');
  const apply = () => pane.querySelector<HTMLButtonElement>('.score-tuning-properties [data-label=Apply]')!;
  const setCapo = (value: string) => {
    capo()!.value = value;
    capo()!.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
  };
  await waitForCondition(() => Boolean(note()));
  layout().click();
  await waitForCondition(() => layout().getAttribute('aria-pressed') === 'true' && !tuning.disabled);
  score.click(); concert.click();
  await waitForCondition(() => concert.getAttribute('aria-checked') === 'true' && !tuning.disabled);
  note()!.dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
  openTuning();
  await waitForCondition(() => capo()?.value === '5');
  assert.equal(note()?.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(handle.getState(), before);
  assert.equal(notifications, 0);

  async function expectTuning(nextRevision: number, value: number, fret: number) {
    await waitForCondition(() => handle.getState().workspace.document.revision === nextRevision && !capo() &&
      !tuning.disabled && note()?.getAttribute('aria-pressed') === 'true');
    assert.equal(layout().getAttribute('aria-pressed'), 'true');
    assert.equal(concert.getAttribute('aria-checked'), 'true');
    assert.equal(pane.querySelector<HTMLSelectElement>('[name=score-source]')!.value, '');
    const visible = await handle.getStaffTuning(visiblePosition, nextRevision, { layoutId, pitchView: 'concert' });
    const native = await handle.getStaffTuning(position, nextRevision, { sourceId });
    assert.deepEqual([visible, native].map(({ capo }) => [capo.value, capo.declaredHere]), [[value, true], [value, true]]);
    const rendered = inspectScoreDocument(handle.getState().workspace.document).notes.find(note => note.id === noteId)!;
    assert.deepEqual([rendered.midiPitch, rendered.tab], [62, { string: 2, fret }]);
  }
  setCapo('2');
  apply().click();
  await expectTuning(revision + 1, 2, 1);
  assert.equal(commands.length, 1);
  const command = commands[0]!;
  assert.deepEqual(command.edits, [{ type: 'set-staff-tuning', position: visiblePosition, capo: 2 }]);
  assert.equal(command.expectedRevision, revision);
  assert.equal(command.pitchView, 'concert');
  assert.equal(Object.hasOwn(command, 'sourceId'), false);

  pane.querySelector<HTMLButtonElement>('[data-icon-label=Undo]')!.click();
  await expectTuning(revision + 2, 5, 3);
  pane.querySelector<HTMLButtonElement>('[data-icon-label=Redo]')!.click();
  await expectTuning(revision + 3, 2, 1);

  openTuning();
  await waitForCondition(() => capo()?.value === '2');
  setCapo('3');
  const pendingApply = apply();
  assert.equal(pendingApply.disabled, false);
  await fixture.bridge.close();
  await waitForCondition(() => pane.querySelector<HTMLElement>('.score-workspace')?.inert === true);
  pendingApply.click();
  assert.equal(capo(), null);
  assert.equal(tuning.disabled, true);
  assert.equal(commands.length, 1);
  assert.equal(handle.getState().workspace.document.revision, revision + 3);
});

test('authored SDK pitch reads stay private and edits use the requested representation', async t => {
  const { fixture, dom } = await setup(t, false, 'transform');
  const { appendScoreSource } = await import('../../../src/score/project.js');
  const { importScoreDocument } = await import('../../../src/score/document.js');
  const { createScoreDraft } = await import('../../../src/storage/score-drafts.js');
  const leaf = importScoreDocument(await readFile('tests/ui/score/fixtures/clarinet.musicxml', 'utf8'));
  const draft = await createScoreDraft(fixture.directory, fixture.session.id, { id: 'pitch_views', document: appendScoreSource(leaf, leaf), projectKey: 'fixture' });
  const { ui, sdk } = await connectAuthoredSdk(t, dom, fixture);
  await sdk.ready();
  const source = { kind: 'score-draft' as const, draftId: draft.id };
  const first = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, { source });
  const sibling = sdk.ui.mountScoreEditor(ui.window.document.getElementById('second')!, { source });
  const [initial] = await Promise.all([first.ready(), sibling.ready()]);
  t.after(() => { first.dispose(); sibling.dispose(); });
  const baseline = first.getState(), siblingBaseline = sibling.getState();
  let notifications = 0;
  first.onStateChange(() => { notifications++; });
  sibling.onStateChange(() => { notifications++; });
  const pitch = (document: typeof baseline.workspace.document) => {
    const doc = new ui.window.DOMParser().parseFromString(document.xml, 'application/xml');
    return doc.querySelector('note pitch step')!.textContent;
  };
  const [left, right] = initial.workspace.sources!;
  const full = await first.getView(0, { pitchView: 'concert' });
  assert.equal(full.pitchView, 'concert');
  assert.equal(pitch(full), 'C');
  assert.deepEqual(first.getState(), baseline);
  assert.deepEqual(sibling.getState(), siblingBaseline);
  assert.equal(notifications, 0);
  const legacy = await first.getSourceView(right!.id, 0);
  assert.equal(legacy.pitchView, 'written');
  assert.equal(pitch(legacy), 'D');
  const sourceView = await first.getView(0, { sourceId: right!.id, pitchView: 'concert' });
  const note = inspectScoreDocument(sourceView).notes[0]!;
  assert.equal(note.id, 'head');
  assert.equal(pitch(sourceView), 'C');
  await first.edit([{ type: 'set-pitch', noteId: note.id, pitch: { step: 'E', octave: 4 } }], 0, right!.id, sourceView.pitchView);
  await waitForCondition(() => sibling.getState().workspace.document.revision === 1);
  assert.equal(pitch(await sibling.getSourceView(left!.id, 1)), 'D');
  const edited = await sibling.getSourceView(right!.id, 1);
  assert.equal(pitch(edited), 'F');
  assert.equal(inspectScoreDocument(edited).notes[0]!.midiPitch, 64);
  assert.equal(sibling.getState().workspace.document.pitchView, 'written');
  assert.equal(pitch(sibling.getState().workspace.document), 'D');
});

test('authored SDK scopes comment creation and reattachment with the fifth edit argument',async t=>{
  const {fixture,dom}=await setup(t,false,'transform'),{createScoreDraft}=await import('../../../src/storage/score-drafts.js');
  const project=clarinetLayoutProject();
  const draft=await createScoreDraft(fixture.directory,fixture.session.id,{id:'review_scope',document:project,projectKey:'fixture'});
  const {ui,sdk}=await connectAuthoredSdk(t,dom,fixture);await sdk.ready();
  const handle=sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!,{source:{kind:'score-draft',draftId:draft.id}});
  const opened=await handle.ready();t.after(()=>handle.dispose());
  const revision=opened.workspace.document.revision,doc=await handle.getView(revision,{layoutId:'solo',pitchView:'written'});
  const visible=inspectScoreDocument(doc).notes.find(n=>n.kind==='pitched')!;
  const hidden=inspectScoreDocument(opened.workspace.document).notes.find(n=>n.partId!==visible.partId&&n.kind==='pitched')!;
  const target=(noteId:string)=>[{kind:'note' as const,noteId}];
  await assert.rejects(handle.edit([{type:'add-review-comment',text:'Hidden',target:target(hidden.id)}],revision,undefined,doc.pitchView,'solo'));
  await assert.rejects(handle.getView(revision,{layoutId:''}));
  await assert.rejects(handle.edit([{type:'add-review-comment',text:'Hidden',target:target(hidden.id)}],revision,undefined,undefined,''));
  const unchanged=await handle.history('undo',revision);
  assert.equal(unchanged.workspace.document.revision,revision);
  assert.equal(unchanged.workspace.canUndo,false);
  assert.equal(unchanged.workspace.canRedo,false);
  assert.equal(unchanged.workspace.document.reviewCommentViews,undefined);
  const receipt=await handle.edit([{type:'add-review-comment',text:'Check entrance',target:target(visible.id)}],revision,undefined,doc.pitchView,'solo');
  const id=receipt.edit!.createdCommentIds![0]!;
  assert.deepEqual(receipt.edit?.selection && [...receipt.edit.selection], []);
  const view=await handle.getView(revision+1,{layoutId:'solo',pitchView:'written'});
  assert.equal(view.reviewCommentViews?.find(c=>c.id===id)?.markers[0]?.noteId,visible.id);
  const update=(noteId:string)=>[{type:'update-review-comment' as const,commentId:id,target:target(noteId)}];
  await assert.rejects(handle.edit(update(hidden.id),revision+1,undefined,doc.pitchView,'solo'));
  const point={partId:visible.partId,staff:visible.staff,measureIndex:visible.measureIndex,offset:'0'};
  const attached=await handle.edit([{type:'update-review-comment',commentId:id,target:[{kind:'point',position:point}]}],revision+1,undefined,doc.pitchView,'solo');
  assert.equal(attached.workspace.document.revision,revision+2);
  const full=await handle.edit(update(hidden.id),revision+2,undefined,'concert');
  assert.equal(full.workspace.document.reviewCommentViews?.find(c=>c.id===id)?.markers[0]?.noteId,hidden.id);
  assert.equal(full.workspace.document.reviewCommentViews?.find(c=>c.id===id)?.resolution,'open');
  const resolve=[{type:'update-review-comment' as const,commentId:id,resolution:'resolved' as const}];
  const resolved=await handle.edit(resolve,full.workspace.document.revision,undefined,doc.pitchView,'solo');
  assert.equal(resolved.workspace.document.reviewCommentViews?.find(c=>c.id===id)?.resolution,'resolved');
  const same=await handle.edit(resolve,resolved.workspace.document.revision);
  assert.equal(same.workspace.document.revision,resolved.workspace.document.revision);
  await assert.rejects(handle.edit([{type:'update-review-comment',commentId:id,resolution:'open'}],full.workspace.document.revision));
  const reopened=await handle.edit([{type:'update-review-comment',commentId:id,resolution:'open'}],resolved.workspace.document.revision);
  assert.equal(reopened.workspace.document.reviewCommentViews?.find(c=>c.id===id)?.resolution,'open');

});

test('authored SDK and embedded score read the named written part without promoting its view to the owner', async t => {
  const { fixture, dom } = await setup(t, false, 'transform');
  const { createScoreDraft } = await import('../../../src/storage/score-drafts.js');
  const project = clarinetLayoutProject(), partId = project.layouts![0]!.partIds![0]!;
  const hiddenPartId = scoreOwnerStructure(project).parts.find(part => part.id !== partId)!.id;
  const owner = { ...project, layouts: [...project.layouts!, { id: 'wind-only', name: 'Wind', partIds: [hiddenPartId] }] };
  const draft = await createScoreDraft(fixture.directory, fixture.session.id, { id: 'clarinet_layout', document: owner, projectKey: 'fixture' });
  const { ui, sdk } = await connectAuthoredSdk(t, dom, fixture);
  await sdk.ready();
  const handle = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, { source: { kind: 'score-draft', draftId: draft.id } });
  await handle.ready(); t.after(() => handle.dispose());
  const baseline = handle.getState(), revision = baseline.workspace.document.revision;
  let notifications = 0;
  handle.onStateChange(() => { notifications++; });
  const full = inspectScoreDocument(await handle.getView(revision, { pitchView: 'concert' }));
  const note = full.notes.find(value => value.partId === partId)!;
  assert.equal(full.parts.length, 2);
  assert.deepEqual([note.pitch?.step, note.midiPitch], ['C', 60]);

  const projection = await handle.getView(revision, { layoutId: 'solo', pitchView: 'written' });
  const written = inspectScoreDocument(projection);
  assert.equal(projection.pitchView, 'written');
  assert.deepEqual(written.parts.map(part => part.id), [partId]);
  assert.deepEqual(written.notes.map(value => [value.id, value.pitch?.step, value.midiPitch]), [[note.id, 'D', 60]]);
  await assert.rejects(handle.getView(revision, { pitchView: 'written' }), /falls outside MusicXML octaves/);
  const native = await handle.getSourceView(owner.sources[0]!.id, revision);
  assert.equal(native.pitchView, 'written');
  assert.equal(inspectScoreDocument(native).notes[0]!.pitch?.step, 'D');
  const auto = await handle.getView(revision);
  assert.equal(auto.pitchView, 'concert');
  assert.equal(inspectScoreDocument(auto).parts.length, 2);
  assert.deepEqual(handle.getState(), baseline);
  assert.equal(notifications, 0);

  const pane = scoreDoc(handle.element);
  const label = () => pane.querySelector(`[data-note-id="${note.id}"]`)?.getAttribute('aria-label');
  await waitForCondition(() => label()?.includes('C4') === true);
  pane.querySelector<HTMLButtonElement>('[data-layout-id=solo]')!.click();
  await waitForCondition(() => label()?.includes('D4') === true);
  assert.equal(pane.querySelector('[data-pitch-view=written]')!.getAttribute('aria-checked'), 'true');
  assert.deepEqual(handle.getState(), baseline);
  assert.equal(notifications, 0);

  const finishView = Promise.withResolvers<void>();
  let pendingProjection: Record<string, unknown> | undefined;
  const operation = fixture.state.scores.operation.bind(fixture.state.scores);
  t.mock.method(fixture.state.scores, 'operation', async (...args: Parameters<typeof operation>) => {
    const params = args[2] as Record<string, unknown>;
    if (args[1] === 'scoreSourceView' && params.layoutId === 'wind-only') {
      pendingProjection = params;
      await finishView.promise;
    }
    return operation(...args);
  });
  const exportQueries: Record<string, unknown>[] = [], files: Buffer[] = [];
  const exportState = fixture.state.scores.exportState.bind(fixture.state.scores);
  t.mock.method(fixture.state.scores, 'exportState', (...args: Parameters<typeof exportState>) => {
    exportQueries.push(args[1] as Record<string, unknown>);
    return exportState(...args);
  });
  Object.defineProperty(dom.window, 'webkit', { value: { messageHandlers: { scoreFile: { postMessage(value: { id: string; base64: string }) {
    files.push(Buffer.from(value.base64, 'base64'));
    (dom.window as unknown as { LiveSmithScoreFiles: { receive(value: unknown): void } }).LiveSmithScoreFiles.receive({ id: value.id, status: 'saved' });
  } } } } });
  try {
    pane.querySelector<HTMLButtonElement>('[data-layout-id=wind-only]')!.click();
    await waitForCondition(() => Boolean(pendingProjection));
    assert.equal(Object.hasOwn(pendingProjection!, 'pitchView'), false);
    const file = pane.querySelector('[role=menu][aria-label=File]')!;
    (file.previousElementSibling as HTMLButtonElement).click();
    file.querySelector<HTMLButtonElement>('[data-label="Export score"]')!.click();
    const formats = pane.querySelector('[role=menu][aria-label="Export score"]')!;
    [...formats.querySelectorAll('button')].find(button => button.textContent === 'Current layout · MusicXML')!.click();
    await waitForCondition(() => !pane.querySelector<HTMLButtonElement>('[data-label="Cancel export"]')!.hidden);
  } finally { finishView.resolve(); }
  await waitForCondition(() => files.length === 1);
  const exported = importScoreFile(files[0]!, 'Wind.musicxml');
  assert.equal(scoreOwnerView(exported).pitchView, 'concert');
  assert.deepEqual(inspectScoreDocument(exported).parts.map(part => part.id), [hiddenPartId]);
  assert.deepEqual(inspectScoreDocument(exported).notes.map(value => [value.pitch?.step, value.pitch?.octave, value.midiPitch]), [['C', 0, 12]]);
  assert.deepEqual(exportQueries.map(params => [params.layoutId, Object.hasOwn(params, 'pitchView')]), [['wind-only', false], ['wind-only', false]]);
});

for (const format of ['musicxml', 'mxl'] as const) test(`${format} SDK and component exports resolve explicit project layouts and keep the saved owner recoverable`, async t => {
  const { fixture, dom } = await setup(t, false, 'transform');
  const { importScoreDocument } = await import('../../../src/score/document.js');
  const { appendScoreSource, importPortableScore, scoreOwnerView } = await import('../../../src/score/project.js');
  const { createScoreDraft } = await import('../../../src/storage/score-drafts.js');
  const leaf = importScoreDocument(await readFile('tests/ui/score/fixtures/clarinet.musicxml', 'utf8'));
  const project = appendScoreSource(leaf, leaf), part = inspectScoreDocument(scoreOwnerView(project)).parts[1]!.id;
  const draft = await createScoreDraft(fixture.directory, fixture.session.id, { id: 'layout_export', document: project, projectKey: 'fixture' });
  const { ui, sdk } = await connectAuthoredSdk(t, dom, fixture); installNotationDom(ui.window); await sdk.ready();
  const root = ui.window.document.getElementById('first')!, source = { kind: 'score-draft' as const, draftId: draft.id };
  const editor = sdk.ui.mountScoreEditor(root, { source }); await editor.ready();
  const pageOverrides = [{ pageNumber: 1, paper: 'a3' as const, orientation: 'landscape' as const,
    margins: { left: 12, top: 7, right: 12, bottom: 10 } }];
  const layout = { id: 'solo', name: 'Solo', partIds: [part], pageOverrides };
  await editor.edit([{ type: 'set-layout', layout }], 0);
  const { importScoreFile } = await import('../../../src/score/files.js');
  const files: Array<{ name: string; bytes: Buffer }> = [];
  Object.defineProperty(dom.window, 'webkit', { value: { messageHandlers: { scoreFile: { postMessage(value: { id: string; base64: string; name: string }) {
    files.push({ name: value.name, bytes: Buffer.from(value.base64, 'base64') });
    (dom.window as unknown as { LiveSmithScoreFiles: { receive(value: unknown): void } }).LiveSmithScoreFiles.receive({ id: value.id, status: 'saved' });
  } } } } });
  const sdkChoice: { layoutId: string; pitchView: ScorePitchView } = { layoutId: 'solo', pitchView: 'concert' };
  const sdkExport = editor.export(format, 1, sdkChoice);
  sdkChoice.layoutId = 'full-score'; sdkChoice.pitchView = 'written';
  assert.equal(await sdkExport, 'saved');
  assert.equal(files[0]!.name, `Clarinet study · Solo.${format}`);
  const soloFile = importScoreFile(files[0]!.bytes, files[0]!.name);
  assert.deepEqual(inspectScoreDocument(soloFile).notes.map(note => [note.pitch?.step, note.midiPitch]), [['C', 60]]);
  const exported = importPortableScore(soloFile);
  assert.equal(exported.version, 2); assert.deepEqual(inspectScoreDocument(scoreOwnerView(exported)).parts.map(row => row.id), [part]);
  assert.deepEqual(exported.layouts?.map(layout => layout.id), ['solo']);
  assert.deepEqual(exported.layouts![0]!.pageOverrides, pageOverrides);
  await assert.rejects(editor.export(format, 0, { layoutId: 'solo' }));
  await assert.rejects(editor.export(format, 1, { layoutId: 'missing' }));
  await assert.rejects(editor.export('midi', 1, { layoutId: 'missing' }));
  // @ts-expect-error Exercise an untyped SDK caller at the RPC boundary.
  await assert.rejects(editor.export('midi', 1, { pitchView: 'concert' }));
  const pane = scoreDoc(editor.element);
  const concert = pane.querySelector<HTMLButtonElement>('[data-pitch-view=concert]')!;
  (concert.closest('[role=menu]')!.previousElementSibling as HTMLButtonElement).click(); concert.click();
  await waitForCondition(() => concert.getAttribute('aria-checked') === 'true');
  pane.querySelector<HTMLButtonElement>('[data-layout-id=solo]')!.click();
  await waitForCondition(() => pane.querySelector('[data-pitch-view=written]')?.getAttribute('aria-checked') === 'true');
  const file = [...pane.querySelectorAll<HTMLButtonElement>('button[aria-haspopup=menu]')].find(button => button.textContent?.startsWith('File'))!;
  file.click(); pane.querySelector<HTMLButtonElement>('[data-label="Export score"]')!.click();
  const menu = pane.querySelector('[role=menu][aria-label="Export score"]')!;
  [...menu.querySelectorAll('button')].find(button => button.textContent === `Full score · ${format === 'mxl' ? 'MXL' : 'MusicXML'}`)!.click();
  await waitForCondition(() => files.length === 2);
  assert.equal(files[1]!.name, `Clarinet study.${format}`);
  const fullFile = importScoreFile(files[1]!.bytes, files[1]!.name);
  assert.deepEqual(inspectScoreDocument(fullFile).notes.map(note => [note.pitch?.step, note.midiPitch]), [['C', 60], ['C', 60]]);
  const full = importPortableScore(fullFile); assert.equal(full.version, 3); assert.equal(full.layouts![0]!.id, 'solo');
  assert.deepEqual(full.layouts![0]!.pageOverrides, pageOverrides);
  if (format === 'musicxml') {
    const { parseMidi } = await import('midi-file');
    assert.equal(await editor.export('midi', 1, {layoutId:'solo'}), 'saved');
    assert.equal(files[2]!.name, 'Clarinet study · Solo.mid');
    const pitches = (index:number) => parseMidi(files[index]!.bytes).tracks.flat().flatMap(e => e.type === 'noteOn' ? [e.noteNumber] : []);
    assert.deepEqual(pitches(2), [60]);
    for (const [label, expected, name] of [['Current layout · MIDI', [60], 'Clarinet study · Solo.mid'], ['Full score · MIDI', [60,60], 'Clarinet study.mid']] as const) {
      const index = files.length;
      file.click(); pane.querySelector<HTMLButtonElement>('[data-label="Export score"]')!.click();
      [...menu.querySelectorAll('button')].find(button => button.textContent === label)!.click();
      await waitForCondition(() => files.length > index);
      assert.deepEqual(pitches(index),expected);
      assert.equal(files[index]!.name, name);
      await waitForCondition(() => !pane.querySelector<HTMLButtonElement>('[data-label="Export score"]')!.disabled);
    }
  }
  await editor.save(1); editor.dispose();
  const reopened = sdk.ui.mountScoreEditor(root, { source }); const snapshot = await reopened.ready();
  assert.deepEqual(JSON.parse(JSON.stringify(snapshot.workspace.layouts)), [{
    layout, positions: { breaks: [], splitBefore: [] },
  }]);
  assert.equal(inspectScoreDocument(snapshot.workspace.document).parts.length, 2); reopened.dispose();
});

test('embedded staff editing uses the chosen project source and preserves sibling selections', async t => {
  const {fixture,dom} = await setup(t,false,'transform');
  const {appendScoreSource} = await import('../../../src/score/project.js');
  const {importScoreDocument,inspectScoreDocument} = await import('../../../src/score/document.js');
  const {createScoreDraft} = await import('../../../src/storage/score-drafts.js');
  const leaf = importScoreDocument('<score-partwise><part-list><score-part id="P"><part-name>Voice</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes><note id="voice"><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note></measure></part></score-partwise>');
  const project = appendScoreSource(leaf,leaf);
  const draft = await createScoreDraft(fixture.directory,fixture.session.id,{id:'embedded-staff-structure',document:project,projectKey:'fixture'});
  const {ui,sdk} = await connectAuthoredSdk(t,dom,fixture); installNotationDom(ui.window); await sdk.ready();
  const source = {kind:'score-draft' as const,draftId:draft.id};
  const a = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, {source});
  const b = sdk.ui.mountScoreEditor(ui.window.document.getElementById('second')!, {source});
  t.after(() => { a.dispose(); b.dispose(); });
  await Promise.all([a.ready(),b.ready()]);
  const [target, other] = project.sources;
  const paneA = scoreDoc(a.element), paneB = scoreDoc(b.element);
  const action = (pane: Document, label: string) => pane.querySelector<HTMLButtonElement>(`button[data-label="${label}"]`)!;
  const head = (pane: Document) => pane.querySelector<SVGElement>('[data-note-id="voice"]');
  await waitForCondition(() => action(paneA,'Add staff…')?.disabled === true && action(paneB,'Add staff…')?.disabled === true);
  assert.match(action(paneA,'Add staff…').title, /score source/u);
  await assert.rejects(a.edit([{type:'add-staff',partId:'P',referenceStaff:1,side:'above'}],project.revision));
  for (const pane of [paneA,paneB]) {
    const picker = pane.querySelector<HTMLSelectElement>('[name=score-source]')!;
    picker.value = target!.id; picker.dispatchEvent(new pane.defaultView!.Event('change',{bubbles:true}));
  }
  await waitForCondition(() => !!head(paneA) && !!head(paneB));
  for (const pane of [paneA,paneB]) head(pane)!.dispatchEvent(new pane.defaultView!.MouseEvent('click',{bubbles:true}));
  action(paneB,'Add staff…').click();
  const side = paneB.querySelector<HTMLSelectElement>('[name=add-staff-side]')!;
  side.value = 'above'; side.dispatchEvent(new paneB.defaultView!.Event('change',{bubbles:true}));
  paneB.querySelector<HTMLButtonElement>('[data-score-action=add-staff]')!.click();
  const revision = project.revision + 1;
  const position = () => paneB.querySelector<HTMLInputElement>('[name=cursor-staff]');
  await waitForCondition(() => a.getState().workspace.document.revision === revision && position()?.value === '1'
    && !paneB.querySelector('[name=add-staff-staff]') && head(paneB)?.getAttribute('aria-pressed') === 'true'
    && paneA.querySelector<HTMLElement>('.score-position')?.hidden === true && head(paneA)?.getAttribute('aria-pressed') === 'true');
  assert.equal(inspectScoreDocument(await a.getSourceView(target!.id,revision)).notes.find(note => note.id === 'voice')?.staff,2);
  assert.equal(inspectScoreDocument(await b.getSourceView(other!.id,revision)).notes.find(note => note.id === 'voice')?.staff,1);

  const beforeDelete = head(paneB);
  const edited = await b.edit([{type:'delete-staff',partId:'P',staff:1}],revision,target!.id);
  assert.deepEqual(JSON.parse(JSON.stringify(edited.edit)),{staffChanges:[{type:'delete',partId:'P',staff:1}]});
  await waitForCondition(() => a.getState().workspace.document.revision === revision + 1 && head(paneA)?.getAttribute('aria-pressed') === 'true');
  await waitForCondition(() => !!head(paneB) && head(paneB) !== beforeDelete);
  assert.equal(paneB.querySelector<HTMLElement>('.score-position')!.hidden, false);
  assert.equal(position()?.value, '1');
  assert.equal(paneA.querySelector<HTMLElement>('.score-position')!.hidden, true);
  await a.history('undo',revision + 1);
  await waitForCondition(() => b.getState().workspace.document.revision === revision + 2);
  assert.equal(inspectScoreDocument(await b.getSourceView(target!.id,revision + 2)).notes.find(note => note.id === 'voice')?.staff,2);
});

test('the public SDK reuses a figured bass selection in a concert layout and reopens its native stack', async t => {
  const { fixture, dom } = await setup(t, false, 'transform');
  const { createScoreDraft } = await import('../../../src/storage/score-drafts.js');
  const project = clarinetLayoutProject(), sourceId = project.sources[0]!.id;
  const draft = await createScoreDraft(fixture.directory, fixture.session.id, { id: 'continuo', document: project, projectKey: 'fixture' });
  const { ui, sdk } = await connectAuthoredSdk(t, dom, fixture);
  await sdk.ready();
  const editor = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, { source: { kind: 'score-draft', draftId: draft.id } });
  t.after(() => editor.dispose());
  const opened = await editor.ready(), layout = { layoutId: 'solo', pitchView: 'concert' } as const;
  const view = await editor.getView(opened.workspace.document.revision, layout);
  const noteId = inspectScoreDocument(view).notes[0]!.id;
  const result = await editor.edit([{ type: 'insert-annotation', annotation: {
    kind: 'figured-bass', noteId, figures: [{ number: '7' }], duration: '2',
  } }], view.revision, undefined, view.pitchView, layout.layoutId);
  const annotationId = result.edit?.annotationSelection;
  assert.ok(annotationId);
  const figures = [{ number: '6', suffix: 'plus' }, { number: '4' }];
  const updated = await editor.edit([{ type: 'update-annotation', annotationId, change: {
    kind: 'figured-bass', figures, duration: null,
  } }], result.workspace.document.revision, undefined, view.pitchView, layout.layoutId);
  await editor.save(updated.workspace.document.revision);
  const reopened = await editor.reload();
  const source = inspectScoreDocument(await editor.getSourceView(sourceId, reopened.workspace.document.revision));
  const mark = source.annotations.find(entry => entry.kind === 'figured-bass');
  assert.ok(mark);
  assert.deepEqual([mark.noteId, mark.figures, mark.duration], [source.notes[0]!.id, figures, undefined]);
});

test('the public SDK reads an instrument change and ossia at the same beat and undoes them together', async t => {
  const { fixture, dom } = await setup(t, false, 'transform');
  const { createScoreDraft } = await import('../../../src/storage/score-drafts.js');
  const draft = await createScoreDraft(fixture.directory, fixture.session.id, {
    id: 'doubling', document: importScoreDocument(twoNotePhrase), projectKey: 'fixture',
  });
  const { ui, sdk } = await connectAuthoredSdk(t, dom, fixture, true);
  await sdk.ready();
  const editor = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, { source: { kind: 'score-draft', draftId: draft.id } });
  t.after(() => editor.dispose());
  const opened = await editor.ready();
  const position = { partId: 'P', measureIndex: 0, offset: '1/2', staff: 1 };
  const before = await editor.getStaffRole(position, opened.workspace.document.revision);
  const updated = await editor.edit([
    { type: 'set-instrument-change', position: before.source.position, presetId: 'violin', label: 'Vln.' },
    { type: 'set-staff-role', position: before.source.position, role: 'ossia' },
  ], before.documentRevision, before.source.sourceId, before.pitchView);
  const current = await editor.getStaffRole(position, updated.workspace.document.revision);
  assert.deepEqual([current.instrumentChange?.presetId, current.instrumentChange?.label, current.role, current.size], ['violin', 'Vln.', 'ossia', 75]);
  const undone = await editor.history('undo', current.documentRevision);
  const restored = await editor.getStaffRole(position, undone.workspace.document.revision);
  assert.deepEqual([restored.instrumentChange, restored.role, restored.size], [undefined, before.role, undefined]);
});

test('the public SDK splits a written part by sounding pitch and reuses the returned selection to merge it', async t => {
  const { fixture, dom } = await setup(t, false, 'transform');
  const { createScoreDraft } = await import('../../../src/storage/score-drafts.js');
  const project = clarinetLayoutProject(), sourceId = project.sources[0]!.id;
  const draft = await createScoreDraft(fixture.directory, fixture.session.id, { id: 'staff_split', document: project, projectKey: 'fixture' });
  const { ui, sdk } = await connectAuthoredSdk(t, dom, fixture);
  await sdk.ready();
  const editor = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, { source: { kind: 'score-draft', draftId: draft.id } });
  t.after(() => editor.dispose());
  const opened = await editor.ready();
  const source = await editor.getSourceView(sourceId, opened.workspace.document.revision);
  const note = inspectScoreDocument(source).notes[0]!;
  const prepared = await editor.edit([
    { type: 'add-staff', partId: note.partId, referenceStaff: 1, side: 'below' },
    { type: 'add-chord-note', noteId: note.id, input: { kind: 'pitched', pitch: { step: 'G', octave: 4 } } },
  ], source.revision, sourceId, source.pitchView);
  const layout = { layoutId: 'solo', pitchView: 'written' } as const;
  const view = await editor.getView(prepared.workspace.document.revision, layout);
  const heads = inspectScoreDocument(view).notes.filter(n => n.pitch);
  const split = await editor.edit([{ type: 'split-staves', noteIds: [heads[0]!.id], upperStaff: 1, lowerStaff: 2, splitPitch: 62 }],
    view.revision, undefined, view.pitchView, layout.layoutId);
  assert.deepEqual(new Set(split.edit!.selection), new Set(heads.map(n => n.id)));
  const read = async (revision: number) => inspectScoreDocument(await editor.getView(revision, layout)).notes.filter(n => n.pitch);
  const divided = await read(split.workspace.document.revision);
  assert.deepEqual(divided.map(n => [n.pitch!.step, n.midiPitch, n.staff]).sort(), [['D', 60, 2], ['G', 65, 1]]);
  const merged = await editor.edit([{ type: 'merge-staves', noteIds: split.edit!.selection!, staff: 1 }],
    split.workspace.document.revision, undefined, view.pitchView, layout.layoutId);
  assert.deepEqual((await read(merged.workspace.document.revision)).map(n => [n.staff, n.chord]), [[1, false], [1, true]]);
  const undo = await editor.history('undo', merged.workspace.document.revision);
  await editor.save(undo.workspace.document.revision);
  const reopened = await editor.reload();
  assert.deepEqual(await read(reopened.workspace.document.revision), divided);
});

test('the public SDK returns a reusable staff meter ID in a one-staff layout of a piano score', async t => {
  const { fixture, dom } = await setup(t, false, 'transform');
  const { createScoreDraft } = await import('../../../src/storage/score-drafts.js');
  const score = createScoreDocument({
    title: 'Piano', parts: [{ id: 'P', name: 'Piano', presetId: 'piano' }], measures: 2, meter: { beats: 4, beatType: 4 },
  });
  const layout = { id: 'left', name: 'Left hand', partSelections: [{ partId: 'P', staves: [{ staff: 2 }] }] };
  const draft = await createScoreDraft(fixture.directory, fixture.session.id, {
    id: 'staff_meter', document: { ...score, layouts: [layout] }, projectKey: 'fixture',
  });
  const { ui, sdk } = await connectAuthoredSdk(t, dom, fixture);
  await sdk.ready();
  const editor = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, { source: { kind: 'score-draft', draftId: draft.id } });
  t.after(() => editor.dispose());
  const opened = await editor.ready(), scope = { layoutId: layout.id };
  const view = await editor.getView(opened.workspace.document.revision, scope);
  const position = { partId: 'P', measureIndex: 0, offset: '0', staff: 1 };
  const groups = [{ beats: 5, beatType: 8 }];
  const result = await editor.edit([{ type: 'set-time-signature', scope: 'staff', ...position, groups, independentBarlines: true }],
    view.revision, undefined, view.pitchView, layout.id);
  const declarationId = result.edit?.declarationSelection;
  assert.ok(declarationId);
  const find = (document: { xml: string }) => inspectScoreDocument(document).declarations.find(d => d.id === declarationId);
  const updated = await editor.getView(result.workspace.document.revision, scope);
  assert.deepEqual(find(updated), { ...position, id: declarationId, kind: 'time-signature', value: { groups, independentBarlines: true } });
  assert.equal(find(result.workspace.document)?.staff, 2);
  assert.deepEqual(inspectScoreDocument(result.workspace.document).parts, inspectScoreDocument(opened.workspace.document).parts);

  const moved = await editor.edit([{ type: 'move-declaration', declarationId, position: { ...position, measureIndex: 1, offset: '1/2' } }],
    updated.revision, undefined, updated.pitchView, layout.id);
  assert.equal(moved.edit?.declarationSelection, declarationId);
  await editor.save(moved.workspace.document.revision);
  const reopened = await editor.reload();
  assert.deepEqual(find(reopened.workspace.document), {
    ...position, measureIndex: 1, offset: '1/2', staff: 2, id: declarationId, kind: 'time-signature', value: { groups, independentBarlines: true },
  });
  const deleted = await editor.edit([{ type: 'delete-declaration', declarationId }], reopened.workspace.document.revision);
  assert.deepEqual(inspectScoreDocument(deleted.workspace.document).declarations, inspectScoreDocument(opened.workspace.document).declarations);
});

test('the public SDK edits a compacted layout staff and exports its selected voice', async t => {
  const { fixture, dom } = await setup(t, false, 'transform');
  const { createScoreDraft } = await import('../../../src/storage/score-drafts.js');
  const xml = staffRoleXml.replace('<voice>2</voice><type>eighth', '<voice>4</voice><type>eighth')
    .replace('<divisions>2</divisions>', '<divisions>2</divisions><time><beats>4</beats><beat-type>4</beat-type></time>');
  const doc = importScoreDocument(xml);
  const draft = await createScoreDraft(fixture.directory, fixture.session.id, { id: 'display_staff', document: doc, projectKey: 'fixture' });
  const { ui, sdk } = await connectAuthoredSdk(t, dom, fixture, true);
  await sdk.ready();
  const handle = sdk.ui.mountScoreEditor(ui.window.document.getElementById('first')!, { source: { kind: 'score-draft', draftId: draft.id } });
  await handle.ready(); t.after(() => handle.dispose());
  const layout = { id: 'desk', name: 'Desk', partSelections: [{ partId: 'P', staves: [{ staff: 2, voices: ['2'] }] }] };
  const baseline = await handle.edit([{ type: 'set-layout', layout }], 0);
  const view = await handle.getView(1, { layoutId: 'desk' });
  const position = { partId: 'P', staff: 1, measureIndex: 0, offset: '1/2' };
  assert.deepEqual(inspectScoreDocument(view).notes.filter(note => note.kind === 'pitched').map(note => [note.id, note.staff, note.voice]), [['lower', 1, '2']]);
  const staff = await handle.getStaffRole(position, 1, { layoutId: 'desk' });
  assert.equal(staff.position.staff, 1);
  assert.equal(staff.source.position.staff, 2);
  const invalid = { ...layout, partSelections: [{ partId: 'P', staves: [{ staff: 3, voices: ['2'] }] }] };
  await assert.rejects(handle.edit([{ type: 'set-layout', layout: invalid }], 1));
  assert.equal(handle.getState().workspace.document.revision, 1);
  assert.deepEqual(handle.getState().workspace.layouts, baseline.workspace.layouts);

  const result = await handle.edit([{ type: 'insert-event', position: { ...position, offset: '2', voice: '2' },
    duration: { value: 'quarter', dots: 0 }, content: { kind: 'chord', notes: [{ kind: 'pitched', pitch: { step: 'A', octave: 3 } }] },
    placement: 'overwrite' }], 1, undefined, view.pitchView, 'desk');
  const edited = inspectScoreDocument(result.workspace.document).notes;
  assert.equal(edited.find(note => note.pitch?.step === 'A')?.staff, 2);
  assert.equal(result.edit?.cursor?.staff, 1);
  assert.ok(edited.some(note => note.id === 'upper' && note.staff === 1));

  let saved: Buffer | undefined;
  Object.defineProperty(dom.window, 'webkit', { value: { messageHandlers: { scoreFile: { postMessage(value: { id: string; base64: string }) {
    saved = Buffer.from(value.base64, 'base64');
    (dom.window as unknown as { LiveSmithScoreFiles: { receive(value: unknown): void } }).LiveSmithScoreFiles.receive({ id: value.id, status: 'saved' });
  } } } } });
  await handle.export('musicxml', result.workspace.document.revision, { layoutId: 'desk' });
  assert.ok(saved);
  const excerpt = importScoreFile(saved, 'Desk.musicxml');
  assert.deepEqual(inspectScoreDocument(excerpt).notes.filter(note => note.kind === 'pitched').map(note => [note.pitch?.step, note.staff, note.voice]), [['F', 1, '2'], ['A', 1, '2']]);

  const pane = scoreDoc(handle.element);
  pane.querySelector<HTMLButtonElement>('[data-layout-id=desk]')!.click();
  await waitForCondition(() => !pane.querySelector('[data-note-id=upper]') && Boolean(pane.querySelector('[data-note-id=lower]')));
  class Item { constructor(readonly items: Record<string, Promise<Blob>>) {} }
  let text = '';
  Object.defineProperty(dom.window, 'ClipboardItem', { value: Item });
  Object.defineProperty(dom.window.navigator, 'clipboard', { value: {
    async write(items: Item[]) {
      const blob = await items[0]!.items['text/plain']!;
      text = await new Promise<string>((resolve, reject) => {
        const reader = new dom.window.FileReader();
        reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(reader.error);
        reader.readAsText(blob);
      });
    },
    async readText() { return text; },
  } });
  const rpc: [string, unknown][] = [];
  const clipboard = fixture.state.scores.clipboardOperation.bind(fixture.state.scores);
  t.mock.method(fixture.state.scores, 'clipboardOperation', (...args: Parameters<typeof clipboard>) => {
    rpc.push([args[1], (args[2] as { layoutId?: string }).layoutId]);
    return clipboard(...args);
  });
  function key(id: string, chord: string) {
    const head = pane.querySelector<SVGElement>(`[data-note-id="${id}"]`)!;
    head.focus(); head.dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
    head.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: chord, metaKey: true, bubbles: true, cancelable: true }));
  }
  key('lower', 'x');
  await waitForCondition(() => handle.getState().workspace.document.revision === 3 && pane.querySelector('.score-workspace')?.getAttribute('aria-busy') === 'false');
  const added = edited.find(note => note.pitch?.step === 'A')!.id;
  key(added, 'v');
  await waitForCondition(() => handle.getState().workspace.document.revision === 4);
  assert.deepEqual(rpc, [['clipboard_prepare', 'desk'], ['clipboard_cut', 'desk'], ['clipboard_inspect', 'desk'], ['clipboard_paste', 'desk']]);
  const after = inspectScoreDocument(handle.getState().workspace.document).notes.filter(note => note.kind === 'pitched');
  assert.ok(after.some(note => note.pitch?.step === 'F' && note.staff === 2 && note.voice === '2' && note.at === '2'));
  assert.ok(after.some(note => note.id === 'upper' && note.staff === 1));
});
