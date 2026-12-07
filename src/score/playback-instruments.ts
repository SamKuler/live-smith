import { MidiOutputLimitation } from './midi-output-limitation.js';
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
export function instrument(element: Element, fallback: Instrument, deferLimitations = false): Instrument {
  const route = routedInstrument(element,fallback);
  let issues = fallback.recordingIssues && new Map(fallback.recordingIssues);
  function field(name: string, decode: (raw: string) => number) {
    const raw = childText(element,name);
    if (raw === undefined) return;
    try {
      const result = decode(raw);
      issues?.delete(name);
      return result;
    } catch (error) {
      if (!deferLimitations || !(error instanceof ScoreError) || error.code !== 'unsupported-musicxml') throw error;
      (issues ??= new Map()).set(name,error);
    }
  }
  field('elevation',raw => {
    const value = playbackNumber(raw,'elevation');
    if (value !== 0) fail('MIDI 1.0 export does not represent spatial elevation.');
    return value;
  });
  const volume = field('volume',raw => playbackInteger(Math.round(playbackNumber(raw,'volume') * 1.27),0,127,'MIDI volume'));
  const pan = field('pan',raw => playbackInteger(Math.round((playbackNumber(raw,'pan') + 90) * 127 / 180),0,127,'MIDI pan'));
  if (volume !== undefined) route.volume = volume;
  if (pan !== undefined) route.pan = pan;
  if (issues?.size) route.recordingIssues = issues;
  else if (route.recordingIssues) delete route.recordingIssues;
  return route;
}

export function boundPartChannels(groups: readonly ScorePerformanceGroup[]) {
  const bound = new Map<string, number>();
  for (const group of groups)
    if (group.kind === 'midi' && !group.routing) {
      for (const part of group.parts) if (!bound.has(part.partId)) bound.set(part.partId, part.channel - 1);
    }
  return bound;
}
export function declaredDevicePorts(declaration: Element) {
  return childElements(declaration, 'midi-device').filter(device => device.hasAttribute('port')).map(device => ({
    id: device.getAttribute('id'), port: playbackInteger(Number(device.getAttribute('port')), 1, 16, 'MIDI device port') - 1,
  }));
}

/** Keep the writer's single-port route. In a multi-port declaration, a device without an ID applies to every instrument. */
export function instrumentDevicePorts(devices: ReturnType<typeof declaredDevicePorts>, instrumentId: string | null) {
  const first = devices[0]?.port ?? 0;
  if (devices.every(device => device.port === first)) return [first];
  const ports = devices.filter(device => device.id === null || device.id === instrumentId).map(device => device.port);
  return ports.length ? ports : [0];
}

export function instrumentPort(declaration: Element): number {
  return singleDevicePort(declaration,declaredDevicePorts(declaration));
}
export function singleDevicePort(declaration: Element, devices: ReturnType<typeof declaredDevicePorts>): number {
  const port = devices[0]?.port ?? 0;
  if (devices.some(device => device.port !== port)) MidiOutputLimitation.devicePorts(declaration.getAttribute('id')!,devices);
  return port;
}
export function partInstrumentDefinitions(part: Element) {
  const definitions = childElements(part,'midi-instrument');
  return definitions.length ? definitions : [part];
}
function* assignPartChannels(part: Element, fallback: number | undefined, automatic: (definition: Element) => number | undefined) {
  for (const definition of partInstrumentDefinitions(part)) {
    const explicit = childText(definition,'midi-channel');
    const channel = explicit !== undefined ? Number(explicit) - 1 : fallback ?? automatic(definition);
    if (channel !== undefined) yield [definition,channel] as const;
  }
}

/** Logical lanes identify instruments during one part's expression traversal. */
export function logicalPartChannels(part: Element, fallback: number | undefined) {
  let next = 16;
  return new Map(assignPartChannels(part,fallback,() => next++));
}

/** Reserve explicit channels before assigning the remaining MusicXML instrument declarations. */
export function declaredInstrumentChannels(list: Element, bound = new Map<string, number>(), physical = true, visible?: ReadonlySet<string>, changes?: ReadonlyMap<string,Element[]>,
  portFor?: (part: Element, id: string | null) => number) {
  const parts = childElements(list, 'score-part').filter(part => !visible || visible.has(part.getAttribute('id')!)), occupied = new Set<string>();
  const filePorts = new Map<Element,number>();
  function port(part: Element, definition: Element) {
    if (portFor) return portFor(part,definition.getAttribute('id'));
    let value = filePorts.get(part);
    if (value === undefined) { value = instrumentPort(part); filePorts.set(part,value); }
    return value;
  }
  const bodies=new Map(childElements(list.parentNode as Element,'part').map(part=>[part.getAttribute('id'),part]));
  for (const part of parts) {
    const body=bodies.get(part.getAttribute('id'));
    const patches = changes ? changes.get(part.getAttribute('id')!) ?? [] : Array.from(body?.getElementsByTagNameNS(body.namespaceURI,'midi-instrument')??[]);
    const definitions=[...childElements(part,'midi-instrument'),...patches];
    for (const definition of definitions) {
      const channel = childText(definition, 'midi-channel');
      if (channel !== undefined) occupied.add(`${port(part,definition)}:${Number(channel) - 1}`);
    }
  }
  const channels = new Map<Element, number>();
  let logicalChannel = 16;
  for (const part of parts) {
    const automatic = (definition: Element) => physical ? Array.from({ length: 16 }, (_, i) => i).find(i => i !== 9 && !occupied.has(`${port(part,definition)}:${i}`)) : logicalChannel++;
    for (const [definition,channel] of assignPartChannels(part,bound.get(part.getAttribute('id')!),automatic)) {
      channels.set(definition,channel);
      occupied.add(`${port(part,definition)}:${channel}`);
    }
  }
  return { channels, occupied };
}

export function partInstruments(declaration: Element, channels: ReadonlyMap<Element, number>, read=instrument, selected?:ReadonlySet<string>, port: number | ((id: string | null) => number) = instrumentPort(declaration)): Instrument[] {
  const id = declaration.getAttribute('id')!;
  const values: Instrument[] = [];
  for (const definition of partInstrumentDefinitions(declaration)) {
    if (selected && !selected.has(definition.getAttribute('id') ?? id)) continue;
    const channel = channels.get(definition);
    if (channel === undefined) fail('MIDI export has exhausted the available instrument channels.');
    values.push(
      read(definition, {
        id: definition.getAttribute('id') ?? id,
        port: typeof port === 'number' ? port : port(definition.getAttribute('id')),
        channel: channel!,
        explicit: false,
        program: 0,
      })
    );
  }
  return values;
}
