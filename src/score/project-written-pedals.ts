import type { Element, Node } from '@xmldom/xmldom';
import Fraction from 'fraction.js';
import { indexMusicXml, type IndexedScoreMeasure } from './index.js';
import { measureKey, measureTimeline, type MeasureTimeline } from './measure-timeline.js';
import type { Instrument } from './midi-export.js';
import type { RoutedWrittenPedal, WrittenInstrumentSetup, WrittenPedalEdges } from './midi-export-mixed.js';
import { boundPartChannels, instrument, partInstruments } from './playback-instruments.js';
import { declaredInstrumentChannels } from './playback-routing.js';
import { controlOrder, pedalAttribute, writtenControls } from './project-written-controls.js';
import { decimalText } from './rhythm-time.js';
import { measureDivisions, normalizeMeasureDivisions, restoreInheritedDivisions } from './rhythm-xml.js';
import type { ScorePerformanceGroup } from './types.js';
import { appendElement, child, childElements } from './xml.js';

interface WrittenPedalBoundary { bar: Element; at: Fraction; end: boolean; phases: RoutedWrittenPedal[][]; }

function boundaryAnchor(bar: IndexedScoreMeasure, end: boolean) {
  if (end) {
    const last = bar.entries.at(-1);
    const before = childElements(bar.element, 'barline').find(node => (node.getAttribute('location') ?? 'right') === 'right') ?? null;
    return { before, cursor: last?.after ?? new Fraction(0), divisions: last?.divisions ?? bar.divisions };
  }
  const before = childElements(bar.element).find(node => !['print', 'attributes', 'bookmark', 'link'].includes(node.localName!) &&
    !(node.localName === 'barline' && node.getAttribute('location') === 'left')) ?? null;
  const entry = bar.entries.find(item => item.node === before);
  return { before, cursor: entry?.before ?? new Fraction(0), divisions: entry?.divisions ?? bar.divisions };
}

type WrittenRouteControl = ReturnType<typeof writtenControls>[number];
type Instruments = Map<string, Instrument>;
interface PedalSlot {
  instruments: Instruments;
  bar: Element;
  before: Node | null;
  offset: Fraction;
  change?: WrittenRouteControl;
}

function sameSetup(a: WrittenInstrumentSetup, b: WrittenInstrumentSetup) {
  return a.program === b.program && (a.bank ?? 0) === (b.bank ?? 0) && (a.volume ?? 100) === (b.volume ?? 100) && (a.pan ?? 64) === (b.pan ?? 64);
}

function applyRouteChange(state: Instruments, control: WrittenRouteControl, initial: Instruments, resets: ReadonlySet<Element>) {
  for (const patch of control.specs.instruments) {
    const id = patch.getAttribute('id')!, next = instrument(patch, state.get(id)!);
    if (resets.has(patch)) next.channel = initial.get(id)!.channel;
    state.set(id, next);
  }
}

function insertPedalSound(slot: PedalSlot) {
  const change = slot.change;
  if (change?.specs.pedals.length) {
    const routing = appendElement(slot.bar, 'sound');
    for (const patch of change.specs.instruments) routing.appendChild(patch);
    if (!slot.offset.equals(0)) appendElement(routing, 'offset', decimalText(slot.offset));
    slot.bar.insertBefore(routing, change.element);
    slot.before = change.element;
    delete slot.change;
  }
  const sound = appendElement(slot.bar, 'sound');
  slot.bar.insertBefore(sound, slot.before);
  return sound;
}

function writePedalSetup(slot: PedalSlot, from: Instruments, to: Instruments) {
  let sound: Element | undefined;
  for (const [id, wanted] of to) {
    const prior = from.get(id)!;
    if (prior.channel === wanted.channel && sameSetup(prior, wanted)) continue;
    sound ??= insertPedalSound(slot);
    const patch = appendElement(sound, 'midi-instrument'); patch.setAttribute('id', id);
    if (prior.channel !== wanted.channel) appendElement(patch, 'midi-channel', String(wanted.channel + 1));
    if ((prior.bank ?? 0) !== (wanted.bank ?? 0)) appendElement(patch, 'midi-bank', String((wanted.bank ?? 0) + 1));
    if (prior.program !== wanted.program) appendElement(patch, 'midi-program', String(wanted.program + 1));
    if ((prior.volume ?? 100) !== (wanted.volume ?? 100)) appendElement(patch, 'volume', String((wanted.volume ?? 100) / 1.27));
    if ((prior.pan ?? 64) !== (wanted.pan ?? 64)) appendElement(patch, 'pan', String((wanted.pan ?? 64) * 180 / 127 - 90));
  }
  if (sound && !slot.offset.equals(0)) appendElement(sound, 'offset', decimalText(slot.offset));
}

