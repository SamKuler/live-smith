import { Decimal } from 'decimal.js';
import { formatUiMessage, uiMessage, type UiMessage } from '../../../i18n/ui-message.js';
import type { indexMusicXml } from '../../../score/index.js';
import { FULL_SCORE_LAYOUT_ID } from '../../../score/layouts.js';
import type { ScoreDeclarationPosition } from '../../../score/declaration-types.js';
import { disambiguateScoreLabels, partLabelMessage, printedBeat } from '../../../score/position-label.js';
import type { HarmonyKind } from '../../../score/annotation-types.js';
import { displayedScorePitch } from './octave-context.js';
import { noteViewPosition } from './rhythm-context.js';
import type { NoteValue, ScoreDocumentView, ScoreIndex, ScoreLayoutRead, ScoreNote, ScorePart, WrittenPitch } from '../../../score/types.js';

export function staffSpacesFromTenths(tenths: number): string {
  return new Decimal(tenths).div(10).toFixed();
}

function unnamedScoreLabel(kind: 'part' | 'instrument', index: number): string {
  const source = kind === 'part' ? 'Part {number}' : 'Instrument {number}';
  return window.LiveSmithI18n?.t(source, { number: String(index + 1) }) ?? source.replace('{number}', String(index + 1));
}

export { disambiguateScoreLabels };

export function scoreLayoutChoices(saved: readonly ScoreLayoutRead[]) {
  const full = { id: FULL_SCORE_LAYOUT_ID, name: window.LiveSmithI18n?.t('Full score') ?? 'Full score' };
  const choices = [full, ...saved.map(item => item.layout).filter(layout => layout.id !== FULL_SCORE_LAYOUT_ID)];
  const labels = disambiguateScoreLabels(choices.map(item => item.name));
  return choices.map(({ id }, index) => ({ id, name: labels[index]! }));
}

export function scoreBarChoiceLabels(labels: string[], barOrder: (index: number) => number | undefined): readonly string[] {
  const seen = new Set<string>(), repeated = new Set<string>();
  for (const label of labels) {
    if (seen.has(label)) repeated.add(label);
    seen.add(label);
  }
  if (!repeated.size) return labels;
  function withOrder(label: string, i: number) {
    const order = barOrder(i);
    return order === undefined ? label : formatScoreMessage(uiMessage('{measure} (bar in score order {number})', { measure: label, number: order }));
  }
  const qualified = labels.map((label, i) => repeated.has(label) ? withOrder(label, i) : label);
  if (new Set(qualified).size === qualified.length) return qualified;
  // Printed text can also match a qualified label. Give every bar its own order in that case.
  return disambiguateScoreLabels(labels.map(withOrder));
}

export function scoreNameLabels(kind: 'part' | 'instrument', names: readonly (string | undefined)[]): string[] {
  return names.map((name, index) => name?.trim() ? name : unnamedScoreLabel(kind, index));
}

export function formatScoreMessage(label: UiMessage | number | boolean): string {
  if (typeof label !== 'object') return String(label);
  const i18n = window.LiveSmithI18n;
  return i18n?.format?.(label) ?? i18n?.t(label.source, Object.fromEntries(
    Object.entries(label.values).map(([key, value]) => [key, formatScoreMessage(value)]))) ?? formatUiMessage(label);
}

export function scorePositionLabel(index: ReturnType<typeof indexMusicXml>, position: ScoreDeclarationPosition): string {
  return formatScoreMessage(printedBeat(index, position));
}

/** Display labels follow document order; identity stays in each option value. */
export function scorePartLabel(parts: readonly ScorePart[], partId: string): string {
  return formatScoreMessage(partLabelMessage(parts, partId, formatScoreMessage));
}

