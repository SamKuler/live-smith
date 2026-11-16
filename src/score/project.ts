import { Buffer } from 'node:buffer';
import { gzipSync, gunzipSync } from 'node:zlib';
import { MAX_SCORE_FILE_BYTES } from './files.js';
import type { Element } from '@xmldom/xmldom';
import { applyLeafScoreEdits } from './leaf-transaction.js';
import { createStorageId, hasUniqueStorageIds, isSafeStorageId } from '../storage/id.js';
import { isPlainJsonObject } from '../tools/parameters.js';
import { importScoreDocument, inspectScoreDocument, scoreDocumentView } from './document.js';
import { scorePerformanceView } from './performance-groups.js';
import { snapshotScoreDocument } from './snapshot.js';
import { ScoreError, type ScoreDocument, type ScoreDocumentV2, type ScoreDocumentView, type ScoreEdit } from './types.js';
import { appendElement, child, childElements, parseMusicXml, serializeMusicXml } from './xml.js';

export interface ScoreProjectSource {
  id: string;
  originalId?: string;
  document: ScoreDocumentV2;
}
export interface ScoreProjectOccurrence {
  id: string;
  sourceId: string;
}
export interface ScoreProjectV3 {
  format: 'score-project';
  version: 3;
  revision: number;
  title: string;
  sources: ScoreProjectSource[];
  /** Each imported occurrence places the complete source at the beginning of the project. */
  occurrences: ScoreProjectOccurrence[];
}
export type ScoreOwnerDocument = ScoreDocument | ScoreProjectV3;

function invalid(): never { throw new ScoreError('invalid-edit', 'The score project contains an invalid source or occurrence.'); }

export function snapshotScoreOwner(value: unknown): ScoreOwnerDocument {
  if (!isPlainJsonObject(value) || value.version !== 3) return snapshotScoreDocument(value);
  if (value.format !== 'score-project' || typeof value.title !== 'string' || !Number.isSafeInteger(value.revision) || Number(value.revision) < 0 ||
      !Array.isArray(value.sources) || !value.sources.length || !Array.isArray(value.occurrences) || !value.occurrences.length) invalid();
  const sources = value.sources.map((source: unknown) => {
    if (!isPlainJsonObject(source) || !isSafeStorageId(source.id)) invalid();
    const document = snapshotScoreDocument(source.document);
    if (document.version !== 2) invalid();
    if (source.originalId !== undefined && !isSafeStorageId(source.originalId)) invalid();
    return { id: source.id, document, ...(source.originalId ? { originalId: source.originalId } : {}) };
  });
  const ids = new Set(sources.map(source => source.id));
  const occurrences = value.occurrences.map((item: unknown) => {
    if (!isPlainJsonObject(item) || !isSafeStorageId(item.id) || !isSafeStorageId(item.sourceId) || !ids.has(item.sourceId)) invalid();
    return { id: item.id, sourceId: item.sourceId };
  });
  if (!hasUniqueStorageIds(sources) || !hasUniqueStorageIds(occurrences)) invalid();
  return { format: 'score-project', version: 3, revision: Number(value.revision), title: value.title, sources, occurrences };
}

export function appendScoreSource(current: ScoreOwnerDocument, addition: ScoreDocument, originalIds?: { current?: string; addition: string }): ScoreProjectV3 {
  const source = (document: ScoreDocument, role: 'base' | 'added', originalId?: string): ScoreProjectSource => ({
    id: originalIds ? 'source_' + originalIds.addition + '_' + role : createStorageId('source'),
    document: scorePerformanceView(document), ...(originalId ? { originalId } : {})
  });
  const occurrence = (item: ScoreProjectSource): ScoreProjectOccurrence => ({ id: 'occurrence_' + item.id, sourceId: item.id });
  const added = source(addition, 'added', originalIds?.addition);
  if (current.version === 3) return { ...current, sources: [...current.sources, added], occurrences: [...current.occurrences, occurrence(added)] };
  const original = source(current, 'base', originalIds?.current);
  return { format: 'score-project', version: 3, revision: current.revision, title: inspectScoreDocument(current).title,
    sources: [original, added], occurrences: [occurrence(original), occurrence(added)] };
}

export function projectSource(project: ScoreProjectV3, id: string): ScoreProjectSource {
  const source = project.sources.find(item => item.id === id);
  if (!source) invalid();
  return source;
}

