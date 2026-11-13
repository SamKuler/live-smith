import type { HarmonyKind } from '../../../score/annotation-types.js';
import type { NoteValue, WrittenPitch } from '../../../score/types.js';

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
export function writtenPitchLabel(pitch: WrittenPitch): string {
  return `${pitch.step}${pitch.alter ? ` (${pitch.alter > 0 ? '+' : ''}${pitch.alter})` : ''}${pitch.octave}`;
}
