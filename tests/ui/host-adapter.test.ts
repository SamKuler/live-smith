import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { JSDOM } from 'jsdom';

const script = readFileSync(new URL('../../src/ui/client/host-adapter.script.html', import.meta.url), 'utf8');

for (const mode of ['native', 'browser', 'live'] as const) test(`host adapter sends document titles and localized menu updates only through native WebKit (${mode})`, () => {
  const dom = new JSDOM('', { runScripts: 'outside-only' });
  const messages: unknown[] = [];
  Object.assign(dom.window, {
    __LIVE_SMITH_BRIDGE__: { hostMode: mode },
    webkit: { messageHandlers: { live: { postMessage: (value: unknown) => messages.push(JSON.parse(JSON.stringify(value))) } } },
    LiveSmithI18n: { locale: 'en', t: (value: string) => value },
  });
  try {
    dom.window.eval(script);
    const host = (dom.window as unknown as { LiveSmithHostAdapter: { updateDocumentTitle(name: string): void; refreshLocale(): void; closeWithResult(value: unknown): void } }).LiveSmithHostAdapter;
    host.updateDocumentTitle('乐谱');
    host.refreshLocale(); host.refreshLocale();
    if (mode === 'native') {
      assert.deepEqual(messages[0], { method: 'update_document_title', params: ['乐谱'] });
      assert.equal(messages.length, 2);
      const i18n = (dom.window as unknown as { LiveSmithI18n: { locale: string; t(value: string): string } }).LiveSmithI18n;
      i18n.locale = 'zh-CN'; i18n.t = value => `中文 ${value}`; host.refreshLocale();
      assert.deepEqual(messages[2], { method: 'update_menu_labels', params: [{ quit: '中文 Quit Live Smith', file: '中文 File', closeWindow: '中文 Close Window', edit: '中文 Edit', undo: '中文 Undo', redo: '中文 Redo', cut: '中文 Cut', copy: '中文 Copy', paste: '中文 Paste', selectAll: '中文 Select All', confirm: '中文 Continue', cancel: '中文 Cancel' }] });
    } else assert.deepEqual(messages, []);
    messages.length = 0;
    host.closeWithResult({ accepted: true });
    assert.deepEqual(messages, mode === 'browser' ? [] : [{ method: 'close_and_send', params: ['{"accepted":true}'] }]);
  } finally { dom.window.close(); }
});

test('native mode without WebKit does not send title updates through WebView2', () => {
  const dom = new JSDOM('', { runScripts: 'outside-only' }); const messages: unknown[] = [];
  Object.assign(dom.window, { __LIVE_SMITH_BRIDGE__: { hostMode: 'native' }, chrome: { webview: { postMessage: (value: unknown) => messages.push(value) } } });
  try {
    dom.window.eval(script);
    (dom.window as unknown as { LiveSmithHostAdapter: { updateDocumentTitle(name: string): void } }).LiveSmithHostAdapter.updateDocumentTitle('Score');
    assert.deepEqual(messages, []);
  } finally { dom.window.close(); }
});
