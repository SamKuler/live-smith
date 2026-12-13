import type { PositionableAnnotation } from '../../../score/annotation-types.js';
import { splitStaffSustains, staffBarlineAnchors, staffBarlineColumns } from './staff-barline-engraving.js';
import { staffScales, staffSizeChanges } from './staff-engraving.js';
import { separatePassageBeamGaps } from './passage-beam-gaps.js';
import { addOpeningKeyDefaults, clefSpacingAnchors, omitUnchangedInstrumentClefs } from './clef-anchors.js';
import { lyricExtensions, lyricVerse } from '../../../score/lyric-relations.js';
import { prepareLyricRows, type LyricAddress } from './lyric-engraving.js';
import { readScoreDocumentInfo } from '../../../score/document-info.js';
import { beamMarkAddress, splitBeamMarks, takeSharedBeams } from './beam-engraving.js';
import { beamLevel } from '../../../score/rhythm-beams.js';
import { hasBeamFlag } from '../../../score/beam-flags.js';
import { materializeSilentBars, planRestRanges, writeRestRanges } from '../../../score/layout-rests.js';
import { tupletEntryGrid, markedTuplets, type ScoreTupletGroup } from '../../../score/rhythm-tuplets.js';
import Fraction from 'fraction.js';
import type { Element as XmlElement } from '@xmldom/xmldom';
import type { Fraction as OsmdFraction, MusicSheet, Note, OpenSheetMusicDisplay, Pitch, VexFlowGraphicalNote } from 'opensheetmusicdisplay';
import { readRehearsalMark, rehearsalPosition, type RehearsalMark } from './rehearsal-engraving.js';
import { indexMusicXml } from '../../../score/index.js';
import { measureTimeline, measureKey } from '../../../score/measure-timeline.js';
import { alignScoreBoundaries } from '../../../score/measure-structure.js';
import { insertedMeasureDeclarations, declarationCopy } from '../../../score/measure-declarations.js';
import { isClockMeter, measureTimes } from '../../../score/meter-scope.js';
import { readMeterGroups } from '../../../score/declaration-index.js';
import { appendOrderedNoteChild, cloneStructure } from '../../../score/score-xml-structure.js';
import type { ScoreIndex, ScoreLayout, ScoreNote } from '../../../score/types.js';
import { appendElement, child, childElements, childText, directText, parseMusicXml, serializeMusicXml } from '../../../score/xml.js';
import { addScoreSpacingAnchors } from './spacing-anchors.js';
import { harmonySpacingAnchors } from './harmony-anchors.js';
import { prepareFiguredBass } from './figured-bass-engraving.js';

export interface EngravingTimeSignature {
  numerator: number;
  denominator: number;
  groups?: number[];
  fractions?: string[];
  symbol: 'common' | 'cut' | 'normal';
  visible: boolean;
}
export interface ScoreEngravingSource {
  documentInfo: ReturnType<typeof readScoreDocumentInfo>;
  figuredBass: ReturnType<typeof prepareFiguredBass>;
  pointLabels: ReturnType<typeof preparePointLabels>;
  lyrics: ReturnType<typeof prepareLyricRows>['lyrics'];
  lyricStops: Map<string, { start: LyricAddress; stop: LyricAddress; verse: string }>;
  restRanges: {start:number;end:number}[];
  canonical: ReturnType<typeof indexMusicXml>;
  index: ScoreIndex;
  tuplets: ScoreTupletGroup[];
  entryGrid:ReturnType<typeof tupletEntryGrid>;
  xml: string;
  voices: Map<string, Map<number, string>>;
  ordinaryCueSizeVoices: Map<string, Set<number>>;
  renderIndex: ScoreIndex;
  beamMarks: Map<string, 'flag' | Map<number,string>>;
  sharedBeams: ReturnType<typeof takeSharedBeams>;
  rehearsalMarks: Map<number, RehearsalMark[]>;
  fragments: Map<string, { note: ScoreNote; fragmentOffset: string; sharedAt: string }>;
  intervals: readonly { start: Fraction; end: Fraction; groupIndex: number }[];
  staffBarlines: ReturnType<typeof staffBarlineColumns>;
  barlines: Map<string, { style: string; repeat: boolean }>;
  leftRepeats: Set<string>;
  repeatColumns: Set<number>;
  measureNumbers: Map<string, string>;
  measureColumns: Map<string, { left: number; right: number }>;
  staffScales: Map<string, number>;
  widthFactors: Map<number, number>;
  timeSignatures: Map<string, EngravingTimeSignature | null>;
  clefVisibility: Map<string, boolean>;
  sliced: boolean;
  separateNumbers: boolean;
  timeline: ReturnType<typeof measureTimeline>;
}
export interface ScoreHeadBinding { sourceNote: Note; note: ScoreNote; fragmentOffset: string; sharedAt: string; graphical: VexFlowGraphicalNote; element: SVGElement }

/** OSMD also marks left and middle final barlines as HasEndLine. Only a
 * written right boundary followed by a printed break closes the section. */
export function sectionEndOffset(source: ScoreEngravingSource, sheet: MusicSheet, column: number) {
  const opening = sheet.SourceMeasures[column + 1];
  if (!sheet.SourceMeasures[column]!.HasEndLine || !(opening?.printNewSystemXml || opening?.printNewPageXml) || sheet.Rules.PageFormat.IsUndefined) return;
  if (!source.index.parts.some(part => {
    const bar = source.barlines.get(JSON.stringify([part.id, column]));
    return bar?.style === 'light-heavy' && !bar.repeat;
  })) return;
  const interval = source.intervals[column]!;
  return interval.end.sub(interval.start).toFraction();
}

