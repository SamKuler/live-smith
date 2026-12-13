import { isStaffTuningReset, resetsStaffTuning, writeStaffTuningReset } from './staff-tuning.js';
import { DEFAULT_OSSIA_SIZE } from './staff-role-types.js';
import { instrumentChangeMarker } from './instrument-change-read.js';
import { carriesMeterClock, independentMeterPhase, isClockMeter, isLocalMeter, markClockMeter, markLocalMeter, setIndependentBarlines } from './meter-scope.js';
import type { MeasureTimeline } from './measure-timeline.js';
export { isClockMeter, isLocalMeter, markClockMeter, markLocalMeter, primaryTime } from './meter-scope.js';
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
export function prependMeasureSetup(measures:readonly IndexedScoreMeasure[], measure:IndexedScoreMeasure, divisions:string, clock:MeasureTimeline):Element[] {
  const declarations=measureDeclarations(measures,measure.measureIndex);
  const attrs=measure.element.ownerDocument!.createElementNS(measure.element.namespaceURI,'attributes');
  appendElement(attrs,'divisions',divisions);
  const first=childElements(measure.element).find(node=>!['print','bookmark','link'].includes(node.localName!));
  measure.element.insertBefore(attrs,first??null);
  const opening=measureDeclarations([measure],measure.measureIndex,true);
  const inherited: Element[] = [];
  for (const [key, value] of declarations.values) {
    const kind = value.localName!, replacement = opening.values.get(key) ?? opening.values.get(kind + ':0');
    // Staff details are incremental. A local time signature can replace the display while retaining the clock.
    if (kind !== 'staff-details' && replacement &&
        !(kind === 'time' && carriesMeterClock(value) && isLocalMeter(replacement) && !opening.clockTime)) continue;
    if (kind === 'time' && carriesMeterClock(value) && opening.clockTime) {
      // A numbered clock at the cut can leave the preceding part-wide signature visible on other staves.
      for (let staff = 1; staff <= declarations.staves; staff++) {
        if (declarations.time(staff) !== value || opening.time(staff)) continue;
        const local = declarationCopy(value);
        local.setAttribute('number', String(staff));
        markLocalMeter(local);
        inherited.push(local);
      }
      continue;
    }
    if (value.localName === 'staff-details') {
      const setup = measure.contexts[0]!.staffSetups.get(Number(value.getAttribute('number') ?? 1));
      // A cut inside an ossia needs the ordinary size for a subsequent return without a new size.
      if (setup?.role === 'ossia' && setup.normalSize) {
        const base = attrs.ownerDocument!.createElementNS(attrs.namespaceURI, 'staff-details');
        if (value.hasAttribute('number')) base.setAttribute('number', value.getAttribute('number')!);
        appendElement(base, 'staff-type', 'regular');
        base.appendChild(setup.normalSize.cloneNode(true));
        inherited.push(base);
      }
    }
    const copy = value.cloneNode(true) as Element;
    if (value.localName === 'time') {
      const phase = independentMeterPhase(value);
      const period = phase && completeMeterDuration(value);
      if (period) {
        const origin = measures.find(bar => bar.element === value.parentNode!.parentNode)!;
        const offset = origin.entries.find(entry => entry.node === value.parentNode)!.before;
        const elapsed = clock.start(measure).sub(clock.start(origin)).sub(offset);
        setIndependentBarlines(copy, true, phase.add(elapsed).mod(period));
      }
    }
    inherited.push(copy);
  }
  writeMeasureSetup(attrs,inherited);
  return inherited;
}

/** Effective native declarations, evaluated in musical time across voices. */
export function measureDeclarations(measures: readonly IndexedScoreMeasure[], boundary: number, initial = false) {
  const values = new Map<string, Element>();
  let setups: ReadonlyMap<number, StaffSetup> | undefined;
  let staves = 1;
  for (const measure of measures) {
    if (measure.measureIndex > boundary || measure.measureIndex === boundary && !initial) break;
    setups = (measure.measureIndex === boundary ? measure.contexts.findLast(context => context.at.equals(0)) : measure.contexts.at(-1))!.staffSetups;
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
          if (name === 'time') {
            if (isClockMeter(element)) { values.set('time:clock', element); continue; }
            if (scope === '1') {
              const upper = values.get('time:1');
              if (!isLocalMeter(element)) values.delete('time:clock');
              else if (upper && !isLocalMeter(upper) && !values.has('time:clock')) {
                const retained = declarationCopy(upper);
                markClockMeter(retained);
                values.set('time:clock', retained);
              }
            }
          }
          if (scope === '0') for (const key of values.keys()) if (key.startsWith(`${name}:`)) values.delete(key);
          const key=`${name}:${scope}`,prior=values.get(key);
          values.set(key,name==='staff-details'&&prior?mergeStaffDetails(prior,element):element);
        }
      }
    }
  }
  // Only the size of the active role belongs in a flattened staff declaration.
  if (setups) for (const [staff, setup] of setups) {
    const key = 'staff-details:' + staff, details = values.get(key);
    if (!details) continue;
    const size = setup.role === 'ossia' ? setup.ossiaSize : setup.normalSize;
    const merged = child(details, 'staff-size');
    if (size === merged || size && merged?.isEqualNode(size)) continue;
    const copy = details.cloneNode(true) as Element;
    if (merged) copy.removeChild(child(copy, 'staff-size')!);
    if (size) copy.appendChild(size.cloneNode(true));
    else if (setup.role === 'ossia') appendElement(copy, 'staff-size', String(DEFAULT_OSSIA_SIZE));
    values.set(key, copy);
  }
  const upper = values.get('time:1');
  const clockTime = values.get('time:clock') ?? (upper && !isLocalMeter(upper) ? upper : values.get('time:0'));
  return { staves, values, clockTime, time: (staff: number) => values.get(`time:${staff}`) ?? values.get('time:0') };
}

