import type { Element } from '@xmldom/xmldom';
import Fraction from 'fraction.js';
import type { IndexedAnnotation } from './annotation-index.js';
import type { AnnotationEndpoint, SpanAnnotation } from './annotation-types.js';
import type { SpanKind } from './symbol-types.js';
import { barPosition } from './symbol-read.js';
import { editableTieSound } from './note-ties.js';
import { directText } from './xml.js';
import { tiePitchIdentity } from './ties.js';

const noteSpanNames = new Set(['slide', 'glissando', 'wavy-line', 'hammer-on', 'pull-off', 'tremolo', 'other-notation', 'extend']);
export function isNoteSpanMark(element:Element):boolean {
  return noteSpanNames.has(element.localName!);
}

export function spanKind(element: Element): SpanKind | undefined {
  switch (element.localName) {
    case 'slur':
    case 'wedge':
    case 'octave-shift':
    case 'pedal':
    case 'ending':
    case 'hammer-on':
    case 'pull-off':
    case 'slide':
      return element.localName;
    case 'tremolo':
      return ['start', 'stop'].includes(element.getAttribute('type') ?? '') ? 'paired-tremolo' : undefined;
    case 'tied':
      return 'tie';
  }
}
export function spanStart(kind: SpanKind, type: string): boolean {
  return kind === 'wedge'
    ? type === 'crescendo' || type === 'diminuendo'
    : kind === 'octave-shift'
      ? type === 'up' || type === 'down'
      : type === 'start';
}
export function spanStop(kind: SpanKind, type: string): boolean {
  return type === 'stop' || (kind === 'ending' && type === 'discontinue');
}
export function endpointGroup(entry: IndexedAnnotation): string {
  const view = entry.view as AnnotationEndpoint;
  let scope: unknown;
  if (view.spanKind === 'tie' && entry.note) {
    const note = entry.note;
    const at = view.type === 'start' ? new Fraction(view.at).add(note.view.duration).toFraction() : view.at;
    scope = [note.view.voice, note.view.kind, tiePitchIdentity(note), at];
  } else if (view.spanKind === 'ending') scope = entry.element.getAttribute('number')?.replace(/\s+/gu, '');
  else if (view.spanKind === 'paired-tremolo' || view.spanKind === 'pedal' || view.spanKind === 'octave-shift')
    scope = [view.position.staff ?? 1, view.position.voice];
  else if (view.spanKind === 'hammer-on' || view.spanKind === 'pull-off') scope = view.position.voice;
  return JSON.stringify([view.position.partId, view.spanKind, view.number, scope]);
}
export function spanProperties(start: IndexedAnnotation, end: IndexedAnnotation): Partial<SpanAnnotation> {
  const a = start.view as AnnotationEndpoint,
    b = end.view as AnnotationEndpoint,
    kind = a.spanKind;
  switch (kind) {
    case 'slur':
      return { editableFields: ['startNoteId', 'endNoteId', 'placement'] };
    case 'wedge':
      return {
        editableFields: ['start', 'end', 'shape', 'placement', 'niente'],
        shape: a.type as 'crescendo' | 'diminuendo',
        niente: (a.type === 'crescendo' ? start : end).element.getAttribute('niente') === 'yes',
      };
    case 'octave-shift': {
      const size = Number(start.element.getAttribute('size') ?? 8);
      return {
        editableFields: [8, 15, 22].includes(size) ? ['start', 'end', 'placement', 'size', 'shift'] : [],
        size: size as 8 | 15 | 22,
        shift: a.type as 'up' | 'down',
      };
    }
    case 'pedal':
      return { editableFields: ['start', 'end', 'placement', 'line'], line: start.element.getAttribute('line') === 'yes' };
    case 'ending': {
      const numbers = (start.element.getAttribute('number') ?? '').split(',').map((x) => Number(x.trim()));
      return {
        editableFields: numbers.every((n) => Number.isInteger(n) && n > 0) ? ['start', 'end', 'numbers', 'endType'] : [],
        startBar: barPosition(start.element, a.position),
        endBar: barPosition(end.element, b.position),
        numbers,
        endType: b.type as 'stop' | 'discontinue',
      };
    }
    case 'paired-tremolo': {
      const strokes = Number(directText(start.element));
      return {
        editableFields:
          Number.isInteger(strokes) && strokes >= 0 && strokes <= 8 && Number(directText(end.element)) === strokes
            ? ['startNoteId', 'endNoteId', 'strokes']
            : [],
        strokes,
      };
    }
    case 'tie': {
      if (start.note!.view.cue !== end.note!.view.cue) return { editableFields: [] };
      const editableFields: string[] = [];
      if (editableTieSound(start.note!.element, 'start') !== false) editableFields.push('startNoteId');
      if (editableTieSound(end.note!.element, 'stop') !== false) editableFields.push('endNoteId');
      return { editableFields };
    }
    default:
      return { editableFields: ['startNoteId', 'endNoteId'] };
  }
}
