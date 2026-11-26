import { readMeterGroups } from './declaration-index.js';
import type { Element } from '@xmldom/xmldom';
import Fraction from 'fraction.js';
import type { IndexedScoreMeasure } from './index.js';
import { appendElement, child, childElements, childText, definesXmlId } from './xml.js';

const attributesOrder = ['footnote','level','divisions','key','time','staves','part-symbol','instruments','clef','staff-details','transpose','for-part','directive','measure-style'];
const contextOrder = ['key','time','staves','clef','staff-details','transpose','for-part'];

export function placeDeclaration(attributes: Element, element: Element): void {
  const order = attributesOrder.indexOf(element.localName!);
  const later = childElements(attributes).find(value => value.namespaceURI === attributes.namespaceURI && attributesOrder.indexOf(value.localName!) > order);
  attributes.insertBefore(element,later ?? null);
}

/** Assemble inherited attributes at one beat, observing the transpose / for-part choice in MusicXML. */
export function writeMeasureSetup(attributes:Element,elements:Iterable<Element>):void {
  const values=[...elements];
  const split=values.some(el=>el.localName==='transpose') && values.some(el=>el.localName==='for-part');
  let parts:Element|undefined;
  for (const value of values) {
    if (split && value.localName==='for-part') {
      if (!parts) {
        parts=attributes.ownerDocument!.createElement('attributes');
        attributes.parentNode!.insertBefore(parts,attributes.nextSibling);
      }
      placeDeclaration(parts,value);
    } else placeDeclaration(attributes,value);
  }
}

/** The first staff owns the part-wide meter consumed by the common playback clock. */
export function primaryTime(attributes:Element):Element|undefined {
  return childElements(attributes,'time').filter(time=>!time.hasAttribute('number')||Number(time.getAttribute('number'))===1).at(-1);
}

/** Effective native declarations, evaluated in musical time across voices. */
export function measureDeclarations(measures: readonly IndexedScoreMeasure[], boundary: number, initial = false) {
  const values = new Map<string, Element>();
  let staves = 1;
  for (const measure of measures) {
    if (measure.measureIndex > boundary || measure.measureIndex === boundary && !initial) break;
    const entries = measure.entries.filter(entry => !initial || measure.measureIndex !== boundary || entry.before.equals(0)).slice().sort((a,b) => a.before.compare(b.before));
    for (const entry of entries) {
      if (entry.node.nodeType !== 1) continue;
      const attributes = entry.node as Element;
      if (attributes.localName !== 'attributes' || attributes.namespaceURI !== measure.element.namespaceURI) continue;
      for (const element of childElements(attributes)) {
        if (element.namespaceURI !== attributes.namespaceURI) continue;
        const name = element.localName!;
        if (name === 'clef' && element.getAttribute('additional') === 'yes') continue;
        if (name === 'staves') { staves = Number(element.textContent); values.set(name,element); }
        else if (['key','time','clef','transpose','for-part','staff-details'].includes(name)) {
          const scope = String(Number(element.getAttribute('number') ?? (['clef','staff-details'].includes(name) ? 1 : 0)));
          if (scope === '0') for (const key of values.keys()) if (key.startsWith(`${name}:`)) values.delete(key);
          const key=`${name}:${scope}`,prior=values.get(key);
          values.set(key,name==='staff-details'&&prior?mergeStaffDetails(prior,element):element);
        }
      }
    }
  }
  return { staves, values, time: (staff: number) => values.get(`time:${staff}`) ?? values.get('time:0') };
}

function mergeStaffDetails(prior:Element,patch:Element):Element {
  const result=declarationCopy(prior),lines=childText(patch,'staff-lines');
  if(lines!==undefined&&Number(lines)!==Number(childText(prior,'staff-lines')??5)) {
    for(const node of childElements(result).filter(value=>['staff-tuning','line-detail'].includes(value.localName!)))result.removeChild(node);
  }
  for(const attribute of Array.from(patch.attributes))result.setAttributeNS(attribute.namespaceURI,attribute.name,attribute.value);
  const order=['staff-type','staff-lines','line-detail','staff-tuning','capo','staff-size'];
  for(const node of childElements(patch)) {
    const line=node.getAttribute('line');
    for(const old of childElements(result,node.localName!))if(line===null||old.getAttribute('line')===line)result.removeChild(old);
    const after=childElements(result).find(value=>order.indexOf(value.localName!)>order.indexOf(node.localName!));
    result.insertBefore(declarationCopy(node),after??null);
  }
  return result;
}

export function declarationCopy(element: Element): Element {
  const copy = element.cloneNode(true) as Element, pending = [copy];
  while (pending.length) { const node = pending.pop()!; if (definesXmlId(node)) node.removeAttribute('id'); pending.push(...childElements(node)); }
  return copy;
}

