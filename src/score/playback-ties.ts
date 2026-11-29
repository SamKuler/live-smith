import type Fraction from 'fraction.js';
import { uiMessage } from '../i18n/ui-message.js';
import type { IndexedScoreNote } from './index.js';
import { soundTieAtPass } from './ties.js';
import { ScoreError } from './types.js';

interface TimedMember {
  source: IndexedScoreNote;
  pass: number;
  start: Fraction;
  end: Fraction;
  tieStart?: boolean;
  tieStop?: boolean;
}

/** Resolve sounding tie connections after navigation and endpoint offsets, before validating the logical duration. */
export function joinPlaybackTies<T extends TimedMember>(
  notes: T[], key: (note: T, edge: 'start' | 'stop') => string,
  extend: (attack: T, release: T) => void, maxNotes?: number, unresolved?: (note: T) => void,
): T[] {
  function fail(note: T, reason: string): never {
    const { partId, measureIndex, staff, id } = note.source.view;
    throw new ScoreError('unsupported-musicxml', uiMessage('Part {part}, measure {measure}, staff {staff}, note {note}: {reason}', {
      part: partId, measure: measureIndex + 1, staff, note: id, reason: uiMessage(reason),
    }));
  }
  const active = new Map<string, T[]>(), result: T[] = [];
  for (const note of notes.sort((a, b) => a.start.compare(b.start))) {
    const start = note.tieStart ?? soundTieAtPass(note.source, 'start', note.pass);
    const stop = note.tieStop ?? soundTieAtPass(note.source, 'stop', note.pass);
    let origin = note;
    if (stop) {
      const candidates = active.get(key(note, 'stop')) ?? [];
      const matches = candidates.filter(value => value.end.equals(note.start));
      if (matches.length === 1) {
        origin = matches[0]!;
        origin.end = note.end;
        extend(origin, note);
        candidates.splice(candidates.indexOf(origin), 1);
      } else {
        if (!unresolved) fail(note, 'A sound tie has a missing or ambiguous contiguous note.');
        unresolved!(note);
        for (const candidate of matches) unresolved!(candidate);
      }
    } else {
      result.push(note);
      if (maxNotes !== undefined && result.length > maxNotes) throw new ScoreError('unsupported-musicxml', 'MIDI performance may contain at most 4096 notes.');
    }
    if (start) {
      const identity = key(note, 'start'), candidates = active.get(identity) ?? [];
      candidates.push(origin); active.set(identity, candidates);
    }
  }
  for (const candidates of active.values()) if (candidates.length) {
    if (!unresolved) fail(candidates[0]!, 'A sound tie has no contiguous stopping note in the playback sequence.');
    for (const note of candidates) unresolved!(note);
  }
  return result;
}
