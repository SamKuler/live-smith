import Fraction from 'fraction.js';
import { pitchFraction, pitchNumber } from './pitch-arithmetic.js';
import { pitchToMidi, soundingPitchFraction } from './index.js';
import { ScoreError, WRITTEN_PITCH_STEPS, type WrittenPitch, type ScoreEventTransform } from './types.js';

export interface TransformPitchContext { transpose: number; transposeDiatonic?: number | undefined }
export const stepIndex = (pitch: WrittenPitch) => pitch.octave * 7 + WRITTEN_PITCH_STEPS.indexOf(pitch.step);
export function transformDiatonic(from: TransformPitchContext, to: TransformPitchContext): number | undefined {
  if (from.transposeDiatonic !== undefined && to.transposeDiatonic !== undefined) return from.transposeDiatonic - to.transposeDiatonic;
  return from.transpose === to.transpose ? 0 : undefined;
}
function spellCoordinate(soundingWritten: Fraction, diatonic: number, asNumber = pitchNumber):WrittenPitch {
  const octave = Math.floor(diatonic / 7), step = WRITTEN_PITCH_STEPS[((diatonic % 7) + 7) % 7]!;
  const natural = { step, octave }, coordinate = pitchToMidi({step,octave:0}) + octave * 12;
  const alter = asNumber(soundingWritten.sub(coordinate));
  return { ...natural, ...(alter ? { alter } : {}) };
}
export function spelled(soundingWritten: Fraction, diatonic: number, asNumber = pitchNumber):WrittenPitch {
  const pitch=spellCoordinate(soundingWritten,diatonic,asNumber);
  pitchToMidi(pitch);
  return pitch;
}
/** Prefer the smallest alteration; equal candidates retain the source's sharp/flat direction. */
function respellCoordinate(value:Fraction,preferred:WrittenPitch,bounded:boolean):WrittenPitch {
  const near = Math.floor(pitchNumber(value) / 12) - 1;
  const candidates = [near - 1, near, near + 1].flatMap(octave => bounded && (octave < 0 || octave > 9) ? [] : WRITTEN_PITCH_STEPS.map((_,step)=>spellCoordinate(value,7*octave+step)));
  const direction = (preferred.alter ?? 0) < 0 ? -1 : 1;
  candidates.sort((a, b) => Math.abs(a.alter ?? 0) - Math.abs(b.alter ?? 0) || Number(Math.sign(b.alter ?? direction) === direction) - Number(Math.sign(a.alter ?? direction) === direction) || Math.abs(stepIndex(a) - stepIndex(preferred)) - Math.abs(stepIndex(b) - stepIndex(preferred)));
  if (!candidates.length) throw new ScoreError('invalid-edit', 'Choose a valid written pitch.');
  return candidates[0]!;
}

export function respellScorePitch(value:Fraction,preferred:WrittenPitch):WrittenPitch {
  return respellCoordinate(value,preferred,true);
}

/** Shared read-only pitch calculation for the XML writer and interactive projection. */
export function resolveTransformPitch(input: {
  root: Readonly<{ pitch: WrittenPitch; soundingPitch?: Fraction; transpose: number; transposeDiatonic?: number | undefined }>;
  originalPitch: Readonly<WrittenPitch>;
  originalTransposeDiatonic: number | undefined;
  rootTarget: Readonly<TransformPitchContext>;
  target: Readonly<TransformPitchContext>;
  interval?: Readonly<NonNullable<ScoreEventTransform['pitch']>> | undefined;
  outputShift?:Readonly<{chromatic:number;diatonic:number}>;
}): { pitch: WrittenPitch; soundingPitch: number } {
  const { root, originalPitch, rootTarget, target, interval } = input;
  const chromatic = interval?.chromatic ?? 0, diatonic = interval?.diatonic ?? 0;
  let sounding = (root.soundingPitch ?? soundingPitchFraction(root.pitch, root.transpose)).add(pitchFraction(chromatic));
  if (interval?.basis === 'written') sounding = sounding.sub(pitchFraction(root.transpose)).add(pitchFraction(rootTarget.transpose));
  const written = sounding.sub(pitchFraction(target.transpose));
  const finalValue = written.sub(pitchFraction(input.outputShift?.chromatic ?? 0));
  const reference = interval?.basis === 'written' ? rootTarget : root;
  // A tied segment can already carry its own spelling in the destination's notation.
  const originalDegreeShift = interval?.basis === 'written' ? rootTarget.transposeDiatonic : input.originalTransposeDiatonic;
  const sameSpelling = originalDegreeShift === undefined || target.transposeDiatonic === undefined ||
    originalDegreeShift - target.transposeDiatonic === (input.outputShift?.diatonic ?? 0);
  let pitch: WrittenPitch;
  if (!chromatic && !diatonic && sameSpelling && finalValue.equals(soundingPitchFraction(originalPitch))) pitch = { ...originalPitch };
  else {
    const adjustment = transformDiatonic(reference, target);
    let writtenDegree=stepIndex(root.pitch)+diatonic;
    if (adjustment===undefined) {
      const preferred=spellCoordinate(soundingPitchFraction(root.pitch, chromatic),writtenDegree);
      writtenDegree=stepIndex(respellCoordinate(written,preferred,!input.outputShift));
    } else writtenDegree+=adjustment;
    pitch=spelled(finalValue,writtenDegree-(input.outputShift?.diatonic??0));
  }
  return { pitch, soundingPitch: pitchNumber(sounding) };
}
