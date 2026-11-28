import type { WrittenWindowMeasure } from './project-written-window.js';
import { repeatWrittenControls, bindWrittenChannels, writtenControls, type WrittenChannelSource } from './project-written-controls.js';
import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import type { IndexedScoreMeasure } from './index.js';
import { declarationCopy, measureDeclarations, completeMeterDuration, bindInheritedSetup, projectXmlReferences, restoreStaffEntry, writtenStaffDetails, writeMeasureSetup } from './measure-declarations.js';
import { measureKey, type MeasureTimeline } from './measure-timeline.js';
import { decimalText } from './rhythm-time.js';
import { movement, setInitialDivisions } from './rhythm-xml.js';
import { appendElement, childElements } from './xml.js';
import { ScoreError, type ScoreProjectionVersion } from './types.js';

export interface PlacedPart {
  occurrence: string;
  channelSource: WrittenChannelSource;
  element: Element;
  measures: IndexedScoreMeasure[];
  clock: MeasureTimeline;
  at: Fraction;
  window?: { positions: Map<Element, WrittenWindowMeasure>; sourceClock: MeasureTimeline };
  playbackSpan?: Fraction;
  address(id: string): string;
}

function spacer(part: Element, after: IndexedScoreMeasure, duration: Fraction, controlling: boolean, opening: IndexedScoreMeasure[] | undefined, barline: boolean, version: ScoreProjectionVersion, address: (id: string) => string) {
  const gap = appendElement(part, 'measure'); gap.setAttribute('number', ''); gap.setAttribute('implicit', 'yes');
  if (!controlling) gap.setAttribute('non-controlling', 'yes');
  const divisions = new Fraction(duration.d);
  setInitialDivisions(gap, divisions);
  const inherited: Element[] = [];
  if (opening) {
    const attributes = childElements(gap, 'attributes')[0]!;
    for (const value of measureDeclarations(opening, 0, true, version).values.values()) {
      if (!['time', 'staves', 'clef', 'staff-details'].includes(value.localName!)) continue;
      const copy = version === 0 ? declarationCopy(value) : value.cloneNode(true) as Element;
      if (version >= 1) {
        for (const node of [copy, ...Array.from(copy.getElementsByTagName('*'))]) {
          projectXmlReferences(node, address);
          const id = node.getAttribute('id');
          if (id) node.setAttribute('id', address(id));
        }
        inherited.push(copy);
      }
      attributes.appendChild(copy);
    }
  }
  movement(gap, null, new Fraction(0), duration, divisions);
  appendElement(appendElement(gap, 'attributes'), 'divisions', decimalText(after.divisions));
  appendElement(appendElement(gap, 'barline'), 'bar-style', barline ? 'regular' : 'none');
  return inherited;
}

