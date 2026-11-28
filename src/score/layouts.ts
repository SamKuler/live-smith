import { Decimal } from 'decimal.js';
import { Validator, type Schema } from '@cfworker/json-schema';
import type { Element } from '@xmldom/xmldom';
import { cloneJsonValue } from '../model/json-clone.js';
import { ScoreError, type ScoreLayout, type ScoreLayoutEdit, type ScorePageSettings } from './types.js';
import { wordKey, type layoutWordLookup } from './layout-words.js';
import { childElements } from './xml.js';

export const FULL_SCORE_LAYOUT_ID = 'full-score';
export const DEFAULT_SCORE_PAGE: ScorePageSettings = {
  paper: 'a4', orientation: 'portrait', margins: {top:15,right:15,bottom:15,left:15}, staffSize:7, systemDistance:12,
};
const paperSizes = { a4:[210,297], a3:[297,420], letter:[215.9,279.4], legal:[215.9,355.6] } as const;
export function scorePageDimensions(page:ScorePageSettings) {
  const [short,long] = paperSizes[page.paper];
  return page.orientation === 'portrait' ? {width:short,height:long} : {width:long,height:short};
}
export interface ScorePageGeometry extends Pick<ScorePageSettings,'margins'|'staffSize'|'systemDistance'> {
  width:number;
  height:number;
}

/** MusicXML expresses a five-line staff as forty tenths. */
export function scorePageTenths(mm:number,staffSize:number):number {
  return new Decimal(mm).mul(40).div(staffSize).toNumber();
}

export function validateScorePageGeometry(page:ScorePageGeometry) {
  const {width,height,staffSize,margins,systemDistance}=page;
  const lengths=[width,height,...Object.values(margins),systemDistance];
  if (!(Number.isFinite(staffSize) && staffSize>0 && width-margins.left-margins.right>0 && height-margins.top-margins.bottom>=staffSize)
      || !Number.isFinite(width/height) || width/height===0
      || !lengths.every(mm=>{
        if (!Number.isFinite(mm) || mm<0) return false;
        const tenths=scorePageTenths(mm,staffSize);
        return Number.isFinite(tenths) && (mm===0 || tenths>0);
      })) {
    invalid('Choose margins and a staff size that fit the paper.');
  }
}

const nonnegative:Schema = { type:'number', minimum:0 };
const fields = (properties:Record<string,Schema>, required=Object.keys(properties)):Schema =>
  ({type:'object',additionalProperties:false,required,properties});
const partId:Schema = {type:'string',minLength:1};
const measureRef = {partId,measureIndex:{type:'integer',minimum:0} as Schema};
export const SCORE_LAYOUT_SCHEMA:Schema = { ...fields({
  id:{type:'string',pattern:'^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$'}, name:{type:'string',minLength:1,maxLength:256,pattern:'\\S'},
  partIds:{type:'array',minItems:1,uniqueItems:true,items:partId},
  hiddenWords:{type:'array',uniqueItems:true,items:fields({sourceId:partId,annotationId:partId},['annotationId'])},
  page:fields({paper:{enum:Object.keys(paperSizes)},orientation:{enum:['portrait','landscape']},
    margins:fields({top:nonnegative,right:nonnegative,bottom:nonnegative,left:nonnegative}),
    staffSize:{type:'number',exclusiveMinimum:0},systemDistance:nonnegative}),
  breaks:{type:'array',items:fields({...measureRef,kind:{enum:['system','page']}})},
  multiMeasureRests:fields({splitBefore:{type:'array',items:fields(measureRef),uniqueItems:true}}),
},['id','name']), not:{properties:{id:{const:FULL_SCORE_LAYOUT_ID}},anyOf:[{required:['partIds']},{required:['hiddenWords']}] } };
const validator = new Validator({type:'array',items:SCORE_LAYOUT_SCHEMA});
function invalid(message:string):never { throw new ScoreError('invalid-edit',message); }

