import { acceptScoreLayout } from './layouts.js';
import { lazyLayoutResolver, nativeLayoutResolver } from './layout-position.js';
import { measureTimeline } from './measure-timeline.js';
import { indexMusicXml } from './index.js';
import type { RestStyleBaseline } from './layout-rests.js';
import { XMLSerializer, type Element, type Text } from '@xmldom/xmldom';
import { layoutBreakMeasures, printPageFields, printedLayoutBreaks } from './layout-xml.js';
import type { ScoreLayout } from './types.js';
import { child, childElements, parseMusicXml, replaceText, directText, serializeMusicXml } from './xml.js';

export function standaloneLayout(root:Element,{hiddenWords:_,partSelections:_selected,...layout}:ScoreLayout) {
  const resolver=lazyLayoutResolver(()=>nativeLayoutResolver(measureTimeline(indexMusicXml(root.ownerDocument!))));
  return acceptScoreLayout({...layout,...(layout.breaks && {breaks:printedLayoutBreaks(root)})},undefined,resolver);
}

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

/** Removing an element joins adjacent indentation when XML is serialized and parsed again. */
function restStylePosition(parent:Element,style:RestStyleBaseline['styles'][number]) {
  const siblings=Array.from(parent.childNodes).filter(node=>node.nodeType!==3);
  if (!Number.isSafeInteger(style.siblings) || style.siblings<0 || style.siblings>siblings.length ||
      !Number.isSafeInteger(style.textOffset) || style.textOffset<0) throw Error('Changed rest instructions.');
  let next=style.siblings===0 ? parent.firstChild : siblings[style.siblings-1]!.nextSibling;
  let offset=style.textOffset;
  while (offset>0 && next?.nodeType===3) {
    const text=next as Text;
    if (offset<text.length) return text.splitText(offset);
    offset-=text.length;
    next=text.nextSibling;
  }
  // A formatter can shorten the indentation between the same structural siblings.
  return next;
}

/** Undo generated rest styles in a projected part or a full score. Reprojection verifies the saved baseline. */
export function restoreRestStyles(xml:string, value:unknown) {
  if (!Array.isArray(value)) throw Error('Invalid rest settings.');
  const document=parseMusicXml(xml,true), parts=new Map(childElements(document.documentElement!,'part').map(part=>[part.getAttribute('id'),childElements(part,'measure')]));
  for (const item of value as RestStyleBaseline[]) {
    const measure=parts.get(item.partId)?.[item.measureIndex];
    if (!measure || !Array.isArray(item.styles)) throw Error('Missing rest measure.');
    let attrs=childElements(measure,'attributes');
    if (item.count!==null) {
      const first=attrs[0], style=first && childElements(first).at(-1), token=style && child(style,'multiple-rest');
      if (!first || style?.localName!=='measure-style' || style.attributes.length || childElements(style).length!==1 ||
        !token || token.attributes.length || childElements(token).length || token.textContent!==String(item.count)) throw Error('Changed rest count.');
      first.removeChild(style);
      if (item.addedAttributes) {
        if (first.attributes.length || childElements(first).length) throw Error('Changed rest instructions.');
        measure.removeChild(first); attrs=attrs.slice(1);
      }
    }
    for (const saved of item.styles) {
      const attr=attrs[saved.attr];
      if (!attr) throw Error('Changed rest instructions.');
      const wrapper=parseMusicXml('<score-partwise>'+saved.xml+'</score-partwise>',true).documentElement!;
      const style=child(wrapper,'measure-style');
      if (!style || childElements(wrapper).length!==1 || !child(style,'multiple-rest')) throw Error('Invalid rest style.');
      const retained=style.cloneNode(true) as Element;
      for (const token of childElements(retained,'multiple-rest')) retained.removeChild(token);
      retained.normalize();
      const before=restStylePosition(attr,saved), original=document.importNode(style,true);
      if (childElements(retained).length) {
        if (!before || !retained.isEqualNode(before)) throw Error('Changed measure style.');
        attr.replaceChild(original,before);
      } else attr.insertBefore(original,before??null);
    }
  }
  return serializeMusicXml(document);
}
