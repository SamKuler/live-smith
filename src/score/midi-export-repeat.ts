import { unsupportedPlayback } from './playback-diagnostic.js';
import type { MeasureTimeline } from './measure-timeline.js';
import { childElements, child } from './xml.js';
import { uiMessage, type UiMessageDescriptor } from '../i18n/ui-message.js';
import { ScoreError } from './types.js';
import { throwIfAborted } from '../runtime/host.js';

const unsupported = (message: string | UiMessageDescriptor): never => { throw new ScoreError('unsupported-musicxml', message); };
interface Mark { forward: boolean; times?: number; ending?: number[]; endingEnd: boolean }
/** A finite measure itinerary shared by every part, including alternate endings. */
export function playbackIntervals(timeline: MeasureTimeline, signal?: AbortSignal): { intervalIndex: number; pass: number }[] {
  const count = timeline.intervals.length;
  const marks: Mark[] = Array.from({ length: count }, () => ({ forward: false, endingEnd: false }));
  for (const measure of timeline.measureMap.values()) for (const barline of childElements(measure.element, 'barline')) {
    const location = barline.getAttribute('location') ?? 'right';
    const at = location==='right'?timeline.rightBoundary(measure):timeline.start(measure);
    const position = timeline.boundaryInterval(measure,location==='right'?'right':'left');
    const mark = marks[position];
    if (!mark) continue;
    const repeat = child(barline, 'repeat'), ending = child(barline, 'ending');
    if (repeat) {
        if (repeat.hasAttribute('after-jump')) unsupported(unsupportedPlayback(measure, uiMessage('repeats after a jump')));
      const location = barline.getAttribute('location') ?? 'right';
      if (repeat.getAttribute('direction') === 'forward') {
        if (location !== 'left') unsupported('MIDI export requires forward repeats at the start of a measure.');
        mark.forward = true;
      } else {
        if (location !== 'right') unsupported('MIDI export requires backward repeats at the end of a measure.');
        const times = Number(repeat.getAttribute('times') ?? '2');
        if (!Number.isSafeInteger(times) || times < 1 || times > 100000) unsupported('Repeat count exceeds the MIDI playback duration budget.');
        if (mark.times !== undefined && mark.times !== times) unsupported(uiMessage('Part {part}, measure {measure} has a conflicting repeat count at shared beat {beat}.',{part:measure.partId,measure:measure.measureIndex+1,beat:at.toFraction()}));
        mark.times = times;
      }
    }
    if (ending) {
      const type = ending.getAttribute('type');
      if (type === 'start') {
        if ((barline.getAttribute('location') ?? 'right') !== 'left') unsupported('MIDI export requires an ending to start at a measure boundary.');
        const values = [...new Set((ending.getAttribute('number') ?? '').split(',').map(value => Number(value.trim())))].sort((a,b)=>a-b);
        if (!values.length || values.some(value => !Number.isSafeInteger(value) || value < 1)) unsupported('MIDI export requires numeric alternate-ending passes.');
        if (mark.ending && JSON.stringify(mark.ending) !== JSON.stringify(values)) unsupported(uiMessage('Part {part}, measure {measure} has conflicting alternate endings at shared beat {beat}.',{part:measure.partId,measure:measure.measureIndex+1,beat:at.toFraction()}));
        mark.ending = values;
      } else mark.endingEnd = true;
    }
  }
  const result: { intervalIndex: number; pass: number }[] = [];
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
    if (include) result.push({ intervalIndex: index, pass });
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
