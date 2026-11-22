import type { DirectionPosition } from './annotation-types.js';
import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import { child } from './xml.js';
export function notationPosition(element: Element, base: Fraction, divisions: Fraction): Fraction {
  const offset = child(element, 'offset');
  return offset ? base.add(new Fraction(offset.textContent ?? '0').div(divisions)) : base;
}
/** A child sound/listening offset owns its time; direction offsets affect playback only with sound=yes. */
export function performancePosition(element: Element, base: Fraction, divisions: Fraction, direction?: Element): Fraction {
  const own = child(element, 'offset');
  if (own && element !== direction)
    return base.add(new Fraction(own.textContent ?? '0').div(divisions));
  const offset = direction ? child(direction, 'offset') : own;
  return offset?.getAttribute('sound') === 'yes' ? base.add(new Fraction(offset.textContent ?? '0').div(divisions)) : base;
}

export function sameDirectionPosition(a:DirectionPosition,b:DirectionPosition):boolean {
  return a.partId===b.partId && a.measureIndex===b.measureIndex && new Fraction(a.offset).equals(b.offset) && a.staff===b.staff && a.voice===b.voice;
}