function timeSignature(time:Element|undefined):string {
  const tree=(element:Element):unknown=>{
    const attributes=Array.from(element.attributes).filter(attribute=>!['id','xml:id','number'].includes(attribute.name)).map(attribute=>[attribute.name,attribute.value]).sort((a,b)=>a[0]!.localeCompare(b[0]!));
    const children=childElements(element);
    const text=(element.textContent??'').trim().split('+').map(value=>/^\d+$/u.test(value.trim())?BigInt(value.trim()).toString():value.trim()).join('+');
    return [element.localName,attributes,children.length?children.map(tree):text];
  };
  return JSON.stringify(time?tree(time):['time',[],[['senza-misura',[],'']]]);
}
function applyTimes(inherited:readonly (Element|undefined)[],changes:readonly Element[]):(Element|undefined)[] {
  let values=[...inherited];
  for(const time of changes) {
    const staff=Number(time.getAttribute('number')??0);
    if(staff===0)values=values.map(()=>time);else values[staff-1]=time;
  }
  return values;
}
function initialAttributes(measure:IndexedScoreMeasure|undefined):Element[] {
  return measure?.entries.filter(entry=>entry.before.equals(0)&&entry.node.nodeType===1&&(entry.node as Element).localName==='attributes'&&(entry.node as Element).namespaceURI===measure.element.namespaceURI)
    .map(entry=>entry.node as Element)??[];
}
export function initialClef(measure: IndexedScoreMeasure | undefined, staff: number): Element | undefined {
  return initialAttributes(measure).flatMap(attributes => childElements(attributes, 'clef'))
    .findLast(value => Number(value.getAttribute('number') ?? 1) === staff && value.getAttribute('additional') !== 'yes');
}
function timeChanges(parent:Element,current:readonly (Element|undefined)[],desired:readonly (Element|undefined)[],staffCount:number):Element[] {
  const changes:Element[]=[];
  for(let staff=1;staff<=staffCount;staff++)if(timeSignature(current[staff-1])!==timeSignature(desired[staff-1])) {
    const time=desired[staff-1]?declarationCopy(desired[staff-1]!):parent.ownerDocument!.createElementNS(parent.namespaceURI,parent.prefix?`${parent.prefix}:time`:'time');
    if(!desired[staff-1])appendElement(time,'senza-misura');
    time.setAttribute('number',String(staff));changes.push(time);
  }
  return changes;
}

/** Synthesize only changed meter scopes; initial authored setup moves with the document start. */
export function insertedMeasureDeclarations(measures:readonly IndexedScoreMeasure[],position:number,time:Element|undefined) {
  const native=measureDeclarations(measures,position,position===0),next=measures[position];
  const restored=next?measureDeclarations(measures,position,true):native;
  const staffCount=Math.max(native.staves,restored.staves);
  const before=Array.from({length:staffCount},(_,i)=>position===0?undefined:native.time(i+1));
  const desired=before.map((value,i)=>i<native.staves?time:value);
  const setup:Element[]=[],start=initialAttributes(next),originalTimes=start.flatMap(attributes=>childElements(attributes,'time'));
  let retainedTimes=originalTimes;
  if(position===0) {
    const expected=Array.from({length:staffCount},(_,i)=>native.time(i+1));
    for(const candidate of originalTimes)if(timeSignature(candidate)===timeSignature(time)) {
      const remaining=retainedTimes.filter(value=>value!==candidate),effective=applyTimes(desired,remaining);
      if(expected.every((value,i)=>timeSignature(value)===timeSignature(effective[i]))) {setup.push(candidate);retainedTimes=remaining;}
    }
    for(const attributes of start)for(const value of childElements(attributes))if(value.localName!=='time'&&contextOrder.includes(value.localName!))setup.push(value);
  }
  const inherited=applyTimes(before,setup.filter(value=>value.localName==='time'));
  const generated=timeChanges(measures[0]!.element,inherited,desired,native.staves);setup.push(...generated);
  setup.sort((a,b)=>contextOrder.indexOf(a.localName!)-contextOrder.indexOf(b.localName!));
  const inserted=applyTimes(inherited,generated),effective=applyTimes(inserted,retainedTimes);
  const restore=next?timeChanges(next.element,effective,Array.from({length:staffCount},(_,i)=>restored.time(i+1)),restored.staves):[];
  return {setup,restore};
}

export function completeMeterDuration(time: Element | undefined): Fraction | undefined {
  if (!time || child(time,'senza-misura')) return undefined;
  return readMeterGroups(time)?.reduce((sum,g)=>sum.add(new Fraction(g.beats*4,g.beatType)),new Fraction(0));
}
