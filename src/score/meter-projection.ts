import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import type { MidiEvent } from 'midi-file';
import { indexMusicXml } from './index.js';
import { child, childElements, parseMusicXml } from './xml.js';

export interface MeterChange { at: string; numerator: number; denominator: number }

/** The common MusicXML-to-SMF meter interpretation used by export and projection baselines. */
export function scoreMeterEvent(time: Element): MidiEvent | undefined {
  if (child(time, 'senza-misura')) return undefined;
  const fields = childElements(time), groups: { beats: Fraction; denominator: Fraction }[] = [];
  for (let i = 0; i < fields.length; i++) if (fields[i]!.localName === 'beats') {
    if (fields[i + 1]?.localName !== 'beat-type') throw new Error('Unsupported score meter.');
    groups.push({ beats: (fields[i]!.textContent ?? '').split('+').reduce((sum, value) => sum.add(value), new Fraction(0)), denominator: new Fraction(fields[i + 1]!.textContent!) });
  }
  if (!groups.length) throw new Error('Unsupported score meter.');
  const denominator = groups.reduce((value, group) => value.lcm(group.denominator), new Fraction(1));
  const numerator = groups.reduce((value, group) => value.add(group.beats.mul(denominator).div(group.denominator)), new Fraction(0)).valueOf();
  const bottom = denominator.valueOf();
  if (!Number.isSafeInteger(bottom) || bottom < 1 || bottom > 128 || (bottom & (bottom - 1)) !== 0 || !Number.isSafeInteger(numerator) || numerator < 1 || numerator > 255) throw new Error('Unsupported score meter.');
  return { type: 'timeSignature', deltaTime: 0, numerator, denominator: bottom, metronome: 24, thirtyseconds: 8 };
}

/** Undefined means the score's meter could not be represented by the MIDI map. */
export function projectedMeterMaps(xml: string): Map<string, MeterChange[]> | undefined {
  try {
    const index = indexMusicXml(parseMusicXml(xml)), spans = Array.from({ length: Math.max(...index.view.parts.map(part => part.measures.length)) }, () => new Fraction(0));
    for (const measure of index.measures) if (measure.span.compare(spans[measure.measureIndex]!) > 0) spans[measure.measureIndex] = measure.span;
    const starts: Fraction[] = []; let cursor = new Fraction(0);
    for (const span of spans) { starts.push(cursor); cursor = cursor.add(span); }
    const result = new Map(index.view.parts.map(part => [part.id, [] as MeterChange[]]));
    for (const measure of index.measures) for (const entry of measure.entries) {
      if (entry.node.nodeType !== 1) continue;
      const element = entry.node as Element;
      if (element.namespaceURI !== measure.element.namespaceURI || element.localName !== 'attributes') continue;
      const time = child(element, 'time'); if (!time) continue;
      const event = scoreMeterEvent(time); if (!event || event.type !== 'timeSignature') continue;
      result.get(measure.partId)!.push({ at: starts[measure.measureIndex]!.add(entry.before).toFraction(), numerator: event.numerator, denominator: event.denominator });
    }
    return result;
  } catch { return undefined; }
}
