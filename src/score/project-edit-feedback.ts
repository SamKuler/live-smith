import Fraction from 'fraction.js';
import { figuredBassRoom } from './figured-bass.js';
import type { LeafEditFeedback } from './rhythm-edit.js';
import type { ProjectEditSource } from './project-edit-source.js';
import type { ProjectNode, ProjectNotation } from './project-notation.js';
import { ScoreError, type ScoreEdit, type ScoreEditFeedback } from './types.js';

export interface RoutedEdit {
  edit: ScoreEdit & { requestedTabString?: number };
  views: { occurrence: string; order: number; member?: number; durationNote?: string; noteTarget?: ProjectNode; fragments?:string[]; traversal?: number }[];
  executed?: true;
  feedback?: LeafEditFeedback;
}

/** A column duration also sets the onset of every later column on that attack. */
function checkFigureWindow(projection:ProjectNotation, sourceId:string, visit:RoutedEdit['views'][number], id:string, offset?:Fraction) {
  const {index} = projection.sourceNativeIndex(sourceId);
  const marks = index.annotations.annotations;
  const mark = marks.find(a=>a.view.id===id);
  if (mark?.view.kind!=='figured-bass') return;
  const {noteId}=mark.view;
  if (offset && new Fraction(mark.view.at).sub(mark.note!.view.at).compare(offset)<0)
    throw new ScoreError('invalid-edit','Open the score source to edit this projected symbol.');
  if (visit.traversal===undefined) return;
  const last=marks.findLast(a=>a.view.kind==='figured-bass' && a.view.noteId===noteId)!.view;
  const {partId,measureIndex}=last.position, part=projection.displayId(visit.occurrence,partId,visit.traversal);
  const duration=last.kind==='figured-bass' && last.duration
    ? last.duration : figuredBassRoom(index,mark.note!).sub(new Fraction(last.at).sub(mark.note!.view.at));
  const end=new Fraction(last.position.offset).add(duration);
  if (!part || !projection.displayId(visit.occurrence,last.id,visit.traversal,true) ||
      !projection.measures.display(visit.occurrence,part,measureIndex,end.toFraction(),visit.traversal))
    throw new ScoreError('invalid-edit','Open the score source to edit this projected symbol.');
}

/** Validate native writes against every initiating visit's original half-open source window. */
export function acceptProjectFeedback(projection: ProjectNotation, sourceId: string, operation: RoutedEdit, feedback: LeafEditFeedback) {
  for (const view of operation.views) {
    if (view.traversal === undefined) continue;
    const edit=operation.edit;
    if (edit.type==='delete-annotation' || edit.type==='update-annotation' && edit.change.kind==='figured-bass' && edit.change.duration!==undefined)
      checkFigureWindow(projection,sourceId,view,edit.annotationId);
    // Removing an opening meter earlier in this batch can expose a previous bar's closing declaration.
    const id = feedback.declarationSelection;
    if (id && operation.edit.type === 'set-time-signature' && operation.edit.scope === 'staff') {
      const display = projection.displayId(view.occurrence,id,view.traversal,true);
      if ((!display || projection.sourceNode(display)?.localId !== id) && projection.sourceDeclarations(sourceId).some(d => d.view.id === id))
        throw new ScoreError('invalid-edit','Open the score source to edit this projected symbol.');
    }
    for (const position of feedback.overwriteMarkPositions ?? []) {
      const part = projection.displayId(view.occurrence,position.partId,view.traversal);
      const source = projection.sourceClock(sourceId).locate(position.partId,new Fraction(position.at));
      if (!part || source.kind !== 'measure' || !projection.measures.display(view.occurrence,part,source.measure.measureIndex,source.offset.toFraction(),view.traversal,false))
        throw new ScoreError('invalid-edit','Open the original score source to overwrite a marking outside this visible interval.');
    }
  }
  operation.feedback = feedback;
}

