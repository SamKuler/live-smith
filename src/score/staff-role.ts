import { attributesAt } from './declaration-edit.js';
import { indexScoreView, type indexMusicXml } from './index.js';
import { namedScoreLayout } from './layouts.js';
import { placeDeclaration, staffDetailsSlot, STAFF_DETAILS_ORDER } from './measure-declarations.js';
import { projectDeclarationPosition } from './project-edits.js';
import { projectNotation } from './project-notation.js';
import { projectSource, scoreLayoutContext, scoreLayoutView, scoreOwnerView, type ScoreOwnerDocument } from './project.js';
import { rational } from './rhythm-time.js';
import type { ScoreStaffRoleEdit, ScoreStaffRoleInspection, ScoreStaffRolePosition, ScoreStaffRoleScope } from './staff-role-types.js';
import { ScoreError } from './types.js';
import { captureReferenceTargets, checkRemovedXmlReferences } from './xml-bookmarks.js';
import { appendElement, child, childElements, orderedChild, replaceText } from './xml.js';

export function inspectScoreStaffRole(owner: ScoreOwnerDocument, position: ScoreStaffRolePosition, scope: ScoreStaffRoleScope = {}): ScoreStaffRoleInspection {
  let { sourceId } = scope;
  const { layoutId } = scope;
  if (layoutId !== undefined && sourceId !== undefined) throw new ScoreError('invalid-edit', 'Choose a score source or a score layout.');
  if (sourceId !== undefined && owner.version !== 3) throw new ScoreError('invalid-edit', 'Choose a source in this score project.');
  if (layoutId !== undefined) {
    const layout = namedScoreLayout(owner.layouts, layoutId);
    if (layout.partIds && !layout.partIds.includes(position.partId)) throw new ScoreError('invalid-edit', 'Choose a visible score part.');
  }
  const displayed = { ...position, offset: rational(position.offset).toFraction() };
  let native = displayed;
  let index: ReturnType<typeof indexMusicXml>;
  let pitchView: ScoreStaffRoleInspection['pitchView'];
  if (owner.version === 3 && sourceId === undefined) {
    const layout = layoutId === undefined ? undefined : scoreLayoutContext(owner, layoutId, scope.pitchView);
    const project = layout?.project ?? projectNotation(owner, scope.pitchView);
    pitchView = layout?.view.pitchView ?? project.view.pitchView;
    native = projectDeclarationPosition(displayed, project.measures, (id, occurrence) => {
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
  return {
    documentRevision: owner.revision, pitchView, position: displayed,
    source: { ...(sourceId === undefined ? {} : { sourceId }), position: native },
    role: setup ? setup.role : 'regular',
    declaredHere: details.some(block => child(block, 'staff-type')),
  };
}

export function writeStaffRole(index: ReturnType<typeof indexMusicXml>, edit: ScoreStaffRoleEdit): void {
  const { staff } = edit.position;
  const { measure, offset, context, details } = staffDetailsSlot(index, edit.position);
  if (edit.role === 'alternate' && staff === 1)
    throw new ScoreError('invalid-edit', 'Choose a staff with a preceding staff in the same part.');
  const declared = details.findLast(block => child(block, 'staff-type'));
  if (edit.role === null ? !declared : declared && context.staffSetups.get(staff)?.role === edit.role) return;

  const root = measure.element.ownerDocument!.documentElement!;
  const anchors = captureReferenceTargets(root);
  if (edit.role === null) {
    const removed = details.flatMap(block => childElements(block, 'staff-type'));
    checkRemovedXmlReferences(root, removed, anchors.targets, () => {
      throw new ScoreError('unsupported-musicxml', 'Move the MusicXML reference to a surviving note or marking before editing.');
    });
    for (const field of removed) field.parentNode!.removeChild(field);
  } else {
    let destination = declared ?? details.at(-1);
    if (!destination) {
      const next = index.measures.find(value => value.partId === measure.partId && value.measureIndex === measure.measureIndex + 1);
      const attributes = attributesAt(measure, offset, next);
      destination = appendElement(attributes, 'staff-details');
      if (staff !== 1) destination.setAttribute('number', String(staff));
      placeDeclaration(attributes, destination);
    }
    const fields = childElements(destination, 'staff-type');
    if (!fields.length) fields.push(orderedChild(destination, 'staff-type', STAFF_DETAILS_ORDER));
    for (const field of fields) replaceText(field, edit.role);
  }
  anchors.restore();
}
