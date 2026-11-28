import type { Element } from '@xmldom/xmldom';
import { childElements } from './xml.js';

/** A key accidental follows its alteration; octave placements refer to its one-based number. */
export function keyAlterationNotation(key: Element, alter: Element, number: number) {
  let next = alter.nextSibling;
  while (next && (next.nodeType !== 1 || next.namespaceURI !== key.namespaceURI)) next = next.nextSibling;
  return {
    accidental: next?.localName === 'key-accidental' ? next as Element : undefined,
    octaves: childElements(key, 'key-octave').filter(node => Number(node.getAttribute('number')) === number),
  };
}
