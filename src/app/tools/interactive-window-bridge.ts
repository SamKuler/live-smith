import { readScoreShortcutPreferences, subscribeScoreShortcutPreferences } from '../../storage/score-shortcuts.js';
import { UiMessageError, uiMessage } from '../../i18n/ui-message.js';
import { ToolScoreOperationError } from './interactive-scores.js';
import { scoreWindowError } from '../score/window-state.js';
import { createHostAbortController } from '../../runtime/host.js';
import { assertJsonContentType, readJsonBody } from '../chat/chat-bridge-http.js';
import { TOOL_RPC_BYTES, TOOL_RPC_ENVELOPE_BYTES } from '../../tools/score-contract.js';
import type { ToolScoreState } from '../../tools/score-contract.js';
import { InteractiveMidiError } from "./interactive-midi-error.js";
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { URL } from 'node:url';
import { Buffer } from 'node:buffer';
import { WebSocketServer, type WebSocket } from 'ws';
import { startPluginAppSandbox } from '../plugins/plugin-app-sandbox.js';
import { InteractivePreviewError, InteractiveSaveUnknownError, type InteractiveWindowState } from './interactive-window-state.js';
import { readMidiArtifact, midiArtifactFileName } from '../../storage/midi-artifacts.js';
import { renderInteractiveToolDocument } from '../../ui/interactive-tool-document.js';
import { isSafeStorageId } from '../../storage/id.js';
import { authenticatedWindowUrl, parseWindowRpcRequest } from '../window-rpc.js';
import { serializeUiI18nData } from '../../ui/i18n/messages.js';

declare const __LIVE_SMITH_SCORE_COMPONENT_SCRIPT__: string;
declare const __LIVE_SMITH_TOOL_I18N_SCRIPT__: string;
declare const __LIVE_SMITH_TOOL_AUTHOR_STYLES__: string;

