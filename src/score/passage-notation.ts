import { isDeepStrictEqual } from 'node:util';
import { Buffer } from 'node:buffer';
import Fraction from 'fraction.js';
import { DOMParser, type Element } from '@xmldom/xmldom';
import type { prepareTransformXml } from './event-transform-xml.js';
import { contextAt, indexMusicXml, type IndexedScoreMeasure } from './index.js';
import { nativePitchView } from './layout-pitch-interval.js';
import { retainedPassageTuplets, writePassageBeams, type PassageChordCarrier } from './passage-notation-rhythm.js';
import { measureDeclarations, writeMeasureSetup } from './measure-declarations.js';
import { measureKey, measureTimeline, type MeasureTimeline } from './measure-timeline.js';
import { measureDivisions, movement, rescaleTimedElement } from './rhythm-xml.js';
import { copyDisplayDirection, copyPassageField } from './passage-notation-fields.js';
import { appendElement, child, childElements, parseMusicXml, serializeMusicXml, xmlAddressOwners } from './xml.js';
import { appendOrderedNoteChild } from './score-xml-structure.js';
import { PASSAGE_NOTATION_BYTES } from './passage-preview-limits.js';

const maxSegments = 256,
  maxMeasures = 32,
  maxStaffMeasures = 64,
  maxBeats = 128;
const staffCount = (bar: IndexedScoreMeasure) => bar.contexts.reduce((max, c) => Math.max(max, c.staffCount), 1);

/** Each in-bar meter change cuts the engraved column across all visible staves. */
function withinDisplayBudget(index: ReturnType<typeof indexMusicXml>, clock: MeasureTimeline) {
  if (
    !index.notes.size ||
    index.notes.size > maxSegments ||
    clock.groups.length > maxMeasures ||
    clock.scoreEnd.compare(maxBeats) > 0
  )
    return false;
  const columns = new Map<number, { staves: number; cuts: Set<string> }>();
  let cost = 0;
  for (const bar of index.measures) {
    const column = columns.get(bar.measureIndex) ?? { staves: 0, cuts: new Set<string>() };
    cost -= column.staves * (1 + column.cuts.size);
    column.staves += staffCount(bar);
    for (const { node, before } of bar.entries)
      if (
        node.nodeType === 1 &&
        node.localName === 'attributes' &&
        child(node, 'time') &&
        before.compare(0) > 0 &&
        before.compare(bar.span) < 0
      )
        column.cuts.add(before.toFraction());
    cost += column.staves * (1 + column.cuts.size);
    if (cost > maxStaffMeasures) return false;
    columns.set(bar.measureIndex, column);
  }
  return true;
}

