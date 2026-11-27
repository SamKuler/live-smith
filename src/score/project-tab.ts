import type { Element } from '@xmldom/xmldom';
import type { IndexedScoreNote } from './index.js';
import { fretForPitch, tabInputSoundingPitch } from './note-input-pitch.js';
import type { SustainPitchContext } from './layout-pitch-interval.js';
import { notationChildren } from './notations.js';
import { appendOrderedNoteChild } from './score-xml-structure.js';
import { child, childElements, replaceText, xmlAddressOwners } from './xml.js';
import { projectXmlReferences, rewriteReferences } from './measure-declarations.js';

/** Convert an explicit visible position back onto the same string at the native attack. */
export function fragmentAttackFret(context: SustainPitchContext, string: number, fret: number): number | undefined {
  if (context.fragment.tuning?.[string - 1] === undefined) return;
  return fretForPitch(context.attack.tuning?.[string - 1], tabInputSoundingPitch(context.fragment, string, fret));
}

/** These are the authored leaves that can reappear on a cropped TAB reference. */
export function fingeringFields(source: Element) {
  const technical = notationChildren(source, 'technical');
  return [...childElements(source, 'notehead'), ...technical.flatMap(container => [...childElements(container, 'string'), ...childElements(container, 'fret')])];
}

/** Restore the source's notehead and TAB leaves on this reference copy, including links between their subtrees. */
function copyReferenceFingering(note: Element, source: Element) {
  const copies: Element[] = [];
  function replace(original: Element, target: Element) {
    const copy = note.ownerDocument!.importNode(original, true);
    target.parentNode!.replaceChild(copy, target);
    copies.push(copy, ...Array.from(copy.getElementsByTagName('*')));
    return copy;
  }
  const originalHead = child(source, 'notehead');
  let head = child(note, 'notehead') ?? appendOrderedNoteChild(note, 'notehead');
  if (originalHead) head = replace(originalHead, head);
  else head.textContent = 'normal';
  head.setAttribute('parentheses', 'yes');
  const original = fingeringFields(source), visible = notationChildren(note, 'technical');
  for (const name of ['string', 'fret']) {
    const targets = visible.flatMap(technical => childElements(technical, name));
    const fields = original.filter(field => field.localName === name);
    for (const [i, target] of targets.entries()) replace(fields[i]!, target);
  }
  return copies;
}

/** Return the copied source fields when the visible string cannot express the original sound. */
export function projectFragmentTab(element: Element, source: IndexedScoreNote, context: SustainPitchContext): Element[] | undefined {
  const { tab, midiPitch } = source.view;
  if (!tab || midiPitch === undefined) return;
  const fret = fretForPitch(context.fragment.tuning?.[tab.string - 1], midiPitch);
  if (fret === undefined) return copyReferenceFingering(element, source.element);
  if (fret !== tab.fret) for (const technical of notationChildren(element, 'technical')) {
    for (const field of childElements(technical, 'fret')) replaceText(field, String(fret));
  }
}

export interface FingeringCopy {
  localNote: string;
  display: string;
  fields: Element[];
}

/** Resolve one written visit after all its copied heads and retained reader elements are known. */
export function bindFingeringCopies(copies: readonly FingeringCopy[], readers: readonly Element[],
  retained: (id: string) => string | undefined, allocate: (display: string, id: string) => string) {
  const representatives = new Map<string, string>();
  const planned = copies.map(copy => {
    const addresses = new Map<string, string>();
    for (const id of xmlAddressOwners(copy.fields).keys()) {
      const address = allocate(copy.display, id);
      addresses.set(id, address);
      if (!representatives.has(id)) representatives.set(id, address);
    }
    return {copy, addresses};
  });
  const address = (id: string) => retained(id) ?? representatives.get(id) ?? id;
  for (const {copy, addresses} of planned) {
    const own = (id: string) => addresses.get(id) ?? (id === copy.localNote ? copy.display : address(id));
    for (const field of copy.fields) {
      projectXmlReferences(field, own);
      const id = field.getAttribute('id');
      if (id) field.setAttribute('id', own(id));
    }
  }
  if (representatives.size) for (const reader of readers)
    rewriteReferences(reader, id => representatives.has(id) ? address(id) : id, true);
}
