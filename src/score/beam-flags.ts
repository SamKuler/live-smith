import type { Element, Node } from '@xmldom/xmldom';

/** Individual flags have no MusicXML beam element. Preserve their opt-out from automatic beaming. */
export function isBeamFlag(node: Node): boolean {
  return node.nodeType === 7 && node.nodeName === 'live-smith-beaming' && node.nodeValue?.trim() === 'flag';
}
export function hasBeamFlag(note: Element): boolean {
  return Array.from(note.childNodes).some(isBeamFlag);
}
export function setBeamFlag(note: Element, flag: boolean): void {
  const marks = Array.from(note.childNodes).filter(isBeamFlag);
  if (!flag) for (const mark of marks) note.removeChild(mark);
  else if (!marks.length) note.appendChild(note.ownerDocument!.createProcessingInstruction('live-smith-beaming','flag'));
}
