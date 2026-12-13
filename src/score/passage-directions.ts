import { XMLSerializer, type Document, type Element } from '@xmldom/xmldom';
import Fraction from 'fraction.js';
import { assignSpanNumber } from './annotation-spans.js';
import { performancePosition } from './annotation-time.js';
import { annotationIds, directionOrder, identify } from './annotation-xml.js';
import type { ScoreClipboardFragment } from './clipboard-fragment.js';
import type { ClipboardLaneMapping } from './clipboard-paste.js';
import { midiTempoPeriod, playbackPasses } from './global-controls.js';
import { contextAt, indexMusicXml, type IndexedScoreMeasure } from './index.js';
import { isInstrumentChangeElement } from './instrument-change-read.js';
import { carryLayoutDirections } from './layout-directions.js';
import { layoutNativeStaff } from './layout-selection.js';
import { projectScopedCarriers } from './layout-selection-directions.js';
import { measureKey, type MeasureTimeline } from './measure-timeline.js';
import { copyPassageDirection } from './passage-notation-fields.js';
import { decimalText, rational } from './rhythm-time.js';
import { ensureInitialAttributes, measureDivisions, normalizeMeasureDivisions, restoreInheritedDivisions } from './rhythm-xml.js';
import { readNavigation } from './symbol-read.js';
import { ScoreError, type ScoreLayout } from './types.js';
import { appendElement, child, childElements, childText, directText, orderedChild, replaceText } from './xml.js';

export interface PassageDirection {
  lane: string;
  at: string;
  xml: string;
  sound?: { at: string; tempo?: string; dynamics?: string; passes?: number[] };
}

type Passage = Pick<ScoreClipboardFragment, 'lanes' | 'events'>;
type Interval = { start: Fraction; end: Fraction };
const marks = (direction: Element) => childElements(direction, 'direction-type').flatMap(group => childElements(group));
const invalid = (): never => { throw new ScoreError('invalid-edit', 'The score clipboard fragment is invalid.'); };

/** The open spaces between selected events never give ownership of a marking. */
function coverage(fragment: Passage) {
  const spans = new Map(fragment.lanes.map(lane => [lane.id, [] as Interval[]]));
  for (const event of fragment.events) if (!event.structural) for (const segment of event.segments) {
    const start = rational(segment.at);
    spans.get(segment.lane)!.push({ start, end: start.add(segment.duration) });
  }
  for (const [id, intervals] of spans) {
    const merged: Interval[] = [];
    for (const span of intervals.sort((a, b) => a.start.compare(b.start))) {
      const previous = merged.at(-1);
      if (!previous || previous.end.compare(span.start) < 0) merged.push(span);
      else if (previous.end.compare(span.end) < 0) previous.end = span.end;
    }
    spans.set(id, merged);
  }
  return (lane: string, at: Fraction, end?: Fraction) => spans.get(lane)?.some(span =>
    span.start.compare(at) <= 0 && (end ? span.end.compare(end) >= 0 : span.end.compare(at) > 0));
}

function validLevel(value: string, tempo: boolean) {
  return value.length <= 128 && /^\+?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(value) &&
    (tempo ? !!midiTempoPeriod(Number(value)) : Number.isFinite(Number(value)));
}

type PassageLayout = Pick<ScoreLayout, 'hiddenWords' | 'partIds' | 'partSelections'>;

/** Project marks in layout order. Notes and declarations keep their native addresses and clocks. */
export function passageDirectionIndex(index: ReturnType<typeof indexMusicXml>, layout?: PassageLayout) {
  const visible = layout?.partIds && new Set(layout.partIds);
  const filtered = visible && index.view.parts.some(part => !visible.has(part.id));
  if (!filtered && !layout?.partSelections?.length && !layout?.hiddenWords?.length) return index;
  const projected = index.measures[0]!.element.ownerDocument!.cloneNode(true) as Document;
  // Hidden words must leave the printed inventory before equivalent system text is carried.
  for (const { annotationId } of layout?.hiddenWords ?? []) {
    const word = projected.getElementById(annotationId);
    if (word?.localName === 'words') replaceText(word, '');
  }
  if (filtered) carryLayoutDirections(projected, visible);
  if (layout?.partSelections?.length) {
    const owners = indexMusicXml(projected);
    for (const selection of layout.partSelections)
      projectScopedCarriers(owners, owners.measures.filter(m => m.partId === selection.partId), selection);
    for (const {element, measure} of owners.annotations.directions) {
      const staff = child(element, 'staff');
      if (staff) {
        const native = layoutNativeStaff(layout, measure.partId, Number(directText(staff)));
        if (native !== undefined) replaceText(staff, String(native));
      }
    }
  }
  return { ...index, annotations: indexMusicXml(projected).annotations };
}

