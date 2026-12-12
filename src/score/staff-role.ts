import type { Element, Node } from '@xmldom/xmldom';
import { nativeLayoutPosition } from './layout-selection-edits.js';
import { attributesAt } from './declaration-edit.js';
import { instrumentChangeAt } from './instrument-change-read.js';
import { indexScoreView, staffRoleAfter, type indexMusicXml } from './index.js';
import { namedScoreLayout } from './layouts.js';
import { placeDeclaration, staffDetailsSlot, STAFF_DETAILS_ORDER } from './measure-declarations.js';
import { projectDeclarationPosition } from './project-edits.js';
import { projectNotation } from './project-notation.js';
import { projectSource, scoreLayoutContext, scoreLayoutView, scoreOwnerView, type ScoreOwnerDocument } from './project.js';
import { rational } from './rhythm-time.js';
import { DEFAULT_OSSIA_SIZE, type ScoreStaffRoleEdit, type ScoreStaffRoleInspection, type ScoreStaffRolePosition, type ScoreStaffRoleScope } from './staff-role-types.js';
import { ScoreError } from './types.js';
import { captureReferenceTargets, checkRemovedXmlReferences } from './xml-bookmarks.js';
import { appendElement, child, childElements, directText, orderedChild, replaceText } from './xml.js';

export function inspectScoreStaffRole(owner: ScoreOwnerDocument, position: ScoreStaffRolePosition, scope: ScoreStaffRoleScope = {}): ScoreStaffRoleInspection {
  let { sourceId } = scope;
  const { layoutId } = scope;
  if (layoutId !== undefined && sourceId !== undefined) throw new ScoreError('invalid-edit', 'Choose a score source or a score layout.');
  if (sourceId !== undefined && owner.version !== 3) throw new ScoreError('invalid-edit', 'Choose a source in this score project.');
  const displayed = { ...position, offset: rational(position.offset).toFraction() };
  let native = layoutId===undefined ? displayed : nativeLayoutPosition(namedScoreLayout(owner.layouts,layoutId),displayed);
  let index: ReturnType<typeof indexMusicXml>;
  let pitchView: ScoreStaffRoleInspection['pitchView'];
  if (owner.version === 3 && sourceId === undefined) {
    const layout = layoutId === undefined ? undefined : scoreLayoutContext(owner, layoutId, scope.pitchView);
    const project = layout?.project ?? projectNotation(owner, scope.pitchView);
    pitchView = layout?.view.pitchView ?? project.view.pitchView;
    native = projectDeclarationPosition(native, project.measures, (id, occurrence) => {
      const part = project.resolve(id, occurrence);
      sourceId = part.sourceId;
      return part.localId;
    });
    index = project.sourceNativeIndex(sourceId!).index;
  } else {
    pitchView = layoutId === undefined ? scoreOwnerView(owner, sourceId, scope.pitchView).pitchView : scoreLayoutView(owner, layoutId, scope.pitchView).pitchView;
    index = indexScoreView(owner.version === 3 ? projectSource(owner, sourceId!).document : owner);
  }
  const { context, details } = staffDetailsSlot(index, native);
  const setup = context.staffSetups.get(native.staff);
  const instrumentChange = instrumentChangeAt(index, native);
  return {
    documentRevision: owner.revision, pitchView, position: displayed,
    source: { ...(sourceId === undefined ? {} : { sourceId }), position: native },
    role: setup ? setup.role : 'regular',
    ...(setup?.role === 'ossia' ? { size: setup.size ?? DEFAULT_OSSIA_SIZE } : {}),
    ...(instrumentChange ? { instrumentChange } : {}),
    declaredHere: details.some(block => child(block, 'staff-type')),
  };
}

/** The standard size remains readable independently. The marker distinguishes a generated return from an authored size. */
const restoreMarker = 'live-smith-ossia-restore';
const isRestoreMarker = (node: Node) => node.nodeType === 7 && node.nodeName === restoreMarker;
const isRestore = (field: Element) => Array.from(field.childNodes).some(isRestoreMarker);

function restoreSize(details: Element, normal: Element | undefined) {
  const field = orderedChild(details, 'staff-size', STAFF_DETAILS_ORDER);
  replaceText(field, normal ? directText(normal) : '100');
  if (normal?.hasAttribute('scaling')) field.setAttribute('scaling', normal.getAttribute('scaling')!);
  field.appendChild(field.ownerDocument!.createProcessingInstruction(restoreMarker, ''));
}

type StaffSlot = ReturnType<typeof staffDetailsSlot>;

function nextStaffRole(index: ReturnType<typeof indexMusicXml>, position: ScoreStaffRolePosition, { offset }: StaffSlot) {
  for (const bar of index.measures) {
    if (bar.partId !== position.partId || bar.measureIndex < position.measureIndex) continue;
    const entries = bar.entries.filter(({ node, before }) => node.localName === 'attributes' && node.namespaceURI === bar.element.namespaceURI &&
      (bar.measureIndex > position.measureIndex || before.compare(offset) > 0) &&
      childElements(node, 'staff-details').some(details => Number(details.getAttribute('number') ?? 1) === position.staff && child(details, 'staff-type')));
    const first = entries.sort((a, b) => a.before.compare(b.before))[0];
    if (first) return staffDetailsSlot(index, { ...position, measureIndex: bar.measureIndex, offset: first.before.toFraction() });
  }
}

