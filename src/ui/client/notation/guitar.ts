import type { MidiPianoRollData } from '../midi-piano-roll.js';
import { mapGuitarNotes } from '../guitar-note-mapping.js';
import type { StaffScorePage } from './score.js';
import { NOTATION_EPSILON, StaffScoreError } from './rhythm.js';

export class GuitarNotationError extends StaffScoreError {
  constructor(readonly count: number, readonly range: number) { super('{count} notes cannot be assigned to a standard 24-fret guitar. Use Staff notation to view all notes.'); }
}

/** Keep source indices stable across projection, pagination and export. */
export function prepareGuitarNotation(data: MidiPianoRollData): ReadonlyMap<number, { string: number; fret: number }> {
  const mapped = mapGuitarNotes(data.notes);
  const failed = mapped.filter(note => !('position' in note));
  if (failed.length) {
    const range = failed.filter(note => 'reason' in note && note.reason === 'range').length;
    throw new GuitarNotationError(failed.length, range);
  }
  return new Map(mapped.flatMap(note => 'position' in note ? [[note.index, note.position] as const] : []));
}

/** Validate the projected rhythm against the original, shared physical fingering. */
export function validateGuitarProjection(page: StaffScorePage, positions: ReadonlyMap<number, { string: number; fret: number }> | undefined): void {
  const strings = new Map<number, { start: number; end: number; source: number }[]>();
  for (const measure of page.measures) for (const voice of measure.voices) for (const event of voice.events) {
    for (const pitch of event.pitches) for (const source of pitch.sourceIndices) {
      const position = positions?.get(source);
      if (!position) throw new StaffScoreError('Some notes have no guitar string assignment. Choose another part.');
      const intervals = strings.get(position.string) ?? [];
      intervals.push({ start: event.startBeat, end: event.startBeat + event.durationBeats, source });
      strings.set(position.string, intervals);
    }
  }
  for (const intervals of strings.values()) {
    intervals.sort((left, right) => left.start - right.start || left.end - right.end);
    const active = new Map<number, number>();
    for (const interval of intervals) {
      for (const [source, end] of active) if (end <= interval.start + NOTATION_EPSILON) active.delete(source);
      if ([...active.keys()].some(source => source !== interval.source)) {
        throw new StaffScoreError('Notation timing places overlapping notes on the same guitar string. Choose a finer score resolution or Staff notation.');
      }
      active.set(interval.source, Math.max(active.get(interval.source) ?? interval.end, interval.end));
    }
  }
}
