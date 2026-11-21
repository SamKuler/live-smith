import type { Element } from '@xmldom/xmldom';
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
  for (const container of childElements(source, 'notations')) for (const mark of childElements(container)) {
    if (mark.namespaceURI === source.namespaceURI && mark.getAttribute('type') === 'stop' && ['tuplet','slur', 'slide', 'glissando', 'wavy-line'].includes(mark.localName!)) {
      (child(destination, 'notations') ?? appendOrderedNoteChild(destination, 'notations')).appendChild(mark);
    }
  }
}
