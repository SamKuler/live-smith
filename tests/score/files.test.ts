import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import test from 'node:test';
import { DOMParser } from '@xmldom/xmldom';
import { zipSync, strToU8 } from 'fflate/browser';
import { importScoreFile, MAX_SCORE_FILE_BYTES } from '../../src/score/files.js';
import { inspectScoreDocument } from '../../src/score/document.js';
import { ScoreError } from '../../src/score/types.js';
import { annotatedScore } from './support/musicxml.js';

const scoreXml = annotatedScore.replace('<text>été</text>', '<text>春のété ♯ 🎵</text>');
const container = (path = 'scores/main.musicxml') => `<?xml version="1.0"?><container><rootfiles><rootfile full-path="${path}" media-type="application/vnd.recordare.musicxml+xml"/></rootfiles></container>`;
const archive = (files: Record<string, string | Uint8Array>) => zipSync(Object.fromEntries(Object.entries(files).map(([name, value]) => [name, typeof value === 'string' ? strToU8(value) : value])));
const mxl = (manifest = container(), extra: Record<string, string | Uint8Array> = {}) => archive({ 'META-INF/container.xml': manifest, 'scores/main.musicxml': scoreXml, ...extra });
const invalid = (run: () => unknown, code: ScoreError['code'] = 'invalid-musicxml') => assert.throws(run, (error: unknown) => error instanceof ScoreError && error.code === code);
const parse = (xml: string) => new DOMParser().parseFromString(xml, 'application/xml');

function utf16(xml: string, endian: 'le' | 'be'): Uint8Array {
  const bytes = Buffer.from(xml, 'utf16le');
  if (endian === 'be') bytes.swap16();
  return Buffer.concat([Buffer.from(endian === 'le' ? [0xff, 0xfe] : [0xfe, 0xff]), bytes]);
}

// Test fixture changes target ZIP header metadata; production parsing remains library-owned.
function changeZipHeaders(bytes: Uint8Array, name: string, change: (view: DataView, offset: number, central: boolean) => void): Uint8Array {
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

test('plain UTF-8 import preserves lyrics, pitches, TAB, unknown metadata and original bytes', () => {
  const bytes = strToU8(scoreXml);
  const before = new Uint8Array(bytes);
  const document = importScoreFile(bytes, 'Guitar.MUSICXML');
  const view = inspectScoreDocument(document);
  assert.equal(view.title, 'Theme & variation 🎵');
  assert.equal(view.notes.find(note => note.id === 'melody')!.midiPitch, 64);
  assert.deepEqual(view.notes.find(note => note.id === 'melody')!.tab, { string: 2, fret: 5 });
  const xml = parse(document.xml);
  assert.equal(xml.getElementsByTagName('text')[0]!.textContent, '春のété ♯ 🎵');
  assert.equal(xml.getElementsByTagNameNS('urn:score-fixture', 'keep')[0]!.textContent, 'unchanged');
  assert.equal(xml.getElementsByTagName('staff-tuning').length, 6);
  assert.deepEqual(bytes, before);
  assert.deepEqual(Object.keys(document).sort(), ['format', 'revision', 'version', 'xml']);
});

test('UTF-8 byte-order marks preserve the selected score text', () => {
  const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), strToU8(scoreXml)]);
  assert.equal(parse(importScoreFile(bytes, 'score.xml').xml).getElementsByTagName('text')[0]!.textContent, '春のété ♯ 🎵');
});

for (const endian of ['le', 'be'] as const) {
  test(`BOM-declared UTF-16 ${endian} decodes multilingual lyrics and astral symbols`, () => {
    const document = importScoreFile(utf16(scoreXml.replace('encoding="UTF-8"', 'encoding="UTF-16"'), endian), 'score.xml');
    assert.equal(parse(document.xml).getElementsByTagName('text')[0]!.textContent, '春のété ♯ 🎵');
    assert.equal(inspectScoreDocument(document).notes.length, 5);
  });
}

