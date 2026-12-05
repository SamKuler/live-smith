import { indexMusicXml } from './index.js';
import { staffContexts } from './staff-structure-context.js';
import { ScoreError, type ScoreLayout, type ScoreLayoutPartChoice } from './types.js';
import { MAX_SCORE_XML_ELEMENTS, parseMusicXml } from './xml.js';

type LayoutParts = Pick<ScoreLayout,'partIds'|'partSelections'>;

function visiblePart(layout:LayoutParts, partId:string) {
  return !layout.partIds || layout.partIds.includes(partId);
}

export function layoutNoteSelected(layout:LayoutParts, partId:string, staff:number, voice:string):boolean {
  if (!visiblePart(layout,partId)) return false;
  const selection=layout.partSelections?.find(part=>part.partId===partId);
  if (!selection) return true;
  const row=selection.staves.find(row=>row.staff===staff);
  return !!row && (!row.voices || row.voices.includes(voice));
}

export function layoutNativeStaff(layout:LayoutParts, partId:string, displayStaff:number):number|undefined {
  if (!visiblePart(layout,partId) || !Number.isSafeInteger(displayStaff) || displayStaff<1) return;
  const selection=layout.partSelections?.find(part=>part.partId===partId);
  if (!selection) return displayStaff;
  return selection.staves.map(row=>row.staff).sort((a,b)=>a-b)[displayStaff-1];
}

export function layoutDisplayStaff(layout:LayoutParts, partId:string, nativeStaff:number):number|undefined {
  if (!visiblePart(layout,partId) || !Number.isSafeInteger(nativeStaff) || nativeStaff<1) return;
  const selection=layout.partSelections?.find(part=>part.partId===partId);
  if (!selection) return nativeStaff;
  if (!selection.staves.some(row=>row.staff===nativeStaff)) return;
  return 1+selection.staves.reduce((count,row)=>count+Number(row.staff<nativeStaff),0);
}

export function layoutPartChoices(xml:string):ScoreLayoutPartChoice[] {
  const index=indexMusicXml(parseMusicXml(xml,true));
  const parts=new Map(index.view.parts.map(part=>[part.id,new Map<number,Set<string>>()]));
  let rowCount=0;
  for (const measure of index.measures) {
    const staves=parts.get(measure.partId)!;
    for (const context of staffContexts(measure)) {
      rowCount+=Math.max(0,context.staffCount-staves.size);
      if (rowCount>MAX_SCORE_XML_ELEMENTS) throw new ScoreError('invalid-musicxml','MusicXML exceeds the document structure limit.');
      for (let staff=staves.size+1;staff<=context.staffCount;staff++) staves.set(staff,new Set());
    }
  }
  for (const {view} of index.notes.values()) {
    const staves=parts.get(view.partId)!;
    const voices=staves.get(view.staff)??new Set<string>();
    voices.add(view.voice);
    staves.set(view.staff,voices);
  }
  return [...parts].map(([partId,rows])=>({partId,staves:[...rows].sort(([a],[b])=>a-b)
    .map(([staff,voices])=>({staff,voices:[...voices].sort()}))}));
}

export { validateLayoutPartSelection } from './layout-selection-xml.js';
