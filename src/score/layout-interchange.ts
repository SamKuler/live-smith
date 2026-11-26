import { XMLSerializer, type Element } from '@xmldom/xmldom';
import { layoutBreakMeasures, printPageFields } from './layout-xml.js';
import type { ScoreLayout } from './types.js';
import { child, childElements, parseMusicXml, replaceText, directText, serializeMusicXml } from './xml.js';

/** Only engraving fields overwritten by a full-score export need a portable baseline. */
interface PrintBaseline {
  partId:string;
  measureIndex:number;
  inserted:boolean;
  flags: { index:number; page:string|null; system:string|null }[];
}
interface LayoutBaseline {
  defaults?:string|null;
  prints?:PrintBaseline[];
  localPage?:{partId:string;measureIndex:number;printIndex:number;values:string[]}[];
}

export function captureLayoutBaseline(xml:string,layout:ScoreLayout):LayoutBaseline|undefined {
  if (!layout.page && !layout.breaks) return;
  const root=parseMusicXml(xml,true).documentElement!;
  const baseline:LayoutBaseline={};
  if (layout.page) {
    const defaults=child(root,'defaults');
    baseline.defaults=defaults ? new XMLSerializer().serializeToString(defaults) : null;
    for (const part of childElements(root,'part')) for (const [measureIndex,measure] of childElements(part,'measure').entries()) {
      for (const [printIndex,print] of childElements(measure,'print').entries()) {
        const values=printPageFields(print,layout.page).map(([field])=>directText(field));
        if (values.length) (baseline.localPage??=[]).push({partId:part.getAttribute('id')!,measureIndex,printIndex,values});
      }
    }
  }
  if (layout.breaks) {
    const breaks=layoutBreakMeasures(root,layout);
    baseline.prints=[];
    for (const part of childElements(root,'part')) for (const [measureIndex,measure] of childElements(part,'measure').entries()) {
      const partId=part.getAttribute('id')!;
      const flags=childElements(measure,'print').flatMap((print,index)=>{
        const page=print.getAttribute('new-page'), system=print.getAttribute('new-system');
        return page!==null || system!==null ? [{index,page,system}] : [];
      });
      const first=childElements(measure)[0];
      const inserted=breaks.has(JSON.stringify([partId,measureIndex])) && (first?.localName!=='print' || first.namespaceURI!==measure.namespaceURI);
      if (flags.length || inserted) baseline.prints.push({partId,measureIndex,inserted,flags});
    }
  }
  return baseline;
}

/** The caller checks that reapplying the authored layout reproduces the imported standard body. */
export function restoreLayoutBaseline(xml:string,layout:ScoreLayout,value:unknown) {
  if (!value || typeof value!=='object' || Array.isArray(value)) throw Error('Invalid layout baseline.');
  const baseline=value as LayoutBaseline;
  const document=parseMusicXml(xml,true), root=document.documentElement!;
  if (layout.page) {
    const current=child(root,'defaults');
    if (!current) throw Error('Missing page defaults.');
    if (baseline.defaults===null) root.removeChild(current);
    else {
      if (typeof baseline.defaults!=='string') throw Error('Invalid page defaults.');
      const wrapper=parseMusicXml('<score-partwise>'+baseline.defaults+'</score-partwise>',true).documentElement!;
      const defaults=child(wrapper,'defaults');
      if (!defaults || childElements(wrapper).length!==1) throw Error('Invalid page defaults.');
      root.replaceChild(document.importNode(defaults,true),current);
    }
  }
  if (layout.breaks) {
    if (!Array.isArray(baseline.prints)) throw Error('Missing print settings.');
    const measures=new Map<string,Element>();
    for (const part of childElements(root,'part')) for (const [index,measure] of childElements(part,'measure').entries()) {
      measures.set(JSON.stringify([part.getAttribute('id'),index]),measure);
      for (const print of childElements(measure,'print')) {
        print.removeAttribute('new-page');
        print.removeAttribute('new-system');
      }
    }
    for (const item of baseline.prints) {
      const measure=measures.get(JSON.stringify([item.partId,item.measureIndex]));
      if (!measure || typeof item.inserted!=='boolean' || !Array.isArray(item.flags)) throw Error('Invalid print settings.');
      const prints=childElements(measure,'print');
      if (item.inserted) measure.removeChild(prints.shift()!);
      for (const flag of item.flags) {
        const print=prints[flag.index];
        if (!print || !Number.isSafeInteger(flag.index)) throw Error('Invalid print position.');
        for (const [key,value] of [['new-page',flag.page],['new-system',flag.system]] as const) {
          if (value!==null) {
            if (typeof value!=='string') throw Error('Invalid print flag.');
            print.setAttribute(key,value);
          }
        }
      }
    }
  }
  if (layout.page && baseline.localPage) {
    const parts=new Map(childElements(root,'part').map(part=>[part.getAttribute('id'),part]));
    for (const item of baseline.localPage) {
      const part=parts.get(item.partId), measure=part && childElements(part,'measure')[item.measureIndex];
      const print=measure && childElements(measure,'print')[item.printIndex];
      if (!print || !Array.isArray(item.values)) throw Error('Missing local page settings.');
      const fields=printPageFields(print,layout.page);
      if (fields.length!==item.values.length) throw Error('Changed local page settings.');
      fields.forEach(([field],i)=>{
        const value=item.values[i];
        if (typeof value!=='string') throw Error('Invalid local page settings.');
        replaceText(field,value);
      });
    }
  }
  return serializeMusicXml(document);
}
