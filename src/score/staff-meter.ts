import { randomUUID } from 'node:crypto';
import type { Element } from '@xmldom/xmldom';
import type { ScoreDeclarationEdit } from './declaration-types.js';
import { matchesDeclarationPosition } from './declaration-index.js';
import { attributesAt, placeDeclaration } from './declaration-edit.js';
import { contextAt, type indexMusicXml } from './index.js';
import { declarationCopy, isLocalMeter, markClockMeter, markLocalMeter, primaryTime } from './measure-declarations.js';
import { isIndependentMeter, setIndependentBarlines, staffMeterPosition } from './meter-scope.js';
import { measureKey, measureTimeline } from './measure-timeline.js';
import { writeMeter } from './meter-edit.js';
import { rational } from './rhythm-time.js';
import { ScoreError, type ScoreEditFeedback } from './types.js';
import { appendElement } from './xml.js';

type MeterEdit = Extract<ScoreDeclarationEdit, {type: 'set-time-signature' | 'move-declaration' | 'delete-declaration'}>;

function fail(message: string): never { throw new ScoreError('invalid-edit', message); }

function preserveClock(time: Element) {
  if (Number(time.getAttribute('number')) !== 1 || isLocalMeter(time)) return;
  const attrs = time.parentNode as Element;
  if (primaryTime(attrs) !== time) return;
  const clock = declarationCopy(time);
  markClockMeter(clock);
  attrs.insertBefore(clock, time);
}

export function applyStaffMeter(index: ReturnType<typeof indexMusicXml>, edit: MeterEdit): ScoreEditFeedback {
  const selected = edit.declarationId ? index.declarations.find(d => d.view.id === edit.declarationId) : undefined;
  if (edit.declarationId && (!selected || selected.view.kind !== 'time-signature' || selected.view.staff === null ||
      selected.view.generated || !selected.view.value)) fail('Choose an editable staff time signature.');
  if (edit.type === 'delete-declaration') {
    preserveClock(selected!.element);
    selected!.element.parentNode!.removeChild(selected!.element);
    return { selection: [] };
  }
  const clock = measureTimeline(index);
  const position = staffMeterPosition(clock, edit.type === 'set-time-signature' ? edit : edit.position);
  const { partId, measureIndex, staff } = position;
  const measure = clock.measureMap.get(measureKey(partId, measureIndex))!;
  const offset = rational(position.offset);
  if (staff == null || staff > contextAt(measure, offset, staff).staffCount) fail('Choose an existing score staff.');
  if (!measure.span.equals(0) && offset.equals(measure.span)) fail('Choose a meter position before the end of the score.');

  const matches = index.declarations.filter(({view}) => {
    if (view.kind !== 'time-signature' || view.partId !== partId || view.staff !== staff) return false;
    return matchesDeclarationPosition(staffMeterPosition(clock, view), 'time-signature', { partId, measureIndex, staff, offset: position.offset });
  });
  if (edit.type === 'move-declaration') {
    if (matches.includes(selected!)) return { selection: [], declarationSelection: selected!.view.id };
    if (matches.length) fail('A declaration already occupies this position and staff.');
  } else if (selected && !matches.includes(selected)) fail('The declaration does not match its position and staff.');

  const existing = selected ?? matches.at(-1);
  if (existing && !existing.view.value) fail('This imported meter requires its original notation.');
  if (existing) preserveClock(existing.element);
  let time = existing?.element;
  if (!time || edit.type === 'move-declaration') {
    const attrs = attributesAt(measure, offset, clock.measureMap.get(measureKey(partId, measureIndex + 1)));
    time ??= appendElement(attrs, 'time');
    placeDeclaration(attrs, time);
    time.setAttribute('number', String(staff));
  }
  if (!time.hasAttribute('id')) time.setAttribute('id', 'ls-declaration-' + randomUUID());
  if (!isLocalMeter(time)) markLocalMeter(time);
  if (edit.type === 'set-time-signature') {
    writeMeter(time, edit);
    if (edit.independentBarlines !== undefined && edit.independentBarlines !== isIndependentMeter(time))
      setIndependentBarlines(time, edit.independentBarlines);
  }
  return { selection: [], declarationSelection: time.getAttribute('id')! };
}
