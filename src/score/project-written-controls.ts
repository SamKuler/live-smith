import { declaredInstrumentChannels } from './playback-routing.js';
import type Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import { localPlaybackControlSpecs } from './playback-control-specs.js';
import { decimalText } from './rhythm-time.js';
import { DEFAULT_SCORE_VELOCITY, velocityToSoundDynamics } from './playback-note.js';
import { appendElement, child, childElements, childText } from './xml.js';

export interface WrittenControlsTail { cursor: Fraction; end: Fraction; divisions: Fraction }

/** Restore independent author state before entering a new printed take or visit. */
export function repeatWrittenControls(part: Element, entered: Element, copies: readonly Element[], tail: WrittenControlsTail) {
  const previous = copies.at(-1)!;
  const document = entered.ownerDocument!, reset = document.createElementNS(entered.namespaceURI,'sound');
  const pedals = new Map<number,string|number>(), instruments = new Map<string,Set<string>>();
  let changedDynamics = false;
  for (const measure of copies) for (const entry of childElements(measure)) {
    const direction = entry.localName === 'direction' ? entry : undefined;
    const sound = direction ? child(direction,'sound') : entry.localName === 'sound' ? entry : undefined;
    if (!sound && !direction) continue;
    if (sound?.hasAttribute('dynamics')) changedDynamics = true;
    const controls = localPlaybackControlSpecs(direction,sound);
    for (const pedal of controls.pedals) pedals.set(pedal.controller,pedal.value);
    for (const patch of controls.instruments) {
      const id = patch.getAttribute('id')!, fields = instruments.get(id) ?? new Set<string>();
      for (const value of childElements(patch)) fields.add(value.localName!);
      instruments.set(id,fields);
    }
  }
  let globalDynamicsAtEntry = false;
  for (const entry of childElements(entered)) {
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
      const initial = value ?? (field === 'midi-channel' ? implicitInstrumentChannel(document.documentElement!,id) : defaults[field]);
      if (initial !== undefined) appendElement(patch,field,initial);
    }
    if (childElements(patch).length) reset.appendChild(patch);
  }
  if (reset.attributes.length || childElements(reset).length) entered.insertBefore(reset,
    childElements(entered).find(value => !['print','attributes','bookmark','link'].includes(value.localName!) && !(value.localName==='barline' && value.getAttribute('location')==='left')) ?? null);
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

interface WindowControl {
  direction?: Element;
  sound?: Element;
  at: Fraction;
  playable: boolean;
}

/** Copy effective author declarations onto the first retained beat after a structural cut. */
export function prepareWrittenWindowControls(controls: WindowControl[], start: Fraction, end: Fraction) {
  const dynamics = new Map<string, WindowControl>(), instruments = new Map<string, Map<string,Element>>();
  const entryPedals = new Map<number,string|number>(), exitPedals = new Map<number,string|number>();
  const placed = controls.filter(control=>control.playable).sort((a,b)=>a.at.compare(b.at));
  for (const control of placed) {
    const { direction, sound, at } = control;
    if (at.compare(end)>=0) break;
    const local = localPlaybackControlSpecs(direction,sound), opening = at.compare(start)<0;
    if (opening && sound?.hasAttribute('dynamics')) {
      const staff = direction ? childText(direction,'staff') ?? '' : '';
      if (!staff) dynamics.clear();
      dynamics.set(staff,control);
    }
    if (opening) for (const patch of local.instruments) {
      const id = patch.getAttribute('id')!, fields = instruments.get(id) ?? new Map<string,Element>();
      for (const value of childElements(patch)) fields.set(value.localName!,value);
      instruments.set(id,fields);
    }
    for (const {controller,value} of local.pedals) {
      exitPedals.set(controller,value);
      if (opening) entryPedals.set(controller,value);
    }
  }
  function pedalAttribute(controller:number) {
    return controller===64 ? 'damper-pedal' : controller===66 ? 'sostenuto-pedal' : 'soft-pedal';
  }
  function pastSound(measure:Element) {
    const sound = measure.ownerDocument!.createElementNS(measure.namespaceURI,'sound');
    for (const [controller,value] of entryPedals) sound.setAttribute(pedalAttribute(controller),
      typeof value === 'number' ? value===0 ? 'no' : 'yes' : value);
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
    open(measure:Element) {
      const anchor=childElements(measure).find(value=>!['attributes','print','bookmark','link'].includes(value.localName!) && !(value.localName==='barline' && value.getAttribute('location')==='left'));
      const sound=pastSound(measure);
      if (sound.attributes.length || childElements(sound).length) measure.insertBefore(sound,anchor??null);
      for (const [staff,state] of dynamics) if (staff) {
        const direction=measure.ownerDocument!.createElementNS(measure.namespaceURI,'direction');
        appendElement(appendElement(direction,'direction-type'),'dynamics');
        appendElement(direction,'staff',staff);
        appendElement(direction,'sound').setAttribute('dynamics',state.sound!.getAttribute('dynamics')!);
        measure.insertBefore(direction,anchor??null);
      }
    },
    close(measure:Element, current:Fraction, expected:Fraction, divisions:Fraction) {
      const sound=measure.ownerDocument!.createElementNS(measure.namespaceURI,'sound');
      for (const [controller,value] of exitPedals) if (value!=='no' && Number(value)!==0) sound.setAttribute(pedalAttribute(controller),'no');
      if (!sound.attributes.length) return;
      if (!current.equals(expected)) appendElement(sound,'offset',decimalText(expected.sub(current).mul(divisions)));
      const bar=childElements(measure,'barline').find(value=>(value.getAttribute('location')??'right')==='right');
      measure.insertBefore(sound,bar??null);
    },
  };
}
