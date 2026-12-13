import { readTempo } from './annotation-index.js';
import { DYNAMIC_SYMBOLS } from './annotation-types.js';
import { directionOrder } from './annotation-xml.js';
import { hasBeamFlag, setBeamFlag } from './beam-flags.js';
import { ScoreError } from './types.js';
import type { Element } from '@xmldom/xmldom';
import { appendElement, childElements, childText, directText, orderedChild } from './xml.js';

/** Display-only MusicXML child vocabulary. Container text, external addresses and playback data stay with the source. */
const children: Record<string, string> = {
  'score-partwise': 'defaults part-list part',
  defaults: 'concert-score',
  'part-list': 'score-part',
  'score-part': 'part-name score-instrument',
  'score-instrument': 'instrument-name',
  part: 'measure',
  measure: 'attributes forward backup direction figured-bass note barline',
  'figured-bass': 'figure duration',
  figure: 'prefix figure-number suffix extend',
  attributes: 'divisions key time staves part-symbol clef staff-details transpose for-part',
  key: 'cancel fifths mode key-step key-alter key-accidental key-octave',
  time: 'beats beat-type interchangeable senza-misura',
  interchangeable: 'time-relation beats beat-type',
  clef: 'sign line clef-octave-change',
  'part-clef': 'sign line clef-octave-change',
  'staff-details': 'staff-type staff-lines line-detail staff-tuning capo staff-size',
  'staff-tuning': 'tuning-step tuning-alter tuning-octave',
  transpose: 'diatonic chromatic octave-change double',
  'for-part': 'part-clef part-transpose',
  'part-transpose': 'diatonic chromatic octave-change double',
  note: 'grace cue chord pitch unpitched rest duration tie instrument voice type dot accidental time-modification stem notehead notehead-text staff beam notations lyric',
  pitch: 'step alter octave',
  unpitched: 'display-step display-octave',
  rest: 'display-step display-octave',
  'time-modification': 'actual-notes normal-notes normal-type normal-dot',
  'notehead-text': 'display-text accidental-text',
  notations:
    'tied slur tuplet glissando slide ornaments technical articulations dynamics fermata arpeggiate non-arpeggiate accidental-mark',
  tuplet: 'tuplet-actual tuplet-normal',
  'tuplet-actual': 'tuplet-number tuplet-type tuplet-dot',
  'tuplet-normal': 'tuplet-number tuplet-type tuplet-dot',
  ornaments:
    'trill-mark turn delayed-turn inverted-turn delayed-inverted-turn vertical-turn inverted-vertical-turn shake wavy-line mordent inverted-mordent schleifer tremolo haydn accidental-mark',
  technical:
    'up-bow down-bow harmonic open-string thumb-position fingering pluck double-tongue triple-tongue stopped snap-pizzicato fret string hammer-on pull-off bend tap heel toe fingernails hole arrow handbell brass-bend flip smear open half-muted harmon-mute golpe',
  harmonic: 'natural artificial base-pitch touching-pitch sounding-pitch',
  bend: 'bend-alter pre-bend release with-bar',
  hole: 'hole-type hole-closed hole-shape',
  arrow: 'arrow-direction arrow-style arrowhead circular-arrow',
  'harmon-mute': 'harmon-closed',
  articulations:
    'accent strong-accent staccato tenuto detached-legato staccatissimo spiccato scoop plop doit falloff breath-mark caesura stress unstress soft-accent',
  dynamics: [...DYNAMIC_SYMBOLS, 'other-dynamics'].join(' '),
  lyric: 'syllabic text elision extend end-line end-paragraph',
  barline: 'wavy-line',
  forward: 'duration',
  backup: 'duration'
};
const fields = new Map(Object.entries(children).map(([name, fields]) => [name, new Set(fields.split(' '))]));
const attributes = new Set(
  (
    'number line location type placement orientation direction bracket show-number show-type line-shape line-type spread niente ' +
    'symbol separator parentheses bracketed cautionary editorial cancel-location additional after-barline clef-octave-change ' +
    'staff-type show-frets print-object print-spacing staff-size measure size filled fan slash use-symbols show-fingering ' +
    'default-y relative-y bezier-offset bezier-offset2 bezier-x bezier-x2 bezier-y bezier-y2 line-end end-length start-note trill-step two-note-turn accelerate beats second-beat last-beat ' +
    'substitution alternate hand unbroken halign valign justify font-style font-weight smufl sign implicit non-controlling'
  ).split(' ')
);
const owners = new Map(
  Object.entries({
    above: 'double',
    'print-lyric': 'note',
    'print-dot': 'note',
    'print-leger': 'note',
    id: 'note part score-part score-instrument instrument tuplet figured-bass',
    number:
      'measure key key-octave time clef staff-details transpose for-part beam tied slur tuplet glissando slide wavy-line tremolo arpeggiate non-arpeggiate hammer-on pull-off lyric',
    line: 'staff-tuning line-detail',
    location: 'barline cancel',
    type: 'tie tied slur tuplet glissando slide wavy-line tremolo fermata non-arpeggiate hammer-on pull-off extend strong-accent',
    'show-frets': 'staff-details',
    'line-type': 'line-detail slur tied glissando slide hammer-on pull-off',
    implicit: 'measure',
    'non-controlling': 'measure',
    additional: 'clef part-clef',
    'after-barline': 'clef part-clef',
    measure: 'rest',
    slash: 'grace',
    fan: 'beam',
    filled: 'notehead',
    'show-number': 'tuplet',
    'show-type': 'tuplet'
  }).map(([attribute, elements]) => [attribute, new Set(elements.split(' '))])
);
const textFields = new Set(
  (
    'part-name instrument-name divisions cancel fifths mode key-step key-alter key-accidental key-octave beats beat-type time-relation senza-misura ' +
    'staves part-symbol sign line clef-octave-change staff-type staff-lines tuning-step tuning-alter tuning-octave capo staff-size diatonic chromatic octave-change ' +
    'step alter octave display-step display-octave duration voice type accidental actual-notes normal-notes normal-type stem notehead display-text accidental-text staff beam ' +
    'prefix figure-number suffix tuplet-number tuplet-type glissando slide tremolo accidental-mark fingering pluck fret string hammer-on pull-off bend-alter with-bar tap hole-type hole-closed hole-shape ' +
    'arrow-direction arrow-style circular-arrow handbell harmon-closed breath-mark caesura fermata syllabic text elision other-dynamics'
  ).split(' ')
);

