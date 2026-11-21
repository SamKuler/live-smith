import { addScorePart } from './add-part.js';
import { isDeclarationEdit } from './declaration-edit.js';
import type { ScoreDeclarationEdit } from './declaration-types.js';
import type { Document, Element, Node } from '@xmldom/xmldom';
import { child, childElements, directText, orderedChild, replaceText } from './xml.js';
import { indexMusicXml } from './index.js';
import { ScoreError, type ScoreEdit, type ScoreStructureEdit, type ScorePosition } from './types.js';

const fail = (message: string): never => { throw new ScoreError('invalid-edit', message); };
const order = ['part-name', 'part-name-display', 'part-abbreviation', 'part-abbreviation-display', 'group', 'score-instrument', 'player', 'midi-device', 'midi-instrument'];
export function isStructureEdit(edit: ScoreEdit): edit is ScoreStructureEdit {
  return edit.type === 'insert-measures' || edit.type === 'delete-part' || edit.type === 'add-part' || edit.type === 'set-part-name' || edit.type === 'set-part-abbreviation' || isDeclarationEdit(edit) || edit.type === 'reorder-parts';
}

export type Group = { number: string; start: Element; stop: Element; members: string[]; startOrder: number; stopOrder: number };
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
function replaceSlots(parent: Element, old: Element[], replacement: Element[]): void {
  const placeholders: Node[] = old.map(element => {
    const placeholder = parent.ownerDocument!.createComment('');
    parent.replaceChild(placeholder, element); return placeholder;
  });
  placeholders.forEach((placeholder, index) => parent.replaceChild(replacement[index]!, placeholder));
}
function reorder(document: Document, ids: string[]): void {
  indexMusicXml(document);
  const root = document.documentElement!, list = child(root, 'part-list')!;
  const declarations = childElements(list, 'score-part'), bodies = childElements(root, 'part');
  const declarationMap = new Map(declarations.map(node => [node.getAttribute('id')!, node]));
  const bodyMap = new Map(bodies.map(node => [node.getAttribute('id')!, node]));
  if (ids.length !== declarations.length || new Set(ids).size !== ids.length || ids.some(id => !declarationMap.has(id))) fail('Choose every score part exactly once.');
  const same = (nodes: Element[]) => nodes.every((node, i) => node.getAttribute('id') === ids[i]);
  if (same(declarations) && same(bodies)) return;
  if (childElements(list).some(node => node.namespaceURI !== list.namespaceURI || !['score-part', 'part-group'].includes(node.localName!))) fail('The part list contains an unsupported boundary element.');
  const original = groups(list), positions = new Map(ids.map((id, i) => [id, i]));
  type Marker = { node: Element; number: string; start: boolean; order: number };
  const boundaries: Marker[][] = Array.from({ length: ids.length + 1 }, () => []);
  for (const group of original) {
    const indices = group.members.map(id => positions.get(id)!).sort((a, b) => a - b);
    if (indices.at(-1)! - indices[0]! + 1 !== indices.length) fail('A part group must remain contiguous.');
    boundaries[indices[0]!]!.push({ node: group.start, number: group.number, start: true, order: group.startOrder });
    boundaries[indices.at(-1)! + 1]!.push({ node: group.stop, number: group.number, start: false, order: group.stopOrder });
  }
  const ordered: Element[] = [];
  for (let i = 0; i <= ids.length; i++) {
    const pending = boundaries[i]!.sort((a, b) => a.order - b.order);
    while (pending.length) {
      const next = pending.findIndex(marker => !marker.start || !pending.some(other => !other.start && other.number === marker.number));
      ordered.push(pending.splice(next, 1)[0]!.node);
    }
    if (i < ids.length) ordered.push(declarationMap.get(ids[i]!)!);
  }
  replaceSlots(list, childElements(list), ordered);
  const checked = groups(list);
  if (checked.length !== original.length || original.some(group => {
    const found = checked.find(value => value.start === group.start);
    return !found || found.stop !== group.stop || found.members.length !== group.members.length || found.members.some(id => !group.members.includes(id));
  })) fail('The part groups cannot retain their members in this order.');
  replaceSlots(root, bodies, ids.map(id => bodyMap.get(id)!));
}

export function applyStructureEdit(document: Document, edit: Exclude<ScoreStructureEdit, ScoreDeclarationEdit>): ScorePosition | void {
  if (edit.type === 'insert-measures') throw new Error('Insert measures must be coordinated with score sources.');
  if (edit.type === 'delete-part') throw new Error('Delete part must be coordinated with score sources.');
  if (edit.type === 'add-part') { groups(child(document.documentElement!, 'part-list')!); return addScorePart(document, edit); }
  if (edit.type === 'reorder-parts') return reorder(document, edit.partIds);
  const list = child(document.documentElement!, 'part-list')!;
  const declaration = childElements(list, 'score-part').find(part => part.getAttribute('id') === edit.partId);
  if (!declaration) return fail('Choose an existing score part.');
  const name = edit.type === 'set-part-name' ? 'part-name' : 'part-abbreviation';
  const displayName = edit.type === 'set-part-name' ? 'part-name-display' : 'part-abbreviation-display';
  const value = edit.type === 'set-part-name' ? edit.name : edit.abbreviation;
  const current = child(declaration, name), display = child(declaration, displayName);
  const existing = current ? directText(current) : name === 'part-name' ? '' : null;
  if (display && !edit.resetDisplay && value !== existing) return fail('Reset the formatted part display before changing its text.');
  if (display && edit.resetDisplay) declaration.removeChild(display);
  if (value === null) { if (current) declaration.removeChild(current); return; }
  if (current && value === existing) return;
  replaceText(current ?? orderedChild(declaration, name, order), value);
}
