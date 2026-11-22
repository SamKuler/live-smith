import type { Element, Node } from '@xmldom/xmldom';
import { ScoreError } from './types.js';
import { appendElement, child, childElements } from './xml.js';

const noteOrder = ['grace', 'cue', 'chord', 'pitch', 'unpitched', 'rest', 'duration', 'tie', 'instrument', 'footnote', 'level', 'voice', 'type', 'dot', 'accidental', 'time-modification', 'stem', 'notehead', 'notehead-text', 'staff', 'beam', 'notations', 'lyric', 'play', 'listen'];

export function appendOrderedNoteChild(note: Element, name: string): Element {
  const before = childElements(note).find(entry => entry.namespaceURI === note.namespaceURI && noteOrder.indexOf(entry.localName!) > noteOrder.indexOf(name));
  const added = appendElement(note, name); if (before) note.insertBefore(added, before); return added;
}
/** Copy rhythmic structure without duplicating annotation IDs or foreign extensions. */
export function cloneStructure(source: Element): Element {
  const copy = source.cloneNode(true) as Element;
  const pending = [copy];
  while (pending.length) {
    const entry = pending.pop()!;
    if (entry !== copy || source.localName !== 'instrument') entry.removeAttribute('id');
    entry.removeAttribute('xml:id');
    for (let index = entry.attributes.length - 1; index >= 0; index--) {
      const attribute = entry.attributes.item(index)!;
      if (attribute.namespaceURI) entry.removeAttributeNode(attribute);
    }
    for (const nested of childElements(entry)) {
      if (nested.namespaceURI !== source.namespaceURI) entry.removeChild(nested);
      else pending.push(nested);
    }
  }
  return copy;
}

export function continuation(source: Element, newId: () => string): Element {
  const note = source.ownerDocument!.createElementNS(source.namespaceURI,source.tagName); note.setAttribute('id', newId());
  for (const name of ['cue', 'pitch', 'unpitched', 'rest', 'instrument', 'voice', 'time-modification', 'staff']) for (const value of childElements(source, name)) note.appendChild(cloneStructure(value));
  for (const container of childElements(source, 'notations')) for (const technical of childElements(container, 'technical')) {
    const positions = childElements(technical).filter(node => ['string', 'fret'].includes(node.localName!));
    if (positions.length) { const target = appendElement(child(note, 'notations') ?? appendElement(note, 'notations'), 'technical'); for (const node of positions) target.appendChild(cloneStructure(node)); }
  }
  return note;
}
export function migrateEnd(source: Element, destination: Element): void {
  if (source === destination) return;
  if (source.hasAttribute('release')) { destination.setAttribute('release', source.getAttribute('release')!); source.removeAttribute('release'); }
  for (const container of childElements(source, 'notations')) for (const group of childElements(container)) {
    if (group.namespaceURI !== source.namespaceURI) continue;
    const nested = group.localName === 'technical' || group.localName === 'ornaments';
    for (const mark of nested ? childElements(group) : [group]) {
      if (mark.namespaceURI !== source.namespaceURI || mark.getAttribute('type') !== 'stop' ||
          !['tuplet','slur','slide','glissando','wavy-line','hammer-on','pull-off'].includes(mark.localName!)) continue;
      const notation = child(destination,'notations') ?? appendOrderedNoteChild(destination,'notations');
      const parent = nested ? child(notation,group.localName!) ?? appendElement(notation,group.localName!) : notation;
      parent.appendChild(mark);
    }
  }
}

export function checkDiscardedContent(note: Element): void {
  const pending: Node[] = [note];
  while (pending.length) {
    const node = pending.pop()!;
    if (node.nodeType === 8 || node.nodeType === 7) throw new ScoreError('unsupported-musicxml', 'An ending segment carries a comment or processing instruction that needs an explicit destination.');
    if (node.nodeType === 1) {
      const element = node as Element;
      if (element.namespaceURI !== note.namespaceURI || Array.from({ length: element.attributes.length }, (_, i) => element.attributes.item(i)!).some(attribute => !!attribute.namespaceURI)) throw new ScoreError('unsupported-musicxml', 'An ending segment carries annotations that need an explicit destination before shortening.');
    }
    for (let nested = node.firstChild; nested; nested = nested.nextSibling) pending.push(nested);
  }
}