/** Use the conductor's written bars through its ending, then continue its last complete meter. */
function gapBarlines(reference: { measures: IndexedScoreMeasure[]; clock: MeasureTimeline }, parts: PlacedPart[], end: Fraction, version: ScoreProjectionVersion) {
  const firstPart = reference.measures[0]?.partId, measures = reference.measures.filter(m => m.partId === firstPart);
  if (!measures.length) return [];
  const meters = new Set(parts.flatMap(part => part.measures.map(m => JSON.stringify(m.meterGroups))));
  const final = measureDeclarations(measures, measures.length, false, version).time(1), period = completeMeterDuration(final);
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

function suppressRepeatedMeter(measure: Element, initial: ReturnType<typeof measureDeclarations>, previous: ReturnType<typeof measureDeclarations>) {
  for (const entry of childElements(measure)) {
    if (['note', 'forward', 'backup'].includes(entry.localName!)) break;
    if (entry.localName !== 'attributes') continue;
    for (const time of childElements(entry, 'time')) {
      const staff = Number(time.getAttribute('number') ?? 1), from = previous.time(staff), to = initial.time(staff);
      if (from && to && declarationCopy(from).isEqualNode(declarationCopy(to))) time.setAttribute('print-object', 'no');
    }
  }
}

/** At a new take the source re-enters with its own initial staff and reading context. */
function reenter(measure: Element, source: IndexedScoreMeasure[], previous: IndexedScoreMeasure[],historicAttributes:boolean, version: ScoreProjectionVersion) {
  const initial = measureDeclarations(source, 0, true, version), end = measureDeclarations(previous, previous.length, false, version);
  suppressRepeatedMeter(measure, initial, end);
  const attrs = measure.ownerDocument!.createElementNS(measure.namespaceURI, 'attributes');
  appendElement(attrs, 'divisions', decimalText(source[0]!.divisions));
  for (const key of new Set([...end.values.keys(), ...initial.values.keys()])) {
    const before = end.values.get(key), after = initial.values.get(key);
    if (!before || after || historicAttributes && before.localName==='for-part') continue;
    const kind = before.localName!, reset = appendElement(attrs, kind);
    if (before.hasAttribute('number')) reset.setAttribute('number', before.getAttribute('number')!);
    switch (kind) {
      case 'key': appendElement(reset, 'fifths', '0'); break;
      case 'time': appendElement(reset, 'senza-misura'); break;
      case 'staves': reset.textContent = '1'; break;
      case 'clef': appendElement(reset, 'sign', 'G'); appendElement(reset, 'line', '2'); break;
      case 'for-part': appendElement(appendElement(reset,'part-transpose'),'chromatic','0'); break;
      case 'transpose': appendElement(reset, 'diatonic', '0'); appendElement(reset, 'chromatic', '0'); break;
      case 'staff-details': appendElement(reset, 'staff-type', 'regular'); if (version === 0) appendElement(reset, 'staff-lines', '5'); break;
    }
  }
  if (version >= 1) restoreStaffEntry(attrs, previous.at(-1)!.contexts.at(-1)!.staffSetups, writtenStaffDetails(source[0]!, true), version);
  measure.insertBefore(attrs, childElements(measure).find(value => !['print', 'bookmark', 'link'].includes(value.localName!)) ?? null);
  writeMeasureSetup(attrs,childElements(attrs));
}

/** Project beats and source measure numbers belong to distinct clocks when several takes share a staff. */
export function placeProjectMeasures(parts: PlacedPart[], legacyBody: boolean, reference: { measures: IndexedScoreMeasure[]; clock: MeasureTimeline },historicAttributes=false, version: ScoreProjectionVersion = 2, channelResets = new Set<Element>()) {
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
      const at=part.at.compare(writtenEnd)<0 ? writtenEnd : part.at;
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
  const unchanged = legacyBody || lanes.size === parts.length && parts.every(part => placements.get(part)!.equals(0) && part.clock.groups.every((group, i) => {
    const matching = longest!.groups[i]!;
    return matching.start.equals(group.start) && matching.end.equals(group.end);
  }));
  const scoreEnd = parts.reduce((end, item) => {
    const finish = placements.get(item)!.add(item.clock.scoreEnd); return end.compare(finish) < 0 ? finish : end;
  }, new Fraction(0));
  const grid = unchanged ? [] : gapBarlines(reference, parts, scoreEnd, version);
  const gridKeys = new Set(grid.map(at => at.toFraction()));
  const nativeMeasures = new Map(parts.map(part => [part, childElements(part.element, 'measure')]));
  const spacers = new Map<string, Element[]>();
  for (const [id, lane] of lanes) {
    const destination = lane[0]!.element;
    let cursor = new Fraction(0), column = 0;
    let gridIndex = 0;
    function fill(until: Fraction, next: IndexedScoreMeasure, opening?: IndexedScoreMeasure[]) {
      while (gridIndex < grid.length && grid[gridIndex]!.compare(cursor) <= 0) gridIndex++;
      while (cursor.compare(until) < 0) {
        const line = grid[gridIndex], boundary = line && line.compare(until) <= 0 ? line : until;
        const inherited = spacer(destination, next, boundary.sub(cursor), !column || common.has(cursor.toFraction()), !column ? opening : undefined, gridKeys.has(boundary.toFraction()) || boundary.equals(scoreEnd), version, ordered[0]!.address);
        if (inherited.length) {
          const occurrence = ordered[0]!.occurrence, copies = spacers.get(occurrence) ?? [];
          copies.push(...inherited); spacers.set(occurrence, copies);
        }
        column++; cursor = boundary;
        if (line?.equals(boundary)) gridIndex++;
      }
    }
    const ordered = [...lane].sort((a,b)=>a.at.compare(b.at));
    for (const [ordinal, part] of ordered.entries()) {
      const copies = nativeMeasures.get(part)!, previous = ordered[ordinal-1];
      if (previous) {
        const last=previous.measures.at(-1)!, entry=last.entries.at(-1);
        const controls = (placement:PlacedPart) => writtenControls(placement.measures, placement.clock).filter(control => !control.alternate);
        repeatWrittenControls(previous.element,copies[0]!,nativeMeasures.get(previous)!,{
          cursor:entry?.after??new Fraction(0), end:previous.clock.scoreEnd.sub(previous.clock.start(last)), divisions:entry?.divisions??last.divisions,
        }, version >= 2 ? { previous:controls(previous), opening:controls(part), at:new Fraction(0), address:previous.address, channelResets } : undefined);
      }
      for (const source of part.measures) {
        const copy = copies[source.measureIndex]!, start = placements.get(part)!.add(part.clock.start(source));
        if (!unchanged) {
          if (start.compare(cursor) > 0) {
            const opening = !column && !source.measureIndex;
            fill(start, source, part.measures);
            if (opening) {
              const declarations = measureDeclarations(part.measures, 0, true, version);
              suppressRepeatedMeter(copy, declarations, declarations);
              if (version >= 1) {
                const spacerState = source.contexts.findLast(context => context.at.equals(0))!.staffSetups;
                const setup = copy.ownerDocument!.createElementNS(copy.namespaceURI, 'attributes');
                restoreStaffEntry(setup, spacerState, writtenStaffDetails(source, true), version);
                if (setup.firstChild) copy.insertBefore(setup, childElements(copy).find(value => !['print','bookmark','link'].includes(value.localName!)) ?? null);
              }
              for (const entry of childElements(copy)) {
                if (['note','forward','backup'].includes(entry.localName!)) break;
                if (entry.localName !== 'attributes') continue;
                for (const clef of childElements(entry,'clef')) {
                  const initial = declarations.values.get('clef:' + (clef.getAttribute('number') ?? '1'));
                  if (initial && declarationCopy(initial).isEqualNode(declarationCopy(clef))) entry.removeChild(clef);
                }
              }
            }
          }
          if (previous && !source.measureIndex) reenter(copy, part.measures, previous.measures,historicAttributes,version);
          if (column && !common.has(start.toFraction())) copy.setAttribute('non-controlling', 'yes');
          else if (!column) copy.removeAttribute('non-controlling');
          destination.appendChild(copy);
        }
        const origin = part.window?.positions.get(source.element);
        if (!part.window || origin) {
          const index = origin?.index ?? source.measureIndex, offset = origin?.offset ?? new Fraction(0);
          const key = JSON.stringify([part.occurrence, id, index]), views = display.get(key) ?? [];
          const end = offset.add(source.span);
          const includesMeasureEnd = !part.window || end.equals(part.window.sourceClock.measureMap.get(measureKey(source.partId,index))!.span);
          views.push({ column, start:offset, end, ...(origin ? { traversal:origin.traversal } : {}) });
          display.set(key, views);
          writtenRows.push({part:id,occurrence:part.occurrence,index,at:start,offset,span:source.span,...(origin ? {traversal:origin.traversal} : {})});
          local.set(measureKey(id, column), { occurrence: part.occurrence, index, span: source.span, includesMeasureEnd, ...(origin ? { window:origin } : {}) });
        }
        column++;
        cursor = start.add(source.span);
      }
    }
    if (!unchanged && cursor.compare(scoreEnd) < 0) fill(scoreEnd, ordered.at(-1)!.measures.at(-1)!);
  }
  if (channelResets.size) bindWrittenChannels(parts[0]!.element.ownerDocument!.documentElement!,
    new Map([...lanes].map(([id,lane]) => [id,lane[0]!.channelSource])),channelResets);
  for (const [occurrence, copies] of spacers) {
    const retained = parts.filter(part => part.occurrence === occurrence).flatMap(part => nativeMeasures.get(part)!);
    bindInheritedSetup(copies, retained, parts[0]!.element.ownerDocument!.documentElement!);
  }
  return {
    writtenRows,
    *referenceBodies() {
      for (const part of parts) {
        const measures = nativeMeasures.get(part)!;
        for (const source of part.measures) yield { root: measures[source.measureIndex]!, occurrenceId: part.occurrence,
          traversal: part.window?.positions.get(source.element)?.traversal };
      }
      for (const [occurrenceId, copies] of spacers) {
        const part = parts.find(part => part.occurrence === occurrenceId)!;
        const traversal = part.window?.positions.values().next().value?.traversal;
        for (const root of copies) yield { root, occurrenceId, traversal };
      }
    },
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
