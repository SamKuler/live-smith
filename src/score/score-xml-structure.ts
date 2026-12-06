import { isNativeInstrumentRouteMarker } from './native-instrument-route.js';
import { hasBeamFlag, isBeamFlag, setBeamFlag } from './beam-flags.js';
import type { Element, Node } from '@xmldom/xmldom';
import { hasUnsupportedNotePlay, NOTE_PLAYBACK_FIELDS, readNotePlayback, writeNotePlayback } from './note-playback.js';
import { captureReferenceTargets, checkRemovedXmlReferences } from './xml-bookmarks.js';
import { ScoreError } from './types.js';
import { appendElement, child, childElements, localReferenceId, XMLNS_NAMESPACE } from './xml.js';

const noteOrder = ['grace', 'cue', 'chord', 'pitch', 'unpitched', 'rest', 'duration', 'tie', 'instrument', 'footnote', 'level', 'voice', 'type', 'dot', 'accidental', 'time-modification', 'stem', 'notehead', 'notehead-text', 'staff', 'beam', 'notations', 'lyric', 'play', 'listen'];
const noteAttackPlaybackAttributes = ['attack', 'dynamics', 'time-only', 'pizzicato'] as const;
const noteReleasePlaybackAttributes = ['release', 'end-dynamics'] as const;

export function clearNotePlaybackAttributes(note: Element): void {
  for (const name of noteAttackPlaybackAttributes) note.removeAttribute(name);
  for (const name of noteReleasePlaybackAttributes) note.removeAttribute(name);
}

/** MusicXML note appearance shared by all pieces of the same written segment. */
export const notePrintAttributes: ReadonlySet<string> = new Set([
  'color', 'font-family', 'font-size', 'font-style', 'font-weight',
  'print-object', 'print-dot', 'print-spacing', 'print-lyric', 'print-leger',
]);

export function appendOrderedNoteChild(note: Element, name: string): Element {
  const before = childElements(note).find(entry => entry.namespaceURI === note.namespaceURI && noteOrder.indexOf(entry.localName!) > noteOrder.indexOf(name));
  const added = appendElement(note, name); if (before) note.insertBefore(added, before); return added;
}
/** Copy rhythmic structure without duplicating annotation IDs or foreign extensions. */
export function cloneStructure(source: Element): Element {
  const copy = source.cloneNode(true) as Element;
  const pending = [copy];
  while (pending.length) {
    const entry = pending.pop()!;
    if (entry !== copy || source.localName !== 'instrument') entry.removeAttribute('id');
    entry.removeAttribute('xml:id');
    for (let index = entry.attributes.length - 1; index >= 0; index--) {
      const attribute = entry.attributes.item(index)!;
      if (attribute.namespaceURI) entry.removeAttributeNode(attribute);
    }
    for (const nested of childElements(entry)) {
      if (nested.namespaceURI !== source.namespaceURI) entry.removeChild(nested);
      else pending.push(nested);
    }
  }
  return copy;
}

export function continuation(source: Element, newId: () => string, printSource = source): Element {
  const note = source.ownerDocument!.createElementNS(source.namespaceURI,source.tagName);
  note.setAttribute('id', newId());
  const passes = printSource.getAttribute('time-only');
  if (passes !== null) note.setAttribute('time-only',passes);
  if (hasBeamFlag(printSource)) setBeamFlag(note,true);
  for (const name of notePrintAttributes) {
    const value = printSource.getAttribute(name);
    if (value !== null) note.setAttribute(name, value);
  }
  for (const name of ['cue', 'pitch', 'unpitched', 'rest', 'instrument', 'voice', 'time-modification', 'staff']) for (const value of childElements(source, name)) note.appendChild(cloneStructure(value));
  const drumHead = child(source, 'unpitched') && child(printSource, 'notehead');
  if (drumHead) note.replaceChild(cloneStructure(drumHead), appendOrderedNoteChild(note,'notehead'));
  for (const container of childElements(source, 'notations')) for (const technical of childElements(container, 'technical')) {
    const positions = childElements(technical).filter(node => ['string', 'fret'].includes(node.localName!));
    if (positions.length) { const target = appendElement(child(note, 'notations') ?? appendElement(note, 'notations'), 'technical'); for (const node of positions) target.appendChild(cloneStructure(node)); }
  }
  if (child(note, 'pitch') || child(note, 'unpitched')) writeNotePlayback(note, readNotePlayback(printSource));
  return note;
}