export function capturePassageDirections(index: ReturnType<typeof indexMusicXml>, clock: MeasureTimeline, anchor: Fraction,
  parts: ReadonlyMap<string, string>, fragment: Passage) {
  const display = new Map<Element, Element>(), directions: PassageDirection[] = [];
  if (!index.annotations.directions.length) return { display, directions };
  const covers = coverage(fragment), serializer = new XMLSerializer();
  const lanes = [...fragment.lanes].sort((a,b) => a.staff - b.staff || a.voice.localeCompare(b.voice));
  const candidates = new Map<Element, { at: Fraction; lanes: typeof lanes }>();
  for (const {element, view, measure} of index.annotations.directions) {
    const {partId, staff, voice} = view.position;
    const part = parts.get(partId);
    if (!part || isInstrumentChangeElement(element)) continue;
    const offset = rational(view.position.offset);
    if (offset.compare(0) < 0 || offset.compare(measure.span) > 0) continue;
    const at = clock.start(measure).add(offset).sub(anchor);
    const owners = lanes.filter(lane => lane.part === part && (staff === null || lane.staff === staff) &&
      (voice === null || lane.voice === voice) && covers(lane.id, at, at));
    if (owners.length) candidates.set(element, { at, lanes: owners });
  }

  // A hairpin keeps its native carriers only if one continuous lane owns every endpoint.
  const endpoints = new Map(index.annotations.endpoints.map(e => [e.view.id, e]));
  const wedges = new Set<Element>(), pinned = new Map<Element, string>();
  for (const {view} of index.annotations.annotations) if (view.kind === 'wedge') {
    const members = [view.startEndpointId, ...view.continueEndpointIds, view.endEndpointId].map(id => endpoints.get(id)!);
    const points = members.map(e => candidates.get(e.direction!));
    if (points.some(p => !p) || members.some(e => [e.direction, e.element.parentElement, e.element].some(node =>
      node?.getAttribute('print-object') === 'no'))) continue;
    const start = points[0]!, end = points.at(-1)!;
    const owner = start.lanes.find(lane => covers(lane.id, start.at, end.at) && points.every((p, i) => {
      const prior = pinned.get(members[i]!.direction!);
      return (!prior || prior === lane.id) && p!.lanes.includes(lane);
    }));
    if (!owner) continue;
    for (const member of members) {
      wedges.add(member.element);
      pinned.set(member.direction!, owner.id);
    }
  }

  for (const {element, measure, before, divisions} of index.annotations.directions) {
    const point = candidates.get(element);
    if (!point) continue;
    const { at } = point;
    const lane = pinned.get(element) ?? point.lanes.find(l => covers(l.id, at))?.id;
    if (!lane) continue;
    const sound = child(element, 'sound');
    const played = performancePosition(sound ?? element, clock.start(measure).add(before), divisions, element).sub(anchor);
    const passes = playbackPasses(sound?.getAttribute('time-only') ?? null, false);
    const audible = covers(lane, played) && (!passes || passes.length > 0);
    const tempo = sound?.getAttribute('tempo')?.trim(), dynamics = sound?.getAttribute('dynamics')?.trim();
    const copy = copyPassageDirection(element.ownerDocument!.createElement('measure'), element, mark => {
      if (mark.localName === 'wedge') return wedges.has(mark);
      if (!covers(lane, at)) return false;
      if (mark.localName === 'words') return !!directText(mark).trim() && !readNavigation(mark, element);
      return true;
    });
    const names = new Set(marks(copy).map(m => m.localName));
    if (!names.size) continue;
    const rate = audible && tempo && validLevel(tempo, true) && (names.has('metronome') || names.has('words'));
    const level = audible && dynamics && validLevel(dynamics, false) && names.has('dynamics');
    // An implicit tempo with an external sound anchor starts at its retained printed beat.
    const playback = rate || level || (audible && names.has('metronome') && !played.equals(at)) ? {
      at: played.toFraction(), ...(rate && { tempo }), ...(level && { dynamics }),
      ...(passes && (rate || level) && { passes }),
    } : undefined;
    display.set(element, copy);
    directions.push({ lane, at: at.toFraction(), xml: serializer.serializeToString(copy), ...(playback && { sound: playback }) });
  }
  return { display, directions };
}

