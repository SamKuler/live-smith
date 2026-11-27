import Fraction from 'fraction.js';
import type { SpanAnnotation } from './annotation-types.js';
import type { indexMusicXml, IndexedScoreNote } from './index.js';
import { durationBeats } from './rhythm-time.js';
import type { NoteSpanKind } from './symbol-types.js';
import { tiePitchIdentity } from './ties.js';
import { NOTE_VALUES, ScoreError } from './types.js';
import { child, childElements, childText } from './xml.js';

export function notePair(index: ReturnType<typeof indexMusicXml>, kind: NoteSpanKind, first: string, last: string) {
  const a = index.notes.get(first),
    b = index.notes.get(last);
  if (
    !a ||
    !b ||
    a.view.partId !== b.view.partId ||
    a.view.voice !== b.view.voice ||
    a.view.kind === 'rest' ||
    b.view.kind === 'rest' ||
    new Fraction(a.view.at).compare(b.view.at) >= 0
  )
    throw new ScoreError('invalid-edit', 'Choose two successive notes in the same part and voice.');
  if (kind === 'tie' || kind === 'paired-tremolo') {
    if (!new Fraction(a.view.at).add(a.view.duration).equals(b.view.at))
      throw new ScoreError('invalid-edit', 'Choose adjoining notes for this span.');
    if (
      kind === 'tie' &&
      (a.view.kind !== b.view.kind || JSON.stringify(tiePitchIdentity(a)) !== JSON.stringify(tiePitchIdentity(b)))
    )
      throw new ScoreError('invalid-edit', 'A tie joins two notes with the same sounding pitch.');
    if (kind === 'tie' && a.view.cue !== b.view.cue)
      throw new ScoreError('invalid-edit', 'Choose two cue notes or two ordinary notes to add a tie.');
    if (
      kind === 'paired-tremolo' &&
      (a.view.staff !== b.view.staff ||
        a.view.duration !== b.view.duration ||
        [a, b].some(note => note.view.chord || index.annotations.chordLeaders.has(note.view.id)))
    )
      throw new ScoreError('invalid-edit', 'Choose two adjacent single notes of equal duration on one staff for the tremolo.');
  }
  return [a, b] as const;
}

export function tremoloDuration(note: IndexedScoreNote, adding: boolean) {
  const n = note.element,
    tm = child(n, 'time-modification'),
    actual = Number((tm && childText(tm, 'actual-notes')) || 1),
    normal = Number((tm && childText(tm, 'normal-notes')) || 1);
  const dots = childElements(n, 'dot').length;
  const written =
    childText(n, 'type') ??
    NOTE_VALUES.find((value) => durationBeats({ value, dots }).mul(normal).div(actual).equals(note.view.duration));
  if (!adding && !tm) throw new ScoreError('invalid-edit', 'This imported double-note tremolo has no written rhythm ratio.');
  const original = NOTE_VALUES.findIndex((v) => v === written),
    next = NOTE_VALUES[original + (adding ? -1 : 1)];
  if (original < 0 || !next || !Number.isSafeInteger(actual) || actual <= 0 || !Number.isSafeInteger(normal) || normal <= 0)
    throw new ScoreError('invalid-edit', 'Choose a note value that supports double-note tremolo notation.');
  if (!durationBeats({ value: NOTE_VALUES[original]!, dots }).mul(normal).div(actual).equals(note.view.duration))
    throw new ScoreError('invalid-edit', 'The tremolo note has an independent written duration.');
  const afterActual = adding ? actual * 2 : actual % 2 === 0 ? actual / 2 : actual,
    afterNormal = !adding && actual % 2 === 1 ? normal * 2 : normal;
  return { next, afterActual, afterNormal };
}
export function tremoloOperations(index: ReturnType<typeof indexMusicXml>, span: SpanAnnotation) {
  if (!('noteId' in span.start && 'noteId' in span.end)) return { strokes: false, remove: false };
  const first = index.notes.get(span.start.noteId), last = index.notes.get(span.end.noteId);
  let strokes = span.editableFields.includes('strokes'), remove = !!first && !!last;
  if (strokes) {
    try { notePair(index, 'paired-tremolo', span.start.noteId, span.end.noteId); }
    catch { strokes = false; }
  }
  if (first && last) {
    try { tremoloDuration(first, false); tremoloDuration(last, false); }
    catch { remove = false; }
  }
  return { strokes, remove };
}
