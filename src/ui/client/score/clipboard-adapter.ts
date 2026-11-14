const PREFIX = 'LiveSmith-Score-Clipboard/1;deflate-base64\n';
const LIMIT = 1024 * 1024;
type Reply = { id: string; status: 'ok' | 'unsupported' | 'error'; text?: string };
type NativeWindow = Window & { webkit?: { messageHandlers?: { scoreClipboard?: { postMessage(value: unknown): void } } }; LiveSmithScoreClipboard?: { receive(reply: Reply): void }; __LIVE_SMITH_BRIDGE__?: { hostMode?: string } };
const browser = window as NativeWindow;
const pending = new Map<string, { resolve(value: Reply): void; reject(reason: Error): void }>();
let serial = 0;
const identity = Math.random().toString(36).slice(2);
const failed = () => new Error('The score clipboard could not be accessed. Try again.');
function nativeRequest(type: 'read' | 'write', text?: string): Promise<Reply> {
  const handler = browser.webkit?.messageHandlers?.scoreClipboard;
  if (!handler || window !== window.top) return Promise.reject(failed());
  browser.LiveSmithScoreClipboard ??= { receive(reply) { const entry = pending.get(reply?.id); if (!entry) return; pending.delete(reply.id); entry.resolve(reply); } };
  const id = `${identity}-${++serial}`;
  return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); try { handler.postMessage({ id, type, ...(text === undefined ? {} : { text }) }); } catch { pending.delete(id); reject(failed()); } });
}
window.addEventListener('pagehide', () => { for (const entry of pending.values()) entry.reject(failed()); pending.clear(); });
export function isScoreClipboard(text: string) { return text.startsWith(PREFIX) && new TextEncoder().encode(text).byteLength <= LIMIT; }
export function writeScoreClipboard(prepare: () => Promise<string>): Promise<void> {
  if (browser.__LIVE_SMITH_BRIDGE__?.hostMode === 'native') return prepare().then(text => { if (!isScoreClipboard(text)) throw failed(); return nativeRequest('write', text); }).then(reply => { if (reply.status !== 'ok') throw failed(); });
  let preparationFailed = false, preparationError: unknown, content: Promise<Blob>;
  try { content = prepare().then(text => { if (!isScoreClipboard(text)) throw failed(); return new Blob([text], { type: 'text/plain' }); }).catch(reason => { preparationFailed = true; preparationError = reason; throw reason; }); }
  catch (reason) { return Promise.reject(reason); }
  void content.catch(() => {});
  try {
    const item = new ClipboardItem({ 'text/plain': content });
    return navigator.clipboard.write([item]).catch(() => { if (preparationFailed) throw preparationError; throw failed(); });
  } catch { return Promise.reject(failed()); }
}
export function readScoreClipboard(): Promise<string | undefined> {
  if (browser.__LIVE_SMITH_BRIDGE__?.hostMode === 'native') return nativeRequest('read').then(reply => { if (reply.status === 'unsupported') return undefined; if (reply.status !== 'ok' || typeof reply.text !== 'string') throw failed(); return isScoreClipboard(reply.text) ? reply.text : undefined; });
  try { return navigator.clipboard.readText().then(text => isScoreClipboard(text) ? text : undefined, () => { throw failed(); }); } catch { return Promise.reject(failed()); }
}
