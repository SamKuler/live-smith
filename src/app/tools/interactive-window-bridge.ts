import { UiMessageError } from '../../i18n/ui-message.js';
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

/** Draft owners survive authenticated reconnects and failed final saves. */
export async function startInteractiveWindowBridge(options: {
  state: InteractiveWindowState; storageDirectory: string; sessionId: string; native: boolean;
  render?: typeof renderInteractiveToolDocument;
  revise?(): Promise<void>;
}) {
  const token = randomUUID();
  const instanceId = randomUUID();
  let origin = '', socket: WebSocket | undefined, closing: Promise<void> | undefined;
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
      const url = authenticatedWindowUrl(request, origin, token, request.method !== 'GET');
      if (closing || !url) { response.writeHead(403).end(); return; }
      const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' };
      if (url.pathname === '/tool' && request.method === 'GET') {
        response.writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src ${origin} ${origin.replace('http:', 'ws:')}; frame-src ${new URL(registration.url).origin}; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` });
        response.end((options.render ?? renderInteractiveToolDocument)({ token, instanceId, sandboxUrl: registration.url, sessionId: options.sessionId, native: options.native })); return;
      }
      if (request.method === 'POST' && url.pathname === '/export/midi') {
        assertJsonContentType(request);
        const input = await readJsonBody<unknown>(request, 4096);
        if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).sort().join(',') !== 'params,scope') throw new Error('Invalid score export.');
        const { scope, params } = input as { scope: import('./interactive-scores.js').ToolScoreScope; params: unknown };
        const controller = createHostAbortController(), cancel = () => controller.abort(); response.once('close', cancel);
        try {
          const bytes = await options.state.scores.exportMidi(scope, params, controller.signal);
          if (!response.destroyed) { response.writeHead(200, { ...headers, 'Content-Type': 'audio/midi', 'Content-Length': bytes.byteLength }); response.end(Buffer.from(bytes)); }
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
    })().catch(() => { if (!response.headersSent) response.writeHead(400); response.end(); });
  });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: TOOL_RPC_BYTES + TOOL_RPC_ENVELOPE_BYTES });
  const close = () => closing ??= (async () => {
    await options.state.close();
    clearTimeout(deadline); rejectReady(new Error('Tool window closed.'));
    socket?.terminate(); registration?.dispose();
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
      options.state.scores.retire(); socket?.terminate(); socket = client;
      client.on('close', () => { if (socket === client) { socket = undefined; options.state.scores.retire(); if (!closing) { if (options.state.scores.hasOwners) armDeadline(15_000); else void close().catch(() => {}); } } });
      client.on('error', () => { client.terminate(); });
      const reply = (value: unknown) => { if (socket === client && client.readyState === 1) client.send(JSON.stringify(value)); };
      const inFlight = new Set<string>();
      client.on('message', bytes => {
        if (socket !== client || closing) return;
        const work = (async () => {
          const request = parseWindowRpcRequest(bytes, instanceId, inFlight);
          if (!request) { client.close(1008); return; }
          const id = request.id; inFlight.add(id);
          try {
            const value = request.method === 'revise' && options.revise && request.params && typeof request.params === 'object' && Object.keys(request.params).length === 0
              ? await options.revise() : await options.state.operate(request.method, request.params);
            reply({ id, result: value ?? null });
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
  try { sandbox = await startPluginAppSandbox(origin); registration = sandbox.register(); }
  catch (error) { await close(); throw error; }
  armDeadline(30_000);
  return { url: `${origin}/tool?token=${token}`, ready, closed, close,
    publishScore(state: ToolScoreState) { send({ scoreState: state }); },
    publish(artifactsChanged = false) { send({ state: options.state.snapshot(), uiLanguage: options.state.language(), ...(artifactsChanged ? { artifactsChanged: true } : {}) }); },
  };
}
