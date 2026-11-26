import { Buffer } from 'node:buffer';
import { extname } from 'node:path';
import { TextDecoder } from 'node:util';

import { DOMParser, type Element, type Node } from '@xmldom/xmldom';
import AdmZip from 'adm-zip';

import { importScoreDocument } from './document.js';
import { ScoreError, type ScoreDocument } from './types.js';

import { MAX_SCORE_FILE_BYTES } from './export-contracts.js';
export { MAX_SCORE_FILE_BYTES } from './export-contracts.js';
const MAX_CONTAINER_BYTES = 256 * 1024;
const MAX_ARCHIVE_ENTRIES = 4_096;
const CONTAINER_PATH = 'META-INF/container.xml';
const MUSICXML_MEDIA_TYPE = 'application/vnd.recordare.musicxml+xml';

/** Imports an in-memory MusicXML file through the canonical document validator. */
export function importScoreFile(bytes: Uint8Array, filename: string): ScoreDocument {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_SCORE_FILE_BYTES) {
    throw invalid('The score file is empty or exceeds the 32 MiB size limit.');
  }
  const extension = extname(filename).toLowerCase();
  if (extension !== '.musicxml' && extension !== '.xml' && extension !== '.mxl') {
    throw new ScoreError('unsupported-musicxml', 'Choose a .musicxml, .xml or compressed .mxl score file.');
  }
  return importScoreDocument(decodeXml(extension === '.mxl' ? readMxl(bytes) : bytes));
}

function decodeXml(bytes: Uint8Array): string {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  let source: string;
  try {
    source = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    throw invalid('The XML contains malformed text bytes. Use UTF-8 or BOM-declared UTF-16.');
  }
  const declaration = /^<\?xml\s+([\s\S]*?)\?>/.exec(source)?.[1];
  const declaredEncoding = declaration && /\bencoding\s*=\s*(['"])([^'"]+)\1/.exec(declaration)?.[2]?.toLowerCase();
  if (declaredEncoding && !(declaredEncoding === encoding || encoding === 'utf-8' && declaredEncoding === 'utf8' || encoding !== 'utf-8' && declaredEncoding === 'utf-16')) {
    throw invalid('The XML encoding declaration conflicts with its byte encoding. Use UTF-8 or BOM-declared UTF-16.');
  }
  if (source.includes('\u0000')) throw invalid('The XML contains invalid text bytes or lacks a UTF-16 byte-order mark.');
  return source;
}

function readMxl(bytes: Uint8Array): Uint8Array {
  try {
    const input = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const archive = new AdmZip(input);
    if (archive.getEntryCount() > MAX_ARCHIVE_ENTRIES) throw invalid('The MXL archive contains too many entries.');
    const entries = archive.getEntries();
    const names = new Set<string>();
    for (const entry of entries) {
      const name = validateEntryName(entry.entryName, entry.isDirectory);
      const canonical = (entry.isDirectory ? name.slice(0, -1) : name).normalize('NFC');
      if (names.has(canonical)) throw invalid('The MXL archive contains duplicate or ambiguous entry names.');
      names.add(canonical);
      if (entry.header.encrypted || entry.header.flags & 0x40) throw invalid('Encrypted MXL archives are unsupported.');
      if (entry.header.method !== 0 && entry.header.method !== 8) throw invalid('The MXL archive uses an unsupported compression method.');
      entry.header.loadLocalHeaderFromBinary(input);
      const local = entry.header.localHeader;
      if (local.flags !== entry.header.flags || local.method !== entry.header.method || !entry.header.flags_desc && (local.size !== entry.header.size || local.compressedSize !== entry.header.compressedSize || local.crc !== entry.header.crc)) {
        throw invalid('The MXL archive contains conflicting entry metadata.');
      }
    }
    const manifest = entries.find(entry => entry.entryName === CONTAINER_PATH && !entry.isDirectory);
    if (!manifest) throw invalid('The MXL archive is missing META-INF/container.xml.');
    const rootPath = readRootPath(decodeXml(readEntry(manifest, MAX_CONTAINER_BYTES)));
    const root = entries.find(entry => entry.entryName === rootPath && !entry.isDirectory);
    if (!root) throw invalid('The MusicXML rootfile declared by the MXL container is missing.');
    return readEntry(root, MAX_SCORE_FILE_BYTES);
  } catch (error) {
    if (error instanceof ScoreError) throw error;
    throw invalid('The compressed MXL archive is malformed or failed integrity validation.');
  }
}

function readEntry(entry: AdmZip.IZipEntry, limit: number): Uint8Array {
  if (entry.header.size > limit) throw invalid('An MXL XML entry exceeds its uncompressed size limit.');
  const bytes = entry.getData();
  if (bytes.byteLength > limit || bytes.byteLength !== entry.header.size) {
    throw invalid('An MXL XML entry has an invalid uncompressed size.');
  }
  return bytes;
}

function readRootPath(source: string): string {
  let document;
  try {
    document = new DOMParser({ onError: () => { throw invalid('The MXL container XML is malformed.'); } }).parseFromString(source, 'application/xml');
  } catch {
    throw invalid('The MXL container XML is malformed.');
  }
  const root = document.documentElement;
  if (!root || root.localName !== 'container') throw invalid('The MXL container must declare a container document.');
  const rootfiles = elements(root).filter(node => node.localName === 'rootfiles' && node.namespaceURI === root.namespaceURI);
  if (rootfiles.length !== 1) throw invalid('The MXL container must declare one rootfiles list.');
  const primary = elements(rootfiles[0]!).find(node => node.localName === 'rootfile' && node.namespaceURI === root.namespaceURI);
  if (!primary) throw invalid('The MXL container must declare a primary MusicXML rootfile.');
  if (primary.hasAttribute('media-type') && primary.getAttribute('media-type') !== MUSICXML_MEDIA_TYPE) {
    throw new ScoreError('unsupported-musicxml', 'The first MXL rootfile must contain a MusicXML score.');
  }
  return validateEntryName(primary.getAttribute('full-path') ?? '', false);
}

function elements(node: Node): Element[] {
  return Array.from(node.childNodes).filter((child): child is Element => child.nodeType === 1);
}

function validateEntryName(name: string, directory: boolean): string {
  const path = directory && name.endsWith('/') ? name.slice(0, -1) : name;
  if (!path || /[\\:\u0000-\u001f\u007f]/.test(path) || path.split('/').some(segment => !segment || segment === '.' || segment === '..')) {
    throw invalid('The MXL archive contains an unsafe or ambiguous entry path.');
  }
  return name;
}

function invalid(message: string): ScoreError { return new ScoreError('invalid-musicxml', message); }
