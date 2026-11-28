import Fraction from 'fraction.js';
import type { IndexedScoreMeasure, indexMusicXml } from './index.js';
import { measureKey, type MeasureTimeline } from './measure-timeline.js';
import { ensureInitialAttributes, measureDivisions, movement, normalizeMeasureDivisions, restoreInheritedDivisions } from './rhythm-xml.js';
import type { Element } from '@xmldom/xmldom';
import { uiMessage } from '../i18n/ui-message.js';
import { ScoreError } from './types.js';
import { childElements, definesXmlId } from './xml.js';
import { navigation } from './symbol-read.js';

export const navigationSoundAttributes = [...Object.values(navigation).map(([attribute]) => attribute), 'forward-repeat'];

export const barlineLocation = (bar: Element) => bar.getAttribute('location') ?? 'right';
const barOrder = ['bar-style', 'footnote', 'level', 'wavy-line', 'segno', 'coda', 'fermata', 'ending', 'repeat'];

export function navigationMarks(bar: Element) {
  return childElements(bar).filter(mark => mark.namespaceURI===bar.namespaceURI && ['segno', 'coda', 'repeat', 'ending'].includes(mark.localName!));
}

function sameMark(left: Element, right: Element) {
  if (left.localName === 'repeat')
    return left.getAttribute('direction') === right.getAttribute('direction') &&
      (left.getAttribute('times') ?? '2') === (right.getAttribute('times') ?? '2') &&
      (left.getAttribute('after-jump') ?? 'no') === (right.getAttribute('after-jump') ?? 'no');
  if (left.localName === 'ending')
    return left.getAttribute('type') === right.getAttribute('type') &&
      (left.getAttribute('number') ?? '').split(',').map(value => value.trim()).join(',') ===
      (right.getAttribute('number') ?? '').split(',').map(value => value.trim()).join(',');
  return left.localName === right.localName && left.textContent === right.textContent;
}

/** Move one shared declaration to an equivalent written boundary, retaining existing visible marks. */
export function mergeNavigationBarline(
  source: Element, existing: readonly Element[], insert: (bar: Element) => void,
  measure: IndexedScoreMeasure, incoming?: ReadonlySet<string>,
) {
  const conflict = (): never => { throw new ScoreError('invalid-edit', uiMessage('The repeat in part {part}, measure {measure} conflicts with the destination.', {part:measure.partId, measure:measure.measureIndex + 1})); };
  const referenced = (element:Element) => !!incoming?.has(element.getAttribute('id')??'') && definesXmlId(element);
  const marks = navigationMarks(source);
  const labels = ['segno','coda'].filter(name => source.hasAttribute(name));
  if (!marks.length && !labels.length) return;
  const missing = marks.filter(mark => {
    const providers = existing.flatMap(bar => childElements(bar, mark.localName!));
    if (!providers.length) return true;
    if (providers.some(value => !sameMark(value,mark)) || referenced(mark) || Array.from(mark.getElementsByTagName('*')).some(referenced)) conflict();
    return false;
  });
  const absentLabels = labels.filter(name => {
    const providers = existing.filter(bar => bar.hasAttribute(name));
    if (providers.some(bar => bar.getAttribute(name) !== source.getAttribute(name))) conflict();
    return !providers.length;
  });
  if (!missing.length && !absentLabels.length && !referenced(source)) return;
  const target = existing[0] ?? source.cloneNode(false) as Element;
  if (!existing.length) insert(target);
  else {
    for (const name of absentLabels) target.setAttribute(name,source.getAttribute(name)!);
    const divisions = source.getAttribute('divisions');
    if (divisions && incoming && target.hasAttribute('divisions') && target.getAttribute('divisions') !== divisions) conflict();
    if (divisions && !target.hasAttribute('divisions')) target.setAttribute('divisions',divisions);
    const id = source.getAttribute('id');
    if (id && referenced(source)) {
      if (target.hasAttribute('id') && target.getAttribute('id') !== id) conflict();
      target.setAttribute('id',id);
    }
  }
  for (const mark of missing) {
    const before = childElements(target).find(node => barOrder.indexOf(node.localName!) > barOrder.indexOf(mark.localName!));
    target.insertBefore(mark.cloneNode(true),before ?? null);
  }
}

