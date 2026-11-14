import Fraction from 'fraction.js';
import type { IndexedScoreNote } from './index.js';
import { child, childElements, childText } from './xml.js';
import { ScoreError } from './types.js';

function percussionInstruments(note: IndexedScoreNote): string[] | { unspecified: string } {
  const explicit = childElements(note.element, 'instrument').map(element => element.getAttribute('id')!);
  if (explicit.length) return [...new Set(explicit)].sort();
  const partList = child(note.element.ownerDocument!.documentElement!, 'part-list');
  const part = partList && childElements(partList, 'score-part').find(part => part.getAttribute('id') === note.view.partId);
  const declared = part ? childElements(part, 'score-instrument').map(element => element.getAttribute('id')!) : [];
  return declared.length <= 1 ? declared : { unspecified: note.view.id };
}

/** Musical identity shared by tie indexing and fragment admission. */
export function tiePitchIdentity(note: IndexedScoreNote): unknown {
  const unpitched = child(note.element, 'unpitched');
  return unpitched ? [childText(unpitched, 'display-step'), childText(unpitched, 'display-octave'), percussionInstruments(note)] : note.view.midiPitch;
}

function tieNumber(note: IndexedScoreNote, type: 'start' | 'stop'): string | undefined {
  const sound = childElements(note.element, 'tie').some(tie => tie.getAttribute('type') === type);
  const marks = childElements(note.element, 'notations').flatMap(notation => childElements(notation, 'tied'));
  const mark = marks.find(tie => tie.getAttribute('type') === type);
  return mark ? mark.getAttribute('number') ?? '1' : sound ? '1' : undefined;
}

/** Check closed tie boundaries within an ordered, continuous source event. */
export function assertCompleteSourceTies(notes: readonly IndexedScoreNote[]): void {
  let previousStart: string | undefined;
  for (const [index, note] of notes.entries()) {
    const stop = tieNumber(note, 'stop'), start = tieNumber(note, 'start');
    if (stop !== previousStart || (index > 0 && stop === undefined) || (index === notes.length - 1 && start !== undefined)) {
      throw new ScoreError('invalid-edit', 'A source must form one continuous score event.');
    }
    previousStart = start;
  }
}

export interface ScoreTieIndex {
  /** Ambiguous components keep each written note independent for selection. */
  groups: ReadonlyMap<string, readonly IndexedScoreNote[]>;
  ambiguous: ReadonlySet<string>;
}

/** Index exact tie boundaries once for a document revision. Staff changes are valid within a tie. */
export function indexScoreTies(notes: Iterable<IndexedScoreNote>): ScoreTieIndex {
  const entries = [...notes], boundaries = new Map<string, { starts: IndexedScoreNote[]; stops: IndexedScoreNote[] }>();
  const adjacent = new Map(entries.map(note => [note, new Set<IndexedScoreNote>()]));
  const ambiguous = new Set<string>();
  for (const note of entries) {
    if (note.view.kind === 'rest') continue;
    for (const type of ['start', 'stop'] as const) {
      const number = tieNumber(note, type);
      if (number === undefined) continue;
      const time = type === 'start' ? new Fraction(note.view.at).add(note.view.duration).toFraction() : note.view.at;
      const pitch = tiePitchIdentity(note);
      const key = JSON.stringify([note.view.partId, note.view.voice, note.view.kind, pitch, time, number]);
      const boundary = boundaries.get(key) ?? { starts: [], stops: [] };
      boundary[type === 'start' ? 'starts' : 'stops'].push(note); boundaries.set(key, boundary);
    }
  }
  for (const { starts, stops } of boundaries.values()) {
    if (!starts.length || !stops.length) continue;
    const members = [...starts, ...stops], first = members[0]!;
    for (const note of members) {
      adjacent.get(first)!.add(note); adjacent.get(note)!.add(first);
      if (starts.length > 1 || stops.length > 1) ambiguous.add(note.view.id);
    }
  }
  const groups = new Map<string, readonly IndexedScoreNote[]>(), visited = new Set<IndexedScoreNote>();
  for (const entry of entries) {
    if (visited.has(entry)) continue;
    const group = [entry]; visited.add(entry);
    for (let position = 0; position < group.length; position++) for (const next of adjacent.get(group[position]!)!) {
      if (!visited.has(next)) { visited.add(next); group.push(next); }
    }
    const uncertain = group.some(note => ambiguous.has(note.view.id));
    for (const note of group) {
      if (uncertain) ambiguous.add(note.view.id);
      groups.set(note.view.id, uncertain ? [note] : group);
    }
  }
  return { groups, ambiguous };
}

export function assertUnambiguousTie(index: Pick<ScoreTieIndex, 'ambiguous'>, noteId: string): void {
  if (index.ambiguous.has(noteId)) throw new ScoreError('invalid-edit', 'This unison tie is ambiguous. Separate the voices before changing its pitch.');
}

export function requireTiedNotes(index: ScoreTieIndex, noteId: string): readonly IndexedScoreNote[] {
  assertUnambiguousTie(index, noteId);
  return index.groups.get(noteId)!;
}

/** A pitch gesture edits one sustained note, including its written tie segments. */
export function tiedNotes(selected: IndexedScoreNote, notes: Iterable<IndexedScoreNote>): IndexedScoreNote[] {
  return [...requireTiedNotes(indexScoreTies(notes), selected.view.id)];
}
