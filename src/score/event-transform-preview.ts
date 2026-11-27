import { pitchNumber } from './pitch-arithmetic.js';
import Fraction from 'fraction.js';
import { measureTimeline, type MeasureTimeline } from './measure-timeline.js';
import { contextAt, soundingPitchFraction, type indexMusicXml } from './index.js';
import { resolveEventTransform } from './event-transform-plan.js';
import { resolveTransformPitch } from './event-transform-pitch.js';
import { ScoreError, WRITTEN_PITCH_STEPS, type ScoreEventTransform, type ScorePosition, type WrittenPitch } from './types.js';

export interface ProjectedTransformNote {
  sourceNoteId: string;
  sharedAt: string;
  position: ScorePosition | { kind:'shared'; partId:string; staff:number; voice:string; sharedAt:string; gap?:{start:string;end:string} };
  pitch?: WrittenPitch;
  soundingPitch?: number;
}
type Index = ReturnType<typeof indexMusicXml>;

/** Shared gaps retain the neighboring effective context and an explicit physical destination. */
function location(clock:MeasureTimeline,partId:string,at:Fraction,staff:number,voice:string) {
  const place=clock.locate(partId,at);
  if(place.kind==='measure')return {position:{partId,measureIndex:place.measure.measureIndex,offset:place.offset.toFraction(),staff,voice},context:contextAt(place.measure,place.offset,staff)};
  const owner=place.before??place.after;
  if(!owner||at.compare(0)<0)throw new ScoreError('invalid-edit','Choose a beat inside the score.');
  const position:ProjectedTransformNote['position']={kind:'shared',partId,staff,voice,sharedAt:at.toFraction(),...(at.compare(clock.scoreEnd)<0?{gap:{start:place.start.toFraction(),end:place.end.toFraction()}}:{})};
  return {position,context:contextAt(owner,place.before?owner.span:new Fraction(0),staff)};
}
function segmentShared(clock:MeasureTimeline,note:Index['notes'] extends Map<string,infer T>?T:never) {
  return clock.at(clock.measureMap.get(JSON.stringify([note.view.partId,note.view.measureIndex]))!,new Fraction(note.view.at));
}

/** Project existing segment identities without allocating copies or changing the indexed XML. */
export function projectEventTransform(index: Index, edit: Readonly<ScoreEventTransform>): { anchor: ProjectedTransformNote; notes: ProjectedTransformNote[] } {
  const clock=measureTimeline(index),changes = resolveEventTransform(index, edit), notes: ProjectedTransformNote[] = [];
  for (const change of changes) {
    const root = change.transform!.root, lanes = change.transform!.lanes;
    const rootLane = lanes.get(root.view.id)!,rootShared=segmentShared(clock,root);
    const rootTarget = location(clock, rootLane.partId, change.transform!.shared.start, rootLane.staff, rootLane.voice);
    for (const original of change.originals) {
      const lane = lanes.get(original.view.id)!;
      const sharedAt=segmentShared(clock,original).sub(rootShared).add(change.transform!.shared.start);
      const target = location(clock, lane.partId, sharedAt, lane.staff, lane.voice);
      const result = root.view.pitch ? resolveTransformPitch({
        root: { pitch: root.view.pitch, transpose: root.transpose, ...(root.transposeDiatonic !== undefined ? { transposeDiatonic: root.transposeDiatonic } : {}) },
        originalPitch: original.view.pitch!, rootTarget: rootTarget.context, target: target.context, interval: edit.pitch,
      }) : undefined;
      notes.push({ sourceNoteId: original.view.id, sharedAt:sharedAt.toFraction(), position: target.position, ...(result ? { pitch: result.pitch, soundingPitch: result.soundingPitch } : {}) });
    }
  }
  return { anchor: notes.find(note => note.sourceNoteId === edit.anchorNoteId)!, notes };
}

/** Invert the same spelling rule and verify that the requested anchor is representable. */
export function deriveTransformAnchorPitch(index: Index, edit: Readonly<Omit<ScoreEventTransform, 'pitch'>>, desired: Readonly<WrittenPitch>): ScoreEventTransform['pitch'] {
  const clock=measureTimeline(index),changes = resolveEventTransform(index, edit), change = changes.find(value => value.originals.some(note => note.view.id === edit.anchorNoteId))!;
  const root = change.transform!.root, anchor = index.notes.get(edit.anchorNoteId)!;
  if (!root.view.pitch || !anchor.view.pitch) return;
  const lane = change.transform!.lanes.get(anchor.view.id)!;
  const target = location(clock, lane.partId, segmentShared(clock,anchor).sub(segmentShared(clock,root)).add(change.transform!.shared.start), lane.staff, lane.voice);
  const step = (pitch: WrittenPitch) => pitch.octave * 7 + WRITTEN_PITCH_STEPS.indexOf(pitch.step);
  const adjustment = root.transpose === target.context.transpose ? 0 : root.transposeDiatonic !== undefined && target.context.transposeDiatonic !== undefined ? root.transposeDiatonic - target.context.transposeDiatonic : 0;
  const pitch = { basis: 'sounding' as const, chromatic: pitchNumber(soundingPitchFraction(desired, target.context.transpose).sub(soundingPitchFraction(root.view.pitch, root.transpose))), diatonic: step(desired) - step(root.view.pitch) - adjustment };
  const projected = projectEventTransform(index, { ...edit, pitch }).anchor.pitch;
  return projected?.step === desired.step && projected.octave === desired.octave && (projected.alter ?? 0) === (desired.alter ?? 0) ? pitch : undefined;
}
