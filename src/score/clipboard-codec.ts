import { Buffer } from 'node:buffer';
import { TextDecoder } from 'node:util';
import { deflateSync } from 'fflate';
import { Inflate } from 'pako';
import { MAX_SCORE_FILE_BYTES } from './files.js';
import { ScoreError } from './types.js';

export const SCORE_CLIPBOARD_PREFIX = 'LiveSmith-Score-Clipboard/1;deflate-base64\n';
const MAX_TEXT_BYTES = 1024 * 1024;
const invalid = (): never => { throw new ScoreError('invalid-edit', 'The score clipboard fragment is invalid or too large.'); };

/** The caller validates the decoded domain value before using it. */
export function encodeScoreClipboard(value: unknown): { text: string; textBytes: number; jsonBytes: number } {
  let json: string;
  try { json = JSON.stringify(value); } catch { return invalid(); }
  if (typeof json !== 'string') return invalid();
  const bytes = Buffer.from(json, 'utf8');
  if (bytes.byteLength > MAX_SCORE_FILE_BYTES) return invalid();
  const text = SCORE_CLIPBOARD_PREFIX + Buffer.from(deflateSync(bytes)).toString('base64');
  const textBytes = Buffer.byteLength(text, 'utf8');
  if (textBytes > MAX_TEXT_BYTES) return invalid();
  return { text, textBytes, jsonBytes: bytes.byteLength };
}

/** Decode one complete raw stream with bounded output and reject trailing bytes. */
export function decodeScoreClipboard(text: string): { value: unknown; textBytes: number; jsonBytes: number } {
  if (typeof text !== 'string' || !text.startsWith(SCORE_CLIPBOARD_PREFIX)) return invalid();
  const textBytes = Buffer.byteLength(text, 'utf8');
  if (textBytes > MAX_TEXT_BYTES) return invalid();
  const base64 = text.slice(SCORE_CLIPBOARD_PREFIX.length);
  if (!base64 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(base64)) return invalid();
  const packed = Buffer.from(base64, 'base64');
  if (packed.toString('base64') !== base64) return invalid();
  const inflater = new Inflate({ raw: true, chunkSize: 16384 });
  const chunks: Uint8Array[] = [];
  let length = 0, status: number | undefined;
  inflater.onData = chunk => {
    length += chunk.byteLength;
    if (length > MAX_SCORE_FILE_BYTES) invalid();
    chunks.push(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk));
  };
  inflater.onEnd = result => { status = result; };
  try {
    for (let i = 0; i < packed.length; i++) {
      if (status !== undefined || !inflater.push(packed.subarray(i, i + 1), i === packed.length - 1)) return invalid();
    }
    if (status !== 0) return invalid();
    const bytes = Buffer.concat(chunks, length);
    const json = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { value: JSON.parse(json) as unknown, textBytes, jsonBytes: length };
  } catch { return invalid(); }
}