const yesNo = /^(?:yes|no)$/u;
const tenths = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/u;
const horizontal = /^(?:left|center|right)$/u;
const position = {
  'default-x': tenths, 'default-y': tenths, 'relative-x': tenths, 'relative-y': tenths,
  color: /^#[\da-f]{6}(?:[\da-f]{2})?$/iu,
};
const font = {
  'font-style': /^(?:normal|italic)$/u,
  'font-weight': /^(?:normal|bold)$/u,
  'font-size': /^(?:(?:xx?-)?(?:small|large)|medium|\d+(?:\.\d*)?|\.\d+)$/u,
  'font-family': /^[\p{L}\p{M}\p{N} ,_-]+$/u,
};
const style = { ...position, ...font, halign: horizontal, valign: /^(?:top|middle|bottom|baseline)$/u, justify: horizontal };
const textStyle = {
  ...style,
  enclosure: /^(?:none|rectangle|square|oval|circle|bracket|inverted-bracket|triangle|diamond|pentagon|hexagon|heptagon|octagon|nonagon|decagon)$/u,
  underline: /^[0-3]$/u, overline: /^[0-3]$/u, 'line-through': /^[0-3]$/u, dir: /^(?:ltr|rtl|lro|rlo)$/u,
};
const directionStyle = { placement: /^(?:above|below)$/u, system: /^(?:none|only-top|also-top)$/u, directive: yesNo };
const markStyles = new Map<string, Record<string, RegExp>>([
  ['words', textStyle], ['rehearsal', textStyle],
  ['dynamics', { ...style, placement: directionStyle.placement }],
  ['metronome', { ...style, parentheses: yesNo }],
  ['wedge', { ...position, type: /^(?:crescendo|diminuendo|stop|continue)$/u, number: /^\d+$/u,
    'line-type': /^(?:solid|dashed|dotted|wavy)$/u, spread: tenths, niente: yesNo }],
]);

