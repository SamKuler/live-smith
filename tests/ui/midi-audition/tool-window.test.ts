import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';
import { WebSocket } from 'ws';
import { interactiveWindowFixture } from '../../app/tools/support/window-fixture.js';
import { waitForCondition } from '../support/chat-dialog.test-harness.js';
import type { AudioFixture } from './support/audio-fixture.js';
import { ToolAlgorithmError } from '../../../src/runtime/tool-algorithm-contract.js';
const wait = (condition: () => boolean) => waitForCondition(condition, 'Audition state did not update');
async function setup(t: test.TestContext) {
  const fixture = await interactiveWindowFixture(t, 'drum', 'en', false, fileURLToPath(new URL('./support/audio-fixture.ts', import.meta.url)));
  const errors: Error[] = []; const console = new VirtualConsole(); console.on('jsdomError', error => errors.push(error));
  const dom = new JSDOM(await (await fetch(fixture.bridge.url)).text(), { url: fixture.bridge.url, runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: console,
    beforeParse(window) { window.WebSocket = class extends WebSocket { constructor(url: string | URL) { super(String(url), { origin: new URL(fixture.bridge.url).origin }); } } as unknown as typeof window.WebSocket; } });
  t.after(async () => { dom.window.dispatchEvent(new dom.window.Event('pagehide')); dom.window.close(); });
  await fixture.bridge.ready; await wait(() => dom.window.document.getElementById('toolName')?.textContent === fixture.tool.label);
  const button = (id: string) => dom.window.document.getElementById(id) as HTMLButtonElement;
  const audio = () => (dom.window as unknown as { auditionFixture: AudioFixture }).auditionFixture;
  button('run').click(); await wait(() => !button('save').disabled);
  return { fixture, dom, button, audio, errors };
}
test('real tool controls play, pause, resume, volume, locale and hidden cleanup preserve DOM ownership', async t => {
  const { fixture, dom, button, audio, errors } = await setup(t);
  const play = button('auditionPlay'); play.click(); await wait(() => audio()?.owners[0]?.notes! > 0);
  const note = dom.window.document.querySelector('.piano-roll-note');
  assert.equal(play.getAttribute('aria-label'), 'Pause MIDI audition');
  const volume = button('auditionVolume') as unknown as HTMLInputElement; volume.value = '.3'; volume.dispatchEvent(new dom.window.Event('input'));
  assert.equal(audio().owners[0]!.volume, .3);
  fixture.state.updateLanguage('zh-CN'); await wait(() => play.getAttribute('aria-label') === '暂停 MIDI 试听');
  assert.equal(button('auditionPlay'), play); assert.equal(audio().owners.length, 1);
  const localizedNote = dom.window.document.querySelector('.piano-roll-note'); assert.ok(note); assert.ok(localizedNote);
  await new Promise(resolve => setTimeout(resolve, 60)); assert.equal(dom.window.document.querySelector('.piano-roll-note'), localizedNote);
  play.click(); assert.equal(audio().owners[0]!.disposed, true); play.click(); await wait(() => audio().owners.length === 2);
  Object.defineProperty(dom.window.document, 'hidden', { configurable: true, value: true }); dom.window.document.dispatchEvent(new dom.window.Event('visibilitychange'));
  assert.equal(audio().owners[1]!.disposed, true); assert.equal(play.getAttribute('aria-label'), '播放 MIDI 试听'); assert.deepEqual(errors, []);
});
test('Run keeps the active loop visible; failed generation stops it and cannot revive sound', async t => {
  const { fixture, button, audio } = await setup(t);
  button('auditionLoop').click(); button('auditionPlay').click(); await wait(() => audio()?.owners[0]?.notes! > 0);
  let reject!: (reason: Error) => void;
  t.mock.method(fixture.options.runner, 'run', () => new Promise((_, fail) => { reject = fail; }), { times: 1 });
  button('run').click(); await wait(() => fixture.state.snapshot().status === 'running');
  assert.equal(button('preview').hidden, false); assert.equal(audio().owners[0]!.disposed, false);
  reject(new ToolAlgorithmError('timeout', 'fixture')); await wait(() => fixture.state.snapshot().status === 'error');
  await wait(() => audio().owners[0]!.disposed); assert.equal(button('preview').hidden, true);
  fixture.state.updateLanguage('zh-CN'); await new Promise(resolve => setTimeout(resolve, 50)); assert.equal(audio().owners.length, 1);
});
for (const action of ['stop', 'version', 'disconnect', 'pagehide'] as const) {
  test(`pending actual tool resume is retired by ${action}`, async t => {
    const { fixture, dom, button, audio } = await setup(t);
    (dom.window as unknown as { auditionFixture: AudioFixture }).auditionFixture = { owners: [], holdResume: true };
    button('auditionPlay').click(); await wait(() => Boolean(audio().resume));
    if (action === 'stop') button('auditionStop').click();
    if (action === 'version') { const picker = button('version') as unknown as HTMLSelectElement; picker.value = Array.from(picker.options).find(option => option.value !== picker.value)!.value; picker.dispatchEvent(new dom.window.Event('change')); }
    if (action === 'disconnect') await fixture.bridge.close();
    if (action === 'pagehide') dom.window.dispatchEvent(new dom.window.Event('pagehide'));
    await wait(() => audio().owners[0]!.disposed); audio().resume!(); await Promise.resolve();
    assert.equal(audio().owners[0]!.notes, 0); assert.equal(button('auditionPlay').getAttribute('aria-busy'), 'false');
  });
}