/** Project selected clipboard copies into their native measure and declaration context. */
export function capturePassageNotation(
  index: ReturnType<typeof indexMusicXml>,
  clock: MeasureTimeline,
  copies: ReturnType<typeof prepareTransformXml>,
  parts: ReadonlyMap<string, string>,
  declarations: readonly { id: string; instruments: string[] }[],
  marks: ReadonlyMap<Element, Element>
): string | undefined {
  if (copies.noteCopies.size > maxSegments) return;
  const selected = [...copies.noteCopies.keys()].map((id) => index.notes.get(id)!);
  if (selected.some((note) => note.clef === 'TAB' && note.view.kind === 'pitched' && !note.view.tab)) return;
  const groupOf = (note: (typeof selected)[number]) =>
    clock.groupIndex(clock.measureMap.get(measureKey(note.view.partId, note.view.measureIndex))!);
  const first = Math.min(...selected.map(groupOf)),
    last = Math.max(...selected.map(groupOf));
  if (last - first + 1 > maxMeasures || clock.groups[last]!.end.sub(clock.groups[first]!.start).compare(maxBeats) > 0) return;
  const out = parseMusicXml('<score-partwise><part-list/></score-partwise>'),
    root = out.documentElement!,
    list = child(root, 'part-list')!;
  if (nativePitchView(selected[0]!.element.ownerDocument!.documentElement!) === 'concert') {
    const defaults = out.createElement('defaults');
    root.insertBefore(defaults, list);
    appendElement(defaults, 'concert-score');
  }
  const brackets = retainedPassageTuplets(index.notes.values(), copies.elementCopies, copies.noteCopies);
  if (!brackets) return;
  const fixed = new Set(copies.fixedRelations.flatMap((r) => r.fixed.map((f) => f.element)));
  const chords = new Map<string, typeof selected>();
  for (const note of selected) {
    const group = chords.get(note.chordLeaderId) ?? [];
    group.push(note);
    chords.set(note.chordLeaderId, group);
  }
  const written = new Map<string, PassageChordCarrier>();
  const nativeBars = new Map<Element, IndexedScoreMeasure>();
  const directions = index.annotations.directions.filter(({ element }) => marks.has(element));
  let staffBars = 0;
  let barBoundaries: string[] | undefined;
  for (const def of index.view.parts) {
    const local = parts.get(def.id);
    if (!local) continue;
    const declaration = appendElement(list, 'score-part');
    declaration.setAttribute('id', local);
    appendElement(declaration, 'part-name', def.name);
    const used = new Set(
      selected
        .filter((n) => n.view.partId === def.id)
        .flatMap((n) => childElements(copies.noteCopies.get(n.view.id)!, 'instrument').map((e) => e.getAttribute('id')))
    );
    for (const xml of declarations.find((d) => d.id === local)!.instruments) {
      const instrument = new DOMParser().parseFromString(xml, 'application/xml').documentElement!;
      if (instrument.localName === 'score-instrument' && used.has(instrument.getAttribute('id')))
        copyPassageField(declaration, instrument);
    }
    const part = appendElement(root, 'part');
    part.setAttribute('id', local);
    const bars = index.measures.filter((m) => m.partId === def.id),
      kept = bars.filter((m) => clock.groupIndex(m) >= first && clock.groupIndex(m) <= last);
    // A common bar grid keeps OSMD from inserting extra columns or bars for absent parts.
    if (!kept.length || clock.groupIndex(kept[0]!) !== first || clock.groupIndex(kept.at(-1)!) !== last) return;
    const boundaries = kept.map((bar) => clock.start(bar).toFraction());
    if (barBoundaries && (barBoundaries.length !== boundaries.length || boundaries.some((at, i) => at !== barBoundaries![i])))
      return;
    barBoundaries = boundaries;
    // A mark at the cut can belong to the adjoining measure, e.g. a wedge ending on the next downbeat.
    const printed = new Map<number, { offset: Fraction; mark: Element }[]>();
    for (const { element, measure, view } of directions) {
      if (measure.partId !== def.id) continue;
      const group = clock.groupIndex(measure);
      const bar = group < first ? kept[0]! : group > last ? kept.at(-1)! : measure;
      const offset = clock.start(measure).add(view.position.offset).sub(clock.start(bar));
      if (offset.compare(0) < 0 || offset.compare(bar.span) > 0) return;
      const entries = printed.get(bar.measureIndex) ?? [];
      entries.push({ offset, mark: marks.get(element)! });
      printed.set(bar.measureIndex, entries);
    }
    for (const [i, bar] of kept.entries()) {
      staffBars += staffCount(bar);
      if (staffBars > maxStaffMeasures) return;
      const measure = appendElement(part, 'measure');
      nativeBars.set(measure, bar);
      for (const name of ['number', 'implicit', 'non-controlling'])
        if (bar.element.hasAttribute(name)) measure.setAttribute(name, bar.element.getAttribute(name)!);
      const setup = appendElement(measure, 'attributes');
      let cursor = new Fraction(0);
      const span = bar.span;
      const marksInBar = printed.get(bar.measureIndex) ?? [];
      const divisions = measureDivisions(bar, marksInBar.map(({ offset }) => offset));
      if (divisions.compare(Number.MAX_SAFE_INTEGER) > 0) return;
      appendElement(setup, 'divisions', divisions.toFraction());
      const opening = out.createElement('attributes');
      if (!i) {
        const inherited = measureDeclarations(bars, bar.measureIndex, true).values;
        for (const field of inherited.values()) copyPassageField(opening, field);
      }
      const move = (at: Fraction) => {
        movement(measure, null, cursor, at, divisions);
        cursor = at;
      };
      for (const { offset, mark } of marksInBar) copyDisplayDirection(measure, mark, offset.mul(divisions).toFraction());
      for (const entry of bar.entries) {
        if (entry.node.nodeType !== 1) continue;
        const node = entry.node as Element;
        if (node.namespaceURI) continue;
        if (node.localName === 'attributes') {
          const attr = out.createElement('attributes');
          for (const field of childElements(node)) {
            if (field.localName === 'divisions') continue;
            if (entry.before.equals(0)) {
              if (
                i ||
                field.localName === 'part-symbol' ||
                (field.localName === 'clef' && field.getAttribute('additional') === 'yes')
              ) {
                copyPassageField(opening, field);
              }
            } else copyPassageField(attr, field);
          }
          if (attr.firstChild) {
            move(entry.before);
            measure.appendChild(attr);
          }
        } else if (node.localName === 'barline') {
          const marks = childElements(node)
            .map((e) => copies.elementCopies.get(e))
            .filter((e) => e && fixed.has(e));
          if (marks.length) {
            move(entry.before);
            const line = appendElement(measure, 'barline');
            if (node.hasAttribute('location')) line.setAttribute('location', node.getAttribute('location')!);
            for (const mark of marks) copyPassageField(line, mark!);
          }
        } else if (node.localName === 'note') {
          const id = node.getAttribute('id')!;
          if (!copies.noteCopies.has(id)) continue;
          const source = index.notes.get(id)!,
            leader = source.chordLeaderId;
          if (written.has(leader)) continue;
          move(new Fraction(source.view.at).sub(bar.start));
          const members = chords.get(leader)!.sort((a, b) => new Fraction(b.view.duration).compare(a.view.duration));
          for (const member of members) {
            const copied = copies.noteCopies.get(member.view.id)!;
            for (const column of copies.figuredBassCopies.get(copied) ?? []) {
              const figure = copyPassageField(measure, column.element, true)!;
              rescaleTimedElement(figure, column.divisions, divisions);
            }
          }
          for (const [j, member] of members.entries()) {
            const note = copyPassageField(measure, copies.noteCopies.get(member.view.id)!, true, brackets.retained)!,
              chord = child(note, 'chord');
            if (!j && chord) note.removeChild(chord);
            else if (j && !chord) appendOrderedNoteChild(note, 'chord');
            const duration = new Fraction(member.view.duration);
            rescaleTimedElement(note, new Fraction(member.divisions), divisions);
            if (!j) {
              cursor = cursor.add(duration);
              written.set(leader, { element: note, source: member });
            }
          }
        }
      }
      writeMeasureSetup(setup, childElements(opening));
      move(span);
    }
  }
  const matchesBeams = writePassageBeams([...index.notes.values()], written);
  const xml = serializeMusicXml(out);
  if (Buffer.byteLength(xml) > PASSAGE_NOTATION_BYTES) return;
  const projected = indexMusicXml(out);
  const projectedClock = measureTimeline(projected);
  if (
    !withinDisplayBudget(projected, projectedClock) ||
    !validDisplaySetup(root, projected) ||
    !brackets.matches(projected.notes.values()) ||
    !matchesBeams([...projected.notes.values()])
  )
    return;
  const origin = clock.groups[first]!.start;
  for (const bar of projected.measures) {
    const native = nativeBars.get(bar.element)!;
    if (!bar.span.equals(native.span) || !projectedClock.start(bar).equals(clock.start(native).sub(origin))) return;
  }
  for (const original of selected) {
    const note = projected.notes.get(copies.noteCopies.get(original.view.id)!.getAttribute('id')!)!;
    const src = clock.measureMap.get(measureKey(original.view.partId, original.view.measureIndex))!;
    const bar = projectedClock.measureMap.get(measureKey(note.view.partId, note.view.measureIndex))!;
    if (
      !clock
        .at(src, new Fraction(original.view.at))
        .sub(clock.groups[first]!.start)
        .equals(projectedClock.at(bar, new Fraction(note.view.at))) ||
      !new Fraction(note.view.duration).equals(original.view.duration) ||
      note.view.kind !== original.view.kind ||
      note.view.staff !== original.view.staff ||
      note.view.voice !== original.view.voice ||
      note.clef !== original.clef ||
      note.transpose !== original.transpose ||
      note.transposeDiatonic !== original.transposeDiatonic ||
      !isDeepStrictEqual(note.tuning, original.tuning) ||
      !isDeepStrictEqual(note.view.pitch, original.view.pitch) ||
      !isDeepStrictEqual(note.view.tab, original.view.tab)
    )
      return;
  }
  return xml;
}

