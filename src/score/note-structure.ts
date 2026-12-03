import { beamLevel } from './rhythm-beams.js';
import { hasBeamFlag, setBeamFlag } from './beam-flags.js';
import Fraction from 'fraction.js';
import { randomUUID } from 'node:crypto';
import type { Element } from '@xmldom/xmldom';
import { soundingPitchFraction, type IndexedScoreNote } from './index.js';
import { requireUniqueDrum, writePercussionInput } from './percussion.js';
import type { ScorePercussionInput } from './types.js';
import { writeNotationPitch } from './pitch-notation.js';
import { clearNotePlaybackAttributes } from './score-xml-structure.js';
import { appendElement, child, childElements } from './xml.js';
import { ScoreError, type ScoreNote, type WrittenPitch } from './types.js';

/** MusicXML chord members share an onset; only their leading note advances the cursor. */
function chordGroup(note: Element): Element[] {
  const siblings = childElements(note.parentNode!);
  let start = siblings.indexOf(note);
  while (child(siblings[start]!, 'chord')) {
    do { start--; } while (start >= 0 && (siblings[start]!.localName !== 'note' || siblings[start]!.namespaceURI !== note.namespaceURI));
  }
  const group = [siblings[start]!];
  for (let index = start + 1; index < siblings.length; index++) {
    const entry = siblings[index]!;
    if (entry.namespaceURI !== note.namespaceURI) continue;
    if (entry.localName === 'backup' || entry.localName === 'forward') break;
    if (entry.localName !== 'note') continue;
    if (!child(entry, 'chord')) break;
    group.push(entry);
  }
  return group;
}

function durationText(value: Fraction): string {
  let denominator = value.d, places = 0;
  for (const factor of [2n, 5n]) {
    let count = 0;
    while (denominator % factor === 0n) { denominator /= factor; count++; }
    places = Math.max(places, count);
  }
  if (denominator !== 1n) throw new ScoreError('unsupported-musicxml', 'This divisions change requires a rhythm edit before changing the chord.');
  return value.toString(places);
}

import { appendOrderedNoteChild, cloneStructure } from './score-xml-structure.js';
export { cloneStructure } from './score-xml-structure.js';

/** Strings used on the same staff during the target interval or within its grace chord. */
export function occupiedTabStrings(source: IndexedScoreNote, notes: Iterable<IndexedScoreNote>): Set<number> {
  const strings = new Set<number>(), group = new Set(chordGroup(source.element));
  const start = new Fraction(source.view.at), end = start.add(source.view.duration);
  for (const other of notes) {
    if (other.view.partId !== source.view.partId || other.view.staff !== source.view.staff || !other.view.tab || other.view.kind !== 'pitched') continue;
    if (source.view.grace || other.view.grace) {
      if (group.has(other.element)) strings.add(other.view.tab.string);
    } else if (new Fraction(other.view.at).compare(end) < 0 && new Fraction(other.view.at).add(other.view.duration).compare(start) > 0) {
      strings.add(other.view.tab.string);
    }
  }
  return strings;
}

export function requireAvailableDrum(source: IndexedScoreNote, instrumentId:string, notes: Iterable<IndexedScoreNote>, replacing = false) {
  const occupied = new Set<string>();
  for (const note of notes) if ((!replacing || note !== source) && note.chordLeaderId === source.chordLeaderId) {
    const id = note.view.percussion?.instrumentId;
    if (id) occupied.add(id);
  }
  requireUniqueDrum(occupied,instrumentId);
}

