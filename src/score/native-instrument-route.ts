import type { Element, Node, ProcessingInstruction } from '@xmldom/xmldom';
import type { IndexedScoreNote } from './index.js';
import { childElements } from './xml.js';

const target = 'live-smith-native-instrument';

export function isNativeInstrumentRouteMarker(node: Node): boolean {
  return node.nodeType === node.PROCESSING_INSTRUCTION_NODE &&
    (node as ProcessingInstruction).target === target && (node as ProcessingInstruction).data === '' &&
    node.parentNode?.localName === 'instrument' && node.parentNode.parentNode?.localName === 'note';
}

export function hasNativeInstrumentRoute(note: Element): boolean {
  const references = childElements(note, 'instrument');
  return references.length === 1 && Array.from(references[0]!.childNodes).some(isNativeInstrumentRouteMarker);
}

export interface InstrumentAssignment {
  partId: string;
  instrumentId: string;
  native: boolean;
}

export function instrumentAssignment(note: IndexedScoreNote): InstrumentAssignment | undefined {
  const { partId, instrumentId } = note.view;
  if (instrumentId !== undefined) return { partId, instrumentId, native: hasNativeInstrumentRoute(note.element) };
}

export function sameInstrumentDestination(left: InstrumentAssignment, right: InstrumentAssignment): boolean {
  return left.partId === right.partId && left.instrumentId === right.instrumentId;
}

export function writeNativeInstrumentRoute(note: Element) {
  const reference = childElements(note, 'instrument')[0]!;
  if (!Array.from(reference.childNodes).some(isNativeInstrumentRouteMarker))
    reference.appendChild(note.ownerDocument!.createProcessingInstruction(target, ''));
}

export function clearNativeInstrumentRoute(note: Element) {
  for (const reference of childElements(note, 'instrument'))
    for (const node of Array.from(reference.childNodes)) if (isNativeInstrumentRouteMarker(node)) reference.removeChild(node);
}
