import type { OccurrenceVisit } from './occurrence-playback.js';
import type { writtenWindow, WrittenWindowMeasure } from './project-written-window.js';
import { repeatWrittenControls, bindWrittenChannels, writtenControls, type WrittenChannelSource } from './project-written-controls.js';
import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import type { IndexedScoreMeasure } from './index.js';
import { isInstrumentChangeElement } from './instrument-change-read.js';
import { isClockMeter } from './meter-scope.js';
import { declarationCopy, measureDeclarations, completeMeterDuration, bindInheritedSetup, projectXmlReferences, restoreMeasureDefaults, restoreStaffEntry, writtenStaffDetails, writeMeasureSetup } from './measure-declarations.js';
import { measureKey, type MeasureTimeline } from './measure-timeline.js';
import { stripTie, type TieEdge } from './note-ties.js';
import { decimalText } from './rhythm-time.js';
import { movement, setInitialDivisions } from './rhythm-xml.js';
import { appendElement, childElements } from './xml.js';
import { ScoreError } from './types.js';

export interface PlacedPart {
  visit: OccurrenceVisit;
  continuation?: true;
  channelSource: WrittenChannelSource;
  element: Element;
  measures: IndexedScoreMeasure[];
  clock: MeasureTimeline;
  at: Fraction;
  window?: { sourceClock: MeasureTimeline; ties: Record<TieEdge,Map<string,Element>> } & Pick<ReturnType<typeof writtenWindow>,'positions'|'spaces'|'slices'>;
  playbackSpan?: Fraction;
  address(id: string): string;
}

function spacer(part: Element, after: IndexedScoreMeasure, duration: Fraction, controlling: boolean, opening: IndexedScoreMeasure[] | undefined, barline: boolean, address: (id: string) => string) {
  const gap = appendElement(part, 'measure'); gap.setAttribute('number', ''); gap.setAttribute('implicit', 'yes');
  if (!controlling) gap.setAttribute('non-controlling', 'yes');
  const divisions = new Fraction(duration.d);
  setInitialDivisions(gap, divisions);
  const inherited: Element[] = [];
  if (opening) {
    const attributes = childElements(gap, 'attributes')[0]!;
    for (const value of measureDeclarations(opening, 0, true).values.values()) {
      if (!['time', 'staves', 'clef', 'staff-details'].includes(value.localName!) || isInstrumentChangeElement(value)) continue;
      const copy = value.cloneNode(true) as Element;
      for (const node of [copy, ...Array.from(copy.getElementsByTagName('*'))]) {
        projectXmlReferences(node, address);
        const id = node.getAttribute('id');
        if (id) node.setAttribute('id', address(id));
      }
      inherited.push(copy);
      attributes.appendChild(copy);
    }
  }
  movement(gap, null, new Fraction(0), duration, divisions);
  appendElement(appendElement(gap, 'attributes'), 'divisions', decimalText(after.divisions));
  appendElement(appendElement(gap, 'barline'), 'bar-style', barline ? 'regular' : 'none');
  return {inherited,gap};
}

/** Use the conductor's written bars through its ending, then continue its last complete meter. */
function gapBarlines(reference: { measures: IndexedScoreMeasure[]; clock: MeasureTimeline }, parts: PlacedPart[], end: Fraction) {
  const firstPart = reference.measures[0]?.partId, measures = reference.measures.filter(m => m.partId === firstPart);
  if (!measures.length) return [];
  const meters = new Set(parts.flatMap(part => part.measures.map(m => JSON.stringify(m.meterGroups))));
  const final = measureDeclarations(measures, measures.length, false).clockTime, period = completeMeterDuration(final);
  if (meters.size !== 1 || !period || period.compare(0) <= 0) return [];
  const times = new Map<string, Fraction>();
  for (const measure of measures) {
    const at = reference.clock.start(measure); times.set(at.toFraction(), at);
  }
  const last = measures.at(-1)!, tail = reference.clock.start(last).add(last.span);
  if (end.sub(tail).div(period).compare(4096) > 0) throw new ScoreError('invalid-edit', 'The arrangement exceeds 4096 additional written bars.');
  for (let at = tail; at.compare(end) <= 0; at = at.add(period)) times.set(at.toFraction(), at);
  return [...times.values()].sort((a,b) => a.compare(b));
}

