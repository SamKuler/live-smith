import { chordParserFactory, type Chord } from 'chord-symbol';
import { allVariants } from 'chord-symbol/src/dictionaries/modifiers.js';
import type { AnnotationChange, AnnotationInsert, HarmonyDegree, HarmonyKind, HarmonyNumeral, HarmonyInversion, PitchClass } from './annotation-types.js';
import { ScoreError } from './types.js';
import { HARMONY_INTERVALS } from './harmony-kinds.js';

export type HarmonyStructure = HarmonyFields & { root: PitchClass; numeral?: never };
export type NumeralHarmonyStructure = HarmonyFields & { numeral: HarmonyNumeral; root?: never };
interface HarmonyFields extends HarmonyInversion {
  kindValue: HarmonyKind;
  bass: PitchClass | null;
  degrees: HarmonyDegree[];
  kindText?: string | null;
}

type HarmonyInsert = Extract<AnnotationInsert, { kind: 'harmony' }>;
type HarmonyChange = Extract<AnnotationChange, { kind: 'harmony' }>;
type ResolvedHarmonyInsert = Omit<HarmonyInsert, 'symbol'> & (HarmonyStructure | NumeralHarmonyStructure) & { replaceSpelling?: true };
type ResolvedHarmonyChange = Omit<HarmonyChange, 'symbol'> & { replaceSpelling?: true };

/** Internal write intent survives pitch projection and source-field claims; public admission retains symbol. */
export function resolveHarmonyWrite(value: HarmonyInsert): ResolvedHarmonyInsert;
export function resolveHarmonyWrite(value: HarmonyChange): ResolvedHarmonyChange;
export function resolveHarmonyWrite(value: HarmonyInsert | HarmonyChange) {
  if (!('symbol' in value) || value.symbol === undefined) return value;
  const { symbol, ...fields } = value;
  return { ...fields, ...parseHarmonySymbol(symbol), replaceSpelling: true as const };
}

const parse = chordParserFactory({ notationSystems: ['english'], altIntervals: ['b5', '#5', 'b9', '#9', '#11', 'b13'] });
// Pinned chord-symbol 4.0.0 internal lexicon: its public AST folds add2 into add9 and omits token spans.
const modifierTokens = new RegExp(allVariants.map(value => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('|'), 'gu');
export const HARMONY_SYMBOL_ERROR = 'Enter a chord such as Cm7, F#7(b9)/A# or N.C., or use Chord details for other spellings.';
const invalid = (): never => { throw new ScoreError('invalid-edit', HARMONY_SYMBOL_ERROR); };


function interval(value: string) {
  const match = /^([b#]*)(\d+)$/u.exec(value) ?? invalid();
  return { value: Number(match[2]), alter: [...match[1]!].reduce((sum, c) => sum + (c === '#' ? 1 : -1), 0) };
}
const pitchClass = (value: string): PitchClass => {
  const match = /^([A-G])([#b♯♭]?)$/u.exec(value) ?? invalid();
  return { step: match[1] as PitchClass['step'], alter: ['#', '♯'].includes(match[2]!) ? 1 : ['b', '♭'].includes(match[2]!) ? -1 : 0 };
};

function writtenIntervals(chord: Chord) {
  const tokens = Array.from((chord.input.parsableDescriptor ?? '').matchAll(modifierTokens), match => {
    const degree = /^[^\d]*?([#b♯♭]*\d+)$/u.exec(match[0]);
    return { text: match[0], degree: degree ? interval(degree[1]!.replaceAll('♯', '#').replaceAll('♭', 'b')) : undefined };
  });
  const wanted = chord.normalized.intervals.flatMap(text => {
    const value = interval(text);
    const explicit = tokens.filter(({ degree }) => degree && degree.value > 0 && degree.value < value.value && degree.alter === value.alter && (value.value - degree.value) % 7 === 0);
    if (!explicit.length) return [value];
    // Ask the parser whether the remaining roles independently contribute this compound degree.
    // Removing a suspension may expose conflicting thirds; its InvalidIntervals result still owns the interval set.
    const remainder = parse('C' + tokens.filter(token => !explicit.includes(token)).map(token => '(' + token.text + ')').join(''));
    const intervals = 'error' in remainder ? remainder.error.find(error => error.type === 'InvalidIntervals')?.chord?.normalized.intervals ?? invalid() : remainder.normalized.intervals;
    return [...(intervals.includes(text) ? [value] : []), ...explicit.map(token => token.degree!)];
  });
  return [...new Map(wanted.map(value => [value.value + ':' + value.alter, value])).values()];
}

/** Interpret a complete symbol before pitch projection and repeated-source field ownership. */
export function parseHarmonySymbol(symbol: string): HarmonyStructure {
  const text = symbol.trim();
  if (/^(?:N\.?C\.?|No Chord)$/iu.test(text)) return { root: { step: 'C', alter: 0 }, kindValue: 'none', bass: null, degrees: [], kindText: 'N.C.' };
  const chord = text.length <= 256 && parse(text);
  if (!chord || 'error' in chord) return invalid();
  const n = chord.normalized;
  const wanted = writtenIntervals(chord);
  const modifiers: unknown = chord.input.modifiers;
  const suspendedSecond = Array.isArray(modifiers) && modifiers.includes('sus2');
  const qualities: Record<string, HarmonyKind> = { major: 'major', minor: 'minor', diminished: 'diminished', augmented: 'augmented', dominant7: 'dominant', major7: 'major-seventh', minor7: 'minor-seventh', diminished7: 'diminished-seventh', minorMajor7: 'major-minor', major6: 'major-sixth', minor6: 'minor-sixth', power: 'power' };
  let kind = qualities[n.quality] ?? invalid();
  const family = n.quality === 'dominant7' ? 'dominant' : n.quality === 'major7' ? 'major' : n.quality === 'minor7' ? 'minor' : undefined;
  const extension = ['13', '11', '9'].find(value => n.extensions.includes(value));
  if (suspendedSecond) kind = 'suspended-second';
  else if (family && extension) kind = `${family}-${extension === '9' ? 'ninth' : extension + 'th'}` as HarmonyKind;
  else if (Array.isArray(modifiers) && modifiers.includes('sus')) kind = 'suspended-fourth';
  const base = HARMONY_INTERVALS[kind]!.map(interval);
  const degrees: HarmonyDegree[] = [];
  const remaining = [...wanted];
  for (const original of base) {
    const exact = remaining.findIndex(value => value.value === original.value && value.alter === original.alter);
    if (exact >= 0) { remaining.splice(exact, 1); continue; }
    const changed = remaining.findIndex(value => value.value === original.value);
    if (changed >= 0) degrees.push({ value: original.value, alter: remaining.splice(changed, 1)[0]!.alter - original.alter, type: 'alter', printObject: false });
    else degrees.push({ value: original.value, alter: 0, type: 'subtract', printObject: false });
  }
  // MusicXML add is relative to a dominant chord: a minor seventh has alteration zero.
  for (const value of remaining) degrees.push({ value: value.value, alter: value.alter + (value.value % 7 === 0 ? 1 : 0), type: 'add', printObject: false });
  return { root: pitchClass(chord.input.rootNote), kindValue: kind, bass: chord.input.bassNote ? pitchClass(chord.input.bassNote) : null, degrees, kindText: chord.input.descriptor ?? '' };
}
