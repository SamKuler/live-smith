import Fraction from 'fraction.js';
import { primaryTime } from './measure-declarations.js';
import { uiMessage, type UiMessageDescriptor } from '../i18n/ui-message.js';
import type { Element } from '@xmldom/xmldom';
import type { MidiEvent } from 'midi-file';
import { performancePosition } from './annotation-time.js';
import type { IndexedScoreMeasure, ScoreStreamAnchor } from './index.js';
import { scoreMeterEvent } from './meter-projection.js';
import { durationBeats } from './rhythm-time.js';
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
  if (owner.localName !== 'direction' && owner.localName !== 'sound') return result;
  const direction = owner.localName === 'direction' ? owner : undefined, sound = direction ? child(direction, 'sound') : owner;
  if (!sound?.hasAttribute('tempo') && !direction?.getElementsByTagName('metronome').length) return result;
  const at = performancePosition(sound ?? owner, anchor, entry.divisions, direction);
  const pass = playbackPasses(sound?.getAttribute('time-only') ?? null);
  if (sound?.hasAttribute('tempo')) {
    const tempo = Number(sound.getAttribute('tempo'));
    if (!Number.isFinite(tempo)) fail(uiMessage('MIDI export requires a finite {label}.', { label: uiMessage('tempo') }));
    if (tempo <= 0) fail('MIDI export requires a positive explicit tempo.');
    const microsecondsPerBeat = midiTempoPeriod(tempo) ?? fail('MIDI export cannot represent this MIDI tempo.');
    add(sound, at, 'tempo', { type: 'setTempo', deltaTime: 0, microsecondsPerBeat }, pass);
  } else if (direction) for (const type of childElements(direction, 'direction-type')) for (const metronome of childElements(type, 'metronome')) {
    const unit = childText(metronome, 'beat-unit'), perMinute = childText(metronome, 'per-minute');
    if (!unit || !perMinute) fail('MIDI export requires a numeric metronome beat and rate.');
    let bpm: number;
    try {
      bpm = new Fraction(perMinute!).mul(durationBeats({ value: unit as NoteValue, dots: childElements(metronome,'beat-unit-dot').length })).valueOf();
    } catch {
      return fail('MIDI export requires a numeric metronome beat and rate.');
    }
    const microsecondsPerBeat = midiTempoPeriod(bpm) ?? fail('MIDI export cannot represent this metronome tempo.');
    add(metronome, at, 'tempo', { type: 'setTempo', deltaTime: 0, microsecondsPerBeat });
  }
  return result;
}
