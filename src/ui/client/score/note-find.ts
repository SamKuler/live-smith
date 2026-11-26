import Fraction from 'fraction.js';
import type { indexScoreView } from '../../../score/document.js';
import { NOTE_VALUES, type NoteValue, type ScoreNote, type ScorePosition, type WrittenPitch } from '../../../score/types.js';
import { child, childElements, childText } from '../../../score/xml.js';
import { displayedScorePitch } from './octave-context.js';
import { notePosition } from './rhythm-context.js';

export type FindNoteValue = NoteValue | 'bar-rest';
export interface ScoreNoteFindCriteria {
  kind?: 'note' | 'rest';
  partId?: string;
  staff?: number;
  voice?: string;
  pitch?: string;
  value?: FindNoteValue;
  dots?: number;
}

export interface ScoreNoteFindEntry {
  note: ScoreNote;
  position: ScorePosition;
  pitch: WrittenPitch | undefined;
  pitchKey: string | undefined;
  value: FindNoteValue | undefined;
  dots: number;
}

export function indexScoreNoteFind(index: ReturnType<typeof indexScoreView>): ScoreNoteFindEntry[] {
  const partOrder = new Map(index.view.parts.map((part, ordinal) => [part.id, ordinal]));
  const writtenValues = new Set<string>(NOTE_VALUES);
  const entries = [...index.notes.values()].map(({ view: note, element }, ordinal) => {
    const position = notePosition(index, note);
    const pitch = note.pitch && displayedScorePitch(index.view, position, note.pitch);
    const pitchKey = pitch && JSON.stringify([pitch.step, pitch.alter ?? 0, pitch.octave]);
    const type = childText(element, 'type')?.trim();
    const value = child(element, 'rest')?.getAttribute('measure') === 'yes' ? 'bar-rest' as const
      : type && writtenValues.has(type) ? type as NoteValue : undefined;
    const entry: ScoreNoteFindEntry = { note, position, pitch, pitchKey, value, dots: childElements(element, 'dot').length };
    return { entry, part: partOrder.get(note.partId)!, at: new Fraction(position.offset), ordinal };
  });
  return entries.sort((left, right) => left.part - right.part
    || left.entry.note.staff - right.entry.note.staff
    || left.entry.note.measureIndex - right.entry.note.measureIndex
    || left.at.compare(right.at)
    || left.ordinal - right.ordinal).map(value => value.entry);
}

export function matchScoreNotes(entries: readonly ScoreNoteFindEntry[], criteria: ScoreNoteFindCriteria): ScoreNoteFindEntry[] {
  return entries.filter(({ note, pitchKey, value, dots }) =>
    (criteria.kind === undefined || (note.kind === 'rest' ? 'rest' : 'note') === criteria.kind)
    && (criteria.partId === undefined || criteria.partId === note.partId)
    && (criteria.staff === undefined || criteria.staff === note.staff)
    && (criteria.voice === undefined || criteria.voice === note.voice)
    && (criteria.pitch === undefined || criteria.pitch === pitchKey)
    && (criteria.value === undefined || criteria.value === value)
    && (criteria.dots === undefined || criteria.dots === dots));
}
