import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import type { IndexedScoreMeasure } from './index.js';
import { isClockMeter, isIndependentMeter, matchesMeterSymbol, MAX_METER_BEATS, MAX_METER_GROUPS, METER_BEAT_UNITS } from './meter-scope.js';
import { readClefNotation, scoreClefFor, scoreClefOctaveFor } from './clefs.js';
import type { ScoreDeclaration, ScoreDeclarationPosition } from './declaration-types.js';
import type { ScoreMeter } from './types.js';
import { child, childElements, directText } from './xml.js';

function field(element: Element, name: string): string | undefined {
  const value = child(element, name);
  return value && directText(value).trim();
}

function whole(value: string | undefined): number | undefined {
  if (value === undefined || !/^[+-]?\d+$/u.test(value)) return undefined;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : undefined;
}

export function readMeterGroups(element: Element): ScoreMeter[] | null {
  const fields = childElements(element).filter(node => node.namespaceURI === element.namespaceURI && ['beats','beat-type'].includes(node.localName!));
  const groups: ScoreMeter[] = [];
  for (let i = 0; i < fields.length; i += 2) {
    const beats = fields[i]!, unit = fields[i + 1];
    if (beats.localName !== 'beats' || unit?.localName !== 'beat-type') return null;
    const beatType = whole(directText(unit).trim());
    if (!beatType || beatType < 1) return null;
    for (const count of directText(beats).split('+')) {
      const value = whole(count.trim());
      if (!value || value < 1) return null;
      groups.push({ beats: value, beatType });
    }
  }
  return groups.length ? groups : null;
}

function declaration(element: Element, position: ScoreDeclarationPosition, ordinal: number, measure: IndexedScoreMeasure): ScoreDeclaration {
  const id = element.getAttribute('id');
  const base = { ...position, id: id ?? '#' + JSON.stringify([position.partId,position.measureIndex,ordinal]), ...(id ? {} : { generated: true as const }) };
  switch (element.localName) {
    case 'clef': {
      const notation = readClefNotation(element), clef = scoreClefFor(notation), octaveChange = scoreClefOctaveFor(notation);
      const value = clef && octaveChange !== undefined && element.getAttribute('additional') !== 'yes' ? { clef, octaveChange } : null;
      return { ...base, kind: 'clef', value, ...(element.getAttribute('additional') === 'yes' ? { additional: true } : {}) };
    }
    case 'key': {
      const fifths = whole(field(element, 'fifths')), mode = field(element, 'mode') ?? null;
      const traditional = !child(element,'key-step') && !child(element,'key-alter') && !child(element,'key-accidental');
      if (traditional && fifths !== undefined && Math.abs(fifths) <= 7 && (mode === null || mode === 'major' || mode === 'minor'))
        return { ...base, kind: 'key-signature', value: { fifths, mode } };
      return { ...base, kind: 'key-signature', value: null };
    }
    default: {
      const groups = child(element,'senza-misura') || child(element,'interchangeable') ? null : readMeterGroups(element);
      const symbol=element.getAttribute('symbol');
      if (position.staff !== null && groups && (
        groups.length > MAX_METER_GROUPS || groups.some(g => g.beats > MAX_METER_BEATS || !METER_BEAT_UNITS.includes(g.beatType)) ||
        !matchesMeterSymbol(groups, symbol) || symbol && !['normal', 'common', 'cut'].includes(symbol)
      )) return { ...base, kind: 'time-signature', value: null };
      const pickup=groups && position.staff===null && measure.measureIndex===0 && position.offset==='0' && measure.element.getAttribute('implicit')==='yes' &&
        measure.span.compare(groups.reduce((sum,g)=>sum.add(new Fraction(g.beats*4,g.beatType)),new Fraction(0)))<0;
      return { ...base, kind: 'time-signature', value: groups && { groups,
        ...(isIndependentMeter(element) && { independentBarlines: true as const }),
        ...(symbol==='common'||symbol==='cut'||symbol==='normal'?{symbol}:{}),...(pickup?{pickup:measure.span.toFraction()}:{}) } };
    }
  }
}

export function matchesDeclarationPosition(d: ScoreDeclaration, kind: ScoreDeclaration['kind'], position: ScoreDeclarationPosition): boolean {
  return d.kind === kind && !(d.kind === 'clef' && d.additional) && d.partId === position.partId && d.staff === position.staff &&
    d.measureIndex === position.measureIndex && d.offset === position.offset;
}

export interface IndexedDeclaration { element: Element; view: ScoreDeclaration }
export function indexDeclarations(measures: readonly IndexedScoreMeasure[]): IndexedDeclaration[] {
  const result: IndexedDeclaration[] = [];
  for (const measure of measures) {
    let ordinal = 0;
    const attributes = measure.entries.filter(entry => entry.node.nodeType === 1 && entry.node.localName === 'attributes' && entry.node.namespaceURI === measure.element.namespaceURI);
    for (const entry of attributes.sort((a,b) => a.before.compare(b.before))) {
      for (const element of childElements(entry.node)) {
        if (element.namespaceURI !== measure.element.namespaceURI || !['clef','key','time'].includes(element.localName!)) continue;
        if (element.localName === 'time' && isClockMeter(element)) continue;
        const scope = element.getAttribute('number'), staff = scope !== null ? Number(scope) : element.localName === 'clef' ? 1 : null;
        result.push({ element, view: declaration(element, { partId: measure.partId, measureIndex: measure.measureIndex, offset: entry.before.toFraction(), staff },ordinal++,measure) });
      }
    }
  }
  return result;
}

/** Authored document order breaks ties between declarations at the same score position. */
export function effectiveScoreDeclaration<K extends ScoreDeclaration['kind']>(
  declarations: readonly ScoreDeclaration[],
  kind: K,
  position: ScoreDeclarationPosition,
): Extract<ScoreDeclaration, { kind: K }> | undefined {
  const offset = new Fraction(position.offset);
  return declarations.findLast((d): d is Extract<ScoreDeclaration, { kind: K }> =>
    d.kind === kind && d.partId === position.partId && (d.staff === null || d.staff === position.staff) &&
    !(d.kind === 'clef' && d.additional) &&
    (d.measureIndex < position.measureIndex || d.measureIndex === position.measureIndex && offset.compare(d.offset) >= 0));
}