test('MXL imports the exact declared rootfile while retaining complete notation', () => {
  const document = importScoreFile(mxl(container(), { 'aaa.xml': '<html/>', 'other.musicxml': scoreXml.replace('Theme &amp; variation &#x1F3B5;', 'Wrong score') }), 'score.mxl');
  assert.equal(inspectScoreDocument(document).title, 'Theme & variation 🎵');
  assert.deepEqual(inspectScoreDocument(document).notes.find(note => note.id === 'melody')!.tab, { string: 2, fret: 5 });
  assert.equal(parse(document.xml).getElementsByTagNameNS('urn:score-fixture', 'keep')[0]!.textContent, 'unchanged');
});

test('MXL selects its first rootfile with an optional media type and keeps alternates independent', () => {
  for (const primary of [container(), container().replace(` media-type="application/vnd.recordare.musicxml+xml"`, '')]) {
    const manifest = primary.replace('</rootfiles>', '<rootfile full-path="other.musicxml" media-type="application/vnd.recordare.musicxml+xml"/><rootfile full-path="preview.pdf" media-type="application/pdf"/></rootfiles>');
    const document = importScoreFile(mxl(manifest, { 'other.musicxml': scoreXml.replace('Theme &amp; variation &#x1F3B5;', 'Alternate'), 'preview.pdf': '%PDF-1.4' }), 'score.mxl');
    assert.equal(inspectScoreDocument(document).title, 'Theme & variation 🎵');
    assert.equal(parse(document.xml).getElementsByTagName('text')[0]!.textContent, '春のété ♯ 🎵');
  }
});

test('MXL rejects an unsupported or missing primary rootfile without selecting a later alternate', () => {
  const alternate = '<rootfile full-path="scores/main.musicxml" media-type="application/vnd.recordare.musicxml+xml"/></rootfiles>';
  invalid(() => importScoreFile(mxl(container('preview.pdf').replace('application/vnd.recordare.musicxml+xml', 'application/pdf').replace('</rootfiles>', alternate), { 'preview.pdf': '%PDF-1.4' }), 'score.mxl'), 'unsupported-musicxml');
  invalid(() => importScoreFile(mxl(container('missing.musicxml').replace('</rootfiles>', alternate)), 'score.mxl'));
});

test('MXL applies XML decoding to the selected entry and container metadata', () => {
  const bytes = archive({ 'META-INF/container.xml': utf16(container().replace('version="1.0"', 'version="1.0" encoding="UTF-16"'), 'be'), 'scores/main.musicxml': utf16(scoreXml.replace('encoding="UTF-8"', 'encoding="UTF-16LE"'), 'le') });
  assert.equal(parse(importScoreFile(bytes, 'score.mxl').xml).getElementsByTagName('text')[0]!.textContent, '春のété ♯ 🎵');
});

test('supported extension and actual document content must both describe a score', () => {
  invalid(() => importScoreFile(strToU8(scoreXml), 'score.mid'), 'unsupported-musicxml');
  invalid(() => importScoreFile(strToU8('<html/>'), 'score.xml'), 'unsupported-musicxml');
  invalid(() => importScoreFile(strToU8(scoreXml), 'score.mxl'));
  invalid(() => importScoreFile(mxl(), 'score.xml'));
  invalid(() => importScoreFile(new Uint8Array(), 'score.xml'));
  invalid(() => importScoreFile(new Uint8Array(MAX_SCORE_FILE_BYTES + 1), 'score.xml'));
});

test('MXL rejects broken manifests and missing roots', () => {
  invalid(() => importScoreFile(archive({ 'score.xml': scoreXml }), 'score.mxl'));
  invalid(() => importScoreFile(mxl('<container><rootfiles></container>'), 'score.mxl'));
  invalid(() => importScoreFile(mxl(container('missing.musicxml')), 'score.mxl'));
  invalid(() => importScoreFile(mxl('<container><rootfiles/></container>'), 'score.mxl'));
  invalid(() => importScoreFile(mxl('<container>' + ' '.repeat(256 * 1024) + '</container>'), 'score.mxl'));
});

test('MXL rejects the declared entry count before materializing a malformed directory', () => {
  const bytes = mxl();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const footer = bytes.byteLength - 22;
  view.setUint16(footer + 8, 4_097, true);
  view.setUint16(footer + 10, 4_097, true);
  // This count cannot be materialized from the short directory; its admission
  // failure must take precedence over the library's directory parsing failure.
  assert.throws(() => importScoreFile(bytes, 'score.mxl'), (error: unknown) => error instanceof ScoreError && error.code === 'invalid-musicxml' && /too many entries/.test(error.message));
});