/** One rendered column can cover a different written bar in each part.
 * Only explicit settings compete, so a single reduced width can take effect. */
export function measureWidthFactors(columns: ScoreEngravingSource['measureColumns'], spacing?: ScoreLayout['measureSpacing']) {
  const factors = new Map<number, number>();
  for (const { partId, measureIndex, percent } of spacing ?? []) {
    const range = columns.get(measureKey(partId, measureIndex));
    if (!range) continue;
    for (let i = range.left; i <= range.right; i++) factors.set(i, Math.max(factors.get(i) ?? 0, percent / 100));
  }
  return factors;
}

type Tempo = Extract<PositionableAnnotation, { kind: 'tempo' }>;
export const tempoAddress = (column: number, offset: string, playback: string) => [column, offset, playback].join(':');

/** OSMD keeps a single dynamic per expression number, and reads one from
 * a note's notations. Give independent marks distinct native expressions
 * in the disposable rendering document, retaining their original owners. */
function preparePointLabels(rendered: ScoreEngravingSource['canonical']) {
  const dynamics = new Map<number, { owner: PositionableAnnotation; ids: string[] }>(), tempos = new Map<string, Tempo[]>();
  const byId = new Map<string, PositionableAnnotation>();
  let shifted = false;
  const directions = new Map(rendered.annotations.directions.map(item => [item.element, item]));
  for (const { view, element, note, direction } of rendered.annotations.annotations) {
    if (view.kind !== 'dynamics' && view.kind !== 'tempo' && view.kind !== 'words' && view.kind !== 'harmony') continue;
    if (view.kind === 'dynamics' && note && (note.element.getAttribute('print-object') === 'no' ||
        (element.parentNode as XmlElement).getAttribute('print-object') === 'no')) {
      element.parentNode!.removeChild(element);
      continue;
    }
    if (view.kind === 'tempo' && element.getAttribute('print-object') === 'no') continue;
    if (view.relativeX || view.relativeY) shifted = true;
    if (view.kind === 'dynamics') {
      if (direction) {
        // Within one direction-type the first dynamics owns all its runs.
        const head = child(element.parentNode!, 'dynamics')!;
        if (head !== element) {
          const group = dynamics.get(Number(head.getAttribute('number')))!;
          group.ids.push(view.id);
          appendElement(head, 'other-dynamics', ' ');
          for (const mark of childElements(element)) head.appendChild(mark);
          element.parentNode!.removeChild(element);
          continue;
        }
      }
      const number = -2 - dynamics.size; // OSMD reserves -1 for words and positive numbers for spans.
      element.setAttribute('number', String(number));
      dynamics.set(number, { owner: view, ids: [view.id] });
      if (!note) continue;
      const first = child(note.element, 'notations');
      if (first && child(first, 'dynamics') === element) continue;
      const onset = rendered.notes.get(note.chordLeaderId)!.element;
      const printed = element.ownerDocument!.createElement('direction');
      if (view.placement) printed.setAttribute('placement', view.placement);
      appendElement(printed, 'direction-type').appendChild(element);
      appendElement(printed, 'voice', childText(note.element, 'voice')!);
      appendElement(printed, 'staff', String(note.view.staff));
      onset.parentNode!.insertBefore(printed, onset);
    } else if (view.kind === 'tempo') {
      // OSMD sorts by playback time, including at a shared printed beat.
      // A fixed-x numeric mark uses the XML cursor for its printed position.
      const owner = directions.get(direction!)!, sound = owner.view.sound;
      const offset = element.hasAttribute('default-x') && child(element, 'per-minute') ? owner.before.toFraction() : view.position.offset;
      const playback = sound?.tempo ? new Fraction(sound.at).sub(owner.measure.start).toFraction() : offset;
      const key = tempoAddress(view.position.measureIndex, offset, playback), at = tempos.get(key) ?? [];
      at.push(view); tempos.set(key, at);
    } else byId.set(view.id, view);
  }
  return { dynamics, tempos, byId, shifted };
}

