import { randomUUID } from 'node:crypto';
import Fraction from 'fraction.js';
import type { Document, Element } from '@xmldom/xmldom';
import type { ScoreDeclarationEdit, ScoreDeclarationPosition } from './declaration-types.js';
import { contextAt, indexMusicXml, type IndexedScoreMeasure } from './index.js';
import { rational } from './rhythm-time.js';
import { ensureInitialAttributes, measureDivisions, movement, normalizeMeasureDivisions, restoreInheritedDivisions } from './rhythm-xml.js';
import { matchesDeclarationPosition } from './declaration-index.js';
import { writeClef } from './set-clef.js';
import { ScoreError, type ScoreEdit, type ScoreEditFeedback } from './types.js';
import { appendElement, child, childElements, childText, orderedChild, replaceText } from './xml.js';

const attributesOrder = ['footnote','level','divisions','key','time','staves','part-symbol','instruments','clef','staff-details','transpose','for-part','directive','measure-style'];
const keyOrder = ['cancel','fifths','mode','key-octave'];

export function isDeclarationEdit(edit: ScoreEdit): edit is ScoreDeclarationEdit {
  return edit.type === 'set-time-signature' || edit.type === 'set-clef' || edit.type === 'set-key-signature' || edit.type === 'move-declaration' || edit.type === 'delete-declaration';
}

function fail(message: string): never { throw new ScoreError('invalid-edit', message); }

export function attributesAt(measure: IndexedScoreMeasure, offset: Fraction, next: IndexedScoreMeasure | undefined): Element {
  const existing = measure.entries.findLast(entry => entry.before.equals(offset) && entry.node.nodeType === 1 &&
    entry.node.namespaceURI === measure.element.namespaceURI && entry.node.localName === 'attributes');
  if (existing) return existing.node as Element;
  if (offset.equals(0)) return ensureInitialAttributes(measure.element);

  // A note leader or cursor movement is a safe insertion boundary even when another voice rewinds this measure.
  const boundaries = measure.entries.filter(entry => {
    if (entry.node.nodeType !== 1 || entry.node.namespaceURI !== measure.element.namespaceURI) return false;
    return ['forward','backup'].includes(entry.node.localName!) || entry.node.localName === 'note' && !child(entry.node,'chord');
  });
  const anchor = boundaries.find(entry => entry.before.equals(offset)) ??
    boundaries.find(entry => entry.before.compare(offset) < 0 && entry.after.compare(offset) > 0);
  const right = measure.entries.find(entry => entry.node.nodeType === 1 && entry.node.namespaceURI === measure.element.namespaceURI &&
    entry.node.localName === 'barline' && ((entry.node as Element).getAttribute('location') ?? 'right') === 'right');
  const before = anchor?.node ?? right?.node ?? null;
  const last = measure.entries.at(-1);
  const cursor = anchor?.before ?? right?.before ?? last?.after ?? new Fraction(0);
  const tailUnits = last?.node.localName === 'attributes' && last.node.namespaceURI === measure.element.namespaceURI ? childText(last.node,'divisions') : undefined;
  let divisions = anchor?.divisions ?? right?.divisions ?? (tailUnits ? new Fraction(tailUnits) : last?.divisions ?? measure.divisions);
  const emptySpan = measure.entries.every(entry => entry.after.equals(0)) && !measure.span.equals(0);
  if (!offset.sub(cursor).mul(divisions).divisible(1) || emptySpan && !measure.span.mul(divisions).divisible(1)) {
    divisions = measureDivisions(measure,[offset]);
    normalizeMeasureDivisions(measure,divisions);
    if (next && !next.divisions.equals(divisions)) restoreInheritedDivisions(next);
  }
  movement(measure.element,before,cursor,offset,divisions);
  const attributes = appendElement(measure.element,'attributes');
  measure.element.insertBefore(attributes,before);
  // Empty measured bars infer their full span from the meter until a cursor advance supplies an explicit extent.
  if (emptySpan) movement(measure.element,before,offset,measure.span,divisions);
  movement(measure.element,before,emptySpan ? measure.span : offset,cursor,divisions);
  return attributes;
}

