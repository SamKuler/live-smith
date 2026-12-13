import { rational } from './rhythm-time.js';
import type { ScoreEdit, ScoreTransformTarget } from './types.js';

type PartPosition=<T extends {partId:string}>(display:T)=>T;
type MeasurePosition=<T extends {partId:string;measureIndex:number;offset:string}>(display:T)=>T;

/** Visit the typed operands of an admitted command before applying it in the destination score. */
export function mapNotationEdit(edit:ScoreEdit,local:(id:string)=>string,position:PartPosition,
  declaration:MeasurePosition=position, transformTarget:(target:ScoreTransformTarget)=>ScoreTransformTarget=position,
  splitOffset:(offset:string)=>string=offset=>offset):ScoreEdit {
  const instrument = <T extends {instrumentId?:string}>(item:T):T => item.instrumentId !== undefined ? {...item,instrumentId:local(item.instrumentId)} : item;
  switch (edit.type) {
    case 'swap-voices': return { ...edit, range: {
      start: declaration(edit.range.start), end: declaration(edit.range.end),
      staves:edit.range.staves.map(staff=>position(staff)),
    } };
    case 'set-staff-tuning': return { ...edit, position: declaration(edit.position) };
    case 'add-staff': case 'delete-staff': case 'insert-measures': case 'delete-part': return position(edit);
    case 'add-part': position({partId:edit.referencePartId}); return edit;
    case 'reorder-parts': return edit;
    case 'set-instrument-change': case 'set-staff-role': return {...edit,position:position(edit.position)};
    case 'insert-time': case 'remove-time': return {...edit,position:position(edit.position)};
    case 'delete-events': return {...edit,noteIds:edit.noteIds.map(id=>local(id))};
    case 'flow-lyrics': return {...edit,target:edit.target.kind==='voice'?{...edit.target,position:position(edit.target.position)}:
      {...edit.target,noteIds:edit.target.noteIds.map(id=>local(id))}};
    case 'set-part-range': case 'set-part-name': case 'set-part-abbreviation': return position(edit);
    case 'set-time-signature': case 'set-clef': case 'set-key-signature': {
      const positioned = edit.type === 'set-time-signature' && edit.scope !== 'staff' && typeof edit.pickup === 'string'
        ? { ...edit, pickup: rational(edit.pickup).toFraction() } : edit;
      return { ...declaration(positioned), ...(edit.declarationId ? { declarationId: local(edit.declarationId) } : {}) };
    }
    case 'delete-declaration': return { ...edit, declarationId:local(edit.declarationId) };
    case 'move-declaration': return { ...edit, declarationId:local(edit.declarationId), position:declaration(edit.position) };
    case 'set-beaming': return { ...edit, noteIds: edit.noteIds.map(id => local(id)), change: 'beforeNoteId' in edit.change
      ? { ...edit.change, beforeNoteId: local(edit.change.beforeNoteId) } : edit.change };
    case 'split-voices': case 'merge-voices': case 'split-staves': case 'merge-staves':
    case 'retrograde-events': case 'scale-rhythm': case 'set-duration': return { ...edit, noteIds: edit.noteIds.map(id => local(id)) };
    case 'edit-tuplet': return { ...edit, tupletId:local(edit.tupletId) };
    case 'set-pitch': case 'set-tab': return instrument({ ...edit, noteId:local(edit.noteId) });
    case 'set-unpitched': return {...edit,noteId:local(edit.noteId),input:instrument(edit.input)};
    case 'add-chord-note': return {...edit,noteId:local(edit.noteId),input:instrument(edit.input)};
    case 'insert-event': return {...edit,position:position(edit.position),content:edit.content.kind === 'rest' ? edit.content : {...edit.content,notes:edit.content.notes.map(instrument)}};
    case 'create-tuplet': return { ...edit, position: position(edit.position) };
    case 'transform-events': {
      const noteIds = [...new Set(edit.noteIds.map(id => local(id)))], anchorNoteId = local(edit.anchorNoteId);
      const target = transformTarget(edit.target);
      return { ...edit, noteIds, anchorNoteId, target,
        ...(edit.lanes ? { lanes: edit.lanes.map(({ from, to }) => ({ from: position(from), to: instrument(position(to)) })) } : {}) };
    }
    case 'split-event': return { ...edit, noteId:local(edit.noteId), offset:splitOffset(edit.offset) };
    case 'insert-annotation': {
      const a = edit.annotation;
      if ('noteId' in a) return {...edit,annotation:{...a,noteId:local(a.noteId)}};
      if ('startNoteId' in a) return { ...edit, annotation: { ...a, startNoteId: local(a.startNoteId), endNoteId: local(a.endNoteId) } };
      if (a.kind === 'ending') return {...edit,annotation:{...a,start:position(a.start),end:position(a.end)}};
      if ('start' in a) return { ...edit, annotation: { ...a, start: position(a.start), end: position(a.end) } };
      if (a.kind === 'barline' || a.kind === 'repeat') return {...edit,annotation:{...a,position:position(a.position)}};
      if (a.kind === 'harmony') return { ...edit, annotation: { ...a, position: position(a.position) } };
      return { ...edit, annotation: { ...a, position: position(a.position) } };
    }
    case 'update-annotation': {
      const annotationId = local(edit.annotationId), change = edit.change;
      if ((change.kind==='note-mark' || change.kind==='grace') && change.noteId) return {...edit,annotationId,change:{...change,noteId:local(change.noteId)}};
      if ((change.kind==='barline' || change.kind==='repeat') && change.position) return {...edit,annotationId,change:{...change,position:position(change.position)}};
      if (change.kind==='navigation' && change.position) return {...edit,annotationId,change:{...change,position:position(change.position)}};
      if (change.kind==='ending') return {...edit,annotationId,change:{...change,...(change.start?{start:position(change.start)}:{}),...(change.end?{end:position(change.end)}:{})}};
      if ('startNoteId' in change || 'endNoteId' in change) return { ...edit, annotationId, change: { ...change,
        ...(change.startNoteId ? { startNoteId: local(change.startNoteId) } : {}), ...(change.endNoteId ? { endNoteId: local(change.endNoteId) } : {}) } };
      if (change.kind === 'wedge' || change.kind==='octave-shift' || change.kind==='pedal') return { ...edit, annotationId, change: { ...change,
        ...(change.start ? { start: position(change.start) } : {}), ...(change.end ? { end: position(change.end) } : {}) } };
      return { ...edit, annotationId };
    }
    case 'delete-annotation': return { ...edit, annotationId: local(edit.annotationId) };
    case 'update-direction': return { ...edit, directionId: local(edit.directionId), ...(edit.position ? { position: position(edit.position) } : {}) };
    case 'delete-direction': return { ...edit, directionId: local(edit.directionId) };
    case 'move-harmony': return { ...edit, harmonyId: local(edit.harmonyId), position: position(edit.position) };
    case 'resolve-annotation-span': return { ...edit, startEndpointId: local(edit.startEndpointId), endEndpointId: local(edit.endEndpointId), continueEndpointIds: edit.continueEndpointIds.map(id => local(id)) };
    case 'delete-annotation-endpoint': return { ...edit, endpointId: local(edit.endpointId) };
    default: return { ...edit, noteId: local(edit.noteId) };
  }
}
