import { uiMessage } from '../../../i18n/ui-message.js';
import { SCORE_CLEFS, SCORE_CLEF_NOTATION, SCORE_CLEF_OCTAVES, type ScoreClef } from '../../../score/clefs.js';
import { formatScoreMessage } from './labels.js';

const names: Partial<Record<ScoreClef, string>> = { treble: 'Treble clef', bass: 'Bass clef', alto: 'Alto clef', tenor: 'Tenor clef' };
export function clefLabel(clef: ScoreClef) {
  const { sign, line } = SCORE_CLEF_NOTATION[clef], name = names[clef], code = `${sign}${line}`;
  return name ? uiMessage('{name} ({clef})', { name: uiMessage(name), clef: code })
    : uiMessage('{sign} clef on line {line} ({clef})', { sign, line, clef: code });
}
export function clefChoices(): readonly (readonly [ScoreClef, string])[] {
  return SCORE_CLEFS.map(clef => [clef, formatScoreMessage(clefLabel(clef))]);
}
const octaveLabels = { '-2': 'Two octaves down', '-1': 'One octave down', '0': 'As written', '1': 'One octave up', '2': 'Two octaves up' };
export const CLEF_OCTAVE_CHOICES = SCORE_CLEF_OCTAVES.map(value => [String(value), octaveLabels[value]] as const);
