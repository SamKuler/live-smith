import { applyStaffVoiceProjection, selectionReferenceCheck } from './layout-selection-xml.js';
import { planRestRanges, writeRestRanges, type RestStyleBaseline } from './layout-rests.js';
import { materializePartTime } from './measure-structure.js';
import { Decimal } from 'decimal.js';
import { indexMusicXml, type IndexedScoreMeasure } from './index.js';
import { measureKey, measureTimeline } from './measure-timeline.js';
import type { Document, Element, Node } from '@xmldom/xmldom';
import { carryLayoutDirections } from './layout-directions.js';
import { wordKey } from './layout-words.js';
import { groups } from './part-groups.js';
import { cloneJsonValue } from '../model/json-clone.js';
import { uiMessage } from '../i18n/ui-message.js';
import { DEFAULT_SCORE_PAGE, FULL_SCORE_LAYOUT_ID, namedScoreLayout, scorePageDimensions, scorePageTenths, validateScorePageGeometry } from './layouts.js';
import { ScoreError, type ScoreDocumentView, type ScoreLayout, type ScoreLayoutBreak, type ScoreLayoutMeasureRef, type ScoreLayoutWord, type ScorePageSettings } from './types.js';
import { appendElement, child, childElements, childText, orderedChild, parseMusicXml, pruneEmptyScoreMetadata, SCORE_PROJECT_FIELD, SCORE_PERFORMANCE_FIELD, SCORE_NOTATION_FIELD, replaceText, serializeMusicXml } from './xml.js';

const header = ['work','movement-number','movement-title','identification','defaults','credit','part-list','part'];
const defaultsOrder = ['scaling','concert-score','page-layout','system-layout','staff-layout','appearance','music-font','word-font','lyric-font','lyric-language'];
const pageOrder = ['page-height','page-width','page-margins'];
const marginOrder = ['left-margin','right-margin','top-margin','bottom-margin'];
const printOrder = ['page-layout','system-layout','staff-layout','measure-layout','measure-numbering','part-name-display','part-abbreviation-display'];
const systemOrder = ['system-margins','system-distance','top-system-distance','system-dividers'];
export const LAYOUT_FIELD = 'Live Smith score layouts v1';

export function partsInScoreOrder(parts:readonly Element[]):readonly Element[] {
  const root=parts[0]?.ownerDocument?.documentElement;
  const list=root && child(root,'part-list');
  if (!list) return parts;
  const byId=new Map(parts.map(part=>[part.getAttribute('id'),part]));
  return childElements(list,'score-part').flatMap(entry=>{
    const part=byId.get(entry.getAttribute('id'));
    return part ? [part] : [];
  });
}

export function firstPageMargins(geometry:Element|undefined):Element|undefined {
  return geometry && childElements(geometry,'page-margins').find(margin=>margin.getAttribute('type')!=='even');
}

/** Use the first page layout as a unit. Its missing fields inherit the document defaults. */
export function firstPrintPageFields(parts:readonly Element[]):Map<string,string> {
  const fields=new Map<string,string>();
  const prints=(part:Element)=>{
    const measure=child(part,'measure');
    return measure ? childElements(measure,'print') : [];
  };
  const page=partsInScoreOrder(parts).flatMap(prints).map(print=>child(print,'page-layout')).find(value=>value!==undefined);
  function collect(parent:Element|undefined,names:readonly string[]) {
    if (!parent) return;
    for (const name of names) {
      const text=childText(parent,name)?.trim();
      if (!fields.has(name) && text && Number.isFinite(Number(text))) fields.set(name,text);
    }
  }
  for (const part of parts) for (const print of prints(part)) collect(child(print,'system-layout'),['system-distance']);
  collect(page,['page-width','page-height']);
  collect(firstPageMargins(page),marginOrder);
  return fields;
}

export function inheritFirstPrintSystemDistance(distance:string|undefined,parts:readonly Element[]) {
  if (distance===undefined || firstPrintPageFields(parts).has('system-distance')) return;
  const measure=parts[0] && child(parts[0],'measure');
  if (!measure) return;
  const print=child(measure,'print')??leadingPrint(measure);
  replaceText(orderedChild(orderedChild(print,'system-layout',printOrder),'system-distance',systemOrder),distance);
}

