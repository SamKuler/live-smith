import type { Element } from '@xmldom/xmldom';
import { childElements } from './xml.js';

export function notationChildren(note: Element, name: string): Element[] {
  return childElements(note, 'notations').flatMap(container => childElements(container, name));
}