type End = { element: Element; at: Fraction };
type Hairpin = { start: Element; end: Element; through: Element[]; number: number };

/** Validate both the sealed display vocabulary and the scope of each performed control. */
export function readPassageDirections(fragment: Passage, directions: PassageDirection[],
  parse: (xml: string) => Element, destination?: Document) {
  const covers = coverage(fragment), serializer = new XMLSerializer();
  const lanes = new Map(fragment.lanes.map(l => [l.id, l]));
  const pending = new Map<string, End[]>(), wedges: Hairpin[] = [];
  const items = directions.map(data => {
    const { lane, sound } = data, owner = lanes.get(lane);
    const raw = parse(data.xml);
    const direction = copyPassageDirection((destination ?? raw.ownerDocument!).createElement('measure'), raw);
    const leaves = marks(direction), at = rational(data.at);
    const voice = childText(direction, 'voice'), staff = childText(direction, 'staff');
    const matches = (candidate: Passage['lanes'][number]) =>
      (voice === undefined || voice === candidate.voice) && (staff === undefined || Number(staff) === candidate.staff);
    if (!owner || !leaves.length || serializer.serializeToString(direction) !== data.xml || !matches(owner)) return invalid();
    const names = new Set(leaves.map(mark => mark.localName));
    const closing = leaves.every(mark => mark.localName === 'wedge' && mark.getAttribute('type') === 'stop');
    if (!covers(lane, at, closing ? at : undefined)) return invalid();
    if (sound) {
      const tempoMark = names.has('metronome') || leaves.some(mark => mark.localName === 'words' && directText(mark).trim());
      if (!covers(lane, rational(sound.at)) ||
        (sound.tempo !== undefined && (!tempoMark || !validLevel(sound.tempo, true))) ||
        (sound.dynamics !== undefined && (!names.has('dynamics') || !validLevel(sound.dynamics, false))) ||
        (!sound.tempo && !sound.dynamics && (!names.has('metronome') || sound.passes))) return invalid();
    }
    for (const element of leaves) if (element.localName === 'wedge') {
      const number = Number(element.getAttribute('number') ?? '1');
      if (!Number.isInteger(number) || number < 1 || number > 16) return invalid();
      const key = JSON.stringify([lane, number]), ends = pending.get(key) ?? [];
      const point = { element, at };
      if (!ends.length && element.getAttribute('type') === 'continue') return invalid();
      if (!ends.length || element.getAttribute('type') === 'continue') {
        ends.push(point); pending.set(key, ends); continue;
      }
      pending.delete(key);
      const first = ends[0]!;
      const [start, end] = element.getAttribute('type') === 'stop' ? [first, point] : [point, first];
      const through = ends.slice(1);
      if (start.element.getAttribute('type') === 'stop' || end.element.getAttribute('type') !== 'stop' ||
        start.at.compare(end.at) >= 0 || !covers(lane, start.at, end.at) ||
        through.some(p => p.at.compare(start.at) < 0 || p.at.compare(end.at) > 0)) return invalid();
      wedges.push({start: start.element, end: end.element, through: through.map(p => p.element), number});
    }
    // One native dynamic may be shared across multiple written voices and staves.
    const sharing = names.has('dynamics') ? fragment.lanes.filter(other => other.id !== lane && other.part === owner.part &&
      matches(other) && covers(other.id, at)).map(other => other.id) : [];
    return { data, direction, closing, sharing };
  });
  if (pending.size) return invalid();
  return { items, wedges };
}

