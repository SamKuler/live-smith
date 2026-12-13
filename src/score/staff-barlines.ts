import Fraction from 'fraction.js';
import type { indexMusicXml } from './index.js';
import { completeMeterDuration } from './measure-declarations.js';
import { measureKey, measureTimeline } from './measure-timeline.js';
import { independentMeterPhase, staffMeterPosition } from './meter-scope.js';
import { ScoreError } from './types.js';

export interface StaffBarlines {
  /** Interior cuts in quarter notes from the shared start of this measure. */
  offsets: Fraction[];
  hideRight: boolean;
}

type Index = Pick<ReturnType<typeof indexMusicXml>, 'measures' | 'declarations'>;
interface Cycle { next: Fraction; period: Fraction }
interface Change { staff: number | null; offset: string; cycle?: Cycle }

/** A staff keeps its own downbeats across native measures until its next effective time declaration. */
export function staffBarlines(index: Index, timeline = measureTimeline(index)) {
  const result = new Map<string, Map<number, StaffBarlines>>();
  if (!index.declarations.some(({ view }) => view.kind === 'time-signature' && view.value?.independentBarlines)) return result;

  const changes = new Map<string, Change[]>();
  for (const { view, element } of index.declarations) {
    if (view.kind !== 'time-signature') continue;
    const { partId, measureIndex, offset, staff } = staffMeterPosition(timeline, view);
    const key = measureKey(partId, measureIndex), events = changes.get(key) ?? [];
    const event: Change = { staff, offset };
    if (view.value?.independentBarlines) {
      const period = completeMeterDuration(element)!;
      const phase = independentMeterPhase(element)!.mod(period);
      event.cycle = { next: timeline.sharedStarts.get(key)!.add(offset).add(period).sub(phase), period };
    }
    events.push(event);
    changes.set(key, events);
  }
  const active = new Map<number, Cycle>();
  for (const measure of index.measures) {
    const { partId, measureIndex } = measure;
    if (measureIndex === 0) active.clear();
    const key = measureKey(partId, measureIndex), events = changes.get(key) ?? [];
    const staves = new Set(active.keys());
    for (const event of events) if (event.cycle) staves.add(event.staff!);
    if (!staves.size) continue;

    const left = timeline.start(measure), right = timeline.rightBoundary(measure);
    const rows = new Map<number, StaffBarlines>();
    for (const staff of staves) {
      // Last applicable declaration wins across rewound voices and shared/staff overrides at a beat.
      const effective = new Map<string, Cycle | undefined>();
      for (const event of events) if (event.staff === null || event.staff === staff) effective.set(event.offset, event.cycle);
      let cycle = active.get(staff);
      const offsets: Fraction[] = [];
      function emitBefore(stop: Fraction) {
        while (cycle && cycle.next.compare(stop) < 0) {
          if (offsets.length >= 4096) throw new ScoreError('invalid-edit', 'The meter exceeds the rhythm editing budget.');
          offsets.push(cycle.next.sub(left));
          cycle.next = cycle.next.add(cycle.period);
        }
      }
      for (const [offset, replacement] of effective) {
        if (!cycle && !replacement) continue;
        const at = left.add(offset);
        emitBefore(at);
        if (at.equals(left)) {
          const previous = result.get(measureKey(partId, measureIndex - 1))?.get(staff);
          if (previous) previous.hideRight = false;
        } else if (at.compare(right) < 0) offsets.push(at.sub(left));
        cycle = replacement;
      }
      if (cycle) active.set(staff, cycle);
      else active.delete(staff);
      emitBefore(right);
      const coincident = cycle?.next.equals(right);
      if (cycle && coincident) cycle.next = cycle.next.add(cycle.period);
      const hideRight = !!cycle && !coincident && !left.equals(right) && timeline.measureMap.has(measureKey(partId, measureIndex + 1));
      if (offsets.length || cycle) rows.set(staff, { offsets, hideRight });
    }
    if (rows.size) result.set(key, rows);
  }
  return result;
}
