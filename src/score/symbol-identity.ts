import type { Element, Node } from '@xmldom/xmldom';
import { ORNAMENT_SYMBOLS, TECHNICAL_SYMBOLS } from './symbol-types.js';

// MusicXML leaves without optional-unique-id retain editor identity in an XML processing instruction.
const leaves = new Set<string>([
  'grace',
  'breath-mark',
  'caesura',
  ...ORNAMENT_SYMBOLS,
  'tremolo',
  'fingering',
  'pluck',
  'bend',
  'harmonic',
  ...TECHNICAL_SYMBOLS,
  'other-technical',
  'hammer-on',
  'pull-off',
  'bar-style',
  'repeat',
  'ending',
]);
const marker = 'live-smith-symbol-id';
export function symbolIdentityLeaf(node: Element): boolean {
  if (node.namespaceURI || !leaves.has(node.localName!)) return false;
  switch (node.parentNode?.localName) {
    case 'barline':
      return ['bar-style', 'repeat', 'ending'].includes(node.localName!);
    case 'note':
      return node.localName === 'grace';
    case 'technical':
      return node.localName !== 'other-technical' || node.textContent === 'vibrato';
    case 'articulations':
    case 'ornaments':
      return true;
    default:
      return false;
  }
}
const identifiedTags = new Set(['fermata', 'slide', 'tied', 'octave-shift', 'pedal', 'segno', 'coda', 'figured-bass']);
export function isScoreSymbolElement(element: Element): boolean {
  return !element.namespaceURI && (identifiedTags.has(element.localName!) || symbolIdentityLeaf(element));
}
export function restoreSymbolIdentity(element: Element): void {
  let node = element.previousSibling;
  while (node?.nodeType === 3 && !node.nodeValue?.trim()) node = node.previousSibling;
  if (node?.nodeType === 7 && node.nodeName === marker && node.nodeValue && !element.hasAttribute('id')) {
    element.setAttribute('id', node.nodeValue);
    element.parentNode!.removeChild(node);
  }
}
export function symbolSerialization() {
  const restored: { element: Element; id: string; instruction: Node }[] = [];
  return {
    visit(node: Node): Node {
      if (node.nodeType !== 1) return node;
      for (let nested = node.firstChild; nested; nested = nested.nextSibling) {
        if (nested.nodeType !== 1) continue;
        const element = nested as Element;
        if (!symbolIdentityLeaf(element) || !element.hasAttribute('id')) continue;
        const id = element.getAttribute('id')!;
        const instruction = element.ownerDocument!.createProcessingInstruction(marker, id);
        restored.push({ element, id, instruction });
        node.insertBefore(instruction, element);
        element.removeAttribute('id');
      }
      return node;
    },
    restore() {
      for (const { element, id, instruction } of restored) {
        instruction.parentNode!.removeChild(instruction);
        element.setAttribute('id', id);
      }
    },
  };
}
