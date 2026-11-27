import { randomUUID } from 'node:crypto';
import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import { SCORE_CLEF_NOTATION, type ScoreClef } from './clefs.js';
import { SCORE_INSTRUMENT_PRESETS } from './instrument-presets.js';
import { type contextAt, midiToPitch, STANDARD_GUITAR_TUNING } from './index.js';
import { contextViewInterval, mapViewFifths, unison, type PitchViewInterval } from './layout-pitch-interval.js';
import { transformKey } from './layout-pitch-key.js';
import type { InheritedPartDeclarations } from './inherited-part-declarations.js';
import { placeDeclaration } from './measure-declarations.js';
import { ScoreError, type LegacyScorePartTemplate, type PresetScorePartTemplate, type ScorePitchView } from './types.js';
import { appendElement } from './xml.js';

export type ScorePartTemplateInput = { id: string } & (LegacyScorePartTemplate | PresetScorePartTemplate);
interface ScorePartTemplate {
  id: string;
  name: string;
  clefs: readonly (ScoreClef | 'tab' | 'percussion')[];
  preset?: typeof SCORE_INSTRUMENT_PRESETS[number];
}

export function resolveScorePartTemplate(input: ScorePartTemplateInput): ScorePartTemplate {
  if (input.presetId === undefined)
    return { id: input.id, name: input.name, clefs: input.clef === 'grand' ? ['treble', 'bass'] : [input.clef] };
  const preset = SCORE_INSTRUMENT_PRESETS.find(value => value.id === input.presetId);
  if (!preset) throw new ScoreError('invalid-edit', 'Choose a valid score instrument.');
  return { id: input.id, name: input.name ?? preset.name, clefs: preset.clefs, preset };
}

export function appendScorePartDeclaration(list: Element, part: ScorePartTemplate): void {
  const declaration = appendElement(list, 'score-part');
  declaration.setAttribute('id', part.id);
  appendElement(declaration, 'part-name', part.name);
  const preset = part.preset;
  if (!preset) return;
  appendElement(declaration, 'part-abbreviation', preset.abbreviation);
  if ('drums' in preset) {
    const kit = preset.drums.map(drum => ({ drum, id: `ls-instrument-${randomUUID()}` }));
    for (const {drum, id} of kit) {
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
  if ('sound' in preset) {
    const id = `ls-instrument-${randomUUID()}`;
    const instrument = appendElement(declaration, 'score-instrument');
    instrument.setAttribute('id', id);
    appendElement(instrument, 'instrument-name', preset.name);
    appendElement(instrument, 'instrument-sound', preset.sound);
    const midi = appendElement(declaration, 'midi-instrument');
    midi.setAttribute('id', id);
    appendElement(midi, 'midi-program', String(preset.midiProgram + 1));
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

export function appendScorePartSetup(attributes: Element, part: ScorePartTemplate, native: ScorePitchView, reference?: PartKeyReference): void {
  const transpose = part.preset && 'transpose' in part.preset ? part.preset.transpose : undefined;
  if (!part.preset || !('drums' in part.preset)) appendInitialKey(attributes, native, native === 'written' && transpose ? transpose : unison, reference);
  if (part.clefs.length > 1) appendElement(attributes, 'staves', String(part.clefs.length));
  for (const [index, type] of part.clefs.entries()) {
    const notation = type === 'tab' ? { sign: 'TAB', line: 5 } : type === 'percussion' ? {sign:'percussion', line:2} : SCORE_CLEF_NOTATION[type];
    const clef = appendElement(attributes, 'clef');
    if (part.clefs.length > 1) clef.setAttribute('number', String(index + 1));
    appendElement(clef, 'sign', notation.sign);
    appendElement(clef, 'line', String(notation.line));
  }
  if (part.clefs.includes('percussion')) appendElement(appendElement(attributes,'staff-details'),'staff-lines','5');
  if (part.clefs.includes('tab')) {
    const details = appendElement(attributes, 'staff-details');
    appendElement(details, 'staff-lines', String(STANDARD_GUITAR_TUNING.length));
    [...STANDARD_GUITAR_TUNING].reverse().forEach((value, index) => {
      const pitch = midiToPitch(value), tuning = appendElement(details, 'staff-tuning');
      tuning.setAttribute('line', String(index + 1));
      appendElement(tuning, 'tuning-step', pitch.step);
      appendElement(tuning, 'tuning-octave', String(pitch.octave));
    });
  }
  if (transpose) {
    const element = native === 'written'
      ? appendElement(attributes, 'transpose')
      : appendElement(appendElement(attributes, 'for-part'), 'part-transpose');
    appendElement(element, 'diatonic', String(transpose.diatonic));
    appendElement(element, 'chromatic', String(transpose.chromatic));
  }
}

export function appendScoreMeasureRests(measure: Element, staffCount: number, duration: string, nextNoteId?: () => string): void {
  for (let staff = 1; staff <= staffCount; staff++) {
    if (staff > 1) appendElement(appendElement(measure, 'backup'), 'duration', duration);
    const note = appendElement(measure, 'note');
    if (nextNoteId) note.setAttribute('id', nextNoteId());
    appendElement(note, 'rest').setAttribute('measure', 'yes');
    appendElement(note, 'duration', duration);
    appendElement(note, 'voice', String(staff));
    if (staffCount > 1) appendElement(note, 'staff', String(staff));
  }
}
