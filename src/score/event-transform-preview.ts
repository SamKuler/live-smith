import Fraction from 'fraction.js';
import { contextAt, pitchToMidi, type indexMusicXml } from './index.js';
import { resolveEventTransform } from './event-transform-plan.js';
import { resolveTransformPitch } from './event-transform-pitch.js';
import { ScoreError, WRITTEN_PITCH_STEPS, type ScoreEventTransform, type ScorePosition, type WrittenPitch } from './types.js';

export interface ProjectedTransformNote {
  sourceNoteId: string;
  position: ScorePosition;
  pitch?: WrittenPitch;
  soundingPitch?: number;
}
type Index = ReturnType<typeof indexMusicXml>;

/** Existing spans own their positions; appended measures inherit the final meter and context. */
function location(index: Index, partId: string, at: Fraction, staff: number, voice: string) {
  const measures = index.measures.filter(value => value.partId === partId), last = measures.at(-1);
  const existing = measures.find(value => at.compare(value.start) >= 0 && at.compare(value.start.add(value.span)) < 0);
  if (!last || at.compare(0) < 0) throw new ScoreError('invalid-edit', 'Choose a beat inside the measure.');
  if (existing) {
    const offset = at.sub(existing.start);
    return { position: { partId, measureIndex: existing.measureIndex, offset: offset.toFraction(), staff, voice }, context: contextAt(existing, offset, staff) };
  }
  const span = last.meterGroups?.reduce((sum, group) => sum.add(new Fraction(group.beats * 4, group.beatType)), new Fraction(0));
  if (!span || span.compare(0) <= 0) throw new ScoreError('invalid-edit', 'Choose a beat inside the measure.');
  const relative = at.sub(last.start.add(last.span)), extra = relative.div(span).floor().valueOf(), offset = relative.sub(span.mul(extra));
  return { position: { partId, measureIndex: last.measureIndex + 1 + extra, offset: offset.toFraction(), staff, voice }, context: contextAt(last, last.span, staff) };
}

/** Project existing segment identities without allocating copies or changing the indexed XML. */
export function projectEventTransform(index: Index, edit: Readonly<ScoreEventTransform>): { anchor: ProjectedTransformNote; notes: ProjectedTransformNote[] } {
  const changes = resolveEventTransform(index, edit), notes: ProjectedTransformNote[] = [];
  for (const change of changes) {
    const root = change.transform!.root, lanes = change.transform!.lanes;
    const rootLane = lanes.get(root.view.id)!;
    const rootTarget = location(index, rootLane.partId, change.after.start, rootLane.staff, rootLane.voice);
    for (const original of change.originals) {
      const lane = lanes.get(original.view.id)!;
      const target = location(index, lane.partId, new Fraction(original.view.at).sub(change.before!.start).add(change.after.start), lane.staff, lane.voice);
      const result = root.view.pitch ? resolveTransformPitch({
        root: { pitch: root.view.pitch, soundingPitch: root.view.midiPitch!, transpose: root.transpose, ...(root.transposeDiatonic !== undefined ? { transposeDiatonic: root.transposeDiatonic } : {}) },
        originalPitch: original.view.pitch!, rootTarget: rootTarget.context, target: target.context, interval: edit.pitch,
      }) : undefined;
      notes.push({ sourceNoteId: original.view.id, position: target.position, ...(result ? { pitch: result.pitch, soundingPitch: result.soundingPitch } : {}) });
    }
  }
  return { anchor: notes.find(note => note.sourceNoteId === edit.anchorNoteId)!, notes };
}

/** Invert the same spelling rule and verify that the requested anchor is representable. */
export function deriveTransformAnchorPitch(index: Index, edit: Readonly<Omit<ScoreEventTransform, 'pitch'>>, desired: Readonly<WrittenPitch>): ScoreEventTransform['pitch'] {
  const changes = resolveEventTransform(index, edit), change = changes.find(value => value.originals.some(note => note.view.id === edit.anchorNoteId))!;
  const root = change.transform!.root, anchor = index.notes.get(edit.anchorNoteId)!;
  if (!root.view.pitch || !anchor.view.pitch) return;
  const lane = change.transform!.lanes.get(anchor.view.id)!;
  const target = location(index, lane.partId, new Fraction(anchor.view.at).sub(change.before!.start).add(change.after.start), lane.staff, lane.voice);
  const step = (pitch: WrittenPitch) => pitch.octave * 7 + WRITTEN_PITCH_STEPS.indexOf(pitch.step);
  const adjustment = root.transpose === target.context.transpose ? 0 : root.transposeDiatonic !== undefined && target.context.transposeDiatonic !== undefined ? root.transposeDiatonic - target.context.transposeDiatonic : 0;
  const pitch = { basis: 'sounding' as const, chromatic: new Fraction(pitchToMidi(desired)).add(target.context.transpose).sub(root.view.midiPitch!).valueOf(), diatonic: step(desired) - step(root.view.pitch) - adjustment };
  const projected = projectEventTransform(index, { ...edit, pitch }).anchor.pitch;
  return projected?.step === desired.step && projected.octave === desired.octave && new Fraction(projected.alter ?? 0).equals(desired.alter ?? 0) ? pitch : undefined;
}