export function scoreOwnerView(owner: ScoreOwnerDocument, sourceId?: string): ScoreDocumentView {
  if (owner.version !== 3) return scoreDocumentView(owner);
  if (sourceId !== undefined) return { ...scoreDocumentView(projectSource(owner, sourceId).document), revision: owner.revision };
  const xml = parseMusicXml('<score-partwise><work/><part-list/></score-partwise>');
  const root = xml.documentElement!, list = child(root, 'part-list')!;
  appendElement(child(root, 'work')!, 'work-title', owner.title);
  for (const occurrence of owner.occurrences) {
    const source = projectSource(owner, occurrence.sourceId);
    const input = parseMusicXml(source.document.xml).documentElement!;
    for (const element of [...childElements(child(input, 'part-list')!), ...childElements(input, 'part')]) {
      const copy = xml.importNode(element, true);
      for (const node of [copy, ...Array.from(copy.getElementsByTagName('*'))]) {
        for (const attribute of Array.from(node.attributes)) {
          if (attribute.localName === 'href' && attribute.value.startsWith('#')) attribute.value = '#' + occurrence.id + '-' + attribute.value.slice(1);
          if (attribute.name === 'startid' || attribute.name === 'endid') attribute.value = occurrence.id + '-' + attribute.value;
        }
        const id = node.getAttribute('id');
        if (id) node.setAttribute('id', occurrence.id + '-' + id);
      }
      (element.localName === 'part' ? root : list).appendChild(copy);
    }
  }
  return { format: 'musicxml', version: 1, revision: owner.revision, xml: serializeMusicXml(xml) };
}

const projectField = 'Live Smith score project v3';
const maxUnpackedProjectBytes = 128 * 1024 * 1024;

/** The standard body is readable by notation software. The portable payload contains source documents only. */
export function exportScoreOwnerXml(owner: ScoreOwnerDocument): string {
  if (owner.version !== 3) return owner.xml;
  const document = parseMusicXml(scoreOwnerView(owner).xml), root = document.documentElement!;
  const identification = appendElement(root, 'identification');
  root.insertBefore(identification, child(root, 'part-list')!);
  const portable = { ...owner, sources: owner.sources.map(({ id, document }) => ({ id, document })) };
  const json = Buffer.from(JSON.stringify(portable));
  if (json.length > maxUnpackedProjectBytes) throw new ScoreError('unsupported-musicxml', 'The score project exceeds the portable MusicXML data limit.');
  const data = 'gzip-base64:' + gzipSync(json).toString('base64');
  const field = appendElement(appendElement(identification, 'miscellaneous'), 'miscellaneous-field', data);
  field.setAttribute('name', projectField);
  const xml = serializeMusicXml(document);
  if (Buffer.byteLength(xml) > MAX_SCORE_FILE_BYTES) throw new ScoreError('unsupported-musicxml', 'The portable MusicXML file exceeds the 32 MiB import limit.');
  return xml;
}

export function importPortableScore(leaf: ScoreDocument): ScoreOwnerDocument {
  const root = parseMusicXml(leaf.xml).documentElement!;
  const identification = child(root, 'identification');
  const miscellaneous = identification && child(identification, 'miscellaneous');
  const fields = miscellaneous ? childElements(miscellaneous, 'miscellaneous-field').filter(field => field.getAttribute('name') === projectField) : [];
  if (!fields.length) return leaf;
  const raw = fields[0]!.textContent ?? '';
  for (const field of fields) miscellaneous!.removeChild(field);
  if (!childElements(miscellaneous!).length) identification!.removeChild(miscellaneous!);
  if (!childElements(identification!).length) root.removeChild(identification!);
  const visible = importScoreDocument(serializeMusicXml(root.ownerDocument!));
  if (fields.length !== 1) return visible;
  let project: ScoreProjectV3;
  try {
    const data = raw.startsWith('gzip-base64:') ? gunzipSync(Buffer.from(raw.slice('gzip-base64:'.length), 'base64'), { maxOutputLength: maxUnpackedProjectBytes }).toString('utf8') : raw;
    const admitted = snapshotScoreOwner(JSON.parse(data));
    if (admitted.version !== 3) return visible;
    project = { ...admitted, revision: 0, sources: admitted.sources.map(({ id, document }) => ({ id, document })) };
  } catch { return visible; }
  const body = notationTree(visible.xml);
  const matches = (candidate: ScoreProjectV3) => body.isEqualNode(notationTree(scoreOwnerView(candidate).xml));
  if (matches(project)) return project;
  const actual = new Map(inspectScoreDocument(visible).notes.map(note => [note.id, note]));
  try {
    for (const source of project.sources) {
      const edits = new Map<string, ScoreEdit>();
      for (const occurrence of project.occurrences.filter(item => item.sourceId === source.id)) {
        for (const note of inspectScoreDocument(source.document).notes) {
          const changed = actual.get(occurrence.id + '-' + note.id);
          if (note.pitch && changed?.pitch && JSON.stringify(note.pitch) !== JSON.stringify(changed.pitch)) edits.set(note.id, { type: 'set-pitch', noteId: note.id, pitch: changed.pitch });
        }
      }
      if (edits.size) source.document = scorePerformanceView(applyLeafScoreEdits(source.document, [...edits.values()]).document);
    }
    if (matches(project)) return project;
  } catch { /* Keep the complete visible score if the source cannot express the external edit. */ }
  return visible;
}


/** XML indentation between elements is independent of the words and lyrics they contain. */
function notationTree(xml: string): Element {
  const root = parseMusicXml(xml).documentElement!;
  for (const parent of [root, ...Array.from(root.getElementsByTagName('*'))]) {
    if (!childElements(parent).length) continue;
    for (const node of Array.from(parent.childNodes)) {
      if (node.nodeType === 3 && !node.nodeValue?.trim()) parent.removeChild(node);
    }
  }
  return root;
}
