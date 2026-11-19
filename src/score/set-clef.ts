import Fraction from 'fraction.js';
import type { Document } from '@xmldom/xmldom';
import { readClefNotation, SCORE_CLEF_NOTATION } from './clefs.js';
import { contextAt, indexMusicXml } from './index.js';
import { initialClef } from './measure-declarations.js';
import { ensureInitialAttributes } from './rhythm-xml.js';
import { ScoreError, type ScoreStructureEdit } from './types.js';
import { appendElement, childElements, orderedChild, replaceText } from './xml.js';
const clefOrder = ['sign', 'line', 'clef-octave-change'];

export function setInitialScoreClef(document: Document, edit: Extract<ScoreStructureEdit, { type: 'set-clef' }>): void {
  const index = indexMusicXml(document);
  if (!index.view.parts.some(part => part.id === edit.partId))
    throw new ScoreError('invalid-edit', 'Choose an existing score part.');
  const measure = index.measures.find(value => value.partId === edit.partId);
  if (!measure || edit.staff > contextAt(measure, new Fraction(0), edit.staff).staffCount)
    throw new ScoreError('invalid-edit', 'Choose an existing score staff.');

  let clef = initialClef(measure, edit.staff);
  const current = readClefNotation(clef)?.sign;
  if (current && !['G', 'F', 'C'].includes(current))
    throw new ScoreError('invalid-edit', 'Choose a pitched staff to change its clef.');

  if (!clef) {
    const attributes = ensureInitialAttributes(measure.element);
    const before = childElements(attributes).find(value => value.namespaceURI === attributes.namespaceURI &&
      ['staff-details', 'transpose', 'for-part', 'directive', 'measure-style'].includes(value.localName!));
    clef = appendElement(attributes, 'clef');
    if (edit.staff > 1) clef.setAttribute('number', String(edit.staff));
    if (before) attributes.insertBefore(clef, before);
  }
  const { sign, line } = SCORE_CLEF_NOTATION[edit.clef];
  replaceText(orderedChild(clef, 'sign', clefOrder), sign);
  replaceText(orderedChild(clef, 'line', clefOrder), String(line));
}
