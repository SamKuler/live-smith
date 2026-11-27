import type { Attr, Element, Node } from '@xmldom/xmldom';
import { Validator, type Schema } from '@cfworker/json-schema';
import { ScoreError, type ScoreDocumentInfo, type ScoreDocumentInfoChanges } from './types.js';
import { appendElement, child, childElements, directText, orderedChild, replaceText, XML_NAMESPACE, xmlAddressOwners } from './xml.js';

const titleOrder = ['work', 'movement-number', 'movement-title', 'identification', 'defaults', 'credit', 'part-list', 'part'];
const identificationOrder = ['creator', 'rights', 'encoding', 'source', 'relation', 'miscellaneous'];
const text: Schema = { type: 'string' };
const names: Schema = { type: 'array', items: text };
const authorFields = [['composers', 'composer'], ['lyricists', 'lyricist']] as const;
const properties = { subtitle: text, composers: names, lyricists: names, copyright: text };
const projectInfoValidator = new Validator({ type: 'object', additionalProperties: false, properties });
export const SCORE_DOCUMENT_INFO_CHANGES_SCHEMA: Schema = {
  type: 'object', minProperties: 1, additionalProperties: false, properties: { title: text, ...properties },
};

function isTextNode(nodeType: number) { return nodeType === 3 || nodeType === 4; }

function isLanguage(attribute: Attr) {
  return attribute.namespaceURI === XML_NAMESPACE && attribute.localName === 'lang';
}

function effectiveXmlLanguage(element: Element): string {
  for (let node: Node | null = element; node?.nodeType === 1; node = node.parentNode) {
    const declaration = (node as Element).getAttributeNodeNS(XML_NAMESPACE, 'lang');
    if (declaration) return declaration.value;
  }
  return '';
}

function simpleCreditWords(credit: Element, kind: string): Element | undefined {
  const rights = kind === 'rights';
  if (Number(credit.getAttribute('page') ?? '1') !== 1 ||
      Array.from(credit.attributes).some(attribute => attribute.name !== 'page' && !(rights && isLanguage(attribute)))) return undefined;
  const [type, words, ...other] = childElements(credit);
  if (type?.localName !== 'credit-type' || type.namespaceURI || type.attributes.length ||
      words?.localName !== 'credit-words' || words.namespaceURI || other.length || directText(type) !== kind ||
      Array.from(words.attributes).some(attribute => attribute.namespaceURI && !(rights && isLanguage(attribute))) ||
      xmlAddressOwners([words]).size || (rights && effectiveXmlLanguage(words))) return undefined;
  return Array.from(credit.childNodes).every(node => node === type || node === words || node.nodeType === 3 && !node.nodeValue?.trim())
    && Array.from(type.childNodes).every(node => isTextNode(node.nodeType))
    && Array.from(words.childNodes).every(node => isTextNode(node.nodeType)) ? words : undefined;
}

function creditWords(root: Element, kind: string) {
  return childElements(root, 'credit').flatMap(credit => simpleCreditWords(credit, kind) ?? []);
}

function nativeTitle(root: Element) {
  const work = child(root, 'work');
  return (work && child(work, 'work-title')) ?? child(root, 'movement-title');
}

function values(elements: readonly Element[]) {
  return elements.map(directText).filter(value => value.trim());
}

export function scoreTitle(root: Element): string {
  const title = nativeTitle(root);
  return title ? directText(title) : values(creditWords(root, 'title'))[0] ?? '';
}

function creators(root: Element, kind: string) {
  const identification = child(root, 'identification');
  return identification ? childElements(identification, 'creator').filter(creator =>
    creator.getAttribute('type') === kind && creator.attributes.length === 1 && !childElements(creator).length) : [];
}

function isGenericRights(rights: Element) {
  return !childElements(rights).length && Array.from(rights.attributes).every(isLanguage) && !effectiveXmlLanguage(rights);
}

function readCopyright(root: Element) {
  const identification = child(root, 'identification');
  const declarations = identification ? childElements(identification, 'rights').filter(isGenericRights) : [];
  const print = creditWords(root, 'rights'), declared = values(declarations);
  return { declarations, print, notices: declared.length ? declared : values(print) };
}

