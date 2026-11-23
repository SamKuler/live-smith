import type { NoteMark, SymbolInsert } from '../../../score/symbol-types.js';

export const NOTATION_SYMBOL_LABELS: Record<SymbolInsert['kind'], string> = {
  'note-mark': 'Note marking', grace: 'Grace note', tie: 'Tie', 'hammer-on': 'Hammer-on', 'pull-off': 'Pull-off', slide: 'Slide',
  'paired-tremolo': 'Two-note tremolo', 'octave-shift': 'Octave line', pedal: 'Sustain pedal', barline: 'Barline', repeat: 'Repeat', ending: 'Repeat ending', navigation: 'Navigation',
};
export const NOTE_MARK_LABELS: Record<NoteMark['type'], string> = {
  fermata: 'Fermata', 'breath-mark': 'Breath mark', caesura: 'Caesura', ornament: 'Ornament', tremolo: 'Tremolo', fingering: 'Fingering', pluck: 'Plucking finger', bend: 'Bend',
  'up-bow': 'Up-bow', 'down-bow': 'Down-bow', 'open-string': 'Open string', 'snap-pizzicato': 'Snap pizzicato', vibrato: 'Vibrato', harmonic: 'Harmonic',
};
export const SYMBOL_VALUE_LABELS: Record<string, string> = {
  normal: 'Normal', angled: 'Angled', square: 'Square', 'double-angled': 'Double angled', 'double-square': 'Double square', 'double-dot': 'Double dot', 'half-curve': 'Half curve', curlew: 'Curlew',
  comma: 'Comma', tick: 'Tick', upbow: 'Up-bow', salzedo: 'Salzedo', thick: 'Thick', short: 'Short', curved: 'Curved', single: 'Single',
  'trill-mark': 'Trill', turn: 'Turn', 'delayed-turn': 'Delayed turn', 'inverted-turn': 'Inverted turn', 'delayed-inverted-turn': 'Delayed inverted turn',
  'vertical-turn': 'Vertical turn', 'inverted-vertical-turn': 'Inverted vertical turn', shake: 'Shake', mordent: 'Mordent', 'inverted-mordent': 'Inverted mordent', schleifer: 'Slide ornament',
  regular: 'Single barline', dotted: 'Dotted barline', dashed: 'Dashed barline', heavy: 'Heavy barline', 'light-light': 'Double barline', 'light-heavy': 'Final barline',
  'heavy-light': 'Heavy-light barline', 'heavy-heavy': 'Double heavy barline', none: 'No barline',
  segno: 'Segno', coda: 'Coda', dc: 'D.C.', ds: 'D.S.', fine: 'Fine', 'to-coda': 'To Coda',
};
export function noteMarkLabel(mark: NoteMark): string { return mark.type === 'ornament' ? SYMBOL_VALUE_LABELS[mark.symbol]! : NOTE_MARK_LABELS[mark.type]; }
export function isNotationSymbolKind(kind: string): kind is SymbolInsert['kind'] { return Object.hasOwn(NOTATION_SYMBOL_LABELS, kind); }
