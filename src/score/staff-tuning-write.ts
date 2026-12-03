import type { Element } from '@xmldom/xmldom';
import { uiMessage } from '../i18n/ui-message.js';
import { attributesAt } from './declaration-edit.js';
import { readPitch } from './index.js';
import { placeDeclaration, STAFF_DETAILS_ORDER } from './measure-declarations.js';
import { captureReferenceTargets, checkRemovedXmlReferences } from './xml-bookmarks.js';
import { pitchDecimalText } from './pitch-arithmetic.js';
import { capoValue } from './staff-tuning.js';
import { staffTuningSlot, type TuningIndex } from './staff-tuning-slot.js';
import type { ScoreStaffTuningEdit } from './staff-tuning-types.js';
import { ScoreError, type WrittenPitch } from './types.js';
import { appendElement, childElements, orderedChild, replaceText } from './xml.js';

const pitchOrder = ['tuning-step', 'tuning-alter', 'tuning-octave'];

export function writeTuningPitch(element: Element, pitch: WrittenPitch, old?: WrittenPitch) {
  if (old?.step !== pitch.step) replaceText(orderedChild(element, 'tuning-step', pitchOrder), pitch.step);
  if ((old?.alter ?? 0) !== (pitch.alter ?? 0))
    replaceText(orderedChild(element, 'tuning-alter', pitchOrder), pitchDecimalText(pitch.alter ?? 0));
  if (old?.octave !== pitch.octave) replaceText(orderedChild(element, 'tuning-octave', pitchOrder), String(pitch.octave));
}

export function writeStaffTuning(index: TuningIndex, edit: ScoreStaffTuningEdit): boolean {
  const { measure, offset, lines, tunings, capos, lastDetails } = staffTuningSlot(index, edit.position);
  const root = measure.element.ownerDocument!.documentElement!;
  const anchors = captureReferenceTargets(root);
  let details = lastDetails, changed = false;
  function destination(): Element {
    if (!details) {
      const next = index.measures.find(m => m.partId === measure.partId && m.measureIndex === measure.measureIndex + 1);
      const attributes = attributesAt(measure, offset, next);
      details = appendElement(attributes, 'staff-details');
      if (edit.position.staff !== 1) details.setAttribute('number', String(edit.position.staff));
      placeDeclaration(attributes, details);
    }
    return details;
  }
  const removed = new Map<Element, number | 'capo'>();
  for (const { string, pitch } of edit.strings ?? []) {
    if (string > lines) throw new ScoreError('invalid-edit', 'Choose a string within the staff.');
    const local = tunings.get(string) ?? [];
    if (pitch === null) { for (const element of local) removed.set(element, string); continue; }
    let element = local.at(-1);
    const old = element && readPitch(element, 'tuning-');
    if (old?.step === pitch.step && old.octave === pitch.octave && (old.alter ?? 0) === (pitch.alter ?? 0)) continue;
    if (!element) {
      const parent = destination();
      const later = childElements(parent).find(c => c.namespaceURI === parent.namespaceURI && STAFF_DETAILS_ORDER.indexOf(c.localName!) > STAFF_DETAILS_ORDER.indexOf('staff-tuning'));
      element = appendElement(parent, 'staff-tuning');
      if (later) parent.insertBefore(element, later);
      element.setAttribute('line', String(lines + 1 - string));
    }
    writeTuningPitch(element, pitch, old);
    changed = true;
  }
  if (edit.capo === null) {
    for (const element of capos.flat()) removed.set(element, 'capo');
  } else if (edit.capo !== undefined) {
    const local = capos.at(-1) ?? [orderedChild(destination(), 'capo', STAFF_DETAILS_ORDER)];
    for (const element of local) if (capoValue(element) !== edit.capo) {
      replaceText(element, String(edit.capo)); changed = true;
    }
  }
  if (removed.size) {
    checkRemovedXmlReferences(root, removed.keys(), anchors.targets, element => {
      const field = removed.get(element)!;
      throw new ScoreError('unsupported-musicxml', uiMessage('A MusicXML reference uses {field} in part {part}, measure {measure}, staff {staff}.',
        { field: typeof field === 'number' ? uiMessage('string {string}', { string: field }) : uiMessage('capo'), part: edit.position.partId, measure: edit.position.measureIndex + 1, staff: edit.position.staff }));
    });
    for (const element of removed.keys()) element.parentNode!.removeChild(element);
  }
  if (!changed && !removed.size) return false;
  anchors.restore();
  return true;
}