function validDisplaySetup(root: Element, index: ReturnType<typeof indexMusicXml>) {
  for (const { measure, view, before } of index.annotations.directions) {
    const { staff, voice, offset } = view.position;
    const at = new Fraction(offset);
    if (!before.equals(0) || at.compare(measure.span) > 0) return false;
    if (!view.childIds.length || (voice !== null && !voice.trim())) return false;
    if (staff !== null && (!Number.isSafeInteger(staff) || staff < 1 || staff > contextAt(measure, at, staff).staffCount)) return false;
  }
  if (index.annotations.endpoints.some(({ view }) =>
    view.kind === 'endpoint' && view.spanKind === 'wedge' && view.diagnostics.some(({ code }) => code === 'unresolved-span')
  )) return false;
  const concert = nativePitchView(root) === 'concert';
  return Array.from(root.getElementsByTagName('attributes')).every(
    (a) => !child(a, 'for-part') || (concert && !child(a, 'transpose'))
  );
}

function validInstrumentReferences(root: Element, index: ReturnType<typeof indexMusicXml>) {
  const owners = xmlAddressOwners(Array.from(root.getElementsByTagName('*')));
  for (const note of index.notes.values())
    for (const ref of childElements(note.element, 'instrument')) {
      const owner = owners.get(ref.getAttribute('id') ?? '');
      if (owner?.localName !== 'score-instrument' || owner.parentNode !== note.partDeclaration) return false;
    }
  return true;
}

/** Recheck the sealed display vocabulary before releasing bytes to the trusted browser. */
export function validatePassageNotation(xml: string): boolean {
  try {
    const parsed = parseMusicXml(xml, true),
      clean = parseMusicXml('<score-partwise/>');
    for (const node of childElements(parsed.documentElement!)) copyPassageField(clean.documentElement!, node);
    if (serializeMusicXml(clean) !== xml) return false;
    const index = indexMusicXml(clean);
    return (
      validDisplaySetup(clean.documentElement!, index) &&
      validInstrumentReferences(clean.documentElement!, index) &&
      withinDisplayBudget(index, measureTimeline(index))
    );
  } catch {
    return false;
  }
}