/** Find visible bars by their shared boundary; middle symbols retain their stream position. */
export function carryLayoutBarlines(index: ReturnType<typeof indexMusicXml>, clock: MeasureTimeline, visible: ReadonlySet<string>) {
  const hidden = index.measures.filter(measure=>!visible.has(measure.partId)).flatMap(measure=>
    measure.entries.flatMap(entry=>{
      const bar=entry.node as Element;
      return bar.localName==='barline' && bar.namespaceURI===measure.element.namespaceURI &&
        (navigationMarks(bar).length || bar.hasAttribute('coda') || bar.hasAttribute('segno')) ? [{measure,bar,at:entry.before}] : [];
    }));
  if (!hidden.length) return;
  const boundaryKey=(measure:IndexedScoreMeasure,side:string,at:Fraction) =>
    JSON.stringify([clock.groupIndex(measure),side,at.toFraction()]);
  const atBoundary=(measure:IndexedScoreMeasure,side:string,offset:Fraction) =>
    side==='right' ? clock.rightBoundary(measure) : side==='middle' ? clock.start(measure).add(offset) : clock.start(measure);
  const destinations=new Map<string,IndexedScoreMeasure>(), existing=new Map<string,Element[]>();
  const visibleMeasures=index.measures.filter(measure=>visible.has(measure.partId));
  const zero=new Fraction(0);
  for (const measure of visibleMeasures) {
    for (const side of ['left','right']) {
      const key=boundaryKey(measure,side,atBoundary(measure,side,zero));
      if (!destinations.has(key)) destinations.set(key,measure);
    }
    for (const entry of measure.entries) {
      const bar=entry.node as Element;
      if (bar.localName!=='barline' || bar.namespaceURI!==measure.element.namespaceURI) continue;
      const side=barlineLocation(bar), key=boundaryKey(measure,side,atBoundary(measure,side,entry.before));
      const bars=existing.get(key)??[]; bars.push(bar); existing.set(key,bars);
    }
  }
  const middle=new Map<IndexedScoreMeasure,{bar:Element; offset:Fraction}[]>();
  for (const {measure,bar,at:offset} of hidden) {
    const side=barlineLocation(bar), at=atBoundary(measure,side,offset);
    const key=boundaryKey(measure,side,at), bars=existing.get(key)??[];
    const destination=side==='middle' ? visibleMeasures.find(candidate => clock.groupIndex(candidate)===clock.groupIndex(measure) &&
      at.compare(clock.start(candidate))>=0 && at.compare(clock.start(candidate).add(candidate.span))<=0) : destinations.get(key);
    if (!destination) throw new ScoreError('unsupported-musicxml',uiMessage(
      'Part {part}, measure {measure}: the navigation barline at beat {beat} needs a matching visible measure boundary.',
      {part:measure.partId,measure:measure.measureIndex+1,beat:at.toFraction()}));
    mergeNavigationBarline(bar,bars,copy=>{
      if (side==='middle') {
        const additions=middle.get(destination)??[];
        additions.push({bar:copy,offset:at.sub(clock.start(destination))}); middle.set(destination,additions);
      } else destination.element.insertBefore(copy,side==='left'?destination.element.firstChild:null);
      bars.push(copy); existing.set(key,bars);
    },measure);
  }
  for (const [measure, additions] of middle) {
    const divisions=measureDivisions(measure,additions.map(mark=>mark.offset));
    const next=clock.measureMap.get(measureKey(measure.partId,measure.measureIndex+1));
    if (next) restoreInheritedDivisions(next);
    normalizeMeasureDivisions(measure,divisions);
    const anchor=ensureInitialAttributes(measure.element).nextSibling;
    for (const {bar,offset} of additions) {
      movement(measure.element,anchor,zero,offset,divisions);
      measure.element.insertBefore(bar,anchor);
      movement(measure.element,anchor,offset,zero,divisions);
    }
  }
}
