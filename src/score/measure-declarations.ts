import { isStaffTuningReset, resetsStaffTuning, writeStaffTuningReset } from './staff-tuning.js';
import { readMeterGroups } from './declaration-index.js';
import type { Element } from '@xmldom/xmldom';
import Fraction from 'fraction.js';
import { staffSetupAfter, type StaffSetup, type IndexedScoreMeasure, type indexMusicXml } from './index.js';
import { appendElement, child, childElements, childText, clearXmlIdentity, orderedChild, XML_NAMESPACE, xmlAddressOwners, xmlReferenceTokens } from './xml.js';

import { rational } from './rhythm-time.js';
import { ScoreError, type ScorePosition } from './types.js';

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

/** Establish a self-contained opening attributes block before any authored music. */
export function prependMeasureSetup(measures:readonly IndexedScoreMeasure[], measure:IndexedScoreMeasure, divisions:string):Element[] {
  const declarations=measureDeclarations(measures,measure.measureIndex);
  const attrs=measure.element.ownerDocument!.createElementNS(measure.element.namespaceURI,'attributes');
  appendElement(attrs,'divisions',divisions);
  const first=childElements(measure.element).find(node=>!['print','bookmark','link'].includes(node.localName!));
  measure.element.insertBefore(attrs,first??null);
  const inherited=[...declarations.values.values()].map(value=>value.cloneNode(true) as Element);
  writeMeasureSetup(attrs,inherited);
  return inherited;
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

export const STAFF_DETAILS_ORDER = ['staff-type','staff-lines','line-detail','staff-tuning','capo','staff-size'];
function detailKey(node: Element, parent: Element): string | undefined {
  const name = node.localName!;
  if (node.namespaceURI !== parent.namespaceURI || !STAFF_DETAILS_ORDER.includes(name)) return;
  if (name !== 'line-detail' && name !== 'staff-tuning') return name;
  const literal = node.getAttribute('line') ?? (name === 'staff-tuning' ? '1' : '');
  const line = Number(literal);
  return name + ':' + (Number.isSafeInteger(line) && line > 0 ? line : literal);
}

function mergeStaffDetails(prior: Element, patch: Element): Element {
  const result = prior.cloneNode(true) as Element;
  const lines = childText(patch, 'staff-lines');
  const resized = lines !== undefined && Number(lines) !== Number(childText(prior, 'staff-lines') ?? 5);
  const reset = resetsStaffTuning(patch);
  const replaced = new Set(childElements(patch).map(node => detailKey(node, patch)));
  for (const old of childElements(result)) {
    const key = detailKey(old, result);
    if (key && (replaced.has(key) || resized && old.localName === 'line-detail' ||
        (resized || reset) && old.localName === 'staff-tuning')) result.removeChild(old);
  }
  if (reset) for (const node of Array.from(result.childNodes)) if (isStaffTuningReset(node)) result.removeChild(node);
  for (const attr of Array.from(patch.attributes)) result.setAttributeNS(attr.namespaceURI, attr.name, attr.value);
  for (const node of Array.from(patch.childNodes)) {
    const rank = node.nodeType === 1 && detailKey(node as Element, patch) ? STAFF_DETAILS_ORDER.indexOf(node.localName!) : -1;
    const after = rank < 0 ? undefined : childElements(result).find(old =>
      old.namespaceURI === result.namespaceURI && STAFF_DETAILS_ORDER.indexOf(old.localName!) > rank);
    result.insertBefore(node.cloneNode(true), after ?? null);
  }
  return result;
}

const elementsIn = (roots: readonly Element[]) => roots.flatMap(root => [root, ...Array.from(root.getElementsByTagName('*'))]);

/** Only addresses owned by these output subtrees receive their traversal or occurrence prefix. */
export function localProjectAddress(roots: readonly Element[], address: (id: string) => string): (id: string) => string {
  let owners: ReturnType<typeof xmlAddressOwners> | undefined;
  return id => {
    owners ??= xmlAddressOwners(elementsIn(roots));
    return owners.has(id) ? address(id) : id;
  };
}

export function rewriteReferences(node: Element, address: (id: string) => string, includeId: boolean): void {
  for (const attr of Array.from(node.attributes)) {
    if (!includeId && attr.name === 'id') continue;
    const tokens = xmlReferenceTokens(node, attr);
    let value = attr.value;
    for (const token of tokens.reverse()) {
      const id = address(token.id);
      if (id === token.id) continue;
      value = value.slice(0, token.start) + (attr.localName === 'href' ? encodeURIComponent(id) : id) + value.slice(token.end);
    }
    if (value !== attr.value) node.setAttributeNS(attr.namespaceURI, attr.name, value);
  }
}

/** The notation caller also maps unqualified MusicXML id attributes when establishing edit provenance. */
export function projectXmlReferences(node: Element, address: (id: string) => string): void {
  const xmlId = node.getAttributeNS(XML_NAMESPACE, 'id');
  if (xmlId) node.setAttributeNS(XML_NAMESPACE, 'xml:id', address(xmlId));
  rewriteReferences(node, address, false);
}

/** Bind links after all inherited declarations and retained measures in the segment are known. */
export function bindInheritedSetup(copies: Element[], measures: Element[], documentRoot: Element, sourceFields: readonly Element[] = []) {
  const nodes = elementsIn(copies), owners = xmlAddressOwners(nodes);
  const aliases = new Map<string, string>();
  if (!owners.size) return aliases;
  const generated = new Set(nodes);
  const body = elementsIn(measures).filter(node => !generated.has(node));
  const retained = xmlAddressOwners(body);
  let occupied: Set<string> | undefined;
  for (const node of [...nodes, ...body, ...elementsIn(sourceFields)]) for (const attr of Array.from(node.attributes)) for (const {id} of xmlReferenceTokens(node, attr)) {
    if (!owners.get(id) || aliases.has(id)) continue;
    occupied ??= new Set(xmlAddressOwners(elementsIn([documentRoot])).keys());
    let alias = 'ls-staff-copy-' + id;
    while (occupied.has(alias)) alias = 'ls-staff-copy-' + alias;
    aliases.set(id, alias);
    occupied.add(alias);
  }
  const address = (id: string) => aliases.get(id) ?? id;
  for (const node of nodes) {
    const id = node.getAttribute('id'), xmlId = node.getAttributeNS(XML_NAMESPACE, 'id');
    clearXmlIdentity(node);
    if (id && owners.get(id) === node && aliases.has(id)) node.setAttribute('id', address(id));
    if (xmlId && owners.get(xmlId) === node && aliases.has(xmlId)) node.setAttributeNS(XML_NAMESPACE, 'xml:id', address(xmlId));
    rewriteReferences(node, address, true);
  }
  for (const id of retained.keys()) aliases.delete(id);
  if (aliases.size) for (const node of body) rewriteReferences(node, address, true);
  return aliases;
}

/** Return every matching declaration block at one native score-time position in XML order. */
export function staffDetailsSlot(index: ReturnType<typeof indexMusicXml>, position: Omit<ScorePosition, 'voice'>) {
  const { partId, measureIndex, staff } = position, offset = rational(position.offset);
  const measure = index.measures.find(value => value.partId === partId && value.measureIndex === measureIndex);
  if (!measure) throw new ScoreError('invalid-edit', 'Choose an existing score measure.');
  if (offset.compare(0) < 0 || offset.compare(measure.span) > 0)
    throw new ScoreError('invalid-edit', 'Choose a declaration position within the measure.');
  const context = measure.contexts.findLast(value => value.at.compare(offset) <= 0)!;
  if (!Number.isSafeInteger(staff) || staff < 1 || staff > context.staffCount)
    throw new ScoreError('invalid-edit', 'Choose an existing score staff.');
  const details = measure.entries.filter(({ node, before }) => before.equals(offset) && node.nodeType === 1 &&
    node.namespaceURI === measure.element.namespaceURI && node.localName === 'attributes')
    .flatMap(({ node }) => childElements(node, 'staff-details').filter(value => Number(value.getAttribute('number') ?? 1) === staff));
  return { measure, offset, context, details };
}

/** Retained attributes keep their score-time position, including declarations after a backup. */
export function writtenStaffDetails(measure: IndexedScoreMeasure, initial = false): Element[] {
  const offsets = new Map(measure.entries.map(entry => [entry.node, entry.before]));
  return childElements(measure.element, 'attributes')
    .map(attrs => ({ attrs, at: offsets.get(attrs) ?? new Fraction(0) }))
    .filter(entry => !initial || entry.at.equals(0)).sort((a,b) => a.at.compare(b.at))
    .flatMap(({ attrs }) => childElements(attrs, 'staff-details'));
}

export function applyStaffSetup(state: Map<number, StaffSetup>, details: readonly Element[]): void {
  for (const declaration of details) {
    const staff = Number(declaration.getAttribute('number') ?? 1);
    state.set(staff, staffSetupAfter(declaration, state.get(staff)));
  }
}

/** Replay the independent segment's opening over the preceding segment and restore any omitted defaults. */
export function restoreStaffEntry(setup: Element, previous: ReadonlyMap<number, StaffSetup>, opening: readonly Element[]): void {
  const target = new Map<number, StaffSetup>();
  applyStaffSetup(target, opening);
  for (const [staff, prior] of previous) {
    const patches = opening.filter(details => Number(details.getAttribute('number') ?? 1) === staff);
    const desired = target.get(staff);
    const lines = desired?.raw.length ?? 5;
    const matches = (state: StaffSetup): boolean => {
      for (const patch of patches) {
        if (!child(patch, 'staff-lines') && childElements(patch, 'staff-tuning').some(tuning =>
          Number(tuning.getAttribute('line') ?? 1) > state.raw.length)) return false;
        state = staffSetupAfter(patch, state);
      }
      return state.raw.length === lines && state.raw.every((value, i) => value === desired?.raw[i]);
    };
    let defaultLines = false, reset = false;
    if (!matches(prior)) {
      // A tuning written before an explicit resize depends on the entry width, even if the final widths agree.
      const empty = Array.from<undefined>({ length: prior.raw.length });
      defaultLines = prior.raw.length !== 5 && !matches({...prior, raw: empty, effective: empty});
      reset = !defaultLines;
    }
    const clearCapo = prior.capo !== 0 && patches.every(patch => !child(patch, 'capo'));
    const clearRole = prior.role !== 'regular' && patches.every(patch => !child(patch, 'staff-type'));
    if (!defaultLines && !reset && !clearCapo && !clearRole) continue;
    let details = childElements(setup, 'staff-details').find(value => Number(value.getAttribute('number') ?? 1) === staff);
    if (!details) {
      details = appendElement(setup, 'staff-details');
      if (staff !== 1) details.setAttribute('number', String(staff));
      placeDeclaration(setup, details);
    }
    if (clearRole) orderedChild(details, 'staff-type', STAFF_DETAILS_ORDER).textContent = 'regular';
    if (defaultLines) orderedChild(details, 'staff-lines', STAFF_DETAILS_ORDER).textContent = '5';
    if (reset) writeStaffTuningReset(details);
    if (clearCapo) orderedChild(details, 'capo', STAFF_DETAILS_ORDER).textContent = '0';
  }
}

export function declarationCopy(element: Element): Element {
  const copy = element.cloneNode(true) as Element, pending = [copy];
  while (pending.length) {
    const node = pending.pop()!;
    clearXmlIdentity(node);
    pending.push(...childElements(node));
  }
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