/** Only fields owned by whole-layout page controls override a measure's local print settings. */
export function printPageFields(print:Element,page:ScorePageSettings):[Element,number][] {
  const geometry=child(print,'page-layout'), system=child(print,'system-layout'), size=scorePageDimensions(page);
  const fields:[Element,number][]=[];
  function collect(parent:Element|undefined,name:string,mm:number) {
    const element=parent && child(parent,name);
    if (element) fields.push([element,scorePageTenths(mm,page.staffSize)]);
  }
  collect(geometry,'page-width',size.width);
  collect(geometry,'page-height',size.height);
  for (const margin of geometry ? childElements(geometry,'page-margins') : []) {
    for (const side of ['left','right','top','bottom'] as const) collect(margin,side+'-margin',page.margins[side]);
  }
  collect(system,'system-distance',page.systemDistance);
  return fields;
}

function writePage(root:Element,page:ScorePageSettings) {
  const size=scorePageDimensions(page);
  validateScorePageGeometry({...page,...size});
  const defaults=orderedChild(root,'defaults',header), scaling=orderedChild(defaults,'scaling',defaultsOrder);
  const field=(parent:Element,name:string,value:number,order:string[])=>replaceText(orderedChild(parent,name,order),new Decimal(value).toFixed());
  field(scaling,'millimeters',page.staffSize,['millimeters','tenths']);
  field(scaling,'tenths',40,['millimeters','tenths']);
  const tenths=(mm:number)=>scorePageTenths(mm,page.staffSize);
  const geometry=orderedChild(defaults,'page-layout',defaultsOrder);
  field(geometry,'page-height',tenths(size.height),pageOrder);
  field(geometry,'page-width',tenths(size.width),pageOrder);
  const margins=childElements(geometry,'page-margins');
  if (!margins.length) margins.push(appendElement(geometry,'page-margins'));
  for (const margin of margins) for (const side of ['left','right','top','bottom'] as const) field(margin,side+'-margin',tenths(page.margins[side]),marginOrder);
  field(orderedChild(defaults,'system-layout',defaultsOrder),'system-distance',tenths(page.systemDistance),systemOrder);
}

/** Keep the host's canonical IDs when projecting a whole-score view in the browser. */
export function projectScoreLayout(view:ScoreDocumentView, layouts:readonly ScoreLayout[]|undefined, layoutId?:string,restBaseline?:RestStyleBaseline[], wordOrigin?:(id:string)=>ScoreLayoutWord | undefined) {
  const {xml,layout}=projectLayoutXml(view.xml,namedScoreLayout(layouts,layoutId),restBaseline,wordOrigin);
  const {frontMatter:_frontMatter, pageOverrides:_pages, measureSpacing:_spacing, sourceFingerings, noteVelocities, noteReleaseVelocities, soundTieSources, rangeStatusOverrides, soundingPitchOverrides, generatedSymbolIds, ...fields} = view;
  let tieSources = soundTieSources, velocities = noteVelocities, releases = noteReleaseVelocities, references = sourceFingerings, rangeOverrides = rangeStatusOverrides, pitches = soundingPitchOverrides, symbols = generatedSymbolIds;
  if ((references || rangeOverrides || pitches || velocities || releases || tieSources || symbols) && (layout.partIds || layout.partSelections)) {
    const root = parseMusicXml(xml, true).documentElement!;
    const visible = new Set(Array.from(root.getElementsByTagNameNS(null, 'note'), note => note.getAttribute('id')));
    function visibleEntries<T>(records?: Readonly<Record<string,T>>) {
      const entries = records && Object.entries(records).filter(([id]) => visible.has(id));
      return entries?.length ? Object.fromEntries(entries) : undefined;
    }
    velocities = visibleEntries(velocities);
    releases = visibleEntries(releases);
    tieSources = visibleEntries(tieSources);
    references = visibleEntries(references);
    rangeOverrides = visibleEntries(rangeOverrides);
    pitches = visibleEntries(pitches);
    if (symbols) {
      const ids = new Set(Array.from(root.getElementsByTagName('*'), node => node.getAttribute('id')));
      symbols = symbols.filter(id => ids.has(id));
    }
  }
  return cloneJsonValue({...fields, xml, ...(layout.frontMatter && {frontMatter:layout.frontMatter}),
    ...(layout.pageOverrides && {pageOverrides:layout.pageOverrides}),
    ...(layout.measureSpacing?.length && {measureSpacing:layout.measureSpacing}),
    ...(symbols?.length ? {generatedSymbolIds:symbols} : {}), ...(tieSources ? {soundTieSources:tieSources} : {}), ...(velocities ? {noteVelocities:velocities} : {}), ...(releases ? {noteReleaseVelocities:releases} : {}), ...(pitches ? {soundingPitchOverrides:pitches} : {}), ...(rangeOverrides ? {rangeStatusOverrides:rangeOverrides} : {}), ...(references ? {sourceFingerings: references} : {}), layout, page:layout.page??DEFAULT_SCORE_PAGE});
}

