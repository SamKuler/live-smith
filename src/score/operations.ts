import type { Document, Element } from '@xmldom/xmldom';
import { indexMusicXml, midiToPitch, pitchToMidi, readPitch, type IndexedScoreNote } from './index.js';
import { appendElement, child, childElements, ensureElement, setChildText } from './xml.js';
import { ScoreError, type ScoreEdit, type WrittenPitch } from './types.js';
import { tiedNotes } from './ties.js';
import { notationChildren } from './notations.js';
import { addChordNote, deleteNote } from './note-structure.js';

const noteOrder = ['grace', 'cue', 'chord', 'pitch', 'unpitched', 'rest', 'duration', 'tie', 'instrument', 'footnote', 'level', 'voice', 'type', 'dot', 'accidental', 'time-modification', 'stem', 'notehead', 'notehead-text', 'staff', 'beam', 'notations', 'lyric', 'play', 'listen'];

function appendOrderedNoteChild(note: Element, name: string): Element {
  const before = childElements(note).find(entry => entry.namespaceURI === note.namespaceURI && noteOrder.indexOf(entry.localName!) > noteOrder.indexOf(name));
  const added = appendElement(note, name); if (before) note.insertBefore(added, before); return added;
}
const orderedNoteChild = (note: Element, name: string): Element => child(note, name) ?? appendOrderedNoteChild(note, name);
function setPitch(note: Element, pitch: WrittenPitch): void {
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
function setTab(note: Element, string: number, fret: number): void {
  const containers = notationChildren(note, 'technical');
  for (const [name, value] of [['string', string], ['fret', fret]] as const) {
    const existing = containers.flatMap(container => childElements(container, name));
    if (existing.length) for (const element of existing) element.textContent = String(value);
    else setChildText(containers[0] ?? ensureElement(orderedNoteChild(note, 'notations'), 'technical'), name, String(value));
  }
}
function tabPitch(note: IndexedScoreNote, string: number, fret: number): number {
  if (!Number.isSafeInteger(string) || string < 1 || !Number.isSafeInteger(fret) || fret < 0) {
    throw new ScoreError('invalid-edit', 'Choose a valid string and fret.');
  }
  if (note.tuning?.[string - 1] === undefined) throw new ScoreError('invalid-edit', 'Set the string tuning before changing this TAB position.');
  return note.tuning[string - 1]! + fret;
}

export function applyScoreEdit(document: Document, edit: ScoreEdit, sourcePeerIds?: readonly string[]): readonly string[] | void {
  const index = indexMusicXml(document);
  const entry = index.notes.get(edit.noteId);
  if (!entry) throw new ScoreError('missing-note', 'The selected note is no longer in this score.');
  const note = entry.element;
  const peers = () => sourcePeerIds
    ? sourcePeerIds.map(id => {
      const peer = index.notes.get(id);
      if (!peer) throw new ScoreError('missing-note', 'A bound score note is no longer in this score.');
      return peer;
    }) : tiedNotes(entry, index.notes.values());
  switch (edit.type) {
    case 'add-chord-note': {
      const midi = pitchToMidi(edit.pitch) + entry.transpose;
      for (const peer of peers()) {
        addChordNote(peer, peer.transpose === entry.transpose ? edit.pitch : midiToPitch(midi - peer.transpose), index.notes.values());
      }
      return;
    }
    case 'delete-note': {
      if (entry.view.kind === 'unpitched' && (childElements(note, 'tie').length || notationChildren(note, 'tied').length)) {
        throw new ScoreError('unsupported-musicxml', 'Tied unpitched percussion requires a percussion note-identity edit.');
      }
      const removed = peers();
      for (const peer of removed) deleteNote(peer, index.notes.values());
      return removed.filter(peer => !peer.element.parentNode).map(peer => peer.view.id);
    }
    case 'set-pitch': {
      const midi = pitchToMidi(edit.pitch) + entry.transpose;
      for (const peer of peers()) {
        const tab = peer.view.tab;
        if (tab && peer.view.midiPitch !== midi) {
          const fret = midi - tabPitch(peer, tab.string, 0);
          if (!Number.isSafeInteger(fret) || fret < 0) throw new ScoreError('invalid-edit', 'Choose another string for this pitch.');
          setTab(peer.element, tab.string, fret);
        }
        setPitch(peer.element, peer.transpose === entry.transpose ? edit.pitch : midiToPitch(midi - peer.transpose));
      }
      return;
    }
    case 'set-tab': {
      if (entry.view.tab?.string === edit.string && entry.view.tab.fret === edit.fret) return;
      const midi = tabPitch(entry, edit.string, edit.fret);
      for (const peer of peers()) {
        const fret = midi - tabPitch(peer, edit.string, 0);
        if (!Number.isSafeInteger(fret) || fret < 0) throw new ScoreError('invalid-edit', 'Choose another string for this pitch.');
        setPitch(peer.element, peer.view.midiPitch === midi && peer.view.pitch ? peer.view.pitch : midiToPitch(midi - peer.transpose));
        setTab(peer.element, edit.string, fret);
      }
      return;
    }
    case 'set-lyric': {
      if (!edit.verse.trim()) throw new ScoreError('invalid-edit', 'Choose a lyric verse.');
      let lyric = childElements(note, 'lyric').find(value => (value.getAttribute('number') ?? '1') === edit.verse);
      if (!edit.text) { if (lyric) note.removeChild(lyric); return; }
      if (!lyric) { lyric = appendOrderedNoteChild(note, 'lyric'); lyric.setAttribute('number', edit.verse); }
      const content = childElements(lyric).filter(value => value.namespaceURI === lyric.namespaceURI);
      const previous = content.filter(value => value.localName === 'text' || value.localName === 'elision').map(value => value.textContent ?? '').join('');
      if (previous === edit.text) return;
      const words = child(lyric, 'text') ?? appendElement(lyric, 'text');
      const leadingSyllabic = content[0]?.localName === 'syllabic' ? content[0] : undefined;
      for (const value of content) {
        if (value !== words && value !== leadingSyllabic && ['text', 'elision', 'syllabic', 'humming', 'laughing'].includes(value.localName!)) lyric.removeChild(value);
      }
      words.textContent = edit.text;
      const following = content.find(value => ['extend', 'end-line', 'end-paragraph', 'footnote', 'level'].includes(value.localName!));
      if (following) lyric.insertBefore(words, following);
      return;
    }
    case 'set-articulation': {
      if (!['staccato', 'tenuto', 'accent', 'strong-accent', 'detached-legato'].includes(edit.articulation)) throw new ScoreError('invalid-edit', 'Choose a supported articulation.');
      const containers = notationChildren(note, 'articulations');
      if (edit.enabled) {
        if (!containers.some(value => child(value, edit.articulation))) {
          ensureElement(containers[0] ?? appendElement(orderedNoteChild(note, 'notations'), 'articulations'), edit.articulation);
        }
      } else {
        for (const articulations of containers) {
          for (const value of childElements(articulations, edit.articulation)) articulations.removeChild(value);
          const notations = articulations.parentNode!;
          if (!childElements(articulations).length) notations.removeChild(articulations);
          if (!childElements(notations).length) note.removeChild(notations);
        }
      }
      return;
    }
    default: throw new ScoreError('invalid-edit', 'Choose a supported score edit.');
  }
}