/** Canonical values remain command data; these keys share the score's display vocabulary. */
export function noteValueLabel(value: NoteValue): string {
  const labels: Record<NoteValue, string> = { maxima: 'maxima', long: 'long', breve: 'breve', whole: 'Whole', half: 'Half', quarter: 'Quarter', eighth: 'Eighth',
    '16th': '16th', '32nd': '32nd', '64th': '64th', '128th': '128th', '256th': '256th', '512th': '512th', '1024th': '1024th' };
  return labels[value];
}
const harmonyLabels: Record<HarmonyKind, string> = {
  major: 'Major', minor: 'Minor', augmented: 'Augmented', diminished: 'Diminished', dominant: 'Dominant seventh',
  'major-seventh': 'Major seventh', 'minor-seventh': 'Minor seventh', 'diminished-seventh': 'Diminished seventh', 'augmented-seventh': 'Augmented seventh',
  'half-diminished': 'Half-diminished seventh', 'major-minor': 'Minor-major seventh', 'major-sixth': 'Major sixth', 'minor-sixth': 'Minor sixth',
  'dominant-ninth': 'Dominant ninth', 'major-ninth': 'Major ninth', 'minor-ninth': 'Minor ninth', 'dominant-11th': 'Dominant eleventh',
  'major-11th': 'Major eleventh', 'minor-11th': 'Minor eleventh', 'dominant-13th': 'Dominant thirteenth', 'major-13th': 'Major thirteenth', 'minor-13th': 'Minor thirteenth',
  'suspended-second': 'Suspended second', 'suspended-fourth': 'Suspended fourth', Neapolitan: 'Neapolitan', Italian: 'Italian sixth', French: 'French sixth', German: 'German sixth',
  pedal: 'Pedal', power: 'Power chord', Tristan: 'Tristan chord', other: 'Other', none: 'None',
};
export function harmonyKindLabel(value: string): string { return harmonyLabels[value as HarmonyKind] ?? value; }
/** MusicXML accidental-value names distinguish written signs with the same pitch change. */
export const writtenAccidentalLabels: ReadonlyMap<string, string> = new Map([
  ['sharp', 'Sharp'], ['natural', 'Natural'], ['flat', 'Flat'], ['double-sharp', 'Double sharp'],
  ['sharp-sharp', 'Two sharp signs'], ['flat-flat', 'Double flat'], ['natural-sharp', 'Natural and sharp'],
  ['natural-flat', 'Natural and flat'], ['quarter-flat', 'Quarter flat'], ['quarter-sharp', 'Quarter sharp'],
  ['three-quarters-flat', 'Three-quarter flat'], ['three-quarters-sharp', 'Three-quarter sharp'],
  ['sharp-down', 'Sharp with down arrow'], ['sharp-up', 'Sharp with up arrow'],
  ['natural-down', 'Natural with down arrow'], ['natural-up', 'Natural with up arrow'],
  ['flat-down', 'Flat with down arrow'], ['flat-up', 'Flat with up arrow'],
  ['double-sharp-down', 'Double sharp with down arrow'], ['double-sharp-up', 'Double sharp with up arrow'],
  ['flat-flat-down', 'Double flat with down arrow'], ['flat-flat-up', 'Double flat with up arrow'],
  ['arrow-down', 'Down arrow'], ['arrow-up', 'Up arrow'], ['triple-sharp', 'Triple sharp'],
  ['triple-flat', 'Triple flat'], ['slash-quarter-sharp', 'Slashed quarter sharp'],
  ['slash-sharp', 'Slashed sharp'], ['slash-flat', 'Slashed flat'], ['double-slash-flat', 'Double-slashed flat'],
  ['sharp-1', 'Sharp with superscript 1'], ['sharp-2', 'Sharp with superscript 2'],
  ['sharp-3', 'Sharp with superscript 3'], ['sharp-5', 'Sharp with superscript 5'],
  ['flat-1', 'Flat with superscript 1'], ['flat-2', 'Flat with superscript 2'],
  ['flat-3', 'Flat with superscript 3'], ['flat-4', 'Flat with superscript 4'], ['sori', 'Sori'],
  ['koron', 'Koron'], ['other', 'Other accidental'],
]);

const ALTERATIONS: Record<string, number> = { '': 0, '♮': 0, '♯': 1, '#': 1, '𝄪': 2, '##': 2, '♯♯': 2, '♭': -1, b: -1, '𝄫': -2, bb: -2, '♭♭': -2 };

export function parseWrittenPitchLabel(label: string): WrittenPitch | undefined {
  const match = /^([A-Ga-g])(♮|♯{1,2}|#{1,2}|𝄪|♭{1,2}|b{1,2}|𝄫|\(([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\))?([0-9])$/u.exec(label.trim());
  if (!match) return;
  const alter = match[3] === undefined ? ALTERATIONS[match[2] ?? '']! : Number(match[3]);
  if (!Number.isFinite(alter)) return;
  return { step: match[1]!.toUpperCase() as WrittenPitch['step'], octave: Number(match[4]), ...(alter ? { alter } : {}) };
}

const accidentals = new Map([['-2', '𝄫'], ['-1', '♭'], ['0', ''], ['1', '♯'], ['2', '𝄪']]);
export function writtenAlterationLabel(alter: number | string): string {
  return accidentals.get(String(alter)) ?? `(${Number(alter) > 0 ? '+' : ''}${alter})`;
}
export function writtenPitchLabel(pitch: WrittenPitch): string {
  return `${pitch.step}${writtenAlterationLabel(pitch.alter ?? 0)}${pitch.octave}`;
}
export function rangeWarningLabel(status: ScoreNote['rangeStatus']): string | undefined {
  const key = status === 'outside-playable' ? 'Outside the set reference range' :
    status === 'outside-comfortable' ? 'Outside the set comfortable range' : undefined;
  return key && (window.LiveSmithI18n?.t(key) ?? key);
}
export function sourceFingeringLabel(view: Pick<ScoreDocumentView, 'sourceFingerings'>, note: ScoreNote): string | undefined {
  if (!note.tab || !view.sourceFingerings?.[note.id]) return;
  const key = 'Source fingering · string {string}, fret {fret}';
  const values = { string: String(note.tab.string), fret: String(note.tab.fret) };
  return window.LiveSmithI18n?.t(key, values) ?? formatUiMessage(uiMessage(key, values));
}

export function drumNameLabel(drum:NonNullable<ScorePart['percussion']>[number]):string {
  return drum.defaultAppearance ? drum.name : window.LiveSmithI18n?.t(drum.name) ?? drum.name;
}

export function notePitchLabel(index: ScoreIndex, note: ScoreNote): string {
  if (note.pitch) {
    const pitch = displayedScorePitch(index, noteViewPosition(index, note), note.pitch);
    if (pitch) return writtenPitchLabel(pitch);
  }
  if (note.percussion) {
    const drum = index.parts.find(part => part.id === note.partId)?.percussion?.find(item => item.id === note.percussion!.instrumentId);
    if (drum) return drumNameLabel(drum) + (drum.key === undefined ? '' : ' · MIDI ' + drum.key);
  }
  const label = note.kind === 'rest' ? 'Rest' : note.kind === 'pitched' ? 'Pitch' : 'Unpitched';
  return window.LiveSmithI18n?.t(label) ?? label;
}
