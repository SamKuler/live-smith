import Fraction from 'fraction.js';
import type { Document, Element } from '@xmldom/xmldom';
import { indexMusicXml, midiToPitch, pitchToMidi, readPitch, type IndexedScoreNote } from './index.js';
import { appendElement, child, childElements, ensureElement, setChildText } from './xml.js';
import { ScoreError, type ScoreSourceEdit, type ScoreNoteInput, type WrittenPitch } from './types.js';
import { assertCompleteSourceTies, tiedNotes } from './ties.js';
import { notationChildren } from './notations.js';
import { addChordNote, deleteNote, occupiedTabStrings } from './note-structure.js';

import { appendOrderedNoteChild } from './score-xml-structure.js';
export { appendOrderedNoteChild } from './score-xml-structure.js';

const orderedNoteChild = (note: Element, name: string): Element => child(note, name) ?? appendOrderedNoteChild(note, name);
export function setPitch(note: Element, pitch: WrittenPitch): void {
  pitchToMidi(pitch);
  let element = child(note, 'pitch');
  if (!element) {
    const rest = child(note, 'rest');
    if (!rest) throw new ScoreError('invalid-edit', 'Unpitched percussion conversion requires a separate note-input command.');
    element = appendOrderedNoteChild(note, 'pitch');
    note.removeChild(rest);
  } else {
    const previous = readPitch(element);
    if (previous.step === pitch.step && previous.octave === pitch.octave && (previous.alter ?? 0) === (pitch.alter ?? 0)) return;
  }
  while (element.firstChild) element.removeChild(element.firstChild);
  appendElement(element, 'step', pitch.step);
  if (pitch.alter) appendElement(element, 'alter', String(pitch.alter));
  appendElement(element, 'octave', String(pitch.octave));
  const accidental = child(note, 'accidental');
  if (accidental) {
    const value = pitch.alter ?? 0;
    const names: Record<number, string> = { '-2': 'flat-flat', '-1': 'flat', '0': 'natural', '1': 'sharp', '2': 'double-sharp' };
    if (names[value]) accidental.textContent = names[value]!; else note.removeChild(accidental);
  }
}
export function setTab(note: Element, string: number, fret: number): void {
  const containers = notationChildren(note, 'technical');
  for (const [name, value] of [['string', string], ['fret', fret]] as const) {
    const existing = containers.flatMap(container => childElements(container, name));
    if (existing.length) for (const element of existing) element.textContent = String(value);
    else setChildText(containers[0] ?? ensureElement(orderedNoteChild(note, 'notations'), 'technical'), name, String(value));
  }
}
function tabPitch(note: Pick<IndexedScoreNote, 'tuning'>, string: number, fret: number): number {
  if (!Number.isSafeInteger(string) || string < 1 || !Number.isSafeInteger(fret) || fret < 0) {
    throw new ScoreError('invalid-edit', 'Choose a valid string and fret.');
  }
  if (note.tuning?.[string - 1] === undefined) throw new ScoreError('invalid-edit', 'Set the string tuning before changing this TAB position.');
  return note.tuning[string - 1]! + fret;
}

export function noteInputSoundingPitch(note: Pick<IndexedScoreNote, 'transpose' | 'tuning'>, input: ScoreNoteInput): number {
  return input.kind === 'pitched' ? pitchToMidi(input.pitch) + note.transpose : tabPitch(note, input.string, input.fret);
}

export function editSoundingPitch(note: Pick<IndexedScoreNote, 'transpose' | 'tuning'>, edit: Extract<ScoreSourceEdit, { type: 'set-pitch' | 'set-tab' }>): number {
  return noteInputSoundingPitch(note, edit.type === 'set-pitch' ? { kind: 'pitched', pitch: edit.pitch } : { kind: 'tab', string: edit.string, fret: edit.fret });
}

function availableTabPositions(note: IndexedScoreNote, midi: number, notes: Iterable<IndexedScoreNote>): { string: number; fret: number }[] {
  const occupied = occupiedTabStrings(note, notes);
  if (!note.tuning?.some(value => value !== undefined)) throw new ScoreError('invalid-edit', 'Set the string tuning before changing this TAB position.');
  const positions = note.tuning.flatMap((open, index) => {
    const fret = open === undefined ? -1 : midi - open;
    return !occupied.has(index + 1) && Number.isSafeInteger(fret) && fret >= 0 ? [{ string: index + 1, fret }] : [];
  });
  const reference = note.view.tab?.fret ?? 0;
  positions.sort((left, right) => Math.abs(left.fret - reference) - Math.abs(right.fret - reference) || left.fret - right.fret || left.string - right.string);
  return positions;
}

function chordTabPosition(note: IndexedScoreNote, midi: number, notes: Iterable<IndexedScoreNote>, string: number): { string: number; fret: number } {
  const fret = midi - tabPitch(note, string, 0);
  if (!Number.isSafeInteger(fret) || fret < 0) throw new ScoreError('invalid-edit', 'Choose another string for this pitch.');
  if (occupiedTabStrings(note, notes).has(string)) throw new ScoreError('invalid-edit', 'This string is already occupied during the chord.');
  return { string, fret };
}

