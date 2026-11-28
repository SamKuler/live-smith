import type { Element } from '@xmldom/xmldom';
import type { Instrument } from './midi-export.js';
import { uiMessage, type UiMessageDescriptor } from '../i18n/ui-message.js';
import { ScoreError, type ScorePerformanceGroup } from './types.js';
import { childElements, childText } from './xml.js';

const fail = (message: string | UiMessageDescriptor): never => {
  throw new ScoreError('unsupported-musicxml', message);
};
export const playbackNumber = (value: string, label: string): number => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) fail(uiMessage('MIDI export requires a finite {label}.', { label: uiMessage(label) }));
  return parsed;
};
export const playbackInteger = (value: number, min: number, max: number, label: string): number => {
  if (!Number.isSafeInteger(value) || value < min || value > max)
    fail(uiMessage('MIDI export cannot represent this {label}.', { label: uiMessage(label) }));
  return value;
};

/** MusicXML stores unpitched keys as 1–128. MIDI note messages use 0–127. */
export function midiUnpitchedKey(text: string | undefined): number | undefined {
  const value = Number(text);
  return Number.isInteger(value) && value >= 1 && value <= 128 ? value - 1 : undefined;
}

/** Fields that identify the sounding instrument and its route. */
export function routedInstrument(element: Element, fallback: Instrument): Instrument {
  const value = (name: string) => childText(element, name);
  const channel = value('midi-channel'),
    program = value('midi-program'),
    unpitched = value('midi-unpitched'),
    bank = value('midi-bank');
  const percussionKey = midiUnpitchedKey(unpitched);
  if (unpitched !== undefined && percussionKey === undefined) fail(uiMessage('MIDI export cannot represent this {label}.', {label:uiMessage('unpitched MIDI note')}));
  return {
    ...fallback,
    id: element.getAttribute('id') ?? fallback.id,
    ...(channel === undefined
      ? {}
      : { channel: playbackInteger(Number(channel), 1, 16, 'MIDI channel') - 1, explicit: true }),
    ...(program === undefined ? {} : { program: playbackInteger(Number(program), 1, 128, 'MIDI program') - 1 }),
    ...(percussionKey === undefined ? {} : {unpitched:percussionKey}),
    ...(bank === undefined ? {} : { bank: playbackInteger(Number(bank), 1, 16384, 'MIDI bank') - 1 }),
  };
}

/** Convert the remaining spatial and mix fields to MIDI 1.0 controls. */
export function instrument(element: Element, fallback: Instrument): Instrument {
  const value=(name:string)=>childText(element,name);
  const route=routedInstrument(element,fallback);
  if (value('elevation') !== undefined && playbackNumber(value('elevation')!, 'elevation') !== 0)
    fail('MIDI 1.0 export does not represent spatial elevation.');
  return {
    ...route,
    ...(value('volume') === undefined
      ? {}
      : { volume: playbackInteger(Math.round(playbackNumber(value('volume')!, 'volume') * 1.27), 0, 127, 'MIDI volume') }),
    ...(value('pan') === undefined
      ? {}
      : { pan: playbackInteger(Math.round(((playbackNumber(value('pan')!, 'pan') + 90) * 127) / 180), 0, 127, 'MIDI pan') }),
  };
}

export function boundPartChannels(groups: readonly ScorePerformanceGroup[]) {
  const bound = new Map<string, number>();
  for (const group of groups)
    if (group.kind === 'midi' && !group.routing) {
      for (const part of group.parts) if (!bound.has(part.partId)) bound.set(part.partId, part.channel - 1);
    }
  return bound;
}
export function instrumentPort(declaration: Element): number {
  const ports = childElements(declaration, 'midi-device').flatMap((device) =>
    device.hasAttribute('port') ? [playbackInteger(Number(device.getAttribute('port')), 1, 16, 'MIDI device port') - 1] : []
  );
  if (new Set(ports).size > 1) fail('MIDI export requires one explicit MIDI device port per part.');
  return ports[0] ?? 0;
}
/** Reserve explicit channels before assigning the remaining MusicXML instrument declarations. */
export function declaredInstrumentChannels(list: Element, bound = new Map<string, number>(), physical = true, visible?: ReadonlySet<string>, changes?: ReadonlyMap<string,Element[]>) {
  const parts = childElements(list, 'score-part').filter(part => !visible || visible.has(part.getAttribute('id')!)), occupied = new Set<string>();
  const bodies=new Map(childElements(list.parentNode as Element,'part').map(part=>[part.getAttribute('id'),part]));
  for (const part of parts) {
    const body=bodies.get(part.getAttribute('id'));
    const patches = changes ? changes.get(part.getAttribute('id')!) ?? [] : Array.from(body?.getElementsByTagNameNS(body.namespaceURI,'midi-instrument')??[]);
    const definitions=[...childElements(part,'midi-instrument'),...patches];
    for (const definition of definitions) {
      const channel = childText(definition, 'midi-channel');
      if (channel !== undefined) occupied.add(`${instrumentPort(part)}:${Number(channel) - 1}`);
    }
  }
  const channels = new Map<Element, number>();
  let logicalChannel = 16;
  for (const part of parts) {
    const definitions = childElements(part, 'midi-instrument'), fallback = bound.get(part.getAttribute('id')!), port = instrumentPort(part);
    for (const definition of definitions.length ? definitions : [part]) {
      const explicit = childText(definition, 'midi-channel');
      const channel = explicit !== undefined ? Number(explicit) - 1 : fallback ?? (physical ? Array.from({ length: 16 }, (_, i) => i).find(i => i !== 9 && !occupied.has(`${port}:${i}`)) : logicalChannel++);
      if (channel !== undefined) { channels.set(definition, channel); occupied.add(`${port}:${channel}`); }
    }
  }
  return { channels, occupied };
}

export function partInstruments(declaration: Element, channels: ReadonlyMap<Element, number>, read=instrument, selected?:ReadonlySet<string>): Instrument[] {
  const id = declaration.getAttribute('id')!,
    definitions = childElements(declaration, 'midi-instrument'), port = instrumentPort(declaration);
  const values: Instrument[] = [];
  for (const definition of definitions.length ? definitions : [declaration]) {
    if (selected && !selected.has(definition.getAttribute('id') ?? id)) continue;
    const channel = channels.get(definition);
    if (channel === undefined) fail('MIDI export has exhausted the available instrument channels.');
    values.push(
      read(definition, {
        id: definition.getAttribute('id') ?? id,
        port,
        channel: channel!,
        explicit: false,
        program: 0,
      })
    );
  }
  return values;
}
