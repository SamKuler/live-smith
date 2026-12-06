import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import { midiUnpitchedKey } from './playback-instruments.js';
import { clearNativeInstrumentRoute } from './native-instrument-route.js';
import { appendOrderedNoteChild } from './score-xml-structure.js';
import { ScoreError, type ScoreEventLane, type ScoreNote, type ScorePart } from './types.js';
import { childElements, childText } from './xml.js';

export function pitchedInstrumentChoices(declaration: Element, definitions: readonly Element[]): Pick<ScorePart, 'pitchedInstruments' | 'requiresNoteInstrument'> {
  const midi = childElements(declaration, 'midi-instrument');
  const drums = new Set(midi.filter(item => midiUnpitchedKey(childText(item, 'midi-unpitched')) !== undefined).map(item => item.getAttribute('id')));
  const routes = new Set(midi.map(instrument => instrument.getAttribute('id')));
  const pitchedInstruments = definitions.flatMap(instrument => {
    const id = instrument.getAttribute('id');
    return id && routes.has(id) && !drums.has(id) ? [{ id, name: childText(instrument, 'instrument-name')?.trim() ?? '' }] : [];
  });
  return {
    ...(pitchedInstruments.length ? { pitchedInstruments } : {}),
    ...(routes.size > 1 ? { requiresNoteInstrument: true } : {}),
  };
}

export function readPitchedInstrument(note: Element): string | undefined {
  const instruments = childElements(note, 'instrument');
  return instruments.length === 1 ? instruments[0]!.getAttribute('id') || undefined : undefined;
}

export function scoreInputSlot(notes: readonly ScoreNote[], lane: ScoreEventLane, at: Fraction, chord: boolean) {
  return notes.filter(note => (note.kind !== 'rest' || !chord && note.instrumentId !== undefined) && !note.grace && (chord || !note.cue) &&
    note.partId === lane.partId && note.staff === lane.staff && note.voice === lane.voice &&
    (chord ? at.equals(note.at) : at.compare(note.at) >= 0 && at.compare(new Fraction(note.at).add(note.duration)) < 0));
}

export const pitchedInstrumentError = 'Choose a pitched instrument declared in the destination part.';

/** Null requires an explicit choice. Undefined retains the part's implicit routing. */
export function resolvePitchedInputInstrument(part: ScorePart, targets: readonly ScoreNote[], requested?: string): string | null | undefined {
  const choices = part.pitchedInstruments ?? [];
  const valid = (id: string | undefined) => choices.some(instrument => instrument.id === id);
  if (requested !== undefined) {
    if (!valid(requested)) throw new ScoreError('invalid-edit', pitchedInstrumentError);
    return requested;
  }
  const inherited = targets[0]?.instrumentId;
  if (inherited && valid(inherited) && targets.every(note => note.instrumentId === inherited)) return inherited;
  if (!choices.length && part.percussion?.length) return null;
  if (!part.requiresNoteInstrument) return undefined;
  return choices.length === 1 ? choices[0]!.id : null;
}

export function requirePitchedInputInstrument(part: ScorePart, targets: readonly ScoreNote[], requested?: string): string | undefined {
  const id = resolvePitchedInputInstrument(part, targets, requested);
  if (id === null) throw new ScoreError('invalid-edit', pitchedInstrumentError);
  return id;
}

export function writePitchedInputInstrument(note: Element, id: string | undefined) {
  if (id === undefined) return;
  const references = childElements(note, 'instrument');
  if (references.length > 1)
    throw new ScoreError('invalid-edit', 'These notes use multiple instruments. Keep their part, or select notes assigned to one instrument.');
  const reference = references[0] ?? appendOrderedNoteChild(note, 'instrument');
  const previous = reference.getAttribute('id');
  if (previous === id) return;
  if (previous) {
    clearNativeInstrumentRoute(note);
    for (const play of childElements(note, 'play')) if (play.getAttribute('id') === previous) play.setAttribute('id', id);
  }
  reference.setAttribute('id', id);
}