function* measurePrints(parts:readonly Element[]) {
  for (const part of parts) {
    const partId=part.getAttribute('id')!;
    for (const [measureIndex,measure] of childElements(part,'measure').entries()) {
      for (const print of childElements(measure,'print')) yield {partId,measureIndex,print};
    }
  }
}

function printBreakKind(print:Element):ScoreLayoutBreak['kind']|undefined {
  if (print.getAttribute('new-page')==='yes') return 'page';
  if (print.getAttribute('new-system')==='yes') return 'system';
}

/** Capture explicit layout addresses in the rendered standard MusicXML body. */
export function printedLayoutBreaks(root:Element):ScoreLayoutBreak[] {
  const breaks:ScoreLayoutBreak[]=[];
  for (const {partId,measureIndex,print} of measurePrints(partsInScoreOrder(childElements(root,'part')))) {
    const kind=printBreakKind(print);
    if (kind) breaks.push({partId,measureIndex,kind});
  }
  return breaks;
}

export interface LayoutPrintOrigin extends ScoreLayoutMeasureRef {
  beat:string;
}

type PrintAnchor = {
  key:string;
  native:string;
  projected:string;
  measure:IndexedScoreMeasure;
  beat:string;
};

/** Resolve print declarations on the complete timeline before removing parts. */
function layoutPrintPlan(root:Element,layout:ScoreLayout,zeroMeasures?:ReadonlySet<Element>,origins?:ReadonlyMap<Element,LayoutPrintOrigin>) {
  const breaks=new Map<string,'system'|'page'>(), pages=new Map<string,Element>();
  const visible=layout.partIds && new Set(layout.partIds);
  const parts=partsInScoreOrder(childElements(root,'part'));
  const inheritsPageLayouts=visible && parts.some(part=>!visible.has(part.getAttribute('id')!));
  const marks:ScoreLayoutBreak[]=[...(layout.breaks??[])];
  const declarations:(ScoreLayoutMeasureRef & {page:Element})[]=[];
  if (visible && (!layout.breaks || inheritsPageLayouts)) {
    for (const {partId,measureIndex,print} of measurePrints(parts)) {
      if (!layout.breaks) {
        const kind=printBreakKind(print);
        if (kind) marks.push({partId,measureIndex,kind});
      }
      const page=inheritsPageLayouts && child(print,'page-layout');
      if (page) declarations.push({partId,measureIndex,page});
    }
  }
  if (!marks.length && !declarations.length) return {breaks,pages};

  const index=indexMusicXml(root.ownerDocument!), timeline=measureTimeline(index);
  const nativeVisible=new Map<string,PrintAnchor>(), projectedVisible=new Map<string,PrintAnchor>();
  const anchors=new Map<string,PrintAnchor>();
  for (const part of parts) {
    const partId=part.getAttribute('id')!;
    const nativeOrdinals=new Map<string,number>(), projectedOrdinals=new Map<string,number>();
    for (const [measureIndex] of childElements(part,'measure').entries()) {
      const key=measureKey(partId,measureIndex), measure=timeline.measureMap.get(key)!;
      const beat=timeline.start(measure).toFraction(), group=timeline.groupIndex(measure);
      const zero=measure.span.equals(0);
      const position=(isZero:boolean,ordinals:Map<string,number>)=>{
        if (!isZero) return JSON.stringify([group,beat,null]);
        const turn=JSON.stringify([group,beat]), ordinal=ordinals.get(turn)??0;
        ordinals.set(turn,ordinal+1);
        return JSON.stringify([group,beat,ordinal]);
      };
      const native=position(zero || !!zeroMeasures?.has(measure.element),nativeOrdinals);
      const projected=position(zero,projectedOrdinals);
      const anchor={key,native,projected,measure,beat};
      anchors.set(key,anchor);
      if (!visible || visible.has(partId)) {
        const earlier=nativeVisible.get(native);
        if (!earlier || earlier.native!==earlier.projected && native===projected) nativeVisible.set(native,anchor);
        if (!projectedVisible.has(projected)) projectedVisible.set(projected,anchor);
      }
    }
  }
  // A visible measure can still be its original zero-length slot after it acquires a forward.
  const visibleAt=(native:string)=>nativeVisible.get(native)??projectedVisible.get(native);
  const originOf=(anchor:PrintAnchor):LayoutPrintOrigin=>origins?.get(anchor.measure.element)??{
    partId:anchor.measure.partId,measureIndex:anchor.measure.measureIndex,beat:anchor.beat,
  };
  const claimed=new Map<string,PrintAnchor>();
  function claimPage(target:PrintAnchor,source:PrintAnchor) {
    const other=claimed.get(target.projected);
    if (other && other.native!==source.native) {
      const origin=originOf(source), prior=originOf(other);
      throw new ScoreError('unsupported-musicxml',uiMessage(
        'Part {part}, measure {measure}: the page boundary at beat {beat} shares a visible measure with part {otherPart}, measure {otherMeasure}.',
        {part:origin.partId,measure:origin.measureIndex+1,beat:origin.beat,otherPart:prior.partId,otherMeasure:prior.measureIndex+1},
      ));
    }
    if (!other) claimed.set(target.projected,source);
  }

  const selected=new Map<string,{target:PrintAnchor; source:PrintAnchor; kind:'system'|'page'; retained:boolean}>();
  for (const mark of marks) {
    const source=anchors.get(measureKey(mark.partId,mark.measureIndex));
    if (!source) continue;
    const first=visibleAt(source.native);
    if (!first) continue;
    const retained=!layout.breaks && !!visible?.has(mark.partId);
    // A named layout's explicit break can stay with its written owner if padding preserved its address.
    const authored=layout.breaks && layout.id!==FULL_SCORE_LAYOUT_ID && source.native===source.projected &&
      (!visible || visible.has(mark.partId));
    const previous=selected.get(source.native);
    if (!previous || previous.kind==='system' && mark.kind==='page' || previous.kind===mark.kind && !previous.retained && retained) {
      selected.set(source.native,{target:retained || authored ? source : first,source,kind:mark.kind,retained});
    }
  }
  for (const {target,source,kind} of selected.values()) {
    if (kind==='page') claimPage(target,source);
    if (kind==='page' || !breaks.has(target.key)) breaks.set(target.key,kind);
  }

  const pageOwners=new Map<string,{anchor:PrintAnchor; page:Element; retained:boolean}>();
  for (const declaration of declarations) {
    const anchor=anchors.get(measureKey(declaration.partId,declaration.measureIndex))!;
    const retained=visible!.has(declaration.partId);
    if (retained) claimPage(anchor,anchor);
    const previous=pageOwners.get(anchor.native);
    if (!previous || retained && !previous.retained) pageOwners.set(anchor.native,{anchor,page:declaration.page,retained});
  }
  for (const {anchor,page,retained} of pageOwners.values()) {
    if (retained) continue;
    const target=selected.get(anchor.native)?.target??visibleAt(anchor.native);
    if (!target) {
      const origin=originOf(anchor);
      throw new ScoreError('unsupported-musicxml',uiMessage(
        'Part {part}, measure {measure}: the page layout at beat {beat} needs a matching visible measure boundary.',
        {part:origin.partId,measure:origin.measureIndex+1,beat:origin.beat},
      ));
    }
    claimPage(target,anchor);
    pages.set(target.key,page);
  }
  return {breaks,pages};
}

