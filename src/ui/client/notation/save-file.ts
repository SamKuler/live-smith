import { scoreMediaTypes, type ScoreFile } from '../../../score/export-contracts.js';

type SaveResult = 'saved' | 'cancelled' | 'downloaded';
interface SaveReply { id: string; status: 'saved' | 'cancelled' | 'error' }
const browser = window as typeof window & {
  webkit?: { messageHandlers?: { scoreFile?: { postMessage(value: unknown): void } } };
  LiveSmithScoreFiles?: { receive(value: SaveReply): void };
};
const waiters = new Map<string, { resolve(result: SaveResult): void; reject(error: Error): void }>();
let serial = 0;
const identity = Math.random().toString(36).slice(2);
const objectUrls = new Set<string>();
window.addEventListener('pagehide', () => {
  for (const url of objectUrls) URL.revokeObjectURL(url); objectUrls.clear();
  for (const entry of waiters.values()) entry.reject(new Error('The window closed before the save result could be confirmed.')); waiters.clear();
});

/** Only trusted top-level documents call the native save bridge. */
export async function saveScoreFile(file: ScoreFile): Promise<SaveResult> {
  if (file.bytes.byteLength > 32 * 1024 * 1024) throw new Error('The score file is too large to save. Shorten the MIDI clip and try again.');
  const native = browser.webkit?.messageHandlers?.scoreFile;
  if (native && window === window.top) {
    browser.LiveSmithScoreFiles ??= { receive(value) {
      const entry = waiters.get(value?.id); if (!entry) return;
      if (value.status === 'saved' || value.status === 'cancelled') { waiters.delete(value.id); entry.resolve(value.status); }
      else if (value.status === 'error') { waiters.delete(value.id); entry.reject(new Error('The score could not be saved. Try again.')); }
    } };
    const id = `${identity}-${++serial}`;
    let binary = '';
    for (let index = 0; index < file.bytes.length; index += 8192) binary += String.fromCharCode(...file.bytes.subarray(index, index + 8192));
    return new Promise<SaveResult>((resolve, reject) => {
      waiters.set(id, { resolve, reject });
      try { native.postMessage({ id, name: file.name, format: file.format, base64: btoa(binary) }); }
      catch { waiters.delete(id); reject(new Error('The score could not be saved. Try again.')); }
    });
  }
  const blob = new Blob([new Uint8Array(file.bytes)], { type: scoreMediaTypes[file.format] });
  const url = URL.createObjectURL(blob); objectUrls.add(url);
  const link = document.createElement('a'); link.href = url; link.download = file.name; link.hidden = true;
  document.body.append(link); link.click(); link.remove();
  window.setTimeout(() => { URL.revokeObjectURL(url); objectUrls.delete(url); }, 60_000);
  return 'downloaded';
}
