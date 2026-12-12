import { randomUUID } from 'node:crypto';
import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import type { ScoreClefSetting } from './clefs.js';
import { writeClef } from './set-clef.js';
import { readInstrumentClef, presetDefinition, type InstrumentDefinition, type InstrumentReference, type InstrumentDefinitions } from './instrument-definition.js';
import { writePartRange } from './part-range.js';
import { appendDrumAppearance } from './drum-appearance.js';
import { writeTuningPitch } from './staff-tuning-write.js';
import { type contextAt } from './index.js';
import { contextViewInterval, isOctave, mapViewFifths, unison, type PitchViewInterval } from './layout-pitch-interval.js';
import { transformKey } from './layout-pitch-key.js';
import type { InheritedPartDeclarations } from './inherited-part-declarations.js';
import { placeDeclaration } from './measure-declarations.js';
import { ScoreError, type PresetScorePartTemplate, type ScorePitchView } from './types.js';
import { appendElement } from './xml.js';

export type ScorePartTemplateInput = { id: string } & (PresetScorePartTemplate | (InstrumentReference & {name?:string}));
interface ScorePartTemplate {
  id: string;
  name: string;
  clefs: readonly (Required<ScoreClefSetting> | 'tab' | 'percussion')[];
  definition: InstrumentDefinition;
  custom?: boolean;
}

export function resolveScorePartTemplate(input: ScorePartTemplateInput, definitions?: InstrumentDefinitions): ScorePartTemplate {
  let definition: InstrumentDefinition;
  if ('instrumentId' in input) {
    const record = definitions?.get(input.instrumentId);
    if (!record || record.revision !== input.instrumentRevision) throw new ScoreError('revision-conflict', 'The instrument changed. Select its current revision.');
    definition = record.definition;
  } else definition = presetDefinition(input.presetId);
  return {id:input.id, name:input.name ?? definition.name, definition, custom:'instrumentId' in input,
    clefs:definition.kind === 'pitched' ? definition.clefs.map(readInstrumentClef) : [definition.kind]};
}

export function appendScorePartDeclaration(list: Element, part: ScorePartTemplate): void {
  const declaration = appendElement(list, 'score-part');
  declaration.setAttribute('id', part.id);
  appendElement(declaration, 'part-name', part.name);
  const preset = part.definition;
  if (preset.kind !== 'percussion' && preset.range) writePartRange(declaration, preset.range);
  if (preset.abbreviation) appendElement(declaration, 'part-abbreviation', preset.abbreviation);
  if ('drums' in preset) {
    const kit = preset.drums.map(drum => ({ drum, id: `ls-instrument-${randomUUID()}` }));
    for (const {drum, id} of kit) {
      if (part.custom) appendDrumAppearance(declaration,id,drum);
      const instrument = appendElement(declaration, 'score-instrument');
      instrument.setAttribute('id', id);
      appendElement(instrument, 'instrument-name', drum.name);
    }
    for (const {drum, id} of kit) {
      const midi = appendElement(declaration, 'midi-instrument');
      midi.setAttribute('id', id);
      appendElement(midi, 'midi-channel', '10');
      appendElement(midi, 'midi-unpitched', String(drum.key + 1));
    }
  }
  if (preset.kind !== 'percussion' && (preset.sound || preset.midiProgram !== undefined || preset.midiBank !== undefined)) {
    const id = `ls-instrument-${randomUUID()}`;
    const instrument = appendElement(declaration, 'score-instrument');
    instrument.setAttribute('id', id);
    appendElement(instrument, 'instrument-name', preset.name);
    if (preset.sound) appendElement(instrument, 'instrument-sound', preset.sound);
    if (preset.midiProgram === undefined && preset.midiBank === undefined) return;
    const midi = appendElement(declaration, 'midi-instrument');
    midi.setAttribute('id', id);
    if (preset.midiBank !== undefined) appendElement(midi,'midi-bank',String(preset.midiBank + 1));
    if (preset.midiProgram !== undefined) appendElement(midi, 'midi-program', String(preset.midiProgram + 1));
  }
}