export function layoutBreakMeasures(root:Element,layout:ScoreLayout) {
  return layoutPrintPlan(root,layout).breaks;
}

function leadingPrint(measure:Element) {
  const first=childElements(measure)[0];
  if (first?.localName==='print' && first.namespaceURI===measure.namespaceURI) return first;
  const print=appendElement(measure,'print');
  if (first) measure.insertBefore(print,first);
  return print;
}

function copyPageLayout(page:Element,print:Element) {
  const copy=page.cloneNode(true) as Element;
  const declarations=new Set<string>();
  // Extension values can contain qualified names whose bindings were declared on the original ancestors.
  for (let ancestor:Node|null=page;ancestor?.nodeType===1;ancestor=ancestor.parentNode) {
    for (const attribute of Array.from((ancestor as Element).attributes)) {
      if (attribute.namespaceURI!=='http://www.w3.org/2000/xmlns/' || declarations.has(attribute.name)) continue;
      declarations.add(attribute.name);
      const prefix=attribute.prefix ? attribute.localName : null;
      if (!copy.hasAttribute(attribute.name) && print.lookupNamespaceURI(prefix)!==attribute.value) {
        copy.setAttributeNS(attribute.namespaceURI,attribute.name,attribute.value);
      }
    }
  }
  print.insertBefore(copy,print.firstChild);
}

