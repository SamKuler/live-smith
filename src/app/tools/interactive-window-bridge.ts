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

/** A single authenticated socket owns the window lifetime; disconnect retires its resources. */
export async function startInteractiveWindowBridge(options: {
  state: InteractiveWindowState; storageDirectory: string; sessionId: string; native: boolean;
  render?: typeof renderInteractiveToolDocument;
  revise?(): Promise<void>;
}) {
  const token = randomUUID();
  const instanceId = randomUUID();
  let origin = '', socket: WebSocket | undefined, connected = false, closing: Promise<void> | undefined;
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
      const url = new URL(request.url ?? '/', origin);
      if (closing || request.headers.host !== new URL(origin).host || url.searchParams.get('token') !== token ||
        [...url.searchParams.keys()].some(key => key !== 'token') || request.method !== 'GET') { response.writeHead(403).end(); return; }
      const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' };
      if (url.pathname === '/tool' && !connected) {
        response.writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src ${origin.replace('http:', 'ws:')}; frame-src ${new URL(registration.url).origin}; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` });
        response.end((options.render ?? renderInteractiveToolDocument)({ token, instanceId, sandboxUrl: registration.url, sessionId: options.sessionId, native: options.native })); return;
      }
      if (url.pathname.startsWith('/midi/')) {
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
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024 });
  const close = () => closing ??= (async () => {
    clearTimeout(deadline); rejectReady(new Error('Tool window closed.'));
    socket?.terminate(); registration?.dispose();
    await options.state.close(); await Promise.allSettled([...pending]);
    await sandbox?.close(); sockets.close();
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }); resolveClosed();
  })();
  const send = (value: unknown) => { if (socket?.readyState === 1) socket.send(JSON.stringify(value)); };
  server.on('upgrade', (request, stream, head) => {
    const url = new URL(request.url ?? '/', origin);
    if (closing || connected || request.headers.host !== new URL(origin).host || request.headers.origin !== origin ||
      url.pathname !== '/channel' || url.searchParams.get('token') !== token || [...url.searchParams.keys()].some(key => key !== 'token')) { stream.destroy(); return; }
    connected = true; clearTimeout(deadline);
    sockets.handleUpgrade(request, stream, head, client => {
      socket = client;
      client.on('close', () => { void close(); });
      client.on('error', () => { void close(); });
      const inFlight = new Set<string>();
      client.on('message', bytes => {
        const work = (async () => {
          let request: Record<string, unknown>;
          try { request = JSON.parse(bytes.toString()) as Record<string, unknown>; } catch { client.close(1008); return; }
          if (!request || Array.isArray(request) || Object.keys(request).sort().join(',') !== 'id,instanceId,method,params' || request.instanceId !== instanceId ||
            typeof request.id !== 'string' || !/^[0-9]{1,12}$/u.test(request.id) || typeof request.method !== 'string' || inFlight.has(request.id) || inFlight.size >= 32) { client.close(1008); return; }
          const id = request.id; inFlight.add(id);
          try {
            const value = request.method === 'revise' && options.revise && request.params && typeof request.params === 'object' && Object.keys(request.params).length === 0
              ? await options.revise() : await options.state.operate(request.method, request.params);
            send({ id, result: value ?? null });
            if (request.method === 'state') resolveReady();
          } catch (error) {
            if (error instanceof InteractiveSaveUnknownError) {
              send({ id, error: error.message, outcomeUnknown: true, runId: error.runId });
            } else {
              send({ id, error: error instanceof InteractivePreviewError || error instanceof InteractiveMidiError ? error.message : 'The operation could not finish. Refresh the tool or try again.' });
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
  deadline = setTimeout(() => { void close(); }, 30_000);
  return { url: `${origin}/tool?token=${token}`, ready, closed, close,
    publish(artifactsChanged = false) { send({ state: options.state.snapshot(), uiLanguage: options.state.language(), ...(artifactsChanged ? { artifactsChanged: true } : {}) }); },
  };
}
