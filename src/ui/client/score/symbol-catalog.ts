import { DYNAMIC_SYMBOLS } from '../../../score/annotation-types.js';
import { SCORE_CLEFS, SCORE_CLEF_NOTATION } from '../../../score/clefs.js';
import { BAR_STYLES, FERMATA_SHAPES, NAVIGATION_SYMBOLS, ORNAMENT_SYMBOLS, TECHNICAL_SYMBOLS, type NoteMark } from '../../../score/symbol-types.js';
import { SCORE_ARTICULATIONS } from '../../../score/types.js';
import { clefLabel } from './clef-labels.js';
import { NOTATION_SYMBOL_LABELS, noteMarkLabel, SYMBOL_VALUE_LABELS } from './notation-symbol-labels.js';
import type { ScoreSymbolCategory as Category, ScoreSymbolChoice } from './symbol-palette.js';
import type { ScoreSymbolCategory, ScoreSymbolPreset } from './symbol-properties.js';
import type { ScoreSymbolFocus } from './symbol-preview.js';
import { symbolNote, symbolScore } from './symbol-score.js';

export interface ScoreSymbolCatalogChoice extends ScoreSymbolChoice {
  kind: ScoreSymbolCategory;
  preset?: ScoreSymbolPreset;
  xml: string;
  focus?: ScoreSymbolFocus;
}
export const SCORE_SYMBOL_CATEGORIES: readonly Category[] = [
  { id: 'clefs', label: 'Clefs' }, { id: 'keys', label: 'Key signatures' }, { id: 'meters', label: 'Time signatures' },
  { id: 'tempo', label: 'Tempo' }, { id: 'dynamics', label: 'Dynamics' }, { id: 'articulation', label: 'Articulations' },
  { id: 'ornaments', label: 'Ornaments' }, { id: 'lines', label: 'Lines' }, { id: 'guitar', label: 'Guitar' },
  { id: 'text', label: 'Text' }, { id: 'navigation', label: 'Repeats and navigation' },
];
const quarter = { value: 'quarter', dots: 0 } as const;
const direction = (content: string) => `<direction><direction-type>${content}</direction-type></direction>`;
const previewMark = (mark: NoteMark) => {
  let content: string;
  if (mark.type === 'fermata') content = `<fermata>${mark.shape}</fermata>`;
  else if (mark.type === 'breath-mark' || mark.type === 'caesura') content = `<articulations><${mark.type}>${mark.shape}</${mark.type}></articulations>`;
  else if (mark.type === 'ornament') content = `<ornaments><${mark.symbol}/></ornaments>`;
  else if (mark.type === 'tremolo') content = `<ornaments><tremolo>${mark.strokes}</tremolo></ornaments>`;
  else if (mark.type === 'fingering' || mark.type === 'pluck') content = `<technical><${mark.type}>${mark.text}</${mark.type}></technical>`;
  else if (mark.type === 'bend') content = `<technical><bend><bend-alter>${mark.semitones}</bend-alter></bend></technical>`;
  else if (mark.type === 'harmonic') content = `<technical><harmonic><${mark.harmonic}/>${mark.pitch ? `<${mark.pitch}/>` : ''}</harmonic></technical>`;
  else content = `<technical>${mark.type === 'vibrato' ? '<other-technical>vibrato</other-technical>' : `<${mark.type}/>`}</technical>`;
  return symbolScore(symbolNote(quarter, undefined, `<notations>${content}</notations>`));
};
const choices: ScoreSymbolCatalogChoice[] = [];
function choice(value: ScoreSymbolCatalogChoice) { choices.push(value); }
function mark(category: string, id: string, mark: NoteMark, label = noteMarkLabel(mark)) {
  choice({ id, category, label, kind: 'note-mark', preset: { kind: 'note-mark', mark }, xml: previewMark(mark) });
}
for (const clef of SCORE_CLEFS) {
  const notation = SCORE_CLEF_NOTATION[clef];
  choice({ id: `clef-${clef}`, category: 'clefs', label: clefLabel(clef), keywords: [`${notation.sign}${notation.line}`], kind: 'clef', preset: { kind: 'clef', clef, octaveChange: 0 },
    xml: symbolScore(symbolNote(), `<clef><sign>${notation.sign}</sign><line>${notation.line}</line></clef>`), focus: '.vf-clef' });
}
for (const [id, label, clef, octaveChange] of [['treble-up', 'Treble clef, octave up', 'treble', 1], ['treble-down', 'Treble clef, octave down', 'treble', -1], ['bass-up', 'Bass clef, octave up', 'bass', 1], ['bass-down', 'Bass clef, octave down', 'bass', -1]] as const) {
  const notation = SCORE_CLEF_NOTATION[clef];
  choice({ id: `clef-${id}`, category: 'clefs', label, kind: 'clef', preset: { kind: 'clef', clef, octaveChange }, xml: symbolScore(symbolNote(), `<clef><sign>${notation.sign}</sign><line>${notation.line}</line><clef-octave-change>${octaveChange}</clef-octave-change></clef>`), focus: '.vf-clef' });
}
const keys = ['C♭', 'G♭', 'D♭', 'A♭', 'E♭', 'B♭', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F♯', 'C♯'];
for (const [index, name] of keys.entries()) {
  const fifths = index - 7;
  choice({ id: `key-${fifths}`, category: 'keys', label: name, keywords: [String(fifths)], kind: 'key-signature', preset: { kind: 'key-signature', fifths, mode: 'major' },
    xml: symbolScore(symbolNote(), `<key><fifths>${fifths}</fifths></key><clef><sign>G</sign><line>2</line></clef>`) });
}
for (const [beats, beatType] of [[2, 2], [2, 4], [3, 4], [4, 4], [5, 4], [6, 8], [7, 8], [9, 8], [12, 8]]) {
  choice({ id: `meter-${beats}-${beatType}`, category: 'meters', label: `${beats}/${beatType}`, kind: 'time-signature', preset: { kind: 'time-signature', groups: [{ beats: beats!, beatType: beatType! }], symbol: 'normal' },
    xml: symbolScore(symbolNote(), `<time><beats>${beats}</beats><beat-type>${beatType}</beat-type></time>`), focus: '.vf-timesignature' });
}
for (const symbol of ['common', 'cut'] as const) {
  const count = symbol === 'common' ? 4 : 2;
  choice({ id: `meter-${symbol}`, category: 'meters', label: symbol === 'common' ? 'Common time' : 'Cut time', kind: 'time-signature', preset: { kind: 'time-signature', groups: [{ beats: count, beatType: count }], symbol },
    xml: symbolScore(symbolNote(), `<time symbol="${symbol}"><beats>${count}</beats><beat-type>${count}</beat-type></time>`), focus: '.vf-timesignature' });
}
choice({ id: 'tempo-metronome', category: 'tempo', label: 'Metronome mark', kind: 'tempo', preset: { kind: 'tempo', beat: quarter, perMinute: '120' }, xml: symbolScore(direction('<metronome><beat-unit>quarter</beat-unit><per-minute>120</per-minute></metronome>') + symbolNote()) });
for (const [ramp, text, label] of [['accelerando', 'accel.', 'Accelerando'], ['ritardando', 'rit.', 'Ritardando']] as const) choice({ id: `tempo-${ramp}`, category: 'tempo', label, kind: 'project-tempo', preset: { kind: 'project-tempo', ramp }, xml: symbolScore(direction(`<words>${text}</words><dashes type="start"/>`) + symbolNote() + symbolNote() + direction('<dashes type="stop"/>')) });
for (const text of ['Largo', 'Adagio', 'Andante', 'Moderato', 'Allegro', 'Presto']) choice({ id: `tempo-${text}`, category: 'tempo', label: text, kind: 'words', preset: { kind: 'words', text }, xml: symbolScore(direction(`<words>${text}</words>`) + symbolNote()) });
for (const symbol of DYNAMIC_SYMBOLS) choice({ id: `dynamic-${symbol}`, category: 'dynamics', label: symbol, kind: 'dynamics', preset: { kind: 'dynamics', marks: [{ symbol }] }, xml: symbolScore(direction(`<dynamics><${symbol}/></dynamics>`) + symbolNote()) });
for (const shape of ['crescendo', 'diminuendo'] as const) choice({ id: `wedge-${shape}`, category: 'dynamics', label: shape === 'crescendo' ? 'Crescendo' : 'Diminuendo', kind: 'wedge', preset: { kind: 'wedge', shape }, xml: symbolScore(direction(`<wedge type="${shape}"/>`) + symbolNote() + symbolNote() + direction('<wedge type="stop"/>')) });
for (const articulation of SCORE_ARTICULATIONS) choice({ id: `articulation-${articulation}`, category: 'articulation', label: articulation, kind: 'articulation', preset: { kind: 'articulation', articulation }, xml: symbolScore(symbolNote(quarter, undefined, `<notations><articulations><${articulation}/></articulations></notations>`)) });
for (const shape of FERMATA_SHAPES) mark('articulation', `fermata-${shape}`, { type: 'fermata', shape }, shape === 'normal' ? 'Fermata' : `Fermata (${shape})`);
mark('articulation', 'breath', { type: 'breath-mark', shape: 'comma' }); mark('articulation', 'caesura', { type: 'caesura', shape: 'normal' });
for (const symbol of ORNAMENT_SYMBOLS) mark('ornaments', `ornament-${symbol}`, { type: 'ornament', symbol });
for (const strokes of [1, 2, 3]) mark('ornaments', `tremolo-${strokes}`, { type: 'tremolo', strokes }, `Tremolo (${strokes})`);
for (const style of ['acciaccatura', 'appoggiatura'] as const) choice({ id: `grace-${style}`, category: 'ornaments', label: style === 'acciaccatura' ? 'Acciaccatura' : 'Appoggiatura', kind: 'grace', preset: { kind: 'grace', style }, xml: symbolScore(`<note><grace${style === 'acciaccatura' ? ' slash="yes"' : ''}/><pitch><step>A</step><octave>4</octave></pitch><type>eighth</type></note>` + symbolNote()) });
for (const kind of ['slur', 'tie', 'slide', 'hammer-on', 'pull-off', 'paired-tremolo'] as const) {
  const name = kind === 'paired-tremolo' ? 'tremolo' : kind === 'tie' ? 'tied' : kind;
  const wrap = (type: string) => kind === 'slide' || kind === 'slur' || kind === 'tie' ? `<${name} type="${type}"/>`
    : kind === 'paired-tremolo' ? `<ornaments><tremolo type="${type}">3</tremolo></ornaments>` : `<technical><${name} type="${type}">${kind === 'hammer-on' ? 'H' : 'P'}</${name}></technical>`;
  const notes = symbolNote(quarter, undefined, `<notations>${wrap('start')}</notations>`) + symbolNote(quarter, undefined, `<notations>${wrap('stop')}</notations>`);
  choice({ id: `span-${kind}`, category: kind === 'slide' || kind === 'hammer-on' || kind === 'pull-off' ? 'guitar' : kind === 'paired-tremolo' ? 'ornaments' : 'lines', label: kind === 'slur' ? 'Slur' : NOTATION_SYMBOL_LABELS[kind], kind, xml: symbolScore(notes) });
}
for (const [shift, label] of [['down', '8va'], ['up', '8vb']] as const) choice({ id: `octave-${shift}`, category: 'lines', label, kind: 'octave-shift', preset: { kind: 'octave-shift', shift, size: 8 }, xml: symbolScore(direction(`<octave-shift type="${shift}" size="8"/>`) + symbolNote() + symbolNote() + direction('<octave-shift type="stop" size="8"/>')) });
choice({ id: 'pedal', category: 'lines', label: 'Sustain pedal', kind: 'pedal', xml: symbolScore(direction('<pedal type="start" line="yes"/>') + symbolNote() + symbolNote() + direction('<pedal type="stop" line="yes"/>')) });
mark('guitar', 'fingering', { type: 'fingering', text: '1' }); mark('guitar', 'pluck', { type: 'pluck', text: 'p' }); mark('guitar', 'bend', { type: 'bend', semitones: 2 });
for (const type of TECHNICAL_SYMBOLS) mark('guitar', `technical-${type}`, { type });
mark('guitar', 'harmonic-natural', { type: 'harmonic', harmonic: 'natural' }, 'Natural harmonic');
mark('guitar', 'harmonic-artificial', { type: 'harmonic', harmonic: 'artificial' }, 'Artificial harmonic');
for (const [kind, label, text] of [['words', 'Text', 'dolce'], ['rehearsal', 'Rehearsal mark', 'A']] as const) choice({ id: kind, category: 'text', label, kind, preset: { kind, text: kind === 'words' ? '' : text }, xml: symbolScore(direction(`<${kind}>${text}</${kind}>`) + symbolNote()) });
choice({ id: 'lyrics', category: 'text', label: 'Lyrics', kind: 'lyric', xml: symbolScore(symbolNote(quarter, undefined, '<lyric><text>la</text></lyric>')) });
choice({ id: 'harmony', category: 'text', label: 'Chord symbol', kind: 'harmony', xml: symbolScore('<harmony><root><root-step>C</root-step></root><kind>major-seventh</kind></harmony>' + symbolNote()) });
choice({ id: 'figured-bass', category: 'text', label: 'Figured bass', keywords: ['continuo', 'thoroughbass', '通奏低音'], kind: 'figured-bass',
  xml: symbolScore('<figured-bass><figure><figure-number>6</figure-number></figure><figure><figure-number>4</figure-number></figure></figured-bass>' + symbolNote()),
  focus: { annotation: '.score-figured-bass' } });
for (const style of BAR_STYLES) choice({ id: `bar-${style}`, category: 'navigation', label: SYMBOL_VALUE_LABELS[style] ?? style, kind: 'barline', preset: { kind: 'barline', style }, xml: symbolScore(symbolNote() + `<barline><bar-style>${style}</bar-style></barline>`) });
for (const direction of ['forward', 'backward'] as const) choice({ id: `repeat-${direction}`, category: 'navigation', label: direction === 'forward' ? 'Repeat start' : 'Repeat end', kind: 'repeat', preset: { kind: 'repeat', direction }, xml: symbolScore(`<barline location="${direction === 'forward' ? 'left' : 'right'}"><repeat direction="${direction}"/></barline>` + symbolNote()) });
choice({ id: 'ending', category: 'navigation', label: 'Repeat ending', kind: 'ending', xml: symbolScore('<barline location="left"><ending type="start" number="1"/></barline>' + symbolNote() + '<barline location="right"><ending type="stop" number="1"/></barline>') });
for (const symbol of NAVIGATION_SYMBOLS) choice({ id: `navigation-${symbol}`, category: 'navigation', label: SYMBOL_VALUE_LABELS[symbol]!, kind: 'navigation', preset: { kind: 'navigation', symbol }, xml: symbolScore(direction(symbol === 'segno' || symbol === 'coda' ? `<${symbol}/>` : `<words>${SYMBOL_VALUE_LABELS[symbol]}</words>`) + symbolNote()) });

export const SCORE_SYMBOL_CHOICES: readonly ScoreSymbolCatalogChoice[] = choices;
