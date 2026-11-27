import { declaredInstrumentChannels } from './playback-routing.js';
import Fraction from 'fraction.js';
import { applyStaffSetup } from './measure-declarations.js';
import { movement } from './rhythm-xml.js';
import type { IndexedScoreMeasure, StaffSetup } from './index.js';
import type { ScoreProjectionVersion } from './types.js';
import type { MeasureTimeline } from './measure-timeline.js';
import type { Element } from '@xmldom/xmldom';
import { alternateControlStaff, localPlaybackControlSpecs, localPlaybackPoints, pedalMidiValue } from './playback-control-specs.js';
import { decimalText } from './rhythm-time.js';
import { DEFAULT_SCORE_VELOCITY, velocityToSoundDynamics } from './playback-note.js';
import { appendElement, child, childElements, childText, orderedChild } from './xml.js';

export interface WrittenControlsTail { cursor: Fraction; end: Fraction; divisions: Fraction }

function controlElements(entry: Element) {
  const direction = entry.localName === 'direction' ? entry : undefined;
  const sound = direction ? child(direction, 'sound') : entry.localName === 'sound' ? entry : undefined;
  return { direction, sound };
}

export function writtenControls(measures: readonly IndexedScoreMeasure[], clock: MeasureTimeline, version: ScoreProjectionVersion = 2) {
  const controls = [];
  for (const measure of measures) for (const [entryIndex,entry] of measure.entries.entries()) {
    if (entry.node.nodeType !== 1 || version >= 2 && entry.node.namespaceURI !== measure.element.namespaceURI) continue;
    const element = entry.node as Element;
    if (element.localName !== 'direction' && element.localName !== 'sound') continue;
    for (const point of localPlaybackPoints(element, clock.start(measure).add(entry.before), entry.divisions, version >= 2)) {
      const {at, direction} = point;
      const phase = version >= 2 ? clock.controlPhase(at, clock.intervalAt(measure, at) ?? (at.compare(0) < 0 ? -1 : clock.intervals.length)) : 0;
      controls.push({ ...point, element, phase, measure, entryIndex, alternate:version >= 2 && alternateControlStaff(clock, measure, at, direction) });
    }
  }
  return controls;
}

export interface WrittenChannelSource {
  measures: readonly IndexedScoreMeasure[];
  clock: MeasureTimeline;
  boundChannel: number | undefined;
}
/** Resolve entry channels from native, role-qualified changes before writing generated resets. */
export function bindWrittenChannels(root: Element, sources: ReadonlyMap<string,WrittenChannelSource>, resets: ReadonlySet<Element>) {
  const patches = new Map<string,Element[]>(), bound = new Map<string,number>();
  for (const [part, source] of sources) {
    if (source.boundChannel !== undefined) bound.set(part, source.boundChannel);
    patches.set(part, writtenControls(source.measures,source.clock).flatMap(control =>
      control.alternate ? [] : control.specs.instruments));
  }
  const list = child(root, 'part-list')!;
  const {channels} = declaredInstrumentChannels(list, bound, true, undefined, patches);
  const defaults = new Map([...channels].map(([definition,channel]) => [definition.getAttribute('id')!, {definition, channel:String(channel + 1)}]));
  for (const patch of resets) {
    const initial = defaults.get(patch.getAttribute('id')!);
    if (!initial) continue;
    // The standard reader reserves every explicit change before assigning implicit channels.
    // Give the first attack and all its resets the same resolved lane.
    if (initial.definition.localName === 'score-part') {
      const instrument = appendElement(initial.definition,'midi-instrument');
      instrument.setAttribute('id',patch.getAttribute('id')!);
      initial.definition = instrument;
    }
    for (const element of [initial.definition,patch])
      orderedChild(element,'midi-channel',['midi-channel','midi-name','midi-bank','midi-program','midi-unpitched','volume','pan','elevation']).textContent = initial.channel;
  }
}

