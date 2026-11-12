import { DOMParser, XMLSerializer, type Document, type Element, type Node } from '@xmldom/xmldom';
import { ScoreError } from './types.js';

export const MAX_SCORE_XML_CHARACTERS = 32 * 1024 * 1024;

export function childElements(parent: Node, name?: string): Element[] {
  const result: Element[] = [];
  for (let node = parent.firstChild; node; node = node.nextSibling) {
    if (node.nodeType !== 1) continue;
    const element = node as Element;
    if (name === undefined || element.localName === name && element.namespaceURI === parent.namespaceURI) result.push(element);
  }
  return result;
}
export const child = (parent: Node, name: string): Element | undefined => childElements(parent, name)[0];
export const childText = (parent: Node, name: string): string | undefined => child(parent, name)?.textContent ?? undefined;

export function appendElement(parent: Element, name: string, text?: string): Element {
  const element = parent.ownerDocument!.createElementNS(parent.namespaceURI, parent.prefix ? `${parent.prefix}:${name}` : name);
  if (text !== undefined) element.textContent = text;
  parent.appendChild(element); return element;
}
export function ensureElement(parent: Element, name: string): Element {
  return child(parent, name) ?? appendElement(parent, name);
}
export function setChildText(parent: Element, name: string, value: string): void {
  ensureElement(parent, name).textContent = value;
}

export function parseMusicXml(source: string): Document {
  if (typeof source !== 'string' || !source.trim() || source.length > MAX_SCORE_XML_CHARACTERS) {
    throw new ScoreError('invalid-musicxml', 'MusicXML is empty or exceeds the document size limit.');
  }
  let document: Document;
  try {
    document = new DOMParser({ onError: (_level, message) => { throw new Error(message); } }).parseFromString(source, 'application/xml');
  } catch { throw new ScoreError('invalid-musicxml', 'MusicXML could not be parsed. Check that the XML is valid.'); }
  const root = document.documentElement;
  if (!root || root.localName !== 'score-partwise' || root.namespaceURI) {
    throw new ScoreError('unsupported-musicxml', 'Open a partwise MusicXML score.');
  }
  const ids = new Set<string>(), uses = new Map<string, number>(); const notes: Element[] = [];
  const pending: Array<{ node: Element; depth: number }> = [{ node: root, depth: 0 }];
  let count = 0;
  while (pending.length) {
    const { node, depth } = pending.pop()!;
    if (++count > 1_000_000 || depth > 128) throw new ScoreError('invalid-musicxml', 'MusicXML exceeds the document structure limit.');
    const id = node.getAttribute('id');
    if (id) {
      ids.add(id); uses.set(id, (uses.get(id) ?? 0) + 1);
    }
    if (node.localName === 'note' && node.namespaceURI === root.namespaceURI) notes.push(node);
    const children = childElements(node);
    for (let index = children.length - 1; index >= 0; index--) pending.push({ node: children[index]!, depth: depth + 1 });
  }
  let serial = 1;
  for (const note of notes) {
    const existing = note.getAttribute('id');
    if (existing) {
      if (uses.get(existing) !== 1) throw new ScoreError('invalid-musicxml', 'MusicXML note IDs must be unique.');
      continue;
    }
    while (ids.has(`ls-note-${serial}`)) serial++;
    const id = `ls-note-${serial++}`; ids.add(id); note.setAttribute('id', id);
  }
  return document;
}

/** Keep the complete document; changing note data does not regenerate its annotations. */
export function serializeMusicXml(document: Document): string {
  for (let node = document.firstChild; node;) {
    const next = node.nextSibling;
    if (node.nodeType === 7 && node.nodeName === 'xml') document.removeChild(node);
    node = next;
  }
  try {
    return '<?xml version="1.0" encoding="UTF-8"?>' + new XMLSerializer().serializeToString(document, { requireWellFormed: true });
  } catch {
    throw new ScoreError('invalid-musicxml', 'MusicXML contains characters or markup that cannot be saved.');
  }
}
