import type { Element, Node, ProcessingInstruction } from '@xmldom/xmldom';
import { childElements, directText } from './xml.js';

export function capoValue(element:Element):number | null {
  const literal = directText(element).replace(/^[ \t\r\n]+|[ \t\r\n]+$/gu, '');
  if (!/^[+-]?[0-9]+$/u.test(literal)) return null;
  const value = Number(literal);
  return Number.isSafeInteger(value) && value >= 0 ? value || 0 : null;
}

/** An absent capo inherits the prior value. An unreadable declaration makes it unknown. */
export function readStaffCapo(details: Element): number | null | undefined {
  let capo: number | undefined;
  for (const element of childElements(details, 'capo')) {
    const value = capoValue(element);
    if (value === null || capo !== undefined && value !== capo) return null;
    capo = value;
  }
  return capo;
}

const resetTarget = 'live-smith-staff-tuning-reset';

export function isStaffTuningReset(node: Node): boolean {
  return node.nodeType === node.PROCESSING_INSTRUCTION_NODE &&
    (node as ProcessingInstruction).target === resetTarget && (node as ProcessingInstruction).data === '';
}

export function resetsStaffTuning(details: Element): boolean {
  return Array.from(details.childNodes).some(isStaffTuningReset);
}

export function writeStaffTuningReset(details: Element): void {
  details.insertBefore(details.ownerDocument!.createProcessingInstruction(resetTarget, ''), details.firstChild);
}
