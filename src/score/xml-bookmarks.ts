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

export function referenceMarkerPrefix(owner: Element, namespace: string | null): Element[] {
  const prefix: Element[] = [];
  for (let node = owner.previousSibling; node; node = node.previousSibling) {
    if (node.nodeType !== 1) continue;
    if (!referenceMarker(node, namespace)) break;
    prefix.push(node as Element);
  }
  return prefix.reverse();
}

/** Capture resolved element identities and their ordered prefix of MusicXML reference markers. */
export function captureReferenceTargets(root: Element, scope?: Element | { subtrees: Iterable<Element> }) {
  const targets = new Map<Element, Element>();
  const groups = new Map<Element, { prefix: Element[]; marks: Element[] }>();
  // A marker targets its following owner or one of that owner's descendants.
  function* prefixesOf(owner: Element): Iterable<Element> {
    for (let current: Element | null = owner; current && current !== root; current = current.parentElement)
      yield* referenceMarkerPrefix(current, root.namespaceURI);
  }
  function* subtreeMarkers(subtrees: Iterable<Element>): Iterable<Element> {
    for (const subtree of subtrees) {
      yield* prefixesOf(subtree);
      yield* Array.from(subtree.getElementsByTagNameNS(root.namespaceURI, '*'));
    }
  }
  const candidates = !scope ? Array.from(root.getElementsByTagNameNS(root.namespaceURI, '*')) :
    'nodeType' in scope ? prefixesOf(scope) : subtreeMarkers(scope.subtrees);
  for (const marker of candidates) {
    if (targets.has(marker) || !referenceMarker(marker, root.namespaceURI)) continue;
    const owner = markerOwner(marker);
    const target = owner && targetWithin(marker, owner);
    if (!owner || !target) continue;
    targets.set(marker, target);
    let group = groups.get(owner);
    if (!group) {
      group = { prefix: referenceMarkerPrefix(owner, root.namespaceURI), marks: [] };
      groups.set(owner, group);
    }
    group.marks.push(marker);
  }
  return {
    targets,
    /** Preserve marker order and ordinal positions. Selected markers can follow a moved target. */
    restore(followTargets?: ReadonlySet<Element>) {
      for (const [owner, { prefix, marks }] of groups) {
        const selected = followTargets ? marks.filter(marker => followTargets.has(marker)) : marks;
        if (!selected.length) continue;
        if (root.contains(owner) && prefix.some(marker => markerOwner(marker) !== owner)) {
          for (const marker of prefix) if (root.contains(marker)) owner.parentNode!.insertBefore(marker, owner);
        }
        for (const marker of selected) {
          if (!root.contains(marker)) continue;
          const target = targets.get(marker)!;
          let carrier: Element | null = owner;
          if (!root.contains(owner) || !owner.contains(target)) {
            if (!followTargets || !root.contains(target)) continue;
            carrier = target;
            while (carrier && (carrier.localName !== owner.localName || carrier.namespaceURI !== owner.namespaceURI))
              carrier = carrier.parentElement;
            if (!carrier || carrier === root) continue;
          }
          if (markerOwner(marker) !== carrier) carrier.parentNode!.insertBefore(marker, carrier);
          if (targetWithin(marker, carrier) === target) continue;
          const name = marker.getAttribute('element')!;
          const ordinal = Array.from(carrier.getElementsByTagNameNS(marker.namespaceURI, name)).indexOf(target) + 1;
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
