import { sameDirectionPosition } from './annotation-time.js';
import type { Document, Element } from '@xmldom/xmldom';
import type { IndexedAnnotation } from './annotation-index.js';
import {
  createDirection,
  disposable,
  failAnnotation,
  identify,
  moveTimedElement,
  removeAnnotationElement,
  setPlacement,
} from './annotation-xml.js';
import { indexMusicXml } from './index.js';
import type { BarPosition, SymbolInsert, SymbolChange } from './symbol-types.js';
import { appendElement, child, childElements, replaceText } from './xml.js';

const order = ['bar-style', 'footnote', 'level', 'wavy-line', 'segno', 'coda', 'fermata', 'ending', 'repeat'];
export function placeBarChild(document: Document, element: Element, position: BarPosition): void {
  const measure = indexMusicXml(document).measures.find(
    (m) => m.partId === position.partId && m.measureIndex === position.measureIndex
  );
  if (!measure) failAnnotation('Choose an existing measure boundary.');
  const bars = childElements(measure.element, 'barline').filter(
    (bar) => (bar.getAttribute('location') ?? 'right') === position.location
  );
  if (bars.length > 1) failAnnotation('Choose a measure boundary with one barline.');
  const bar = bars[0] ?? appendElement(measure.element, 'barline');
  if (!bars.length) {
    bar.setAttribute('location', position.location);
    if (position.location === 'left') measure.element.insertBefore(bar, measure.element.firstChild);
  }
  if (childElements(bar, element.localName!).some((other) => other !== element))
    failAnnotation('This measure boundary already contains this symbol.');
  if (element.parentNode === bar) return;
  const previous = element.parentNode as Element | null;
  const before = childElements(bar).find(
    (el) => el.namespaceURI === bar.namespaceURI && order.indexOf(el.localName!) > order.indexOf(element.localName!)
  );
  bar.insertBefore(element, before ?? null);
  if (previous) cleanBar(previous);
}
function cleanBar(bar: Element): void {
  if (
    bar.localName === 'barline' &&
    Array.from(bar.attributes).every((attr) => attr.name === 'location') &&
    !childElements(bar).length &&
    Array.from(bar.childNodes).every((n) => n.nodeType === 3 && !n.nodeValue?.trim())
  )
    bar.parentNode?.removeChild(bar);
}
export function removeBarChild(element: Element): void {
  const bar = element.parentNode as Element;
  bar.removeChild(element);
  cleanBar(bar);
}
type BarSymbol = Extract<SymbolInsert, { kind: 'barline' | 'repeat' }>;
function writeBar(element: Element, value: BarSymbol): void {
  if (value.kind === 'barline') {
    replaceText(element, value.style);
    return;
  }
  if ((value.direction === 'forward') !== (value.position.location === 'left'))
    failAnnotation('Place forward repeats at the left barline and backward repeats at the right barline.');
  if (value.direction === 'forward' && value.times !== 2) failAnnotation('Set the playback count on the backward repeat.');
  element.setAttribute('direction', value.direction);
  if (value.direction === 'backward') element.setAttribute('times', String(value.times));
  else element.removeAttribute('times');
}
export function insertBar(document: Document, value: BarSymbol): string {
  const el = identify(document.createElement(value.kind === 'barline' ? 'bar-style' : 'repeat'));
  writeBar(el, value);
  placeBarChild(document, el, value.position);
  return el.getAttribute('id')!;
}
export function updateBar(
  document: Document,
  entry: IndexedAnnotation,
  change: Extract<SymbolChange, { kind: 'barline' | 'repeat' }>
): void {
  const view = entry.view;
  if (change.kind === 'repeat' && view.kind === 'repeat') {
    const position = change.position ?? view.barPosition;
    writeBar(entry.element, {
      kind: 'repeat',
      position,
      direction: change.direction ?? (view.direction as 'forward' | 'backward'),
      times: change.times ?? view.times,
    });
  } else if (change.kind === 'barline' && change.style) replaceText(entry.element, change.style);
  if (change.position) placeBarChild(document, entry.element, change.position);
}

