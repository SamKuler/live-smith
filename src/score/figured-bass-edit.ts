import type { Document, Element } from '@xmldom/xmldom';
import Fraction from 'fraction.js';
import type { AnnotationChange, AnnotationInsert, BassFigure } from './annotation-types.js';
import { failAnnotation, identify, setPlacement } from './annotation-xml.js';
import { assertFigureDurations, figuredBassRoom } from './figured-bass.js';
import { protectRetiredFigures } from './figured-bass-rhythm.js';
import { captureReferenceTargets, referenceMarkerPrefix } from './xml-bookmarks.js';
import { indexMusicXml, type IndexedScoreNote } from './index.js';
import { decimalText, rational } from './rhythm-time.js';
import { measureDivisions, normalizeMeasureDivisions, restoreInheritedDivisions } from './rhythm-xml.js';
import { appendElement, child, childElements, orderedChild, replaceText } from './xml.js';

type ColumnEdit = Extract<AnnotationInsert | AnnotationChange, { kind: 'figured-bass' }>;
const figureOrder = ['prefix', 'figure-number', 'suffix', 'extend', 'footnote', 'level'];
const columnOrder = ['figure', 'duration', 'footnote', 'level'];

function writeFigures(column: Element, figures: BassFigure[]): void {
  const rows = childElements(column, 'figure');
  const after = childElements(column).find(e => e.namespaceURI === column.namespaceURI && e.localName !== 'figure');
  for (const [index, value] of figures.entries()) {
    const row = rows[index] ?? appendElement(column, 'figure');
    if (!rows[index] && after) column.insertBefore(row, after);
    for (const [name, text] of [['prefix', value.prefix], ['figure-number', value.number], ['suffix', value.suffix]] as const) {
      if (text === undefined) {
        const old = child(row, name);
        if (old) row.removeChild(old);
      } else replaceText(orderedChild(row, name, figureOrder), text);
    }
    if (value.extend === undefined) {
      const old = child(row, 'extend');
      if (old) row.removeChild(old);
    } else {
      const extend = orderedChild(row, 'extend', figureOrder);
      if (value.extend === true) extend.removeAttribute('type');
      else extend.setAttribute('type', value.extend);
    }
  }
  for (const row of rows.slice(figures.length)) column.removeChild(row);
}

function writeTiming(index: ReturnType<typeof indexMusicXml>, note: IndexedScoreNote, column: Element, change: ColumnEdit): void {
  const length = change.duration == null ? undefined : rational(change.duration);
  const durations: (Fraction | undefined)[] = [];
  for (const { view, element } of index.annotations.annotations) {
    if (view.kind === 'figured-bass' && view.noteId === note.view.id)
      durations.push(element === column ? length : view.duration ? new Fraction(view.duration) : undefined);
  }
  if ('noteId' in change) durations.push(length);
  assertFigureDurations(figuredBassRoom(index, note), durations);
  if (!length) {
    const old = child(column, 'duration');
    if (old) column.removeChild(old);
    return;
  }

  const bar = index.measures.find(m => m.element === note.element.parentNode)!;
  let units = bar.entries.find(e => e.node === ('noteId' in change ? note.element : column))!.divisions;
  if (!length.mul(units).divisible(1)) {
    units = measureDivisions(bar, [length]);
    normalizeMeasureDivisions(bar, units);
    const next = index.measures.find(m => m.partId === bar.partId && m.measureIndex === bar.measureIndex + 1);
    if (next) restoreInheritedDivisions(next);
  }
  replaceText(orderedChild(column, 'duration', columnOrder), decimalText(length.mul(units)));
}

function writeAppearance(element: Element, change: ColumnEdit): void {
  if (change.figures) writeFigures(element, change.figures);
  if (change.placement) setPlacement(element, change.placement);
  if (change.parentheses !== undefined) element.setAttribute('parentheses', change.parentheses ? 'yes' : 'no');
  if (change.visible !== undefined) element.setAttribute('print-object', change.visible ? 'yes' : 'no');
}

export function insertFiguredBass(document: Document, value: Extract<AnnotationInsert, { kind: 'figured-bass' }>): string {
  const index = indexMusicXml(document), target = index.notes.get(value.noteId);
  if (!target) failAnnotation('The selected note is no longer in this score.');
  const note = index.notes.get(target.chordLeaderId)!;
  if (note.view.grace) failAnnotation('Select a regular note or rest for figured bass.');
  const measure = note.element.parentNode as Element;
  const column = identify(appendElement(measure, 'figured-bass'));
  writeTiming(index, note, column, value);
  writeAppearance(column, value);
  measure.insertBefore(column, referenceMarkerPrefix(note.element, measure.namespaceURI)[0] ?? note.element);
  return column.getAttribute('id')!;
}

export function updateFiguredBass(document: Document, column: Element, note: IndexedScoreNote, change: Extract<AnnotationChange, { kind: 'figured-bass' }>): void {
  const references = captureReferenceTargets(document.documentElement!, column);
  const fields = Array.from(column.getElementsByTagName('*'));
  if (change.duration !== undefined) writeTiming(indexMusicXml(document), note, column, change);
  writeAppearance(column, change);
  protectRetiredFigures(fields.filter(field => !field.parentNode), references.targets);
  references.restore();
}
