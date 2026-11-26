import { Decimal } from 'decimal.js';
import { indexMusicXml } from './index.js';
import { measureKey, measureTimeline } from './measure-timeline.js';
import type { Element } from '@xmldom/xmldom';
import { carryLayoutDirections } from './layout-directions.js';
import { groups } from './part-groups.js';
import { cloneJsonValue } from '../model/json-clone.js';
import { DEFAULT_SCORE_PAGE, FULL_SCORE_LAYOUT_ID, namedScoreLayout, scorePageDimensions, scorePageTenths, validateScorePageGeometry } from './layouts.js';
import type { ScoreDocumentView, ScoreLayout, ScoreLayoutBreak, ScorePageSettings } from './types.js';
import { appendElement, child, childElements, childText, orderedChild, parseMusicXml, SCORE_PROJECT_FIELD, replaceText, serializeMusicXml } from './xml.js';

const header = ['work','movement-number','movement-title','identification','defaults','credit','part-list','part'];
const defaultsOrder = ['scaling','concert-score','page-layout','system-layout','staff-layout','appearance','music-font','word-font','lyric-font','lyric-language'];
const pageOrder = ['page-height','page-width','page-margins'];
const marginOrder = ['left-margin','right-margin','top-margin','bottom-margin'];
const printOrder = ['page-layout','system-layout','staff-layout','measure-layout','measure-numbering','part-name-display','part-abbreviation-display'];
const systemOrder = ['system-margins','system-distance','top-system-distance','system-dividers'];
export const LAYOUT_FIELD = 'Live Smith score layouts v1';

export function firstPageMargins(geometry:Element|undefined):Element|undefined {
  return geometry && childElements(geometry,'page-margins').find(margin=>margin.getAttribute('type')!=='even');
}

/** Each first-page field takes its first explicit value in score order. */
export function firstPrintPageFields(parts:readonly Element[]):Map<string,string> {
  const fields=new Map<string,string>();
  function collect(parent:Element|undefined,names:readonly string[]) {
    if (!parent) return;
    for (const name of names) {
      const text=childText(parent,name)?.trim();
      if (!fields.has(name) && text && Number.isFinite(Number(text))) fields.set(name,text);
    }
  }
  for (const part of parts) {
    const measure=child(part,'measure');
    if (!measure) continue;
    for (const print of childElements(measure,'print')) {
      const geometry=child(print,'page-layout');
      collect(geometry,['page-width','page-height']);
      collect(firstPageMargins(geometry),marginOrder);
      collect(child(print,'system-layout'),['system-distance']);
    }
  }
  return fields;
}