export function layoutPartMeasures(root:Element) {
  return new Map(childElements(root,'part').map(part=>[part.getAttribute('id')!,childElements(part,'measure').length]));
}

export function snapshotLayouts(value:unknown, measures:ReadonlyMap<string,number>, word:ReturnType<typeof layoutWordLookup>):ScoreLayout[] {
  if (!validator.validate(value).valid) invalid('Choose valid layout settings.');
  const layouts = cloneJsonValue(value as ScoreLayout[]), ids = new Set<string>();
  for (const layout of layouts) {
    if (ids.has(layout.id)) invalid('Give each layout a unique ID.');
    ids.add(layout.id);
    if (layout.hiddenWords?.some(ref=>!word(ref))) invalid('Choose a unique text annotation in its source.');
    if (!layout.hiddenWords?.length) delete layout.hiddenWords;
    else layout.hiddenWords.sort((a,b)=>wordKey(a)<wordKey(b)?-1:1);
    if (layout.partIds?.some(id=>!measures.has(id))) invalid('Choose existing parts for the layout.');
    const seen = new Set<string>();
    for (const mark of layout.breaks ?? []) {
      const key = JSON.stringify([mark.partId,mark.measureIndex]);
      if (seen.has(key) || mark.measureIndex >= (measures.get(mark.partId) ?? 0) || layout.partIds && !layout.partIds.includes(mark.partId)) invalid('Choose a distinct visible measure for each layout break.');
      seen.add(key);
    }
    for (const mark of layout.multiMeasureRests?.splitBefore ?? []) {
      if (mark.measureIndex >= (measures.get(mark.partId) ?? 0) || layout.partIds && !layout.partIds.includes(mark.partId)) invalid('Choose a visible measure for each rest split.');
    }
    if (layout.page) validateScorePageGeometry({...layout.page,...scorePageDimensions(layout.page)});
  }
  return layouts;
}

export function namedScoreLayout(layouts:readonly ScoreLayout[]|undefined,id=FULL_SCORE_LAYOUT_ID):ScoreLayout {
  const saved=layouts?.find(layout=>layout.id===id);
  if (saved) return cloneJsonValue(saved);
  if (id===FULL_SCORE_LAYOUT_ID) return {id,name:'Full score'};
  return invalid('Choose an existing score layout.');
}

export function editLayouts(layouts:readonly ScoreLayout[]|undefined, edits:readonly ScoreLayoutEdit[], measures:ReadonlyMap<string,number>, word:ReturnType<typeof layoutWordLookup>) {
  const result=new Map((layouts??[]).map(layout=>[layout.id,layout]));
  for (const edit of edits) {
    if (edit.type==='set-layout') {
      const [layout]=snapshotLayouts([edit.layout],measures,word);
      result.set(layout!.id,layout!);
    } else if (!result.delete(edit.layoutId) && edit.layoutId!==FULL_SCORE_LAYOUT_ID) invalid('Choose an existing score layout.');
  }
  return [...result.values()];
}

export function pruneLayouts(layouts:readonly ScoreLayout[], measures:ReadonlyMap<string,number>, word:ReturnType<typeof layoutWordLookup>):ScoreLayout[] {
  return layouts.flatMap(layout=>{
    const partIds=layout.partIds?.filter(id=>measures.has(id));
    if (partIds && !partIds.length) return [];
    const breaks=layout.breaks?.filter(mark=>mark.measureIndex<(measures.get(mark.partId)??0));
    const {hiddenWords,...settings}=layout;
    const retained=hiddenWords?.filter(ref=>word(ref));
    return [{...settings,...(retained?.length?{hiddenWords:retained}:{}),...(partIds?{partIds}:{}),...(breaks?{breaks}:{}),...(layout.multiMeasureRests?{multiMeasureRests:{splitBefore:layout.multiMeasureRests.splitBefore.filter(mark=>mark.measureIndex<(measures.get(mark.partId)??0))}}:{})}];
  });
}
