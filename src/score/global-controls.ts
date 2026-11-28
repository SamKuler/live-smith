import Fraction from 'fraction.js';
import { primaryTime } from './measure-declarations.js';
import { uiMessage, type UiMessageDescriptor } from '../i18n/ui-message.js';
import type { Element } from '@xmldom/xmldom';
import type { MidiEvent } from 'midi-file';
import { performancePosition } from './annotation-time.js';
import type { IndexedScoreMeasure, ScoreStreamAnchor } from './index.js';
import { scoreMeterEvent } from './meter-projection.js';
import { metronomeRates } from './rhythm-time.js';
import { child, childElements, childText } from './xml.js';
import { ScoreError, type NoteValue } from './types.js';

export const DEFAULT_PLAYBACK_TEMPO = 500000;
export function midiTempoPeriod(bpm:number):number | undefined {
  const period=Math.round(60000000 / bpm);
  return Number.isSafeInteger(period) && period>=1 && period<=0xffffff ? period : undefined;
}
export function performanceTempoBpm(period: number): number {
  const exact=60000000/period;
  for(let digits=0;digits<7;digits++) {
    const candidate=Number(exact.toFixed(digits));
    if(midiTempoPeriod(candidate)===period)return candidate;
  }
  return exact;
}

export interface GlobalControl { part: string; measure: number; at: Fraction; anchor: Fraction; key: 'tempo' | 'meter'; event: MidiEvent; pass?: number[]; element: Element; owner: Element }
const fail = (message: string | UiMessageDescriptor): never => { throw new ScoreError('unsupported-musicxml', message); };
export function playbackPasses(value: string | null, strict = true): number[] | undefined {
  if (value === null) return undefined;
  const result = value.split(',').map(item => Number(item.trim()));
  if (result.every(pass => Number.isSafeInteger(pass) && pass > 0)) return result;
  // An unreadable condition establishes no performed visit for a hidden local event.
  if (!strict) return [];
  if (result.some(pass => !Number.isFinite(pass))) fail(uiMessage('MIDI export requires a finite {label}.', { label: uiMessage('repeat pass') }));
  return fail('MIDI export requires positive numeric playback passes.');
}
export interface WrittenTempoDeclaration {
  element: Element;
  at: Fraction;
  condition: string | null;
}

/** An explicit sound supplies its own visit condition. A printed metronome supplies an unconditional tempo. */
export function writtenTemposAt(owner:Element, anchor:Fraction, divisions:Fraction):WrittenTempoDeclaration[] {
  if (owner.localName!=='direction'&&owner.localName!=='sound') return [];
  const direction=owner.localName==='direction'?owner:undefined;
  const sound=direction?child(direction,'sound'):owner;
  const explicit=sound?.hasAttribute('tempo');
  const elements=explicit?[sound!]:direction?childElements(direction,'direction-type').flatMap(type=>childElements(type,'metronome')):[];
  if (!elements.length) return [];
  const at=performancePosition(sound??owner,anchor,divisions,direction);
  return elements.map(element=>({element,at,condition:explicit?sound!.getAttribute('time-only'):null}));
}

/** Read global controls at an indexed XML entry without assigning instruments. */
export function globalControlsAt(measure: IndexedScoreMeasure, entry: ScoreStreamAnchor, includeMeter = true, includeTempo = true): GlobalControl[] {
  if (entry.node.nodeType !== 1) return [];
  const owner = entry.node as Element;
  if (owner.namespaceURI !== measure.element.namespaceURI) return [];
  const anchor = measure.start.add(entry.before), result: GlobalControl[] = [];
  const add = (element: Element, at: Fraction, key: 'tempo' | 'meter', event: MidiEvent, pass?: number[]) => result.push({ part: measure.partId, measure: measure.measureIndex, at, anchor, key, event, element, owner, ...(pass ? { pass } : {}) });
  const time = owner.localName === 'attributes' ? primaryTime(owner) : undefined;
  if (time && includeMeter) {
    let event: MidiEvent | undefined; try { event = scoreMeterEvent(time); } catch { return fail('MIDI export cannot represent this meter.'); }
    if (event) add(time, anchor, 'meter', event);
  }
  if (!includeTempo) return result;
  for (const {element,at,condition} of writtenTemposAt(owner,anchor,entry.divisions)) {
    const explicit=element.localName==='sound';
    let bpm:number;
    if (explicit) {
      bpm=Number(element.getAttribute('tempo'));
      if (!Number.isFinite(bpm)) fail(uiMessage('MIDI export requires a finite {label}.',{label:uiMessage('tempo')}));
      if (bpm<=0) fail('MIDI export requires a positive explicit tempo.');
    } else {
      const unit=childText(element,'beat-unit'), rate=childText(element,'per-minute');
      if (!unit||!rate) return fail('MIDI export requires a numeric metronome beat and rate.');
      try {
        bpm=metronomeRates({value:unit as NoteValue,dots:childElements(element,'beat-unit-dot').length}, rate).quartersPerMinute.valueOf();
      } catch { return fail('MIDI export requires a numeric metronome beat and rate.'); }
    }
    const microsecondsPerBeat=midiTempoPeriod(bpm)??fail(explicit?'MIDI export cannot represent this MIDI tempo.':'MIDI export cannot represent this metronome tempo.');
    add(element,at,'tempo',{type:'setTempo',deltaTime:0,microsecondsPerBeat},playbackPasses(condition));
  }
  return result;
}
