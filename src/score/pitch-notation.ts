import { uiMessage } from '../i18n/ui-message.js';
import type { Element } from '@xmldom/xmldom';
import { PitchViewError, type WrittenPitch } from './types.js';
import { child, directText, orderedChild, replaceText } from './xml.js';
import { pitchDecimalText } from './pitch-arithmetic.js';

const accidentals: Record<string, string> = {
  '-3': 'triple-flat', '-2': 'flat-flat', '-1.5': 'three-quarters-flat', '-1': 'flat', '-0.5': 'quarter-flat',
  '0': 'natural', '0.5': 'quarter-sharp', '1': 'sharp', '1.5': 'three-quarters-sharp', '2': 'double-sharp', '3': 'triple-sharp',
};
export function canRespellAccidental(mark: Element): boolean {
  return !mark.hasAttribute('smufl') && Object.values(accidentals).includes(directText(mark).trim());
}

export function writeAccidental(mark: Element, alter: number, owner: string): void {
  const symbol = accidentals[alter];
  if (!symbol) throw new PitchViewError(uiMessage('The alteration {alter} on {owner} needs an explicit accidental glyph.', { alter, owner }));
  replaceText(mark, symbol);
  if (mark.hasAttribute('smufl')) mark.removeAttribute('smufl');
}
export function readAccidental(mark: Element): number | undefined {
  const name = directText(mark).trim();
  for (const [alter, symbol] of Object.entries(accidentals)) if (symbol === name) return Number(alter);
  if (name === 'sharp-sharp') return 2;
  if (name === 'natural-sharp') return 1;
  if (name === 'natural-flat') return -1;
}

/** Change simple pitch fields in place, preserving author formatting and foreign children. */
export function writeNotationPitch(element: Element, pitch: WrittenPitch): void {
  const order = ['step', 'alter', 'octave'], alter = child(element, 'alter');
  replaceText(orderedChild(element, 'step', order), pitch.step);
  if (pitch.alter || alter) {
    if (pitch.alter || alter!.hasAttributes() || Array.from(alter!.childNodes).some(n => n.nodeType !== 3 && n.nodeType !== 4))
      replaceText(orderedChild(element, 'alter', order), pitchDecimalText(pitch.alter ?? 0));
    else element.removeChild(alter!);
  }
  replaceText(orderedChild(element, 'octave', order), String(pitch.octave));
}
