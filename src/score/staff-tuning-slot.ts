import type { Element } from '@xmldom/xmldom';
import { contextAt, type indexMusicXml } from './index.js';
import { staffDetailsSlot } from './measure-declarations.js';
import { resetsStaffTuning } from './staff-tuning.js';
import type { ScoreStaffTuningPosition } from './staff-tuning-types.js';
import { ScoreError } from './types.js';
import { childElements, childText } from './xml.js';

export type TuningIndex = ReturnType<typeof indexMusicXml>;

/** Resolve declaration ownership in XML order, including blocks reached after a backup. */
export function staffTuningSlot(index: TuningIndex, position: ScoreStaffTuningPosition) {
  const { staff } = position;
  const { measure, offset, context: native, details } = staffDetailsSlot(index, position);
  const context = contextAt(measure, offset, staff);
  const setup = native.staffSetups.get(staff);
  const partClef = context.partTranspose?.clef;
  if (context.clef !== 'TAB' && !(partClef && childText(partClef, 'sign') === 'TAB') &&
    !setup?.capoDeclared && !setup?.pitches?.some(Boolean))
    throw new ScoreError('invalid-edit', 'Choose a staff with string tuning or a TAB clef.');

  const previous = measure.contexts.findLast(c => c.at.compare(offset) < 0) ?? measure.contexts[0]!;
  let width = previous.staffSetups.get(staff)?.raw.length ?? 5;
  const tunings = new Map<number, Element[]>(), capos: Element[][] = [];
  for (const block of details) {
    const lines = Number(childText(block, 'staff-lines') ?? width);
    if (lines !== width || resetsStaffTuning(block)) tunings.clear();
    width = lines;
    for (const element of childElements(block, 'staff-tuning')) {
      const string = width + 1 - Number(element.getAttribute('line') ?? 1);
      const local = tunings.get(string) ?? [];
      local.push(element);
      tunings.set(string, local);
    }
    const group = childElements(block, 'capo');
    if (group.length) capos.push(group);
  }
  return { measure, offset, lines: setup?.raw.length ?? 5, setup, tunings, capos, lastDetails: details.at(-1) };
}
