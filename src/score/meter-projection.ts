import { readMeterGroups } from './declaration-index.js';
import Fraction from 'fraction.js';
import { primaryTime } from './measure-declarations.js';
import type { Element } from '@xmldom/xmldom';
import type { MidiEvent } from 'midi-file';
import { indexMusicXml } from './index.js';
import { measureTimeline } from './measure-timeline.js';
import type { ScoreMeter } from './types.js';
import { child, parseMusicXml } from './xml.js';

export interface MeterChange { at: string; numerator: number; denominator: number }

/** Preserve the written denominator when possible, reducing an oversized SMF numerator exactly. */
export function midiMeter(groups: readonly ScoreMeter[]): { numerator:number; denominator:number } | undefined {
  const unit=groups.reduce((bottom,group)=>bottom.lcm(group.beatType),new Fraction(1));
  const count=groups.reduce((top,group)=>top.add(unit.div(group.beatType).mul(group.beats)),new Fraction(0));
  let numerator=count.n, denominator=unit.n;
  while ((numerator>255n || denominator>128n) && numerator%2n===0n && denominator%2n===0n) {
    numerator/=2n;
    denominator/=2n;
  }
  if(numerator>255n || denominator>128n || (denominator & (denominator-1n))!==0n)return undefined;
  return {numerator:Number(numerator),denominator:Number(denominator)};
}

/** The common MusicXML-to-SMF meter interpretation used by export and projection baselines. */
export function scoreMeterEvent(time: Element): MidiEvent | undefined {
  if (child(time, 'senza-misura')) return undefined;
  const groups=readMeterGroups(time), meter=groups && midiMeter(groups);
  if(!meter)throw new Error('Unsupported score meter.');
  return { type: 'timeSignature', deltaTime: 0, ...meter, metronome: 24, thirtyseconds: 8 };
}

/** Undefined means the score's meter could not be represented by the MIDI map. */
export function projectedMeterMaps(xml: string): Map<string, MeterChange[]> | undefined {
  try {
    const index = indexMusicXml(parseMusicXml(xml)), timeline = measureTimeline(index);
    const result = new Map(index.view.parts.map(part => [part.id, [] as MeterChange[]]));
    for (const measure of index.measures) for (const entry of measure.entries) {
      if (entry.node.nodeType !== 1) continue;
      const element = entry.node as Element;
      if (element.namespaceURI !== measure.element.namespaceURI || element.localName !== 'attributes') continue;
      const time = primaryTime(element); if (!time) continue;
      const event = scoreMeterEvent(time); if (!event || event.type !== 'timeSignature') continue;
      result.get(measure.partId)!.push({ at: timeline.start(measure).add(entry.before).toFraction(), numerator: event.numerator, denominator: event.denominator });
    }
    return result;
  } catch { return undefined; }
}
