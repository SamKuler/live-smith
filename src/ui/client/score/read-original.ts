import { isScoreFileFormat, type ScoreFile } from '../../../score/export-contracts.js';

export async function readOriginalScoreFile(url: string, signal: AbortSignal): Promise<ScoreFile> {
  const fail = () => new Error(window.LiveSmithI18n?.t('The original score file is unavailable.') ?? 'The original score file is unavailable.');
  const response = await window.fetch(url, { signal });
  if (!response.ok) throw fail();
  const encodedName = response.headers.get('X-Score-Filename'), format = response.headers.get('X-Score-Format');
  if (!encodedName || !isScoreFileFormat(format)) throw fail();
  let name: string;
  try { name = decodeURIComponent(encodedName); } catch { throw fail(); }
  return { name, format, bytes: new Uint8Array(await response.arrayBuffer()) };
}
