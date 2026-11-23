import type { Element } from '@xmldom/xmldom';
import type { IndexedScoreNote } from './index.js';
import type { DirectionPosition } from './annotation-types.js';
import {
  BREATH_SHAPES,
  CAESURA_SHAPES,
  FERMATA_SHAPES,
  ORNAMENT_SYMBOLS,
  TECHNICAL_SYMBOLS,
  type NoteMark,
  type BarPosition,
  type SymbolInsert,
} from './symbol-types.js';
import { child, childElements, directText } from './xml.js';

function member<T extends string>(values: readonly T[], text: string): text is T {
  return values.includes(text as T);
}
export function readNoteMark(element: Element): NoteMark | null | undefined {
  const name = element.localName!,
    text = directText(element).trim();
  switch (name) {
    case 'fermata':
      return member(FERMATA_SHAPES, text || 'normal')
        ? { type: name, shape: (text || 'normal') as (typeof FERMATA_SHAPES)[number] }
        : null;
    case 'breath-mark':
      return member(BREATH_SHAPES, text || 'comma')
        ? { type: name, shape: (text || 'comma') as (typeof BREATH_SHAPES)[number] }
        : null;
    case 'caesura':
      return member(CAESURA_SHAPES, text || 'normal')
        ? { type: name, shape: (text || 'normal') as (typeof CAESURA_SHAPES)[number] }
        : null;
    case 'tremolo': {
      if (!['single', null].includes(element.getAttribute('type'))) return null;
      return /^[0-8]$/u.test(text) ? { type: name, strokes: Number(text) } : null;
    }
    case 'pluck':
    case 'fingering':
      return text ? { type: name, text: directText(element) } : null;
    case 'harmonic': {
      const children = childElements(element).filter(e => e.namespaceURI === element.namespaceURI);
      const kinds = children.filter(e => e.localName === 'natural' || e.localName === 'artificial');
      const pitches = children.filter(e => ['base-pitch','touching-pitch','sounding-pitch'].includes(e.localName!));
      const harmonic = kinds[0]?.localName, pitch = pitches[0]?.localName;
      if (kinds.length !== 1 || pitches.length > 1 || harmonic !== 'natural' && harmonic !== 'artificial') return null;
      return {type:'harmonic', harmonic, ...(pitch === 'base-pitch' || pitch === 'touching-pitch' || pitch === 'sounding-pitch' ? {pitch} : {})};
    }
    case 'bend': {
      const alter = child(element, 'bend-alter');
      return alter && directText(alter).trim() && Number.isFinite(Number(directText(alter)))
        ? { type: name, semitones: Number(directText(alter)) }
        : null;
    }
    case 'other-technical':
      return text === 'vibrato' ? { type: 'vibrato' } : undefined;
    default:
      if (member(ORNAMENT_SYMBOLS, name)) return { type: 'ornament', symbol: name };
      if (member(TECHNICAL_SYMBOLS, name) && name !== 'vibrato') return { type: name };
      return undefined;
  }
}
export function ornamentAccidentals(element: Element): Element[] {
  const marks: Element[] = [];
  if (element.parentNode?.localName !== 'ornaments') return marks;
  for (let node = element.nextSibling; node; node = node.nextSibling) {
    if (node.nodeType !== 1 || node.namespaceURI !== element.namespaceURI) continue;
    if (node.localName !== 'accidental-mark') break;
    marks.push(node as Element);
  }
  return marks;
}
export function gracePrincipal(note: IndexedScoreNote, notes: Map<string, IndexedScoreNote>): IndexedScoreNote | undefined {
  for (let sibling = note.element.nextSibling; sibling; sibling = sibling.nextSibling) {
    if (sibling.nodeType !== 1 || sibling.namespaceURI !== note.element.namespaceURI) continue;
    if (sibling.localName === 'backup' || sibling.localName === 'forward') return;
    if (sibling.localName !== 'note') continue;
    const next = notes.get((sibling as Element).getAttribute('id')!)!;
    if (next.view.grace) continue;
    if (
      !next.view.chord &&
      next.view.at === note.view.at &&
      next.view.voice === note.view.voice &&
      next.view.staff === note.view.staff
    )
      return next;
    return;
  }
}
export function barPosition(element: Element, position: DirectionPosition): BarPosition {
  return {
    partId: position.partId,
    measureIndex: position.measureIndex,
    location: (element.parentNode as Element).getAttribute('location') === 'left' ? 'left' : 'right',
  };
}
type Navigation = Extract<SymbolInsert, { kind: 'navigation' }>;
export const navigation = {
  segno: ['segno', 'segno', ''],
  coda: ['coda', 'coda', ''],
  dc: ['dacapo', 'words', 'D.C.'],
  ds: ['dalsegno', 'words', 'D.S.'],
  fine: ['fine', 'words', 'Fine'],
  'to-coda': ['tocoda', 'words', 'To Coda'],
} as const;
const projectedInstruction = 'live-smith-written-navigation';
export function navigationMarker(leaf: Element) {
  let node = leaf.previousSibling;
  while (node?.nodeType === 3 && !node.nodeValue?.trim()) node = node.previousSibling;
  return node?.nodeType === 7 && node.nodeName === projectedInstruction ? node : undefined;
}
/** A written occurrence retains selectable source navigation after its playback itinerary has already unfolded. */
export function writeProjectedNavigation(leaf: Element, value: Pick<Navigation, 'symbol' | 'target'>): void {
  const data = JSON.stringify([value.symbol, value.target]).replaceAll('?', '\\u003f');
  const marker = navigationMarker(leaf);
  if (marker) marker.parentNode!.removeChild(marker);
  leaf.parentNode!.insertBefore(leaf.ownerDocument!.createProcessingInstruction(projectedInstruction, data), leaf);
}
export function readNavigation(leaf: Element, direction: Element) {
  const sound = child(direction, 'sound'),
    marker = navigationMarker(leaf);
  let written: unknown;
  if (marker?.nodeValue) {
    try {
      written = JSON.parse(marker.nodeValue);
    } catch {
      /* Unrecognized metadata stays on the original XML element. */
    }
  }
  for (const key of Object.keys(navigation) as Navigation['symbol'][]) {
    const [attr, tag, text] = navigation[key];
    if (tag !== leaf.localName || (text && directText(leaf) !== text)) continue;
    if (sound?.hasAttribute(attr)) return { symbol: key, target: sound.getAttribute(attr)! };
    if (Array.isArray(written) && written[0] === key && typeof written[1] === 'string')
      return { symbol: key, target: written[1] };
  }
}