function mergeAttackPlay(source: Element, destination: Element, mark: Element, prior: Element, ambiguous: () => never): void {
  function plain(note: Element, play: Element) {
    return !hasUnsupportedNotePlay(note) && Array.from(play.childNodes).every(node =>
      node.nodeType === 1 ? Array.from(node.childNodes).every(child => child.nodeType === 3 || child.nodeType === 4) :
        node.nodeType === 3 || node.nodeType === 4);
  }
  const left = readNotePlayback(source), right = readNotePlayback(destination);
  if (NOTE_PLAYBACK_FIELDS.some(field => left[field] !== undefined && right[field] !== undefined && left[field] !== right[field])) ambiguous();
  const sourcePlain = plain(source, mark), destinationPlain = plain(destination, prior);
  if (!sourcePlain && !destinationPlain) ambiguous();
  const keepSource = !sourcePlain;
  const discarded = keepSource ? prior : mark, owner = keepSource ? destination : source;
  const root = owner.ownerDocument!.documentElement!;
  const anchors = captureReferenceTargets(root, owner);
  checkRemovedXmlReferences(root, [discarded], anchors.targets, ambiguous);
  const carried = keepSource ? left : right, other = keepSource ? right : left;
  const patch = Object.fromEntries(NOTE_PLAYBACK_FIELDS
    .filter(field => carried[field] === undefined && other[field] !== undefined)
    .map(field => [field, other[field]]));
  if (keepSource) destination.replaceChild(mark, prior);
  try { writeNotePlayback(destination, patch); }
  catch (error) {
    if (error instanceof ScoreError && error.code === 'unsupported-musicxml') ambiguous();
    throw error;
  }
}
/** Move the authored attack as XML so lyrics, notation IDs and attached engraving survive together. */
export function migrateAttack(source: Element, destination: Element, ambiguous: () => never): void {
  for (const name of noteAttackPlaybackAttributes) {
    if (!source.hasAttribute(name)) continue;
    const value = source.getAttribute(name)!;
    if (destination.hasAttribute(name) && destination.getAttribute(name) !== value) ambiguous();
    destination.setAttribute(name, value);
  }
  for (const mark of childElements(source)) {
    if (mark.namespaceURI !== source.namespaceURI) continue;
    const name = mark.localName!;
    if (name === 'lyric') {
      const verse = mark.getAttribute('number') ?? '1';
      if (childElements(destination, 'lyric').some((el) => (el.getAttribute('number') ?? '1') === verse))
        ambiguous();
    } else if (name === 'notations') {
      // Tie/tuplet repair owns rhythmic boundaries. A continuation keeps its own string and fret.
      const structural = source.ownerDocument!.createElementNS(mark.namespaceURI, mark.tagName);
      for (const member of childElements(mark)) {
        if (member.namespaceURI !== mark.namespaceURI) continue;
        if (member.localName === 'tuplet' || member.localName === 'tied') structural.appendChild(member);
        if (member.localName === 'technical') {
          const positions = childElements(member).filter(
            (el) =>
              el.namespaceURI === member.namespaceURI && (el.localName === 'string' || el.localName === 'fret')
          );
          if (positions.length) {
            const technical = appendElement(structural, 'technical');
            for (const el of positions) technical.appendChild(el);
            if (
              !member.attributes.length &&
              !Array.from(member.childNodes).some((n) => n.nodeType !== 3 || n.nodeValue?.trim())
            )
              mark.removeChild(member);
          }
        }
      }
      if (structural.firstChild) source.insertBefore(structural, mark);
      if (
        !mark.attributes.length &&
        !Array.from(mark.childNodes).some((n) => n.nodeType !== 3 || n.nodeValue?.trim())
      )
        continue;
    } else {
      if (
        !scoreEditorialElement(mark,source) && !['cue', 'accidental', 'stem', 'notehead', 'notehead-text', 'play', 'listen'].includes(
          name
        )
      )
        continue;
      const prior = child(destination, name);
      if (prior) {
        if (name === 'play') {
          mergeAttackPlay(source, destination, mark, prior, ambiguous);
          continue;
        }
        if (
          prior.attributes.length ||
          prior.textContent !== mark.textContent ||
          Array.from(prior.childNodes).some((n) => n.nodeType !== 3)
        )
          ambiguous();
        destination.replaceChild(mark, prior);
        continue;
      }
    }
    destination.replaceChild(mark, appendOrderedNoteChild(destination, name));
  }
}
export function scoreEditorialElement(element: Element, layer: Element) {
  return element.namespaceURI === layer.namespaceURI && ['footnote','level'].includes(element.localName!);
}