import { navigation, navigationMarker, writeProjectedNavigation } from './symbol-read.js';
type Navigation = Extract<SymbolInsert, { kind: 'navigation' }>;
function writeNavigation(
  direction: Element,
  leaf: Element,
  value: Pick<Navigation, 'symbol' | 'target'>,
  writtenOnly = false
): Element {
  const [attr, tag, text] = navigation[value.symbol];
  const target = value.target.trim();
  if (
    (value.symbol === 'dc' && target !== 'yes') ||
    (value.symbol === 'fine' && target !== 'yes' && !/^[+]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)$/u.test(target))
  )
    failAnnotation('Choose yes for Da Capo or a valid Fine duration.');
  if (!target) failAnnotation('Choose a named navigation target.');
  if (leaf.localName !== tag) {
    if (Array.from(leaf.attributes).some((a) => a.name !== 'id') || childElements(leaf).length)
      failAnnotation('Retain the type of this formatted navigation symbol.');
    const replacement = appendElement(leaf.parentNode as Element, tag);
    replacement.setAttribute('id', leaf.getAttribute('id')!);
    leaf.parentNode!.replaceChild(replacement, leaf);
    leaf = replacement;
  }
  if (text) replaceText(leaf, text);
  if (writtenOnly) writeProjectedNavigation(leaf, { symbol: value.symbol, target });
  else (child(direction, 'sound') ?? appendElement(direction, 'sound')).setAttribute(attr, target);
  return leaf;
}
export function insertNavigation(document: Document, value: Navigation): string {
  const direction = createDirection(document, value.position, value.placement);
  child(direction, 'offset')!.setAttribute('sound', 'yes');
  const leaf = identify(appendElement(child(direction, 'direction-type')!, navigation[value.symbol][1]));
  return writeNavigation(direction, leaf, value).getAttribute('id')!;
}
export function removeNavigation(entry: IndexedAnnotation): void {
  if (entry.view.kind !== 'navigation') return;
  const marker = navigationMarker(entry.element);
  if (marker) marker.parentNode!.removeChild(marker);
  const sound = child(entry.direction!, 'sound');
  sound?.removeAttribute(navigation[entry.view.symbol][0]);
  if (sound && disposable(sound)) entry.direction!.removeChild(sound);
  removeAnnotationElement(entry.element);
}
export function updateNavigation(
  document: Document,
  entry: IndexedAnnotation,
  change: Extract<SymbolChange, { kind: 'navigation' }>
): void {
  const view = entry.view;
  if (view.kind !== 'navigation') failAnnotation();
  const direction = entry.direction!,
    sound = child(direction, 'sound');
  const writtenOnly = !!navigationMarker(entry.element) && !sound?.hasAttribute(navigation[view.symbol][0]);
  if (change.position && !sameDirectionPosition(view.position,change.position)) {
    if (
      childElements(direction, 'direction-type').flatMap((type) => childElements(type)).length !== 1 ||
      (sound &&
        (Array.from(sound.attributes).some((attr) => attr.name !== navigation[view.symbol][0]) ||
          childElements(sound).length)) ||
      child(direction, 'listening')
    )
      failAnnotation('This navigation mark shares timed playback data and retains its position.');
    if (sound) direction.removeChild(sound);
    moveTimedElement(document, direction, change.position);
    if (sound) direction.appendChild(sound);
    if (!writtenOnly) child(direction, 'offset')!.setAttribute('sound', 'yes');
  }
  if (change.placement) setPlacement(direction, change.placement);
  if ((!change.symbol || change.symbol===view.symbol) && (change.target===undefined || change.target===view.target)) return;
  if (change.symbol && change.symbol !== view.symbol && sound?.hasAttribute(navigation[change.symbol][0]))
    failAnnotation('This direction already has the requested playback instruction.');
  sound?.removeAttribute(navigation[view.symbol][0]);
  writeNavigation(
    direction,
    entry.element,
    { symbol: change.symbol ?? view.symbol, target: change.target ?? view.target },
    writtenOnly
  );
}
