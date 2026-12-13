import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import { beamLevel } from './rhythm-beams.js';
import { hasBeamFlag, setBeamFlag } from './beam-flags.js';
import type { IndexedScoreNote } from './index.js';
import { ScoreError } from './types.js';
import { appendElement, child, childElements, childText } from './xml.js';
import { rescaleTimedElement } from './rhythm-xml.js';
import { referenceMarkerPrefix } from './xml-bookmarks.js';

function durationText(value: Fraction): string {
  let denominator = value.d, places = 0;
  for (const factor of [2n, 5n]) {
    let count = 0;
    while (denominator % factor === 0n) { denominator /= factor; count++; }
    places = Math.max(places, count);
  }
  if (denominator !== 1n) throw new ScoreError('unsupported-musicxml', 'This divisions change requires a rhythm edit before changing the chord.');
  return value.toString(places);
}

/** Beam and tuplet boundaries belong to the rhythmic event carried by its leading note. */
export function transferRhythmMarks(source: Element, successor: Element, sourceDisposition: 'retained' | 'deleted'): void {
  if (hasBeamFlag(source)) { setBeamFlag(successor,true); setBeamFlag(source,false); }
  for (const beam of childElements(source, 'beam')) {
    for (const existing of childElements(successor, 'beam')) {
      if (beamLevel(existing) === beamLevel(beam)) successor.removeChild(existing);
    }
    const before = childElements(successor).find(entry => entry.namespaceURI === successor.namespaceURI && ['notations', 'lyric', 'play', 'listen'].includes(entry.localName!));
    successor.insertBefore(beam, before ?? null);
  }
  const containers = childElements(source, 'notations').filter(container => child(container, 'tuplet'));
  for (const container of containers) {
    const others = childElements(container).filter(entry =>
      entry.namespaceURI !== container.namespaceURI || !['footnote', 'level', 'tuplet'].includes(entry.localName!));
    let layer = container;
    if (sourceDisposition === 'retained' && others.length) {
      // The original editorial layer and its note-owned marks stay on the surviving attack.
      layer = container.ownerDocument!.createElementNS(container.namespaceURI, container.tagName);
      if (container.hasAttribute('print-object')) layer.setAttribute('print-object', container.getAttribute('print-object')!);
      for (const tuplet of childElements(container, 'tuplet')) layer.appendChild(tuplet);
    } else if (sourceDisposition === 'deleted') {
      for (const entry of others) container.removeChild(entry);
    }
    const before = childElements(successor).find(entry => entry.namespaceURI === successor.namespaceURI && ['lyric', 'play', 'listen'].includes(entry.localName!));
    successor.insertBefore(layer, before ?? null);
  }
}

/** Remove one member of a chord that has at least one surviving pitch or rest. */
export function removeChordMember(source: IndexedScoreNote, group: readonly Element[], notes: Iterable<IndexedScoreNote>, onPromote?: (note:IndexedScoreNote)=>void): void {
  const note = source.element, indexed = [...notes];
  if (group[0] === note) {
    const remaining = group.slice(1).map(member => indexed.find(entry => entry.element === member)!);
    const promoted = remaining.reduce((longest, entry) => new Fraction(entry.view.duration).compare(longest.view.duration) > 0 ? entry : longest);
    onPromote?.(promoted);
    const successor = promoted.element, chord = child(successor, 'chord')!;
    const boundary = group[group.length - 1]!.nextSibling;
    if (successor !== group[1]) {
      const destination = remaining[0]!;
      const duration = child(successor, 'duration');
      if (duration) duration.textContent = durationText(new Fraction(promoted.view.duration).mul(destination.divisions));
      note.parentNode!.insertBefore(successor, group[1]!);
    }
    // Columns between two heads belong to the next attack, even after promotion.
    if (!source.view.grace) {
      let units = new Fraction(source.divisions);
      const later: Element[] = [];
      for (let node = note.nextSibling; node && node !== successor; node = node.nextSibling) {
        if (node.nodeType !== 1 || node.namespaceURI !== note.namespaceURI) continue;
        if (node.localName === 'attributes') {
          const value = childText(node, 'divisions');
          if (value) units = new Fraction(value.trim());
        }
        if (node.localName !== 'figured-bass') continue;
        const column = node as Element;
        rescaleTimedElement(column, units, new Fraction(remaining[0]!.divisions));
        later.push(...referenceMarkerPrefix(column, note.namespaceURI), column);
      }
      const next = successor.nextSibling;
      for (const column of later) note.parentNode!.insertBefore(column, next);
    }
    successor.removeChild(chord);
    transferRhythmMarks(note, successor, 'deleted');
    if (!source.view.grace) {
      const active = indexed.find(entry => entry.element === group[group.length - 1])!;
      const offset = new Fraction(source.view.duration).sub(promoted.view.duration).mul(active.divisions);
      if (offset.compare(0) > 0) {
        const movement = appendElement(note.parentNode as Element, 'forward');
        appendElement(movement, 'duration', durationText(offset));
        if (child(note, 'voice')) appendElement(movement, 'voice', source.view.voice);
        if (child(note, 'staff')) appendElement(movement, 'staff', String(source.view.staff));
        note.parentNode!.insertBefore(movement, boundary);
      }
    }
  }
  note.parentNode!.removeChild(note);
}