export function addChordNote(source: IndexedScoreNote, pitch: WrittenPitch | ScorePercussionInput, notes: Iterable<IndexedScoreNote>, tab?: ScoreNote['tab']): string {
  const percussion = 'kind' in pitch ? pitch : undefined;
  const midi = 'step' in pitch ? soundingPitchFraction(pitch, source.transpose) : undefined;
  if (source.view.kind !== (percussion ? 'unpitched' : 'pitched'))
    throw new ScoreError('invalid-edit', percussion ? 'Choose an unpitched note before adding a drum piece.' : 'Choose a pitched note before adding a chord pitch.');
  const group = new Set(chordGroup(source.element));
  if (percussion) requireAvailableDrum(source,percussion.instrumentId,notes);
  else for (const other of notes) {
    if (other.view.partId !== source.view.partId || other.view.measureIndex !== source.view.measureIndex ||
        other.view.voice !== source.view.voice || other.view.at !== source.view.at || other.view.grace !== source.view.grace) continue;
    if ((source.view.grace || other.view.staff !== source.view.staff) && !group.has(other.element)) continue;
    if (midi && other.view.pitch && soundingPitchFraction(other.view.pitch, other.transpose).equals(midi))
      throw new ScoreError('invalid-edit','This voice already contains that sounding pitch at this onset.');
  }
  const document = source.element.ownerDocument!;
  const added = document.createElementNS(source.element.namespaceURI, source.element.tagName);
  added.setAttribute('id', `ls-note-${randomUUID()}`);
  const passes = source.element.getAttribute('time-only');
  if (passes !== null) added.setAttribute('time-only',passes);
  for (const name of ['grace', 'cue']) for (const value of childElements(source.element, name)) added.appendChild(cloneStructure(value));
  appendElement(added, 'chord');
  for (const name of ['duration', 'tie', 'instrument', 'voice', 'type', 'dot', 'time-modification', 'staff']) {
    if (percussion && name === 'instrument') continue;
    for (const value of childElements(source.element, name)) added.appendChild(cloneStructure(value));
  }
  if ('step' in pitch) writeNotationPitch(appendOrderedNoteChild(added, 'pitch'), pitch);
  else writePercussionInput(added, pitch);
  for (const container of childElements(source.element, 'notations')) {
    const marks = childElements(container, 'tied');
    if (!marks.length) continue;
    const notations = appendElement(added, 'notations');
    for (const mark of marks) notations.appendChild(cloneStructure(mark));
  }
  if (tab) {
    const technical = appendElement(child(added, 'notations') ?? appendElement(added, 'notations'), 'technical');
    appendElement(technical, 'string', String(tab.string));
    appendElement(technical, 'fret', String(tab.fret));
  }
  source.element.parentNode!.insertBefore(added, source.element.nextSibling);
  return added.getAttribute('id')!;
}

function replaceWithRest(note: Element): void {
  setBeamFlag(note,false);
  clearNotePlaybackAttributes(note);
  const pitch = child(note, 'pitch') ?? child(note, 'unpitched')!;
  const rest = appendElement(note, 'rest');
  note.insertBefore(rest, pitch); note.removeChild(pitch);
  if (pitch.localName === 'unpitched') for (const instrument of childElements(note,'instrument')) note.removeChild(instrument);
  for (const name of ['tie', 'accidental', 'stem', 'notehead', 'notehead-text', 'lyric', 'play', 'listen']) {
    for (const entry of childElements(note, name)) note.removeChild(entry);
  }
  for (const container of childElements(note, 'notations')) {
    for (const name of ['tied', 'technical', 'ornaments', 'glissando', 'slide', 'arpeggiate', 'non-arpeggiate']) {
      for (const entry of childElements(container, name)) container.removeChild(entry);
    }
    if (!childElements(container).length) note.removeChild(container);
  }
}