function suppressRepeatedSetup(measure: Element, initial: ReturnType<typeof measureDeclarations>, previous: ReturnType<typeof measureDeclarations>, openingSpacer = false) {
  // A repeated shared signature still needs printing when it ends a staff override.
  const restoresStaff = [...previous.values].some(([key, value]) => value.localName === 'time' && value.hasAttribute('number') &&
    Number(value.getAttribute('number')) <= initial.staves && !initial.values.has(key));
  for (const entry of childElements(measure)) {
    if (['note', 'forward', 'backup'].includes(entry.localName!)) break;
    if (entry.localName !== 'attributes') continue;
    // A leading spacer carries the original clef. At later cuts only the generated entry copy is redundant.
    for (const clef of childElements(entry, 'clef')) {
      if (!openingSpacer && clef.hasAttribute('id')) continue;
      const prior = previous.values.get('clef:' + (clef.getAttribute('number') ?? '1'));
      if (prior && !isInstrumentChangeElement(prior) && declarationCopy(prior).isEqualNode(declarationCopy(clef))) entry.removeChild(clef);
    }
    for (const time of childElements(entry, 'time')) {
      if (isClockMeter(time) || restoresStaff && !time.hasAttribute('number')) continue;
      const from = previous.values.get('time:' + Number(time.getAttribute('number') ?? 0));
      if (from && declarationCopy(from).isEqualNode(declarationCopy(time))) time.setAttribute('print-object', 'no');
    }
  }
}

/** At a new take the source re-enters with its own initial staff and reading context. */
function reenter(measure: Element, source: IndexedScoreMeasure[], previous: IndexedScoreMeasure[]) {
  const initial = measureDeclarations(source, 0, true), end = measureDeclarations(previous, previous.length, false);
  suppressRepeatedSetup(measure, initial, end);
  const attrs = measure.ownerDocument!.createElementNS(measure.namespaceURI, 'attributes');
  appendElement(attrs, 'divisions', decimalText(source[0]!.divisions));
  restoreMeasureDefaults(attrs,end,initial);
  restoreStaffEntry(attrs, previous.at(-1)!.contexts.at(-1)!.staffSetups, writtenStaffDetails(source[0]!, true));
  measure.insertBefore(attrs, childElements(measure).find(value => !['print', 'bookmark', 'link'].includes(value.localName!)) ?? null);
  writeMeasureSetup(attrs,childElements(attrs));
}

