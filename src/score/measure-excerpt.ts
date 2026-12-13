import { captureReferenceTargets } from './xml-bookmarks.js';
import { standaloneLayout } from './layout-interchange.js';
import type { Element } from '@xmldom/xmldom';
import { indexMusicXml, type IndexedScoreMeasure } from './index.js';
import { measureKey, measureTimeline } from './measure-timeline.js';
import { bindInheritedSetup, prependMeasureSetup } from './measure-declarations.js';
import { materializePartTime } from './measure-structure.js';
import { decimalText } from './rhythm-time.js';
import { applyLayoutProjection, followLayoutMeasures, LAYOUT_FIELD, writeScoreField, firstPrintPageFields, inheritFirstPrintSystemDistance, type LayoutPrintOrigin } from './layout-xml.js';
import { excerptRestSplits, planRestRanges, writeRestRanges } from './layout-rests.js';
import { excerptReferences, excerptRelations, type MeasureExcerpt } from './excerpt-relations.js';
import { excerptTempo, excerptPartControls } from './excerpt-controls.js';
import { child, childElements, parseMusicXml, serializeMusicXml } from './xml.js';
import { ScoreError, type ScoreLayout } from './types.js';
export type { MeasureExcerpt } from './excerpt-relations.js';

export function isMeasureExcerpt(raw: unknown): raw is MeasureExcerpt {
  if (!raw || typeof raw!=='object' || Array.isArray(raw)) return false;
  const value=raw as Partial<MeasureExcerpt>;
  return Object.keys(raw).every(k=>['first','last','partIds'].includes(k)) && Number.isSafeInteger(value.first) &&
    Number.isSafeInteger(value.last) && value.first!>=0 && value.last!>=value.first! && Array.isArray(value.partIds) &&
    value.partIds.length>0 && value.partIds.every(id=>typeof id==='string' && id.length>0) && new Set(value.partIds).size===value.partIds.length;
}

/** Printed bar numbers can repeat. Selection endpoints address ordered controlling groups. */
export function measureExcerptChoices(xml: string, writtenIds: readonly string[]) {
  const index=indexMusicXml(parseMusicXml(xml,true)), clock=measureTimeline(index);
  const bars=clock.groups.map(()=>''), parts=index.view.parts.map(({id,name})=>({id,name}));
  for (const measure of index.measures) {
    const group=clock.groupIndex(measure); bars[group] ||= measure.element.getAttribute('number') ?? '';
  }
  const selected=writtenIds.flatMap(id=>{const n=index.notes.get(id)?.view; return n?[n]:[];});
  let first=clock.groups.length,last=-1;
  for (const note of selected) {
    const group=clock.groupIndex(clock.measureMap.get(measureKey(note.partId,note.measureIndex))!);
    first=Math.min(first,group);last=Math.max(last,group);
  }
  const range:MeasureExcerpt={first:selected.length?first:0,last:selected.length?last:Math.max(0,bars.length-1),
    partIds:selected.length?[...new Set(selected.map(n=>n.partId))]:parts.map(p=>p.id)};
  return {title:index.view.title,bars,parts,range};
}

/** A standalone written excerpt retains whole measures and their XML contents. */
export function measureExcerptXml(xml: string, range: MeasureExcerpt,layout?:ScoreLayout): string {
  return measureExcerptView(xml,range,layout).xml;
}

