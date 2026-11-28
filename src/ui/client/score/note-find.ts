import Fraction from 'fraction.js';
import { soundingPitchInView, type indexScoreView } from '../../../score/index.js';
import { NOTE_VALUES, type NoteValue, type ScoreDocumentView, type ScoreNote, type ScorePosition, type WrittenPitch } from '../../../score/types.js';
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
  soundingRange?: { minimum?: Fraction; maximum?: Fraction };
  value?: FindNoteValue;
  dots?: number;
}

export interface ScoreNoteFindEntry {
  note: ScoreNote;
  position: ScorePosition;
  pitch: WrittenPitch | undefined;
  pitchKey: string | undefined;
  soundingPitch: Fraction | undefined;
  value: FindNoteValue | undefined;
  dots: number;
}

export function indexScoreNoteFind(index: ReturnType<typeof indexScoreView>, overrides?: ScoreDocumentView['soundingPitchOverrides']): ScoreNoteFindEntry[] {
  const partOrder = new Map(index.view.parts.map((part, ordinal) => [part.id, ordinal]));
  const writtenValues = new Set<string>(NOTE_VALUES);
  const entries = [...index.notes.values()].filter(note => note.element.getAttribute('print-object') !== 'no').map((indexed, ordinal) => {
    const { view: note, element } = indexed;
    const position = notePosition(index, note);
    const pitch = note.pitch && displayedScorePitch(index.view, position, note.pitch);
    const pitchKey = pitch && JSON.stringify([pitch.step, pitch.alter ?? 0, pitch.octave]);
    const type = childText(element, 'type')?.trim();
    const value = child(element, 'rest')?.getAttribute('measure') === 'yes' ? 'bar-rest' as const
      : type && writtenValues.has(type) ? type as NoteValue : undefined;
    const entry: ScoreNoteFindEntry = {
      note, position, pitch, pitchKey, soundingPitch: soundingPitchInView(indexed, overrides), value, dots: childElements(element, 'dot').length,
    };
    return { entry, part: partOrder.get(note.partId)!, at: new Fraction(position.offset), ordinal };
  });
  return entries.sort((left, right) => left.part - right.part
    || left.entry.note.staff - right.entry.note.staff
    || left.entry.note.measureIndex - right.entry.note.measureIndex
    || left.at.compare(right.at)
    || left.ordinal - right.ordinal).map(value => value.entry);
}

export function matchScoreNotes(entries: readonly ScoreNoteFindEntry[], criteria: ScoreNoteFindCriteria): ScoreNoteFindEntry[] {
  const { minimum, maximum } = criteria.soundingRange ?? {};
  return entries.filter(({ note, pitchKey, soundingPitch, value, dots }) =>
    (criteria.kind === undefined || (note.kind === 'rest' ? 'rest' : 'note') === criteria.kind)
    && (criteria.partId === undefined || criteria.partId === note.partId)
    && (criteria.staff === undefined || criteria.staff === note.staff)
    && (criteria.voice === undefined || criteria.voice === note.voice)
    && (criteria.pitch === undefined || criteria.pitch === pitchKey)
    && ((!minimum && !maximum) || soundingPitch !== undefined
      && (!minimum || soundingPitch.compare(minimum) >= 0) && (!maximum || soundingPitch.compare(maximum) <= 0))
    && (criteria.value === undefined || criteria.value === value)
    && (criteria.dots === undefined || criteria.dots === dots));
}