/** Normalize MusicXML's string voices only in the engraver's disposable XML copy. */
export function prepareScoreEngraving(xml: string, expandRests=false, preserveGaps=false, measureSpacing?: ScoreLayout['measureSpacing']): ScoreEngravingSource {
  const nativeDocument = parseMusicXml(xml, true), canonical = indexMusicXml(nativeDocument), index = canonical.view, timeline = measureTimeline(canonical);
  const document = nativeDocument.cloneNode(true) as typeof nativeDocument, working = indexMusicXml(document);
  const lyricSpans = lyricExtensions(canonical).spans;
  const brackets=markedTuplets(canonical.notes.values()),entryGrid=tupletEntryGrid(canonical.notes.values(),brackets.values());
  const measures = new Set(working.measures.map(measure => measure.element)), originalByElement = new Map(working.measures.map(measure => [measure.element, measure]));
  const timeCuts = new Map<number, Map<string, Fraction>>();
  for (const measure of canonical.measures) {
    const addCut = (offset: Fraction) => {
      const at = timeline.start(measure).add(offset), groupIndex = timeline.groupIndex(measure), group = timeline.groups[groupIndex]!;
      if (at.compare(group.start) <= 0 || at.compare(group.end) >= 0) return;
      const cuts = timeCuts.get(groupIndex) ?? new Map<string, Fraction>(); cuts.set(at.toFraction(), at); timeCuts.set(groupIndex, cuts);
    };
    for (const { offset } of measureTimes(measure)) addCut(offset);
    for (const offset of staffSizeChanges(measure)) addCut(offset);
  }
  const orderedTimeCuts = new Map([...timeCuts].map(([group, values]) => [group, [...values.values()].sort((a, b) => a.compare(b))]));
  function lowerBound(values: readonly Fraction[], at: Fraction) { let left = 0, right = values.length; while (left < right) { const mid = (left + right) >>> 1; if (values[mid]!.compare(at) < 0) left = mid + 1; else right = mid; } return left; }
  const sourceIntervals = timeline.intervals.flatMap(interval => {
    if (interval.start.equals(interval.end)) return [interval];
    const cuts = orderedTimeCuts.get(interval.groupIndex) ?? [], first = lowerBound(cuts, interval.start), atStart = cuts[first]?.equals(interval.start) ?? false;
    const points = [interval.start, ...cuts.slice(first + Number(atStart), lowerBound(cuts, interval.end)), interval.end];
    return points.slice(1).map((end, index) => ({ start: points[index]!, end, groupIndex: interval.groupIndex }));
  });
  const intervals: { start: Fraction; end: Fraction; groupIndex: number }[] = [], zeroColumns = new Map<string, number>();
  const zeroesByGroup = new Map<number, Map<string, Map<string, typeof canonical.measures>>>();
  for (const measure of canonical.measures) if (measure.span.equals(0)) {
    const group = timeline.groupIndex(measure), byTime = zeroesByGroup.get(group) ?? new Map(), at = timeline.start(measure).toFraction();
    const byPart = byTime.get(at) ?? new Map(), values = byPart.get(measure.partId) ?? [];
    values.push(measure); byPart.set(measure.partId, values); byTime.set(at, byPart); zeroesByGroup.set(group, byTime);
  }
  const sourceByGroup = new Map<number, typeof sourceIntervals>();
  for (const interval of sourceIntervals) { const values = sourceByGroup.get(interval.groupIndex) ?? []; values.push(interval); sourceByGroup.set(interval.groupIndex, values); }
  for (const [groupIndex, group] of timeline.groups.entries()) {
    const addZeroes = (at: Fraction) => {
      const byPart = zeroesByGroup.get(groupIndex)?.get(at.toFraction()); if (!byPart) return;
      const count = Math.max(0, ...[...byPart.values()].map(values => values.length));
      for (let ordinal = 0; ordinal < count; ordinal++) {
        const column = intervals.length; intervals.push({ start: at, end: at, groupIndex });
        for (const values of byPart.values()) { const owner = values[ordinal]; if (owner) zeroColumns.set(measureKey(owner.partId, owner.measureIndex), column); }
      }
    };
    for (const interval of sourceByGroup.get(groupIndex) ?? []) if (!interval.start.equals(interval.end)) { addZeroes(interval.start); intervals.push(interval); }
    addZeroes(group.end);
  }
  const starts = new Map<string, number>(), ends = new Map<string, number>();
  const boundaryKey = (group: number, at: Fraction) => JSON.stringify([group, at.toFraction()]);
  for (const [column, interval] of intervals.entries()) if (!interval.start.equals(interval.end)) {
    const first = boundaryKey(interval.groupIndex, interval.start), last = boundaryKey(interval.groupIndex, interval.end);
    if (!starts.has(first)) starts.set(first, column); ends.set(last, column);
  }
  const columnFor = (measure: typeof canonical.measures[number], side: 'left' | 'right') => {
    const zero = zeroColumns.get(measureKey(measure.partId, measure.measureIndex)); if (zero !== undefined) return zero;
    const at = side === 'left' ? timeline.start(measure) : timeline.rightBoundary(measure), key = boundaryKey(timeline.groupIndex(measure), at);
    return (side === 'left' ? starts : ends).get(key) ?? -1;
  };
  const barlines = new Map<string, { style: string; repeat: boolean }>(), leftRepeats = new Set<string>(), repeatColumns = new Set<number>(), measureNumbers = new Map<string, string>(), measureColumns = new Map<string, { left: number; right: number }>();
  const sliced = index.parts.some(part => part.measures.length !== intervals.length);
  for (const measure of canonical.measures) {
    const boundary = columnFor(measure, 'right');
    measureColumns.set(measureKey(measure.partId, measure.measureIndex), { left: columnFor(measure, 'left'), right: boundary });
    if (measure.element.getAttribute('implicit') !== 'yes') measureNumbers.set(JSON.stringify([measure.partId, columnFor(measure, 'left')]), measure.element.getAttribute('number') ?? '');
    const left = childElements(measure.element, 'barline').find(value => value.getAttribute('location') === 'left');
    if (left && child(left, 'repeat')?.getAttribute('direction') === 'forward') {
      const column = columnFor(measure, 'left'); leftRepeats.add(JSON.stringify([measure.partId, column])); repeatColumns.add(column);
    }
    const bar = childElements(measure.element, 'barline').find(value => (value.getAttribute('location') ?? 'right') === 'right');
    const style = bar && childText(bar, 'bar-style'), repeat = bar && child(bar, 'repeat')?.getAttribute('direction');
    barlines.set(JSON.stringify([measure.partId, boundary]), { style: style ?? 'regular', repeat: repeat === 'backward' });
  }
  const staffBarlines = staffBarlineColumns({ canonical, timeline, intervals, measureColumns, barlines, leftRepeats });
  const hasRestStyles=document.getElementsByTagName('multiple-rest').length>0;
  const groupsOfRests=(hasRestStyles?planRestRanges(working,undefined,timeline):[]).filter(range=>{
    const start=measureColumns.get(measureKey(range[0]![0]!.partId,range[0]![0]!.measureIndex))!.left;
    return range.every((column,i)=>column.every(bar=>{
      const bounds=measureColumns.get(measureKey(bar.partId,bar.measureIndex))!;
      return bounds.left===start+i && bounds.right===bounds.left;
    }));
  });
  const restRanges=groupsOfRests.map(range=>{
    const bar=range[0]![0]!, start=measureColumns.get(measureKey(bar.partId,bar.measureIndex))!.left;
    return {start,end:start+range.length-1};
  });
  if (hasRestStyles) writeRestRanges(working,expandRests?[]:groupsOfRests);
  const originals = new Map(index.notes.map(note => [note.id, note]));
  const boundaries = index.parts.map(part => intervals.map((_, i) => barlines.has(JSON.stringify([part.id, i]))));
  const separateNumbers = boundaries.some(value => value.some((present, i) => present !== boundaries[0]?.[i]));
  const owners = new Map(index.notes.map(note => [note.id, note.id]));
  let sequence = 0;
  const newId = () => { let id: string; do { id = `ls-engraving-${++sequence}`; } while (owners.has(id)); return id; };
  // Figure timing belongs to the unsliced attack. A visual cut can fall between
  // two changes where no independent MusicXML note can carry the second one.
  const figures = working.annotations.annotations.filter(({ view }) => view.kind === 'figured-bass');
  for (const { element } of figures) element.parentNode!.removeChild(element);
  // Give implicit rests the same local cuts as written rests. Their temporary
  // IDs participate in the split without acquiring selectable source heads.
  const splitRests = !preserveGaps && staffBarlines.size > 0;
  if (splitRests) materializeSilentBars(working, newId);
  const segments = alignScoreBoundaries(newId, document, figures.length || splitRests ? indexMusicXml(document) : working, timeline, sourceIntervals);
  // A zero-duration source measure owns an ordered render column, even when another part has no measure at that position.
  const zeroIntervals = intervals.map((interval, column) => ({ interval, column })).filter(value => value.interval.start.equals(value.interval.end));
  if (zeroIntervals.length) {
    const zeroIndex = indexMusicXml(document), zeroClock = measureTimeline(zeroIndex);
    const zeroParts = new Map(index.parts.map(part => [part.id, [] as typeof zeroIndex.measures]));
    for (const measure of zeroIndex.measures) zeroParts.get(measure.partId)!.push(measure);
    for (const part of index.parts) {
      const currentMeasures = zeroParts.get(part.id)!, plans = new Map<number, typeof zeroIntervals>();
      let inserted = 0;
      for (const item of zeroIntervals) {
        const position = item.column - inserted, existing = currentMeasures[position];
        if (existing && existing.span.equals(0) && zeroClock.start(existing).equals(item.interval.start)) continue;
        const items = plans.get(position) ?? []; items.push(item); plans.set(position, items); inserted++;
      }
      for (const [position, items] of [...plans].sort((a, b) => b[0] - a[0])) {
        const next = currentMeasures[position], body = currentMeasures[0]!.element.parentNode!;
        const declarations = insertedMeasureDeclarations(currentMeasures, position, undefined);
        for (const [ordinal, { interval, column }] of items.entries()) {
          const blank = document.createElementNS(currentMeasures[0]!.element.namespaceURI, 'measure');
          blank.setAttribute('number', `ls-engraving-empty-${column}`); blank.setAttribute('implicit', 'yes');
          const originalNext = next && originalByElement.get(next.element);
          if (next && next.element.getAttribute('non-controlling') !== 'yes' && originalNext && timeline.groupIndex(originalNext) === interval.groupIndex) next.element.setAttribute('non-controlling', 'yes');
          else blank.setAttribute('non-controlling', 'yes');
          if (!ordinal && declarations.setup.length) { const attributes = appendElement(blank, 'attributes'); for (const declaration of declarations.setup) attributes.appendChild(declarationCopy(declaration)); }
          body.insertBefore(blank, next?.element ?? null);
        }
        if (next && declarations.restore.length) {
          const restore = document.createElementNS(next.element.namespaceURI, 'attributes');
          for (const declaration of declarations.restore) { const copy = declarationCopy(declaration); copy.setAttribute('print-object', 'no'); restore.appendChild(copy); }
          const first = childElements(next.element).find(element => !['print', 'bookmark', 'link'].includes(element.localName!) && !(element.localName === 'barline' && element.getAttribute('location') === 'left'));
          next.element.insertBefore(restore, first ?? null);
        }
      }
    }
  }
  for (const part of childElements(document.documentElement!, 'part')) for (const measure of childElements(part, 'measure')) if (!measures.has(measure)) measure.setAttribute('implicit', 'yes');
  if (staffBarlines.size) segments.push(...splitStaffSustains(indexMusicXml(document), staffBarlines, newId));
  for (const segment of segments) owners.set(segment.noteId, owners.get(segment.originalId) ?? segment.originalId);
  // Presentation belongs to every displayed fragment; onset and ending annotations remain with their source endpoints.
  for (const fragment of indexMusicXml(document).notes.values()) {
    const originalId = owners.get(fragment.view.id), original = originalId && canonical.notes.get(originalId)?.element;
    if (!original || originalId === fragment.view.id) continue;
    for (const name of ['default-y', 'relative-y'])
      if (original.hasAttribute(name)) fragment.element.setAttribute(name, original.getAttribute(name)!);
    for (const name of ['stem', 'notehead', 'notehead-text']) for (const value of childElements(original, name)) {
      const slot = appendOrderedNoteChild(fragment.element, name); fragment.element.replaceChild(cloneStructure(value), slot);
    }
  }
  let rendered = indexMusicXml(document), renderTimeline = measureTimeline(rendered);
  for (const fragment of rendered.notes.values()) {
    const original = originals.get(owners.get(fragment.view.id) ?? fragment.view.id); if (!original || fragment.view.id === original.id || original.grace) continue;
    const measure = renderTimeline.measureMap.get(measureKey(fragment.view.partId, fragment.view.measureIndex))!;
    const owner = timeline.measureMap.get(measureKey(original.partId, original.measureIndex))!;
    const offset = intervals[fragment.view.measureIndex]!.start.add(new Fraction(fragment.view.at).sub(measure.start)).sub(timeline.at(owner, new Fraction(original.at)));
    if (offset.compare(original.duration) < 0) continue;
    const element = fragment.element, parent = element.parentNode!;
    if (!child(element, 'chord')) {
      const forward = document.createElementNS(element.namespaceURI, 'forward');
      appendElement(forward, 'duration', childText(element, 'duration')!);
      parent.insertBefore(forward, element);
    }
    parent.removeChild(element);
  }
  omitUnchangedInstrumentClefs(rendered);
  addOpeningKeyDefaults(rendered);
  rendered = indexMusicXml(document); renderTimeline = measureTimeline(rendered);
  const renderIndex = rendered.view;
  const beamMarks: ScoreEngravingSource['beamMarks'] = new Map();
  for (const {originalId, noteId} of segments) {
    const right = rendered.notes.get(noteId);
    if (right) splitBeamMarks(rendered.notes.get(originalId)!, right);
  }
  for (const indexed of rendered.notes.values()) {
    const {element, view} = indexed;
    const beams = childElements(element,'beam'), flag = hasBeamFlag(element);
    if (!flag && !beams.length) continue;
    // The engraver reads canonical numbers, including MusicXML's default primary level.
    for (const beam of beams) beam.setAttribute('number',String(beamLevel(beam)));
    if (view.chord || view.grace) continue;
    const secondary = new Map(beams.filter(b => beamLevel(b) > 1)
      .map(b => [beamLevel(b),directText(b).trim()]));
    const mark = flag ? 'flag' : secondary.size ? secondary : undefined;
    const measure = renderTimeline.measureMap.get(measureKey(view.partId,view.measureIndex))!;
    const address = beamMarkAddress(view.partId,view.measureIndex,view.staff,view.voice,view.cue,new Fraction(view.at).sub(measure.start).toFraction());
    if (mark) beamMarks.set(address,mark);
  }
  const sharedBeams = takeSharedBeams(canonical, rendered, owners, measureColumns, sliced, brackets.values());
  const rehearsalMarks: ScoreEngravingSource['rehearsalMarks'] = new Map();
  const rehearsalTypes = new Set<XmlElement>();
  const { lyrics, extraRows } = prepareLyricRows(rendered);
  for (const { element, view } of rendered.annotations.annotations) {
    // OSMD reads simple words only when the leaf contains a single text node.
    const first = element.firstChild;
    if (element.localName === 'words' && first && (first.nodeType !== 3 || first.nextSibling) && !childElements(element).length)
      element.textContent = directText(element);
    // OSMD compares the XML y positions when pairing words and dynamics. Keep
    // that layout independent of the final displacement of either label.
    if (view.kind === 'words' || view.kind === 'dynamics') element.removeAttribute('relative-y');
    if (view.kind !== 'rehearsal') continue;
    const type = element.parentNode as XmlElement;
    if (rehearsalTypes.has(type)) continue;
    rehearsalTypes.add(type);
    const position = rehearsalPosition(view.position, intervals), { measureIndex } = position;
    const marks = rehearsalMarks.get(measureIndex) ?? [];
    marks.push(readRehearsalMark(type, position, view.placement));
    rehearsalMarks.set(measureIndex, marks);
  }
  const timeSignatures = new Map<string, EngravingTimeSignature | null>();
  for (const measure of rendered.measures) {
    for (const { element: time, offset, primary } of measureTimes(measure)) {
      // OSMD assigns one active rhythm to the entire instrument during load.
      // Keep its clock in MusicXML and restore the written signatures at layout.
      if (!primary) time.parentNode!.removeChild(time);
      if (!offset.equals(0) || isClockMeter(time)) continue;
      const parts = readMeterGroups(time);
      let signature: EngravingTimeSignature | null = null;
      if (parts) {
        const denominator = parts.reduce((value, part) => value.lcm(part.beatType), new Fraction(1));
        const numerator = parts.reduce((sum, part) => sum.add(denominator.div(part.beatType).mul(part.beats)), new Fraction(0));
        const symbol = time.getAttribute('symbol');
        signature = { numerator: numerator.valueOf(), denominator: denominator.valueOf(),
          symbol: symbol === 'common' || symbol === 'cut' ? symbol : 'normal', visible: time.getAttribute('print-object') !== 'no' };
        // A plus within <beats> shares a denominator. Each following pair starts a new fraction.
        const units = childElements(time, 'beat-type');
        if (units.length > 1) signature.fractions = childElements(time, 'beats').map((field, i) =>
          directText(field).split('+').map(Number).join('+') + '/' + Number(directText(units[i]!)));
        else if (parts.length > 1) signature.groups = parts.map(part => part.beats);
      }
      const number = Number(time.getAttribute('number') ?? 0), staffCount = measure.contexts.findLast(value => value.at.equals(0))!.staffCount;
      for (let staff = 1; staff <= staffCount; staff++) if (!number || number === staff) timeSignatures.set(JSON.stringify([measure.partId, staff, measure.measureIndex]), signature);
    }
  }
  const fragments = new Map<string, { note: ScoreNote; fragmentOffset: string; sharedAt: string }>();
  for (const fragment of renderIndex.notes) {
    const note = originals.get(owners.get(fragment.id) ?? fragment.id); if (!note) continue;
    const measure = renderTimeline.measureMap.get(measureKey(fragment.partId, fragment.measureIndex))!;
    const sourceMeasure = timeline.measureMap.get(measureKey(note.partId, note.measureIndex))!;
    const shared = intervals[fragment.measureIndex]!.start.add(new Fraction(fragment.at).sub(measure.start));
    const origin = timeline.at(sourceMeasure, new Fraction(note.at));
    fragments.set(fragment.id, { note, fragmentOffset: shared.sub(origin).toFraction(), sharedAt: shared.toFraction() });
  }
  const lyricStops: ScoreEngravingSource['lyricStops'] = new Map();
  if (lyricSpans.length) {
    const fragmentAddresses = new Map<string, LyricAddress[]>();
    for (const note of renderIndex.notes) {
      const fragment = fragments.get(note.id);
      if (!fragment) continue;
      const addresses = fragmentAddresses.get(fragment.note.id) ?? [];
      const offset = new Fraction(fragment.sharedAt).sub(intervals[note.measureIndex]!.start).toFraction();
      addresses.push({part:note.partId, staff:note.staff, voice:note.voice, column:note.measureIndex, offset});
      fragmentAddresses.set(fragment.note.id,addresses);
    }
    for (const span of lyricSpans) {
      const first = span[0]!, end = span.at(-1)!;
      if (span.some(e => e.note.view.staff !== first.note.view.staff)) continue;
      const origin = fragmentAddresses.get(first.note.view.id)?.[0], stop = fragmentAddresses.get(end.note.view.id)?.at(-1);
      if (!origin || !stop) continue;
      const lyric = first.element.parentNode as XmlElement, id = lyric.getAttribute('id')!;
      if (canonical.annotations.ambiguousIds.has(id)) continue;
      lyricStops.set(id, { start: origin, stop, verse: extraRows.get(id) ?? lyricVerse(lyric) });
    }
  }
  const groups = new Map<string, string>();
  for (const group of Array.from(document.getElementsByTagName('part-group'))) {
    const token = (group.getAttribute('number') ?? '1').replace(/[\x20\x09\x0d\x0a]+/g, ' ').replace(/^ | $/g, '');
    let mapped = groups.get(token);
    if (mapped === undefined) { mapped = String(groups.size + 1); groups.set(token, mapped); }
    group.setAttribute('number', mapped);
  }
  const voices = new Map<string, Map<number, string>>(), ordinaryCueSizeVoices = new Map<string,Set<number>>();
  for (const part of childElements(document.documentElement!, 'part')) {
    const forward = new Map<string, number>(), inverse = new Map<number, string>();
    for (const voice of Array.from(part.getElementsByTagName('voice'))) {
      const original = voice.textContent ?? '1';
      let normalized = forward.get(original);
      if (normalized === undefined) { normalized = forward.size + 1; forward.set(original, normalized); inverse.set(normalized, original); }
      voice.textContent = String(normalized);
    }
    // Omitted voices are voice 1 in MusicXML and must share its explicit representation.
    const writtenNotes = Array.from(part.getElementsByTagName('note'));
    for (const note of writtenNotes) {
      if (childElements(note, 'voice').length) continue;
      let normalized = forward.get('1');
      if (normalized === undefined) { normalized = forward.size + 1; forward.set('1', normalized); inverse.set(normalized, '1'); }
      const voice = document.createElement('voice'); voice.textContent = String(normalized);
      const before = childElements(note).find(entry => ['type', 'dot', 'accidental', 'time-modification', 'stem', 'notehead', 'staff', 'beam', 'notations', 'lyric'].includes(entry.localName ?? ''));
      note.insertBefore(voice, before ?? null);
    }
    const partId = part.getAttribute('id')!;
    // OSMD's IsCueNote includes ordinary notes with a cue-sized type. Give real cues in those
    // voices a distinct disposable voice identity, preserving both their size and written voice.
    const small = new Set(writtenNotes.filter(note => !child(note,'cue') && child(note,'type')?.getAttribute('size') === 'cue')
      .map(note => Number(childText(note,'voice'))));
    if (small.size) {
      ordinaryCueSizeVoices.set(partId,small);
      const cueAliases = new Map<number,number>();
      for (const note of writtenNotes) if (child(note,'cue')) {
        const voice = child(note,'voice')!, raw = Number(directText(voice));
        if (!small.has(raw)) continue;
        let alias = cueAliases.get(raw);
        if (alias === undefined) { alias = inverse.size + 1; inverse.set(alias,inverse.get(raw)!); cueAliases.set(raw,alias); }
        voice.textContent = String(alias);
      }
    }
    voices.set(partId, inverse);
  }
  // OSMD reads parallel parts by column and stops when an instrument runs out of measures.
  // Pad only the engraving input; note bindings and source durations use the original measures.
  for (const part of childElements(document.documentElement!, 'part')) {
    for (let column = childElements(part, 'measure').length; column < intervals.length; column++) {
      const interval = intervals[column]!, duration = interval.end.sub(interval.start);
      const blank = appendElement(part, 'measure'); blank.setAttribute('number', String(column + 1)); blank.setAttribute('implicit', 'yes');
      if (duration.compare(0) > 0) {
        appendElement(appendElement(blank, 'attributes'), 'divisions', String(duration.d));
        appendElement(appendElement(blank, 'forward'), 'duration', String(duration.n));
      }
    }
  }
  if (!preserveGaps && !splitRests) materializeSilentBars(rendered);
  const spacingIndex = indexMusicXml(document);
  const clefVisibility = new Map(spacingIndex.declarations.flatMap(({ element, view }) =>
    view.kind === 'clef' && !view.additional ? [[JSON.stringify([view.partId, view.staff, view.measureIndex, view.offset]), element.getAttribute('print-object') !== 'no'] as const] : []));
  const anchors=[...clefSpacingAnchors(spacingIndex),...harmonySpacingAnchors(spacingIndex)];
  if (staffBarlines.size) anchors.push(...staffBarlineAnchors(spacingIndex, staffBarlines));
  const figuredBass = prepareFiguredBass(canonical, measureColumns, intervals, spacingIndex, anchors);
  addScoreSpacingAnchors(document, spacingIndex, anchors);
  if(preserveGaps) separatePassageBeamGaps(anchors.length ? indexMusicXml(document) : spacingIndex, voices);
  const documentInfo = readScoreDocumentInfo(nativeDocument.documentElement!);
  const pointLabels = preparePointLabels(rendered);
  return { canonical, documentInfo, pointLabels, widthFactors: measureWidthFactors(measureColumns, measureSpacing), staffScales: staffScales(spacingIndex.measures), figuredBass, lyricStops, lyrics, restRanges, index, beamMarks, sharedBeams, ordinaryCueSizeVoices, entryGrid, tuplets:[...brackets.values()].map(group=>group.view), xml: serializeMusicXml(document), voices, renderIndex, rehearsalMarks, fragments, intervals, barlines, staffBarlines, leftRepeats, repeatColumns, measureNumbers, measureColumns, timeSignatures, clefVisibility, sliced, separateNumbers, timeline };
}

