import type { InstrumentDefinitions } from './instrument-definition.js';
import { writePartRange } from './part-range.js';
import { groups } from './part-groups.js';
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
  return edit.type === 'add-staff' || edit.type === 'delete-staff' || edit.type === 'set-staff-role' || edit.type === 'set-instrument-change' || edit.type === 'set-staff-tuning' || edit.type === 'insert-measures' || edit.type === 'delete-part' || edit.type === 'add-part' || edit.type === 'set-part-range' || edit.type === 'set-part-name' || edit.type === 'set-part-abbreviation' || isDeclarationEdit(edit) || edit.type === 'reorder-parts';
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

export function applyStructureEdit(document: Document, edit: Exclude<ScoreStructureEdit, ScoreDeclarationEdit | {type:'add-staff' | 'delete-staff' | 'set-staff-role' | 'set-staff-tuning' | 'set-instrument-change'}>, definitions?: InstrumentDefinitions): ScorePosition | void {
  if (edit.type === 'insert-measures') throw new Error('Insert measures must be coordinated with score sources.');
  if (edit.type === 'delete-part') throw new Error('Delete part must be coordinated with score sources.');
  if (edit.type === 'add-part') { groups(child(document.documentElement!, 'part-list')!); return addScorePart(document, edit, definitions); }
  if (edit.type === 'reorder-parts') return reorder(document, edit.partIds);
  const list = child(document.documentElement!, 'part-list')!;
  const declaration = childElements(list, 'score-part').find(part => part.getAttribute('id') === edit.partId);
  if (!declaration) return fail('Choose an existing score part.');
  if (edit.type === 'set-part-range') return writePartRange(declaration, edit.range);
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
