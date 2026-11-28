import { formatUiMessage, uiMessage, type UiMessage } from '../../../i18n/ui-message.js';
import { partLabelMessage } from '../../../score/position-label.js';
import type { HarmonyKind } from '../../../score/annotation-types.js';
import { displayedScorePitch } from './octave-context.js';
import { noteViewPosition } from './rhythm-context.js';
import type { NoteValue, ScoreDocumentView, ScoreIndex, ScoreNote, ScorePart, WrittenPitch } from '../../../score/types.js';

function unnamedScoreLabel(kind: 'part' | 'instrument', index: number): string {
  const source = kind === 'part' ? 'Part {number}' : 'Instrument {number}';
  return window.LiveSmithI18n?.t(source, { number: String(index + 1) }) ?? source.replace('{number}', String(index + 1));
}

/** A collision gives the complete visible choice set unique order prefixes. */
export function disambiguateScoreLabels(labels: readonly string[]): readonly string[] {
  return new Set(labels).size === labels.length ? labels : labels.map((label, index) => `${index + 1} · ${label}`);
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
const accidentals = new Map<number, string>([[-2, '𝄫'], [-1, '♭'], [0, ''], [1, '♯'], [2, '𝄪']] as const);
export function writtenPitchLabel(pitch: WrittenPitch): string {
  const alter = pitch.alter ?? 0;
  const accidental = accidentals.get(alter)
    ?? `(${alter > 0 ? '+' : ''}${alter})`;
  return `${pitch.step}${accidental}${pitch.octave}`;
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
