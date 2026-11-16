import { formatUiMessage } from '../../../i18n/ui-message.js';
import { isWireRecord, isWireUiMessage } from '../wire-contracts/primitives.js';
import { isScoreFileFormat, type ScoreFile } from '../../../score/export-contracts.js';

export async function readOriginalScoreFile(url: string, signal: AbortSignal, fallback = 'The original score file is unavailable.'): Promise<ScoreFile> {
  const fail = () => new Error(window.LiveSmithI18n?.t(fallback) ?? fallback);
  const response = await window.fetch(url, { signal });
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => undefined);
    if (isWireRecord(body) && isWireUiMessage(body.error)) throw new Error(window.LiveSmithI18n?.format(body.error) ?? formatUiMessage(body.error));
    throw fail();
  }
  const encodedName = response.headers.get('X-Score-Filename'), format = response.headers.get('X-Score-Format');
  if (!encodedName || !isScoreFileFormat(format)) throw fail();
  let name: string;
  try { name = decodeURIComponent(encodedName); } catch { throw fail(); }
  return { name, format, bytes: new Uint8Array(await response.arrayBuffer()) };
}