/** A sole tuplet endpoint carries the entire layer, including its editorial data and address. */
export function tupletOwnsLayer(mark: Element) {
  const layer = mark.parentElement!;
  return childElements(layer).every(el => el === mark || scoreEditorialElement(el, layer));
}

/** Keep a tuplet in its own MusicXML editorial layer when its carrier changes. */
export function placeCopiedTupletBoundary(mark: Element, destination: Element) {
  const layer = mark.parentNode as Element;
  if (layer.parentNode === destination) return;
  const editorial = (el: Element) => scoreEditorialElement(el, layer);
  const entries = childElements(layer);
  let placed = layer;
  if (!tupletOwnsLayer(mark)) {
    // A shared layer can be split only when its editorial context can be repeated without duplicating addresses.
    const unsafe = Array.from(layer.attributes).some(attr => attr.name !== 'print-object' && attr.namespaceURI !== 'http://www.w3.org/2000/xmlns/') ||
      Array.from(layer.childNodes).some(node => node.nodeType !== 1 && !(node.nodeType === 3 && !node.nodeValue?.trim())) ||
      entries.filter(editorial).some(el => childElements(el).length || Array.from(el.attributes).some(a => a.localName === 'id' || localReferenceId(a)) ||
        Array.from(el.childNodes).some(n => n.nodeType !== 3 && n.nodeType !== 4));
    if (unsafe) throw new ScoreError('unsupported-musicxml', 'The tuplet shares an addressed or annotated editorial layer that cannot be split.');
    placed = layer.cloneNode(false) as Element;
    for (const el of entries.filter(editorial)) placed.appendChild(el.cloneNode(true));
    placed.appendChild(mark);
  }
  destination.replaceChild(placed, appendOrderedNoteChild(destination, 'notations'));
}

export function placeTupletBoundary(mark: Element, destination: Element) {
  const container = child(destination, 'notations') ?? appendOrderedNoteChild(destination, 'notations');
  if (mark.parentNode !== container) container.appendChild(mark);
}

export function migrateRelease(source: Element, destination: Element): void {
  if (source === destination) return;
  for (const key of noteReleasePlaybackAttributes) if (source.hasAttribute(key)) {
    destination.setAttribute(key, source.getAttribute(key)!);
    source.removeAttribute(key);
  }
}

export function migrateEnd(source: Element, destination: Element, placeTuplet = placeTupletBoundary): void {
  if (source === destination) return;
  migrateRelease(source,destination);
  for (const container of childElements(source, 'notations')) for (const group of childElements(container)) {
    if (group.namespaceURI !== source.namespaceURI) continue;
    const nested = group.localName === 'technical' || group.localName === 'ornaments';
    for (const mark of nested ? childElements(group) : [group]) {
      if (mark.namespaceURI !== source.namespaceURI || mark.getAttribute('type') !== 'stop' ||
          !['tuplet','slur','slide','glissando','wavy-line','hammer-on','pull-off'].includes(mark.localName!)) continue;
      if (mark.localName === 'tuplet') { placeTuplet(mark, destination); continue; }
      const notation = child(destination,'notations') ?? appendOrderedNoteChild(destination,'notations');
      const parent = nested ? child(notation,group.localName!) ?? appendElement(notation,group.localName!) : notation;
      parent.appendChild(mark);
    }
  }
}

export function checkDiscardedContent(note: Element): void {
  const pending: Node[] = [note];
  while (pending.length) {
    const node = pending.pop()!;
    if (isNativeInstrumentRouteMarker(node) || isBeamFlag(node) && node.parentNode?.nodeName === 'note') continue;
    if (node.nodeType === 8 || node.nodeType === 7) throw new ScoreError('unsupported-musicxml', 'An ending segment carries a comment or processing instruction that needs an explicit destination.');
    if (node.nodeType === 1) {
      const element = node as Element;
      if (element.namespaceURI !== note.namespaceURI || Array.from({ length: element.attributes.length }, (_, i) => element.attributes.item(i)!).some(attribute => attribute.namespaceURI && attribute.namespaceURI !== XMLNS_NAMESPACE)) throw new ScoreError('unsupported-musicxml', 'An ending segment carries annotations that need an explicit destination before shortening.');
    }
    for (let nested = node.firstChild; nested; nested = nested.nextSibling) pending.push(nested);
  }
}