/** An unfolded repeat or a new take can return to an implicit opening declaration. */
export function restoreMeasureDefaults(attrs:Element, previous:ReturnType<typeof measureDeclarations>, opening:ReturnType<typeof measureDeclarations>) {
  const inherited=attrs.firstChild;
  for (const [key,before] of previous.values) {
    const kind=before.localName!;
    if (opening.values.has(key) || opening.values.has(kind+':0')) continue;
    const reset=appendElement(attrs,kind);
    // A part-wide reset precedes the incoming staff-specific overrides.
    if (inherited) attrs.insertBefore(reset,inherited);
    if (before.hasAttribute('number')) reset.setAttribute('number',before.getAttribute('number')!);
    switch (kind) {
      case 'key': appendElement(reset, 'fifths', '0'); break;
      case 'time':
        if (isLocalMeter(before)) markLocalMeter(reset);
        if (isClockMeter(before)) markClockMeter(reset);
        appendElement(reset, 'senza-misura');
        break;
      case 'staves': reset.textContent = '1'; break;
      case 'clef': appendElement(reset, 'sign', 'G'); appendElement(reset, 'line', '2'); break;
      case 'for-part': appendElement(appendElement(reset,'part-transpose'),'chromatic','0'); break;
      case 'transpose': appendElement(reset, 'diatonic', '0'); appendElement(reset, 'chromatic', '0'); break;
      case 'staff-details': appendElement(reset, 'staff-type', 'regular'); break;
    }
  }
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
  // An inherited interval or clef supplies the opening context, independently of any change on that beat.
  for (const field of nodes) for (const item of Array.from(field.childNodes))
    if (item.nodeType===7 && item.nodeName===instrumentChangeMarker) field.removeChild(item);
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
    // A new take starts with an independent ordinary size even when its opening staff is an ossia.
    const clearRole = prior.role === 'ossia' || prior.role !== 'regular' && patches.every(patch => !child(patch, 'staff-type'));
    const restoreSize = !desired?.normalSize && (!!prior.normalSize || prior.role === 'ossia' && desired?.role !== 'ossia');
    if (!defaultLines && !reset && !clearCapo && !clearRole && !restoreSize) continue;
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
    if (restoreSize) orderedChild(details, 'staff-size', STAFF_DETAILS_ORDER).textContent = '100';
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
  return JSON.stringify([time?tree(time):['time',[],[['senza-misura',[],'']]],time && independentMeterPhase(time)?.toFraction()]);
}
function applyTimes(inherited:readonly (Element|undefined)[],changes:readonly Element[]):(Element|undefined)[] {
  let values=[...inherited];
  for(const time of changes) {
    if (isClockMeter(time)) continue;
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
    time.setAttribute('number',String(staff));
    if (!desired[staff-1]) {
      appendElement(time,'senza-misura');
      // Clearing an inherited display override must not create a new clock.
      markLocalMeter(time);
    }
    changes.push(time);
  }
  return changes;
}

/** A printed staff override can continue across a boundary where the shared pulse changes. */
function alignClock(parent: Element, before: Element | undefined, changes: Element[], desired: Element | undefined) {
  const current = changes.findLast(node => node.localName === 'time' && carriesMeterClock(node)) ?? before;
  const groups = (time?: Element) => time ? readMeterGroups(time) : null;
  if (current === desired || JSON.stringify(groups(current)) === JSON.stringify(groups(desired))) return;
  const time = desired ? declarationCopy(desired) : parent.ownerDocument!.createElementNS(parent.namespaceURI, 'time');
  if (!desired) appendElement(time,'senza-misura');
  markClockMeter(time);
  changes.push(time);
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
  alignClock(measures[0]!.element, position ? native.clockTime : undefined, setup, time);
  setup.sort((a,b)=>contextOrder.indexOf(a.localName!)-contextOrder.indexOf(b.localName!));
  const inserted=applyTimes(inherited,generated),effective=applyTimes(inserted,retainedTimes);
  const restore=next?timeChanges(next.element,effective,Array.from({length:staffCount},(_,i)=>restored.time(i+1)),restored.staves):[];
  if (next) alignClock(next.element, retainedTimes.findLast(carriesMeterClock) ?? time, restore, restored.clockTime);
  return {setup,restore};
}

export function completeMeterDuration(time: Element | undefined): Fraction | undefined {
  if (!time || child(time,'senza-misura')) return undefined;
  return readMeterGroups(time)?.reduce((sum,g)=>sum.add(new Fraction(g.beats*4,g.beatType)),new Fraction(0));
}
