import Fraction from 'fraction.js';
import type { IndexedScoreNote } from './index.js';
import { childElements } from './xml.js';
import { ScoreError } from './types.js';

function tieNumber(note: IndexedScoreNote, type: 'start' | 'stop'): string | undefined {
  const sound = childElements(note.element, 'tie').some(tie => tie.getAttribute('type') === type);
  const marks = childElements(note.element, 'notations').flatMap(notation => childElements(notation, 'tied'));
  const mark = marks.find(tie => tie.getAttribute('type') === type);
  return mark ? mark.getAttribute('number') ?? '1' : sound ? '1' : undefined;
}

/** A pitch gesture edits one sustained note, including its written tie segments. */
export function tiedNotes(selected: IndexedScoreNote, notes: Iterable<IndexedScoreNote>): IndexedScoreNote[] {
  const starts = new Map<string, IndexedScoreNote[]>(), stops = new Map<string, IndexedScoreNote[]>();
  const key = (note: IndexedScoreNote, time: string, number: string) => JSON.stringify([note.view.partId, note.view.voice, note.view.midiPitch, time, number]);
  const end = (note: IndexedScoreNote) => new Fraction(note.view.at).add(note.view.duration).toFraction();
  for (const note of notes) {
    if (note.view.kind !== 'pitched') continue;
    const from = tieNumber(note, 'start'), to = tieNumber(note, 'stop');
    for (const [map, number, time] of [[starts, from, end(note)], [stops, to, note.view.at]] as const) {
      if (number === undefined) continue;
      const identity = key(note, time, number), group = map.get(identity) ?? [];
      group.push(note); map.set(identity, group);
    }
  }
  const found = new Map([[selected.view.id, selected]]), queue = [selected];
  for (let index = 0; index < queue.length; index++) {
    const note = queue[index]!, from = tieNumber(note, 'start'), to = tieNumber(note, 'stop');
    const edges = [from === undefined ? [] : stops.get(key(note, end(note), from)) ?? [],
      to === undefined ? [] : starts.get(key(note, note.view.at, to)) ?? []];
    for (const matches of edges) {
      if (matches.length > 1) throw new ScoreError('invalid-edit', 'This unison tie is ambiguous. Separate the voices before changing its pitch.');
      for (const other of matches) if (!found.has(other.view.id)) { found.set(other.view.id, other); queue.push(other); }
    }
  }
  return [...found.values()];
}
