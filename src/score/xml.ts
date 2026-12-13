import { restoreSymbolIdentity, symbolSerialization, symbolIdentityLeaf, isScoreSymbolElement } from './symbol-identity.js';
import { DOMImplementation, DOMParser, XMLSerializer, type Attr, type Document, type Element, type Node } from '@xmldom/xmldom';
import { ScoreError } from './types.js';

export const MAX_SCORE_XML_ELEMENTS = 1_000_000;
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
/** Read the simple content of a MusicXML field without absorbing nested extension payload. */
export function childText(parent: Node, name: string): string | undefined {
  const element = child(parent, name);
  return element ? directText(element) : undefined;
}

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

/** Text edits retain comments, processing instructions and foreign payload in the same leaf. */
export function replaceText(element: Element, value: string): void {
  const text: Node[] = [];
  for (let node = element.firstChild; node; node = node.nextSibling)
    if (node.nodeType === 3 || node.nodeType === 4)
      text.push(node);
  if (text.map(node => node.nodeValue ?? '').join('') === value)
    return;
  if (text.length) {
    if (text[0]!.nodeType === 4)
      element.replaceChild(value.includes(']]>') ? element.ownerDocument!.createTextNode(value) : element.ownerDocument!.createCDATASection(value), text[0]!);
    else text[0]!.nodeValue = value;
    for (const node of text.slice(1))
      element.removeChild(node);
  }
  else
    element.insertBefore(element.ownerDocument!.createTextNode(value), element.firstChild);
}
export function orderedChild(parent: Element, name: string, order: readonly string[]): Element {
  const existing = child(parent, name);
  if (existing)
    return existing;
  const before = childElements(parent).find(value => value.namespaceURI === parent.namespaceURI && order.indexOf(value.localName!) > order.indexOf(name));
  const added = appendElement(parent, name);
  if (before)
    parent.insertBefore(added, before);
  return added;
}
export function directText(element: Element): string {
  let value = '';
  for (let node = element.firstChild; node; node = node.nextSibling)
    if (node.nodeType === 3 || node.nodeType === 4) value += node.nodeValue ?? '';
  return value;
}

const idReferences = new Set(['part', 'instrument', 'midi-device', 'midi-instrument', 'play', 'instrument-change', 'instrument-link']);
export function definesStandardXmlId(element: Element): boolean { return !element.namespaceURI && !idReferences.has(element.localName!); }
export function definesXmlId(element: Element): boolean {
  return !!element.namespaceURI || definesStandardXmlId(element);
}
export const XMLNS_NAMESPACE = 'http://www.w3.org/2000/xmlns/';
export const XML_NAMESPACE = 'http://www.w3.org/XML/1998/namespace';

/** Extension values can contain qualified names bound on the original ancestors. */
export function copyWithInheritedNamespaces(source: Element, parent: Element): Element {
  const copy = parent.ownerDocument!.importNode(source,true) as Element;
  const declarations = new Set<string>();
  for (let ancestor: Element | null = source.parentElement; ancestor; ancestor = ancestor.parentElement) {
    for (const attribute of Array.from(ancestor.attributes)) {
      if (attribute.namespaceURI !== XMLNS_NAMESPACE || declarations.has(attribute.name)) continue;
      declarations.add(attribute.name);
      const prefix = attribute.prefix ? attribute.localName : null;
      if (!copy.hasAttribute(attribute.name) && parent.lookupNamespaceURI(prefix) !== attribute.value)
        copy.setAttributeNS(XMLNS_NAMESPACE,attribute.name,attribute.value);
    }
  }
  return copy;
}

export function clearXmlIdentity(element: Element): void {
  if (definesXmlId(element)) element.removeAttribute('id');
  element.removeAttributeNS(XML_NAMESPACE, 'id');
}

export function xmlAddressOwners(elements: Iterable<Element>) {
  const owners = new Map<string, Element | null>();
  for (const element of elements) {
    for (const id of [definesXmlId(element) && element.getAttribute('id'), element.getAttributeNS(XML_NAMESPACE, 'id')]) {
      if (id) owners.set(id, owners.has(id) && owners.get(id) !== element ? null : element);
    }
  }
  return owners;
}

