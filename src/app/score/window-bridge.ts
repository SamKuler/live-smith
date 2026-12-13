import { ScoreTrackRetryError } from '../../ui/score-state.js';
import { Buffer } from 'node:buffer';
import { createServer, type IncomingMessage } from 'node:http';
import { randomUUID } from 'node:crypto';
import { WebSocketServer, type WebSocket } from 'ws';
import { ScoreError } from '../../score/types.js';
import { MAX_SCORE_FILE_BYTES } from '../../score/files.js';
import { renderScoreDocument } from '../../ui/score-document.js';
import { authenticatedWindowUrl, parseWindowRpcRequest } from '../window-rpc.js';
import { scoreWindowError, type ScoreWindowState } from './window-state.js';
import { uiMessage, UiMessageError } from '../../i18n/ui-message.js';
import { createHostAbortController } from '../../runtime/host.js';
import { assertJsonContentType, readJsonBody } from '../chat/chat-bridge-http.js';
import { scoreMediaTypes, scorePrintView } from '../../score/export-contracts.js';

const MAX_SCORE_WINDOW_MESSAGE_BYTES = 1024 * 1024;

async function readImport(request: IncomingMessage): Promise<Buffer> {
  const declared = Number(request.headers['content-length']);
  const tooLarge = () => new UiMessageError(uiMessage('Choose a score file of at most 32 MiB.'));
  if (declared > MAX_SCORE_FILE_BYTES) throw tooLarge();
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_SCORE_FILE_BYTES) throw tooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