type PartKeyReference = { context: ReturnType<typeof contextAt>; declarations: InheritedPartDeclarations };
function appendInitialKey(attributes: Element, native: ScorePitchView, toConcert: PitchViewInterval, reference?: PartKeyReference) {
  if (!reference) {
    const key = appendElement(attributes, 'key');
    appendElement(key, 'fifths', String(mapViewFifths(0, toConcert, true)));
    placeDeclaration(attributes, key);
    return;
  }
  const source = reference.context.key;
  if (!source) return;
  const fromReference = contextViewInterval(reference.context, native, 'concert');
  const interval = {
    diatonic: fromReference.diatonic - toConcert.diatonic,
    chromatic: new Fraction(fromReference.chromatic).sub(toConcert.chromatic).valueOf(),
  };
  const key = reference.declarations.copy(source, transformKey(source, interval, interval, true));
  key.removeAttribute('number');
  placeDeclaration(attributes, key);
}

/** MusicXML adds octave-change to the remaining diatonic and chromatic distances. */
export function appendInstrumentTransposition(element: Element, interval: PitchViewInterval): void {
  const octaves = Math.trunc(interval.chromatic / 12);
  appendElement(element, 'diatonic', String(interval.diatonic - 7 * octaves));
  appendElement(element, 'chromatic', String(interval.chromatic - 12 * octaves));
  if (octaves) appendElement(element, 'octave-change', String(octaves));
}

export function appendScorePartSetup(attributes: Element, part: ScorePartTemplate, native: ScorePitchView, reference?: PartKeyReference): void {
  const transpose = part.definition.kind === 'pitched' ? part.definition.transpose : undefined;
  if (part.definition.kind !== 'percussion') appendInitialKey(attributes, native, native === 'written' && transpose ? transpose : unison, reference);
  if (part.clefs.length > 1) appendElement(attributes, 'staves', String(part.clefs.length));
  for (const [index, type] of part.clefs.entries()) {
    const clef = appendElement(attributes, 'clef');
    if (part.clefs.length > 1) clef.setAttribute('number', String(index + 1));
    if (typeof type === 'string') {
      appendElement(clef, 'sign', type === 'tab' ? 'TAB' : 'percussion');
      appendElement(clef, 'line', type === 'tab' ? '5' : '2');
    } else writeClef(clef, type.clef, type.octaveChange);
  }
  if (part.clefs.includes('percussion')) appendElement(appendElement(attributes,'staff-details'),'staff-lines','5');
  if (part.definition.kind === 'tab') {
    const details = appendElement(attributes, 'staff-details');
    const { tuning: strings, capo } = part.definition;
    appendElement(details,'staff-lines',String(strings.length));
    [...strings].reverse().forEach((pitch,index) => {
      const tuning = appendElement(details,'staff-tuning');
      tuning.setAttribute('line',String(index+1));
      writeTuningPitch(tuning,pitch);
    });
    if (capo !== undefined) appendElement(details,'capo',String(capo));
  }
  if (transpose) {
    const element = native === 'written' || transpose.chromatic && isOctave(transpose)
      ? appendElement(attributes, 'transpose')
      : appendElement(appendElement(attributes, 'for-part'), 'part-transpose');
    appendInstrumentTransposition(element, transpose);
  }
}

export function appendScoreMeasureRests(measure: Element, staffCount: number, duration: string, nextNoteId?: () => string): void {
  for (let staff = 1; staff <= staffCount; staff++) {
    if (staff > 1) appendElement(appendElement(measure, 'backup'), 'duration', duration);
    appendScoreMeasureRest(measure,duration,String(staff),staffCount > 1 ? staff : undefined,nextNoteId?.());
  }
}

export function appendScoreMeasureRest(measure: Element, duration: string, voice: string, staff?: number, id?: string) {
  const note = appendElement(measure,'note');
  if (id) note.setAttribute('id',id);
  appendElement(note,'rest').setAttribute('measure','yes');
  appendElement(note,'duration',duration);
  appendElement(note,'voice',voice);
  if (staff !== undefined) appendElement(note,'staff',String(staff));
  return note;
}
