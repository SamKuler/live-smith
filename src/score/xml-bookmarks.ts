import type { Element, Node } from '@xmldom/xmldom';

function referenceMarker(node: Node, namespace: string | null): boolean {
  return node.nodeType === 1 && node.namespaceURI === namespace && (node.localName === 'link' || node.localName === 'bookmark');
}

function bookmarkOwner(bookmark: Element): Element | undefined {
  for (let node = bookmark.nextSibling; node; node = node.nextSibling) {
    if (node.nodeType === 1 && !referenceMarker(node, bookmark.namespaceURI)) return node as Element;
  }
}

function targetWithin(bookmark: Element, owner: Element): Element | undefined {
  const name = bookmark.getAttribute('element');
  if (!name) return owner;
  const position = Number(bookmark.getAttribute('position') ?? 1);
  return owner.getElementsByTagNameNS(bookmark.namespaceURI, name)[position - 1];
}

export function bookmarkTarget(bookmark: Element): Element | undefined {
  const owner = bookmarkOwner(bookmark);
  return owner && targetWithin(bookmark, owner);
}

/** Capture resolved element identities and their ordered prefix of MusicXML reference markers. */
export function captureBookmarkTargets(root: Element) {
  const targets = new Map<Element, Element>();
  const groups = new Map<Element, { prefix: Element[]; marks: Element[] }>();
  for (const bookmark of Array.from(root.getElementsByTagNameNS(root.namespaceURI, 'bookmark'))) {
    const owner = bookmarkOwner(bookmark);
    const target = owner && targetWithin(bookmark, owner);
    if (!owner || !target) continue;
    targets.set(bookmark, target);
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
    group.marks.push(bookmark);
  }
  return {
    targets,
    /** Keep the original marker prefix with its owner and update shifted ordinal positions. */
    restore() {
      for (const [owner, { prefix, marks }] of groups) {
        if (!root.contains(owner)) continue;
        if (prefix.some(marker=>bookmarkOwner(marker)!==owner)) {
          for (const marker of prefix) if (root.contains(marker)) owner.parentNode!.insertBefore(marker,owner);
        }
        for (const bookmark of marks) {
          const target = targets.get(bookmark)!;
          if (targetWithin(bookmark, owner) === target) continue;
          const name = bookmark.getAttribute('element')!;
          const ordinal = Array.from(owner.getElementsByTagNameNS(bookmark.namespaceURI, name)).indexOf(target) + 1;
          bookmark.setAttribute('position', String(ordinal));
        }
      }
    },
  };
}