export function projectedFeedback(projection: ProjectNotation, edits: Map<string, RoutedEdit[]>, leaves: ReadonlyMap<string, ProjectEditSource>): Partial<ScoreEditFeedback> {
  const feedback = [...edits.entries()].flatMap(([sourceId,operations]) => operations.flatMap(operation => operation.views.flatMap(view => {
    const result: LeafEditFeedback | undefined = view.durationNote ? operation.feedback?.byOriginalNote?.get(view.durationNote) : operation.feedback;
    return result ? [{ ...view, sourceId, operation, feedback: result, command: operation.edit }] : [];
  }))).sort((a, b) => a.order - b.order || (a.member ?? 0) - (b.member ?? 0));
  if (!feedback.length) return {};
  const selection = new Set<string>();
  const chordSelections = new Map<RoutedEdit, Set<string>>();
  let cursor: ScoreEditFeedback['cursor'], annotationSelection: string | undefined, declarationSelection: string | undefined, tupletSelection: string | undefined;
  let previousRetainedTarget: boolean | undefined;
  for (const entry of feedback) {
    const retained = entry.feedback.retainsNoteTarget === true;
    if (entry.command.type === 'set-staff-tuning' || previousRetainedTarget !== undefined && previousRetainedTarget !== retained) {
      selection.clear();
      cursor = undefined;
    }
    previousRetainedTarget = retained;
    const display = (id: string) => projection.displayId(entry.occurrence, id, entry.traversal);
    // The same created chord can be selected again from a second visit after a tuning edit.
    const visits = entry.command.type === 'add-chord-note' && entry.operation.views.length > 1
      ? chordSelections.get(entry.operation) ?? new Set<string>() : undefined;
    const select = (id: string) => { selection.add(id); visits?.add(id); };
    if (visits) {
      for (const id of visits) selection.add(id);
      chordSelections.set(entry.operation, visits);
    }
    if (entry.command.type === 'add-chord-note' && entry.noteTarget) {
      const member = leaves.get(entry.sourceId)!.chordMemberAt(entry.feedback.selection,entry.noteTarget);
      const visible = member && projection.displayNoteAt(entry.occurrence,entry.traversal,member.id,member.offset);
      if (visible) select(visible);
    } else for (const id of entry.feedback.selection) {
      const target = entry.noteTarget && 'noteId' in entry.command && id === entry.command.noteId ? entry.noteTarget : undefined;
      if (target) {
        const member = leaves.get(entry.sourceId)!.noteMember(target);
        const visible = member && projection.displayNoteAt(entry.occurrence,entry.traversal,member.id,member.offset);
        if (visible) select(visible);
        continue;
      }
      const surviving=entry.fragments?.filter(fragment=>projection.sourceNode(fragment)?.localId===id);
      if (surviving?.length) {
        for (const fragment of surviving) select(fragment);
        continue;
      }
      const visible = display(id);
      if (visible) select(visible);
    }
    const pos = entry.feedback.cursor, partId = pos && display(pos.partId);
    const location = pos && partId ? projection.measures.display(entry.occurrence, partId, pos.measureIndex, pos.offset, entry.traversal) : undefined;
    if (pos && partId && location) cursor = { ...pos, partId, ...location };
    const selected=entry.feedback.annotationSelection;
    const symbol=entry.command.type==='insert-annotation'?entry.command.annotation.kind:entry.command.type==='update-annotation'?entry.command.change.kind:undefined;
    if (selected && symbol==='figured-bass' && (entry.traversal!==undefined || entry.fragments?.length)) {
      if (entry.noteTarget || entry.command.type==='update-annotation' && entry.command.change.kind==='figured-bass' && entry.command.change.duration!==undefined)
        checkFigureWindow(projection,entry.sourceId,entry,selected,entry.noteTarget && leaves.get(entry.sourceId)!.noteMember(entry.noteTarget)?.offset);
    }
    if(selected && entry.traversal!==undefined && (symbol==='navigation' || symbol==='repeat' || symbol==='ending')
      && !projection.displayId(entry.occurrence,selected,entry.traversal,true))
      throw new ScoreError('invalid-edit','Open the original score source to edit navigation that changes this written visit.');
    annotationSelection = selected && display(selected);
    tupletSelection = entry.feedback.tupletSelection && display(entry.feedback.tupletSelection);
    declarationSelection = entry.feedback.declarationSelection && projection.displayId(entry.occurrence,entry.feedback.declarationSelection,entry.traversal,true);
    if (annotationSelection || declarationSelection) { selection.clear(); cursor = undefined; }
    if (tupletSelection) selection.clear();
  }
  return { selection: [...selection], ...(declarationSelection ? { declarationSelection } : {}), ...(cursor ? { cursor } : {}), ...(annotationSelection ? { annotationSelection } : {}), ...(tupletSelection ? { tupletSelection } : {}) };
}