/** Keep each destination's control order while joining physical copies of one broadcast. */
function availablePedals(pending: readonly RoutedWrittenPedal[]) {
  const first = pending[0]!, blocked = new Set<number>(), available: RoutedWrittenPedal[] = [];
  for (const event of pending) {
    const route = event.port * 16 + event.channel;
    if (event.controller !== first.controller || event.value !== first.value) blocked.add(route);
    else if (!blocked.has(route)) available.push(event);
  }
  return available;
}

function physicalBroadcast(voices: Instruments, available: readonly RoutedWrittenPedal[]) {
  const remaining = available.slice(), assignment = new Map<string, RoutedWrittenPedal>();
  for (const [id, voice] of voices) {
    const index = remaining.findIndex(point => point.port === voice.port && point.channel === voice.channel);
    if (index < 0) return;
    assignment.set(id, remaining.splice(index, 1)[0]!);
  }
  if (!remaining.includes(available[0]!)) return assignment;
}

/** Assign a complete real broadcast when reaching it needs a historical channel of the instrument. */
function historicalBroadcast(voices: Instruments, available: readonly RoutedWrittenPedal[], receivers: WrittenPedalEdges['receivers']) {
  const assigned = new Map<string, RoutedWrittenPedal>();
  function place(point: RoutedWrittenPedal, seen: Set<string>): boolean {
    for (const [id, voice] of voices) {
      if (seen.has(id) || voice.port !== point.port) continue;
      if (voice.channel !== point.channel && !receivers.get(point.port * 16 + point.channel)?.has(id)) continue;
      seen.add(id);
      const prior = assigned.get(id);
      if (!prior || place(prior, seen)) { assigned.set(id, point); return true; }
    }
    return false;
  }
  for (const point of available) {
    if (!place(point, new Set()) && point === available[0]) return;
    if (assigned.size === voices.size) return assigned;
  }
}

function writePedalSequence(slots: PedalSlot[], phases: readonly RoutedWrittenPedal[][], initial: Instruments, resets: ReadonlySet<Element>,
  receivers: WrittenPedalEdges['receivers']) {
  let cursor = 0, active = slots[0]!.instruments;
  function finishSlot() {
    const next = slots[cursor + 1], slot = slots[cursor]!;
    if (active === slot.instruments) return;
    if (!next?.change) { writePedalSetup(slot, active, slot.instruments); return; }
    // The following native patch can complete a transient routing visit.
    const actual = new Map(active);
    applyRouteChange(actual, next.change, initial, resets);
    const restored = new Map(slot.instruments);
    for (const [id, value] of actual) {
      const expected = next.instruments.get(id)!;
      if (value.channel === expected.channel && sameSetup(value, expected)) restored.set(id, active.get(id)!);
    }
    writePedalSetup(slot, active, restored);
  }
  const unresolved: RoutedWrittenPedal[] = [];
  for (const phase of phases) {
    let pending = phase.slice();
    while (pending.length) {
      const event = pending[0]!, candidates = availablePedals(pending);
      let available = cursor, targets: Map<string, RoutedWrittenPedal> | undefined;
      while (available < slots.length && !(targets = physicalBroadcast(slots[available]!.instruments, candidates))) available++;
      if (targets) {
        if (available > cursor) { finishSlot(); cursor = available; active = slots[cursor]!.instruments; }
        else if (active !== slots[cursor]!.instruments) {
          writePedalSetup(slots[cursor]!, active, slots[cursor]!.instruments);
          active = slots[cursor]!.instruments;
        }
      } else {
        // Each native sound broadcasts to all active instruments of its part.
        targets = historicalBroadcast(active, candidates, receivers);
        if (!targets) { unresolved.push(pending.shift()!); continue; }
        const destination = new Map([...active].map(([id, voice]) => {
          const target = targets!.get(id)!;
          if (voice.channel === target.channel) return [id, voice] as const;
          return [id, {
            ...voice, channel: target.channel, program: target.setup.program, bank: target.setup.bank ?? 0,
            volume: target.setup.volume ?? 100, pan: target.setup.pan ?? 64
          }] as const;
        }));
        writePedalSetup(slots[cursor]!, active, destination);
        active = destination;
      }
      const slot = slots[cursor]!, sound = insertPedalSound(slot);
      sound.setAttribute(pedalAttribute(event.controller), event.value === 0 ? 'no' : event.value === 127 ? 'yes' : String(event.value / 1.27));
      if (!slot.offset.equals(0)) appendElement(sound, 'offset', decimalText(slot.offset));
      const written = new Set(targets.values());
      pending = pending.filter(point => !written.has(point));
    }
  }
  finishSlot();
  return unresolved;
}