export function layoutXml(xml:string, layout:ScoreLayout, restBaseline?:RestStyleBaseline[],wordOrigin?:((id:string)=>ScoreLayoutWord | undefined)) {
  return projectLayoutXml(xml,layout,restBaseline,wordOrigin).xml;
}

/** The returned addresses refer to the measures in the returned XML. */
export function projectLayoutXml(xml:string, layout:ScoreLayout, restBaseline?:RestStyleBaseline[],wordOrigin?:((id:string)=>ScoreLayoutWord | undefined)) {
  if (layout.id===FULL_SCORE_LAYOUT_ID && !layout.page && !layout.breaks && !layout.partIds && !layout.multiMeasureRests) return {xml,layout};
  const document=parseMusicXml(xml,true);
  const projected=applyLayoutProjection(document,layout,{restBaseline,wordOrigin});
  return {xml:serializeMusicXml(document),layout:projected};
}

/** Follow retained XML measures across materialization, part filtering and excerpt cuts. */
export function followLayoutMeasures<T extends ScoreLayoutMeasureRef>(root:Element,rows:readonly T[]) {
  const byPart=new Map(childElements(root,'part').map(p=>[p.getAttribute('id')!,childElements(p,'measure')]));
  const origins=rows.map(row=>({row,element:byPart.get(row.partId)?.[row.measureIndex]}));
  return ()=>{
    const ranks=new Map(childElements(root,'part').flatMap(p=>childElements(p,'measure').map((e,i)=>[e,i] as const)));
    return origins.flatMap(({row,element})=>{
      const index=element && ranks.get(element);
      return index===undefined ? [] : [{...row,measureIndex:index}];
    });
  };
}