export function localReferenceId(attribute: Attr): string | undefined {
  if (attribute.name === 'startid' || attribute.name === 'endid') return attribute.value;
  if (attribute.localName !== 'href' || !attribute.value.startsWith('#')) return;
  try { return decodeURIComponent(attribute.value.slice(1)); }
  catch { return; }
}

export interface XmlReferenceToken { id: string; start: number; end: number }

/** Address spans exclude fragment markers so list edits preserve authored separators and token forms. */
export function xmlReferenceTokens(node: Element, attribute: Attr): XmlReferenceToken[] {
  const value = attribute.value, local = localReferenceId(attribute);
  if (local) return [{ id: local, start: attribute.localName === 'href' ? 1 : 0, end: value.length }];
  if (attribute.localName === 'href') return [];
  const knownId = attribute.name === 'id' && !definesXmlId(node);
  const player = !node.namespaceURI && attribute.name === 'player' && ['assess', 'wait', 'other-listen'].includes(node.localName!);
  const vendor = (node.namespaceURI || attribute.namespaceURI) && /(?:ref|refs|href)$/iu.test(attribute.localName!);
  if (!knownId && !player && !vendor) return [];
  const tokens: XmlReferenceToken[] = [];
  for (const match of value.matchAll(/\S+/gu)) {
    const raw = match[0], fragment = raw.startsWith('#'), id = fragment ? raw.slice(1) : raw;
    if (id) tokens.push({ id, start: match.index + Number(fragment), end: match.index + raw.length });
  }
  return tokens;
}

export const ANNOTATION_ELEMENTS = new Set(['direction', 'words', 'rehearsal', 'dynamics', 'metronome', 'harmony', 'figured-bass', 'lyric', 'slur', 'wedge']);

export function isDeclarationElement(node: Element): boolean {
  if (node.namespaceURI || !['key','clef','time'].includes(node.localName!) && !(node.localName==='for-part' && child(node,'part-clef'))) return false;
  const attributes = node.parentNode, measure = attributes?.parentNode, part = measure?.parentNode;
  return attributes?.localName === 'attributes' && !attributes.namespaceURI && measure?.localName === 'measure' && !measure.namespaceURI &&
    part?.localName === 'part' && !part.namespaceURI && part.parentNode === node.ownerDocument?.documentElement;
}

export const SCORE_PROJECT_FIELD = 'Live Smith score project v3';
export const SCORE_PERFORMANCE_FIELD = 'Live Smith score performance v2';
export const SCORE_NOTATION_FIELD = 'Live Smith score notation v1';
export function scoreProjectFields(root: Element, names:readonly string[]=[SCORE_PROJECT_FIELD]) {
  const identification=child(root,'identification'), miscellaneous=identification&&child(identification,'miscellaneous');
  return miscellaneous ? childElements(miscellaneous,'miscellaneous-field').filter(field=>names.includes(field.getAttribute('name')??'')) : [];
}

export function appendPartMetadata(part: Element, name: string, text: string): void {
  let identification = child(part, 'identification');
  if (!identification) {
    identification = appendElement(part, 'identification');
    part.insertBefore(identification, part.firstChild);
  }
  const field = appendElement(ensureElement(identification, 'miscellaneous'), 'miscellaneous-field', text);
  field.setAttribute('name', name);
}

/** Normalize field-only containers without removing authored metadata or foreign payload. */
export function pruneEmptyScoreMetadata(root: Element): void {
  const identification = child(root, 'identification');
  if (!identification) return;
  const empty = (node: Element) => !node.attributes.length && Array.from(node.childNodes).every(child => child.nodeType === 3 && !child.nodeValue?.trim());
  const miscellaneous = child(identification, 'miscellaneous');
  if (miscellaneous && empty(miscellaneous)) identification.removeChild(miscellaneous);
  if (empty(identification)) root.removeChild(identification);
}

