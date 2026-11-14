import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { TextEncoder } from 'node:util';
import type * as adapter from '../../../src/ui/client/score/clipboard-adapter.js';

const bundle = (await build({ entryPoints: ['src/ui/client/score/clipboard-adapter.ts'], bundle: true, platform: 'browser', format: 'iife', globalName: 'ClipboardAdapter', write: false })).outputFiles[0]!.text;
const text = 'LiveSmith-Score-Clipboard/1;deflate-base64\nabc';
function setup() {
  const dom = new JSDOM('', { url: 'http://127.0.0.1/', runScripts: 'outside-only' });
  Object.defineProperty(dom.window, 'TextEncoder', { value: TextEncoder });
  dom.window.eval(bundle + "\nglobalThis.ClipboardAdapter = ClipboardAdapter;");
  return { dom, api: (dom.window as unknown as { ClipboardAdapter: typeof adapter }).ClipboardAdapter };
}
test('browser starts write before async preparation and confirms only its completion', async () => {
  const { dom, api } = setup(); let finish!: (value: string) => void, called = false;
  const prepared = new Promise<string>(resolve => { finish = resolve; });
  class Item { constructor(readonly types: Record<string, Promise<Blob>>) {} }
  Object.defineProperty(dom.window, 'ClipboardItem', { value: Item });
  Object.defineProperty(dom.window.navigator, 'clipboard', { value: { async write(items: Item[]) { called = true; await items[0]!.types['text/plain']; } } });
  let completed = false; const writing = api.writeScoreClipboard(() => prepared).then(() => { completed = true; });
  assert.equal(called, true); assert.equal(completed, false); finish(text); await writing; assert.equal(completed, true); dom.window.close();
});
test('native request accepts only score fragments and uses correlated success receipts', async () => {
  const { dom, api } = setup(); const sent: Record<string, unknown>[] = [];
  Object.defineProperty(dom.window, '__LIVE_SMITH_BRIDGE__', { value: { hostMode: 'native' } });
  Object.defineProperty(dom.window, 'webkit', { value: { messageHandlers: { scoreClipboard: { postMessage(value: Record<string, unknown>) { sent.push(value); } } } } });
  const read = api.readScoreClipboard(); const receive = (dom.window as unknown as { LiveSmithScoreClipboard: { receive(value: unknown): void } }).LiveSmithScoreClipboard.receive;
  receive({ id: sent[0]!.id, status: 'unsupported' }); assert.equal(await read, undefined);
  const write = api.writeScoreClipboard(async () => text); await Promise.resolve();
  receive({ id: sent[1]!.id, status: 'error' }); await assert.rejects(write, /clipboard/);
  await assert.rejects(api.writeScoreClipboard(async () => 'ordinary text'), /clipboard/); assert.equal(sent.length, 2); dom.window.close();
});

test('browser clipboard rejection is translated as access failure without waiting for preparation', async () => {
  const { dom, api } = setup(); const preparation = Promise.withResolvers<string>();
  class Item { constructor(readonly types: Record<string, Promise<Blob>>) {} }
  Object.defineProperty(dom.window, 'ClipboardItem', { value: Item });
  Object.defineProperty(dom.window.navigator, 'clipboard', { value: { write: async () => { throw new Error('browser private details'); }, readText: async () => { throw new Error('browser private details'); } } });
  await assert.rejects(api.writeScoreClipboard(() => preparation.promise), /The score clipboard could not be accessed/);
  await assert.rejects(api.readScoreClipboard(), /The score clipboard could not be accessed/);
  preparation.reject(new Error('late preparation failure')); await new Promise(resolve => setImmediate(resolve)); dom.window.close();
});

test('a preparation error that causes write rejection retains its domain reason', async () => {
  const { dom, api } = setup(); class Item { constructor(readonly types: Record<string, Promise<Blob>>) {} }
  Object.defineProperty(dom.window, 'ClipboardItem', { value: Item });
  Object.defineProperty(dom.window.navigator, 'clipboard', { value: { async write(items: Item[]) { await items[0]!.types['text/plain']; } } });
  await assert.rejects(api.writeScoreClipboard(async () => { throw new Error('domain failure'); }), /domain failure/);
  await assert.rejects(api.writeScoreClipboard(() => { throw new Error('synchronous domain failure'); }), /synchronous domain failure/); dom.window.close();
});