/** Beam and tuplet boundaries belong to the rhythmic event carried by its leading note. */
export function transferRhythmMarks(source: Element, successor: Element, sourceDisposition: 'retained' | 'deleted'): void {
  if (hasBeamFlag(source)) { setBeamFlag(successor,true); setBeamFlag(source,false); }
  for (const beam of childElements(source, 'beam')) {
    for (const existing of childElements(successor, 'beam')) {
      if (beamLevel(existing) === beamLevel(beam)) successor.removeChild(existing);
    }
    const before = childElements(successor).find(entry => entry.namespaceURI === successor.namespaceURI && ['notations', 'lyric', 'play', 'listen'].includes(entry.localName!));
    successor.insertBefore(beam, before ?? null);
  }
  const containers = childElements(source, 'notations').filter(container => child(container, 'tuplet'));
  for (const container of containers) {
    const others = childElements(container).filter(entry =>
      entry.namespaceURI !== container.namespaceURI || !['footnote', 'level', 'tuplet'].includes(entry.localName!));
    let layer = container;
    if (sourceDisposition === 'retained' && others.length) {
      // The original editorial layer and its note-owned marks stay on the surviving attack.
      layer = container.ownerDocument!.createElementNS(container.namespaceURI, container.tagName);
      if (container.hasAttribute('print-object')) layer.setAttribute('print-object', container.getAttribute('print-object')!);
      for (const tuplet of childElements(container, 'tuplet')) layer.appendChild(tuplet);
    } else if (sourceDisposition === 'deleted') {
      for (const entry of others) container.removeChild(entry);
    }
    const before = childElements(successor).find(entry => entry.namespaceURI === successor.namespaceURI && ['lyric', 'play', 'listen'].includes(entry.localName!));
    successor.insertBefore(layer, before ?? null);
  }
}

export function deleteNote(source: IndexedScoreNote, notes: Iterable<IndexedScoreNote>): void {
  if (source.view.kind === 'rest') {
    const note = source.element;
    for (const element of childElements(note)) {
      if (element.namespaceURI || !['rest', 'duration', 'voice', 'type', 'dot', 'time-modification', 'staff', 'beam', 'notations'].includes(element.localName!)) note.removeChild(element);
      else if (element.localName === 'notations') {
        for (const value of childElements(element)) if (value.namespaceURI || value.localName !== 'tuplet') element.removeChild(value);
        if (!childElements(element).length) note.removeChild(element);
      } else if (element.localName === 'rest') for (const value of childElements(element)) element.removeChild(value);
    }
    return;
  }
  const note = source.element, group = chordGroup(note);
  if (group.length === 1) { replaceWithRest(note); return; }
  removeChordMember(source,group,notes);
}

/** Remove one member of a chord that has at least one surviving pitch or rest. */
export function removeChordMember(source: IndexedScoreNote, group: readonly Element[], notes: Iterable<IndexedScoreNote>): void {
  const note = source.element, indexed = [...notes];
  if (group[0] === note) {
    const remaining = group.slice(1).map(member => indexed.find(entry => entry.element === member)!);
    const promoted = remaining.reduce((longest, entry) => new Fraction(entry.view.duration).compare(longest.view.duration) > 0 ? entry : longest);
    const successor = promoted.element, chord = child(successor, 'chord')!;
    const boundary = group[group.length - 1]!.nextSibling;
    if (successor !== group[1]) {
      const destination = remaining[0]!;
      const duration = child(successor, 'duration');
      if (duration) duration.textContent = durationText(new Fraction(promoted.view.duration).mul(destination.divisions));
      note.parentNode!.insertBefore(successor, group[1]!);
    }
    successor.removeChild(chord);
    transferRhythmMarks(note, successor, 'deleted');
    if (!source.view.grace) {
      const active = indexed.find(entry => entry.element === group[group.length - 1])!;
      const offset = new Fraction(source.view.duration).sub(promoted.view.duration).mul(active.divisions);
      if (offset.compare(0) > 0) {
        const movement = appendElement(note.parentNode as Element, 'forward');
        appendElement(movement, 'duration', durationText(offset));
        if (child(note, 'voice')) appendElement(movement, 'voice', source.view.voice);
        if (child(note, 'staff')) appendElement(movement, 'staff', String(source.view.staff));
        note.parentNode!.insertBefore(movement, boundary);
      }
    }
  }
  note.parentNode!.removeChild(note);
}