/** Write the entire selection on the receiving score clock without moving its note cursor. */
export function pastePassageDirections(document: Document, clock: MeasureTimeline, anchor: Fraction,
  mappings: readonly ClipboardLaneMapping[], { items, wedges }: ReturnType<typeof readPassageDirections>) {
  const destinations = new Map(mappings.map(({lane, to}) => [lane, to]));
  const ids = annotationIds(document);
  const byMeasure = new Map<IndexedScoreMeasure, {direction: Element; offset: Fraction; played?: Fraction}[]>();
  for (const {data, direction: original, closing, sharing} of items) {
    const at = anchor.add(data.at);
    const mapped = [data.lane, ...sharing].map(lane => destinations.get(lane)!);
    const byPart = new Map<string, typeof mapped>();
    for (const lane of mapped) {
      const part = byPart.get(lane.partId) ?? [];
      part.push(lane); byPart.set(lane.partId, part);
    }
    const sharedStaff = !child(original, 'staff');
    let primary = true;
    for (const [partId, targets] of byPart) {
      const point = clock.locate(partId, at, closing ? 'end' : 'start');
      if (point.kind !== 'measure') throw new ScoreError('invalid-edit', 'Choose an annotation position within the measure.');
      const staves = new Set(targets.map(target => target.staff));
      const wholePart = staves.size > 1 && sharedStaff &&
        staves.size === contextAt(point.measure, point.offset, 1).staffCount;
      for (const staff of wholePart ? [undefined] : staves) {
        // Additional destinations own only the shared dynamic, never a second tempo or hairpin.
        const direction = primary ? original : copyPassageDirection(document.createElement('measure'), original,
          mark => mark.localName === 'dynamics');
        identify(direction, ids);
        for (const leaf of marks(direction)) {
          identify(leaf, ids);
          // Keep new endpoints outside the 1–16 address range until assignSpanNumber resolves each pair.
          if (leaf.localName === 'wedge') leaf.setAttribute('number', '0');
        }
        const voices = new Set(targets.filter(t => !staff || t.staff === staff).map(t => t.voice));
        const voice = voices.size === 1 ? [...voices][0] : undefined;
        for (const [name, value] of [['voice', voice], ['staff', staff]] as const) {
          const field = child(direction, name);
          if (value !== undefined) replaceText(orderedChild(direction, name, directionOrder), String(value));
          else if (field) direction.removeChild(field);
        }
        const rows = byMeasure.get(point.measure) ?? [];
        const playback = primary || data.sound?.dynamics ? data.sound : undefined;
        const played = playback && anchor.add(playback.at).sub(clock.start(point.measure));
        if (playback) {
          const sound = appendElement(direction, 'sound');
          if (primary && playback.tempo) sound.setAttribute('tempo', playback.tempo);
          if (playback.dynamics) sound.setAttribute('dynamics', playback.dynamics);
          if (playback.passes) sound.setAttribute('time-only', playback.passes.join(','));
        }
        rows.push({ direction, offset: point.offset, ...(played && { played }) });
        byMeasure.set(point.measure, rows);
        primary = false;
      }
    }
  }
  for (const measure of clock.measureMap.values()) {
    const rows = byMeasure.get(measure);
    if (!rows) continue;
    const divisions = measureDivisions(measure, rows.flatMap(({offset,played}) => played ? [offset,played] : [offset]));
    if (!measure.divisions.equals(divisions) || measure.entries.some(entry => !entry.divisions.equals(divisions))) {
      const next = clock.measureMap.get(measureKey(measure.partId, measure.measureIndex + 1));
      if (next) restoreInheritedDivisions(next);
      normalizeMeasureDivisions(measure, divisions);
    }
    const head = ensureInitialAttributes(measure.element).nextSibling;
    for (const {direction,offset,played} of rows) {
      const visual = orderedChild(direction, 'offset', directionOrder);
      replaceText(visual, decimalText(offset.mul(divisions)));
      const sounding = played || marks(direction).some(mark => mark.localName === 'metronome');
      visual.setAttribute('sound', sounding ? 'yes' : 'no');
      if (played && !played.equals(offset)) appendElement(child(direction, 'sound')!, 'offset', decimalText(played.mul(divisions)));
      measure.element.insertBefore(direction, head);
    }
  }
  const id = (e: Element) => e.getAttribute('id')!;
  for (const wedge of wedges) assignSpanNumber(document, 'wedge', id(wedge.start), id(wedge.end), wedge.through.map(id), wedge.number);
}