/** One authenticated client can reconnect after a refresh while the same draft owner drains admitted work. */
export async function startScoreWindowBridge(options: {
  state: ScoreWindowState; sessionId: string; native: boolean; render?: typeof renderScoreDocument;
}) {
  const token = randomUUID(), instanceId = randomUUID();
  let origin = '', socket: WebSocket | undefined, closing: Promise<void> | undefined, admitted = false;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let resolveReady!: () => void, rejectReady!: (reason: Error) => void, resolveClosed!: () => void;
  const ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; }); void ready.catch(() => {});
  const closed = new Promise<void>(resolve => { resolveClosed = resolve; });
  const pending = new Set<Promise<unknown>>();
  const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' };
  const track = (work: Promise<unknown>) => { pending.add(work); void work.then(() => pending.delete(work), () => pending.delete(work)); };
  const server = createServer((request, response) => {
    const work = (async () => {
      const url = authenticatedWindowUrl(request, origin, token, request.method !== 'GET');
      if (closing || !url) { response.writeHead(403, headers).end(); return; }
      if (request.method === 'GET' && url.pathname === '/score') {
        response.writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src ${origin} ${origin.replace('http:', 'ws:')}; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` });
        response.end((options.render ?? renderScoreDocument)({ token, instanceId, sessionId: options.sessionId, native: options.native })); return;
      }
      if (request.method === 'POST' && (url.pathname === '/import' || url.pathname === '/append')) {
        if (request.headers['content-type'] !== 'application/octet-stream' || typeof request.headers['x-score-filename'] !== 'string') throw new UiMessageError(uiMessage('Choose a MIDI or MusicXML file.'));
        let name: string;
        try { name = decodeURIComponent(request.headers['x-score-filename']); } catch { throw new UiMessageError(uiMessage('Choose a valid score file name.')); }
        const client = socket;
        const check = () => {
          if (closing || response.destroyed || !client || client !== socket || client.readyState !== 1) throw new UiMessageError(uiMessage('This score window has disconnected. Reopen the score editor.'));
        };
        let target;
        if (url.pathname === '/append') {
          check();
          const draftId = request.headers['x-score-draft'], revision = request.headers['x-score-revision'];
          if (typeof draftId !== 'string' || typeof revision !== 'string' || !/^\d+$/.test(revision)) throw new UiMessageError(uiMessage('Choose a valid score operation.'));
          target = { draftId, expectedRevision: Number(revision) };
        }
        const state = await options.state.importFile(name, await readImport(request), target, target ? check : undefined);
        if (!response.destroyed) { response.writeHead(200, { ...headers, 'Content-Type': 'application/json' }); response.end(JSON.stringify(state)); }
        return;
      }
      if (request.method === 'GET' && url.pathname.startsWith('/original/')) {
        const controller = createHostAbortController(), cancel = () => controller.abort(); response.once('close', cancel);
        try {
          const match = /^\/original\/([^/]+)(?:\/([^/]+))?$/.exec(url.pathname);
          if (!match) throw new UiMessageError(uiMessage('Choose a valid score operation.'));
          const file = await options.state.exportOriginal(match[1], controller.signal, match[2]);
          if (!response.destroyed) {
            response.writeHead(200, { ...headers, 'Content-Type': scoreMediaTypes[file.format], 'Content-Length': file.bytes.byteLength,
              'X-Score-Filename': encodeURIComponent(file.name), 'X-Score-Format': file.format });
            response.end(Buffer.from(file.bytes));
          }
        } finally { response.off('close', cancel); }
        return;
      }
      if (request.method === 'POST' && (url.pathname === '/export/midi' || url.pathname === '/export/musicxml' || url.pathname === '/export/mxl' || url.pathname === '/export/view')) {
        assertJsonContentType(request);
        const controller = createHostAbortController();
        const cancel = () => controller.abort();
        response.once('close', cancel);
        try {
          const input = await readJsonBody<unknown>(request, MAX_SCORE_WINDOW_MESSAGE_BYTES);
          const format = url.pathname === '/export/midi' ? 'midi' : url.pathname === '/export/mxl' ? 'mxl' : 'musicxml';
          let bytes: Uint8Array, contentType: string;
          if (url.pathname === '/export/view') {
            const { workspace } = await options.state.exportNotationView(input, false, undefined, controller.signal);
            bytes = Buffer.from(JSON.stringify(scorePrintView(workspace.document)));
            contentType = 'application/json';
          } else {
            bytes = format === 'midi' ? await options.state.exportMidi(input, controller.signal) : await options.state.exportFile(input, format, controller.signal);
            contentType = scoreMediaTypes[format];
          }
          if (!response.destroyed) {
            response.writeHead(200, { ...headers, 'Content-Type': contentType, 'Content-Length': bytes.byteLength });
            response.end(Buffer.from(bytes));
          }
        } finally { response.off('close', cancel); }
        return;
      }
      response.writeHead(404, headers).end();
    })().catch(error => {
      if (response.destroyed) return;
      if (!response.headersSent) response.writeHead(400, { ...headers, 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ error: scoreWindowError(error), state: options.state.snapshot() }));
    });
    track(work);
  });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_SCORE_WINDOW_MESSAGE_BYTES });
  const stopPassages = options.state.subscribePassages(() => {
    if (!closing && socket?.readyState === 1) socket.send(JSON.stringify({ passagesChanged: true }));
  });
  function close(): Promise<void> {
    return closing ??= (async () => {
      await options.state.close();
      stopPassages();
      clearTimeout(deadline); rejectReady(new Error('Score window closed.')); socket?.terminate();
      server.closeAllConnections();
      await Promise.allSettled([...pending]);
      await new Promise<void>(resolve => sockets.close(() => resolve()));
      await new Promise<void>(resolve => server.close(() => resolve()));
      resolveClosed();
    })().catch(error => { closing = undefined; throw error; });
  }
  const armDeadline = (delay: number) => { clearTimeout(deadline); deadline = setTimeout(() => { void close().catch(() => { /* Retain an unsaved owner for an authenticated reconnect. */ }); }, delay); };
  server.on('upgrade', (request, stream, head) => {
    const url = authenticatedWindowUrl(request, origin, token, true);
    if (closing || url?.pathname !== '/channel') { stream.destroy(); return; }
    if (admitted) clearTimeout(deadline);
    sockets.handleUpgrade(request, stream, head, client => {
      options.state.revokeLive(); socket?.terminate(); socket = client;
      client.on('error', () => { client.terminate(); });
      client.on('close', () => { if (socket === client) { options.state.revokeLive(); socket = undefined; if (!closing && admitted) armDeadline(15_000); } });
      const inFlight = new Set<string>();
      const assertConnection = () => {
        if (socket !== client || client.readyState !== 1 || closing) throw new UiMessageError(uiMessage('This score window has disconnected. Reopen the score editor.'));
      };
      client.on('message', bytes => {
        if (socket !== client || client.readyState !== 1 || closing) return;
        const request = parseWindowRpcRequest(bytes, instanceId, inFlight);
        if (!request) { client.close(1008); return; }
        const { id } = request; inFlight.add(id);
        track((async () => {
          try {
            if (request.method === 'passage_preview' || request.method === 'midi_controls' || request.method === 'movement_sources') {
              const result = await options.state.trustedOperate(request.method, request.params, assertConnection);
              if (client.readyState === 1) client.send(JSON.stringify({ id, result }));
              return;
            }
            if (request.method === 'instrument_library' || request.method === 'score_templates') {
              const result = request.method === 'score_templates' ? await options.state.scoreTemplates(request.params,assertConnection)
                : await options.state.notationPresets(request.params,assertConnection);
              if (client.readyState === 1) client.send(JSON.stringify({id,result}));
              return;
            }
            const result = await options.state.trustedOperate(request.method, request.params, assertConnection);
            const response = request.method === 'clipboard_prepare' || request.method === 'clipboard_inspect' ? result.clipboard
              : request.method === 'passage_list' ? { passagePage: result.passagePage }
              : request.method === 'passage_inspect' ? { clipboard: result.clipboard }
              : request.method === 'passage_sources' ? { passageSources: result.passageSources } : result;
            const serialized = JSON.stringify({ id, result: response });
            if (request.method === 'clipboard_prepare' && Buffer.byteLength(serialized) > MAX_SCORE_WINDOW_MESSAGE_BYTES) throw new UiMessageError(uiMessage('The score clipboard fragment exceeds the 1 MiB request limit.'));
            if (client.readyState === 1) client.send(serialized);
            if (request.method === 'state' && socket === client && client.readyState === 1) { admitted = true; clearTimeout(deadline); resolveReady(); }
          } catch (error) {
            const form = request.method === 'live_publish_tracks' || request.method === 'live_publish_binding' ||
              request.method === 'live_publish_lanes' || request.method === 'live_publish_mapped_tracks';
            const local = request.method === 'movement_sources' || request.method === 'passage_list' || request.method === 'passage_preview' || request.method === 'midi_controls' || request.method === 'staff_tuning' || request.method === 'staff_role' || request.method === 'instrument_library' || request.method === 'score_templates' ||
              form && !(error instanceof ScoreError && error.code === 'revision-conflict');
            if (client.readyState === 1) client.send(JSON.stringify({ id, error: scoreWindowError(error),
              ...(error instanceof ScoreTrackRetryError ? { trackRetry:error.retry } : {}),
              ...((request.method === 'instrument_library' || request.method === 'score_templates' || request.method === 'create') && error instanceof ScoreError && error.code === 'revision-conflict' ? {errorCode:error.code} : {}),
              ...(local ? {} : { state: options.state.snapshot() }) }));
          } finally { inFlight.delete(id); }
        })());
      });
    });
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); }); });
  const address = server.address(); if (!address || typeof address === 'string') { await close(); throw new Error('Score window unavailable.'); }
  origin = `http://127.0.0.1:${address.port}`; armDeadline(30_000);
  return { url: `${origin}/score?token=${token}`, ready, closed, close,
    async abandonDeletedSession() { if (closing) await closing.catch(() => {}); await options.state.abandonDeletedSession(); await close(); },
    publish() { if (socket?.readyState === 1) socket.send(JSON.stringify({ state: options.state.snapshot() })); },
  };
}
