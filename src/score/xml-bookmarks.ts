import type { Element, Node } from '@xmldom/xmldom';
import { xmlAddressOwners, xmlReferenceTokens } from './xml.js';

function referenceMarker(node: Node, namespace: string | null): boolean {
  return node.nodeType === 1 && node.namespaceURI === namespace && (node.localName === 'link' || node.localName === 'bookmark');
}

function markerOwner(marker: Element): Element | undefined {
  for (let node = marker.nextSibling; node; node = node.nextSibling) {
    if (node.nodeType === 1 && !referenceMarker(node, marker.namespaceURI)) return node as Element;
  }
}

function targetWithin(marker: Element, owner: Element): Element | undefined {
  const name = marker.getAttribute('element');
  if (!name) return owner;
  const position = Number(marker.getAttribute('position') ?? 1);
  return owner.getElementsByTagNameNS(marker.namespaceURI, name)[position - 1];
}

/** Resolve the local anchor of a MusicXML bookmark or link. */
export function bookmarkTarget(marker: Element): Element | undefined {
  const owner = markerOwner(marker);
  return owner && targetWithin(marker, owner);
}

/** Capture resolved element identities and their ordered prefix of MusicXML reference markers. */
export function captureReferenceTargets(root: Element) {
  const targets = new Map<Element, Element>();
  const groups = new Map<Element, { prefix: Element[]; marks: Element[] }>();
  for (const marker of Array.from(root.getElementsByTagNameNS(root.namespaceURI, '*'))) {
    if (!referenceMarker(marker, root.namespaceURI)) continue;
    const owner = markerOwner(marker);
    const target = owner && targetWithin(marker, owner);
    if (!owner || !target) continue;
    targets.set(marker, target);
    let group = groups.get(owner);
    if (!group) {
      const prefix:Element[] = [];
      for (let node = owner.previousSibling; node; node = node.previousSibling) {
        if (node.nodeType !== 1) continue;
        if (!referenceMarker(node, root.namespaceURI)) break;
        prefix.push(node as Element);
      }
      group = { prefix:prefix.reverse(), marks: [] };
      groups.set(owner, group);
    }
    group.marks.push(marker);
  }
  return {
    targets,
    /** Keep the original marker prefix with its owner and update shifted ordinal positions. */
    restore() {
      for (const [owner, { prefix, marks }] of groups) {
        if (!root.contains(owner)) continue;
        if (prefix.some(marker=>markerOwner(marker)!==owner)) {
          for (const marker of prefix) if (root.contains(marker)) owner.parentNode!.insertBefore(marker,owner);
        }
        for (const marker of marks) {
          const target = targets.get(marker)!;
          if (targetWithin(marker, owner) === target) continue;
          const name = marker.getAttribute('element')!;
          const ordinal = Array.from(owner.getElementsByTagNameNS(marker.namespaceURI, name)).indexOf(target) + 1;
          if (ordinal > 0) marker.setAttribute('position', String(ordinal));
        }
      }
    },
  };
}

/** Only live, recognized references outside the removed field can prevent its deletion. */
export function checkRemovedXmlReferences(root: Element, fields: Iterable<Element>,
  anchors: ReadonlyMap<Element, Element>, fail: (field: Element) => never) {
  const removed = new Map<Element, Element>();
  for (const field of fields) {
    removed.set(field, field);
    for (const element of Array.from(field.getElementsByTagName('*'))) removed.set(element, field);
  }
  const addresses = new Map<string, Element>();
  for (const [element, field] of removed) {
    for (const id of xmlAddressOwners([element]).keys()) addresses.set(id, field);
  }
  for (const [marker, target] of anchors) {
    if (!removed.has(marker) && removed.has(target)) fail(removed.get(target)!);
  }
  if (!addresses.size) return;
  const surviving = [root, ...Array.from(root.getElementsByTagName('*'))].filter(element => !removed.has(element));
  for (const id of xmlAddressOwners(surviving).keys()) addresses.delete(id);
  for (const element of surviving) for (const attribute of Array.from(element.attributes)) {
    for (const { id } of xmlReferenceTokens(element, attribute)) if (addresses.has(id)) fail(addresses.get(id)!);
  }
}
