import type { Element } from '@xmldom/xmldom';
import { normalizeInstrumentRange, validateInstrumentRange, type InstrumentRange } from './instrument-range.js';
import { appendPartMetadata, directText, pruneEmptyScoreMetadata, replaceText, scoreProjectFields } from './xml.js';

const name = 'live-smith-instrument-range-v1';

function ranges(part: Element) {
  return scoreProjectFields(part, [name]).flatMap(field => {
    try {
      const range: unknown = JSON.parse(directText(field));
      validateInstrumentRange(range);
      return [{field, range:normalizeInstrumentRange(range)}];
    } catch { return []; } // Preserve unrecognized metadata on import and edit.
  });
}

export function readPartRange(part: Element): InstrumentRange | undefined {
  return ranges(part).at(-1)?.range;
}

export function writePartRange(part: Element, range: InstrumentRange | null) {
  const known = ranges(part);
  if (range) {
    const current = known.pop();
    const text = JSON.stringify(normalizeInstrumentRange(range));
    if (current && JSON.stringify(current.range) === text) return;
    if (current) replaceText(current.field, text);
    else appendPartMetadata(part, name, text);
  }
  for (const {field} of known) field.parentNode!.removeChild(field);
  if (!range && known.length) pruneEmptyScoreMetadata(part);
}
