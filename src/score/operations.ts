import { nativePitchView, sustainPitch, viewTransposition } from './layout-pitch-interval.js';
import { writeAccidental, writeNotationPitch } from './pitch-notation.js';
import Fraction from 'fraction.js';
import { noteInputSoundingPitch, tabInputSoundingPitch } from './note-input-pitch.js';
import type { Document, Element } from '@xmldom/xmldom';
import { contextAt, indexMusicXml, midiToPitch, pitchToMidi, readPitch, type IndexedScoreNote } from './index.js';
import { child, childElements, ensureElement, setChildText } from './xml.js';
import { ScoreError, type ScoreSourceEdit, type ScorePitchView, type WrittenPitch } from './types.js';
import { assertCompleteSourceTies, tiedNotes } from './ties.js';
import type { SoundTiePair } from './note-ties.js';
import { setCue } from './cue-edit.js';
import { notationChildren } from './notations.js';
import { addChordNote, deleteNote, occupiedTabStrings } from './note-structure.js';

import { appendOrderedNoteChild } from './score-xml-structure.js';
export { appendOrderedNoteChild } from './score-xml-structure.js';

const orderedNoteChild = (note: Element, name: string): Element => child(note, name) ?? appendOrderedNoteChild(note, name);
export function setPitch(note: Element, pitch: WrittenPitch): void {
  pitchToMidi(pitch);
  let element = child(note, 'pitch');
  let previous:WrittenPitch|undefined;
  if (!element) {
    const rest = child(note, 'rest');
    if (!rest) throw new ScoreError('invalid-edit', 'Unpitched percussion conversion requires a separate note-input command.');
    element = appendOrderedNoteChild(note, 'pitch');
    note.removeChild(rest);
  } else {
    previous = readPitch(element);
    if (previous.step === pitch.step && previous.octave === pitch.octave && (previous.alter ?? 0) === (pitch.alter ?? 0)) return;
  }
  writeNotationPitch(element,pitch);
  const accidental=child(note,'accidental');
  if (accidental && (previous?.alter??0)!==(pitch.alter??0)) writeAccidental(accidental,pitch.alter??0,note.getAttribute('id')!);
}
export function setTab(note: Element, string: number, fret: number): void {
  const containers = notationChildren(note, 'technical');
  for (const [name, value] of [['string', string], ['fret', fret]] as const) {
    const existing = containers.flatMap(container => childElements(container, name));
    if (existing.length) for (const element of existing) element.textContent = String(value);
    else setChildText(containers[0] ?? ensureElement(orderedNoteChild(note, 'notations'), 'technical'), name, String(value));
  }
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
  const fret = midi - tabInputSoundingPitch(note, string, 0);
  if (!Number.isSafeInteger(fret) || fret < 0) throw new ScoreError('invalid-edit', 'Choose another string for this pitch.');
  if (occupiedTabStrings(note, notes).has(string)) throw new ScoreError('invalid-edit', 'This string is already occupied during the chord.');
  return { string, fret };
}

export interface NoteEditEffect { removedNoteIds: string[]; insertedNoteIds: string[]; retainsNoteTarget?: true; restoredSoundTies?: SoundTiePair[] }
export function applyScoreEdit(document: Document, edit: Exclude<Extract<ScoreSourceEdit,{noteId:string}>,{type:'split-event'}> & { requestedTabString?: number }, sourcePeerIds?: readonly string[], pitchView?:ScorePitchView): NoteEditEffect {
  const index = indexMusicXml(document);
  const entry = index.notes.get(edit.noteId);
  if (!entry) throw new ScoreError('missing-note', 'The selected note is no longer in this score.');
  const peers = () => sourcePeerIds
    ? sourcePeerIds.map(id => {
      const peer = index.notes.get(id);
      if (!peer) throw new ScoreError('missing-note', 'A bound score note is no longer in this score.');
      return peer;
    }) : tiedNotes(entry, index.notes.values());
  const native=nativePitchView(document.documentElement!);
  function spellPeer(source:IndexedScoreNote,peer:IndexedScoreNote,pitch:WrittenPitch,retainAt?:number):WrittenPitch {
    if (source===peer) return pitch;
    const context=(n:IndexedScoreNote)=>{
      const bar=index.measures.find(m=>m.partId===n.view.partId && m.measureIndex===n.view.measureIndex)!;
      return contextAt(bar,new Fraction(n.view.at).sub(bar.start),n.view.staff);
    };
    const sourceContext=context(source),peerContext=context(peer),mode=pitchView??native;
    if (retainAt!==undefined && peer.view.midiPitch===retainAt && peer.view.pitch &&
        (viewTransposition(sourceContext,native,mode).chromatic-viewTransposition(peerContext,native,mode).chromatic)%12!==0)
      return peer.view.pitch;
    return sustainPitch(pitch,sourceContext,peerContext,native,mode);
  }
  const retained: NoteEditEffect = { removedNoteIds: [], insertedNoteIds: [], retainsNoteTarget: true };
  switch (edit.type) {
    case 'set-cue': return { ...retained, restoredSoundTies: setCue(peers(), edit.enabled) };
    case 'add-chord-note': {
      const input = edit.input, insertedNoteIds: string[] = [];
      const midi = noteInputSoundingPitch(entry, input);
      const group = peers(), tabPeers = group.filter(peer => peer.clef === 'TAB');
      const requestedString = input.string;
      let string = requestedString;
      if (requestedString === undefined && tabPeers.length) {
        const positions = tabPeers.map(peer => availableTabPositions(peer, midi, index.notes.values()));
        const preferred = positions[tabPeers.indexOf(entry)] ?? positions[0]!;
        string = preferred.find(position => positions.every(options => options.some(option => option.string === position.string)))?.string;
        if (string === undefined) throw new ScoreError('invalid-edit', 'Choose a pitch that fits an available string.');
      }
      for (const peer of group) {
        const pitch = input.kind === 'pitched' ? spellPeer(entry,peer,input.pitch) : midiToPitch(midi - peer.transpose);
        let tab: { string: number; fret: number } | undefined;
        if (requestedString !== undefined || peer.clef === 'TAB') {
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
          const fret = midi - tabInputSoundingPitch(peer, string, 0);
          if (!Number.isSafeInteger(fret) || fret < 0) throw new ScoreError('invalid-edit', 'Choose another string for this pitch.');
          setTab(peer.element, string, fret);
        } else if (!tab && peer.view.kind === 'rest' && peer.clef === 'TAB') {
          const position = availableTabPositions(peer, midi, index.notes.values())[0];
          if (!position) throw new ScoreError('invalid-edit', 'Choose a pitch that fits an available string.');
          setTab(peer.element, position.string, position.fret);
        }
        const spelling=spellPeer(entry,peer,edit.pitch,midi);
        setPitch(peer.element, spelling);
      }
      return retained;
    }
    case 'set-tab': {
      if (entry.view.tab?.string === edit.string && entry.view.tab.fret === edit.fret) return retained;
      const midi = editSoundingPitch(entry, edit);
      for (const peer of peers()) {
        const fret = midi - tabInputSoundingPitch(peer, edit.string, 0);
        if (!Number.isSafeInteger(fret) || fret < 0) throw new ScoreError('invalid-edit', 'Choose another string for this pitch.');
        setPitch(peer.element, peer.view.midiPitch === midi && peer.view.pitch ? peer.view.pitch : midiToPitch(midi - peer.transpose));
        setTab(peer.element, edit.string, fret);
      }
      return retained;
    }
    default: throw new ScoreError('invalid-edit', 'Choose a supported score edit.');
  }
}
