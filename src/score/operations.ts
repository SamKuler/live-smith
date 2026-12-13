import { validateWrittenFigures } from './figured-bass-rhythm.js';
import { assertLayoutEventMembers } from './event-transform-plan.js';
import type { EditScope } from './layout-edit-scope.js';
import { instrumentPartAtNote, percussionAtNote } from './percussion-position.js';
import { requirePitchedInputInstrument, writePitchedInputInstrument } from './pitched-input-instrument.js';
import { requirePercussionInstrument, writePercussionInput } from './percussion.js';
import { nativePitchView, sustainPitch, viewTransposition } from './layout-pitch-interval.js';
import { writeAccidental, writeNotationPitch } from './pitch-notation.js';
import Fraction from 'fraction.js';
import { fretForPitch, noteInputSoundingPitch, tabInputSoundingPitch, tabWrittenPitch } from './note-input-pitch.js';
import type { Document, Element } from '@xmldom/xmldom';
import { contextAt, indexMusicXml, pitchToMidi, readPitch, type IndexedScoreNote } from './index.js';
import { captureNotePlaybackReferences } from './note-playback.js';
import { child, childElements, directText, ensureElement, replaceText, setChildText } from './xml.js';
import { ScoreError, type ScoreSourceEdit, type ScorePitchView, type WrittenPitch } from './types.js';
import { finishGeneratedTies } from './tie-playback-routes.js';
import { assertCompleteSourceTies, tiedNotes } from './ties.js';
import type { SoundTiePair } from './note-ties.js';
import { setCue } from './cue-edit.js';
import { notationChildren } from './notations.js';
import { addChordNote, deleteNote, occupiedTabStrings, requireAvailableDrum } from './note-structure.js';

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
    if (existing.length) {
      for (const element of existing) if (Number(directText(element)) !== value) replaceText(element, String(value));
    }
    else setChildText(containers[0] ?? ensureElement(orderedNoteChild(note, 'notations'), 'technical'), name, String(value));
  }
}
export function editSoundingPitch(note: IndexedScoreNote, edit: Extract<ScoreSourceEdit, { type: 'set-pitch' | 'set-tab' }>): number {
  if (edit.type === 'set-tab' && note.tuning?.[edit.string - 1] === undefined && note.view.tab?.string === edit.string &&
      note.view.tab.fret === edit.fret && note.view.midiPitch !== undefined) return note.view.midiPitch;
  return noteInputSoundingPitch(note, edit.type === 'set-pitch' ? { kind: 'pitched', pitch: edit.pitch } : { kind: 'tab', string: edit.string, fret: edit.fret });
}

function availableTabPositions(note: IndexedScoreNote, midi: number, notes: Iterable<IndexedScoreNote>): { string: number; fret: number }[] {
  const occupied = occupiedTabStrings(note, notes);
  if (!note.tuning?.some(value => value !== undefined)) throw new ScoreError('invalid-edit', 'Set the string tuning before changing this TAB position.');
  const positions = note.tuning.flatMap((open, index) => {
    const fret = fretForPitch(open, midi);
    return !occupied.has(index + 1) && fret !== undefined ? [{ string: index + 1, fret }] : [];
  });
  const reference = note.view.tab?.fret ?? 0;
  positions.sort((left, right) => Math.abs(left.fret - reference) - Math.abs(right.fret - reference) || left.fret - right.fret || left.string - right.string);
  return positions;
}

function tabPositionForPitch(note: IndexedScoreNote, midi: number, string: number): { string: number; fret: number } {
  const fret = fretForPitch(tabInputSoundingPitch(note, string, 0), midi);
  if (fret === undefined) throw new ScoreError('invalid-edit', 'Choose another string for this pitch.');
  return { string, fret };
}

function assertTabStringAvailable(note: IndexedScoreNote, notes: Iterable<IndexedScoreNote>, string: number): void {
  if (occupiedTabStrings(note, notes).has(string)) throw new ScoreError('invalid-edit', 'This string is already occupied during the edited event.');
}