/** The retained direction can outlive the staff context at its sound offset. */
const localSoundAttributes = ['dynamics','damper-pedal','soft-pedal','sostenuto-pedal','pizzicato','pan','elevation'];
const localSoundElements = ['instrument-change','midi-device','midi-instrument','play','swing'];
function omitLocalSound(sound: Element) {
  for (const name of localSoundAttributes)
    sound.removeAttribute(name);
  for (const name of localSoundElements)
    for (const field of childElements(sound,name)) sound.removeChild(field);
}

type LocalControl = ReturnType<typeof controlElements> & { specs?:ReturnType<typeof localPlaybackControlSpecs> };
export type WrittenControl = LocalControl & { at: Fraction; phase: number };
export const controlOrder = (a: WrittenControl, b: WrittenControl) => a.at.compare(b.at) || a.phase - b.phase;

/** Restore independent author state before entering a new printed take or visit. */
export function repeatWrittenControls(part: Element, entered: Element, copies: readonly Element[], tail: WrittenControlsTail,
  replay?: { previous: WrittenControl[]; opening: WrittenControl[]; at: Fraction; address(id: string): string; channelResets: Set<Element>; performedPedals?:boolean }) {
  const previous = copies.at(-1)!;
  const document = entered.ownerDocument!, reset = document.createElementNS(entered.namespaceURI,'sound');
  const pedals = new Map<number,string|number>(), instruments = new Map<string,Set<string>>();
  let changedDynamics = false;
  const history: LocalControl[] = replay ? replay.previous.sort(controlOrder) : copies.flatMap(measure => childElements(measure).map(controlElements));
  for (const { direction, sound, specs } of history) {
    if (sound?.hasAttribute('dynamics')) changedDynamics = true;
    const controls = specs ?? localPlaybackControlSpecs(direction,sound);
    for (const pedal of controls.pedals) pedals.set(pedal.controller,pedal.value);
    for (const patch of controls.instruments) {
      const nativeId = patch.getAttribute('id')!, id = replay ? replay.address(nativeId) : nativeId, fields = instruments.get(id) ?? new Set<string>();
      for (const value of childElements(patch)) fields.add(value.localName!);
      instruments.set(id,fields);
    }
  }
  let globalDynamicsAtEntry = replay?.opening.some(control => control.at.equals(replay.at) &&
    !(control.direction && child(control.direction,'staff')) && control.sound?.hasAttribute('dynamics')) ?? false;
  if (!replay) for (const entry of childElements(entered)) {
    if (['note','forward','backup'].includes(entry.localName!)) break;
    const sound = entry.localName==='sound' ? entry : entry.localName==='direction' && !child(entry,'staff') ? child(entry,'sound') : undefined;
    const offset = sound && childText(sound,'offset'), directionOffset = entry.localName==='direction' && child(entry,'offset');
    if (sound?.hasAttribute('dynamics') && Number(offset ?? 0)===0 &&
        (!directionOffset || directionOffset.getAttribute('sound')!=='yes' || Number(directionOffset.textContent)===0)) globalDynamicsAtEntry = true;
  }
  if (changedDynamics && !globalDynamicsAtEntry) reset.setAttribute('dynamics', velocityToSoundDynamics(DEFAULT_SCORE_VELOCITY));
  const declaration = childElements(child(document.documentElement!,'part-list')!,'score-part').find(value => value.getAttribute('id')===part.getAttribute('id'))!;
  const definitions = new Map(childElements(declaration,'midi-instrument').map(value=>[value.getAttribute('id'),value]));
  const defaults: Record<string,string> = { 'midi-bank':'1','midi-program':'1', volume:String(100/1.27), pan:'0' };
  for (const [id, fields] of instruments) {
    const definition = definitions.get(id), patch = document.createElementNS(entered.namespaceURI,'midi-instrument'); patch.setAttribute('id',id);
    for (const field of ['midi-channel','midi-bank','midi-program','midi-unpitched','volume','pan']) if (fields.has(field)) {
      const value = definition && childText(definition,field);
      if (replay && field === 'midi-channel' && value === undefined) {
        replay.channelResets.add(patch);
        continue;
      }
      const initial = value ?? (field === 'midi-channel' ? implicitInstrumentChannel(document.documentElement!,id) : defaults[field]);
      if (initial !== undefined) appendElement(patch,field,initial);
    }
    if (childElements(patch).length || replay?.channelResets.has(patch)) reset.appendChild(patch);
  }
  if (reset.attributes.length || childElements(reset).length) entered.insertBefore(reset,
    childElements(entered).find(value => !['print','attributes','bookmark','link'].includes(value.localName!) && !(value.localName==='barline' && value.getAttribute('location')==='left')) ?? null);
  if (replay?.performedPedals) return;
  const release = document.createElementNS(previous.namespaceURI,'sound');
  for (const [controller, value] of pedals) if (value !== 'no' && Number(value)!==0) {
    const attribute = controller===64?'damper-pedal':controller===66?'sostenuto-pedal':'soft-pedal'; release.setAttribute(attribute,'no');
  }
  if (release.attributes.length) {
    const offset=tail.end.sub(tail.cursor);
    if (!offset.equals(0)) appendElement(release,'offset',decimalText(offset.mul(tail.divisions)));
    const endBar=childElements(previous,'barline').find(bar=>(bar.getAttribute('location')??'right')==='right');
    previous.insertBefore(release,endBar??null);
  }
}

