import type { Document, Element } from '@xmldom/xmldom';
import { uiMessage } from '../i18n/ui-message.js';
import { indexMusicXml, type IndexedScoreMeasure } from './index.js';
import { layoutDisplayStaff, layoutNoteSelected } from './layout-selection.js';
import { projectDefaultStaffLayouts, projectStaffDeclarations } from './layout-selection-declarations.js';
import { projectFineDurations, projectScopedCarriers } from './layout-selection-directions.js';
import { projectedRelationCleanup } from './layout-selection-relations.js';
import { bookmarkTarget, captureReferenceTargets, checkRemovedXmlReferences } from './xml-bookmarks.js';
import { projectPrimaryHarmonies } from './layout-selection-harmony.js';
import { measureDivisions, normalizeMeasureDivisions, restoreInheritedDivisions } from './rhythm-xml.js';
import { appendOrderedNoteChild } from './score-xml-structure.js';
import { staffContexts } from './staff-structure-context.js';
import { filterStaffNotes } from './staff-structure-notes.js';
import { ScoreError, type ScoreLayoutPartSelection } from './types.js';
import { child, childElements, parseMusicXml, replaceText, XML_NAMESPACE } from './xml.js';

function validateAlternatePredecessors(measures:IndexedScoreMeasure[], rows:readonly number[]) {
  let maxStaff=0;
  for (const measure of measures) for (const context of staffContexts(measure)) {
    maxStaff=Math.max(maxStaff,context.staffCount);
    for (const [i,staff] of rows.entries()) {
      if (staff<=context.staffCount && context.staffSetups.get(staff)?.role==='alternate' && rows[i-1]!==staff-1)
        throw new ScoreError('invalid-edit',uiMessage('Part {part}, staff {staff}, measure {measure}, beat {beat}: include the preceding staff for this alternate staff.',
          {part:measure.partId,staff,measure:measure.measureIndex+1,beat:context.at.toFraction()}));
    }
  }
  return maxStaff;
}

/** A project lane keeps native rows even when its current crop contains none of their music. */
export function validateLayoutPartSelection(xml:string, selection:ScoreLayoutPartSelection) {
  const index=indexMusicXml(parseMusicXml(xml,true)), {partId}=selection;
  const rows=selection.staves.map(row=>row.staff).sort((a,b)=>a-b);
  const maxStaff=validateAlternatePredecessors(index.measures.filter(m=>m.partId===partId),rows);
  const used=new Set(index.view.notes.filter(n=>n.partId===partId).map(n=>n.staff));
  for (const staff of rows) if (staff>maxStaff && !used.has(staff))
    throw new ScoreError('invalid-edit',uiMessage('Part {part}: staff {staff} does not exist.',{part:partId,staff}));
}

/** Check references after both whole-part and voice selection have determined the surviving content. */
export function selectionReferenceCheck(root:Element) {
  const anchors=captureReferenceTargets(root), originals=[root,...Array.from(root.getElementsByTagName('*'))];
  const bars=new Map<Element,{part:string;measure:number}>();
  for (const part of childElements(root,'part')) for (const [i,bar] of childElements(part,'measure').entries())
    bars.set(bar,{part:part.getAttribute('id')!,measure:i+1});
  const location=new Map<Element,{part:string;measure:number}>();
  for (const el of originals) {
    const bar=bars.get(el)??(el.parentElement && location.get(el.parentElement));
    if (bar) location.set(el,bar);
  }
  return ()=>{
    for (const [marker,target] of anchors.targets) if (!root.contains(target)) marker.parentNode?.removeChild(marker);
    anchors.restore(new Set(anchors.targets.keys()));
    const fail=(field:Element):never=>{
      const bar=location.get(field), id=field.getAttributeNS(XML_NAMESPACE,'id')??field.getAttribute('id')??field.localName!;
      throw new ScoreError('invalid-edit',bar ? uiMessage('Part {part}, measure {measure}: a MusicXML reference still targets {element}.',
        {...bar,element:id}) : uiMessage('Include the part containing the referenced object {id}.',{id}));
    };
    checkRemovedXmlReferences(root,originals.filter(el=>!el.parentElement && el!==root),new Map(),fail);
    for (const [marker,target] of anchors.targets) if (root.contains(marker) && bookmarkTarget(marker)!==target) fail(target);
  };
}

export function applyStaffVoiceProjection(document:Document, selections:readonly ScoreLayoutPartSelection[],
  checkReferences=selectionReferenceCheck(document.documentElement!)) {
  let index=indexMusicXml(document);
  const layout={partSelections:selections.map(selection=>({...selection,staves:[...selection.staves].sort((a,b)=>a.staff-b.staff)}))};
  const needsGrid=new Set<Element>();
  for (const {view,divisions,chordLeaderId} of index.notes.values()) {
    if (!view.chord || !layoutNoteSelected(layout,view.partId,view.staff,view.voice)) continue;
    const head=index.notes.get(chordLeaderId)!;
    if (head.divisions!==divisions && !layoutNoteSelected(layout,view.partId,head.view.staff,head.view.voice)) needsGrid.add(head.element.parentElement!);
  }
  if (needsGrid.size) {
    for (let i=index.measures.length-1;i>=0;i--) {
      const measure=index.measures[i]!;
      if (!needsGrid.has(measure.element)) continue;
      const next=index.measures[i+1];
      if (next?.partId===measure.partId) restoreInheritedDivisions(next);
      normalizeMeasureDivisions(measure,measureDivisions(measure,[]));
    }
    index=indexMusicXml(document);
  }
  const root=document.documentElement!, cleanup=projectedRelationCleanup(index,root);
  projectFineDurations(index,layout.partSelections);
  for (const selection of layout.partSelections) {
    const {partId,staves}=selection, rows=staves.map(row=>row.staff);
    const measures=index.measures.filter(m=>m.partId===partId);
    const notes=[...index.notes.values()].filter(note=>note.view.partId===partId);
    validateAlternatePredecessors(measures,rows);
    if (!measures.length) continue;
    projectPrimaryHarmonies(measures,rows[0]!);
    const removed=new Set(notes.filter(({view})=>!layoutNoteSelected(layout,partId,view.staff,view.voice)).map(note=>note.view.id));
    projectScopedCarriers(index,measures,selection);
    filterStaffNotes(index,measures,notes,removed,new Map());
    for (const note of notes) {
      if (removed.has(note.view.id)) continue;
      const mapped=layoutDisplayStaff(layout,partId,note.view.staff)!;
      if (mapped!==note.view.staff) replaceText(child(note.element,'staff')??appendOrderedNoteChild(note.element,'staff'),String(mapped));
    }
    projectStaffDeclarations(measures,rows);
  }
  projectDefaultStaffLayouts(root,layout.partSelections);
  cleanup();
  checkReferences();
}