export function readScoreDocumentInfo(root: Element): ScoreDocumentInfo & { title: string } {
  const authors = (kind: string) => {
    const declared = values(creators(root, kind));
    return declared.length ? declared : values(creditWords(root, kind));
  };
  const composers = authors('composer'), lyricists = authors('lyricist');
  const subtitle = values(creditWords(root, 'subtitle')).join('\n');
  const copyright = readCopyright(root).notices.join('\n');
  return { title: scoreTitle(root), ...(subtitle ? { subtitle } : {}), ...(composers.length ? { composers } : {}),
    ...(lyricists.length ? { lyricists } : {}), ...(copyright ? { copyright } : {}) };
}

function checkedText(value: string): string {
  if (/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u.test(value))
    throw new ScoreError('invalid-edit', 'Use text that MusicXML can save for score information.');
  return value.trim() ? value.replace(/\r\n?/gu, '\n') : '';
}

export function normalizeScoreDocumentInfoChanges(changes: ScoreDocumentInfoChanges): ScoreDocumentInfoChanges {
  return {
    ...(changes.title !== undefined ? { title: checkedText(changes.title) } : {}),
    ...(changes.subtitle !== undefined ? { subtitle: checkedText(changes.subtitle) } : {}),
    ...(changes.composers !== undefined ? { composers: changes.composers.map(checkedText).filter(Boolean) } : {}),
    ...(changes.lyricists !== undefined ? { lyricists: changes.lyricists.map(checkedText).filter(Boolean) } : {}),
    ...(changes.copyright !== undefined ? { copyright: checkedText(changes.copyright) } : {}),
  };
}

export function scoreDocumentInfoFields(info: ScoreDocumentInfo): ScoreDocumentInfo | undefined {
  const { subtitle, composers, lyricists, copyright } = info;
  return subtitle || composers?.length || lyricists?.length || copyright ? {
    ...(subtitle ? { subtitle } : {}), ...(composers?.length ? { composers } : {}),
    ...(lyricists?.length ? { lyricists } : {}), ...(copyright ? { copyright } : {}),
  } : undefined;
}

export function snapshotProjectDocumentInfo(value: unknown): ScoreDocumentInfo | undefined {
  if (value === undefined) return undefined;
  if (!projectInfoValidator.validate(value).valid) throw new ScoreError('invalid-edit', 'Choose valid score information.');
  return scoreDocumentInfoFields(normalizeScoreDocumentInfoChanges(value as ScoreDocumentInfo));
}

function newIdentificationField(root: Element, kind: 'creator' | 'rights', role?: string) {
  const identification = orderedChild(root, 'identification', titleOrder);
  const index = identificationOrder.indexOf(kind);
  const before = childElements(identification).find(node => {
    if (node.namespaceURI) return false;
    const next = identificationOrder.indexOf(node.localName!);
    return next > index || kind === 'rights' && next === index && !isGenericRights(node);
  });
  const node = appendElement(identification, kind);
  if (before) identification.insertBefore(node, before);
  if (role) node.setAttribute('type', role);
  if (kind === 'rights' && effectiveXmlLanguage(identification)) node.setAttributeNS(XML_NAMESPACE, 'xml:lang', '');
  return node;
}

function writeValue(node: Element, value: string, semanticAttributes = 0) {
  if (value || node.attributes.length > semanticAttributes || Array.from(node.childNodes).some(child => !isTextNode(child.nodeType))) {
    replaceText(node, value);
  } else node.parentNode!.removeChild(node);
}

function writeCredit(words: Element, value: string) {
  if (value) replaceText(words, value);
  else words.parentNode!.parentNode!.removeChild(words.parentNode!);
}

function addSubtitle(root: Element, subtitle: string) {
  const credit = appendElement(root, 'credit');
  const list = child(root, 'part-list');
  if (list) root.insertBefore(credit, list);
  credit.setAttribute('page', '1');
  appendElement(credit, 'credit-type', 'subtitle');
  appendElement(credit, 'credit-words', subtitle).setAttribute('justify', 'center');
}

