import { explicitKeyAlterations, keyAlterationNotation, keyAlterationOrder, traditionalKeyAlteration } from './key-notation.js';
import { uiMessage } from '../i18n/ui-message.js';
import type { Element } from '@xmldom/xmldom';
import { pitchDecimalText } from './pitch-arithmetic.js';
import { writeAccidental } from './pitch-notation.js';
import { mapViewPitch, mapViewFifths, type PitchViewInterval } from './layout-pitch-interval.js';
import { PitchViewError, ScoreError, WRITTEN_PITCH_STEPS, type WrittenPitch } from './types.js';
import { appendElement, child, childElements, childText, directText, replaceText } from './xml.js';

function keyOctave(element: Element, placement: Element, octave: number) {
  if (!Number.isSafeInteger(octave) || octave < 0 || octave > 9)
    throw new PitchViewError(uiMessage('Key {id}, placement {number}, falls outside MusicXML octaves 0–9.', { id: element.getAttribute('id') ?? '', number: placement.getAttribute('number') ?? '' }));
  return octave;
}

export function transformKey(element: Element, value: PitchViewInterval, prior: PitchViewInterval = value, inherited = false) {
  const result = element.cloneNode(true) as Element;
  const cancellation = child(result, 'cancel');
  if (inherited && cancellation) {
    result.removeChild(cancellation);
    for (const octave of childElements(result, 'key-octave')) if (octave.getAttribute('cancel') === 'yes') result.removeChild(octave);
  }
  if (!value.chromatic && !value.diatonic && (!cancellation || !prior.chromatic && !prior.diatonic)) return result;
  const traditional = child(result, 'fifths');
  if (traditional) {
    const changed = mapViewFifths(Number(directText(traditional)), value);
    if (!Number.isInteger(value.chromatic)) {
      const fifths = Number(directText(traditional)), sequence = keyAlterationOrder(fifths);
      if (child(result, 'cancel') || child(result, 'mode') || traditional.hasAttributes() || childElements(traditional).length)
        throw new PitchViewError(uiMessage('Key {id} has traditional signature metadata that a microtonal MusicXML key cannot carry.', { id: element.getAttribute('id') ?? '' }));
      result.removeChild(traditional);
      const firstOctave = child(result, 'key-octave') ?? null;
      for (const step of sequence) {
        const alter = traditionalKeyAlteration(fifths, step as WrittenPitch['step']);
        for (const [name, text] of [['key-step', step], ['key-alter', String(alter)]]) result.insertBefore(appendElement(result, name!, text), firstOctave);
      }
      for (const octave of childElements(result, 'key-octave'))
        octave.setAttribute('number', String((Number(octave.getAttribute('number')) - 1) % 7 + 1));
      return transformKey(result, value);
    }
    replaceText(traditional, String(changed));
    const cancel = child(result, 'cancel');
    if (cancel) replaceText(cancel, String(mapViewFifths(Number(directText(cancel)), prior)));
    for (const placement of childElements(result, 'key-octave')) {
      const index = Number(placement.getAttribute('number')) - 1, cancelling = placement.getAttribute('cancel') === 'yes';
      const oldCount = Number(childText(element, cancelling ? 'cancel' : 'fifths'));
      const nextCount = Number(childText(result, cancelling ? 'cancel' : 'fifths'));
      const step = keyAlterationOrder(oldCount)[index % 7] as WrittenPitch['step'];
      const change = cancelling ? prior : value;
      const degree = WRITTEN_PITCH_STEPS.indexOf(step) + change.diatonic;
      const movedStep = WRITTEN_PITCH_STEPS[(degree % 7 + 7) % 7]!;
      const movedOctave = Number(directText(placement)) + Math.floor(degree / 7);
      const position = keyAlterationOrder(nextCount).indexOf(movedStep);
      if (position >= Math.abs(nextCount)) result.removeChild(placement);
      else { placement.setAttribute('number', String(position + 1)); replaceText(placement, String(keyOctave(element, placement, movedOctave))); }
    }
    return result;
  }
  const decimal = value.historical ? String : pitchDecimalText;
  const known = new Set<string>();
  for (const { step, alter, number } of explicitKeyAlterations(result)) {
    const original = directText(step).trim() as WrittenPitch['step'];
    if (!alter) throw new ScoreError('unsupported-musicxml', 'This key signature needs a key alteration for every step.');
    known.add(original);
    const originalAlter = Number(directText(alter)), pitch = mapViewPitch({ step: original, alter: originalAlter, octave: 4 }, value);
    replaceText(step, pitch.step); replaceText(alter, decimal(pitch.alter ?? 0));
    const { accidental: explicit, octaves } = keyAlterationNotation(result, alter, number);
    if (explicit && (pitch.alter ?? 0) !== originalAlter)
      writeAccidental(explicit, pitch.alter ?? 0, element.getAttribute('id') ?? 'key signature');
    for (const o of octaves) replaceText(o, String(keyOctave(element, o, Number(directText(o)) + pitch.octave - 4)));
  }
  for (const step of WRITTEN_PITCH_STEPS) if (!known.has(step)) {
    const pitch = mapViewPitch({ step, octave: 4 }, value);
    if (pitch.alter) for (const [name, text] of [['key-step', pitch.step], ['key-alter', decimal(pitch.alter)]] as const) {
      const added = appendElement(result, name, text), before = child(result, 'key-octave');
      if (before) result.insertBefore(added, before);
    }
  }
  return result;
}
