import { createToolScoreEditor } from './tool-score-editor.js';
import type { ToolScoreState, ToolScoreUpdate } from '../../tools/score-contract.js';
const localization = window.LiveSmithI18n as NonNullable<typeof window.LiveSmithI18n> & { configure(locale: string): boolean };
const config = (window as typeof window & { __SCORE_COMPONENT__: { nonce: string; origin: string } }).__SCORE_COMPONENT__;
const channel = new MessageChannel(), port = channel.port1;
let serial = 0, state: ToolScoreState | undefined, disposed = false;
const pending = new Map<number, { method: string; resolve(value: unknown): void; reject(reason: Error): void }>();
const listeners = new Set<(state: ToolScoreState) => void>();
const editReceipts = new Map<number, (result: ToolScoreUpdate) => void>();
let start!: (state: ToolScoreState) => void, failInitial!: (reason: Error) => void;
const initial = new Promise<ToolScoreState>((resolve, reject) => { start = resolve; failInitial = reject; });
function teardown(disconnected: boolean, handedOff: readonly number[] = []) {
  const first = !disposed; disposed = true;
  if (disconnected) component.disconnect(); else component.handle.dispose();
  const reason = new Error(disconnected ? 'The score editor has disconnected. Reopen it to continue.' : 'The score editor has been disposed.');
  if (first) failInitial(reason);
  const retained = new Set(handedOff);
  for (const [id, entry] of pending) {
    if (disconnected && entry.method === 'scoreExport' && retained.has(id)) continue;
    const uncertain = disconnected && ['scoreEdit', 'scoreHistory', 'scoreSave', 'scoreReload', 'scoreSaveVersion', 'clipboard_cut', 'clipboard_paste'].includes(entry.method);
    entry.reject(uncertain ? new Error('The score operation result could not be confirmed. Reopen the editor and check the score.') : reason); pending.delete(id);
  }
  listeners.clear(); editReceipts.clear();
  if (!disconnected && first) port.postMessage({ type: 'dispose' });
  if (!disconnected || !pending.size) port.close();
}
port.onmessage = event => {
  const message = event.data;
  if (message?.type === 'disconnected') {
    if (!disposed) teardown(true, Array.isArray(message.handedOff) ? message.handedOff : []); return;
  }
  if (message?.type === 'shortcuts') { component.updateShortcutPreferences(message.scoreShortcuts); return; }
  if (message?.type === 'init') {
    if (message.scoreShortcuts) component.updateShortcutPreferences(message.scoreShortcuts);
    localization.configure(message.locale);
    state = message.state;
    start(message.state);
    queueMicrotask(() => component.translate());
    return;
  }
  if (message?.type === 'locale') { localization.configure(message.locale); component.translate(); return; }
  if (message?.type === 'cancelDraft') { component.cancelDraft(); port.postMessage({ type: 'cancelDraftDone', id: message.id }); return; }
  if (message?.type === 'state') { state = message.state; for (const listener of listeners) listener(message.state); return; }
  if (message?.type === 'editStart') {
    if (!disposed) editReceipts.set(message.id, component.captureEditReceipt(message.revision));
    return;
  }
  if (message?.type === 'editResult') {
    const applyReceipt = editReceipts.get(message.id); editReceipts.delete(message.id);
    if (message.result) applyReceipt?.(message.result);
    return;
  }
  const entry = pending.get(message?.id); if (!entry) return; pending.delete(message.id); if (message.error) entry.reject(new Error(message.error)); else entry.resolve(message.result); if (disposed && !pending.size) port.close();
};
function call(method: string, params: unknown, signal?: AbortSignal): Promise<unknown> {
  if (method === 'scoreOpen') return initial;
  if (disposed) return Promise.reject(new Error('The score editor has been disposed.'));
  if (signal?.aborted) return Promise.reject(signal.reason);
  const id = ++serial; return new Promise((resolve, reject) => {
    const abort = () => port.postMessage({ type: 'cancel', id });
    signal?.addEventListener('abort', abort, { once: true });
    pending.set(id, { method, resolve(value) { signal?.removeEventListener('abort', abort); resolve(value); }, reject(reason) { signal?.removeEventListener('abort', abort); reject(reason); } });
    port.postMessage({ id, method, params });
  });
}
const component = createToolScoreEditor({ source: { source: { kind: 'score-draft', draftId: '' } }, call,
  subscribe(_id, listener) { listeners.add(listener); if (state) listener(state); return () => { listeners.delete(listener); }; }, opened() {}, release() {}, clipboard: true });
document.body.append(component.handle.element);
let height = 0;
function measure() { const next = Math.max(1, Math.ceil(document.body.scrollHeight)); if (next !== height) { height = next; parent.postMessage({ type: 'score-component-size', height }, '*'); } }
if (typeof ResizeObserver === 'function') new ResizeObserver(measure).observe(document.body);
window.addEventListener('resize', measure); measure();
window.addEventListener('pagehide', () => teardown(false));
window.top!.postMessage({ type: 'score-component-register', nonce: config.nonce }, config.origin, [channel.port2]);
