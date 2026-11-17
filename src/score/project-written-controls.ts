import { declaredInstrumentChannels } from './playback-routing.js';
import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import type { PlacedPart } from './project-measures.js';
import { localPlaybackControlSpecs } from './playback-control-specs.js';
import { decimalText } from './rhythm-time.js';
import { DEFAULT_SCORE_VELOCITY, velocityToSoundDynamics } from './playback-note.js';
import { appendElement, child, childElements, childText } from './xml.js';

/** MusicXML state changes outlive the measure that declares them. Each take enters with its own instrument and velocity. */
export function repeatWrittenControls(part: PlacedPart, entered: Element, previous: Element, copies: readonly Element[]) {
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
  if (changedDynamics) reset.setAttribute('dynamics', velocityToSoundDynamics(DEFAULT_SCORE_VELOCITY));
  const declaration = childElements(child(document.documentElement!,'part-list')!,'score-part').find(value => value.getAttribute('id')===part.element.getAttribute('id'))!;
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
    const last=part.measures.at(-1)!, entry=last.entries.at(-1);
    const offset=part.clock.scoreEnd.sub(part.clock.start(last)).sub(entry?.after??0);
    if (!offset.equals(0)) appendElement(release,'offset',decimalText(offset.mul(entry?.divisions??new Fraction(1))));
    const endBar=childElements(previous,'barline').find(bar=>(bar.getAttribute('location')??'right')==='right');
    previous.insertBefore(release,endBar??null);
  }
}

/** Resolve an implicit declaration in the assembled standard body when a later sound changed its channel. */
function implicitInstrumentChannel(root: Element, id: string): string | undefined {
  const { channels } = declaredInstrumentChannels(child(root, 'part-list')!);
  for (const [definition, channel] of channels) if (definition.getAttribute('id') === id) return String(channel + 1);
}