export function measureExcerptView(xml:string, range:MeasureExcerpt, layout?:ScoreLayout) {
  const document=parseMusicXml(xml,true),root=document.documentElement!;
  let index=indexMusicXml(document),clock=measureTimeline(index);
  if (!isMeasureExcerpt(range) || range.last>=clock.groups.length || range.partIds.some(id=>!index.view.parts.some(p=>p.id===id)))
    throw new ScoreError('invalid-edit','Choose visible parts and a valid measure range.');
  const parts=childElements(root,'part'), chosen=new Set(range.partIds);
  const spacing=layout?.measureSpacing?.length ? followLayoutMeasures(root,layout.measureSpacing) : undefined;
  const splits=layout?.multiMeasureRests && followLayoutMeasures(root,excerptRestSplits(index,clock,layout.multiMeasureRests,chosen));
  const distance=firstPrintPageFields(parts).get('system-distance');
  const keep=(bar:IndexedScoreMeasure)=>clock.groupIndex(bar)>=range.first&&clock.groupIndex(bar)<=range.last;
  const zeroMeasures=new Set<Element>(), printOrigins=new Map<Element,LayoutPrintOrigin>();
  if (chosen.size<parts.length) for (const bar of index.measures) {
    // Materialization can fill a written zero-length measure while keeping its original print anchor.
    if (bar.span.equals(0)) zeroMeasures.add(bar.element);
    if (keep(bar) && childElements(bar.element,'print').some(print=>print.getAttribute('new-page')==='yes' || child(print,'page-layout'))) {
      printOrigins.set(bar.element,{partId:bar.partId,measureIndex:bar.measureIndex,beat:clock.start(bar).toFraction()});
    }
  }
  const refs=excerptReferences(root,index,clock), bookmarks=captureReferenceTargets(root);
  const reference=index.view.parts.find(p=>chosen.has(p.id))!.id;
  const materialized=parts.filter(p=>{
    const id=p.getAttribute('id')!;
    return id===reference && chosen.size<parts.length || !index.measures.some(bar=>bar.partId===id && keep(bar));
  });
  for(const part of materialized) materializePartTime(undefined,document,part.getAttribute('id')!,undefined,true);
  if(materialized.length){index=indexMusicXml(document);clock=measureTimeline(index);}
  const retained=index.measures.filter(keep);
  const partial=range.first>0||range.last+1<clock.groups.length;
  const entryRegion=partial?excerptRelations(index,clock,range,new Set(retained)):undefined;
  if (partial) {
    const rests=range.partIds.flatMap(id=>{
      const part=index.view.parts.find(p=>p.id===id)!;
      return planRestRanges({...index,view:{...index.view,parts:[part]},measures:index.measures.filter(m=>m.partId===id)},undefined,clock);
    });
    const clipped=rests.filter(block=>block.some(column=>keep(column[0]!)) && block.some(column=>!keep(column[0]!)));
    if (clipped.length) {
      const keptBlocks=clipped.map(block=>block.filter(column=>keep(column[0]!)));
      writeRestRanges({...index,measures:keptBlocks.flat(2)},keptBlocks.filter(block=>block.length>1));
    }
  }
  const copies:Element[]=[];
  for (const part of parts) {
    const id=part.getAttribute('id')!,bars=index.measures.filter(bar=>bar.partId===id),kept=bars.filter(keep);
    if (partial && kept.length) {
      if (range.first>0) copies.push(...prependMeasureSetup(bars,kept[0]!,decimalText(kept[0]!.divisions),clock));
      if (chosen.has(id)) excerptPartControls(bars,kept,clock,range.first,range.last);
      for (const print of childElements(kept[0]!.element,'print')) {
        print.removeAttribute('new-page'); print.removeAttribute('new-system');
      }
    }
    for (const bar of bars) if (!keep(bar)) part.removeChild(bar.element);
  }
  bindInheritedSetup(copies,retained.map(bar=>bar.element),root);
  if (partial) inheritFirstPrintSystemDistance(distance,parts);
  const first=parts.flatMap(p=>childElements(p,'measure').slice(0,1))[0];
  if (first) excerptTempo(clock,range.first,range.last,first,entryRegion);
  applyLayoutProjection(document,{id:'excerpt',name:'Excerpt',partIds:range.partIds},{zeroMeasures,printOrigins});
  const measureSpacing=spacing?.();
  if (layout && (layout.breaks || splits || measureSpacing?.length)) {
    const local:ScoreLayout={id:'full-score',name:layout.name,...(layout.breaks && {breaks:[]}),
      ...(measureSpacing?.length && {measureSpacing}),...(splits && {multiMeasureRests:{splitBefore:splits()}})};
    if (local.multiMeasureRests) {
      const final=indexMusicXml(document);
      writeRestRanges(final,planRestRanges(final,local.multiMeasureRests));
    }
    writeScoreField(root,LAYOUT_FIELD,JSON.stringify({layouts:[standaloneLayout(root,local)],standalone:local.id}));
  }
  bookmarks.restore();
  const standalone=serializeMusicXml(document);
  refs(parseMusicXml(standalone,true).documentElement!);
  return {xml:standalone,...(measureSpacing?.length && {measureSpacing})};
}