test('MXL rejects oversized selected XML from declared size before inflation', () => {
  const bytes = changeZipHeaders(mxl(), 'scores/main.musicxml', (view, offset, central) => view.setUint32(offset + (central ? 24 : 22), MAX_SCORE_FILE_BYTES + 1, true));
  invalid(() => importScoreFile(bytes, 'score.mxl'));
});

test('MXL rejects unsafe names and duplicate archive root ambiguity', () => {
  for (const path of ['../main.xml', '/main.xml', 'scores/../main.xml', 'scores\\main.xml', 'https://example.org/score.xml']) {
    invalid(() => importScoreFile(mxl(container(path), { [path]: scoreXml }), 'score.mxl'));
  }
  invalid(() => importScoreFile(mxl(container(), { '../unused.xml': '<unused/>' }), 'score.mxl'));
  const first = 'scores/main.musicxml';
  const duplicate = archive({ 'META-INF/container.xml': container(), [first]: scoreXml, 'scores/copy.musicxml': scoreXml });
  const renamed = Buffer.from(duplicate);
  let offset = 0;
  while ((offset = renamed.indexOf('scores/copy.musicxml', offset)) !== -1) {
    renamed.write(first, offset, 'utf8');
    offset += first.length;
  }
  invalid(() => importScoreFile(renamed, 'score.mxl'));
});

test('MXL rejects encrypted entries and unsupported compression', () => {
  const encrypted = changeZipHeaders(mxl(), 'scores/main.musicxml', (view, offset, central) => view.setUint16(offset + (central ? 8 : 6), 1, true));
  const unsupported = changeZipHeaders(mxl(), 'scores/main.musicxml', (view, offset, central) => view.setUint16(offset + (central ? 10 : 8), 99, true));
  invalid(() => importScoreFile(encrypted, 'score.mxl'));
  invalid(() => importScoreFile(unsupported, 'score.mxl'));
  const conflicting = changeZipHeaders(mxl(), 'scores/main.musicxml', (view, offset, central) => { if (!central) view.setUint16(offset + 6, 1, true); });
  invalid(() => importScoreFile(conflicting, 'score.mxl'));
});

test('MXL verifies selected XML length and CRC before producing a score', () => {
  const badCrc = changeZipHeaders(mxl(), 'scores/main.musicxml', (view, offset, central) => view.setUint32(offset + (central ? 16 : 14), 0, true));
  const badSize = changeZipHeaders(mxl(), 'scores/main.musicxml', (view, offset, central) => view.setUint32(offset + (central ? 24 : 22), 1, true));
  invalid(() => importScoreFile(badCrc, 'score.mxl'));
  invalid(() => importScoreFile(badSize, 'score.mxl'));
});

test('XML rejects malformed bytes, mismatched declarations and unsupported encodings', () => {
  invalid(() => importScoreFile(Buffer.concat([Buffer.from('<score-partwise>'), Buffer.from([0xc3, 0x28])]), 'score.xml'));
  invalid(() => importScoreFile(utf16(scoreXml, 'le'), 'score.xml'));
  invalid(() => importScoreFile(utf16(scoreXml.replace('UTF-8', 'UTF-16BE'), 'le'), 'score.xml'));
  invalid(() => importScoreFile(strToU8(scoreXml.replace('UTF-8', 'UTF-16')), 'score.xml'));
  invalid(() => importScoreFile(strToU8(scoreXml.replace('UTF-8', 'ISO-8859-1')), 'score.xml'));
  invalid(() => importScoreFile(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from([0x3c])]), 'score.xml'));
  invalid(() => importScoreFile(Buffer.from([0xff, 0xfe, 0x00, 0xd8]), 'score.xml'));
  invalid(() => importScoreFile(Buffer.from(scoreXml.replace('UTF-8', 'UTF-16'), 'utf16le'), 'score.xml'));
});

test('ordinary MusicXML external DOCTYPE imports through the offline canonical parser', () => {
  const document = importScoreFile(strToU8(annotatedScore), 'score.xml');
  assert.equal(inspectScoreDocument(document).notes.length, 5);
  assert.equal(parse(document.xml).doctype!.systemId, parse(annotatedScore).doctype!.systemId);
});