/** Place retained physical state around the written instrument changes at each actual boundary. */
export function writeRoutedPedalBoundaries(root: Element, index: ReturnType<typeof indexMusicXml>, clock: MeasureTimeline,
  groups: readonly ScorePerformanceGroup[], parts: ReadonlyMap<string, WrittenPedalEdges>, resets: ReadonlySet<Element>,
  writtenBeat: (performed: Fraction) => Fraction | undefined) {
  const missing: { part: string; event: RoutedWrittenPedal; reason:'time'|'route' }[] = [];
  const boundaries = new Map<string, WrittenPedalBoundary[]>(), fractions = new Map<IndexedScoreMeasure, Fraction[]>();
  for (const [part, edges] of parts) {
    const times = new Map<string, { at: Fraction; end: boolean; phases: RoutedWrittenPedal[][]; }>();
    for (const phase of [edges.entry, ...edges.jumps.values(), edges.exit]) if (phase.length) {
      const at = phase[0]!.at, key = at.toFraction(), group = times.get(key) ?? { at, end: false, phases: [] };
      group.phases.push(phase);
      if (phase === edges.exit) group.end = true;
      times.set(key, group);
    }
    const placed: WrittenPedalBoundary[] = [];
    for (const group of [...times.values()].sort((a, b) => a.at.compare(b.at))) {
      const at = writtenBeat(group.at);
      const position = at && clock.locate(part, at, group.end || at.equals(clock.scoreEnd) ? 'end' : 'start');
      const bar = position?.kind === 'measure' ? position.measure : position?.before ?? position?.after;
      if (!at || !bar) {
        for (const event of group.phases.flat()) missing.push({ part, event, reason:'time' });
        continue;
      }
      placed.push({ bar: bar.element, at, end: group.end, phases: group.phases });
      const offset = at.sub(clock.start(bar));
      const anchor = boundaryAnchor(bar, group.end);
      if (!offset.sub(anchor.cursor).mul(anchor.divisions).divisible(1)) {
        const values = fractions.get(bar) ?? []; values.push(offset); fractions.set(bar, values);
      }
    }
    boundaries.set(part, placed);
  }
  if (fractions.size) {
    for (const [bar, offsets] of fractions) {
      const next = clock.measureMap.get(measureKey(bar.partId, bar.measureIndex + 1));
      if (next) restoreInheritedDivisions(next);
      normalizeMeasureDivisions(bar, measureDivisions(bar, offsets));
    }
    index = indexMusicXml(root.ownerDocument!);
    clock = measureTimeline(index);
  }
  const measures = index.measures;
  const controls = writtenControls(measures, clock).filter(control => !control.alternate && control.specs.instruments.length);
  const list = child(root, 'part-list')!;
  const changes = new Map<string, WrittenRouteControl[]>(), patches = new Map<string, Element[]>();
  for (const control of controls.sort(controlOrder)) {
    const id = control.measure.partId, route = changes.get(id) ?? [], values = patches.get(id) ?? [];
    route.push(control); changes.set(id, route);
    values.push(...control.specs.instruments); patches.set(id, values);
  }
  const { channels } = declaredInstrumentChannels(list, boundPartChannels(groups), true, undefined, patches);
  const bars = new Map(measures.map(bar => [bar.element, bar]));
  for (const declaration of childElements(list, 'score-part')) {
    const part = declaration.getAttribute('id')!, route = changes.get(part) ?? [];
    const initial = new Map(partInstruments(declaration, channels).map(voice => [voice.id, voice])), active = new Map(initial);
    let next = 0;
    for (const boundary of boundaries.get(part) ?? []) {
      const bar = bars.get(boundary.bar)!, at = boundary.at, local = at.sub(clock.start(bar));
      const phase = clock.controlPhase(at, clock.intervalAt(bar, at) ?? clock.intervals.length);
      while (next < route.length && (route[next]!.at.compare(at) < 0 ||
        route[next]!.at.equals(at) && (route[next]!.phase < phase ||
          route[next]!.phase === phase && route[next]!.measure.measureIndex < bar.measureIndex))) applyRouteChange(active, route[next++]!, initial, resets);
      const anchor = boundaryAnchor(bar, boundary.end);
      const slots: PedalSlot[] = [{
        instruments: new Map(active), bar: bar.element, before: anchor.before,
        offset: local.sub(anchor.cursor).mul(anchor.divisions)
      }];
      while (next < route.length && route[next]!.at.equals(at) && route[next]!.phase === phase) {
        const change = route[next++]!, entry = change.measure.entries[change.entryIndex]!;
        const offset = at.sub(clock.start(change.measure)).sub(entry.before).mul(entry.divisions);
        if (boundary.end && slots.length === 1) Object.assign(slots[0]!, { bar: change.measure.element, before: change.element, offset });
        applyRouteChange(active, change, initial, resets);
        slots.push({ instruments: new Map(active), bar: change.measure.element, before: change.element.nextSibling, offset, change });
      }
      for (const event of writePedalSequence(slots, boundary.phases, initial, resets, parts.get(part)!.receivers)) missing.push({ part, event, reason:'route' });
    }
  }
  return missing;
}
