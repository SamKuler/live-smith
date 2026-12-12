import Fraction from 'fraction.js';
import { contextAt, type indexMusicXml, type IndexedScoreNote } from './index.js';
import { ScoreError, type ScoreStaffDistribution } from './types.js';
import { distributionNotes } from './voice-distribution-selection.js';

export type DistributionLane = { staff: number; voice: string };

export function staffDestination({ view }: IndexedScoreNote, edit: ScoreStaffDistribution): DistributionLane {
  if (edit.type === 'merge-staves') return { staff: edit.staff, voice: edit.voice ?? '1' };
  return view.midiPitch! >= edit.splitPitch ? { staff: edit.upperStaff, voice: edit.upperVoice ?? '1' }
    : { staff: edit.lowerStaff, voice: edit.lowerVoice ?? '1' };
}

/** Splitting also gives an imported cross-staff chord independent stems. */
export function staffDistributionChanges(notes: readonly IndexedScoreNote[], edit: ScoreStaffDistribution) {
  const leaders = new Map<string, number>();
  for (const note of notes) {
    const { staff, voice } = staffDestination(note, edit);
    if (note.view.voice !== voice || note.view.staff !== staff) return true;
    if (note.view.chord && leaders.get(note.chordLeaderId) !== staff) return true;
    leaders.set(note.chordLeaderId, staff);
  }
  return false;
}

/** Staff numbers are local to a part and can disappear halfway through a measure. */
export function staffDistributionSelection(index: ReturnType<typeof indexMusicXml>, noteIds: readonly string[]) {
  const notes = [...distributionNotes(index, noteIds)];
  const partId = notes[0]?.view.partId;
  if (!partId || notes.some(note => note.view.partId !== partId))
    throw new ScoreError('invalid-edit', 'Select pitched notes from one part.');
  const first = index.measures.findIndex(measure => measure.partId === partId);
  const measureOf = (note: IndexedScoreNote) => index.measures[first + note.view.measureIndex]!;
  const staves = new Set<number>();
  let staffCount = Infinity;
  for (const note of notes) {
    const measure = measureOf(note), { at, staff, duration } = note.view;
    const start = new Fraction(at).sub(measure.start), end = start.add(duration);
    staffCount = Math.min(staffCount, contextAt(measure, start, staff).staffCount);
    for (const context of measure.contexts) {
      if (context.at.compare(start) > 0 && context.at.compare(end) < 0)
        staffCount = Math.min(staffCount, context.staffCount);
    }
    staves.add(staff);
  }
  return { notes, staffCount, selectedStaves: [...staves].sort((a, b) => a - b) };
}