export function parseMusicXml(source: string, preserveMarkerIds?: true | 'project-body'): Document {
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
  root.setAttribute('version', '4.0');
  const doctype = document.doctype;
  const standardDoctype = doctype && (
    /^["']?-\/\/Recordare\/\/DTD MusicXML [0-9.]+ Partwise\/\/EN["']?$/u.test(doctype.publicId) ||
    /^["']?https?:\/\/(?:www\.)?(?:musicxml\.org|musicxml\.com|recordare\.com)\/(?:[^"']*\/)?partwise\.dtd["']?$/u.test(doctype.systemId)
  );
  if (doctype && doctype.name === 'score-partwise' && standardDoctype) {
    document.replaceChild(new DOMImplementation().createDocumentType('score-partwise', '"-//Recordare//DTD MusicXML 4.0 Partwise//EN"', '"http://www.musicxml.org/dtds/partwise.dtd"', doctype.internalSubset), doctype);
  }
  const ids = new Set<string>(), uses = new Map<string, number>(); const notes: Element[] = [], annotations: Element[] = [], symbols: Element[] = [], tuplets: Element[] = [], declarations: Element[] = [];
  const pending: Array<{ node: Element; depth: number }> = [{ node: root, depth: 0 }];
  let count = 0;
  while (pending.length) {
    const { node, depth } = pending.pop()!;
    if (++count > MAX_SCORE_XML_ELEMENTS || depth > 128) throw new ScoreError('invalid-musicxml', 'MusicXML exceeds the document structure limit.');
    const identityLeaf = symbolIdentityLeaf(node);
    if (identityLeaf) restoreSymbolIdentity(node);
    const id = node.getAttribute('id');
    if (id) {
      ids.add(id); if (definesXmlId(node)) uses.set(id, (uses.get(id) ?? 0) + 1);
    }
    const xmlId = node.getAttributeNodeNS(XML_NAMESPACE, 'id');
    if (xmlId) {
      // xmldom normalizes literal attribute whitespace. XML IDs also collapse and trim spaces.
      const address = xmlId.value.replace(/ +/gu, ' ').replace(/^ | $/gu, '');
      if (address !== xmlId.value) node.setAttributeNS(XML_NAMESPACE, xmlId.name, address);
      if (address) ids.add(address);
    }
    if (ANNOTATION_ELEMENTS.has(node.localName!) && node.namespaceURI === root.namespaceURI) annotations.push(node);
    else if (isScoreSymbolElement(node)) symbols.push(node);
    if (isDeclarationElement(node)) declarations.push(node);
    if (node.localName === 'tuplet' && node.namespaceURI === root.namespaceURI && node.getAttribute('type') === 'start') tuplets.push(node);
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
  serial = 1;
  for (const element of annotations) if (!element.getAttribute('id')) {
    while (ids.has(`ls-annotation-${serial}`)) serial++;
    const id = `ls-annotation-${serial++}`; ids.add(id); element.setAttribute('id', id);
  }
  serial = 1;
  const assignMarkerIds = preserveMarkerIds !== true && (preserveMarkerIds !== 'project-body' || !scoreProjectFields(root,[SCORE_PROJECT_FIELD,SCORE_PERFORMANCE_FIELD,SCORE_NOTATION_FIELD]).length);
  if (assignMarkerIds) for (const node of symbols) if (!node.hasAttribute('id')) {
    while (ids.has(`ls-symbol-${serial}`)) serial++;
    const id=`ls-symbol-${serial++}`; ids.add(id); node.setAttribute('id',id);
  }
  serial=1;
  if (assignMarkerIds) for (const node of declarations) {
    const existing = node.getAttribute('id');
    if (existing) {
      if (uses.get(existing) !== 1) throw new ScoreError('invalid-musicxml','MusicXML declaration IDs must be unique.');
      continue;
    }
    while (ids.has(`ls-declaration-${serial}`)) serial++;
    const id = `ls-declaration-${serial++}`; ids.add(id); node.setAttribute('id',id);
  }
  serial = 1;
  if (assignMarkerIds) for (const mark of tuplets) if (!mark.getAttribute('id')) {
    while (ids.has(`ls-tuplet-${serial}`)) serial++;
    const id = `ls-tuplet-${serial++}`; ids.add(id); mark.setAttribute('id',id);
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
  const symbols = symbolSerialization();
  try {
    return '<?xml version="1.0" encoding="UTF-8"?>' + new XMLSerializer().serializeToString(document, { requireWellFormed: true, nodeFilter: symbols.visit });
  } catch {
    throw new ScoreError('invalid-musicxml', 'MusicXML contains characters or markup that cannot be saved.');
  } finally { symbols.restore(); }
}
