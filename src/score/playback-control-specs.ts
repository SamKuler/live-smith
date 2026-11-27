import type { Element } from '@xmldom/xmldom';
import { child, childElements } from './xml.js';

export interface PedalControlSpec { controller: number; value: string | number }
/** Source controls that produce timed MIDI events; dynamics only affect notes. */
export function localPlaybackControlSpecs(direction: Element | undefined, sound: Element | undefined) {
  const pedals = new Map<number, (string | number)[]>();
  if (sound) for (const attribute of Array.from(sound.attributes)) {
    const controller = attribute.name === 'damper-pedal' ? 64 : attribute.name === 'soft-pedal' ? 67 : attribute.name === 'sostenuto-pedal' ? 66 : undefined;
    if (controller !== undefined) pedals.set(controller, [attribute.value]);
  }
  let invalidPedal = false;
  if (direction) for (const type of childElements(direction, 'direction-type')) for (const pedal of childElements(type).filter(value => value.localName === 'pedal')) {
    const kind = pedal.getAttribute('type');
    if (pedals.has(64)) {
      if (kind === 'change') pedals.set(64, [0, ...pedals.get(64)!]);
    } else if (kind === 'start' || kind === 'resume') pedals.set(64, [127]);
    else if (kind === 'stop' || kind === 'discontinue') pedals.set(64, [0]);
    else if (kind === 'change') pedals.set(64, [0, 127]);
    else if (kind !== 'continue') invalidPedal = true;
  }
  return {
    pedals: [...pedals].flatMap(([controller, values]) => values.map(value => ({ controller, value }))),
    instruments: sound ? childElements(sound).filter(value => value.localName === 'midi-instrument') : [],
    invalidPedal,
  };
}

/** Only an authored instrument field or a channel change projects that field onto a backing route. */
export function projectsInstrumentField(patch: Element, field?: string): boolean {
  if (child(patch, 'midi-channel')) return true;
  return field ? !!child(patch, field) : ['midi-bank','midi-program','volume','pan'].some(key => !!child(patch,key));
}
