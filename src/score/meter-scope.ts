import type { Element } from '@xmldom/xmldom';
import type { IndexedScoreMeasure } from './index.js';
import { measureKey, type MeasureTimeline } from './measure-timeline.js';
import type { ScoreDeclarationPosition } from './declaration-types.js';
import { rational } from './rhythm-time.js';
import { ScoreError, type ScoreMeter } from './types.js';
import { childElements } from './xml.js';

export const METER_BEAT_UNITS = [1, 2, 4, 8, 16, 32, 64, 128];
export const MAX_METER_BEATS = 255;
export const MAX_METER_GROUPS = 128;

export function matchesMeterSymbol(groups: readonly ScoreMeter[], symbol: string | null): boolean {
  if (symbol !== 'common' && symbol !== 'cut') return true;
  const unit = symbol === 'common' ? 4 : 2;
  return groups.length === 1 && groups[0]!.beats === unit && groups[0]!.beatType === unit;
}

// Imported scores can use the first numbered time as the playback meter.
// A local edit separates its printed signature from that original clock.
const marker = 'live-smith-meter';

function hasRole(time: Element, role: 'local' | 'clock') {
  return Array.from(time.childNodes).some(node =>
    node.nodeType === 7 && node.nodeName === marker && node.nodeValue === role);
}

export function isLocalMeter(time: Element): boolean {
  return time.hasAttribute('number') && hasRole(time, 'local');
}

export function isClockMeter(time: Element): boolean {
  return !time.hasAttribute('number') && time.getAttribute('print-object') === 'no' && hasRole(time, 'clock');
}

function setRole(time: Element, role: 'local' | 'clock') {
  for (const node of Array.from(time.childNodes))
    if (node.nodeType === 7 && node.nodeName === marker) time.removeChild(node);
  time.insertBefore(time.ownerDocument!.createProcessingInstruction(marker, role), time.firstChild);
}

export function markLocalMeter(time: Element) {
  setRole(time, 'local');
}

export function markClockMeter(time: Element) {
  time.removeAttribute('number');
  time.setAttribute('print-object', 'no');
  setRole(time, 'clock');
}

/** Include hidden clock anchors which intentionally have no selectable declaration. */
export function measureTimes(measure: IndexedScoreMeasure) {
  return measure.entries.flatMap(({ node, before }) => {
    if (node.nodeType !== 1 || node.localName !== 'attributes' || node.namespaceURI !== measure.element.namespaceURI) return [];
    const primary = primaryTime(node as Element);
    return childElements(node, 'time').map(element => ({element, offset: before, primary: element === primary}));
  }).sort((a, b) => a.offset.compare(b.offset));
}

export function carriesMeterClock(time: Element): boolean {
  return !time.hasAttribute('number') || Number(time.getAttribute('number')) === 1 && !isLocalMeter(time);
}

export function primaryTime(attributes: Element): Element | undefined {
  return childElements(attributes, 'time').findLast(carriesMeterClock);
}

/** A bar end and the following downbeat are one location. Keep explicit zero-time bars distinct. */
export function staffMeterPosition<T extends Omit<ScoreDeclarationPosition, 'staff'>>(clock: MeasureTimeline, position: T): T {
  const measure = clock.measureMap.get(measureKey(position.partId, position.measureIndex));
  const offset = rational(position.offset);
  if (!measure || offset.compare(0) < 0 || offset.compare(measure.span) > 0)
    throw new ScoreError('invalid-edit', 'Choose a declaration position within the measure.');
  if (offset.equals(measure.span) && !offset.equals(0)) {
    const next = clock.measureMap.get(measureKey(position.partId, position.measureIndex + 1));
    if (next && clock.start(measure).add(offset).equals(clock.start(next)))
      return { ...position, measureIndex: next.measureIndex, offset: '0' };
  }
  return { ...position, offset: offset.toFraction() };
}
