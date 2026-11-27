import { measureKey, type MeasureTimeline } from './measure-timeline.js';
import Fraction from 'fraction.js';
import { shiftedPitch } from './pitch-arithmetic.js';
import type { Element } from '@xmldom/xmldom';
import { contextAt, pitchToMidi, soundingPitchFraction, type IndexedScoreMeasure, type IndexedScoreNote, type InstrumentTransposition } from './index.js';
import { spelled, stepIndex } from './event-transform-pitch.js';
import type { ScorePitchView, WrittenPitch } from './types.js';
import { child, childElements, childText } from './xml.js';

export const nativePitchView = (root: Element): ScorePitchView =>
  childElements(root, 'defaults').some(defaults => child(defaults, 'concert-score')) ? 'concert' : 'written';
export const unison = { chromatic: 0, diatonic: 0 };
export interface PitchViewInterval { chromatic: number; diatonic: number; historical?: true }
/** Unversioned portable bodies used Fraction's approximation of numeric pitch coordinates. */
const historicalShift = (pitch: number, delta: number) => new Fraction(pitch).add(delta).valueOf();
const inverse = (value: PitchViewInterval): PitchViewInterval => ({ chromatic: -value.chromatic, diatonic: -value.diatonic });
export function isOctave(value: InstrumentTransposition) {
  return Number.isInteger(value.chromatic / 12) && (value.diatonic === undefined || value.diatonic === value.chromatic / 12 * 7);
}
function interval(source: InstrumentTransposition, target: InstrumentTransposition, fifths: number, historical = false): PitchViewInterval {
  const chromatic = (historical ? historicalShift : shiftedPitch)(source.chromatic, -target.chromatic);
  const precision = historical ? {historical: true as const} : {};
  if (!chromatic && source.diatonic === target.diatonic) return unison;
  if (source.diatonic !== undefined && target.diatonic !== undefined)
    return { chromatic, diatonic: source.diatonic - target.diatonic, ...precision };
  let diatonic = Math.round(7 * chromatic / 12);
  const result = fifths + 7 * chromatic - 12 * diatonic;
  if (Math.abs(result) > 7) diatonic += Math.round(result / 12);
  return { chromatic, diatonic, ...precision };
}
export function viewInterval(measure: IndexedScoreMeasure, at: Fraction, staff: number, native: ScorePitchView, target: ScorePitchView, historical = false): PitchViewInterval {
  if (native === target) return unison;
  return contextViewInterval(contextAt(measure, at, staff), native, target, undefined, historical);
}
function nativeTranspose(context: ReturnType<typeof contextAt>): InstrumentTransposition {
  return { chromatic: context.transpose, ...(context.transposeDiatonic !== undefined ? { diatonic: context.transposeDiatonic } : {}) };
}
export function viewTransposition(context: ReturnType<typeof contextAt>, native: ScorePitchView, target: ScorePitchView): InstrumentTransposition {
  const source = nativeTranspose(context);
  if (target === native) return source;
  if (target === 'written') return context.partTranspose?.interval ?? source;
  return isOctave(source) ? source : unison;
}
export function contextViewInterval(context: ReturnType<typeof contextAt>, native: ScorePitchView, target: ScorePitchView, fifths?: number, historical = false): PitchViewInterval {
  if (native === target) return unison;
  const source = nativeTranspose(context);
  return interval(source, viewTransposition(context, native, target), fifths ?? (Number(context.key && childText(context.key, 'fifths')) || 0), historical);
}
export function mapViewPitch(pitch: WrittenPitch, value: PitchViewInterval, reverse = false): WrittenPitch {
  if (!value.chromatic && !value.diatonic) return { ...pitch };
  const change = reverse ? inverse(value) : value;
  const degree = stepIndex(pitch) + change.diatonic;
  if (value.historical) {
    const written = pitchToMidi({...pitch,alter:0}) + (pitch.alter ?? 0);
    return spelled(new Fraction(historicalShift(written, change.chromatic)), degree, n => n.valueOf());
  }
  return spelled(soundingPitchFraction(pitch, change.chromatic), degree);
}
export function mapViewFifths(fifths: number, value: PitchViewInterval, reverse = false): number {
  const change = reverse ? inverse(value) : value;
  return fifths + 7 * change.chromatic - 12 * change.diatonic;
}
/** Written-to-written interval for transferring the same sounding material between locations. */
export function transferInterval(source: ReturnType<typeof contextAt>, target: ReturnType<typeof contextAt>): PitchViewInterval {
  return interval(nativeTranspose(source), nativeTranspose(target), Number(source.key && childText(source.key, 'fifths')) || 0);
}

export interface SustainPitchContext { attack: ReturnType<typeof contextAt>; fragment: ReturnType<typeof contextAt> }
export function croppedPitchContext(clock: MeasureTimeline, note: IndexedScoreNote, offset: Fraction): SustainPitchContext | undefined {
  const bar = clock.measureMap.get(measureKey(note.view.partId, note.view.measureIndex))!;
  const start = clock.at(bar, new Fraction(note.view.at)), where = clock.locate(note.view.partId, start.add(offset));
  const location = where.kind === 'measure' ? where.measure : where.before ?? where.after;
  if (!location) return;
  const at = where.kind === 'measure' ? where.offset : where.before ? location.span : new Fraction(0);
  return { attack: contextAt(bar, new Fraction(note.view.at).sub(bar.start), note.view.staff), fragment: contextAt(location, at, note.view.staff) };
}
export function fragmentViewInterval(segment: SustainPitchContext, native: ScorePitchView, view: ScorePitchView, historical = false) {
  return interval(nativeTranspose(segment.attack), viewTransposition(segment.fragment, native, view), Number(segment.attack.key && childText(segment.attack.key, 'fifths')) || 0, historical);
}
export function transferViewPitch(pitch: WrittenPitch, from: ReturnType<typeof contextAt>, to: ReturnType<typeof contextAt>, native: ScorePitchView, view: ScorePitchView) {
  const fifths = mapViewFifths(Number(from.key && childText(from.key, 'fifths')) || 0, contextViewInterval(from, native, view));
  return mapViewPitch(pitch, interval(viewTransposition(from, native, view), viewTransposition(to, native, view), fifths));
}
/** Transfer a spelled pitch between sustain segments in the representation used by the editor. */
export function sustainPitch(pitch: WrittenPitch, from: ReturnType<typeof contextAt>, to: ReturnType<typeof contextAt>, native: ScorePitchView, view: ScorePitchView): WrittenPitch {
  const shown = mapViewPitch(pitch, contextViewInterval(from, native, view));
  return mapViewPitch(transferViewPitch(shown, from, to, native, view), contextViewInterval(to, native, view), true);
}
