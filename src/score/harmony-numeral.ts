import type { Element } from '@xmldom/xmldom';
import { ScoreError } from './types.js';
import { NUMERAL_MODES, type HarmonyChordView, type HarmonyKind, type HarmonyNumeral } from './annotation-types.js';
import { HARMONY_INTERVALS } from './harmony-kinds.js';
import { numberText } from './rhythm-time.js';
import { child, childText, orderedChild, replaceText } from './xml.js';

const roman = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];
export function romanRoot(value: number, kind: string): string {
  if (kind === 'none') return '';
  const label = roman[value - 1] ?? String(value);
  return HARMONY_INTERVALS[kind as HarmonyKind]?.includes('b3') ? label.toLowerCase() : label;
}
export function romanInversion(value: number, kind: string): string | undefined {
  const intervals = HARMONY_INTERVALS[kind as HarmonyKind];
  if (intervals?.some(note => /7$/.test(note))) return ['', '65', '43', '42'][value];
  return intervals?.length === 3 ? ['', '6', '64'][value] : undefined;
}
export const NUMERAL_KEY_ERROR = 'Choose a local key for the Roman numeral at this position.';
function hasNumeralKey(key: Element | undefined, local: boolean): boolean {
  if (!key) return false;
  const prefix = local ? 'numeral-' : '';
  const fifths = childText(key, prefix + 'fifths')?.trim(), mode = childText(key, prefix + 'mode')?.trim();
  if (!fifths || !/^[+-]?\d+$/u.test(fifths) || !Number.isSafeInteger(Number(fifths)) || !mode) return false;
  if (!local && ['key-step', 'key-alter', 'key-accidental'].some(name => child(key, name))) return false;
  return NUMERAL_MODES.some(m => m === mode) || !local && ['dorian','phrygian','lydian','mixolydian','aeolian','ionian','locrian'].includes(mode);
}

export function requireNumeralKey(numeral: Element, inherited?: Element): void {
  const local = child(numeral, 'numeral-key');
  if (!hasNumeralKey(local ?? inherited, !!local)) throw new ScoreError('invalid-edit', NUMERAL_KEY_ERROR);
}

/** Numeric harmony fields remain independent of MusicXML's optional display attributes. */
export function numeralMeaning(chord: HarmonyChordView): string {
  return JSON.stringify([chord.numeral === null ? null : Number(chord.numeral), chord.numeralAlter ?? 0,
    chord.numeralKey, chord.kind, chord.inversion, chord.bass, chord.degrees.map(d => [d.value, d.alter, d.type])]);
}
export function setDisplayText(node: Element, text: string | null): void {
  if (text === null) node.removeAttribute('text');
  else node.setAttribute('text', text);
}
export function writeNumeral(numeral: Element, fields: Partial<HarmonyNumeral>, kind: string, oldKind: string): void {
  const order = ['numeral-root','numeral-alter','numeral-key'];
  const oldValue = childText(numeral, 'numeral-root'), value = fields.value ?? Number(oldValue);
  const root = orderedChild(numeral, 'numeral-root', order);
  if (fields.value !== undefined && (oldValue === undefined || Number(oldValue) !== fields.value)) replaceText(root, String(value));
  if (fields.text !== undefined) setDisplayText(root, fields.text);
  else if (oldValue === undefined || ((Number(oldValue) !== value || oldKind !== kind) && root.getAttribute('text') === romanRoot(Number(oldValue), oldKind)))
    root.setAttribute('text', romanRoot(value, kind));
  const oldAlter = child(numeral, 'numeral-alter');
  if (fields.alter === null) oldAlter && numeral.removeChild(oldAlter);
  else if (fields.alter !== undefined && (!oldAlter || Number(childText(numeral,'numeral-alter')) !== fields.alter))
    replaceText(orderedChild(numeral, 'numeral-alter', order), numberText(fields.alter));
  const oldKey = child(numeral, 'numeral-key');
  if (fields.key === null) oldKey && numeral.removeChild(oldKey);
  else if (fields.key) {
    const key = orderedChild(numeral, 'numeral-key', order), keyOrder = ['numeral-fifths', 'numeral-mode'];
    if (!oldKey || Number(childText(key, 'numeral-fifths')) !== fields.key.fifths)
      replaceText(orderedChild(key, keyOrder[0]!, keyOrder), String(fields.key.fifths));
    replaceText(orderedChild(key, keyOrder[1]!, keyOrder), fields.key.mode);
  }
}