export function applyLayoutProjection(document:Document,layout:ScoreLayout, options:{
  restBaseline?:RestStyleBaseline[]|undefined;
  wordOrigin?:((id:string)=>ScoreLayoutWord|undefined)|undefined;
  zeroMeasures?:ReadonlySet<Element>|undefined;
  printOrigins?:ReadonlyMap<Element,LayoutPrintOrigin>|undefined;
}={}) {
  const root=document.documentElement!, list=child(root,'part-list')!;
  const {restBaseline,wordOrigin}=options;
  let {zeroMeasures}=options;
  const checkReferences=layout.partSelections && selectionReferenceCheck(root);

  if (layout.id!==FULL_SCORE_LAYOUT_ID || layout.partIds) {
    takeScoreFields(root,SCORE_PROJECT_FIELD);
    takeScoreFields(root,SCORE_PERFORMANCE_FIELD);
    takeScoreFields(root,SCORE_NOTATION_FIELD);
    takeScoreFields(root,LAYOUT_FIELD);
  }
  if (layout.hiddenWords?.length) {
    const hidden=new Set(layout.hiddenWords.map(wordKey));
    for (const word of Array.from(root.getElementsByTagNameNS(root.namespaceURI,'words'))) {
      const id=word.getAttribute('id');
      const ref=id && (wordOrigin ? wordOrigin(id) : {annotationId:id});
      if (ref && hidden.has(wordKey(ref))) replaceText(word,'');
    }
  }
  const visible=layout.partIds && new Set(layout.partIds);
  const parts=childElements(root,'part');
  const retained=visible ? parts.filter(part=>visible.has(part.getAttribute('id')!)) : parts;
  const spacing=layout.measureSpacing?.length && visible && retained.length!==parts.length
    ? followLayoutMeasures(root,layout.measureSpacing) : undefined;
  if (visible && retained.length!==parts.length) {
    if (!layout.page) inheritFirstPrintSystemDistance(firstPrintPageFields(parts).get('system-distance'),retained);
    if (!zeroMeasures && (layout.breaks?.length || parts.some(part=>childElements(part,'measure')
      .some(measure=>childElements(measure,'print').some(print=>child(print,'page-layout') ||
        print.getAttribute('new-page')==='yes' || print.getAttribute('new-system')==='yes'))))) {
      zeroMeasures=new Set(indexMusicXml(document).measures.filter(measure=>measure.span.equals(0)).map(measure=>measure.element));
    }
    const breaks=layout.breaks?.length ? followLayoutMeasures(root,layout.breaks) : undefined;
    const splits=layout.multiMeasureRests?.splitBefore.length ? followLayoutMeasures(root,layout.multiMeasureRests.splitBefore) : undefined;
    materializePartTime(undefined,document,retained[0]!.getAttribute('id')!,undefined,true);
    layout={...layout,...(breaks && {breaks:breaks()}),...(splits && {multiMeasureRests:{splitBefore:splits()}})};
    carryLayoutDirections(document,visible);
  }
  const {breaks:marks,pages}=layoutPrintPlan(root,layout,zeroMeasures,options.printOrigins);
  if (layout.breaks || marks.size || pages.size) {
    for (const part of retained) for (const [index,measure] of childElements(part,'measure').entries()) {
      const key=measureKey(part.getAttribute('id')!,index);
      const kind=marks.get(key), page=pages.get(key);
      let print:Element|undefined;
      if (layout.breaks || marks.size) {
        const prints=childElements(measure,'print'), flag=kind==='page'?'new-page':'new-system';
        const retained=!layout.breaks && kind ? prints.find(print=>print.getAttribute(flag)==='yes') : undefined;
        for (const print of prints) {
          for (const flag of ['new-system','new-page'])
            if (layout.breaks || print.getAttribute(flag)==='yes') print.removeAttribute(flag);
        }
        if (kind) {
          print=retained??leadingPrint(measure);
          print.setAttribute(flag,'yes');
        }
      }
      if (page) copyPageLayout(page,print??leadingPrint(measure));
    }
  }
  if (visible) {
    for (const group of groups(list,true)) if (!group.members.some(id=>visible.has(id))) {
      list.removeChild(group.start); list.removeChild(group.stop);
    }
    for (const element of [...childElements(list,'score-part'),...childElements(root,'part')]) {
      if (!visible.has(element.getAttribute('id')!)) element.parentNode!.removeChild(element);
    }
  }
  if (layout.partSelections) applyStaffVoiceProjection(document,layout.partSelections,checkReferences);
  if (layout.page) {
    writePage(root,layout.page);
    for (const part of retained) for (const measure of childElements(part,'measure')) {
      for (const print of childElements(measure,'print')) for (const [field,value] of printPageFields(print,layout.page)) {
        replaceText(field,new Decimal(value).toFixed());
      }
    }
  }
  if (layout.multiMeasureRests) {
    const index=indexMusicXml(document);
    writeRestRanges(index,planRestRanges(index,layout.multiMeasureRests),restBaseline);
  }
  return spacing ? {...layout,measureSpacing:spacing()} : layout;
}

export function writeScoreField(root:Element,name:string,text:string) {
  const identification=orderedChild(root,'identification',header);
  const misc=orderedChild(identification,'miscellaneous',['creator','rights','encoding','source','relation','miscellaneous']);
  appendElement(misc,'miscellaneous-field',text).setAttribute('name',name);
}

export function takeScoreFields(root:Element,name:string):string[] {
  const identification=child(root,'identification'), misc=identification && child(identification,'miscellaneous');
  if (!identification || !misc) return [];
  const fields=childElements(misc,'miscellaneous-field').filter(element=>element.getAttribute('name')===name);
  if (!fields.length) return [];
  const contents=fields.map(field=>field.textContent??'');
  for (const field of fields) misc.removeChild(field);
  pruneEmptyScoreMetadata(root);
  return contents;
}

export { pruneEmptyScoreMetadata } from './xml.js';