function copyStyle(source: Element, copy: Element, rules: Record<string, RegExp>) {
  for (const [name, pattern] of Object.entries(rules)) {
    const value = source.getAttribute(name);
    if (value && pattern.test(value) && (pattern !== tenths || Number.isFinite(Number(value)))) copy.setAttribute(name, value);
  }
}

/** Retain only the printed contents and scope. The caller owns timing and playback. */
export function copyPassageDirection(parent: Element, source: Element, keep?: (mark: Element) => boolean): Element {
  const direction = appendElement(parent, 'direction');
  if (source.namespaceURI || source.getAttribute('print-object') === 'no') return direction;
  copyStyle(source, direction, directionStyle);
  for (const type of childElements(source, 'direction-type')) {
    if (type.getAttribute('print-object') === 'no') continue;
    const group = appendElement(direction, 'direction-type');
    for (const mark of childElements(type)) {
      const name = mark.localName!, styles = markStyles.get(name);
      if (mark.namespaceURI || !styles || mark.getAttribute('print-object') === 'no' || (keep && !keep(mark))) continue;
      const copy = appendElement(group, name);
      copyStyle(mark, copy, styles);
      if (name === 'words' || name === 'rehearsal') copy.textContent = directText(mark);
      else if (name === 'metronome') {
        const tempo = readTempo(mark);
        if (!tempo) { group.removeChild(copy); continue; }
        appendElement(copy, 'beat-unit', tempo.beat.value);
        for (let i = 0; i < tempo.beat.dots; i++) appendElement(copy, 'beat-unit-dot');
        const rate = appendElement(copy, 'per-minute', tempo.perMinute);
        copyStyle(childElements(mark, 'per-minute')[0]!, rate, font);
      } else if (name === 'dynamics') {
        for (const symbol of childElements(mark)) {
          if (symbol.namespaceURI || symbol.getAttribute('print-object') === 'no' || !fields.get('dynamics')!.has(symbol.localName!)) continue;
          if (symbol.localName === 'other-dynamics') copyStyle(symbol, appendElement(copy, 'other-dynamics', directText(symbol)), font);
          else appendElement(copy, symbol.localName!);
        }
        if (!copy.firstChild) group.removeChild(copy);
      } else if (!copy.hasAttribute('type')) group.removeChild(copy);
    }
    if (!group.firstChild) direction.removeChild(group);
  }
  for (const name of ['voice', 'staff']) {
    const scope = childText(source, name);
    if (scope !== undefined) appendElement(direction, name, scope);
  }
  return direction;
}

/** The display places all marks at the bar origin. OSMD reads wedge stops relative to the previous onset. */
export function copyDisplayDirection(parent: Element, source: Element, units = childText(source, 'offset')) {
  const direction = copyPassageDirection(parent, source);
  if (units && /^[1-9]\d*$/u.test(units)) orderedChild(direction, 'offset', directionOrder).textContent = units;
  return direction;
}

export function copyPassageField(
  parent: Element,
  source: Element,
  completeNote = false,
  retainedTuplets?: ReadonlySet<Element>
): Element | undefined {
  const name = source.localName!;
  if (source.namespaceURI || (name === 'tuplet' && retainedTuplets && !retainedTuplets.has(source))) return;
  if (!fields.get(parent.localName!)?.has(name)) {
    if (completeNote && !['play', 'listen', 'footnote', 'level', 'link', 'bookmark'].includes(name))
      throw new ScoreError('unsupported-musicxml', 'This passage contains an unsupported notation field.');
    return;
  }
  if (name === 'direction') return copyDisplayDirection(parent, source);
  const copy = appendElement(parent, name);
  for (const attr of Array.from(source.attributes))
    if (!attr.namespaceURI && (owners.get(attr.name)?.has(name) ?? attributes.has(attr.name)))
      copy.setAttribute(attr.name, attr.value);
  if (textFields.has(name)) copy.textContent = directText(source);
  for (const node of childElements(source)) copyPassageField(copy, node, completeNote, retainedTuplets);
  if (name === 'note' && hasBeamFlag(source)) setBeamFlag(copy, true);
  return copy;
}
