import type { Element } from '@xmldom/xmldom';
import type Fraction from 'fraction.js';
import { respellScorePitch } from './event-transform-pitch.js';
import { soundingPitchFraction } from './pitch-arithmetic.js';
import { childElements, childText, directText } from './xml.js';
import { WRITTEN_PITCH_STEPS, type WrittenPitch } from './types.js';

export const keyAlterationOrder = (fifths: number) => fifths < 0 ? 'BEADGCF' : 'FCGDAEB';

export function traditionalKeyAlteration(fifths: number, step: WrittenPitch['step']): number {
  const count = Math.abs(fifths), index = keyAlterationOrder(fifths).indexOf(step);
  return Math.sign(fifths) * (Math.floor(count / 7) + Number(index < count % 7));
}

export function explicitKeyAlterations(key: Element) {
  const alters = childElements(key, 'key-alter');
  return childElements(key, 'key-step').map((step, index) => ({ step, alter: alters[index], number: index + 1 }));
}

export function spellPitchInKey(value: Fraction, preferred: WrittenPitch, key: Element | undefined): WrittenPitch {
  const fifths = Number(key && childText(key, 'fifths'));
  const traditional = Number.isSafeInteger(fifths);
  const spellings = traditional && fifths
    ? WRITTEN_PITCH_STEPS.map(step => ({ step, alter: traditionalKeyAlteration(fifths, step) }))
    : key && !traditional ? explicitKeyAlterations(key).flatMap(({ step, alter }) => {
      const letter = directText(step).trim() as WrittenPitch['step'];
      const raw = alter && directText(alter).trim();
      return raw && Number.isFinite(Number(raw)) && WRITTEN_PITCH_STEPS.includes(letter) ? [{ step: letter, alter: Number(raw) }] : [];
    }) : [];
  for (const { step, alter } of spellings) {
    const distance = value.sub(soundingPitchFraction({ step, octave: 0, alter })).div(12);
    const octave = distance.valueOf();
    if (distance.d === 1n && octave >= 0 && octave <= 9) return { step, octave, ...(alter ? { alter } : {}) };
  }
  return respellScorePitch(value, { ...preferred, alter: fifths < 0 ? -1 : 1 });
}

/** A key accidental follows its alteration; octave placements refer to its one-based number. */
export function keyAlterationNotation(key: Element, alter: Element, number: number) {
  let next = alter.nextSibling;
  while (next && (next.nodeType !== 1 || next.namespaceURI !== key.namespaceURI)) next = next.nextSibling;
  return {
    accidental: next?.localName === 'key-accidental' ? next as Element : undefined,
    octaves: childElements(key, 'key-octave').filter(node => Number(node.getAttribute('number')) === number),
  };
}
