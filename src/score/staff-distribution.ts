import Fraction from 'fraction.js';
import { contextAt, type indexMusicXml, type IndexedScoreNote } from './index.js';
import { transferInterval } from './layout-pitch-interval.js';
import { transposeNotationPitch } from './layout-pitch.js';
import { measureKey, measureTimeline, type MeasureTimeline } from './measure-timeline.js';
import { recordedVisitVelocities } from './note-playback-controls.js';
import { playbackNoteOccurrences, playbackRuns } from './playback-clock.js';
import { DEFAULT_SCORE_VELOCITY, velocityToSoundDynamics } from './playback-note.js';
import { playbackItinerary } from './playback-traversal.js';
import { canRespellAccidental, writeAccidental } from './pitch-notation.js';
import { staffDistributionSelection, staffDestination, type DistributionLane } from './staff-distribution-selection.js';
import { ScoreError, type ScoreStaffDistribution, type SoundTieSource } from './types.js';

type Index = ReturnType<typeof indexMusicXml>;

export function staffAssignments(index: Index, edit: ScoreStaffDistribution) {
  const { notes, selectedStaves, staffCount } = staffDistributionSelection(index, edit.noteIds);
  const split = edit.type === 'split-staves';
  if (split && edit.upperStaff >= edit.lowerStaff)
    throw new ScoreError('invalid-edit', 'Choose the upper staff above the lower staff.');
  if (!split && selectedStaves.length < 2)
    throw new ScoreError('invalid-edit', 'Select notes on two or more staves in the same part.');
  if ((split ? edit.lowerStaff : edit.staff) > staffCount)
    throw new ScoreError('invalid-edit', 'Choose an existing staff in the passage.');
  const assignments = new Map<string, DistributionLane>();
  for (const note of notes) assignments.set(note.view.id, staffDestination(note, edit));
  return assignments;
}

/** Moving a head to a transposing staff changes its written spelling, never its sound. */
export function transferStaffNotes(index: Index, clock: MeasureTimeline, assignments: ReadonlyMap<string, DistributionLane>,
  sourceOf: (note: IndexedScoreNote) => SoundTieSource | undefined) {
  let partId: string | undefined;
  const moved = new Set<string>();
  const staves = new Set<number>();
  for (const [id, target] of assignments) {
    const note = index.notes.get(id)!, { view } = note;
    if (view.staff === target.staff) continue;
    const measure = clock.measureMap.get(measureKey(view.partId, view.measureIndex))!;
    const offset = new Fraction(view.at).sub(measure.start);
    const from = contextAt(measure, offset, view.staff), to = contextAt(measure, offset, target.staff);
    if (target.staff > to.staffCount) throw new ScoreError('invalid-edit', 'Choose an existing staff in the passage.');
    if (view.kind !== 'pitched' || view.tab || note.unsupportedPlayback ||
      [from, to].some(ctx => ctx.doubling || ctx.clef === 'TAB' || ctx.clef === 'percussion' || ctx.alternate))
      throw new ScoreError('invalid-edit', 'Choose playing staves with pitched notation.');
    partId = view.partId;
    moved.add(id);
    staves.add(view.staff).add(target.staff);
    transposeNotationPitch(note, transferInterval(from, to), (mark, alter, owner) => {
      if (!canRespellAccidental(mark))
        throw new ScoreError('invalid-edit', 'The new staff would change a custom accidental.');
      writeAccidental(mark, alter, owner);
    });
  }
  if (!partId) return;
  const dynamics = index.annotations.directions.filter(({view: {position, sound}}) =>
    position.partId === partId && position.staff !== null && staves.has(position.staff) && sound?.dynamics != null);
  const preserve = dynamics.length ? captureDynamics(index, clock, partId, moved, sourceOf, dynamics.some(d => d.view.position.voice !== null) ? staves : undefined) : undefined;
  return (candidate: Index) => {
    for (const id of moved) {
      if (candidate.notes.get(id)!.unsupportedPlayback === 'repeat')
        throw new ScoreError('invalid-edit', 'Choose a destination without repeat shorthand.');
    }
    preserve?.(candidate);
  };
}

function captureDynamics(index: Index, clock: MeasureTimeline, partId: string, moved: ReadonlySet<string>,
  sourceOf: (note: IndexedScoreNote) => SoundTieSource | undefined, directionStaves?: ReadonlySet<number>) {
  // A moved dynamic can also affect another voice on either staff.
  const affected = [...index.notes.values()].filter(({ view, element, alternate }) =>
    view.partId === partId && (moved.has(view.id) || directionStaves?.has(view.staff)) &&
    !view.cue && !alternate && view.kind !== 'rest' && !element.hasAttribute('dynamics'));
  const read = (score: Index, timeline: MeasureTimeline) => {
    const path = playbackItinerary(timeline);
    const visits = playbackNoteOccurrences(score, timeline, path, affected.map(n => score.notes.get(n.view.id)!));
    return recordedVisitVelocities(score, timeline, path, playbackRuns(path), visits);
  };
  const before = read(index, clock);
  return (candidate: Index) => {
    const after = read(candidate, measureTimeline(candidate));
    const original = new Map<IndexedScoreNote, Set<number>>(), changed = new Set<IndexedScoreNote>();
    for (const [i, { note, velocity }] of before.entries()) {
      const value = velocity ?? DEFAULT_SCORE_VELOCITY;
      const values = original.get(note) ?? new Set<number>();
      original.set(note, values.add(value));
      const next = after[i]!.velocity;
      if (velocity === next) continue;
      if (sourceOf(note) === 'recorded')
        throw new ScoreError('invalid-edit', 'The destination staff changes recorded dynamics. Set the note velocity first.');
      if (value !== (next ?? DEFAULT_SCORE_VELOCITY)) changed.add(note);
    }
    for (const note of changed) {
      if (!moved.has(note.view.id))
        throw new ScoreError('invalid-edit', 'Moving this marking would change the dynamics of other notes.');
      const values = original.get(note)!;
      if (values.size > 1) throw new ScoreError('invalid-edit', 'The destination staff changes the dynamics on a repeat.');
      candidate.notes.get(note.view.id)!.element.setAttribute('dynamics', velocityToSoundDynamics([...values][0]!));
    }
  };
}