function addRoleBlock(index: ReturnType<typeof indexMusicXml>, { measure, offset }: StaffSlot, staff: number) {
  const next = index.measures.find(value => value.partId === measure.partId && value.measureIndex === measure.measureIndex + 1);
  const attributes = attributesAt(measure, offset, next);
  const siblings = childElements(attributes, 'staff-details');
  const last = siblings.findLastIndex(field => Number(field.getAttribute('number') ?? 1) === staff);
  const later = siblings.slice(last + 1).find(field => Number(field.getAttribute('number') ?? 1) > staff);
  const block = appendElement(attributes, 'staff-details');
  if (staff !== 1) block.setAttribute('number', String(staff));
  if (later) attributes.insertBefore(block, later);
  else placeDeclaration(attributes, block);
  return block;
}

export function writeStaffRole(index: ReturnType<typeof indexMusicXml>, edit: ScoreStaffRoleEdit): void {
  const { staff } = edit.position;
  const slot = staffDetailsSlot(index, edit.position);
  const { measure, offset, context, details } = slot;
  if (edit.role === 'alternate' && staff === 1)
    throw new ScoreError('invalid-edit', 'Choose a staff with a preceding staff in the same part.');
  const declared = details.findLast(block => child(block, 'staff-type'));
  const setup = context.staffSetups.get(staff);
  const size = edit.size ?? DEFAULT_OSSIA_SIZE;
  if (edit.role === null ? !declared : declared && setup?.role === edit.role && (edit.role !== 'ossia' ||
    setup.size === size && details.some(block => child(block, 'staff-size')))) return;

  const root = measure.element.ownerDocument!.documentElement!;
  const anchors = captureReferenceTargets(root);
  const prior = (measure.contexts.findLast(entry => entry.at.compare(offset) < 0) ?? measure.contexts[0]!).staffSetups.get(staff);
  const removed: Element[] = [];
  let restore: Element | undefined;
  let role: ScoreStaffRoleInspection['role'] = 'regular';
  const sizes = details.flatMap(block => {
    role = staffRoleAfter(block, role);
    return childElements(block, 'staff-size').map(field => ({ field, ossia: role === 'ossia', reset: isRestore(field) }));
  });
  const local = sizes.at(-1);
  const normal = local?.reset ? prior?.normalSize : setup?.normalSize;
  if (edit.role === null) {
    removed.push(...details.flatMap(block => childElements(block, 'staff-type')));
    for (const item of sizes) if (item.ossia || item.reset) removed.push(item.field);
  } else {
    // Keep an independent size at this beat in its native block underneath the ossia override.
    const overlay = edit.role === 'ossia' && local && !local.ossia && !local.reset;
    const last = details.at(-1);
    const available = overlay ? last === local.field.parentElement ? undefined : last : declared ?? last;
    const destination = available ?? addRoleBlock(index, slot, staff);
    const fields = childElements(destination, 'staff-type');
    if (!fields.length) fields.push(orderedChild(destination, 'staff-type', STAFF_DETAILS_ORDER));
    for (const field of fields) replaceText(field, edit.role);
    if (edit.role === 'ossia') {
      const field = local?.ossia || local?.reset ? local.field : orderedChild(destination, 'staff-size', STAFF_DETAILS_ORDER);
      if (local?.reset) {
        field.removeAttribute('scaling');
        for (const node of Array.from(field.childNodes).filter(isRestoreMarker)) field.removeChild(node);
      }
      replaceText(field, String(size));
    } else {
      if (setup?.role === 'ossia') for (const item of sizes) if (item.ossia) removed.push(item.field);
      if (prior?.role === 'ossia' && sizes.every(item => item.ossia)) restore = destination;
    }
  }

  const active = (edit.role ?? prior?.role) === 'ossia';
  if (active || setup?.role === 'ossia') {
    const next = nextStaffRole(index, edit.position, slot);
    if (next && next.context.staffSetups.get(staff)?.role !== 'ossia') {
      const fields = next.details.flatMap(block => childElements(block, 'staff-size'));
      if (active && !fields.length) restore = next.details.findLast(block => child(block, 'staff-type'));
      if (!active) removed.push(...fields.filter(isRestore));
    }
  }
  if (removed.length) {
    checkRemovedXmlReferences(root, removed, anchors.targets, () => {
      throw new ScoreError('unsupported-musicxml', 'Move the MusicXML reference to a surviving note or marking before editing.');
    });
    for (const field of removed) field.parentNode!.removeChild(field);
  }
  if (restore) restoreSize(restore, normal);
  anchors.restore();
}
