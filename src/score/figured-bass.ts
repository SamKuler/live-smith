import type { Element } from '@xmldom/xmldom';
import Fraction from 'fraction.js';
import type { BassFigure } from './annotation-types.js';
import type { IndexedScoreMeasure, IndexedScoreNote, indexMusicXml } from './index.js';
import { indexScoreTies, type ScoreTieIndex } from './ties.js';
import { ScoreError } from './types.js';
import { child, childElements, childText } from './xml.js';

/** MusicXML assigns each column to the next regular note in document order. */
export function figuredBassGroups(measure: Element): Map<Element, Element[]> {
  const groups = new Map<Element, Element[]>();
  let pending: Element[] = [];
  for (const element of childElements(measure)) {
    if (element.namespaceURI !== measure.namespaceURI) continue;
    if (element.localName === 'figured-bass') pending.push(element);
    else if (pending.length && element.localName === 'note' && !child(element, 'grace') && !child(element, 'chord')) {
      groups.set(element, pending);
      pending = [];
    }
  }
  return groups;
}

interface BassEndpoint {
  bar: IndexedScoreMeasure;
  note: Element;
  column: Element;
  element: Element;
  row: number;
}

/** Only typed neighbors in the same row and voice share a line. A lone extend ends with its column. */
export function* figuredBassLines(bars: readonly IndexedScoreMeasure[]) {
  const pending = new Map<string, BassEndpoint[]>();
  for (const bar of bars) {
    const groups = figuredBassGroups(bar.element);
    if (!groups.size) continue;
    const onsets = new Map(bar.entries.map(entry => [entry.node, entry.before]));
    for (const [note, columns] of [...groups].sort(([a], [b]) => onsets.get(a)!.compare(onsets.get(b)!))) {
      const staff = Number(childText(note, 'staff') ?? 1), voice = childText(note, 'voice') ?? '1';
      for (const column of columns) {
        const side = column.getAttribute('placement') ?? 'below';
        for (const [row, figure] of childElements(column, 'figure').entries()) {
          const key = JSON.stringify([bar.partId, staff, voice, side, row]);
          const element = child(figure, 'extend');
          const type = column.getAttribute('print-object') !== 'no' && element?.getAttribute('type');
          const line = pending.get(key) ?? [];
          if (element && (type === 'continue' || type === 'stop')) {
            line.push({ bar, note, column, element, row });
            if (type === 'continue') { pending.set(key, line); continue; }
          }
          if (line.length > 1) yield line;
          if (element && type === 'start') pending.set(key, [{ bar, note, column, element, row }]);
          else pending.delete(key);
        }
      }
    }
  }
  for (const line of pending.values()) if (line.length > 1) yield line;
}

/** A tied continuation can carry the end of a column up to the next independently figured note. */
export function figuredBassRoom(index: ReturnType<typeof indexMusicXml>, note: IndexedScoreNote, ties?: ScoreTieIndex): Fraction {
  const { id, at, duration, measureIndex, staff } = note.view;
  if (!child(note.element, 'tie')) return new Fraction(duration);
  const group = (ties ?? indexScoreTies(index.notes.values())).groups.get(id)!;
  const start = new Fraction(at);
  let end = start.add(duration);
  const marks = new Map<string, { end: Fraction; implicit: boolean }>();
  for (const mark of index.view.annotations) {
    if (mark.kind === 'figured-bass' && mark.position.partId === note.view.partId && mark.position.measureIndex === measureIndex)
      marks.set(mark.noteId, { end: new Fraction(mark.at).add(mark.duration ?? 0), implicit: !mark.duration });
  }
  for (const member of [...group].sort((a, b) => new Fraction(a.view.at).compare(b.view.at))) {
    const n = member.view;
    if (n.measureIndex !== measureIndex || n.staff !== staff || n.id === id) continue;
    const previous = marks.get(member.chordLeaderId);
    if (start.compare(n.at) > 0 && previous && (previous.end.compare(start) > 0 || previous.implicit && previous.end.equals(start))) return new Fraction(0);
    if (end.equals(n.at) && !previous) end = end.add(n.duration);
  }
  return end.sub(start);
}

export function assertFigureDurations(remaining: Fraction, durations: readonly (Fraction | undefined)[]): void {
  for (const [i, duration] of durations.entries()) {
    if (!duration && i < durations.length - 1)
      throw new ScoreError('invalid-edit', 'Set the duration of each preceding column first.');
    if (remaining.compare(0) <= 0 || duration && (duration.compare(0) <= 0 || duration.compare(remaining) > 0))
      throw new ScoreError('invalid-edit', 'Keep the figures within the duration of this note.');
    if (duration) remaining = remaining.sub(duration);
  }
}

export function removeFilteredFigures(measure: Element, removed: ReadonlySet<string>): void {
  for (const [note, columns] of figuredBassGroups(measure))
    if (removed.has(note.getAttribute('id')!))
      for (const column of columns) measure.removeChild(column);
}

function readFigure(element: Element): BassFigure {
  const figure: BassFigure = {};
  const prefix = childText(element, 'prefix'), number = childText(element, 'figure-number'), suffix = childText(element, 'suffix');
  if (prefix !== undefined) figure.prefix = prefix;
  if (number !== undefined) figure.number = number;
  if (suffix !== undefined) figure.suffix = suffix;
  const extend = child(element, 'extend');
  if (extend) {
    const type = extend.getAttribute('type');
    figure.extend = type === 'start' || type === 'continue' || type === 'stop' ? type : true;
  }
  return figure;
}

export function readFiguredBass(element: Element, divisions: Fraction) {
  const duration = childText(element, 'duration')?.trim();
  const beats = duration && /^\+?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(duration) ? new Fraction(duration).div(divisions) : undefined;
  return {
    figures: childElements(element, 'figure').map(readFigure),
    ...(beats && beats.compare(0) > 0 ? { duration: beats.toFraction() } : {}),
    ...(element.getAttribute('parentheses') === 'yes' ? { parentheses: true } : {}),
    ...(element.getAttribute('print-object') === 'no' ? { visible: false } : {}),
  };
}