/** Resolve an implicit declaration in the assembled standard body when a later sound changed its channel. */
function implicitInstrumentChannel(root: Element, id: string): string | undefined {
  const { channels } = declaredInstrumentChannels(child(root, 'part-list')!);
  for (const [definition, channel] of channels) if (definition.getAttribute('id') === id) return String(channel + 1);
}

export type ControlPosition = 'before' | 'inside' | 'edge' | 'after';
interface WindowControl extends WrittenControl {
  playable: boolean;
  alternate: boolean;
  position:ControlPosition;
  specs:ReturnType<typeof localPlaybackControlSpecs>;
}

export function hasLocalSound({sound,specs}:WindowControl) {
  return specs.pedals.length>0 || !!sound && (localSoundAttributes.some(name=>sound.hasAttribute(name)) ||
    childElements(sound).some(field=>field.namespaceURI===sound.namespaceURI && localSoundElements.includes(field.localName!)));
}

export function pedalAttribute(controller:number) {
  return controller===64 ? 'damper-pedal' : controller===66 ? 'sostenuto-pedal' : 'soft-pedal';
}
function pedalText(value:string|number) {
  return typeof value === 'number' ? value === 0 ? 'no' : 'yes' : value;
}

/** Write the local events of a cropped author node. Staff dynamics and instrument patches keep their native scope. */
export function placeDisplacedSound(item:WindowControl, measure:Element, before:Element|null, offset:Fraction) {
  const doc = measure.ownerDocument!, sound = doc.createElementNS(measure.namespaceURI,'sound');
  if (item.sound) {
    for (const name of localSoundAttributes) if (item.sound.hasAttribute(name)) sound.setAttribute(name,item.sound.getAttribute(name)!);
    for (const field of childElements(item.sound)) if (field.namespaceURI===item.sound.namespaceURI && localSoundElements.includes(field.localName!))
      sound.appendChild(field.cloneNode(true));
  }
  const pedals = item.specs.pedals;
  function insert(value:Element) {
    const staff = item.direction && childText(item.direction,'staff');
    let node = value;
    if (staff && value.hasAttribute('dynamics')) {
      node = doc.createElementNS(measure.namespaceURI,'direction');
      appendElement(appendElement(node,'direction-type'),'other-direction').setAttribute('print-object','no');
      appendElement(node,'staff',staff);
      node.appendChild(value);
    }
    if (!offset.equals(0)) appendElement(value,'offset',decimalText(offset));
    measure.insertBefore(node,before);
  }
  // A printed pedal change releases before applying the new level.
  for (const [index,pedal] of pedals.entries()) {
    const earlier = pedals[index+1]?.controller === pedal.controller;
    const target = earlier ? doc.createElementNS(measure.namespaceURI,'sound') : sound;
    target.setAttribute(pedalAttribute(pedal.controller),pedalText(pedal.value));
    if (earlier) insert(target);
  }
  if (sound.attributes.length || sound.hasChildNodes()) {
    if (item.sound?.hasAttribute('id')) sound.setAttribute('id',item.sound.getAttribute('id')!);
    insert(sound);
  }
}

