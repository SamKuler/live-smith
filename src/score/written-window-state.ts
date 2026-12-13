import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import type { IndexedScoreMeasure } from './index.js';
import { isInstrumentChangeElement, markInstrumentChange } from './instrument-change-read.js';
import type { MeasureTimeline } from './measure-timeline.js';
import { alternatePlaybackRole } from './staff-role-types.js';
import { alternateControlStaff, localPlaybackPoints, localPlaybackControlSpecs, pedalMidiValue } from './playback-control-specs.js';
import { decimalText } from './rhythm-time.js';
import { appendElement, child, childElements, childText } from './xml.js';

export function writtenControls(measures: readonly IndexedScoreMeasure[], clock: MeasureTimeline) {
  const controls = [];
  for (const measure of measures) for (const [entryIndex,entry] of measure.entries.entries()) {
    if (entry.node.nodeType !== 1 || entry.node.namespaceURI !== measure.element.namespaceURI) continue;
    const element = entry.node as Element;
    if (element.localName !== 'direction' && element.localName !== 'sound') continue;
    for (const point of localPlaybackPoints(element, clock.start(measure).add(entry.before), entry.divisions)) {
      const {at, direction} = point;
      const phase = clock.controlPhase(at, clock.intervalAt(measure, at) ?? (at.compare(0) < 0 ? -1 : clock.intervals.length));
      controls.push({ ...point, element, phase, measure, entryIndex, alternate:alternateControlStaff(clock, measure, at, direction) });
    }
  }
  return controls;
}

export interface WrittenControl {
  direction: Element | undefined;
  sound: Element | undefined;
  specs?: ReturnType<typeof localPlaybackControlSpecs>;
  at: Fraction;
  phase: number;
}
export const controlOrder = (a: WrittenControl, b: WrittenControl) => a.at.compare(b.at) || a.phase - b.phase;

/** The first program at the entry consumes its own bank or inherits the earlier one. */
export function omitReplacedPrograms(controls:readonly WrittenControl[], start:Fraction,
  inherited:(id:string)=>Set<string>|Map<string,Element>|undefined) {
  const selected=new Set<string>();
  for (const {sound,at,phase} of controls) {
    if (!sound || phase!==0 || !at.equals(start) || sound.hasAttribute('time-only')) continue;
    for (const patch of childElements(sound,'midi-instrument')) {
      const id=patch.getAttribute('id')!;
      if (selected.has(id) || !child(patch,'midi-program')) continue;
      selected.add(id);
      const fields=inherited(id);
      if (!fields) continue;
      fields.delete('instrument-change');
      fields.delete('midi-program');
      if (child(patch,'midi-bank')) fields.delete('midi-bank');
    }
  }
}

export type ControlPosition = 'before' | 'inside' | 'edge' | 'after';
export interface WindowControl extends WrittenControl {
  playable: boolean;
  alternate: ReturnType<typeof alternateControlStaff>;
  position:ControlPosition;
  specs:ReturnType<typeof localPlaybackControlSpecs>;
}

export function pedalAttribute(controller:number) {
  return controller===64 ? 'damper-pedal' : controller===66 ? 'sostenuto-pedal' : 'soft-pedal';
}
export function pedalText(value:string|number) {
  return typeof value === 'number' ? value === 0 ? 'no' : 'yes' : value;
}

export function prepareWrittenWindowControls(controls: WindowControl[], start: Fraction, end: Fraction, performedPedals:boolean, carryControls = false) {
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
      if (sound && child(patch,'midi-program')) {
        const identity = childElements(sound,'instrument-change').find(value=>value.getAttribute('id')===id);
        if (identity) fields.set('instrument-change',identity);
        else fields.delete('instrument-change');
      }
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
    omitReplacedPrograms(placed.filter(control=>control.position==='inside'),start,id=>instruments.get(id));
    for (const [id,fields] of instruments) {
      if (!fields.size) continue;
      const identity=fields.get('instrument-change');
      if (identity) {
        const copy = measure.ownerDocument!.importNode(identity,true);
        if (identity.parentElement && isInstrumentChangeElement(identity.parentElement)) markInstrumentChange(copy);
        sound.appendChild(copy);
      }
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
      if (!opening && !dynamics.size) return opened;
      const anchor=childElements(measure).find(value=>!['attributes','print','bookmark','link'].includes(value.localName!) && !(value.localName==='barline' && value.getAttribute('location')==='left'));
      if (opening) {
        const sound=pastSound(measure);
        if (sound.attributes.length || childElements(sound).length) {
          // Carried state still participates in resets at the next playback jump.
          if (!carryControls) measure.insertBefore(sound,anchor??null);
          opened.push({ direction:undefined, sound, at:start, phase:0 });
        }
      }
      // A staff-specific dynamic can survive a silent interval at the cut.
      for (const [staff,state] of dynamics) if (staff) {
        let before = anchor ?? null;
        const context = bar.contexts.find((entry,i) => !bar.contexts[i+1]?.at.equals(entry.at) &&
          (entry.at.equals(0) || entry.at.compare(span) < 0) && !alternatePlaybackRole(entry.staffSetups.get(Number(staff))?.role));
        if (!context) continue;
        const at = barStart.add(context.at);
        dynamics.delete(staff);
        if ([nextDynamics.get(''), nextDynamics.get(staff)].some(next => next && next.compare(at) <= 0)) continue;
        if (!context.at.equals(0)) {
          const change = bar.entries.find(entry => entry.before.equals(context.at) && entry.node.localName === 'attributes' &&
            entry.node.namespaceURI === measure.namespaceURI && entry.node.parentNode === measure)!;
          before = change.node as Element;
        }
        const direction=measure.ownerDocument!.createElementNS(measure.namespaceURI,'direction');
        appendElement(appendElement(direction,'direction-type'),'dynamics');
        appendElement(direction,'staff',staff);
        appendElement(direction,'sound').setAttribute('dynamics',state.sound!.getAttribute('dynamics')!);
        if (!carryControls) measure.insertBefore(direction,before);
        opened.push({ direction, sound:child(direction,'sound'), at, phase:0 });
      }
      return opened;
    },
    close(measure:Element, current:Fraction, expected:Fraction, divisions:Fraction) {
      const sound=measure.ownerDocument!.createElementNS(measure.namespaceURI,'sound');
      for (const [controller,value] of exitPedals) {
        const release = controller !== 67 && pedalMidiValue(value) >= 64;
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
