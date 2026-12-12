import type { Element } from '@xmldom/xmldom';
import type { MidiEvent } from 'midi-file';
import { playbackInteger, playbackNumber } from './playback-instruments.js';
import { performancePosition } from './annotation-time.js';
import { contextAt, type IndexedScoreMeasure } from './index.js';
import { alternatePlaybackRole } from './staff-role-types.js';
import type { MeasureTimeline } from './measure-timeline.js';
import type Fraction from 'fraction.js';
import { child, childElements, childText } from './xml.js';

export function alternateControlStaff(clock: MeasureTimeline, origin: IndexedScoreMeasure, at: Fraction, direction?: Element) {
  const staff = direction && childText(direction, 'staff');
  if (!staff) return;
  const offset = at.sub(clock.start(origin));
  if (offset.compare(0) >= 0 && offset.compare(origin.span) < 0) return alternatePlaybackRole(contextAt(origin, offset, Number(staff)).role);
  const phase = clock.controlPhase(at, clock.intervalAt(origin, at) ?? (at.compare(0) < 0 ? -1 : clock.intervals.length));
  if (offset.compare(0) > 0) {
    const left = clock.locate(origin.partId, at, 'end', phase);
    // A direction arriving from the previous bar can have its own terminal declaration
    // before the next bar establishes a different staff context for its attacks.
    if (left.kind === 'measure' && left.offset.equals(left.measure.span) && left.measure.entries.some(entry =>
      entry.before.equals(left.offset) && entry.node.nodeType === 1 && entry.node.localName === 'attributes' &&
      entry.node.namespaceURI === left.measure.element.namespaceURI && childElements(entry.node,'staff-details').some(details =>
        Number(details.getAttribute('number') ?? 1) === Number(staff) && child(details,'staff-type'))))
      return alternatePlaybackRole(contextAt(left.measure, left.offset, Number(staff)).role);
  }
  const position = clock.locate(origin.partId, at, 'start', phase);
  if (position.kind === 'measure') return alternatePlaybackRole(contextAt(position.measure, position.offset, Number(staff)).role);
  return alternatePlaybackRole(position.before?.contexts.at(-1)?.staffSetups.get(Number(staff))?.role);
}

export function pedalMidiValue(value: number | string): number {
  return typeof value === 'number' ? value : value === 'yes' ? 127 : value === 'no' ? 0 :
    playbackInteger(Math.round(playbackNumber(value,'pedal percentage') * 1.27),0,127,'pedal percentage');
}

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

/** A playback sound may stand directly in a measure or belong to a direction. */
export function playbackSound(element: Element): Element | undefined {
  return element.localName === 'direction' ? child(element, 'sound') : element.localName === 'sound' ? element : undefined;
}

/** An inferred pedal follows its direction. Explicit sound instructions use the child sound's own offset. */
export function localPlaybackPoints(element: Element, base: Fraction, divisions: Fraction) {
  const direction = element.localName === 'direction' ? element : undefined;
  const sound = playbackSound(element);
  const at = performancePosition(sound ?? element, base, divisions, direction);
  const pass = sound?.getAttribute('time-only') ?? null;
  if (direction && sound && !sound.hasAttribute('damper-pedal')) {
    const written = localPlaybackControlSpecs(direction, undefined);
    if (written.pedals.length || written.invalidPedal) {
      const markAt = performancePosition(direction, base, divisions, direction);
      if (!markAt.equals(at)) return [
        { direction, sound:undefined, specs:written, at:markAt, pass },
        { direction, sound, specs:localPlaybackControlSpecs(undefined,sound), at, pass },
      ];
    }
  }
  return [{direction, sound, specs:localPlaybackControlSpecs(direction,sound), at, pass}];
}

/** Local controls in playing staves, with offsets in the source part's clock. */
export function soundingPlaybackPoints(measure: IndexedScoreMeasure, entry: IndexedScoreMeasure['entries'][number], clock: MeasureTimeline) {
  if (entry.node.nodeType !== 1 || entry.node.namespaceURI !== measure.element.namespaceURI) return [];
  const element = entry.node as Element;
  if (element.localName !== 'sound' && element.localName !== 'direction') return [];
  return localPlaybackPoints(element,measure.start.add(entry.before),entry.divisions)
    .filter(point => !alternateControlStaff(clock,measure,clock.at(measure,point.at),point.direction));
}

export function hasDeclaredInstrumentControl(definition: Element): boolean {
  return ['midi-bank', 'midi-program', 'volume', 'pan'].some(field => !!child(definition, field));
}

/** A channel change sends the full current patch, other changes send only the written fields. */
export function projectsInstrumentField(patch: Element, field?: string): boolean {
  if (child(patch, 'midi-channel')) return true;
  return field ? !!child(patch, field) : hasDeclaredInstrumentControl(patch);
}

export function instrumentControlField(event: MidiEvent): string | undefined {
  if (event.type === 'programChange') return 'midi-program';
  if (event.type !== 'controller') return undefined;
  switch (event.controllerType) {
    case 0: case 32: return 'midi-bank';
    case 7: return 'volume';
    case 10: return 'pan';
  }
}
