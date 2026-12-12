import type { indexMusicXml } from '../../../score/index.js';
import { resolvePitchedInputInstrument, scoreInputSlot } from '../../../score/pitched-input-instrument.js';
import { instrumentPartAt, instrumentPartAtNote } from '../../../score/percussion-position.js';
import type { ScoreNote, ScorePart, ScorePosition } from '../../../score/types.js';
import { positionMeasure } from './rhythm-context.js';

export function entryInstrumentTarget(index: ReturnType<typeof indexMusicXml>, position: ScorePosition,
  chord: boolean, insertTime: boolean, anchorId: string | undefined) {
  const declaration = index.view.parts.find(item => item.id === position.partId)!;
  const measure = positionMeasure(index, position);
  const at = measure?.start.add(measure.measureIndex === position.measureIndex ? position.offset : measure.span);
  const slot = at && (chord || !insertTime && declaration.pitchedInstruments?.length)
    ? scoreInputSlot(index.view.notes, position, at, chord) : [];
  const anchor = chord ? slot.find(note => note.id === anchorId && note.kind === 'pitched') : undefined;
  const note = anchor ?? (chord && slot.find(item => item.kind === 'pitched'));
  const part = note ? instrumentPartAtNote(index, index.notes.get(note.id)!) : instrumentPartAt(index, position);
  const inherited = resolvePitchedInputInstrument(part, anchor ? [anchor] : slot);
  return { part, slot, anchor, inherited };
}

export function restInstrumentTarget(index: ReturnType<typeof indexMusicXml>, notes: readonly ScoreNote[]) {
  const unresolved = new Set<ScoreNote>();
  const destinations = new Set<string>();
  let choices: ScorePart['pitchedInstruments'];
  for (const note of notes) {
    if (note.kind !== 'rest') continue;
    const part = instrumentPartAtNote(index, index.notes.get(note.id)!);
    if (resolvePitchedInputInstrument(part, [note]) !== null) continue;
    unresolved.add(note);
    destinations.add(part.id);
    const available = part.pitchedInstruments ?? [];
    choices = choices ? choices.filter(choice => available.some(item => item.id === choice.id)) : available;
  }
  return { choices: destinations.size === 1 ? choices : undefined, unresolved, multipleParts: destinations.size > 1 };
}