export interface NoteStructureEffect { removedNoteIds: string[]; insertedNoteIds: string[] }
export function applyScoreEdit(document: Document, edit: Exclude<ScoreSourceEdit, { type: 'edit-tuplet' | 'create-tuplet' | 'set-duration' | 'insert-event' | 'split-event' | 'transform-events' }> & { requestedTabString?: number }, sourcePeerIds?: readonly string[]): NoteStructureEffect | void {
  const index = indexMusicXml(document);
  const entry = index.notes.get(edit.noteId);
  if (!entry) throw new ScoreError('missing-note', 'The selected note is no longer in this score.');
  const peers = () => sourcePeerIds
    ? sourcePeerIds.map(id => {
      const peer = index.notes.get(id);
      if (!peer) throw new ScoreError('missing-note', 'A bound score note is no longer in this score.');
      return peer;
    }) : tiedNotes(entry, index.notes.values());
  switch (edit.type) {
    case 'add-chord-note': {
      const input = edit.input, insertedNoteIds: string[] = [];
      const midi = noteInputSoundingPitch(entry, input);
      const group = peers(), tabPeers = group.filter(peer => peer.clef === 'TAB');
      let string = input.kind === 'tab' ? input.string : undefined;
      if (input.kind === 'pitched' && tabPeers.length) {
        const positions = tabPeers.map(peer => availableTabPositions(peer, midi, index.notes.values()));
        const preferred = positions[tabPeers.indexOf(entry)] ?? positions[0]!;
        string = preferred.find(position => positions.every(options => options.some(option => option.string === position.string)))?.string;
        if (string === undefined) throw new ScoreError('invalid-edit', 'Choose a pitch that fits an available string.');
      }
      for (const peer of group) {
        const pitch = input.kind === 'pitched' && peer.transpose === entry.transpose ? input.pitch : midiToPitch(midi - peer.transpose);
        let tab: { string: number; fret: number } | undefined;
        if (input.kind === 'tab' || peer.clef === 'TAB') {
          tab = chordTabPosition(peer, midi, index.notes.values(), string!);
        }
        insertedNoteIds.push(addChordNote(peer, pitch, index.notes.values(), tab));
      }
      return { removedNoteIds: [], insertedNoteIds };
    }
    case 'delete-note': {
      const removed = peers();
      if (entry.view.kind === 'unpitched') {
        try { assertCompleteSourceTies(removed.sort((a, b) => new Fraction(a.view.at).compare(b.view.at))); }
        catch { throw new ScoreError('unsupported-musicxml', 'Unpitched percussion needs complete ties before deletion.'); }
      }
      for (const peer of removed) deleteNote(peer, index.notes.values());
      return { removedNoteIds: removed.filter(peer => !peer.element.parentNode).map(peer => peer.view.id), insertedNoteIds: [] };
    }
    case 'set-pitch': {
      const midi = editSoundingPitch(entry, edit);
      for (const peer of peers()) {
        const tab = peer.view.tab;
        const string = edit.requestedTabString ?? tab?.string;
        if (string !== undefined && (edit.requestedTabString !== undefined || peer.view.midiPitch !== midi)) {
          const fret = midi - tabPitch(peer, string, 0);
          if (!Number.isSafeInteger(fret) || fret < 0) throw new ScoreError('invalid-edit', 'Choose another string for this pitch.');
          setTab(peer.element, string, fret);
        } else if (!tab && peer.view.kind === 'rest' && peer.clef === 'TAB') {
          const position = availableTabPositions(peer, midi, index.notes.values())[0];
          if (!position) throw new ScoreError('invalid-edit', 'Choose a pitch that fits an available string.');
          setTab(peer.element, position.string, position.fret);
        }
        const spelling = peer.transpose === entry.transpose ? edit.pitch
          : peer.view.midiPitch === midi && peer.view.pitch ? peer.view.pitch : midiToPitch(midi - peer.transpose);
        setPitch(peer.element, spelling);
      }
      return;
    }
    case 'set-tab': {
      if (entry.view.tab?.string === edit.string && entry.view.tab.fret === edit.fret) return;
      const midi = editSoundingPitch(entry, edit);
      for (const peer of peers()) {
        const fret = midi - tabPitch(peer, edit.string, 0);
        if (!Number.isSafeInteger(fret) || fret < 0) throw new ScoreError('invalid-edit', 'Choose another string for this pitch.');
        setPitch(peer.element, peer.view.midiPitch === midi && peer.view.pitch ? peer.view.pitch : midiToPitch(midi - peer.transpose));
        setTab(peer.element, edit.string, fret);
      }
      return;
    }
    default: throw new ScoreError('invalid-edit', 'Choose a supported score edit.');
  }
}
