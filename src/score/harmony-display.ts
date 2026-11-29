import type { HarmonyChordView, PitchClass } from './annotation-types.js';
import { romanInversion, romanRoot } from './harmony-numeral.js';
import { harmonyDegreeAlteration } from './harmony-kinds.js';

const suffixes: Record<string, string> = {
  major: '', minor: 'm', augmented: '+', diminished: 'dim', dominant: '7', 'major-seventh': 'maj7', 'minor-seventh': 'm7',
  'diminished-seventh': 'dim7', 'augmented-seventh': '+7', 'half-diminished': 'm7b5', 'major-minor': 'm(maj7)',
  'major-sixth': '6', 'minor-sixth': 'm6', 'dominant-ninth': '9', 'major-ninth': 'maj9', 'minor-ninth': 'm9',
  'dominant-11th': '11', 'major-11th': 'maj11', 'minor-11th': 'm11', 'dominant-13th': '13', 'major-13th': 'maj13', 'minor-13th': 'm13',
  'suspended-second': 'sus2', 'suspended-fourth': 'sus4', power: '5', pedal: 'pedal', other: '', none: 'N.C.',
};
export function harmonyAccidental(alter: number, plusMinus = false): string {
  return Number.isInteger(alter) && Math.abs(alter) <= 3 ? (alter > 0 ? plusMinus ? '+' : '#' : plusMinus ? '-' : 'b').repeat(Math.abs(alter)) : alter ? `(${alter > 0 ? '+' : ''}${alter})` : '';
}
export const harmonyPitchText = (pitch: PitchClass) => pitch.step + harmonyAccidental(pitch.alter);
type Chord = Pick<HarmonyChordView, 'root' | 'kind' | 'text' | 'bass' | 'degrees' | 'numeral' | 'numeralText' | 'function'> & { inversion?: number | null };
const qualitySymbols: Record<string, string> = { major: '△', minor: '−', augmented: '+', diminished: '°', 'half-diminished': 'ø' };
export const harmonyQualitySymbol = (quality: string) => qualitySymbols[quality] ?? '';
export interface HarmonyDisplay {
  root?: string;
  bass?: string;
  bassSeparator?: string;
  kindSymbol?: boolean;
  degrees?: string[];
  inversion?: string;
  stackDegrees?: boolean;
  degreeBrackets?: 'parentheses' | 'square' | 'none';
}
/** Standard text attributes control spelling; the independent kind/degrees retain musical meaning. */
export function harmonyDisplay(chord: Chord, display: HarmonyDisplay = {}): Pick<HarmonyChordView, 'symbol' | 'stackedDegrees'> {
  const root = chord.kind === 'none' ? '' : display.root ?? (chord.root ? harmonyPitchText(chord.root) : chord.numeral ?? chord.function ?? '');
  const quality = chord.kind === 'major-minor' ? 'minor' : chord.kind.replace(/-seventh$/, '');
  const symbol = display.kindSymbol ? harmonyQualitySymbol(quality) : '';
  const normalSuffix = suffixes[chord.kind] ?? chord.kind;
  let suffix = normalSuffix;
  const numeralText = chord.numeral === null ? '' : chord.numeralText ?? romanRoot(Number(chord.numeral), chord.kind);
  if (/^[iv]+$/iu.test(numeralText)) {
    if (/^[iv]+$/u.test(numeralText)) suffix = suffix.replace(/^m(?!aj)/u, '');
    if (chord.kind.startsWith('diminished')) suffix = suffix.replace('dim', '°');
    if (chord.kind === 'half-diminished') suffix = 'ø7';
    if (chord.inversion && display.inversion && display.inversion === romanInversion(chord.inversion, chord.kind))
      suffix = suffix.replace(/7$/u, '');
  }
  suffix = symbol ? symbol + (chord.text ?? (chord.kind.includes('seventh') ? '7' : '')) : chord.text ?? suffix;
  const degrees = display.degrees ?? chord.degrees.filter(value => value.printObject !== false).map(value => {
    if (value.type === 'subtract') return `no${value.value}`;
    return (value.type === 'add' ? 'add' : '') + harmonyAccidental(harmonyDegreeAlteration(chord.kind, value)) + value.value;
  });
  const bass = chord.kind === 'none' ? '' : display.bass ?? (chord.bass ? harmonyPitchText(chord.bass) : '');
  const brackets = display.degreeBrackets === 'square' ? ['[', ']'] : display.degreeBrackets === 'none' ? ['', ''] : ['(', ')'];
  const prefix = root + suffix + (display.inversion ?? '');
  const tail = bass ? (display.bassSeparator ?? '/') + bass : '';
  const lead = prefix + brackets[0], end = brackets[1] + tail;
  const symbolText = degrees.length ? lead + degrees.join(',') + end : prefix + tail;
  return display.stackDegrees && degrees.length > 1
    ? { symbol: symbolText, stackedDegrees: { lead, degrees, end } }
    : { symbol: symbolText };
}
export function harmonySymbolText(chord: Chord, display: HarmonyDisplay = {}): string {
  return harmonyDisplay(chord, display).symbol;
}
