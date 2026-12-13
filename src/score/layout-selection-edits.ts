import { checkEditScope, type EditScope, type LayoutScope } from './layout-edit-scope.js';
import { voiceDirectionContext } from './voice-exchange-directions.js';
import { pitchPosition } from './layout-pitch-edits.js';
import type { ProjectNotation } from './project-notation.js';
import { indexMusicXml } from './index.js';
import { isClockMeter } from './meter-scope.js';
import { layoutDisplayStaff, layoutNativeStaff, layoutNoteSelected } from './layout-selection.js';
import { mapNotationEdit } from './notation-edit-addresses.js';
import { ScoreError, type ScoreEdit, type ScoreEditFeedback } from './types.js';
import { parseMusicXml } from './xml.js';

type Position={partId:string;staff?:number|null;voice?:string|null;measureIndex?:number;offset?:string};
export function nativeLayoutPosition<T extends Position>(layout:LayoutScope,point:T):T {
  if (layout.partIds && !layout.partIds.includes(point.partId)) throw new ScoreError('invalid-edit','Choose a visible score part.');
  if (point.staff==null) return point;
  const staff=layoutNativeStaff(layout,point.partId,point.staff);
  if (staff===undefined || point.voice!=null && !layoutNoteSelected(layout,point.partId,staff,point.voice))
    throw new ScoreError('invalid-edit','Choose a visible staff and voice in this layout.');
  return {...point,staff};
}

export type LayoutRoutedEdit=ScoreEdit & {layoutScope?:EditScope};

/** Resolve the actual carrier after a chord or voice has been projected onto fewer staves. */
export function checkLayoutAnnotation(scope:EditScope,index:ReturnType<typeof indexMusicXml>,id:string) {
  const mark=index.annotations.annotations.find(e=>e.view.id===id)?.view;
  if (mark?.kind==='figured-bass') {
    const {partId,staff,voice}=index.notes.get(mark.noteId)!.view;
    checkEditScope(scope,layout=>{
      if (!layoutNoteSelected(layout,partId,staff,voice))
        throw new ScoreError('invalid-edit','Choose a visible staff and voice in this layout.');
    });
    return;
  }
  const ids=new Set([id]);
  if (mark && 'endpoints' in mark) for (const end of mark.endpoints) if (end.directionId) ids.add(end.directionId);
  if (mark && 'directionId' in mark) ids.add(mark.directionId);
  if (mark?.kind==='dynamics' && mark.owner.kind==='direction') ids.add(mark.owner.directionId);
  const carriers=index.annotations.directions.filter(d=>ids.has(d.view.id) && d.view.position.staff===null && d.view.position.voice!==null);
  if (!carriers.length) return;
  const {staffOwners}=voiceDirectionContext(index);
  const targets=carriers.map(d=>({partId:d.view.position.partId,voice:d.view.position.voice!,owners:staffOwners.get(d)}));
  checkEditScope(scope,layout=>{
    for (const {partId,voice,owners} of targets) {
      const part=layout.partSelections?.find(s=>s.partId===partId);
      if (part && !part.staves.some(row=>(!owners?.size || owners.has(row.staff)) && layoutNoteSelected(layout,partId,row.staff,voice)))
        throw new ScoreError('invalid-edit','Choose a visible staff and voice in this layout.');
    }
  });
}

function identities(xml:string) {
  const doc=parseMusicXml(xml,true);
  const ids=new Set<string>();
  for (const el of Array.from(doc.getElementsByTagName('*'))) {
    const id=el.getAttribute('id');
    if (id && !(el.localName==='time' && isClockMeter(el))) ids.add(id);
  }
  return {doc,ids};
}

export function layoutEditAddresses(layout:LayoutScope,visibleXml:string,ownerXml:string,project?:ProjectNotation) {
  const visible=identities(visibleXml), owner=identities(ownerXml);
  let full:ReturnType<typeof indexMusicXml>|undefined;
  function identity(id:string) {
    if (!visible.ids.has(id) || !(project ? project.sourceNode(id) : owner.ids.has(id))) throw new ScoreError('invalid-edit','Choose an editable item in this layout.');
    return id;
  }
  function position<T extends Position>(p:T,entry=false) {
    const result=nativeLayoutPosition(layout,p);
    if (result.staff!=null && result.measureIndex!==undefined && result.offset!==undefined && layout.partSelections?.some(s=>s.partId===p.partId)) {
      full??=indexMusicXml(owner.doc);
      const ctx=pitchPosition(full,{partId:result.partId,measureIndex:result.measureIndex,offset:result.offset,staff:result.staff},entry);
      if (result.staff>ctx.staffCount)
        throw new ScoreError('invalid-edit','Choose an existing staff in the source part.');
    }
    return result;
  }
  function edit(e:ScoreEdit) {
    const staffMeter=e.type==='set-time-signature' && e.scope==='staff' ||
      e.type==='move-declaration' && e.position.staff!==null && visible.doc.getElementById(e.declarationId)?.localName==='time';
    if (e.type==='swap-voices') for (const point of e.range.staves) for (const voice of e.voices) position({...point,voice});
    let voiceOnly=false;
    const mapped=mapNotationEdit(e,identity,p=>{
      // Staff meters validate the native staff after resolving a closing beat to the next downbeat.
      if (staffMeter) return nativeLayoutPosition(layout,p);
      if ('staff' in p && p.staff===null && 'voice' in p && typeof p.voice==='string') voiceOnly=true;
      return position(p,e.type==='insert-event'||e.type==='create-tuplet');
    });
    if (layout.partSelections || mapped.type==='transform-events' || voiceOnly) {
      const routed:LayoutRoutedEdit={...mapped,layoutScope:{...(layout.partIds && {partIds:layout.partIds}),...(layout.partSelections && {partSelections:layout.partSelections})}};
      return routed;
    }
    return mapped;
  }
  return {identity,position,edit};
}

/** Keep acknowledgement semantics for commands that leave the existing selection alone. */
export function layoutEditFeedback<T extends Partial<ScoreEditFeedback>>(result:T,layout:LayoutScope,viewXml:string):T {
  const {cursor,selection,annotationSelection,declarationSelection,tupletSelection,...other}=result;
  const {ids}=identities(viewXml);
  const staff=cursor && layoutDisplayStaff(layout,cursor.partId,cursor.staff);
  return {...other,...(selection && {selection:selection.filter(id=>ids.has(id))}),
    ...(cursor && staff!==undefined && layoutNoteSelected(layout,cursor.partId,cursor.staff,cursor.voice) && {cursor:{...cursor,staff}}),
    ...(annotationSelection && ids.has(annotationSelection) && {annotationSelection}),
    ...(declarationSelection && ids.has(declarationSelection) && {declarationSelection}),
    ...(tupletSelection && ids.has(tupletSelection) && {tupletSelection})} as T;
}