export interface NoteEditEffect { removedNoteIds: string[]; insertedNoteIds: string[]; retainsNoteTarget?: true; restoredSoundTies?: SoundTiePair[] }
export function applyScoreEdit(document: Document, edit: Exclude<Extract<ScoreSourceEdit,{noteId:string}>,{type:'split-event'}> & { requestedTabString?: number; layoutScope?: EditScope }, sourcePeerIds?: readonly string[], pitchView?:ScorePitchView, groups:readonly import('./types.js').ScorePerformanceGroup[] = []): NoteEditEffect {
  const index = indexMusicXml(document);
  const entry = index.notes.get(edit.noteId);
  if (!entry) throw new ScoreError('missing-note', 'The selected note is no longer in this score.');
  const peers = () => {
    const members = sourcePeerIds ? sourcePeerIds.map(id => {
      const peer = index.notes.get(id);
      if (!peer) throw new ScoreError('missing-note', 'A bound score note is no longer in this score.');
      return peer;
    }) : tiedNotes(entry, index.notes.values());
    if (edit.layoutScope) assertLayoutEventMembers(edit.layoutScope,index,members.map(n=>n.view.id));
    return members;
  };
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
  function numberSustain(ids:string[]) {
    if (ids.length < 2) return;
    const after = indexMusicXml(document);
    const elements = ids.map(id => after.notes.get(id)!.element);
    finishGeneratedTies(after,elements.slice(1).map((stop,i) => [elements[i]!,stop]),groups);
  }
  const retained: NoteEditEffect = { removedNoteIds: [], insertedNoteIds: [], retainsNoteTarget: true };
  switch (edit.type) {
    case 'set-cue': return { ...retained, restoredSoundTies: setCue(peers(), edit.enabled) };
    case 'set-unpitched': {
      const group = peers();
      if (edit.input.instrumentId !== undefined) {
        for (const peer of group) {
          requirePercussionInstrument(percussionAtNote(index,peer), edit.input);
          requireAvailableDrum(peer,edit.input.instrumentId,index.notes.values(),true);
        }
      }
      if (entry.view.kind === 'pitched') throw new ScoreError('invalid-edit','Choose an unpitched note or rest.');
      if (entry.view.kind === 'unpitched') assertCompleteSourceTies(group.sort((a,b) => new Fraction(a.view.at).compare(b.view.at)));
      for (const peer of group) writePercussionInput(peer.element,edit.input);
      if (edit.input.instrumentId !== undefined || edit.input.displayStep !== undefined || edit.input.displayOctave !== undefined) numberSustain(group.map(note => note.view.id));
      return retained;
    }
    case 'add-chord-note': {
      const input = edit.input, insertedNoteIds: string[] = [];
      if (input.kind === 'unpitched') {
        const group = peers();
        for (const peer of group) requirePercussionInstrument(percussionAtNote(index,peer),input);
        assertCompleteSourceTies(group.sort((a,b) => new Fraction(a.view.at).compare(b.view.at)));
        for (const peer of group) insertedNoteIds.push(addChordNote(peer,input,index.notes.values()));
        numberSustain(insertedNoteIds);
        return {removedNoteIds:[], insertedNoteIds};
      }
      const part = instrumentPartAtNote(index, entry);
      const instrumentId = requirePitchedInputInstrument(part, [entry.view], input.instrumentId);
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
        const pitch = input.kind === 'pitched' ? spellPeer(entry,peer,input.pitch) : tabWrittenPitch(midi,peer.transpose);
        let tab: { string: number; fret: number } | undefined;
        if (requestedString !== undefined || peer.clef === 'TAB') {
          tab = tabPositionForPitch(peer, midi, string!);
          assertTabStringAvailable(peer, index.notes.values(), tab.string);
        }
        insertedNoteIds.push(addChordNote(peer, pitch, index.notes.values(), tab, instrumentId));
      }
      return { removedNoteIds: [], insertedNoteIds };
    }
    case 'delete-note': {
      const removed = peers();
      if (entry.view.kind === 'unpitched') {
        try { assertCompleteSourceTies(removed.sort((a, b) => new Fraction(a.view.at).compare(b.view.at))); }
        catch { throw new ScoreError('unsupported-musicxml', 'Unpitched percussion needs complete ties before deletion.'); }
      }
      const measures = new Set(removed.map(peer => peer.element.parentElement!));
      const references = captureNotePlaybackReferences(entry.element.ownerDocument!.documentElement!, measures);
      references.protectDeletion(removed.flatMap(peer => childElements(peer.element, 'play')));
      const promoted = new Set<Element>();
      const figured = new Set(index.view.annotations.flatMap(a => a.kind === 'figured-bass' ? [a.noteId] : []));
      for (const peer of removed) deleteNote(peer, index.notes.values(), note => {
        if (edit.layoutScope) assertLayoutEventMembers(edit.layoutScope,index,[note.view.id]);
        if (figured.has(peer.view.id)) promoted.add(note.element);
      });
      if (promoted.size) validateWrittenFigures(indexMusicXml(document), promoted);
      references.restore();
      return { removedNoteIds: removed.filter(peer => !peer.element.parentNode).map(peer => peer.view.id), insertedNoteIds: [] };
    }
    case 'set-pitch':
    case 'set-tab': {
      const fromRest = entry.view.kind === 'rest';
      if (edit.instrumentId !== undefined && !fromRest)
        throw new ScoreError('invalid-edit', 'Choose a rest to assign an instrument during pitch entry.');
      const instrumentId = fromRest
        ? requirePitchedInputInstrument(instrumentPartAtNote(index, entry), [entry.view], edit.instrumentId)
        : undefined;
      const requestedString = edit.type === 'set-tab' ? edit.string : edit.requestedTabString;
      const midi = editSoundingPitch(entry, edit);
      const group = peers();
      if (edit.type === 'set-tab' && entry.tuning?.[edit.string - 1] === undefined) {
        // The entered digits reselect the attack. Its unknown tuning cannot assign a new position to a peer.
        if (group.every(peer => peer.view.midiPitch === midi && peer.view.tab?.string === edit.string &&
            (peer.tuning?.[edit.string - 1] === undefined || peer.view.tab.fret === fretForPitch(peer.tuning[edit.string - 1], midi)))) return retained;
        throw new ScoreError('invalid-edit', 'Set the string tuning before changing this TAB position.');
      }
      if (requestedString !== undefined) {
        const moving = group.filter(peer => peer.view.kind !== 'pitched' || peer.view.tab?.string !== requestedString);
        if (moving.length) {
          const edited = new Set(group);
          const others = [...index.notes.values()].filter(note => !edited.has(note));
          for (const peer of moving) assertTabStringAvailable(peer, others, requestedString);
        }
      }

      const positions = group.map(peer => {
        const current = peer.view.tab;
        const string = requestedString ?? current?.string;
        let tab: { string: number; fret: number } | undefined;
        if (string !== undefined && (requestedString !== undefined || peer.view.midiPitch !== midi)) {
          // An authored position can retain its observed sound even when its open string is unknown.
          if (!(peer.tuning?.[string - 1] === undefined && current?.string === string && peer.view.midiPitch === midi))
            tab = tabPositionForPitch(peer, midi, string);
        } else if (!current && peer.view.kind === 'rest' && peer.clef === 'TAB') {
          tab = availableTabPositions(peer, midi, index.notes.values())[0];
          if (!tab) throw new ScoreError('invalid-edit', 'Choose a pitch that fits an available string.');
        }
        const pitch = edit.type === 'set-pitch' ? spellPeer(entry, peer, edit.pitch, midi)
          : peer.view.midiPitch === midi && peer.view.pitch ? peer.view.pitch : tabWrittenPitch(midi,peer.transpose);
        return { peer, pitch, tab };
      });
      for (const { peer, pitch, tab } of positions) {
        setPitch(peer.element, pitch);
        if (fromRest) writePitchedInputInstrument(peer.element, instrumentId);
        if (tab) setTab(peer.element, tab.string, tab.fret);
      }
      return retained;
    }
    default: throw new ScoreError('invalid-edit', 'Choose a supported score edit.');
  }
}
