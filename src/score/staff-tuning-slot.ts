import type { Element } from '@xmldom/xmldom';
import { contextAt, type indexMusicXml } from './index.js';
import { rational } from './rhythm-time.js';
import { resetsStaffTuning } from './staff-tuning.js';
import type { ScoreStaffTuningPosition } from './staff-tuning-types.js';
import { ScoreError } from './types.js';
import { childElements, childText } from './xml.js';

export type TuningIndex = ReturnType<typeof indexMusicXml>;

/** Resolve declaration ownership in XML order, including blocks reached after a backup. */
export function staffTuningSlot(index: TuningIndex, position: ScoreStaffTuningPosition) {
  const { partId, measureIndex, staff } = position, offset = rational(position.offset);
  const measure = index.measures.find(m => m.partId === partId && m.measureIndex === measureIndex);
  if (!measure) throw new ScoreError('invalid-edit', 'Choose an existing score measure.');
  if (offset.compare(0) < 0 || offset.compare(measure.span) > 0)
    throw new ScoreError('invalid-edit', 'Choose a declaration position within the measure.');
  const context = contextAt(measure, offset, staff);
  if (!Number.isSafeInteger(staff) || staff < 1 || staff > context.staffCount)
    throw new ScoreError('invalid-edit', 'Choose an existing score staff.');
  const setup = measure.contexts.findLast(c => c.at.compare(offset) <= 0)!.staffSetups.get(staff);
  const partClef = context.partTranspose?.clef;
  if (context.clef !== 'TAB' && !(partClef && childText(partClef, 'sign') === 'TAB') &&
    !setup?.capoDeclared && !setup?.pitches?.some(Boolean))
    throw new ScoreError('invalid-edit', 'Choose a staff with string tuning or a TAB clef.');

  const previous = measure.contexts.findLast(c => c.at.compare(offset) < 0) ?? measure.contexts[0]!;
  let width = previous.staffSetups.get(staff)?.raw.length ?? 5;
  const tunings = new Map<number, Element[]>(), capos: Element[][] = [];
  let lastDetails: Element | undefined;
  for (const entry of measure.entries) {
    const { node } = entry;
    if (!entry.before.equals(offset) || node.nodeType !== 1 || node.namespaceURI !== measure.element.namespaceURI || node.localName !== 'attributes') continue;
    for (const details of childElements(node, 'staff-details')) {
      if (Number(details.getAttribute('number') ?? 1) !== staff) continue;
      lastDetails = details;
      const lines = Number(childText(details, 'staff-lines') ?? width);
      if (lines !== width || resetsStaffTuning(details)) tunings.clear();
      width = lines;
      for (const element of childElements(details, 'staff-tuning')) {
        const string = width + 1 - Number(element.getAttribute('line') ?? 1);
        const local = tunings.get(string) ?? [];
        local.push(element);
        tunings.set(string, local);
      }
      const group = childElements(details, 'capo');
      if (group.length) capos.push(group);
    }
  }
  return { measure, offset, lines: setup?.raw.length ?? 5, setup, tunings, capos, lastDetails };
}