/** Project explicit sound within the slice while keeping each retained direction and its printed marks. */
export function restoreWindowControlRoles(controls: readonly WindowControl[], retained: ReadonlySet<Element>, measure: Element,
  tail: WrittenControlsTail, staffTail: Map<number,StaffSetup>, end: Fraction) {
  const edgeStaves = new Set<string>(), metronomes = new Set<string>();
  for (const item of controls) {
    const owner = item.direction ?? item.sound!;
    if (!item.playable || !retained.has(owner.parentNode as Element)) continue;
    if (item.position === 'inside') continue;
    if (item.position === 'before' || item.position === 'after') {
      if (item.sound) {
        if (item.sound.hasAttribute('tempo') && item.direction && childElements(item.direction,'direction-type').some(type => child(type,'metronome')))
          metronomes.add(item.direction.getAttribute('id')!);
        omitLocalSound(item.sound);
        item.sound.removeAttribute('tempo');
        const offset = child(item.sound,'offset');
        if (offset) item.sound.removeChild(offset);
        if (!item.sound.attributes.length && !item.sound.hasChildNodes()) item.sound.parentNode?.removeChild(item.sound);
      }
      continue;
    }
    const printedPedal = item.direction && childElements(item.direction,'direction-type').some(type => child(type,'pedal'));
    if (item.alternate && printedPedal && item.at.equals(end) && item.specs?.pedals.some(pedal => pedal.controller === 64)) {
      edgeStaves.add(childText(item.direction!,'staff')!);
    } else if (item.sound) omitLocalSound(item.sound);
  }
  if (edgeStaves.size) {
    const boundary = childElements(measure,'barline').find(bar => (bar.getAttribute('location') ?? 'right') === 'right') ?? null;
    movement(measure,boundary,tail.cursor,tail.end,tail.divisions);
    tail.cursor = tail.end;
    const attributes = measure.ownerDocument!.createElementNS(measure.namespaceURI,'attributes');
    measure.insertBefore(attributes,boundary);
    for (const staff of edgeStaves) {
      const details = appendElement(attributes,'staff-details');
      details.setAttribute('number',staff);
      appendElement(details,'staff-type','alternate');
    }
    applyStaffSetup(staffTail, childElements(attributes,'staff-details'));
  }
  return metronomes;
}

