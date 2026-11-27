import type { Element, Node, ProcessingInstruction } from '@xmldom/xmldom';
import { childElements, directText } from './xml.js';

/** An absent capo inherits the prior value. An unreadable declaration makes it unknown. */
export function readStaffCapo(details: Element): number | null | undefined {
  let capo: number | undefined;
  for (const element of childElements(details, 'capo')) {
    const literal = directText(element).replace(/^[ \t\r\n]+|[ \t\r\n]+$/gu, '');
    if (!/^[+-]?[0-9]+$/u.test(literal)) return null;
    const value = Number(literal);
    if (!Number.isSafeInteger(value) || value < 0 || capo !== undefined && value !== capo) return null;
    capo = value === 0 ? 0 : value;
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
