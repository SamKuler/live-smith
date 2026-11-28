import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import type { IndexedScoreMeasure } from './index.js';
import type { MeasureTimeline } from './measure-timeline.js';
import type { ScoreProjectionVersion } from './types.js';
import { alternateControlStaff, localPlaybackPoints, localPlaybackControlSpecs, pedalMidiValue } from './playback-control-specs.js';
import { decimalText } from './rhythm-time.js';
import { appendElement, child, childElements, childText } from './xml.js';

export function controlElements(entry: Element) {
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

export type LocalControl = ReturnType<typeof controlElements> & { specs?:ReturnType<typeof localPlaybackControlSpecs> };
export type WrittenControl = LocalControl & { at: Fraction; phase: number };
export const controlOrder = (a: WrittenControl, b: WrittenControl) => a.at.compare(b.at) || a.phase - b.phase;

export type ControlPosition = 'before' | 'inside' | 'edge' | 'after';
export interface WindowControl extends WrittenControl {
  playable: boolean;
  alternate: boolean;
  position:ControlPosition;
  specs:ReturnType<typeof localPlaybackControlSpecs>;
}

export function pedalAttribute(controller:number) {
  return controller===64 ? 'damper-pedal' : controller===66 ? 'sostenuto-pedal' : 'soft-pedal';
}
export function pedalText(value:string|number) {
  return typeof value === 'number' ? value === 0 ? 'no' : 'yes' : value;
}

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
