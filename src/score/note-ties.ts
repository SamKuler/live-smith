import type { IndexedScoreNote } from './index.js';
import type { Element } from '@xmldom/xmldom';
import { appendOrderedNoteChild } from './score-xml-structure.js';
import { appendElement, child, childElements } from './xml.js';

export const TIE_EDGES = ['stop', 'start'] as const;
export type TieEdge = typeof TIE_EDGES[number];
export type SoundTiePair = readonly [startNoteId: string, stopNoteId: string];

export function visualTies(note: Element): Element[] {
  return childElements(note, 'notations').flatMap(element => childElements(element, 'tied'));
}

export function structuralTies(note: Element): Element[] {
  const ties = child(note, 'cue') ? visualTies(note) : childElements(note, 'tie');
  return ties.filter(tie => TIE_EDGES.some(edge => tie.getAttribute('type') === edge));
}

export function stripTie(note: Element, type: string) {
  for (const tie of childElements(note,'tie')) if (tie.getAttribute('type') === type) note.removeChild(tie);
  for (const notation of childElements(note,'notations')) {
    for (const tie of childElements(notation,'tied')) if (tie.getAttribute('type') === type) notation.removeChild(tie);
    if (!childElements(notation).length) note.removeChild(notation);
  }
}

export function appendVisualTie(note: Element, edge: TieEdge): Element {
  const tied = appendElement(child(note, 'notations') ?? appendOrderedNoteChild(note, 'notations'), 'tied');
  tied.setAttribute('type', edge);
  return tied;
}

export function appendSoundTie(note: Element, edge: TieEdge): Element | undefined {
  if (child(note, 'cue')) return undefined;
  const start = edge === 'stop' && childElements(note, 'tie').find(tie => tie.getAttribute('type') === 'start');
  const tie = appendOrderedNoteChild(note, 'tie');
  tie.setAttribute('type', edge);
  if (start) note.insertBefore(tie, start);
  return tie;
}

export function isPlainSoundTie(tie: Element): boolean {
  return tie.attributes.length === 1 && tie.hasAttribute('type') && isEmptyScoreMark(tie);
}

/** A cue visual tie can move without a sound mark. Imported playback conditions stay in place. */
export function editableTieSound(note: IndexedScoreNote, edge: string | null): Element | undefined | false {
  const sound = childElements(note.element, 'tie').filter(tie => tie.getAttribute('type') === edge);
  if (!sound.length && (note.alternate || note.view.cue)) return undefined;
  return sound.length === 1 && isPlainSoundTie(sound[0]!) ? sound[0]! : false;
}

export function isEmptyScoreMark(mark: Element): boolean {
  return Array.from(mark.childNodes).every(node => (node.nodeType === 3 || node.nodeType === 4) && !node.nodeValue?.trim());
}
