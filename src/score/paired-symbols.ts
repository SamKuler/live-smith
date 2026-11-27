import { spanKind } from './symbol-span-index.js';
import { notePair, tremoloDuration } from './note-span-rhythm.js';
import type { Document, Element } from '@xmldom/xmldom';
import type { IndexedAnnotation } from './annotation-index.js';
import type { AnnotationEndpoint, SpanAnnotation } from './annotation-types.js';
import { assignSpanNumber, moveDirectionEndpoint, spanEndpoints } from './annotation-spans.js';
import { createDirection, failAnnotation, identify, removeAnnotationElement, setPlacement } from './annotation-xml.js';
import { appendElement, child, childElements, replaceText } from './xml.js';
import { notationContainer } from './note-symbols.js';
import { placeBarChild, removeBarChild } from './navigation-symbols.js';
import { appendOrderedNoteChild } from './score-xml-structure.js';
import { appendSoundTie, editableTieSound } from './note-ties.js';
import { indexMusicXml, type IndexedScoreNote } from './index.js';
import type { NoteSpanKind, SymbolChange, SymbolInsert } from './symbol-types.js';

type Paired = Extract<SymbolInsert, { startNoteId: string } | { start: unknown }>;
type PairedChange = Extract<SymbolChange, { kind: Paired['kind'] }>;
function container(note: Element, kind: NoteSpanKind) {
  return notationContainer(
    note,
    kind === 'paired-tremolo' ? 'ornaments' : kind === 'hammer-on' || kind === 'pull-off' ? 'technical' : undefined
  );
}
function durationType(note: IndexedScoreNote, operation: 'attach' | Element): void {
  const adding = operation === 'attach';
  const { next, afterActual, afterNormal } = tremoloDuration(note, adding);
  if (!adding) {
    // A note shared by adjacent tremolos keeps its written ratio until its last endpoint leaves.
    const stillPaired = childElements(note.element, 'notations').some(notations =>
      childElements(notations, 'ornaments').some(ornaments => childElements(ornaments, 'tremolo')
        .some(endpoint => endpoint !== operation && spanKind(endpoint) === 'paired-tremolo')));
    if (stillPaired) return;
  }
  const n = note.element, tm = child(n, 'time-modification');
  replaceText(child(n, 'type') ?? appendOrderedNoteChild(n, 'type'), next);
  const time = tm ?? appendOrderedNoteChild(n, 'time-modification');
  const setCount = (tag: string, count: number) => replaceText(child(time, tag) ?? appendElement(time, tag), String(count));
  setCount('actual-notes', afterActual);
  setCount('normal-notes', afterNormal);
  if (
    !adding &&
    afterActual === 1 &&
    afterNormal === 1 &&
    !time.attributes.length &&
    childElements(time).every(
      (el) =>
        el.namespaceURI === time.namespaceURI &&
        ['actual-notes', 'normal-notes'].includes(el.localName!) &&
        !el.attributes.length &&
        !childElements(el).length
    ) &&
    Array.from(time.childNodes).every((node) => node.nodeType === 1 || (node.nodeType === 3 && !node.nodeValue?.trim()))
  )
    n.removeChild(time);
}
function attachNote(note: IndexedScoreNote, kind: NoteSpanKind, type: 'start' | 'stop', existing?: Element, withSound = true): Element {
  const tag = kind === 'tie' ? 'tied' : kind === 'paired-tremolo' ? 'tremolo' : kind;
  if (kind === 'tie') {
    if (
      childElements(note.element, 'tie').some((el) => el.getAttribute('type') === type) ||
      childElements(note.element, 'notations').some((n) =>
        childElements(n, 'tied').some((el) => el.getAttribute('type') === type)
      )
    )
      failAnnotation('This note already has a tie on that boundary.');
    if (withSound) appendSoundTie(note.element, type);
  }
  if (kind === 'paired-tremolo') {
    if (childElements(note.element, 'notations').some((n) => childElements(n, 'ornaments').some((o) => child(o, 'tremolo'))))
      failAnnotation('This note already has a tremolo.');
    durationType(note, 'attach');
  }
  const group = container(note.element, kind),
    el = existing ?? identify(appendElement(group, tag));
  if (existing) group.appendChild(existing);
  el.setAttribute('type', type);
  return el;
}
function detachNote(entry: IndexedAnnotation, kind: NoteSpanKind): void {
  if (kind === 'tie') {
    const note = entry.note!.element, sound = editableTieSound(entry.note!, entry.element.getAttribute('type'));
    if (sound === false) failAnnotation('This sounding tie has independent playback conditions.');
    if (sound) note.removeChild(sound);
  } else if (kind === 'paired-tremolo') durationType(entry.note!, entry.element);
  removeAnnotationElement(entry.element);
}
function validateScopes(value: Extract<Paired, { kind: 'octave-shift' | 'pedal' }>) {
  if (
    value.start.partId !== value.end.partId ||
    value.start.staff !== value.end.staff ||
    value.start.voice !== value.end.voice
  )
    failAnnotation('Place both direction endpoints in the same part, staff and voice.');
}
function validateEnding(value: Extract<Paired, { kind: 'ending' }>) {
  if (
    value.start.partId !== value.end.partId ||
    value.start.location !== 'left' ||
    value.end.location !== 'right' ||
    value.start.measureIndex > value.end.measureIndex
  )
    failAnnotation('Place an ending between the left and right boundaries of its measures.');
}
export function insertPaired(document: Document, value: Paired): string {
  let start: Element, end: Element;
  if ('startNoteId' in value) {
    const [a, b] = notePair(indexMusicXml(document), value.kind, value.startNoteId, value.endNoteId);
    start = attachNote(a, value.kind, 'start');
    end = attachNote(b, value.kind, 'stop');
    if (value.kind === 'paired-tremolo') for (const el of [start, end]) replaceText(el, String(value.strokes));
  } else if (value.kind === 'ending') {
    validateEnding(value);
    start = identify(document.createElement('ending'));
    end = identify(document.createElement('ending'));
    for (const [el, where, type] of [
      [start, value.start, 'start'],
      [end, value.end, value.endType],
    ] as const) {
      el.setAttribute('type', type);
      el.setAttribute('number', value.numbers.join(','));
      placeBarChild(document, el, where);
    }
  } else {
    validateScopes(value);
    const endpoint = (at: typeof value.start, type: string) => {
      const d = createDirection(document, at, value.placement),
        el = identify(appendElement(child(d, 'direction-type')!, value.kind));
      el.setAttribute('type', type);
      if (value.kind === 'octave-shift') el.setAttribute('size', String(value.size));
      else {
        el.setAttribute('line', value.line ? 'yes' : 'no');
        child(d, 'offset')!.setAttribute('sound', 'yes');
      }
      return el;
    };
    start = endpoint(value.start, value.kind === 'octave-shift' ? value.shift : 'start');
    end = endpoint(value.end, 'stop');
  }
  return assignSpanNumber(document, value.kind, start.getAttribute('id')!, end.getAttribute('id')!, []);
}
export function updatePaired(document: Document, entry: IndexedAnnotation, change: PairedChange): string {
  const span = entry.view as SpanAnnotation,
    ends = spanEndpoints(document, span),
    start = ends[0]!,
    end = ends.at(-1)!;
  if (!span.editableFields.length) failAnnotation('This imported span retains its original notation.');
  if (change.kind === 'ending') {
    const value = {
      kind: change.kind,
      start: change.start ?? span.startBar!,
      end: change.end ?? span.endBar!,
      numbers: change.numbers ?? span.numbers!,
      endType: change.endType ?? span.endType!,
    };
    validateEnding(value);
    for (const [e, p, t] of [
      [start, value.start, 'start'],
      [end, value.end, value.endType],
    ] as const) {
      e.element.setAttribute('number', value.numbers.join(','));
      e.element.setAttribute('type', t);
      placeBarChild(document, e.element, p);
    }
  } else if (change.kind === 'octave-shift' || change.kind === 'pedal') {
    const first = change.start ?? start.view.position,
      last = change.end ?? end.view.position;
    if (first.partId !== last.partId || first.staff !== last.staff || first.voice !== last.voice)
      failAnnotation('Place both direction endpoints in the same part, staff and voice.');
    for (const e of ends) {
      const position = e === start ? change.start : e === end ? change.end : undefined;
      if (position || change.placement) moveDirectionEndpoint(document, e, position ?? e.view.position);
      if (change.placement) setPlacement(e.direction!, change.placement);
      if (change.kind === 'octave-shift' && change.size) e.element.setAttribute('size', String(change.size));
      if (change.kind === 'pedal') {
        if (change.line !== undefined) e.element.setAttribute('line', change.line ? 'yes' : 'no');
        if (position) child(e.direction!, 'offset')?.setAttribute('sound', 'yes');
      }
    }
    if (change.kind === 'octave-shift' && change.shift) start.element.setAttribute('type', change.shift);
  } else {
    const pair = notePair(
      indexMusicXml(document),
      change.kind,
      change.startNoteId ?? start.note!.view.id,
      change.endNoteId ?? end.note!.view.id
    );
    const moves = ([start, end] as const).flatMap((e, i) =>
      e.note!.view.id === pair[i]!.view.id
        ? []
        : [{ e, target: pair[i]!, withSound:change.kind !== 'tie' || !!editableTieSound(e.note!, e.element.getAttribute('type')), type: i === 0 ? ('start' as const) : ('stop' as const) }]
    );
    for (const { e } of moves) detachNote(e, change.kind);
    for (const { e, target, type, withSound } of moves) attachNote(target, change.kind, type, e.element, withSound);
    if (change.kind === 'paired-tremolo' && change.strokes !== undefined)
      for (const e of ends) replaceText(e.element, String(change.strokes));
  }
  return assignSpanNumber(
    document,
    span.kind,
    span.startEndpointId,
    span.endEndpointId,
    span.continueEndpointIds,
    span.number
  );
}
export function removePairedEndpoint(entry: IndexedAnnotation): void {
  const view = entry.view as AnnotationEndpoint;
  if (view.spanKind === 'ending') removeBarChild(entry.element);
  else if (view.spanKind === 'paired-tremolo' || view.spanKind === 'tie') detachNote(entry, view.spanKind);
  else removeAnnotationElement(entry.element);
}
