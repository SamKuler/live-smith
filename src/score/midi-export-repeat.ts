import type { IndexedScoreMeasure } from './index.js';
import { childElements, child } from './xml.js';
import { ScoreError } from './types.js';
import { throwIfAborted } from '../runtime/host.js';

const unsupported = (message: string): never => { throw new ScoreError('unsupported-musicxml', message); };
interface Mark { forward: boolean; times?: number; ending?: number[]; endingEnd: boolean }
/** A finite measure itinerary shared by every part, including alternate endings. */
export function playbackMeasures(measures: IndexedScoreMeasure[], count: number, signal?: AbortSignal): { index: number; pass: number }[] {
  const marks: Mark[] = Array.from({ length: count }, () => ({ forward: false, endingEnd: false }));
  for (const measure of measures) for (const barline of childElements(measure.element, 'barline')) {
    const mark = marks[measure.measureIndex]!;
    const repeat = child(barline, 'repeat'), ending = child(barline, 'ending');
    if (repeat) {
      const location = barline.getAttribute('location') ?? 'right';
      if (repeat.getAttribute('direction') === 'forward') {
        if (location !== 'left') unsupported('MIDI export requires forward repeats at the start of a measure.');
        mark.forward = true;
      } else {
        if (location !== 'right') unsupported('MIDI export requires backward repeats at the end of a measure.');
        const times = Number(repeat.getAttribute('times') ?? '2');
        if (!Number.isSafeInteger(times) || times < 1 || times > 100000) unsupported('Repeat count exceeds the MIDI playback duration budget.');
        if (mark.times !== undefined && mark.times !== times) unsupported('Parts contain conflicting repeat counts.');
        if (repeat.hasAttribute('after-jump')) unsupported('MIDI export does not yet interpret repeats after a playback jump.');
        mark.times = times;
      }
    }
    if (ending) {
      const type = ending.getAttribute('type');
      if (type === 'start') {
        if ((barline.getAttribute('location') ?? 'right') !== 'left') unsupported('MIDI export requires an ending to start at a measure boundary.');
        const values = (ending.getAttribute('number') ?? '').split(',').map(value => Number(value.trim()));
        if (!values.length || values.some(value => !Number.isSafeInteger(value) || value < 1)) unsupported('MIDI export requires numeric alternate-ending passes.');
        if (mark.ending && JSON.stringify(mark.ending) !== JSON.stringify(values)) unsupported('Parts contain conflicting alternate endings.');
        mark.ending = values;
      } else mark.endingEnd = true;
    }
  }
  const result: { index: number; pass: number }[] = [];
  const stack: { start: number; pass: number }[] = [];
  let index = 0, lastPass = 1, ending: number[] | undefined, steps = 0;
  while (index < count) {
    throwIfAborted(signal);
    if (++steps > 200000) unsupported('Expanded repeats exceed the MIDI event budget.');
    const mark = marks[index]!;
    if (mark.forward && stack.at(-1)?.start !== index) stack.push({ start: index, pass: 1 });
    if (mark.ending) ending = mark.ending;
    const frame = stack.at(-1), pass = frame?.pass ?? lastPass;
    const include = !ending || ending.includes(pass);
    if (include) result.push({ index, pass });
    if (mark.times !== undefined) {
      const current = frame ?? { start: 0, pass: 1 };
      if (!frame) stack.push(current);
      if (include && current.pass < mark.times) {
        current.pass++; lastPass = current.pass; ending = undefined; index = current.start; continue;
      }
      lastPass = current.pass; stack.pop();
    }
    if (mark.endingEnd) ending = undefined;
    index++;
  }
  if (stack.length) unsupported('A forward repeat has no closing backward repeat.');
  return result;
}
