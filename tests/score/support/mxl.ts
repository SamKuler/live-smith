import { Buffer } from 'node:buffer';
import { zipSync, strToU8 } from 'fflate/browser';
import { annotatedScore } from './musicxml.js';

export const scoreXml = annotatedScore.replace('<text>été</text>', '<text>春のété ♯ 🎵</text>');
export const container = (path = 'scores/main.musicxml') => `<?xml version="1.0"?><container><rootfiles><rootfile full-path="${path}" media-type="application/vnd.recordare.musicxml+xml"/></rootfiles></container>`;
export const archive = (files: Record<string, string | Uint8Array>, level: 0 | 6 = 6) => zipSync(Object.fromEntries(Object.entries(files).map(([name, value]) => [name, typeof value === 'string' ? strToU8(value) : value])), { level });
export const mxl = (manifest = container(), extra: Record<string, string | Uint8Array> = {}, level: 0 | 6 = 6) => archive({ 'META-INF/container.xml': manifest, 'scores/main.musicxml': scoreXml, ...extra }, level);

// Fixture mutations target ZIP metadata; production parsing remains library-owned.
export function changeZipHeaders(bytes: Uint8Array, name: string, change: (view: DataView, offset: number, central: boolean) => void): Uint8Array {
  const result = new Uint8Array(bytes);
  const view = new DataView(result.buffer);
  for (let offset = 0; offset <= result.length - 30; offset++) {
    const signature = view.getUint32(offset, true);
    const central = signature === 0x02014b50;
    if (signature !== 0x04034b50 && !central) continue;
    const headerLength = central ? 46 : 30;
    const length = view.getUint16(offset + (central ? 28 : 26), true);
    if (Buffer.from(result.subarray(offset + headerLength, offset + headerLength + length)).toString('utf8') === name) change(view, offset, central);
  }
  return result;
}