function inheritFirstPrintPage(parts:Element[],visible:Set<string>) {
  const retained=parts.filter(part=>visible.has(part.getAttribute('id')!));
  if (!retained.length || retained.length===parts.length) return;
  const source=firstPrintPageFields(parts), existing=firstPrintPageFields(retained);
  const missing=[...source].filter(([name])=>!existing.has(name));
  const measure=child(retained[0]!,'measure');
  if (!missing.length || !measure) return;
  let print=child(measure,'print');
  if (!print) {
    const first=measure.firstChild;
    print=appendElement(measure,'print');
    if (first) measure.insertBefore(print,first);
  }
  for (const [name,text] of missing) {
    if (name==='system-distance') {
      replaceText(orderedChild(orderedChild(print,'system-layout',printOrder),name,systemOrder),text);
    } else {
      const page=orderedChild(print,'page-layout',printOrder);
      if (marginOrder.includes(name)) {
        let margins=firstPageMargins(page);
        if (!margins) {
          const even=child(page,'page-margins');
          margins=appendElement(page,'page-margins');
          margins.setAttribute('type',even?'odd':'both');
        }
        replaceText(orderedChild(margins,name,marginOrder),text);
      } else replaceText(orderedChild(page,name,pageOrder),text);
    }
  }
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
export function projectScoreLayout(view:ScoreDocumentView, layouts:readonly ScoreLayout[]|undefined, layoutId?:string) {
  const layout=namedScoreLayout(layouts,layoutId);
  return {...view,xml:layoutXml(view.xml,layout),layout,page:cloneJsonValue(layout.page??DEFAULT_SCORE_PAGE)};
}

/** Resolve breaks on the complete timeline before removing parts. Multiple marks can share one system. */
export function layoutBreakMeasures(root:Element,layout:ScoreLayout) {
  const result=new Map<string,'system'|'page'>();
  const visible=layout.partIds && new Set(layout.partIds);
  let marks=layout.breaks;
  if (!marks && visible) {
    marks=[];
    for (const part of childElements(root,'part')) for (const [measureIndex,measure] of childElements(part,'measure').entries()) {
      for (const print of childElements(measure,'print')) {
        const kind=print.getAttribute('new-page')==='yes' ? 'page' : print.getAttribute('new-system')==='yes' ? 'system' : undefined;
        if (kind) marks.push({partId:part.getAttribute('id')!,measureIndex,kind});
      }
    }
    if (!marks.some(mark=>!visible.has(mark.partId))) return result;
  }
  if (!marks?.length) return result;
  const index=indexMusicXml(root.ownerDocument!), timeline=measureTimeline(index);
  const firstVisible=new Map<string,string>();
  const positions=new Map<string,string>(), zeroOrdinals=new Map<string,number>();
  for (const measure of index.measures) {
    const key=measureKey(measure.partId,measure.measureIndex);
    const start=timeline.start(measure).toFraction(), group=timeline.groupIndex(measure);
    let zeroOrdinal:number|null=null;
    if (measure.span.equals(0)) {
      const zero=JSON.stringify([measure.partId,group,start]);
      zeroOrdinal=zeroOrdinals.get(zero)??0;
      zeroOrdinals.set(zero,zeroOrdinal+1);
    }
    const position=JSON.stringify([group,start,zeroOrdinal]);
    positions.set(key,position);
    if ((!visible || visible.has(measure.partId)) && !firstVisible.has(position)) firstVisible.set(position,key);
  }
  const positionOf=(mark:ScoreLayoutBreak)=>positions.get(measureKey(mark.partId,mark.measureIndex));
  const retained=new Map<string,'system'|'page'>();
  if (!layout.breaks) for (const mark of marks) {
    const position=positionOf(mark);
    if (position && visible?.has(mark.partId) && retained.get(position)!=='page') retained.set(position,mark.kind);
  }
  for (const mark of marks) {
    const position=positionOf(mark);
    const present=position && retained.get(position);
    if (present==='page' || present===mark.kind) continue;
    const owner=position && firstVisible.get(position);
    if (owner && result.get(owner)!=='page') result.set(owner,mark.kind);
  }
  return result;
}

export function layoutXml(xml:string, layout:ScoreLayout) {
  if (layout.id===FULL_SCORE_LAYOUT_ID && !layout.page && !layout.breaks && !layout.partIds) return xml;
  const document=parseMusicXml(xml,true), root=document.documentElement!, list=child(root,'part-list')!;
  const marks=layoutBreakMeasures(root,layout);
  if (layout.id!==FULL_SCORE_LAYOUT_ID || layout.partIds) {
    takeScoreFields(root,SCORE_PROJECT_FIELD);
    takeScoreFields(root,LAYOUT_FIELD);
  }
  if (layout.partIds) {
    const visible=new Set(layout.partIds);
    if (!layout.page) inheritFirstPrintPage(childElements(root,'part'),visible);
    carryLayoutDirections(document,visible);
    for (const group of groups(list,true)) if (!group.members.some(id=>visible.has(id))) {
      list.removeChild(group.start); list.removeChild(group.stop);
    }
    for (const element of [...childElements(list,'score-part'),...childElements(root,'part')]) {
      if (!visible.has(element.getAttribute('id')!)) element.parentNode!.removeChild(element);
    }
  }
  if (layout.page) {
    writePage(root,layout.page);
    for (const part of childElements(root,'part')) for (const measure of childElements(part,'measure')) {
      for (const print of childElements(measure,'print')) for (const [field,value] of printPageFields(print,layout.page)) {
        replaceText(field,new Decimal(value).toFixed());
      }
    }
  }
  if (layout.breaks || marks.size) {
    for (const part of childElements(root,'part')) for (const [index,measure] of childElements(part,'measure').entries()) {
      const prints=childElements(measure,'print');
      if (layout.breaks) for (const print of prints) {
        print.removeAttribute('new-system'); print.removeAttribute('new-page');
      }
      const kind=marks.get(JSON.stringify([part.getAttribute('id'),index]));
      if (kind) {
        const first=childElements(measure)[0], print=first?.localName==='print' && first.namespaceURI===measure.namespaceURI ? first : appendElement(measure,'print');
        if (first && first!==print) measure.insertBefore(print,first);
        print.setAttribute(kind==='page'?'new-page':'new-system','yes');
      }
    }
  }
  return serializeMusicXml(document);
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
  const empty=(node:Element)=>!node.attributes.length && Array.from(node.childNodes).every(child=>child.nodeType===3 && !child.nodeValue?.trim());
  if (empty(misc)) identification.removeChild(misc);
  if (empty(identification)) root.removeChild(identification);
  return contents;
}
