import { mapViewPitch, transferInterval } from './layout-pitch-interval.js';
import { assertRemovableGraceRelations, prepareTransformXml } from './event-transform-xml.js';
import { deleteSpan } from './annotation-spans.js';
import type { AnnotationEndpoint, SpanAnnotation } from './annotation-types.js';
import Fraction from 'fraction.js';
import { writeNotationPitch } from './pitch-notation.js';
import { decimalText } from './rhythm-time.js';
import { ornamentAccidentals } from './symbol-read.js';
import type { Document, Element } from '@xmldom/xmldom';
import { appendOrderedNoteChild, setPitch } from './operations.js';
import { contextAt, indexMusicXml, pitchToMidi, type IndexedScoreNote } from './index.js';
import { appendElement, child, childElements, ensureElement, replaceText } from './xml.js';
import { numberText, failAnnotation, identify, removeAnnotationElement } from './annotation-xml.js';
import { type NoteMark, type SymbolChange, type SymbolInsert } from './symbol-types.js';
import type { IndexedAnnotation } from './annotation-index.js';

export function symbolNote(document: Document, id: string): IndexedScoreNote {
  return indexMusicXml(document).notes.get(id) ?? failAnnotation('Choose an existing score note.');
}
export function notationContainer(note: Element, nested?: string): Element {
  const notations = child(note, 'notations') ?? appendOrderedNoteChild(note, 'notations');
  return nested ? ensureElement(notations, nested) : notations;
}
function markTag(mark: NoteMark): string {
  return mark.type === 'ornament' ? mark.symbol : mark.type === 'vibrato' ? 'other-technical' : mark.type;
}
function markContainer(note: Element, mark: NoteMark): Element {
  const nested =
    mark.type === 'fermata'
      ? undefined
      : mark.type === 'breath-mark' || mark.type === 'caesura'
        ? 'articulations'
        : mark.type === 'ornament' || mark.type === 'tremolo'
          ? 'ornaments'
          : 'technical';
  return notationContainer(note, nested);
}
function writeMark(element: Element, mark: NoteMark): void {
  if ('shape' in mark) replaceText(element, mark.shape);
  if ('text' in mark) replaceText(element, mark.text);
  if (mark.type === 'harmonic') {
    const change = (names: string[], value?: string) => {
      const old = childElements(element).find(e => e.namespaceURI === element.namespaceURI && names.includes(e.localName!));
      if (old?.localName === value) return;
      if (old && !value && (old.attributes.length || old.hasChildNodes())) failAnnotation('This harmonic pitch role carries additional notation.');
      if (value) {
        const next = appendElement(element,value);
        if (old) {
          for (const a of Array.from(old.attributes)) next.setAttributeNS(a.namespaceURI,a.name,a.value);
          while(old.firstChild) next.appendChild(old.firstChild);
          element.insertBefore(next,old);
        }
      }
      if (old) element.removeChild(old);
    };
    change(['natural','artificial'],mark.harmonic);
    change(['base-pitch','touching-pitch','sounding-pitch'],mark.pitch);
  }
  if (mark.type === 'bend')
    replaceText(child(element, 'bend-alter') ?? appendElement(element, 'bend-alter'), numberText(mark.semitones));
  if (mark.type === 'vibrato') replaceText(element, 'vibrato');
  if (mark.type === 'tremolo') replaceText(element, String(mark.strokes));
}
export function insertMark(document: Document, value: Extract<SymbolInsert, { kind: 'note-mark' }>): string {
  const element = identify(
    appendElement(markContainer(symbolNote(document, value.noteId).element, value.mark), markTag(value.mark))
  );
  writeMark(element, value.mark);
  return element.getAttribute('id')!;
}
export function updateMark(
  document: Document,
  entry: IndexedAnnotation,
  change: Extract<SymbolChange, { kind: 'note-mark' }>
): void {
  const current = entry.view;
  if (current.kind !== 'note-mark' || !current.mark) failAnnotation('Choose an editable note mark.');
  const mark = change.mark ?? current.mark,
    old = entry.element;
  const accidentals = ornamentAccidentals(old);
  const target = change.noteId ? symbolNote(document, change.noteId) : entry.note!;
  if (markTag(mark) !== old.localName) {
    if (accidentals.length && mark.type !== 'ornament' && mark.type !== 'tremolo')
      failAnnotation('Keep ornament accidentals with an ornament.');
    const editableChildren = current.mark.type==='harmonic' ? ['natural','artificial','base-pitch','touching-pitch','sounding-pitch'] : current.mark.type==='bend' ? ['bend-alter'] : [];
    if (
      Array.from(old.attributes).some((attr) => attr.name !== 'id') ||
      childElements(old).some(el => el.namespaceURI!==old.namespaceURI || !editableChildren.includes(el.localName!) || el.attributes.length || childElements(el).length)
    )
      failAnnotation('This imported mark has properties that require retaining its symbol type.');
    const replacement = appendElement(markContainer(target.element, mark), markTag(mark));
    replacement.setAttribute('id', current.id);
    writeMark(replacement, mark);
    for (const accidental of accidentals) replacement.parentNode!.appendChild(accidental);
    removeAnnotationElement(old);
  } else {
    if (target !== entry.note && target.view.id !== entry.note!.view.id) {
      const parent = markContainer(target.element, mark);
      removeAnnotationElement(old);
      parent.appendChild(old);
      for (const accidental of accidentals) parent.appendChild(accidental);
    }
    if (change.mark) writeMark(old, mark);
  }
}

