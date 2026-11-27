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
  const groups = new Map<Element, { first: Element; marks: Element[] }>();
  for (const bookmark of Array.from(root.getElementsByTagNameNS(root.namespaceURI, 'bookmark'))) {
    const owner = bookmarkOwner(bookmark);
    const target = owner && targetWithin(bookmark, owner);
    if (!owner || !target) continue;
    targets.set(bookmark, target);
    let group = groups.get(owner);
    if (!group) {
      let first = bookmark;
      for (let node = bookmark.previousSibling; node; node = node.previousSibling) {
        if (node.nodeType !== 1) continue;
        if (!referenceMarker(node, root.namespaceURI)) break;
        first = node as Element;
      }
      group = { first, marks: [] };
      groups.set(owner, group);
    }
    group.marks.push(bookmark);
  }
  return {
    targets,
    /** Keep inserted siblings ahead of the original markers and update only shifted ordinal positions. */
    restore() {
      for (const [owner, { first, marks }] of groups) {
        if (!root.contains(owner)) continue;
        if (bookmarkOwner(first) !== owner) {
          let node = first.nextSibling;
          while (node && node !== owner) {
            const next = node.nextSibling;
            if (node.nodeType === 1 && !referenceMarker(node, root.namespaceURI)) owner.parentNode!.insertBefore(node, first);
            node = next;
          }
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