/** Draft owners survive authenticated reconnects and failed final saves. */
export async function startInteractiveWindowBridge(options: {
  state: InteractiveWindowState; storageDirectory: string; sessionId: string; native: boolean;
  render?: typeof renderInteractiveToolDocument;
  revise?(): Promise<void>;
}) {
  const token = randomUUID();
  const instanceId = randomUUID();
  let origin = '', socket: WebSocket | undefined, closing: Promise<void> | undefined;
  const components = new Map<string, string>();
  let sandbox: Awaited<ReturnType<typeof startPluginAppSandbox>>;
  let registration: ReturnType<typeof sandbox.register>;
  let resolveReady!: () => void, rejectReady!: (error: Error) => void;
  const ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  void ready.catch(() => {});
  const pending = new Set<Promise<unknown>>();
  let deadline: ReturnType<typeof setTimeout>;
  let resolveClosed!: () => void;
  const closed = new Promise<void>(resolve => { resolveClosed = resolve; });
  const server = createServer((request, response) => {
    void (async () => {
      const componentUrl = new URL(request.url ?? '/', origin);
      if (!closing && request.headers.host === new URL(origin).host && request.method === 'GET' && !componentUrl.search && componentUrl.pathname.startsWith('/score-component/')) {
        const nonce = components.get(componentUrl.pathname);
        if (!nonce) { response.writeHead(404).end(); return; }
        const i18n = __LIVE_SMITH_TOOL_I18N_SCRIPT__.replace('__UI_I18N__', serializeUiI18nData());
        const config = JSON.stringify({ nonce, origin }).replaceAll('<', '\\u003c');
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'" });
        response.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${__LIVE_SMITH_TOOL_AUTHOR_STYLES__}</style><body><script>window.__SCORE_COMPONENT__=${config};${i18n}</script><script>${__LIVE_SMITH_SCORE_COMPONENT_SCRIPT__}</script></body>`); return;
      }
      const url = authenticatedWindowUrl(request, origin, token, request.method !== 'GET');
      if (closing || !url) { response.writeHead(403).end(); return; }
      const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' };
      if (url.pathname === '/tool' && request.method === 'GET') {
        response.writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src ${origin} ${origin.replace('http:', 'ws:')}; frame-src ${new URL(registration.url).origin}; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` });
        response.end((options.render ?? renderInteractiveToolDocument)({ token, instanceId, sandboxUrl: registration.url, sessionId: options.sessionId, native: options.native })); return;
      }
      if (request.method === 'POST' && (url.pathname === '/export/midi' || url.pathname === '/export/state')) {
        assertJsonContentType(request);
        const controller = createHostAbortController(), cancel = () => controller.abort(); response.once('close', cancel);
        try {
          const input = await readJsonBody<unknown>(request, 4096);
          if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).sort().join(',') !== 'params,scope') throw new Error('Invalid score export.');
          const { scope, params } = input as { scope: import('./interactive-scores.js').ToolScoreScope; params: unknown };
          const midi = url.pathname === '/export/midi';
          const body = midi ? Buffer.from(await options.state.scores.exportMidi(scope, params, controller.signal))
            : Buffer.from(JSON.stringify(await options.state.operate('scoreExportState', input, controller.signal)));
          if (!response.destroyed) {
            response.writeHead(200, { ...headers, 'Content-Type': midi ? 'audio/midi' : 'application/json; charset=utf-8', 'Content-Length': body.byteLength });
            response.end(body);
          }
        } finally { response.off('close', cancel); }
        return;
      }
      if (request.method === 'GET' && url.pathname.startsWith('/midi/')) {
        const id = url.pathname.slice(6);
        if (!isSafeStorageId(id)) { response.writeHead(404).end(); return; }
        await options.state.authorizeMidi(id);
        const file = await readMidiArtifact(options.storageDirectory, options.sessionId, id);
        await options.state.authorizeMidi(id);
        response.writeHead(200, { ...headers, 'Content-Type': 'audio/midi', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(midiArtifactFileName(file.artifact))}` });
        response.end(Buffer.from(file.bytes)); return;
      }
      response.writeHead(404).end();
    })().catch(error => {
      if (response.destroyed) return;
      if (!response.headersSent) {
        response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        response.end(JSON.stringify({ error: scoreWindowError(error instanceof ToolScoreOperationError ? error.reason : error) }));
      } else response.end();
    });
  });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: TOOL_RPC_BYTES + TOOL_RPC_ENVELOPE_BYTES });
  const close = () => closing ??= (async () => {
    await options.state.close();
    clearTimeout(deadline); rejectReady(new Error('Tool window closed.'));
    components.clear(); socket?.terminate(); registration?.dispose();
    await Promise.allSettled([...pending]);
    await sandbox?.close(); sockets.close();
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }); resolveClosed();
  })().catch(error => { closing = undefined; throw error; });
  const armDeadline = (delay: number) => { clearTimeout(deadline); deadline = setTimeout(() => { void close().catch(() => {}); }, delay); };
  const send = (value: unknown) => { if (socket?.readyState === 1) socket.send(JSON.stringify(value)); };
  server.on('upgrade', (request, stream, head) => {
    const url = authenticatedWindowUrl(request, origin, token, true);
    if (closing || url?.pathname !== '/channel') { stream.destroy(); return; }
    clearTimeout(deadline);
    sockets.handleUpgrade(request, stream, head, client => {
      components.clear(); options.state.scores.retire(); socket?.terminate(); socket = client;
      client.on('close', () => { if (socket === client) { socket = undefined; components.clear(); options.state.scores.retire(); if (!closing) { if (options.state.scores.hasOwners) armDeadline(15_000); else void close().catch(() => {}); } } });
      client.on('error', () => { client.terminate(); });
      const reply = (value: unknown) => { if (socket === client && client.readyState === 1) client.send(JSON.stringify(value)); };
      void readScoreShortcutPreferences(options.storageDirectory).then(scoreShortcuts => reply({ scoreShortcuts })).catch(() => {});
      const inFlight = new Set<string>();
      client.on('message', bytes => {
        if (socket !== client || closing) return;
        const work = (async () => {
          const request = parseWindowRpcRequest(bytes, instanceId, inFlight);
          if (!request) { client.close(1008); return; }
          const id = request.id; inFlight.add(id);
          try {
            const value = request.method === 'scoreComponentRetire' && request.params && typeof request.params === 'object' && Object.keys(request.params).join(',') === 'url'
              ? (() => { const value = (request.params as { url: unknown }).url; if (typeof value === 'string' && value.startsWith(`${origin}/score-component/`)) components.delete(new URL(value).pathname); return null; })()
              : request.method === 'scoreComponentIssue' && request.params && typeof request.params === 'object' && Object.keys(request.params).length === 0
              ? (() => { const ticket = randomUUID(), nonce = randomUUID(), pathname = `/score-component/${ticket}`; components.set(pathname, nonce); return { url: `${origin}${pathname}`, nonce }; })()
              : request.method === 'revise' && options.revise && request.params && typeof request.params === 'object' && Object.keys(request.params).length === 0
              ? await options.revise() : await options.state.operate(request.method, request.params);
            const response = { id, result: value ?? null };
            if (request.method === 'scoreClipboard' && request.params && typeof request.params === 'object' && (request.params as { method?: unknown }).method === 'clipboard_prepare' && Buffer.byteLength(JSON.stringify(response)) > TOOL_RPC_BYTES) throw new UiMessageError(uiMessage('The score clipboard fragment exceeds the 1 MiB request limit.'));
            reply(response);
            if (request.method === 'state') resolveReady();
          } catch (error) {
            if (error instanceof InteractiveSaveUnknownError) {
              reply({ id, error: error.message, outcomeUnknown: true, runId: error.runId });
            } else if (error instanceof UiMessageError) {
              reply({ id, error: error.displayMessage });
            } else if (error instanceof ToolScoreOperationError) {
              reply({ id, error: scoreWindowError(error.reason), scoreState: error.scoreState });
            } else {
              reply({ id, error: error instanceof InteractivePreviewError || error instanceof InteractiveMidiError ? error.message : 'The operation could not finish. Refresh the tool or try again.' });
            }
          }
          finally { inFlight.delete(id); }
        })();
        pending.add(work); void work.finally(() => pending.delete(work));
      });
    });
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); }); });
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Tool window unavailable.');
  origin = `http://127.0.0.1:${address.port}`;
  try { sandbox = await startPluginAppSandbox(origin); registration = sandbox.register(undefined, `${origin}/score-component/`); }
  catch (error) { await close(); throw error; }
  const stopShortcutUpdates = subscribeScoreShortcutPreferences(options.storageDirectory, scoreShortcuts => send({ scoreShortcuts }));
  void closed.then(stopShortcutUpdates);
  armDeadline(30_000);
  return { url: `${origin}/tool?token=${token}`, ready, closed, close,
    publishScore(state: ToolScoreState) { send({ scoreState: state }); },
    publish(artifactsChanged = false) { send({ state: options.state.snapshot(), uiLanguage: options.state.language(), ...(artifactsChanged ? { artifactsChanged: true } : {}) }); },
  };
}
