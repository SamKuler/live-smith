import type { Element } from '@xmldom/xmldom';
import { carryLayoutDirections } from './layout-directions.js';
import { groups } from './part-groups.js';
import { cloneJsonValue } from '../model/json-clone.js';
import { DEFAULT_SCORE_PAGE, namedScoreLayout, scorePageDimensions } from './layouts.js';
import type { ScoreDocumentView, ScoreLayout, ScorePageSettings } from './types.js';
import { appendElement, child, childElements, orderedChild, parseMusicXml, replaceText, serializeMusicXml } from './xml.js';

const header = ['work','movement-number','movement-title','identification','defaults','credit','part-list','part'];
const defaultsOrder = ['scaling','concert-score','page-layout','system-layout','staff-layout','appearance','music-font','word-font','lyric-font','lyric-language'];
const pageOrder = ['page-height','page-width','page-margins'];
const marginOrder = ['left-margin','right-margin','top-margin','bottom-margin'];
const systemOrder = ['system-margins','system-distance','top-system-distance','system-dividers'];
export const LAYOUT_FIELD = 'Live Smith score layouts v1';

function writePage(root:Element,page:ScorePageSettings) {
  const defaults=orderedChild(root,'defaults',header), scaling=orderedChild(defaults,'scaling',defaultsOrder);
  const field=(parent:Element,name:string,value:number,order:string[])=>replaceText(orderedChild(parent,name,order),String(value));
  field(scaling,'millimeters',page.staffSize,['millimeters','tenths']);
  field(scaling,'tenths',40,['millimeters','tenths']);
  const size=scorePageDimensions(page), tenths=(mm:number)=>mm/page.staffSize*40;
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

export function layoutXml(xml:string, layout:ScoreLayout) {
  if (!layout.partIds && !layout.page && !layout.breaks) return xml;
  const document=parseMusicXml(xml,true), root=document.documentElement!, list=child(root,'part-list')!;
  if (layout.partIds) {
    const visible=new Set(layout.partIds);
    carryLayoutDirections(document,visible);
    for (const group of groups(list,true)) if (!group.members.some(id=>visible.has(id))) {
      list.removeChild(group.start); list.removeChild(group.stop);
    }
    for (const element of [...childElements(list,'score-part'),...childElements(root,'part')]) {
      if (!visible.has(element.getAttribute('id')!)) element.parentNode!.removeChild(element);
    }
  }
  if (layout.page) writePage(root,layout.page);
  if (layout.breaks) {
    const marks=new Map(layout.breaks.map(mark=>[JSON.stringify([mark.partId,mark.measureIndex]),mark.kind]));
    for (const part of childElements(root,'part')) for (const [index,measure] of childElements(part,'measure').entries()) {
      const prints=childElements(measure,'print');
      for (const print of prints) {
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
