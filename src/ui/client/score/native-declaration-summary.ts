import { Decimal } from 'decimal.js';
import type { Element } from '@xmldom/xmldom';
import { uiMessage } from '../../../i18n/ui-message.js';
import { readClefNotation } from '../../../score/clefs.js';
import { readMeterGroups, type IndexedDeclaration } from '../../../score/declaration-index.js';
import { keyAlterationNotation } from '../../../score/key-notation.js';
import { child, childElements, childText, directText } from '../../../score/xml.js';
import { formatScoreMessage, writtenAccidentalLabels, writtenAlterationLabel } from './labels.js';

const label = (source: string, values: Record<string, string> = {}) => formatScoreMessage(uiMessage(source, values));

function meterFraction(time: Element): string {
  if (!readMeterGroups(time)) {
    return childElements(time).filter(field => field.namespaceURI === time.namespaceURI).flatMap(field => {
      if (field.localName === 'beats') return [label('Beats {value}', { value: directText(field).trim() })];
      if (field.localName === 'beat-type') return [label('Beat unit {value}', { value: directText(field).trim() })];
      return [];
    }).join(' · ') || label('Time signature');
  }
  const units = childElements(time, 'beat-type');
  return childElements(time, 'beats').map((field, i) => {
    const numerator = directText(field).trim();
    return (numerator.includes('+') ? `(${numerator})` : numerator) + '/' + directText(units[i]!).trim();
  }).join(' + ');
}

const meterAppearances = new Map([
  ['common', 'Common time'], ['cut', 'Cut time'], ['single-number', 'Single number'],
  ['note', 'Note denominator'], ['dotted-note', 'Dotted note denominator'],
]);

function meterNotation(time: Element): string {
  const fraction = meterFraction(time), symbol = time.getAttribute('symbol')?.trim();
  if (!symbol || symbol === 'normal') return fraction;
  const appearance = meterAppearances.get(symbol);
  return `${appearance ? label(appearance) : symbol} (${fraction})`;
}

function timeSummary(time: Element): string {
  const free = child(time, 'senza-misura');
  if (free) return [label('Free meter'), directText(free).trim()].filter(Boolean).join(' · ');
  const primary = meterNotation(time), interchangeable = child(time, 'interchangeable');
  if (!interchangeable) return primary;
  const second = meterNotation(interchangeable);
  const relation = childText(interchangeable, 'time-relation')?.trim();
  switch (relation) {
    case 'parentheses': return `${primary} (${second})`;
    case 'bracket': return `${primary} [${second}]`;
    case 'equals': return `${primary} = ${second}`;
    case 'slash': return `${primary} / ${second}`;
    case 'hyphen': return `${primary} - ${second}`;
    case 'space': return `${primary} ${second}`;
    default: return [primary, relation, second].filter(Boolean).join(' · ');
  }
}

function clefSummary(clef: Element): string {
  const { sign, line } = readClefNotation(clef)!;
  const additional = clef.getAttribute('additional') === 'yes';
  const current = additional ? sign : (sign ?? '') + (line ?? '');
  const shift = childText(clef, 'clef-octave-change')?.trim();
  const name = current ? label(additional ? 'Additional clef ({clef})' : 'Current clef ({clef})', { clef: current })
    : label(additional ? 'Additional clef' : 'Clef');
  return [name,
    shift && label('Octave shift {value}', { value: shift })].filter(Boolean).join(' · ');
}

function accidentalSummary(accidental: Element): string {
  const glyph = accidental.getAttribute('smufl');
  const symbol = directText(accidental).trim(), name = writtenAccidentalLabels.get(symbol);
  if (glyph && (!symbol || symbol === 'other')) return glyph;
  return [name ? label(name) : symbol, glyph].filter(Boolean).join(' · ');
}

function keySummary(key: Element): string {
  const fields = childElements(key).filter(field => field.namespaceURI === key.namespaceURI);
  const traditional = child(key, 'fifths');
  const parts = [label('Key signature')];
  let ordinal = 0;
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i]!, value = directText(field).trim();
    if (field.localName === 'key-step') {
      ordinal++;
      const alter = fields[i + 1];
      if (alter?.localName !== 'key-alter') { parts.push(value); continue; }
      i++;
      const raw = directText(alter).trim();
      const suffix = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(raw)
        ? writtenAlterationLabel(new Decimal(raw).toFixed()) || '♮' : `(${raw || '?'})`;
      const { accidental, octaves } = keyAlterationNotation(key, alter, ordinal);
      const placements = octaves.filter(node => node.getAttribute('cancel') !== 'yes').map(node => directText(node).trim());
      const pitch = value + suffix, marks = placements.length ? placements.map(octave => pitch + octave).join(', ') : pitch;
      if (accidental) {
        i++;
        const glyph = accidentalSummary(accidental);
        parts.push(glyph ? `${marks} (${glyph})` : marks);
      } else parts.push(marks);
    } else if (field.localName === 'fifths') parts.push(label('Fifths {value}', { value }));
    else if (field.localName === 'mode') parts.push(label('Mode {value}', { value }));
    else if (field.localName === 'cancel') parts.push(label('Cancel fifths {value}', { value }));
    else if (field.localName === 'key-alter') parts.push(label('Alteration {value}', { value }));
    else if (field.localName === 'key-accidental') parts.push(accidentalSummary(field));
    else if (field.localName === 'key-octave' && traditional) {
      const message = field.getAttribute('cancel') === 'yes' ? 'Cancellation accidental {number} at octave {octave}' : 'Key accidental {number} at octave {octave}';
      parts.push(label(message, { number: field.getAttribute('number') ?? '', octave: value }));
    }
  }
  return parts.filter(Boolean).join(' · ');
}

export function nativeDeclarationSummary({ view, element }: IndexedDeclaration): string {
  switch (view.kind) {
    case 'time-signature': return timeSummary(element);
    case 'clef': return clefSummary(element);
    case 'key-signature': return keySummary(element);
  }
}