function anchor(document: Document, id: string): IndexedScoreNote {
  const note = symbolNote(document, id);
  if (note.view.grace || note.view.chord || note.view.kind === 'rest')
    failAnnotation('Choose the main note or chord leader for this grace note.');
  return note;
}
function anchorGrace(note: Element, principal: IndexedScoreNote): void {
  replaceText(child(note, 'voice') ?? appendOrderedNoteChild(note, 'voice'), principal.view.voice);
  replaceText(child(note, 'staff') ?? appendOrderedNoteChild(note, 'staff'), String(principal.view.staff));
  principal.element.parentNode!.insertBefore(note, principal.element);
}
export function insertGrace(document: Document, value: Extract<SymbolInsert, { kind: 'grace' }>): string {
  const principal = anchor(document, value.noteId),
    note = identify(document.createElement('note'));
  const grace = identify(appendElement(note, 'grace'));
  grace.setAttribute('slash', value.style === 'acciaccatura' ? 'yes' : 'no');
  appendOrderedNoteChild(note,'pitch');
  pitchToMidi(value.pitch);
  writeNotationPitch(child(note,'pitch')!,value.pitch);
  appendOrderedNoteChild(note, 'type').textContent = 'eighth';
  for (const instrument of childElements(principal.element, 'instrument')) {
    const copy = appendOrderedNoteChild(note, 'instrument');
    copy.setAttribute('id', instrument.getAttribute('id')!);
  }
  anchorGrace(note, principal);
  return grace.getAttribute('id')!;
}
function graceRelations(document: Document, entry: IndexedAnnotation) {
  const index = indexMusicXml(document),
    note = index.notes.get(entry.note!.view.id)!;
  const endpoints = index.annotations.endpoints.filter((e) => e.note === note).map((e) => e.view as AnnotationEndpoint);
  if (endpoints.some((e) => !e.spanId || e.spanKind === 'tie'))
    failAnnotation('Resolve the grace note’s marking endpoints before moving or removing it.');
  return {
    index,
    note,
    spans: [...new Set(endpoints.map((e) => e.spanId!))].map(
      (id) => index.annotations.annotations.find((a) => a.view.id === id)!.view as SpanAnnotation
    ),
  };
}
export function removeGrace(document: Document, entry: IndexedAnnotation): void {
  if (entry.view.kind !== 'grace' || !entry.view.editableFields.length)
    failAnnotation('This grace group requires editing its original notation.');
  const { index, note, spans } = graceRelations(document, entry);
  assertRemovableGraceRelations(index, note);
  for (const span of spans) deleteSpan(document, span);
  note.element.parentNode!.removeChild(note.element);
}
export function updateGrace(
  document: Document,
  entry: IndexedAnnotation,
  change: Extract<SymbolChange, { kind: 'grace' }>
): void {
  if (entry.view.kind !== 'grace' || !entry.view.editableFields.length)
    failAnnotation('This grace group requires editing its original notation.');
  const note = entry.note!.element;
  if (change.noteId) {
    const principal = anchor(document, change.noteId);
    const { index, note: source } = graceRelations(document, entry);
    const relations = prepareTransformXml(document, index, new Set([source.view.id]), 'move');
    if (principal.view.partId !== entry.note!.view.partId && child(note, 'instrument'))
      failAnnotation('A grace note with an explicit instrument retains its part.');
    const make = entry.element.getAttribute('make-time');
    if (make && entry.note!.divisions !== principal.divisions)
      entry.element.setAttribute(
        'make-time',
        decimalText(new Fraction(make).mul(principal.divisions).div(entry.note!.divisions))
      );
    if (!change.pitch && source.view.pitch) {
      const context=(n:IndexedScoreNote)=>{
        const bar=index.measures.find(m=>m.partId===n.view.partId && m.measureIndex===n.view.measureIndex)!;
        return contextAt(bar,new Fraction(n.view.at).sub(bar.start),n.view.staff);
      };
      setPitch(note,mapViewPitch(source.view.pitch,transferInterval(context(source),context(principal))));
    }
    anchorGrace(note, principal);
    relations.finish();
  }
  if (change.pitch) setPitch(note,change.pitch);
  if (change.style) entry.element.setAttribute('slash', change.style === 'acciaccatura' ? 'yes' : 'no');
}

export function removeMark(element: Element): void {
  for (const accidental of ornamentAccidentals(element)) element.parentNode!.removeChild(accidental);
  removeAnnotationElement(element);
}
