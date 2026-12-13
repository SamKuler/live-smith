import { rational } from './rhythm-time.js';
import { layoutTargetKey, type LayoutResolver } from './layout-position.js';
import { Decimal } from 'decimal.js';
import { Validator, type Schema } from '@cfworker/json-schema';
import type { Element } from '@xmldom/xmldom';
import { cloneJsonValue } from '../model/json-clone.js';
import { MAX_MEASURE_SPACING_PERCENT, MAX_SCORE_BLANK_PAGES, MIN_MEASURE_SPACING_PERCENT, ScoreError, type ScoreFrontMatter, type ScoreLayout, type ScoreLayoutEdit, type ScoreLayoutPartSelection, type ScoreLayoutBreak, type ScoreLayoutInput, type ScoreLayoutMeasureRef, type ScoreLayoutRead, type ScoreLayoutRowPosition, type ScoreLayoutTarget, type StoredScoreLayout, type ScorePageSettings, type ScorePageOverride } from './types.js';
import { wordKey, type layoutWordLookup } from './layout-words.js';
import { child, childElements, childText } from './xml.js';

export const FULL_SCORE_LAYOUT_ID = 'full-score';
export const DEFAULT_SCORE_PAGE: ScorePageSettings = {
  paper: 'a4', orientation: 'portrait', margins: {top:15,right:15,bottom:15,left:15}, staffSize:7, systemDistance:12,
};
const paperSizes = { a4:[210,297], a3:[297,420], letter:[215.9,279.4], legal:[215.9,355.6] } as const;
export function scorePageDimensions(page:Pick<ScorePageSettings,'paper'|'orientation'>) {
  const [short,long] = paperSizes[page.paper];
  return page.orientation === 'portrait' ? {width:short,height:long} : {width:long,height:short};
}
export interface ScorePageGeometry extends Pick<ScorePageSettings,'margins'|'staffSize'|'systemDistance'> {
  width:number;
  height:number;
}

