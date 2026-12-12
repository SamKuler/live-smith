import assert from 'node:assert/strict';
import { StatementSync } from 'node:sqlite';
import { interceptStoredWrites } from '../../../storage/support/sqlite-fault-test-helpers.js';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { WebSocket } from 'ws';
import type { TestContext } from 'node:test';
import { buildClientScript } from '../../../../scripts/build-client-script.js';
import { compileUiStyles } from '../../../../scripts/build-ui-styles.js';
import { createScoreWindowState } from '../../../../src/app/score/window-state.js';
import { startScoreWindowBridge } from '../../../../src/app/score/window-bridge.js';
import { createSession } from '../../../../src/storage/sessions.js';
import { formatUiMessage, type UiMessage } from '../../../../src/i18n/ui-message.js';
import type { renderScoreDocument } from '../../../../src/ui/score-document.js';
import type { ScoreDocumentConfiguration, ScoreOperationReply, ScoreWindowSnapshot } from '../../../../src/ui/score-state.js';

let shell: Promise<Uint8Array> | undefined;
export async function scoreDocumentFixture(directory: string) {
  shell ??= (async () => {
    const [client, chat, window, i18n, host] = await Promise.all([
      buildClientScript('src/ui/client/score-window.ts', false),
      compileUiStyles('src/ui/styles/chat.css', false),
      compileUiStyles('src/ui/styles/score-window.css', false),
      readFile('src/ui/client/i18n.script.html', 'utf8'),
      readFile('src/ui/client/host-adapter.script.html', 'utf8'),
    ]);
    const bundle = await build({ entryPoints: ['src/ui/score-document.ts'], platform: 'node', format: 'cjs', bundle: true, write: false,
      define: { __LIVE_SMITH_TOOL_I18N_SCRIPT__: JSON.stringify(i18n), __LIVE_SMITH_TOOL_HOST_SCRIPT__: JSON.stringify(host),
        __LIVE_SMITH_CHAT_STYLES__: JSON.stringify(chat), __LIVE_SMITH_SCORE_STYLES__: JSON.stringify(window),
        __LIVE_SMITH_SCORE_WINDOW_SCRIPT__: JSON.stringify(client) } });
    return bundle.outputFiles[0]!.contents;
  })();
  const file = join(directory, 'score-page.cjs'); await writeFile(file, await shell);
  return (createRequire(import.meta.url)(file) as { renderScoreDocument: typeof renderScoreDocument }).renderScoreDocument;
}

export async function scoreWindowFixture(t: Pick<TestContext, 'after'>, initial: Pick<Parameters<typeof createScoreWindowState>[0], 'live' | 'initialClip'> = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'score-window-'));
  const render = await scoreDocumentFixture(directory);
  const session = await createSession(directory, { title: 'Score fixture', projectKey: 'score-fixture', scope: { kind: 'selection', identity: 'set', label: 'Set' } });
  let bridge: Awaited<ReturnType<typeof startScoreWindowBridge>> | undefined;
  let assertCurrent = () => {};
  const options = { ...initial, storageDirectory: directory, sessionId: session.id, projectKey: 'score-fixture', uiLanguage: 'en' as const, observeShortcutPreferences: true as const,
    changed: () => bridge?.publish(), assertCurrent: () => assertCurrent() };
  async function openWindow() {
    const state = await createScoreWindowState(options);
    const opened = await startScoreWindowBridge({ state, sessionId: session.id, native: false, render });
    bridge = opened;
    const response = await fetch(opened.url), html = await response.text();
    const configuration = JSON.parse(html.match(/window\.__LIVE_SMITH_SCORE__=(.*?);window\.__LIVE_SMITH_BRIDGE__/s)![1]!) as ScoreDocumentConfiguration;
    return { state, bridge: opened, html, configuration };
  }
  t.after(async () => { await bridge?.close(); await rm(directory, { recursive: true, force: true }); });
  const initialWindow = await openWindow();
  return { directory, session, ...initialWindow, options, setAuthorityCheck(check: () => void) { assertCurrent = check; },
    async reopen() { await bridge!.close(); return { directory, session, options, ...await openWindow() }; } };

}

export interface ScoreReply<Result = unknown> { id?: string; trackRetry?: import('../../../../src/ui/score-state.js').ScoreTrackRetry; result?: Result; error?: UiMessage; state?: ScoreWindowSnapshot }
export function channelUrl(url: string): URL { const endpoint = new URL(url); endpoint.pathname = '/channel'; endpoint.protocol = 'ws:'; return endpoint; }
export async function connectScoreWindow(url: string, instanceId: string) {
  const socket = new WebSocket(channelUrl(url), { origin: new URL(url).origin });
  const pending = new Map<string, { resolve(reply: ScoreReply): void; reject(error: Error): void }>();
  const messages: ScoreReply[] = [];
  let id = 0;
  socket.on('message', bytes => {
    const message = JSON.parse(bytes.toString()) as ScoreReply; messages.push(message);
    const call = message.id ? pending.get(message.id) : undefined;
    if (call) { pending.delete(message.id!); call.resolve(message); }
  });
  socket.on('close', () => { for (const call of pending.values()) call.reject(new Error('Score socket closed')); pending.clear(); });
  await new Promise<void>((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  function request<Method extends string>(method: Method, params?: unknown): Promise<ScoreReply<ScoreOperationReply<Method>>>;
  function request(method: string, params: unknown = {}): Promise<ScoreReply> {
    const current = String(++id);
    return new Promise((resolve, reject) => { pending.set(current, { resolve, reject }); socket.send(JSON.stringify({ id: current, instanceId, method, params })); });
  }
  return { socket, messages, request, async call<Method extends string>(method: Method, params: unknown = {}) {
    const reply = await request(method, params);
    if (reply.error) throw new Error(formatUiMessage(reply.error));
    if (!reply.result) throw new Error('Score response has no result');
    return reply.result;
  } };
}

export async function waitForScore(condition: () => boolean, message = 'Score state did not settle') {
  const deadline = Date.now() + 7000;
  while (!condition()) { if (Date.now() > deadline) throw new Error(message); await new Promise(resolve => setTimeout(resolve, 5)); }
}

export function loseStructuralSaveAndRead(t: TestContext) {
  let lost = false, failedRead = false;
  const restoreWrite = interceptStoredWrites(t, {afterCommit(writes) {
    if (!lost && writes.some(w => w.key.includes('/drafts/'))) {lost = true; throw Error('lost structural save reply');}
  }});
  const get = StatementSync.prototype.get;
  const read = t.mock.method(StatementSync.prototype, 'get', function(this: StatementSync, ...args: Parameters<typeof get>) {
    if (lost && !failedRead && this.sourceSQL.startsWith('SELECT * FROM entries WHERE path=') && String(args[0]).includes('/drafts/')) {
      failedRead = true; throw Error('temporary confirmation read failure');
    }
    return Reflect.apply(get, this, args);
  });
  return () => { restoreWrite(); read.mock.restore(); assert.equal(lost && failedRead, true); };
}