/** Copy effective author declarations onto the first retained beat after a structural cut. */
export function prepareWrittenWindowControls(controls: WindowControl[], start: Fraction, end: Fraction, version: ScoreProjectionVersion,
  performedPedals:boolean) {
  const dynamics = new Map<string, WindowControl>(), instruments = new Map<string, Map<string,Element>>();
  const entryPedals = new Map<number,string|number>(), exitPedals = new Map<number,string|number>();
  const nextDynamics = new Map<string, Fraction>();
  const placed = controls.filter(control=>control.playable && !control.alternate).sort(controlOrder);
  for (const control of placed) {
    const { direction, sound, at } = control;
    if (control.position === 'edge' || control.position === 'after') continue;
    const local = control.specs, opening = control.position === 'before';
    if (sound?.hasAttribute('dynamics')) {
      const staff = direction ? childText(direction,'staff') ?? '' : '';
      if (opening) {
        if (!staff) dynamics.clear();
        dynamics.set(staff, control);
      } else if (!nextDynamics.has(staff)) nextDynamics.set(staff, at);
    }
    if (opening) for (const patch of local.instruments) {
      const id = patch.getAttribute('id')!, fields = instruments.get(id) ?? new Map<string,Element>();
      for (const value of childElements(patch)) fields.set(value.localName!,value);
      instruments.set(id,fields);
    }
    if (!performedPedals) for (const {controller,value} of local.pedals) {
      exitPedals.set(controller,value);
      if (opening) entryPedals.set(controller,value);
    }
  }
  function pastSound(measure:Element) {
    const sound = measure.ownerDocument!.createElementNS(measure.namespaceURI,'sound');
    for (const [controller,value] of entryPedals) sound.setAttribute(pedalAttribute(controller),pedalText(value));
    for (const [id,fields] of instruments) {
      const patch=appendElement(sound,'midi-instrument'); patch.setAttribute('id',id);
      for (const name of ['midi-channel','midi-name','midi-bank','midi-program','midi-unpitched','volume','pan','elevation']) {
        const value=fields.get(name); if (value) patch.appendChild(measure.ownerDocument!.importNode(value,true));
      }
    }
    const global=dynamics.get('')?.sound?.getAttribute('dynamics');
    if (global!=null) sound.setAttribute('dynamics',global);
    return sound;
  }
  return {
    enter(bar: IndexedScoreMeasure, barStart: Fraction, opening: boolean, span: Fraction) {
      const measure = bar.element;
      const opened: WrittenControl[] = [];
      if (!opening && (version < 2 || !dynamics.size)) return opened;
      const anchor=childElements(measure).find(value=>!['attributes','print','bookmark','link'].includes(value.localName!) && !(value.localName==='barline' && value.getAttribute('location')==='left'));
      if (opening) {
        const sound=pastSound(measure);
        if (sound.attributes.length || childElements(sound).length) {
          measure.insertBefore(sound,anchor??null);
          opened.push({ direction:undefined, sound, at:start, phase:0 });
        }
      }
      // A staff-specific dynamic can survive a silent interval at the cut.
      for (const [staff,state] of dynamics) if (staff) {
        let before = anchor ?? null, at = barStart;
        if (version >= 2) {
          const context = bar.contexts.find((entry,i) => !bar.contexts[i+1]?.at.equals(entry.at) &&
            (entry.at.equals(0) || entry.at.compare(span) < 0) && !entry.staffSetups.get(Number(staff))?.alternate);
          if (!context) continue;
          at = barStart.add(context.at);
          dynamics.delete(staff);
          if ([nextDynamics.get(''), nextDynamics.get(staff)].some(next => next && next.compare(at) <= 0)) continue;
          if (!context.at.equals(0)) {
            const change = bar.entries.find(entry => entry.before.equals(context.at) && entry.node.localName === 'attributes' &&
              entry.node.namespaceURI === measure.namespaceURI && entry.node.parentNode === measure)!;
            before = change.node as Element;
          }
        } else if (!opening) continue;
        const direction=measure.ownerDocument!.createElementNS(measure.namespaceURI,'direction');
        appendElement(appendElement(direction,'direction-type'),'dynamics');
        appendElement(direction,'staff',staff);
        appendElement(direction,'sound').setAttribute('dynamics',state.sound!.getAttribute('dynamics')!);
        measure.insertBefore(direction,before);
        opened.push({ direction, sound:child(direction,'sound'), at, phase:0 });
      }
      return opened;
    },
    close(measure:Element, current:Fraction, expected:Fraction, divisions:Fraction) {
      const sound=measure.ownerDocument!.createElementNS(measure.namespaceURI,'sound');
      for (const [controller,value] of exitPedals) {
        const release = version >= 2 ? controller !== 67 && pedalMidiValue(value) >= 64 : value!=='no' && Number(value)!==0;
        if (release) sound.setAttribute(pedalAttribute(controller),'no');
      }
      if (!sound.attributes.length) return;
      if (!current.equals(expected)) appendElement(sound,'offset',decimalText(expected.sub(current).mul(divisions)));
      const bar=childElements(measure,'barline').find(value=>(value.getAttribute('location')??'right')==='right');
      measure.insertBefore(sound,bar??null);
      return {direction:undefined, sound, at:end, phase:0};
    },
  };
}
