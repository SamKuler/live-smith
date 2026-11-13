import Fraction from 'fraction.js';
import type { Document, Element } from '@xmldom/xmldom';
import { indexMusicXml } from './index.js';
import { child, childElements, appendElement } from './xml.js';
import { appendOrderedNoteChild } from './operations.js';
import { createDirection, failAnnotation, identify, moveTimedElement, removeAnnotationElement, setPlacement } from './annotation-xml.js';
import type { IndexedAnnotation } from './annotation-index.js';
import type { AnnotationChange, AnnotationEndpoint, AnnotationInsert, DirectionPosition, SpanAnnotation } from './annotation-types.js';
export function uniqueAnnotation(document: Document, id: string, endpoints = false): IndexedAnnotation {
  const index = indexMusicXml(document).annotations;
  if (index.ambiguousIds.has(id))
    failAnnotation('This annotation ID belongs to more than one XML element.');
  const entries = (endpoints ? index.endpoints : index.annotations).filter(value => value.view.id === id);
  if (entries.length !== 1)
    failAnnotation('The selected annotation is no longer in this score.');
  return entries[0]!;
}
export function spanEndpoints(document: Document, span: SpanAnnotation): IndexedAnnotation[] { return [span.startEndpointId, ...span.continueEndpointIds, span.endEndpointId].map(id => uniqueAnnotation(document, id, true)); }
export function assignSpanNumber(document: Document, kind: 'slur' | 'wedge', startId: string, endId: string, continueIds: readonly string[], preferred?: number): string {
  const index = indexMusicXml(document).annotations;
  const ids = [startId, ...continueIds, endId];
  if (new Set(ids).size !== ids.length)
    failAnnotation('Choose distinct span endpoints.');
  const entries = ids.map(id => uniqueAnnotation(document, id, true)), views = entries.map(value => value.view as AnnotationEndpoint);
  const start = views[0]!, end = views.at(-1)!;
  if (views.some(value => value.spanKind !== kind || value.position.partId !== start.position.partId) ||
    !(kind === 'slur' ? start.type === 'start' : ['crescendo', 'diminuendo'].includes(start.type)) || end.type !== 'stop' || views.slice(1, -1).some(value => value.type !== 'continue'))
    failAnnotation('Choose matching start, continue and stop endpoints.');
  const comparison = new Fraction(start.at).compare(end.at);
  const low = Math.min(start.xmlOrder, end.xmlOrder), high = Math.max(start.xmlOrder, end.xmlOrder);
  if ((kind === 'wedge' ? comparison >= 0 : comparison > 0) || views.slice(1, -1).some(value => new Fraction(value.at).compare(start.at) < 0 || new Fraction(value.at).compare(end.at) > 0 || value.xmlOrder < low || value.xmlOrder > high))
    failAnnotation('The span endpoints must retain their musical and XML interval.');
  const selected = new Set(ids), used = new Set<number>();
  for (const entry of index.endpoints) {
    const view = entry.view as AnnotationEndpoint;
    if (selected.has(view.id) || view.spanKind !== kind || view.position.partId !== start.position.partId)
      continue;
    if (view.spanId) {
      const span = index.annotations.find(value => value.view.id === view.spanId)?.view as SpanAnnotation | undefined;
      const orders = span?.endpoints.map(value => value.xmlOrder) ?? [view.xmlOrder];
      if (Math.min(...orders) <= high && Math.max(...orders) >= low)
        used.add(view.number);
    }
    else {
      // Unresolved endpoints can own an interval beyond their point; reserve their number in this part.
      used.add(view.number);
    }
  }
  const number = preferred && preferred >= 1 && preferred <= 16 && !used.has(preferred) ? preferred : Array.from({ length: 16 }, (_, i) => i + 1).find(value => !used.has(value));
  if (!number)
    failAnnotation('All span numbers are occupied in this XML interval.');
  for (const entry of entries)
    entry.element.setAttribute('number', String(number));
  const result = indexMusicXml(document).annotations.annotations.find(value => value.view.id === startId)?.view;
  if (!result || result.kind !== kind)
    failAnnotation('The selected endpoints do not form a unique span.');
  return startId;
}
function noteContainer(document: Document, id: string): Element {
  const note = indexMusicXml(document).notes.get(id);
  if (!note)
    failAnnotation('The selected note is no longer in this score.');
  return child(note.element, 'notations') ?? appendOrderedNoteChild(note.element, 'notations');
}
function wedgeShape(start: Element, end: Element, shape: 'crescendo' | 'diminuendo', niente: boolean): void {
  start.setAttribute('type', shape);
  start.removeAttribute('niente');
  end.removeAttribute('niente');
  if (niente)
    (shape === 'crescendo' ? start : end).setAttribute('niente', 'yes');
}
export function insertSpan(document: Document, value: Extract<AnnotationInsert, {
  kind: 'slur' | 'wedge';
}>): string {
  let start: Element, end: Element;
  if (value.kind === 'slur') {
    if (value.startNoteId === value.endNoteId)
      failAnnotation('Choose distinct span endpoints.');
    start = identify(appendElement(noteContainer(document, value.startNoteId), 'slur'));
    start.setAttribute('type', 'start');
    setPlacement(start, value.placement);
    end = identify(appendElement(noteContainer(document, value.endNoteId), 'slur'));
    end.setAttribute('type', 'stop');
  }
  else {
    if (value.start.partId !== value.end.partId || value.start.staff !== value.end.staff || value.start.voice !== value.end.voice)
      failAnnotation('New wedges require matching part, staff and voice scopes.');
    const first = createDirection(document, value.start, value.placement);
    start = identify(appendElement(child(first, 'direction-type')!, 'wedge'));
    start.setAttribute('type', value.shape);
    const last = createDirection(document, value.end, value.placement);
    end = identify(appendElement(child(last, 'direction-type')!, 'wedge'));
    end.setAttribute('type', 'stop');
    wedgeShape(start, end, value.shape, value.niente);
  }
  return assignSpanNumber(document, value.kind, start.getAttribute('id')!, end.getAttribute('id')!, []);
}
function moveWedgeEndpoint(document: Document, endpoint: IndexedAnnotation, position: DirectionPosition): void {
  const old = endpoint.direction!, oldType = endpoint.element.parentNode as Element;
  const leaves = childElements(old, 'direction-type').flatMap(type => childElements(type));
  const extra = childElements(old).some(value => !['direction-type', 'offset', 'voice', 'staff'].includes(value.localName!) || value.namespaceURI !== old.namespaceURI);
  if (leaves.length === 1 && !extra) {
    moveTimedElement(document, old, position);
    return;
  }
  const next = createDirection(document, position, (old.getAttribute('placement') as 'above' | 'below' | null));
  for (let i = 0; i < old.attributes.length; i++) {
    const attribute = old.attributes.item(i)!;
    if (attribute.name !== 'id')
      next.setAttributeNS(attribute.namespaceURI, attribute.name, attribute.value);
  }
  const type = child(next, 'direction-type')!;
  for (let i = 0; i < oldType.attributes.length; i++) {
    const attribute = oldType.attributes.item(i)!;
    if (attribute.name !== 'id')
      type.setAttributeNS(attribute.namespaceURI, attribute.name, attribute.value);
  }
  // Detach with the same cleanup rules as deletion, then retain the endpoint Element itself.
  removeAnnotationElement(endpoint.element);
  type.appendChild(endpoint.element);
  endpoint.direction = next;
}
export function updateSpan(document: Document, entry: IndexedAnnotation, change: Extract<AnnotationChange, {
  kind: 'slur' | 'wedge';
}>): string {
  const span = entry.view as SpanAnnotation, ends = spanEndpoints(document, span), start = ends[0]!, end = ends.at(-1)!;
  if (change.kind === 'slur') {
    for (const [endpoint, id] of [[start, change.startNoteId], [end, change.endNoteId]] as const)
      if (id !== undefined) {
        const parent = endpoint.element.parentNode as Element, target = noteContainer(document, id);
        target.appendChild(endpoint.element);
        // Only empty metadata-free notation containers can disappear.
        if (parent !== target && !parent.firstChild && !parent.attributes.length)
          parent.parentNode?.removeChild(parent);
      }
    if (change.placement !== undefined)
      setPlacement(start.element, change.placement);
  }
  else {
    const updates = ends.map(endpoint => ({
      endpoint,
      position: endpoint === start ? change.start : endpoint === end ? change.end : undefined,
    }));
    for (const { endpoint, position } of updates) {
      if (position !== undefined || change.placement !== undefined)
        moveWedgeEndpoint(document, endpoint, position ?? endpoint.view.position);
      if (change.placement !== undefined)
        setPlacement(endpoint.direction!, change.placement);
    }
    if (change.shape !== undefined || change.niente !== undefined)
      wedgeShape(start.element, end.element, change.shape ?? span.shape!, change.niente ?? span.niente!);
  }
  return assignSpanNumber(document, span.kind, span.startEndpointId, span.endEndpointId, span.continueEndpointIds, span.number);
}
export function deleteSpan(document: Document, span: SpanAnnotation): void {
  for (const entry of spanEndpoints(document, span))
    removeAnnotationElement(entry.element);
}
/** Structural edits may remove chord members, while replacing a single pitch with a rest retains its endpoint. */
export function captureSlurs(document: Document): IndexedAnnotation[] { return indexMusicXml(document).annotations.endpoints.filter(value => (value.view as AnnotationEndpoint).spanKind === 'slur'); }
export function reconcileRemovedSlurs(document: Document, before: IndexedAnnotation[]): void {
  const current = indexMusicXml(document), removed = before.filter(value => !current.notes.has((value.view as AnnotationEndpoint).noteId!));
  const handled = new Set<string>();
  for (const endpoint of removed) {
    const view = endpoint.view as AnnotationEndpoint;
    if (!view.spanId)
      failAnnotation('Resolve the slur endpoints before removing this note.');
    if (handled.has(view.spanId))
      continue;
    handled.add(view.spanId);
    for (const entry of before)
      if ((entry.view as AnnotationEndpoint).spanId === view.spanId)
        removeAnnotationElement(entry.element);
  }
}
