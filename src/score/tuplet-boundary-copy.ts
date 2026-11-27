import type { Attr, Element } from '@xmldom/xmldom';
import type { BoundaryCopy } from './rhythm-tuplets.js';
import { checkDiscardedContent, placeCopiedTupletBoundary } from './score-xml-structure.js';
import { ScoreError, type WrittenDuration } from './types.js';
import { appendElement, child, childElements, directText, replaceText, XML_NAMESPACE } from './xml.js';

const displayAttributes = new Set(['bracket', 'show-number', 'show-type', 'line-shape', 'default-x', 'default-y',
  'relative-x', 'relative-y', 'placement']);
const fontAttributes = new Set(['font-family', 'font-size', 'font-style', 'font-weight', 'color']);
const isDisplay = (attr: Attr) => !attr.namespaceURI && displayAttributes.has(attr.name);
const portions = ['tuplet-actual', 'tuplet-normal'] as const;
const fields = ['tuplet-number', 'tuplet-type', 'tuplet-dot'];
function unsupportedDisplay(): never {
  throw new ScoreError('unsupported-musicxml', 'This tuplet contains imported annotations that need an explicit destination before replacing its display.');
}

export function checkDiscardedTupletLayer(layer: Element) {
  if (Array.from(layer.attributes).some(attr => attr.namespaceURI || attr.name !== 'print-object') || directText(layer).trim())
    unsupportedDisplay();
}

/** Only known MusicXML display data can yield to another endpoint's display. */
function checkReplacedDisplay(element: Element) {
  const name = element.localName!, root = name === 'tuplet', portion = name === 'tuplet-actual' || name === 'tuplet-normal';
  for (const attribute of Array.from(element.attributes)) {
    if (attribute.namespaceURI === 'http://www.w3.org/2000/xmlns/') continue;
    if (root && (isDisplay(attribute) || attribute.namespaceURI === XML_NAMESPACE && attribute.localName === 'id' ||
        !attribute.namespaceURI && ['type', 'number', 'id'].includes(attribute.name))) continue;
    if (!root && !portion && !attribute.namespaceURI && fontAttributes.has(attribute.name)) continue;
    unsupportedDisplay();
  }
  for (const node of Array.from(element.childNodes)) {
    if (node.nodeType === 3 || node.nodeType === 4) {
      if (node.nodeValue?.trim() && name !== 'tuplet-number' && name !== 'tuplet-type') unsupportedDisplay();
    } else if (node.nodeType === 1) {
      const nested = node as Element;
      if (nested.namespaceURI !== element.namespaceURI || !(root ? (portions as readonly string[]) : portion ? fields : []).includes(nested.localName!)) unsupportedDisplay();
      checkReplacedDisplay(nested);
    } else unsupportedDisplay();
  }
}

export function discardRetiredTuplet(mark: Element) {
  checkDiscardedContent(mark);
  checkReplacedDisplay(mark);
  mark.parentNode?.removeChild(mark);
}

function updateInheritedDisplay(mark: Element, actual: number, normal: number, unit: WrittenDuration | undefined) {
  for (const kind of portions) for (const display of childElements(mark, kind)) {
    const value = kind === 'tuplet-actual' ? actual : normal;
    for (const count of childElements(display, 'tuplet-number')) {
      if (Number(directText(count)) !== value) replaceText(count, String(value));
    }
    const type = child(display, 'tuplet-type'), dots = childElements(display, 'tuplet-dot');
    if (!type && !dots.length) continue;
    if (!unit) unsupportedDisplay();
    if (type) replaceText(type, unit.value);
    for (const dot of dots.slice(unit.dots)) {
      checkReplacedDisplay(dot);
      display.removeChild(dot);
    }
    for (let i = dots.length; i < unit.dots; i++) appendElement(display, 'tuplet-dot');
  }
}

export function writeCopiedTuplet(pair: BoundaryCopy, copies: Map<Element, Element>) {
  const explicit = pair.endpoints.some(({ source }) => source.parentElement!.hasAttribute('print-object') ||
    Array.from(source.attributes).some(isDisplay) || portions.some(kind => child(source, kind)));
  for (const { source, target, carrier } of pair.endpoints) {
    const copy = copies.get(source)!;
    checkReplacedDisplay(explicit ? target : copy);
    if (explicit) {
      for (const attr of Array.from(target.attributes)) if (isDisplay(attr)) target.removeAttributeNode(attr);
      while (target.firstChild) target.removeChild(target.firstChild);
      for (const attr of Array.from(copy.attributes)) {
        if (!attr.namespaceURI && ['type','number','id'].includes(attr.name) ||
            attr.namespaceURI === XML_NAMESPACE && attr.localName === 'id') continue;
        target.setAttributeNS(attr.namespaceURI, attr.name, attr.value);
      }
      while (copy.firstChild) target.appendChild(copy.firstChild);
      copy.parentNode!.replaceChild(target, copy);
    } else {
      updateInheritedDisplay(target, pair.actual, pair.normal, pair.unit);
      copy.parentNode?.removeChild(copy);
    }
    const id = copy.getAttribute('id'), xmlId = copy.getAttributeNS(XML_NAMESPACE, 'id');
    if (id && !target.hasAttribute('id')) target.setAttribute('id', id);
    if (xmlId && !target.hasAttributeNS(XML_NAMESPACE, 'id')) target.setAttributeNS(XML_NAMESPACE, 'xml:id', xmlId);
    copies.set(source, target);
    placeCopiedTupletBoundary(target, carrier);
  }
}
