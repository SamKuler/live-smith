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

export function instrument(element: Element, fallback: Instrument): Instrument {
  const value = (name: string) => childText(element, name);
  const channel = value('midi-channel'),
    program = value('midi-program'),
    unpitched = value('midi-unpitched'),
    bank = value('midi-bank');
  if (value('elevation') !== undefined && playbackNumber(value('elevation')!, 'elevation') !== 0)
    fail('MIDI 1.0 export does not represent spatial elevation.');
  return {
    ...fallback,
    id: element.getAttribute('id') ?? fallback.id,
    ...(channel === undefined
      ? {}
      : { channel: playbackInteger(Number(channel), 1, 16, 'MIDI channel') - 1, explicit: true }),
    ...(program === undefined ? {} : { program: playbackInteger(Number(program), 1, 128, 'MIDI program') - 1 }),
    ...(unpitched === undefined ? {} : { unpitched: playbackInteger(Number(unpitched), 1, 128, 'unpitched MIDI note') - 1 }),
    ...(bank === undefined ? {} : { bank: playbackInteger(Number(bank), 1, 16384, 'MIDI bank') - 1 }),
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
export function partInstruments(declaration: Element, channels: ReadonlyMap<Element, number>): Instrument[] {
  const id = declaration.getAttribute('id')!,
    definitions = childElements(declaration, 'midi-instrument'), port = instrumentPort(declaration);
  const values: Instrument[] = [];
  for (const definition of definitions.length ? definitions : [declaration]) {
    const channel = channels.get(definition);
    if (channel === undefined) fail('MIDI export has exhausted the available instrument channels.');
    values.push(
      instrument(definition, {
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
