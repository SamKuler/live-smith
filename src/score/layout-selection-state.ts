import { layoutPartChoices, validateLayoutPartSelection } from './layout-selection.js';
import { mapLayoutTargets } from './layouts.js';
import type { ProjectNotation } from './project-notation.js';
import type { ScoreOwnerDocument, ScoreProjectV3 } from './project.js';
import { mapStaffNumber, type ScoreStaffChange } from './staff-structure-types.js';
import type { ScoreLayout, ScoreLayoutPartChoice, ScoreLayoutPartSelection, StoredScoreLayout } from './types.js';

export function layoutSelectionValidator(owner:ScoreOwnerDocument, project?:ProjectNotation) {
  return (selection:ScoreLayoutPartSelection)=>{
    if (owner.version!==3) return validateLayoutPartSelection(owner.xml,selection);
    const node=project!.resolve(selection.partId);
    const source=owner.sources.find(source=>source.id===node.sourceId)!;
    validateLayoutPartSelection(source.document.xml,{...selection,partId:node.localId});
  };
}

export function projectLayoutPartChoices(owner:ScoreProjectV3, project:ProjectNotation):ScoreLayoutPartChoice[] {
  const choices=new Map<string,ScoreLayoutPartChoice[]>();
  const lanes=new Map<string,ScoreLayoutPartChoice>();
  for (const visit of project.visits) {
    let source=choices.get(visit.sourceId);
    if (!source) {
      source=layoutPartChoices(owner.sources.find(s=>s.id===visit.sourceId)!.document.xml);
      choices.set(visit.sourceId,source);
    }
    for (const choice of source) {
      const partId=project.displayId(visit.id,choice.partId)!;
      lanes.set(partId,{...choice,partId});
    }
  }
  return [...lanes.values()];
}

export function visitLayoutScope(layout:Pick<ScoreLayout,'partIds'|'partSelections'>,project:ProjectNotation,occurrence:string,sourceId:string) {
  const parts=project.sourceNativeIndex(sourceId).index.view.parts;
  const display=(id:string)=>project.displayId(occurrence,id);
  const partIds=layout.partIds && parts.filter(p=>layout.partIds!.includes(display(p.id)!)).map(p=>p.id);
  const partSelections=layout.partSelections && parts.flatMap(p=>{
    const selected=layout.partSelections!.find(s=>s.partId===display(p.id));
    return selected?[{...selected,partId:p.id}]:[];
  });
  return {...(partIds && {partIds}),...(partSelections?.length && {partSelections})};
}

/** Carry retained native rows through the ordered staff transaction on every lane of its source. */
export function migrateLayoutStaves(layouts:StoredScoreLayout[], changes:readonly ScoreStaffChange[],
  allParts:readonly string[], localPart:(id:string)=>string|undefined, targetPart:(target:import('./types.js').ScoreLayoutTarget)=>string|undefined) {
  return layouts.flatMap(layout=>{
    if (!layout.partSelections) return [layout];
    const retired=new Set<string>();
    const partSelections=layout.partSelections.flatMap(selection=>{
      const local=localPart(selection.partId);
      let staves=selection.staves;
      for (const change of changes) if (local===change.partId)
        staves=staves.flatMap(row=>{
          const staff=mapStaffNumber(change,row.staff);
          return staff===undefined ? [] : [{...row,staff}];
        });
      if (staves.length) return [{...selection,staves}];
      retired.add(selection.partId);
      return [];
    });
    const {partSelections:_old,...settings}=layout;
    const partIds=retired.size ? (layout.partIds??allParts).filter(id=>!retired.has(id)) : layout.partIds;
    if (partIds && !partIds.length) return [];
    return [mapLayoutTargets({...settings,...(partIds && {partIds}),...(partSelections.length && {partSelections})},
      target=>retired.size && retired.has(targetPart(target)!)?undefined:target)];
  });
}