/** Preserve the line distribution of existing fields when replacing a sequence. */
function writeTextSlots(nodes: readonly Element[], value: string, write: (node: Element, text: string) => void) {
  const lines = value.split('\n'), lastText = lines.findLastIndex(line => line.trim());
  let start = 0;
  for (const [index, node] of nodes.entries()) {
    if (start > lastText) {
      write(node, '');
      continue;
    }
    // Keep blank lines with authored text so the same field can be reconstructed from nonblank slots.
    let firstText = start;
    while (!lines[firstText]!.trim()) firstText++;
    const limit = start + directText(node).split('\n').length;
    const boundary = Math.max(limit, firstText + 1);
    const end = index === nodes.length - 1 || boundary > lastText ? lines.length : boundary;
    write(node, lines.slice(start, end).join('\n'));
    start = end;
  }
}

/** Synchronize whole and split copies of the editable field while preserving independently authored credits. */
function updateMirrors(print: readonly Element[], previous: string, next: string) {
  if (!previous) return;
  const split: Element[] = [];
  for (const words of print) {
    const current = directText(words);
    if (current === previous) writeCredit(words, next);
    else if (current.trim()) split.push(words);
  }
  if (values(split).join('\n') === previous) writeTextSlots(split, next, writeCredit);
}

/** Update the header in place. No music, layout defaults or part-level identification enters this transaction. */
export function applyNativeScoreDocumentInfo(root: Element, changes: ScoreDocumentInfoChanges): boolean {
  const previous = readScoreDocumentInfo(root);
  let changed = false;
  if (changes.title !== undefined && changes.title !== previous.title) {
    const field = nativeTitle(root);
    // The empty native field retains title ownership alongside independent movement titles and credits.
    if (field) replaceText(field, changes.title);
    else if (changes.title) replaceText(orderedChild(root, 'movement-title', titleOrder), changes.title);
    updateMirrors(creditWords(root, 'title'), previous.title, changes.title);
    changed = true;
  }
  if (changes.subtitle !== undefined && changes.subtitle !== (previous.subtitle ?? '')) {
    const print = creditWords(root, 'subtitle');
    if (!print.length && changes.subtitle) addSubtitle(root, changes.subtitle);
    else writeTextSlots(print, changes.subtitle, writeCredit);
    changed = true;
  }
  for (const [key, kind] of authorFields) {
    const next = changes[key], old = previous[key] ?? [];
    if (!next || next.length === old.length && next.every((name, index) => name === old[index])) continue;
    const declarations = creators(root, kind);
    for (const [index, name] of next.entries()) replaceText(declarations[index] ?? newIdentificationField(root, 'creator', kind), name);
    for (const obsolete of declarations.slice(next.length)) writeValue(obsolete, '', 1);
    updateMirrors(creditWords(root, kind), old.join('\n'), next.join('\n'));
    changed = true;
  }
  if (changes.copyright !== undefined && changes.copyright !== (previous.copyright ?? '')) {
    const { declarations, print, notices } = readCopyright(root);
    const rights = declarations.length || !changes.copyright ? declarations : [newIdentificationField(root, 'rights')];
    writeTextSlots(rights, changes.copyright, (node, value) => writeValue(node, value, node.attributes.length));
    updateMirrors(print, notices.join('\n'), changes.copyright);
    changed = true;
  }
  return changed;
}

/** Write the independent project header before the inherited layout and parts. */
export function writeProjectDocumentInfo(root: Element, title: string, info?: ScoreDocumentInfo) {
  const work = orderedChild(root, 'work', titleOrder);
  appendElement(work, 'work-title', title);
  if (!info) return;
  for (const [key, kind] of authorFields) {
    for (const name of info[key] ?? []) replaceText(newIdentificationField(root, 'creator', kind), name);
  }
  if (info.copyright) replaceText(newIdentificationField(root, 'rights'), info.copyright);
  if (info.subtitle) addSubtitle(root, info.subtitle);
}