export function writtenCueClass(source: ScoreEngravingSource, note: Note): boolean {
  return note.IsCueNote && !source.ordinaryCueSizeVoices.get(note.ParentStaff.ParentInstrument.IdString)?.has(note.ParentVoiceEntry.ParentVoice.VoiceId);
}

const fraction = (value: OsmdFraction) => new Fraction(value.GetExpandedNumerator(), value.Denominator).mul(4).toFraction();
type Signature = { part: string; measure: number; staff: number; voice: string; at: string; grace: boolean; cue: boolean; duration: string | null };
const bucket = (value: Signature) => JSON.stringify([value.part, value.measure, value.staff, value.voice, value.at, value.grace, value.cue, value.duration]);
const key = (value: Signature, rest: boolean, pitch: readonly (string | number)[] | null) => JSON.stringify([bucket(value), rest, pitch]);
function collect<T>(map: Map<string, T[]>, id: string, value: T) { const entries = map.get(id) ?? []; entries.push(value); map.set(id, entries); }

/** Bind only a bijection. OSMD drops XML IDs and can merge or reparent source events. */
export function bindScoreHeads(renderer: OpenSheetMusicDisplay, source: ScoreEngravingSource, container: HTMLElement, pitchClass: typeof Pitch, preserveGaps = false): {
  bindings: ScoreHeadBinding[]; unresolved: ScoreNote[];
} {
  const canonical = new Map<string, ScoreNote[]>(), rendered = new Map<string, Note[]>(), unpitched = new Set<string>(), otherKinds = new Set<string>();
  // TAB numbers and unmapped drum heads have no editable notehead binding. The
  // read-only passage still requires a drawn event for each selected time slot.
  const passageSlots = preserveGaps ? new Map<string,number>() : undefined;
  function countSlot(signature:Signature, rest:boolean, delta:number) {
    const id=JSON.stringify([bucket(signature),rest]);
    passageSlots!.set(id,(passageSlots!.get(id) ?? 0)+delta);
  }
  const starts = new Map(source.renderIndex.parts.map(part => [part.id, part.measures.map(measure => measure.at)]));
  const folded=new Set<number>();
  for (const range of source.restRanges) if (renderer.GraphicSheet.MeasureList[range.start]?.some(measure=>measure?.isMultiRestMeasure())) {
    for (let i=range.start;i<=range.end;i++) folded.add(i);
  }
  for (const note of source.renderIndex.notes) {
    if (note.kind==='rest' && folded.has(note.measureIndex)) continue;
    const signature: Signature = { part: note.partId, measure: note.measureIndex, staff: note.staff, voice: note.voice,
      at: new Fraction(note.at).sub(starts.get(note.partId)![note.measureIndex]!).toFraction(), grace: note.grace, cue: note.cue, duration: note.grace ? null : note.duration };
    if (passageSlots) {
      const owner=source.fragments.get(note.id)?.note.id ?? note.id;
      if(source.canonical.notes.get(owner)?.element.getAttribute('print-object')!=='no') countSlot(signature,note.kind==='rest',1);
    }
    if (note.kind === 'unpitched') unpitched.add(bucket(signature));
    if (!note.percussion) otherKinds.add(bucket(signature));
    const pitch = note.percussion ? ['instrument',note.percussion.instrumentId] : note.pitch ? [note.pitch.step, note.pitch.octave, note.pitch.alter ?? 0] : null;
    collect(canonical, key(signature, note.kind === 'rest', pitch), note);
  }
  const seen = new Set<Note>();
  for (const measure of renderer.Sheet.SourceMeasures) for (const vertical of measure.VerticalSourceStaffEntryContainers)
    for (const staff of vertical.StaffEntries) for (const voice of staff?.VoiceEntries ?? []) for (const note of voice.Notes) {
      if (seen.has(note)) continue;
      seen.add(note);
      const part = note.ParentStaff.ParentInstrument.IdString;
      const originalVoice = source.voices.get(part)?.get(note.ParentVoiceEntry.ParentVoice.VoiceId);
      if (originalVoice === undefined || note.ParentVoiceEntry.GraceAfterMainNote) continue;
      const signature: Signature = { part, measure: note.SourceMeasure.measureListIndex, staff: note.ParentStaff.Id, voice: originalVoice,
        at: fraction(note.ParentVoiceEntry.Timestamp), grace: !!note.IsGraceNote, cue: writtenCueClass(source,note), duration: note.IsGraceNote ? null : fraction(note.Length) };
      if(passageSlots && !note.isVisible() && note.isRest()) {
        const graphical=renderer.EngravingRules.GNote(note) as VexFlowGraphicalNote | undefined;
        const group=graphical?.parentVoiceEntry.notes.every(head=>!head.sourceNote.isVisible()) ? graphical.getSVGGElement() : undefined;
        group?.setAttribute('aria-hidden','true'); group?.setAttribute('visibility','hidden');
      }
      if(passageSlots && note.isVisible()) {
        const graphical=renderer.EngravingRules.GNote(note) as VexFlowGraphicalNote|undefined;
        if(container.contains(graphical?.getSVGGElement() ?? null)) countSlot(signature,note.isRest(),-1);
      }
      // OSMD retains explicit instrument references but also represents unpitched display positions as Pitch.
      // The reference identifies a drum head only in a bucket containing exclusively mapped percussion.
      if (unpitched.has(bucket(signature))) {
        if (!otherKinds.has(bucket(signature)) && note.PlaybackInstrumentId)
          collect(rendered,key(signature,false,['instrument',note.PlaybackInstrumentId]),note);
        continue;
      }
      const pitch = note.Pitch ? [pitchClass.getNoteEnumString(note.Pitch.FundamentalNote), note.Pitch.Octave + pitchClass.OctaveXmlDifference, note.Pitch.AccidentalHalfTones] : null;
      collect(rendered, key(signature, note.isRest(), pitch), note);
    }
  if(passageSlots && [...passageSlots.values()].some(count=>count!==0)) throw new Error('Incomplete passage engraving');
  const candidates: ScoreHeadBinding[] = [];
  for (const [signature, notes] of canonical) {
    const sources = rendered.get(signature);
    if (notes.length !== 1 || sources?.length !== 1) continue;
    const note = sources[0]!;
    if (!note.isVisible()) continue;
    const graphical = renderer.EngravingRules.GNote(note) as VexFlowGraphicalNote | undefined;
    if (!graphical?.vfnote || !Number.isInteger(graphical.vfnoteIndex)) continue;
    const heads = graphical.getNoteheadSVGs();
    const members = graphical.parentVoiceEntry.notes.filter(member => (member as VexFlowGraphicalNote).vfnote?.[0] === graphical.vfnote[0]);
    const head = heads[graphical.vfnoteIndex];
    if (!head || heads.length !== members.length || !container.contains(head)) continue;
    const fragment = source.fragments.get(notes[0]!.id); if (!fragment) continue;
    candidates.push({ sourceNote: note, ...fragment, graphical, element: head as unknown as SVGElement });
  }
  const owners = new Map<Element, ScoreHeadBinding[]>();
  for (const candidate of candidates) { const entries = owners.get(candidate.element) ?? []; entries.push(candidate); owners.set(candidate.element, entries); }
  const bindings = candidates.filter(candidate => owners.get(candidate.element)!.length === 1);
  const present = new Set(bindings.map(binding => binding.sourceNote));
  const missing = new Set<string>();
  for (const [signature, expected] of canonical) {
    const actual = rendered.get(signature);
    if (expected.length !== 1 || actual?.length !== 1 || !present.has(actual[0]!)) for (const fragment of expected) { const owner = source.fragments.get(fragment.id); if (owner) missing.add(owner.note.id); }
  }
  return { bindings, unresolved: source.index.notes.filter(note => missing.has(note.id)) };
}