export function placeDeclaration(attributes: Element, element: Element): void {
  const order = attributesOrder.indexOf(element.localName!);
  const later = childElements(attributes).find(value => value.namespaceURI === attributes.namespaceURI && attributesOrder.indexOf(value.localName!) > order);
  attributes.insertBefore(element,later ?? null);
}

export function applyDeclarationEdit(document: Document, edit: Exclude<ScoreDeclarationEdit,{type:'set-time-signature'}>): ScoreEditFeedback | undefined {
  const index = indexMusicXml(document);
  const selected = edit.declarationId ? index.declarations.find(d => d.view.id === edit.declarationId) : undefined;
  if (edit.declarationId && (!selected || selected.view.generated)) fail('Choose a declaration in the current score.');
  if (selected && (selected.view.kind === 'time-signature' || !selected.view.value)) fail('This imported declaration requires its original notation.');
  if (edit.type === 'delete-declaration') {
    selected!.element.parentNode!.removeChild(selected!.element);
    return { selection: [] };
  }
  const position: ScoreDeclarationPosition = edit.type === 'move-declaration' ? edit.position : {
    partId: edit.partId, staff: edit.staff, measureIndex: edit.measureIndex ?? 0, offset: edit.offset ?? '0',
  };
  if (!index.view.parts.some(part => part.id === position.partId)) fail('Choose an existing score part.');
  const measure = index.measures.find(m => m.partId === position.partId && m.measureIndex === position.measureIndex);
  if (!measure) return fail('Choose an existing score measure.');
  const offset = rational(position.offset);
  if (offset.compare(0) < 0 || offset.compare(measure.span) > 0) fail('Choose a declaration position within the measure.');
  const context = contextAt(measure,offset,position.staff ?? 1);
  if (position.staff !== null && position.staff > context.staffCount) fail('Choose an existing score staff.');
  const kind = edit.type === 'move-declaration' ? selected!.view.kind : edit.type === 'set-clef' ? 'clef' : 'key-signature';
  const at = { ...position, offset: offset.toFraction() };
  const matches = index.declarations.filter(d => matchesDeclarationPosition(d.view,kind,at));
  const destination = matches.at(-1);
  if (edit.type === 'move-declaration') {
    if (matches.includes(selected!)) return { selection: [], declarationSelection: selected!.view.id };
    if (destination) fail('A declaration already occupies this position and staff.');
  } else if (selected && !matches.includes(selected)) fail('The declaration does not match its position and staff.');
  const current = selected || destination;
  if (kind === 'clef' && (position.staff === null || context.clef && !['F','G','C'].includes(context.clef.trim()))) fail('Choose a pitched staff to change its clef.');
  const legacyClef = edit.type === 'set-clef' && edit.measureIndex === undefined && !edit.declarationId;
  if (current && !current.view.value && !legacyClef) fail('This imported declaration requires its original notation.');
  const node = current?.element ?? document.createElement(kind === 'clef' ? 'clef' : 'key');
  if (!node.hasAttribute('id')) node.setAttribute('id',`ls-declaration-${randomUUID()}`);
  if (edit.type === 'move-declaration' || !current) {
    const next = index.measures.find(m => m.partId === measure.partId && m.measureIndex === measure.measureIndex + 1);
    const attributes = attributesAt(measure,offset,next);
    const existingScope = node.getAttribute('number');
    if (position.staff === null || kind === 'clef' && position.staff === 1 && existingScope === null) node.removeAttribute('number');
    else if (existingScope === null || Number(existingScope) !== position.staff) node.setAttribute('number',String(position.staff));
    placeDeclaration(attributes,node);
  }
  if (edit.type === 'set-clef') writeClef(node,edit.clef,edit.octaveChange);
  if (edit.type === 'set-key-signature') {
    replaceText(orderedChild(node,'fifths',keyOrder),String(edit.fifths));
    replaceText(orderedChild(node,'mode',keyOrder),edit.mode);
  }
  if (legacyClef) return undefined;
  return { selection: [], declarationSelection: node.getAttribute('id')! };
}