/** Use the native scaling for both editor validation and page layout. */
export function scoreMillimetersPerTenth(root:Element):number {
  const defaults = child(root,'defaults'), scaling = defaults && child(defaults,'scaling');
  const mm = Number(scaling && childText(scaling,'millimeters')), tenths = Number(scaling && childText(scaling,'tenths'));
  return Number.isFinite(mm) && mm > 0 && Number.isFinite(tenths) && tenths > 0
    ? mm / tenths : DEFAULT_SCORE_PAGE.staffSize / 40;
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
const frontMatterSchema: Schema = {
  ...fields({cover:{const:true},blankPages:{type:'integer',minimum:1,maximum:MAX_SCORE_BLANK_PAGES}},[]),
  minProperties:1,
};
const frontMatterValidator = new Validator(frontMatterSchema);
export function isScoreFrontMatter(value:unknown):value is ScoreFrontMatter {
  return frontMatterValidator.validate(value).valid;
}
const partId:Schema = {type:'string',minLength:1};
const measureRef = {partId,measureIndex:{type:'integer',minimum:0} as Schema};
const positive:Schema={type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER};
const pageFields = {
  paper: { enum: Object.keys(paperSizes) }, orientation: { enum: ['portrait','landscape'] },
  margins: fields({top:nonnegative,right:nonnegative,bottom:nonnegative,left:nonnegative}),
} satisfies Record<string, Schema>;
const pageOverridesSchema: Schema = { type:'array', minItems:1, items: fields({pageNumber:positive,...pageFields}) };
const pageOverridesValidator = new Validator(pageOverridesSchema);
function uniquePages(pages: ScorePageOverride[]) {
  return new Set(pages.map(row => row.pageNumber)).size === pages.length;
}
/** In a portable score the printed scaling may differ from the native scaling stored with it. */
export function validateLayoutPages(layouts:StoredScoreLayout[], root:Element, onIncompatible?:()=>void) {
  for (const layout of layouts) {
    if (!layout.pageOverrides) continue;
    const defaults = layout.page ?? {...DEFAULT_SCORE_PAGE, staffSize:scoreMillimetersPerTenth(root)*40};
    const accepted = layout.pageOverrides.filter(page => {
      try {
        validateScorePageGeometry({...defaults, ...scorePageDimensions(page), margins:page.margins});
        return true;
      } catch (error) {
        if (!onIncompatible || !(error instanceof ScoreError)) throw error;
        onIncompatible();
        return false;
      }
    });
    if (accepted.length) layout.pageOverrides = accepted;
    else delete layout.pageOverrides;
  }
}
export function isScorePageOverrides(value: unknown): value is ScorePageOverride[] {
  if (!pageOverridesValidator.validate(value).valid) return false;
  const pages = value as ScorePageOverride[];
  return uniquePages(pages) && pages.every(page => {
    const {width, height} = scorePageDimensions(page);
    return page.margins.left + page.margins.right < width && page.margins.top + page.margins.bottom < height;
  });
}
const coordinates={partId,at:{type:'string',maxLength:128,pattern:'^(0|[1-9][0-9]*)(/[1-9][0-9]*)?$'} as Schema,
  zero:fields({ordinal:{type:'integer',minimum:0},count:positive})};
const occurrence={occurrenceId:partId,visit:positive,writtenPass:positive};
const target:Schema={oneOf:[
  fields({...coordinates,kind:{const:'native'}},['kind','at','partId']),
  fields({...coordinates,...occurrence,kind:{const:'occurrence'}},['kind','at','partId','occurrenceId']),
  fields({partId,at:coordinates.at,...occurrence,kind:{const:'visit-space'},role:{const:'async'}},['kind','at','partId','occurrenceId','role']),
  fields({partId,at:coordinates.at,occurrenceId:partId,visit:positive,kind:{const:'visit-space'},role:{enum:['trailing','silent']}},['kind','at','partId','occurrenceId','role']),
  fields({partId,at:coordinates.at,kind:{const:'lane-space'},laneId:partId},['kind','at','partId','laneId']),
]};
function layoutSchema(stored:boolean):Schema {
  const row=(extra:Record<string,Schema>)=>stored?fields({target,...extra}):{oneOf:[fields({target,...extra}),fields({...measureRef,...extra})]};
  return { ...fields({
  id:{type:'string',pattern:'^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$'}, name:{type:'string',minLength:1,maxLength:256,pattern:'\\S'},
  partIds:{type:'array',minItems:1,uniqueItems:true,items:partId},
  partSelections:{type:'array',minItems:1,uniqueItems:true,items:fields({partId,
    staves:{type:'array',minItems:1,uniqueItems:true,items:fields({staff:positive,
      voices:{type:'array',minItems:1,uniqueItems:true,items:{type:'string',minLength:1}}},['staff'])}})},
  hiddenWords:{type:'array',uniqueItems:true,items:fields({sourceId:partId,annotationId:partId},['annotationId'])},
  frontMatter:frontMatterSchema,
  pageOverrides:pageOverridesSchema,
  page:fields({...pageFields,
    staffSize:{type:'number',exclusiveMinimum:0},systemDistance:nonnegative}),
  breaks:{type:'array',items:row({kind:{enum:['system','page']}})},
  measureSpacing:{type:'array',items:row({percent:{type:'integer',minimum:MIN_MEASURE_SPACING_PERCENT,maximum:MAX_MEASURE_SPACING_PERCENT}})},
  multiMeasureRests:fields({splitBefore:{type:'array',items:row({}),uniqueItems:true}}),
},['id','name']), not:{properties:{id:{const:FULL_SCORE_LAYOUT_ID}},anyOf:[{required:['partIds']},{required:['partSelections']},{required:['hiddenWords']}] } };
}
export const SCORE_LAYOUT_SCHEMA = layoutSchema(false), STORED_SCORE_LAYOUT_SCHEMA = layoutSchema(true);
const validator=new Validator({type:'array',items:STORED_SCORE_LAYOUT_SCHEMA});
function invalid(message:string):never { throw new ScoreError('invalid-edit',message); }

/** JSON Schema uniqueItems compares whole objects; part and staff identities must each be unique. */
export function validateLayoutSelectionKeys(layout:Pick<ScoreLayout,'partIds'|'partSelections'>) {
  const parts=new Set<string>();
  for (const selection of layout.partSelections??[]) {
    if (parts.has(selection.partId) || layout.partIds && !layout.partIds.includes(selection.partId))
      invalid('Choose distinct visible parts for staff selection.');
    parts.add(selection.partId);
    if (new Set(selection.staves.map(row=>row.staff)).size!==selection.staves.length)
      invalid('Choose each staff once per part.');
  }
}

export function layoutPartMeasures(root:Element) {
  return new Map(childElements(root,'part').map(part=>[part.getAttribute('id')!,childElements(part,'measure').length]));
}

export function layoutTargetCollections(layout:StoredScoreLayout) {
  return [layout.breaks,layout.measureSpacing,layout.multiMeasureRests?.splitBefore];
}

export function snapshotLayouts(value:unknown, root:Element, word:ReturnType<typeof layoutWordLookup>,resolvePart?:LayoutResolver['partFor'],
  validateSelection?:(selection:ScoreLayoutPartSelection)=>void):StoredScoreLayout[] {
  const layouts = readLayoutMetadata(value,root,word,resolvePart,validateSelection);
  validateLayoutPages(layouts,root);
  return layouts;
}

export function readLayoutMetadata(value:unknown, root:Element, word:ReturnType<typeof layoutWordLookup>,resolvePart?:LayoutResolver['partFor'],
  validateSelection?:(selection:ScoreLayoutPartSelection)=>void):StoredScoreLayout[] {
  if (!validator.validate(value).valid) invalid('Choose valid layout settings.');
  const measures = layoutPartMeasures(root);
  const partFor = resolvePart ?? ((t:ScoreLayoutTarget) => t.kind==='native' && measures.has(t.partId) ? t.partId : undefined);
  const layouts = cloneJsonValue(value as StoredScoreLayout[]), ids = new Set<string>();
  for (const layout of layouts) {
    if (ids.has(layout.id)) invalid('Give each layout a unique ID.');
    ids.add(layout.id);
    if (layout.hiddenWords?.some(ref=>!word(ref))) invalid('Choose a unique text annotation in its source.');
    if (!layout.hiddenWords?.length) delete layout.hiddenWords;
    else layout.hiddenWords.sort((a,b)=>wordKey(a)<wordKey(b)?-1:1);
    if (layout.partIds?.some(id=>!measures.has(id))) invalid('Choose existing parts for the layout.');
    validateLayoutSelectionKeys(layout);
    for (const selection of layout.partSelections??[]) {
      if (!measures.has(selection.partId)) invalid('Choose distinct visible parts for staff selection.');
      selection.staves.sort((a,b)=>a.staff-b.staff);
      for (const row of selection.staves) row.voices?.sort();
      if (!validateSelection) invalid('Choose an existing staff in the source part.');
      validateSelection(selection);
    }
    if (!layout.measureSpacing?.length) delete layout.measureSpacing;
    for (const rows of layoutTargetCollections(layout)) {
      const seen=new Set<string>();
      for (const {target} of rows??[]) {
        const id=partFor(target), key=layoutTargetKey(target);
        if (!id || layout.partIds && !layout.partIds.includes(id) || seen.has(key) || rational(target.at).toFraction()!==target.at ||
            target.zero && target.zero.ordinal>=target.zero.count) invalid('Choose a distinct position in a layout part.');
        seen.add(key);
      }
    }
    if (layout.page) validateScorePageGeometry({...layout.page,...scorePageDimensions(layout.page)});
    if (layout.pageOverrides) {
      if (!uniquePages(layout.pageOverrides)) invalid('Choose each page once.');
      layout.pageOverrides.sort((a,b) => a.pageNumber - b.pageNumber);
    }
  }
  return layouts;
}

export function namedScoreLayout<Row=ScoreLayoutMeasureRef>(layouts:readonly ScoreLayout<Row>[]|undefined,id=FULL_SCORE_LAYOUT_ID):ScoreLayout<Row> {
  const saved=layouts?.find(layout=>layout.id===id);
  if (saved) return cloneJsonValue(saved);
  if (id===FULL_SCORE_LAYOUT_ID) return {id,name:'Full score'};
  return invalid('Choose an existing score layout.');
}

export function editLayouts(layouts:readonly StoredScoreLayout[]|undefined, edits:readonly ScoreLayoutEdit[], root:Element, word:ReturnType<typeof layoutWordLookup>,resolver:LayoutResolver,
  validateSelection?:(selection:ScoreLayoutPartSelection)=>void) {
  const result=new Map((layouts??[]).map(layout=>[layout.id,layout]));
  for (const edit of edits) {
    if (edit.type==='set-layout') {
      const [layout]=snapshotLayouts([acceptScoreLayout(edit.layout,result.get(edit.layout.id),resolver)],root,word,resolver.partFor,validateSelection);
      result.set(layout!.id,layout!);
    } else if (!result.delete(edit.layoutId) && edit.layoutId!==FULL_SCORE_LAYOUT_ID) invalid('Choose an existing score layout.');
  }
  return [...result.values()];
}

export function pruneLayouts(layouts:readonly StoredScoreLayout[], measures:ReadonlyMap<string,number>, word:ReturnType<typeof layoutWordLookup>,partFor:LayoutResolver['partFor']=t=>t.kind==='native' && measures.has(t.partId)?t.partId:undefined):StoredScoreLayout[] {
  return layouts.flatMap(layout=>{
    const partIds=layout.partIds?.filter(id=>measures.has(id));
    if (partIds && !partIds.length) return [];
    const {hiddenWords,partSelections,...settings}=layout, retained=hiddenWords?.filter(ref=>word(ref));
    const selected=partSelections?.filter(part=>measures.has(part.partId));
    return [mapLayoutTargets({...settings,...(partIds && {partIds}),...(selected?.length && {partSelections:selected}),...(retained?.length && {hiddenWords:retained})},t=>partFor(t)?t:undefined)];
  });
}

export function mapLayoutTargets(layout:StoredScoreLayout,move:(t:ScoreLayoutTarget)=>ScoreLayoutTarget|undefined):StoredScoreLayout {
  const {breaks,measureSpacing,multiMeasureRests,...settings}=layout;
  function map<T extends {target:ScoreLayoutTarget}>(rows:readonly T[]) {
    return rows.flatMap(row=>{const target=move(row.target);return target?[{...row,target}]:[];});
  }
  const spacing=measureSpacing && map(measureSpacing);
  return {...settings,...(breaks && {breaks:map(breaks)}),...(spacing?.length && {measureSpacing:spacing}),
    ...(multiMeasureRests && {multiMeasureRests:{splitBefore:map(multiMeasureRests.splitBefore)}})};
}

export function readScoreLayout(stored:StoredScoreLayout,resolver:Pick<LayoutResolver,'locate'>):ScoreLayoutRead {
  const layout=cloneJsonValue(stored), locate=(row:{target:ScoreLayoutTarget})=>resolver.locate(row.target);
  return {layout,positions:{breaks:(layout.breaks??[]).map(locate),splitBefore:(layout.multiMeasureRests?.splitBefore??[]).map(locate),
    ...(layout.measureSpacing?.length && {measureSpacing:layout.measureSpacing.map(locate)})}};
}

export function printScoreLayout({layout,positions}:ScoreLayoutRead):ScoreLayout {
  const {breaks,measureSpacing,multiMeasureRests,...settings}=layout;
  const lines=new Map<string,ScoreLayoutBreak>(), splits=new Map<string,ScoreLayoutMeasureRef>();
  const spacing=new Map<string,ScoreLayoutMeasureRef & {percent:number}>();
  const key=(r:ScoreLayoutRowPosition)=>JSON.stringify([r.partId,r.measureIndex]);
  positions.breaks.forEach((r,i)=>{
    const kind=breaks![i]!.kind;
    if (r.measureIndex!==undefined && (kind==='page' || !lines.has(key(r)))) lines.set(key(r),{partId:r.partId,measureIndex:r.measureIndex,kind});
  });
  for(const r of positions.splitBefore) if(r.measureIndex!==undefined) splits.set(key(r),{partId:r.partId,measureIndex:r.measureIndex});
  // Folded passes share the widest setting until the individual visits are shown again.
  positions.measureSpacing?.forEach((r,i)=>{
    if (r.measureIndex===undefined) return;
    const id=key(r), percent=measureSpacing![i]!.percent, current=spacing.get(id);
    if (!current || percent>current.percent) spacing.set(id,{partId:r.partId,measureIndex:r.measureIndex,percent});
  });
  return {...settings,...(breaks && {breaks:[...lines.values()]}),...(spacing.size && {measureSpacing:[...spacing.values()]}),
    ...(multiMeasureRests && {multiMeasureRests:{splitBefore:[...splits.values()]}})};
}

export function acceptScoreLayout(input:ScoreLayoutInput,previous:StoredScoreLayout|undefined,resolver:Pick<LayoutResolver,'capture'|'locate'>):StoredScoreLayout {
  const {breaks,measureSpacing,multiMeasureRests,...settings}=input;
  function acceptRow(prior:readonly {target:ScoreLayoutTarget}[]|undefined) {
    const keys=new Set(prior?.map(({target})=>layoutTargetKey(target)));
    return (row:ScoreLayoutMeasureRef|{target:ScoreLayoutTarget})=>{
      if (!('target' in row)) return resolver.capture(row);
      if (!keys.has(layoutTargetKey(row.target))) invalid('Keep an existing position or choose a measure.');
      return input.partIds && !input.partIds.includes(resolver.locate(row.target).partId) ? undefined : row.target;
    };
  }
  const line=acceptRow(previous?.breaks), space=acceptRow(previous?.measureSpacing), split=acceptRow(previous?.multiMeasureRests?.splitBefore);
  const spacing=measureSpacing?.flatMap(row=>{
    const target=space(row);return target?[{percent:row.percent,target}]:[];
  });
  return {...settings,...(spacing?.length && {measureSpacing:spacing}),...(breaks && {breaks:breaks.flatMap(row=>{
    const target=line(row);return target?[{kind:row.kind,target}]:[];
  })}),...(multiMeasureRests && {multiMeasureRests:{splitBefore:multiMeasureRests.splitBefore.flatMap(row=>{
    const target=split(row);return target?[{target}]:[];
  })}})};
}
