import assert from 'node:assert/strict';
import test from 'node:test';
import { Buffer } from 'node:buffer';
import { deflateSync } from 'fflate';
import { deflateRawSync, constants } from 'node:zlib';
import { decodeScoreClipboard, encodeScoreClipboard, SCORE_CLIPBOARD_PREFIX } from '../../src/score/clipboard-codec.js';

const text = (bytes: Uint8Array) => SCORE_CLIPBOARD_PREFIX + Buffer.from(bytes).toString('base64');

test('codec roundtrips Unicode and measures actual UTF-8 bytes', () => {
  const value = { xml: '中文😀\\\n"'.repeat(1000) }, encoded = encodeScoreClipboard(value), decoded = decodeScoreClipboard(encoded.text);
  assert.deepEqual(decoded.value, value);
  assert.equal(decoded.textBytes, Buffer.byteLength(encoded.text));
  assert.equal(decoded.jsonBytes, Buffer.byteLength(JSON.stringify(value)));
});

test('codec accepts stored, fixed and dynamic streams and rejects malformed streams', () => {
  const bytes = Buffer.from(JSON.stringify({ text: 'one two three '.repeat(1000) }));
  for (const options of [{ level: 0 }, { level: 6, strategy: constants.Z_FIXED }, { level: 6 }]) {
    const compressed = deflateRawSync(bytes, options);
    assert.deepEqual(decodeScoreClipboard(text(compressed)).value, JSON.parse(bytes.toString()));
    assert.throws(() => decodeScoreClipboard(text(compressed.subarray(0, -1))));
    assert.throws(() => decodeScoreClipboard(text(Buffer.concat([compressed, Buffer.from([0])]))));
  }
  assert.throws(() => decodeScoreClipboard(SCORE_CLIPBOARD_PREFIX + 'AB=='));
  assert.throws(() => decodeScoreClipboard(SCORE_CLIPBOARD_PREFIX + 'bad!'));
  assert.throws(() => decodeScoreClipboard(text(deflateSync(Uint8Array.from([0xff])))));
});

test('codec stops when decoded output exceeds the score file budget', () => {
  const bytes = Buffer.alloc(32 * 1024 * 1024 + 1, 32);
  assert.throws(() => decodeScoreClipboard(text(deflateSync(bytes))));
});
