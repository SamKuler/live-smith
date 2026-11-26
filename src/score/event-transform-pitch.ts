import Fraction from 'fraction.js';
import { pitchToMidi } from './index.js';
import { ScoreError, WRITTEN_PITCH_STEPS, type WrittenPitch, type ScoreEventTransform } from './types.js';

export interface TransformPitchContext { transpose: number; transposeDiatonic?: number | undefined }
export const stepIndex = (pitch: WrittenPitch) => pitch.octave * 7 + WRITTEN_PITCH_STEPS.indexOf(pitch.step);
function spellCoordinate(soundingWritten:number,diatonic:number):WrittenPitch {
  const octave = Math.floor(diatonic / 7), step = WRITTEN_PITCH_STEPS[((diatonic % 7) + 7) % 7]!;
  const natural = { step, octave }, alter = new Fraction(soundingWritten).sub(pitchToMidi({step,octave:0})+octave*12).valueOf();
  return { ...natural, ...(alter ? { alter } : {}) };
}
export function spelled(soundingWritten:number,diatonic:number):WrittenPitch {
  const pitch=spellCoordinate(soundingWritten,diatonic);
  pitchToMidi(pitch);
  return pitch;
}
/** Prefer the smallest alteration; equal candidates retain the source's sharp/flat direction. */
function respellCoordinate(value:number,preferred:WrittenPitch,bounded:boolean):WrittenPitch {
  const near = Math.floor(value / 12) - 1;
  const candidates = [near - 1, near, near + 1].flatMap(octave => bounded && (octave < 0 || octave > 9) ? [] : WRITTEN_PITCH_STEPS.map((_,step)=>spellCoordinate(value,7*octave+step)));
  const direction = (preferred.alter ?? 0) < 0 ? -1 : 1;
  candidates.sort((a, b) => Math.abs(a.alter ?? 0) - Math.abs(b.alter ?? 0) || Number(Math.sign(b.alter ?? direction) === direction) - Number(Math.sign(a.alter ?? direction) === direction) || Math.abs(stepIndex(a) - stepIndex(preferred)) - Math.abs(stepIndex(b) - stepIndex(preferred)));
  if (!candidates.length) throw new ScoreError('invalid-edit', 'Choose a valid written pitch.');
  return candidates[0]!;
}

export function respellScorePitch(value:number,preferred:WrittenPitch):WrittenPitch {
  return respellCoordinate(value,preferred,true);
}

/** Shared read-only pitch calculation for the XML writer and interactive projection. */
export function resolveTransformPitch(input: {
  root: Readonly<{ pitch: WrittenPitch; soundingPitch: number; transpose: number; transposeDiatonic?: number | undefined }>;
  originalPitch: Readonly<WrittenPitch>;
  rootTarget: Readonly<TransformPitchContext>;
  target: Readonly<TransformPitchContext>;
  interval?: Readonly<NonNullable<ScoreEventTransform['pitch']>> | undefined;
  outputShift?:Readonly<{chromatic:number;diatonic:number}>;
}): { pitch: WrittenPitch; soundingPitch: number } {
  const { root, originalPitch, rootTarget, target, interval } = input;
  const chromatic = interval?.chromatic ?? 0, diatonic = interval?.diatonic ?? 0;
  const soundingPitch = interval?.basis === 'written' ? root.soundingPitch - root.transpose + chromatic + rootTarget.transpose : root.soundingPitch + chromatic;
  const writtenValue = new Fraction(soundingPitch).sub(target.transpose).valueOf();
  const finalValue=new Fraction(writtenValue).sub(input.outputShift?.chromatic??0).valueOf();
  let pitch: WrittenPitch;
  if (!chromatic && !diatonic && finalValue === pitchToMidi(originalPitch)) pitch = { ...originalPitch };
  else {
    const reference = interval?.basis === 'written' ? rootTarget : root;
    const adjustment = reference.transpose === target.transpose ? 0 : reference.transposeDiatonic !== undefined && target.transposeDiatonic !== undefined ? reference.transposeDiatonic - target.transposeDiatonic : undefined;
    let writtenDegree=stepIndex(root.pitch)+diatonic;
    if (adjustment===undefined) {
      const preferred=spellCoordinate(pitchToMidi(root.pitch)+chromatic,writtenDegree);
      writtenDegree=stepIndex(respellCoordinate(writtenValue,preferred,!input.outputShift));
    } else writtenDegree+=adjustment;
    pitch=spelled(finalValue,writtenDegree-(input.outputShift?.diatonic??0));
  }
  return { pitch, soundingPitch };
}