/** Project beats and source measure numbers belong to distinct clocks when several takes share a staff. */
export function placeProjectMeasures(parts: PlacedPart[], reference: { measures: IndexedScoreMeasure[]; clock: MeasureTimeline }, channelResets: Set<Element>) {
  const chordTies: [Element,Element][] = [];
  function clipWindowTies(left: PlacedPart | undefined, right: PlacedPart | undefined, connected: boolean) {
    const starts = left?.window?.ties.start, stops = right?.window?.ties.stop;
    if (starts) for (const [key,note] of starts) {
      const stop = connected && stops?.get(key);
      if (!stop) stripTie(note,'start');
      else if (starts.size>1) chordTies.push([note,stop]);
    }
    if (stops) for (const [key,note] of stops) if (!connected || !starts?.has(key)) stripTie(note,'stop');
  }
  const writtenRows: {part:string; occurrence:string; index:number; at:Fraction; offset:Fraction; span:Fraction; traversal?:number}[] = [];
  const local = new Map<string, { occurrence: string; index: number; span: Fraction; includesMeasureEnd: boolean; window?: WrittenWindowMeasure }>();
  const display = new Map<string, { column: number; start: Fraction; end: Fraction; traversal?: number }[]>();
  const lanes = new Map<string, PlacedPart[]>();
  for (const part of parts) {
    const id = part.element.getAttribute('id')!, lane = lanes.get(id) ?? [];
    lane.push(part); lanes.set(id, lane);
  }
  const placements = new Map<PlacedPart,Fraction>();
  for (const lane of lanes.values()) {
    let audibleEnd=new Fraction(0), writtenEnd=new Fraction(0);
    for (const part of [...lane].sort((a,b)=>a.at.compare(b.at))) {
      if (part.at.compare(audibleEnd)<0) throw new ScoreError('invalid-edit', 'These occurrences overlap on one staff. Choose another beat or a separate staff.');
      audibleEnd=part.at.add(part.playbackSpan??part.clock.scoreEnd);
      // Consecutive slices share the written clock. Made grace time already sounds at the cut.
      const at=part.continuation || part.at.compare(writtenEnd)<0 ? writtenEnd : part.at;
      placements.set(part,at); writtenEnd=at.add(part.clock.scoreEnd);
    }
  }
  const common = new Set<string>();
  for (const [i, lane] of [...lanes.values()].entries()) {
    const anchors = new Set<string>(), multiple = new Set<string>();
    for (const part of lane) for (const m of part.measures) if (m.element.getAttribute('non-controlling') !== 'yes') {
      const at = placements.get(part)!.add(part.clock.start(m)).toFraction();
      if (anchors.has(at)) multiple.add(at); anchors.add(at);
    }
    for (const point of multiple) anchors.delete(point);
    if (!i) for (const point of anchors) common.add(point);
    else for (const point of common) if (!anchors.has(point)) common.delete(point);
  }
  const longest = parts.reduce<MeasureTimeline | undefined>((clock, part) => !clock || part.clock.groups.length > clock.groups.length ? part.clock : clock, undefined);
  const unchanged = lanes.size === parts.length && parts.every(part => placements.get(part)!.equals(0) && part.clock.groups.every((group, i) => {
    const matching = longest!.groups[i]!;
    return matching.start.equals(group.start) && matching.end.equals(group.end);
  }));
  const scoreEnd = parts.reduce((end, item) => {
    const finish = placements.get(item)!.add(item.clock.scoreEnd); return end.compare(finish) < 0 ? finish : end;
  }, new Fraction(0));
  const grid = unchanged ? [] : gapBarlines(reference, parts, scoreEnd);
  const gridKeys = new Set(grid.map(at => at.toFraction()));
  const nativeMeasures = new Map(parts.map(part => [part, childElements(part.element, 'measure')]));
  const spacerBeats=new Map<Element,Fraction>();
  const spacers = new Map<string, Element[]>();
  for (const [id, lane] of lanes) {
    const destination = lane[0]!.element;
    let cursor = new Fraction(0), column = 0;
    let gridIndex = 0, lastControlAt:Fraction|undefined;
    function fill(until: Fraction, next: IndexedScoreMeasure, opening?: IndexedScoreMeasure[]) {
      while (gridIndex < grid.length && grid[gridIndex]!.compare(cursor) <= 0) gridIndex++;
      while (cursor.compare(until) < 0) {
        const line = grid[gridIndex], boundary = line && line.compare(until) <= 0 ? line : until;
        const controlling=!column || common.has(cursor.toFraction()) && !lastControlAt?.equals(cursor);
        const {inherited,gap} = spacer(destination, next, boundary.sub(cursor), controlling, !column ? opening : undefined, gridKeys.has(boundary.toFraction()) || boundary.equals(scoreEnd), ordered[0]!.address);
        spacerBeats.set(gap,cursor);
        if (controlling) lastControlAt=cursor;
        if (inherited.length) {
          const occurrence = ordered[0]!.visit.id, copies = spacers.get(occurrence) ?? [];
          copies.push(...inherited); spacers.set(occurrence, copies);
        }
        column++; cursor = boundary;
        if (line?.equals(boundary)) gridIndex++;
      }
    }
    const ordered = [...lane].sort((a,b)=>a.at.compare(b.at));
    let historyStart = 0;
    for (const [ordinal, part] of ordered.entries()) {
      const copies = nativeMeasures.get(part)!, previous = ordered[ordinal-1];
      const before = previous?.window?.slices.at(-1);
      const continuous = part.continuation && before && before.traversal === part.window?.slices[0]?.traversal;
      clipWindowTies(previous,part,!!continuous && placements.get(part)!.equals(cursor));
      if (previous && !continuous) {
        const last=previous.measures.at(-1)!, entry=last.entries.at(-1);
        const controls = (placement:PlacedPart) => writtenControls(placement.measures, placement.clock).filter(control => !control.alternate);
        const history = ordered.slice(historyStart,ordinal).flatMap(placement => controls(placement)
          .map(control => ({...control,at:placements.get(placement)!.add(control.at)})));
        const origin = placements.get(previous)!;
        const release = history.reduce((end, control) => control.at.compare(end) > 0 ? control.at : end,
          origin.add(previous.clock.scoreEnd));
        repeatWrittenControls(previous.element,copies[0]!,nativeMeasures.get(previous)!,{
          cursor:entry?.after??new Fraction(0), end:release.sub(origin).sub(previous.clock.start(last)), divisions:entry?.divisions??last.divisions,
        }, { previous:history, opening:controls(part), at:new Fraction(0), address:previous.address, channelResets, performedPedals:!!part.continuation });
        historyStart = ordinal;
      }
      for (const source of part.measures) {
        const copy = copies[source.measureIndex]!, start = placements.get(part)!.add(part.clock.start(source));
        if (!unchanged) {
          if (start.compare(cursor) > 0) {
            const opening = !column && !source.measureIndex;
            fill(start, source, part.measures);
            if (opening) {
              const declarations = measureDeclarations(part.measures, 0, true);
              suppressRepeatedSetup(copy, declarations, declarations, true);
              const spacerState = source.contexts.findLast(context => context.at.equals(0))!.staffSetups;
              const setup = copy.ownerDocument!.createElementNS(copy.namespaceURI, 'attributes');
              restoreStaffEntry(setup, spacerState, writtenStaffDetails(source, true));
              if (setup.firstChild) copy.insertBefore(setup, childElements(copy).find(value => !['print','bookmark','link'].includes(value.localName!)) ?? null);
            }
          }
          if (previous && !source.measureIndex) reenter(copy, part.measures, previous.measures);
          if (column && !common.has(start.toFraction())) copy.setAttribute('non-controlling', 'yes');
          else if (!column) copy.removeAttribute('non-controlling');
          if (copy.getAttribute('non-controlling')!=='yes') lastControlAt=start;
          destination.appendChild(copy);
        }
        const origin = part.window?.positions.get(source.element);
        if (!part.window || origin) {
          const index = origin?.index ?? source.measureIndex, offset = origin?.offset ?? new Fraction(0);
          const key = JSON.stringify([part.visit.id, id, index]), views = display.get(key) ?? [];
          const end = offset.add(source.span);
          const includesMeasureEnd = !part.window || end.equals(part.window.sourceClock.measureMap.get(measureKey(source.partId,index))!.span);
          views.push({ column, start:offset, end, ...(origin ? { traversal:origin.traversal } : {}) });
          display.set(key, views);
          writtenRows.push({part:id,occurrence:part.visit.id,index,at:start,offset,span:source.span,...(origin ? {traversal:origin.traversal} : {})});
          local.set(measureKey(id, column), { occurrence: part.visit.id, index, span: source.span, includesMeasureEnd, ...(origin ? { window:origin } : {}) });
        }
        column++;
        cursor = start.add(source.span);
      }
    }
    clipWindowTies(ordered.at(-1),undefined,false);
    if (!unchanged && cursor.compare(scoreEnd) < 0) fill(scoreEnd, ordered.at(-1)!.measures.at(-1)!);
  }
  if (channelResets.size) bindWrittenChannels(parts[0]!.element.ownerDocument!.documentElement!,
    new Map([...lanes].map(([id,lane]) => [id,lane[0]!.channelSource])),channelResets);
  for (const [occurrence, copies] of spacers) {
    const retained = parts.filter(part => part.visit.id === occurrence).flatMap(part => nativeMeasures.get(part)!);
    bindInheritedSetup(copies, retained, parts[0]!.element.ownerDocument!.documentElement!);
  }
  return {
    writtenRows, chordTies,
    *referenceBodies() {
      for (const part of parts) {
        const measures = nativeMeasures.get(part)!;
        for (const source of part.measures) yield { root: measures[source.measureIndex]!, occurrenceId: part.visit.id,
          traversal: part.window?.positions.get(source.element)?.traversal };
      }
      for (const [occurrenceId, copies] of spacers) {
        const part = parts.find(part => part.visit.id === occurrenceId)!;
        const traversal = part.window?.positions.values().next().value?.traversal;
        for (const root of copies) yield { root, occurrenceId, traversal };
      }
    },
    *layoutPlacements() {
      for (const [part,elements] of nativeMeasures) yield {part,elements,start:placements.get(part)!};
    },
    spacerBeats,
    placement(part:PlacedPart) { return placements.get(part)!; },
    local(part: string, index: number) {
      const result = local.get(measureKey(part, index));
      if (!result) throw new ScoreError('invalid-edit', 'Choose a measure within the score occurrence.');
      return result;
    },
    display(occurrence: string, part: string, index: number, offset: string, traversal?: number, includeEnd = true) {
      const at = new Fraction(offset);
      const candidates = (display.get(JSON.stringify([occurrence, part, index])) ?? [])
        .filter(item => at.compare(item.start) >= 0 && (at.compare(item.end) < 0 || includeEnd && at.equals(item.end)));
      const match = traversal === undefined ? candidates[0] : candidates.find(value => value.traversal === traversal);
      return match && { measureIndex:match.column, offset:at.sub(match.start).toFraction() };
    },
  };
}
