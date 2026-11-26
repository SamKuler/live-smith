import type { Element } from '@xmldom/xmldom';
import { ScoreError } from './types.js';
import { childElements } from './xml.js';

const fail = (message:string):never => { throw new ScoreError('invalid-edit',message); };
type Group = { number: string; start: Element; stop: Element; members: string[]; startOrder: number; stopOrder: number };
export function groups(list: Element, allowExtensions = false): Group[] {
  const active = new Map<string, Omit<Group, 'stop' | 'stopOrder'>>(), result: Group[] = [];
  for (const [index, node] of childElements(list).entries()) {
    if (node.namespaceURI !== list.namespaceURI && node.localName !== 'part-group') continue;
    if (node.namespaceURI !== list.namespaceURI || !['score-part', 'part-group'].includes(node.localName!)) {
      if (allowExtensions) continue;
      fail('The part list contains an unsupported boundary element.');
    }
    if (node.localName === 'score-part') {
      for (const group of active.values()) group.members.push(node.getAttribute('id')!);
      continue;
    }
    const rawNumber = node.getAttribute('number');
    const number = rawNumber === null ? '1' : rawNumber.replace(/[ \t\r\n]+/gu, ' ').replace(/^ | $/gu, '');
    const type = node.getAttribute('type');
    if (type === 'start') {
      if (active.has(number)) fail('The part group boundaries are invalid.');
      active.set(number, { number, start: node, members: [], startOrder: index });
    } else if (type === 'stop') {
      const group = active.get(number);
      if (!group || !group.members.length) return fail('The part group boundaries are invalid.');
      result.push({ ...group, stop: node, stopOrder: index }); active.delete(number);
    } else fail('The part group boundaries are invalid.');
  }
  if (active.size) fail('The part group boundaries are invalid.');
  return result;
}
