import { drumAppearances } from './drum-appearance.js';
import type { Element } from '@xmldom/xmldom';
import { SCORE_NOTEHEADS, WRITTEN_PITCH_STEPS, ScoreError, type ScoreNote, type ScorePart, type ScorePercussionChange } from './types.js';
import { midiUnpitchedKey } from './playback-instruments.js';
import { appendOrderedNoteChild } from './score-xml-structure.js';
import { child, childElements, childText, ensureElement, replaceText } from './xml.js';

export function percussionInstruments(part: Element, body: Element): NonNullable<ScorePart['percussion']> {
  const definitions = new Map(childElements(part, 'score-instrument').map(instrument => [instrument.getAttribute('id'), instrument]));
  if (!definitions.size) return [];
  const appearances = drumAppearances(part);
  const changes = new Map<string,Set<number>>();
  for (const patch of Array.from(body.getElementsByTagNameNS(body.namespaceURI,'midi-instrument'))) {
    const id = patch.getAttribute('id');
    if (!id || patch.parentNode?.localName !== 'sound') continue;
    const keys = changes.get(id) ?? new Set<number>();
    const key = midiUnpitchedKey(childText(patch,'midi-unpitched'));
    if (key === undefined && !child(patch,'midi-channel')) continue;
    if (key !== undefined) keys.add(key);
    changes.set(id,keys);
  }
  return childElements(part, 'midi-instrument').flatMap(midi => {
    const id = midi.getAttribute('id'), key = midiUnpitchedKey(childText(midi, 'midi-unpitched'));
    const definition = definitions.get(id);
    if (!id || !definition) return [];
    const keys = changes.get(id);
    if (key === undefined && !keys?.size) return [];
    const defaultAppearance = appearances.get(id);
    return [{id, ...(defaultAppearance ? {defaultAppearance} : {}), name:childText(definition, 'instrument-name') || id, gmChannel:Number(childText(midi,'midi-channel')) === 10,
      ...(keys ? {keys:[...new Set([...(key === undefined ? [] : [key]),...keys])]} : {key:key!})}];
  });
}

export function readPercussionInput(note: Element, instrumentIds: ReadonlySet<string>, implicitId: string | undefined): ScoreNote['percussion'] {
  const unpitched = child(note, 'unpitched');
  if (!unpitched) return;
  const ids = childElements(note, 'instrument');
  const instrumentId = ids.length === 1 ? ids[0]!.getAttribute('id') : !ids.length ? implicitId : undefined;
  if (!instrumentId || !instrumentIds.has(instrumentId)) return;
  const step = childText(unpitched, 'display-step'), octave = childText(unpitched, 'display-octave');
  const shape = childText(note, 'notehead') ?? 'normal';
  const displayStep = WRITTEN_PITCH_STEPS.find(value => value === step);
  const notehead = SCORE_NOTEHEADS.find(value => value === shape);
  return {
    kind: 'unpitched', instrumentId, ...(displayStep ? {displayStep} : {}),
    ...(octave && /^\d$/.test(octave) ? {displayOctave:Number(octave)} : {}), ...(notehead ? {notehead} : {}),
  };
}

export function writePercussionInput(note: Element, input: ScorePercussionChange) {
  const rest = child(note, 'rest');
  const unpitched = child(note, 'unpitched') ?? appendOrderedNoteChild(note, 'unpitched');
  if (rest) {
    if (!input.instrumentId || !input.displayStep || input.displayOctave === undefined || !input.notehead)
      throw new ScoreError('invalid-edit','Choose a drum piece, display position and notehead to enter a rest as percussion.');
    while (rest.firstChild) unpitched.appendChild(rest.firstChild);
    for (const attribute of Array.from(rest.attributes)) if (attribute.name !== 'measure')
      unpitched.setAttributeNS(attribute.namespaceURI, attribute.name, attribute.value);
    note.removeChild(rest);
  }
  if ((input.displayStep !== undefined || input.displayOctave !== undefined) &&
      (!input.displayStep && !child(unpitched,'display-step') || input.displayOctave === undefined && !child(unpitched,'display-octave')))
    throw new ScoreError('invalid-edit','Set both display step and octave for a drum note without a written position.');
  if (input.displayStep !== undefined) replaceText(ensureElement(unpitched,'display-step'), input.displayStep);
  if (input.displayOctave !== undefined) replaceText(ensureElement(unpitched,'display-octave'), String(input.displayOctave));
  if (input.instrumentId !== undefined) {
    const instruments = childElements(note, 'instrument');
    if (instruments.length > 1) throw new ScoreError('invalid-edit', 'Choose a note assigned to one percussion instrument.');
    (instruments[0] ?? appendOrderedNoteChild(note, 'instrument')).setAttribute('id',input.instrumentId);
  }
  if (input.notehead !== undefined) {
    const head = child(note, 'notehead') ?? appendOrderedNoteChild(note, 'notehead');
    if (childText(note,'notehead') !== input.notehead) head.removeAttribute('smufl');
    replaceText(head, input.notehead);
  }
}

export function requireUniqueDrum(occupied: ReadonlySet<string>, instrumentId: string) {
  if (occupied.has(instrumentId)) throw new ScoreError('invalid-edit','Choose each drum piece once per chord.');
}

export function requirePercussionInstrument(instruments: ReturnType<typeof percussionInstruments> | undefined, input: ScorePercussionChange) {
  const instrument = instruments?.find(item => item.id === input.instrumentId);
  if (!instrument) throw new ScoreError('invalid-edit','Choose a mapped percussion instrument in this part.');
  return instrument;
}
