import { performancePosition } from './annotation-time.js';
import { figuredBassGroups, removeFilteredFigures } from './figured-bass.js';
import { restoreWindowControlRoles, prepareWrittenWindowControls, repeatWrittenControls, writtenControls, hasLocalSound, placeDisplacedSound, type WrittenControlsTail, type WrittenControl, type ControlPosition } from './project-written-controls.js';
import { writeRoutedPedalBoundaries } from './project-written-pedals.js';
import { playbackFine } from './playback-fine.js';
import Fraction from 'fraction.js';
import type { Element } from '@xmldom/xmldom';
import type { WrittenPedalEdges } from './midi-export-mixed.js';
import { clipNumberFraction, clipRational } from './clip-time.js';
import { playbackPasses } from './global-controls.js';
import { indexMusicXml, type IndexedScoreMeasure, type IndexedScoreNote, type StaffSetup } from './index.js';
import { applyStaffSetup, bindInheritedSetup, localProjectAddress, measureDeclarations, prependMeasureSetup, projectXmlReferences, restoreMeasureDefaults, restoreStaffEntry, writtenStaffDetails, writeMeasureSetup } from './measure-declarations.js';
import { fingeringFields } from './project-tab.js';
import { alignScoreBoundaries } from './measure-structure.js';
import { measureKey, measureTimeline } from './measure-timeline.js';
import { makeTimeClock, makeTimeInsertions, prepareGraceTiming, type GraceTimingObservation } from './midi-export-grace.js';
import { performanceNotes } from './midi-performance.js';
import { occurrenceEdges, playbackContext, playbackHasTail, playbackNoteOccurrences, playbackRuns, type PlaybackRun } from './playback-clock.js';
import { comparePlaybackPoints, playbackContains, playbackItinerary } from './playback-itinerary.js';
import { projectWrittenBeams } from './project-written-beams.js';
import { decimalText } from './rhythm-time.js';
import { measureDivisions, movement, normalizeMeasureDivisions, restoreInheritedDivisions, setInitialDivisions } from './rhythm-xml.js';
import { appendOrderedNoteChild, continuation } from './score-xml-structure.js';
import { appendSoundTie, appendVisualTie, stripTie, structuralTies, type TieEdge } from './note-ties.js';
import { scoreSustainKeys, tieNumber } from './ties.js';
import { ScoreError, type ScoreDocument } from './types.js';
import { appendElement, child, childElements, parseMusicXml } from './xml.js';

export interface WrittenWindowMeasure {
  index: number;
  offset: Fraction;
  start: Fraction;
  traversal: number;
}
interface WindowNote {
  localId: string; cropOffset: Fraction; traversal: number; phase: number;
  boundary?: Partial<Record<TieEdge,string>>;
}
interface TimedSliceNote { note: IndexedScoreNote; start: Fraction; end: Fraction }
type SourcePassage = {start: Fraction; end: Fraction};
interface SliceSetup {
  opening: Element[];
  tail: Map<number, StaffSetup>;
  initial(): ReturnType<typeof measureDeclarations>;
  end(): ReturnType<typeof measureDeclarations>;
}
interface WindowSlice {
  run:PlaybackRun;
  naturalEnd:boolean;
  controlEnd: Fraction;
  start: Fraction;
  end: Fraction;
  traversal: number;
  residuals: TimedSliceNote[];
  active(note: IndexedScoreNote): boolean;
  applies(note: IndexedScoreNote, passes: string | null): boolean;
  controlPosition(control: ReturnType<typeof writtenControls>[number]): { playable:boolean; position:ControlPosition };
  makeTime(note: IndexedScoreNote): Fraction | undefined;
}
type WrittenIndex = ReturnType<typeof indexMusicXml>;
type Clock = ReturnType<typeof measureTimeline>;

function notePosition(note: IndexedScoreNote, clock: Clock) {
  const measure = clock.measureMap.get(measureKey(note.view.partId, note.view.measureIndex))!;
  return { measure, at: clock.at(measure, new Fraction(note.view.at)) };
}

function actualBindings(score: ScoreDocument) {
  const endpoints = new Map<string, { start: Fraction; end: Fraction }>();
  for (const group of score.groups) {
    const put = (id: string, start: Fraction, end: Fraction) => endpoints.set(JSON.stringify([group.id,id]), { start, end });
    if (group.kind === 'midi') {
      for (const note of performanceNotes(group.performance)) put(note.id,
        new Fraction(note.startTick, group.performance.ticksPerQuarterNote), new Fraction(note.endTick, group.performance.ticksPerQuarterNote));
    } else {
      const origin = clipRational(group.sourceOrigin);
      for (const note of group.sources) {
        const start = clipNumberFraction(note.startTime).sub(origin);
        put(note.id, start, start.add(clipNumberFraction(note.duration)));
      }
    }
  }
  return new Map(score.bindings.map(({noteId, source}) => {
    const key = JSON.stringify([source.groupId,source.sourceId]);
    return [noteId,{ ...endpoints.get(key)!, key }];
  }));
}

export function writtenPlaybackClock(index: WrittenIndex, clock: Clock) {
  const itinerary = playbackItinerary(clock), runs = playbackRuns(itinerary), fine = playbackFine(index,clock,itinerary,runs.at(-1));
  const hasGrace = index.view.notes.some(note => note.grace);
  const played = hasGrace ? playbackNoteOccurrences(index, clock, itinerary) : [];
  const eligible = (notes: typeof played) => notes.filter(note => !note.source.alternate);
  const insertions = makeTimeInsertions(eligible(played)), mapTime = makeTimeClock(insertions);
  function writtenControlBeat(time: Fraction) {
    const written = mapTime.inverse(time);
    return mapTime(written,true).equals(time) ? written : undefined;
  }
  function writtenBeat(time: Fraction) {
    const beat = mapTime.inverse(time), shift = fine?.shift;
    if (!fine || !shift || beat.compare(shift.onset)<0) return beat;
    if (beat.compare(fine.terminal)>=0) return shift.nativeEnd.add(beat.sub(fine.terminal));
    return shift.onset.add(beat.sub(shift.onset).mul(shift.nativeEnd.sub(shift.onset)).div(fine.terminal.sub(shift.onset)));
  }
  function performedBeat(written:Fraction,endpoint=false) {
    const shift=fine?.shift;
    let beat=written;
    if (fine && shift && written.compare(shift.onset)>=0) {
      beat=written.compare(shift.nativeEnd)>=0 ? fine.terminal.add(written.sub(shift.nativeEnd))
        : shift.onset.add(written.sub(shift.onset).mul(fine.terminal.sub(shift.onset)).div(shift.nativeEnd.sub(shift.onset)));
    }
    return mapTime(beat,endpoint);
  }
  const end = mapTime(fine?.terminal ?? itinerary.terminal.cursor,true);
  const unfolds = runs.length !== 1 || !runs[0]?.start.equals(0) || !runs[0]?.end.equals(clock.scoreEnd) || itinerary.terminal.reason !== 'end';
  const insideGrace = (time:Fraction) => insertions.some(i=>{
    const at=mapTime(i.at,true);
    return time.compare(at)>0 && time.compare(at.add(i.duration))<0;
  });
  function writtenOccurrences(observe?: (relation: GraceTimingObservation) => void) {
    const notes = hasGrace ? played.map(note => ({...note})) : playbackNoteOccurrences(index, clock, itinerary);
    return { notes, made:prepareGraceTiming(eligible(notes), undefined, undefined, undefined, observe).made };
  }
  return { itinerary,runs,fine,hasGrace,writtenOccurrences,insertions,mapTime,writtenBeat,writtenControlBeat,performedBeat,insideGrace,end,unfolds };
}
function windowSlices(score: ScoreDocument, index: WrittenIndex, clock: Clock, left: Fraction, right: Fraction, naturalTail?:Fraction, passage?:SourcePassage) {
  const passageStart = passage?.start ?? left, passageEnd = passage?.end ?? right;
  const { itinerary,runs,fine,hasGrace,writtenOccurrences,insertions,mapTime,writtenBeat } = writtenPlaybackClock(index,clock);
  const grace = new Map<string, { start: Fraction; end: Fraction; insertion?: Fraction }>();
  const insertionsAt = new Map(insertions.map(item=>[item.at.toFraction(),item.duration]));
  if (hasGrace) {
    const { notes, made } = writtenOccurrences();
    for (const note of notes) if (note.source.view.grace) {
      const insert = made.get(note);
      const shift = insert ? mapTime(insert, true).sub(insert) : undefined;
      grace.set(JSON.stringify([note.runIndex, note.source.view.id]), {
        start: shift ? note.start.add(shift) : mapTime(note.start),
        end: shift ? note.end.add(shift) : mapTime(note.end, true), ...(insert ? { insertion:insert } : {}),
      });
    }
  }
  const start = writtenBeat(left), end = writtenBeat(right);
  const wholeStart = writtenBeat(passageStart), wholeEnd = writtenBeat(passageEnd);
  const bindings = actualBindings(score), slices: WindowSlice[] = [];
  const boundNotes = new Map<string,TimedSliceNote[]>();
  for (const [id, binding] of bindings) {
    const note = index.notes.get(id);
    if (!note) continue;
    const { at } = notePosition(note,clock), group = boundNotes.get(binding.key) ?? [];
    group.push({ note,start:at,end:at.add(note.view.duration) }); boundNotes.set(binding.key,group);
  }
  for (const [traversal, run] of runs.entries()) {
    const terminal = run.cursor.add(run.end.sub(run.start));
    const entry = (at:Fraction) => at.compare(run.cursor)<0 ? run.start : run.start.add(at.sub(run.cursor));
    const exit = (at:Fraction) => at.compare(terminal)>0 ? run.end : run.start.add(at.sub(run.cursor));
    const a = entry(start), b = exit(end);
    if (a.compare(b) > 0) continue;
    const retainedStart = entry(wholeStart), retainedEnd = exit(wholeEnd);
    function applies(note: IndexedScoreNote, passes: string | null) {
      if (!passes) return true;
      const { measure, at } = notePosition(note, clock), point = itinerary.point(measure, at, note.element);
      return itinerary.applies(playbackPasses(passes), point, playbackContext(run,point));
    }
    const naturalEnd = playbackHasTail(itinerary,run);
    const controlEnd = naturalTail && naturalEnd ? b.add(naturalTail) : b;
    // When a cut lands in the release tail, its offset controls still belong to the last written bar.
    const controlStop = naturalTail && naturalEnd ? passageEnd : right;
    function controlPosition(control:ReturnType<typeof writtenControls>[number]) {
      const {at,pass} = control;
      const measure = clock.measureMap.get(measureKey(control.measure.partId,control.measure.measureIndex))!;
      const element = measure.entries[control.entryIndex]!.node as Element;
      const point=itinerary.point(measure,at,element);
      const playable = itinerary.applies(playbackPasses(pass),point,playbackContext(run,point));
      let position:ControlPosition;
      const actual = mapTime(run.cursor.add(at.sub(run.start)),true);
      if (comparePlaybackPoints(point,run.from)<0 || actual.compare(left)<0) position = 'before';
      else if (actual.equals(controlStop)) position = naturalTail && naturalEnd ? 'inside' : 'edge';
      else if (actual.compare(controlStop)>0 || !naturalEnd && !playbackContains(run,point)) position = 'after';
      else position = 'inside';
      return { playable,position };
    }
    function makeTime(note:IndexedScoreNote) {
      const insertion=grace.get(JSON.stringify([traversal,note.view.id]))?.insertion;
      if (!insertion) return undefined;
      const start=mapTime(insertion,true), end=start.add(insertionsAt.get(insertion.toFraction())!);
      const from=passageStart.compare(start)>0?passageStart:start, to=passageEnd.compare(end)<0?passageEnd:end;
      return to.sub(from);
    }
    function active(note: IndexedScoreNote) {
      if (!applies(note,note.element.getAttribute('time-only'))) return false;
      if (note.view.grace) {
        const span = grace.get(JSON.stringify([traversal,note.view.id]));
        if (span?.insertion) {
          // One group owns the insertion, even when a continuous performance has a cut inside it.
          const onset = mapTime(span.insertion, true);
          const entry = onset.compare(passageStart) < 0 ? passageStart : onset;
          return entry.compare(left) >= 0 && entry.compare(right) < 0 &&
            span.start.compare(passageEnd) < 0 && span.end.compare(passageStart) > 0;
        }
        return !!span && span.start.compare(right) < 0 &&
          ((note.view.cue || note.alternate) ? span.start.compare(left) >= 0 : span.end.compare(left) > 0);
      }
      const bound = bindings.get(note.view.id);
      const fineEnd = traversal===runs.length-1 ? fine?.ends.get(note.view.id) : undefined;
      if (fineEnd && mapTime(fineEnd,true).compare(left)<=0) return false;
      if (!bound) return true;
      const on = bound.start.compare(run.start) < 0 ? run.start : bound.start;
      const off = bound.end.compare(run.end) > 0 ? run.end : bound.end;
      if (off.compare(on) <= 0) return false;
      const start = mapTime(run.cursor.add(on.sub(run.start))), end = mapTime(fineEnd ?? run.cursor.add(off.sub(run.start)), true);
      return start.compare(passageEnd) < 0 && end.compare(passageStart) > 0;
    }
    const graceAtBoundary = hasGrace && [...index.notes.values()].some(note => {
      if (!note.view.grace) return false;
      const { at, measure } = notePosition(note,clock);
      return at.equals(b) && playbackContains(run, itinerary.point(measure,at,note.element)) && active(note);
    });
    if (a.compare(b) < 0 || graceAtBoundary) {
      const residuals: TimedSliceNote[] = [];
      for (const notes of boundNotes.values()) {
        const current = notes.filter(member=>active(member.note));
        // A recording offset needs its own head only if the entire passage misses the quantized note.
        if (!current.length || current.some(member=>member.start.compare(retainedEnd)<0 && member.end.compare(retainedStart)>0)) continue;
        const edges = bindings.get(current[0]!.note.view.id)!;
        const elapsed = (point:Fraction) => run.cursor.add(point.sub(run.start));
        const map = (point:Fraction) => run.start.add(writtenBeat(point).sub(run.cursor));
        const onset = map(mapTime(elapsed(edges.start))), finish = map(mapTime(elapsed(edges.end),true));
        const from = onset.compare(retainedStart)<0 ? retainedStart : onset, to = finish.compare(retainedEnd)>0 ? retainedEnd : finish;
        if (from.compare(to)>=0 || from.compare(b)>=0 || to.compare(a)<=0) continue;
        const nearest = [...current].sort((x,y)=>x.start.sub(from).abs().compare(y.start.sub(from).abs()))[0]!;
        residuals.push({ note:nearest.note,start:from,end:to });
      }
      slices.push({ start:a,end:b,run,naturalEnd,controlEnd,traversal,residuals,active,applies,controlPosition,makeTime });
    }
  }
  return { slices, span:end.sub(start), end:mapTime(fine?.terminal ?? itinerary.terminal.cursor,true) };
}

function cutLayouts(clock: Clock, edges: Fraction[]) {
  return clock.intervals.flatMap(interval => {
    if (interval.start.equals(interval.end)) return [interval];
    const stops = [interval.start, ...edges.filter(at => at.compare(interval.start) > 0 && at.compare(interval.end) < 0), interval.end];
    return stops.slice(0,-1).map((at, i) => ({ ...interval, start: at, end: stops[i+1]! }));
  });
}

function retainChordMembers(notes: IndexedScoreNote[], removed: ReadonlySet<string>, divisions?:Fraction) {
  const clusters = new Map<string,IndexedScoreNote[]>();
  for (const note of notes) {
    const cluster = clusters.get(note.chordLeaderId) ?? [];
    cluster.push(note); clusters.set(note.chordLeaderId,cluster);
  }
  for (const cluster of clusters.values()) {
    const first = cluster[0]!, keep = cluster.filter(note => !removed.has(note.view.id));
    if (!keep.includes(first) && !first.view.grace) {
      const promoted = keep[0], anchor = keep.at(-1) ?? first;
      const tail = new Fraction(first.view.duration).sub(promoted?.view.duration ?? 0);
      if (tail.compare(0) > 0) movement(first.element.parentNode as Element, anchor.element.nextSibling, new Fraction(0), tail, divisions ?? new Fraction(anchor.divisions));
    }
    const promoted = keep[0] && child(keep[0].element,'chord');
    if (promoted) promoted.parentNode!.removeChild(promoted);
    for (const note of cluster) if (removed.has(note.view.id)) note.element.parentNode!.removeChild(note.element);
  }
}

function detachNavigation(measure: Element) {
  for (const bar of childElements(measure,'barline')) for (const mark of childElements(bar)) {
    if (['repeat','ending'].includes(mark.localName!)) bar.removeChild(mark);
  }
  for (const sound of Array.from(measure.getElementsByTagName('sound'))) for (const name of ['forward-repeat','segno','coda','dacapo','dalsegno','tocoda','fine']) sound.removeAttribute(name);
}

/** A split note carries an attack on its first performed fragment and a release on its last. */
function writtenOccurrenceEdges(note:IndexedScoreNote, original:IndexedScoreNote, at:Fraction, originalAt:Fraction, slice:WindowSlice) {
  const updates: {element:Element; field:'attack'|'release'; value:Fraction}[] = [];
  const {run,traversal,naturalEnd} = slice;
  const edges = occurrenceEdges(original,originalAt,run,traversal,naturalEnd);
  const originalEnd = originalAt.add(original.view.duration);
  const first = originalAt.compare(run.start)<0 ? run.start : originalAt;
  const last = originalEnd.compare(run.end)>0 ? run.end : originalEnd;
  for (const field of ['attack','release'] as const) {
    if (!original.element.hasAttribute(field)) continue;
    const owns = field==='attack' ? at.equals(first) : at.add(note.view.duration).equals(last);
    if (!owns) continue;
    const current = new Fraction(note.element.getAttribute(field) ?? 0).div(note.divisions);
    if (!edges[field].equals(current)) updates.push({element:note.element,field,value:edges[field]});
  }
  return updates;
}

function activeTieNumber(note: IndexedScoreNote, edge: TieEdge) {
  if (note.alternate || structuralTies(note.element).some(mark => mark.getAttribute('type') === edge))
    return tieNumber(note, edge);
}

/** Alternative attacks may share one release. Resolve the active pass before pairing endpoints. */
function writtenSustains(source: WrittenIndex, bindings: ScoreDocument['bindings']) {
  const conditional = [...source.notes.values()].filter(({element}) => element.hasAttribute('time-only') ||
    childElements(element,'tie').some(mark => mark.hasAttribute('time-only')));
  const shared = conditional.length ? undefined : scoreSustainKeys(source.notes,bindings);
  return (index: WrittenIndex, slice: WindowSlice) => {
    if (shared) return shared;
    const notes = new Map(index.notes);
    for (const prior of conditional) {
      if (!slice.applies(prior,prior.element.getAttribute('time-only'))) {
        notes.delete(prior.view.id);
        continue;
      }
      const {element} = notes.get(prior.view.id)!;
      for (const type of ['start','stop']) {
        const marks = childElements(element,'tie').filter(value=>value.getAttribute('type')===type);
        for (const mark of marks) {
          if (!slice.applies(prior,mark.getAttribute('time-only'))) element.removeChild(mark);
          else mark.removeAttribute('time-only');
        }
        if (marks.length && marks.every(mark=>!mark.parentNode)) stripTie(element,type);
      }
    }
    return scoreSustainKeys(notes,bindings);
  };
}

function cutWrittenSlice(xml: string, source: WrittenIndex, sourceClock: Clock, slice: WindowSlice, readSustains: ReturnType<typeof writtenSustains>,
  performedPedals:boolean, carryControls:boolean) {
  const doc = parseMusicXml(xml,true), index = indexMusicXml(doc), clock = measureTimeline(index);
  const sustains = readSustains(index,slice);
  const owners = new Map<string,string>(), metronomes = new Set<string>();
  const controls = new Map<string, Parameters<typeof prepareWrittenWindowControls>[0]>();
  for (const control of writtenControls(index.measures, clock)) {
    const { measure } = control;
    const route = controls.get(measure.partId) ?? [];
    route.push({ ...control, ...slice.controlPosition(control) });
    controls.set(measure.partId, route);
  }
  const existingIds = new Set(Array.from(doc.documentElement!.getElementsByTagName('*')).flatMap(node=>node.hasAttribute('id') ? [node.getAttribute('id')!] : []));
  let serial = 0;
  const fragmentId = () => {
    let id: string;
    do { id = 'ls-window-fragment-' + ++serial; } while (existingIds.has(id));
    return id;
  };
  const boundaries = [...new Map([slice.start,slice.end,...slice.residuals.flatMap(note=>[note.start,note.end])].map(at=>[at.toFraction(),at])).values()].sort((a,b)=>a.compare(b));
  for (const segment of alignScoreBoundaries(fragmentId,doc,index,clock,cutLayouts(clock,boundaries))) {
    owners.set(segment.noteId,owners.get(segment.originalId) ?? segment.originalId);
  }
  const nativeMeasures = new Map(index.measures.map(measure=>[measure.element,measure]));
  const aligned = indexMusicXml(doc), layout = measureTimeline(aligned), visible = new Map<Element,WrittenWindowMeasure>();
  const alignedMeasures = new Map(aligned.measures.map(measure=>[measure.element,measure]));
  const waits = new Map<Element,Fraction>();
  const routes = new Map<string,WindowNote>();
  const notes = new Map<string,IndexedScoreNote[]>();
  for (const note of aligned.notes.values()) {
    const key = measureKey(note.view.partId,note.view.measureIndex), list = notes.get(key) ?? [];
    list.push(note); notes.set(key,list);
  }
  const selected = new Map<string,Element[]>(), endings = new Map<string,WrittenControlsTail>();
  const retainedControls = new Map<string, WrittenControl[]>();
  const inheritedCopies: Element[] = [];
  const staffBounds = new Map<string, SliceSetup>();
  for (const part of aligned.view.parts) {
    const measures = aligned.measures.filter(measure => measure.partId === part.id);
    const kept: Element[] = [], real = new Map<string, { note: IndexedScoreNote; at: Fraction }[]>();
    const declared = controls.get(part.id) ?? [], plan = prepareWrittenWindowControls(declared,slice.start,slice.controlEnd,performedPedals,carryControls);
    const inactive = new Set(declared.filter(item=>!item.playable).map(item=>item.sound).filter((sound):sound is Element=>!!sound));
    const history: WrittenControl[] = [];
    let tail: WrittenControlsTail | undefined;
    selected.set(part.id, kept);
    const bars = measures.flatMap(measure => {
      const start = layout.start(measure), zero = measure.span.equals(0);
      const ownNotes = notes.get(measureKey(part.id,measure.measureIndex)) ?? [];
      const left = start.compare(slice.start) >= 0, right = start.compare(slice.end);
      // At a repeat or the source end, several physical bars can share the exit beat.
      // Keep the zero-time bars actually visited before the jump, in their written order.
      const native = zero ? nativeMeasures.get(measure.element) : undefined;
      const interval = native && clock.intervalAt(native, start);
      if (interval !== undefined && (interval < slice.run.firstInterval || interval > slice.run.lastInterval)) return [];
      const atExit = zero && right === 0 && start.equals(slice.run.end);
      const graceOnly = right === 0 && ownNotes.some(note => {
        const prior = source.notes.get(owners.get(note.view.id) ?? note.view.id);
        return !!prior && note.view.grace && slice.active(prior) && new Fraction(note.view.at).equals(measure.start);
      });
      return left && (right < 0 || atExit || graceOnly) ? [{measure,start,zero,ownNotes,right,graceOnly}] : [];
    });
    const retained = new Set(bars.map(bar=>bar.measure.element));
    const retainedControlsInBars = new Set(bars.filter(bar=>!bar.graceOnly || bar.zero).map(bar=>bar.measure.element));
    const displaced = new Map<IndexedScoreMeasure,{control:typeof declared[number]; offset:Fraction; fromEarlier:boolean}[]>();
    if (bars.length) for (const control of declared) {
      if (!control.playable || control.alternate || control.position !== 'inside' || !hasLocalSound(control)) continue;
      const owner = control.direction ?? control.sound!;
      if (retainedControlsInBars.has(owner.parentNode as Element)) continue;
      const fromEarlier = alignedMeasures.get(owner.parentNode as Element)!.measureIndex < bars[0]!.measure.measureIndex;
      const target = layout.locate(part.id,control.at,fromEarlier ? 'end' : 'start',control.phase);
      const measure = target.kind === 'measure' && retained.has(target.measure.element) ? target.measure :
        (fromEarlier ? bars[0]! : bars.at(-1)!).measure;
      const points = displaced.get(measure) ?? [];
      points.push({control,offset:control.at.sub(layout.start(measure)),fromEarlier});
      displaced.set(measure,points);
    }
    for (const {measure,start,zero,ownNotes,right,graceOnly} of bars) {
      const opening = !kept.length, removed = new Set<string>();
      const made = new Map(ownNotes.flatMap(note=> {
        const prior=source.notes.get(owners.get(note.view.id)??note.view.id);
        const make=prior?.view.grace && slice.active(prior) ? slice.makeTime(prior) : undefined;
        return make ? [[note.element,make] as const] : [];
      }));
      const edges = ownNotes.flatMap(note => {
        const prior = source.notes.get(owners.get(note.view.id) ?? note.view.id);
        if (!prior || prior.alternate || prior.view.cue || prior.view.kind==='rest' ||
          !prior.element.hasAttribute('attack') && !prior.element.hasAttribute('release') || !slice.active(prior)) return [];
        return writtenOccurrenceEdges(note,prior,layout.at(measure,new Fraction(note.view.at)),notePosition(prior,sourceClock).at,slice);
      });
      const moved = displaced.get(measure) ?? [];
      const offsets = [...edges.flatMap(edge=>edge.value.equals(0) ? [] : [edge.value]), ...moved.map(point=>point.offset)];
      const uniform = made.size || graceOnly || offsets.length ? measureDivisions(measure,[...made.values(),...offsets]) : undefined;
      if (uniform) {
        if (offsets.length) {
          const next = layout.measureMap.get(measureKey(part.id,measure.measureIndex+1));
          if (next) restoreInheritedDivisions(next);
        }
        normalizeMeasureDivisions(measure,uniform);
      }
      for (const {element,field,value} of edges) {
        if (value.equals(0)) element.removeAttribute(field);
        else element.setAttribute(field,decimalText(value.mul(uniform!)));
      }
      const residuals = slice.residuals.filter(note=>note.note.view.partId===part.id &&
        start.compare(note.start)>=0 && start.add(measure.span).compare(note.end)<=0 && measure.span.compare(0)>0);
      for (const note of ownNotes) {
        const localId = owners.get(note.view.id) ?? note.view.id, prior = source.notes.get(localId);
        const at = layout.at(measure,new Fraction(note.view.at));
        const coversRest = note.view.kind==='rest' && residuals.some(({note:sourceNote})=>sourceNote.view.staff===note.view.staff && sourceNote.view.voice===note.view.voice);
        if (!prior || coversRest || !slice.active(prior) || right === 0 && (!note.view.grace || !at.equals(slice.end))) { removed.add(note.view.id); continue; }
        const original = notePosition(prior,sourceClock);
        routes.set(note.view.id,{ localId, cropOffset: at.sub(original.at), traversal:slice.traversal, phase:sourceClock.controlPhase(original.at,sourceClock.intervalAt(original.measure,original.at)!) });
        note.element.removeAttribute('time-only');
        const make=made.get(note.element);
        if (make) child(note.element,'grace')!.setAttribute('make-time',decimalText(make.mul(uniform!)));
        const group = sustains.get(localId)!, groupNotes = real.get(group) ?? [];
        groupNotes.push({ note, at }); real.set(group,groupNotes);
      }
      // An invisible carry at the opening positions the first surviving change on that note.
      if (opening && start.equals(slice.start) && !start.equals(0)) {
        for (const columns of figuredBassGroups(measure.element).values()) {
          if (columns.every(c=>c.getAttribute('print-object')==='no' && !existingIds.has(c.getAttribute('id')!)))
            for (const column of columns) measure.element.removeChild(column);
        }
      }
      if (removed.size) removeFilteredFigures(measure.element,removed);
      retainChordMembers(ownNotes,removed,uniform);
      if (residuals.length) {
        const cursor = measure.entries.at(-1)?.after ?? new Fraction(0), units = uniform ?? measure.entries.at(-1)?.divisions ?? measure.divisions;
        const ending = childElements(measure.element,'barline').find(bar=>(bar.getAttribute('location')??'right')==='right');
        for (const residual of residuals) {
          const tail = continuation(residual.note.element,fragmentId);
          const ratio = child(tail,'time-modification'); if (ratio) tail.removeChild(ratio);
          appendOrderedNoteChild(tail,'duration').textContent=decimalText(measure.span.mul(units));
          const anchor = notePosition(residual.note,sourceClock);
          const route: WindowNote = { localId:residual.note.view.id,cropOffset:start.sub(anchor.at),traversal:slice.traversal,phase:sourceClock.controlPhase(anchor.at,sourceClock.intervalAt(anchor.measure,anchor.at)!) };
          routes.set(tail.getAttribute('id')!,route);
          const connect = (edge:TieEdge, boundary:boolean) => {
            appendSoundTie(tail,edge);
            appendVisualTie(tail,edge);
            if (boundary) (route.boundary ??= {})[edge] = JSON.stringify([sustains.get(route.localId),'1']);
          };
          const end = start.add(measure.span);
          if (start.compare(residual.start)>0) connect('stop',start.equals(slice.start));
          if (end.compare(residual.end)<0) connect('start',end.equals(slice.end));
          movement(measure.element,ending??null,cursor,new Fraction(0),units);
          measure.element.insertBefore(tail,ending??null);
          movement(measure.element,ending??null,measure.span,cursor,units);
        }
      }
      let inherited: Element[] = [];
      if (opening) {
        inherited=prependMeasureSetup(measures,measure,decimalText(uniform??measure.divisions),layout);
        measure.element.removeAttribute('non-controlling');
      }
      if (graceOnly && !zero) {
        const group = ownNotes.filter(note => !removed.has(note.view.id));
        const setup = childElements(measure.element,'attributes').find(attrs=>child(attrs,'divisions'));
        for (const node of childElements(measure.element)) if (node !== setup && !group.some(note => note.element === node)) measure.element.removeChild(node);
        const attrs = setup ?? appendElement(measure.element,'attributes');
        for (const time of childElements(attrs,'time')) attrs.removeChild(time);
        appendElement(appendElement(attrs,'time'),'senza-misura');
      }
      const native = nativeMeasures.get(measure.element), origin = native
        ? { index:native.measureIndex, offset:start.sub(clock.start(native)) }
        : (()=>{ const item=sourceClock.locate(part.id,start); return item.kind==='measure' ? { index:item.measure.measureIndex, offset:item.offset } : undefined; })();
      if (origin) visible.set(measure.element,{ ...origin,start,traversal:slice.traversal });
      else waits.set(measure.element,start);
      const split = !native || !measure.span.equals(native.span);
      if (split) measure.element.setAttribute('implicit','yes');
      for (const sound of Array.from(measure.element.getElementsByTagName('sound'))) {
        if (inactive.has(sound)) {
          const parent=sound.parentNode as Element;
          if (parent.localName==='direction') for (const type of childElements(parent,'direction-type')) {
            for (const pedal of childElements(type,'pedal')) type.removeChild(pedal);
            if (!childElements(type).length) parent.removeChild(type);
          }
          parent.removeChild(sound);
          if (parent.localName==='direction' && !childElements(parent,'direction-type').length) parent.parentNode!.removeChild(parent);
        } else sound.removeAttribute('time-only');
      }
      detachNavigation(measure.element);
      if (moved.length) {
        const first = childElements(measure.element).find(value=>!['attributes','print','bookmark','link'].includes(value.localName!) &&
          !(value.localName==='barline' && value.getAttribute('location')==='left')) ?? null;
        const barline = childElements(measure.element,'barline').find(bar=>(bar.getAttribute('location')??'right')==='right') ?? null;
        const cursor = graceOnly ? new Fraction(0) : measure.entries.at(-1)?.after ?? new Fraction(0);
        for (const {control,offset,fromEarlier} of moved)
          placeDisplacedSound(control,measure.element,fromEarlier ? first : barline,(fromEarlier ? offset : offset.sub(cursor)).mul(uniform!));
      }
      history.push(...plan.enter(measure, start, opening, graceOnly ? new Fraction(0) : measure.span));
      if (opening) {
        inheritedCopies.push(...inherited.filter(node => measure.element.contains(node)));
        staffBounds.set(part.id, {
          opening: writtenStaffDetails(measure, true), tail: new Map(),
          initial: () => measureDeclarations(measures,measure.measureIndex,true),
          end: () => measureDeclarations(measures,bars.at(-1)!.measure.measureIndex+1),
        });
      }
      applyStaffSetup(staffBounds.get(part.id)!.tail, writtenStaffDetails(measure));
      kept.push(measure.element);
      const last = measure.entries.at(-1);
      tail = { cursor:graceOnly ? new Fraction(0) : last?.after ?? new Fraction(0), end:graceOnly ? new Fraction(0) : measure.span,
        divisions:uniform ?? last?.divisions ?? measure.divisions };
    }
    if (tail) {
      const close = slice.controlEnd.equals(slice.end) ? plan.close(kept.at(-1)!,tail.cursor,tail.end,tail.divisions) : undefined;
      for (const id of restoreWindowControlRoles(declared, retained, kept.at(-1)!, tail, staffBounds.get(part.id)!.tail, slice.controlEnd)) metronomes.add(id);
      history.push(...declared.filter(control => control.playable && !control.alternate && control.position === 'inside'));
      if (close) history.push(close);
      retainedControls.set(part.id, history);
      endings.set(part.id,tail);
    }
    // Keep the actual sound and engraving marks until both sides of a cut have been placed.
    function boundaryTie(note: IndexedScoreNote, at: Fraction, edge: TieEdge, sustain: string) {
      const number = activeTieNumber(note, edge);
      const cut = edge === 'stop' ? slice.start : slice.end;
      if (number === undefined || !at.equals(cut) || cut.equals(slice.run.start) || cut.equals(slice.run.end)) {
        stripTie(note.element, edge);
        return;
      }
      const route = routes.get(note.view.id)!;
      (route.boundary ??= {})[edge] = JSON.stringify([sustain,number]);
    }
    for (const [sustain,members] of real) {
      members.sort((a,b)=>a.at.compare(b.at));
      const first = members[0]!, last = members.at(-1)!;
      boundaryTie(first.note,first.at,'stop',sustain);
      for (let i=1; i<members.length; i++) {
        const prior=members[i-1]!, next=members[i]!;
        const start = activeTieNumber(prior.note,'start');
        if (prior.at.add(prior.note.view.duration).equals(next.at) && start !== undefined && start === activeTieNumber(next.note,'stop')) continue;
        stripTie(prior.note.element,'start'); stripTie(next.note.element,'stop');
      }
      boundaryTie(last.note,last.at.add(last.note.view.duration),'start',sustain);
    }
  }
  projectWrittenBeams(index, aligned, layout, id => routes.get(id)?.localId);
  const measures = Array.from(selected.values()).flat();
  let inheritedAddresses: Map<string, string> | undefined;
  if (inheritedCopies.length) {
    const cropped = new Set(Array.from(routes.values()).filter(note => !note.cropOffset.equals(0)).map(note => note.localId));
    const fields = Array.from(cropped).flatMap(id => {
      const note = source.notes.get(id)!;
      return note.view.tab ? fingeringFields(note.element) : [];
    });
    inheritedAddresses = bindInheritedSetup(inheritedCopies, measures, doc.documentElement!, fields);
  }
  const address = localProjectAddress(measures, id => `ls-window.${slice.traversal}.${id}`);
  return { selected, visible, waits, routes, endings, retainedControls, staffBounds, address, inheritedAddresses, metronomes };
}

export function writtenWindow(xml: string, score: ScoreDocument, start: Fraction, end: Fraction, silent = false, duration = end.sub(start), naturalTail?:Fraction,
  playback?:{ continuation: boolean; run: SourcePassage | undefined; pedals:()=>Map<string,WrittenPedalEdges> | undefined }) {
  const result = parseMusicXml(xml,true), source = indexMusicXml(result), sourceClock = measureTimeline(source);
  const path = silent ? { slices:[],span:end.sub(start),end:start } : windowSlices(score,source,sourceClock,start,end,naturalTail,playback?.run);
  const slices = path.slices;
  const channelResets = new Set<Element>();
  const notes = new Map<string,WindowNote>(), positions = new Map<Element,WrittenWindowMeasure>();
  const spaces=new Map<Element,{role:'trailing'|'silent'|'async';at:Fraction;traversal?:number}>();
  const sustains = writtenSustains(source, score.bindings);
  const local = playback && slices.length ? writtenControls(source.measures,sourceClock).filter(c=>!c.alternate) : [];
  const pedalEdges = local.some(c=>c.specs.pedals.length) ? playback?.pedals() : undefined;
  const slicePlans = slices.map((slice, i) => {
    const carryControls = !!playback?.continuation && i === 0 && !slice.start.equals(slice.run.start);
    return {slice,...cutWrittenSlice(xml,source,sourceClock,slice,sustains,!!pedalEdges,carryControls)};
  });
  const leading = start.compare(0) < 0 ? (end.compare(0) <= 0 ? end.sub(start) : start.neg()) : new Fraction(0);
  const first = start.add(leading);
  const stop = path.end.compare(end) < 0 ? path.end : end;
  const covered = stop.compare(first) > 0 ? stop.sub(first) : new Fraction(0);
  const slack = duration.sub(leading).sub(covered);
  for (const part of childElements(result.documentElement!,'part')) {
    const id = part.getAttribute('id')!;
    for (const measure of childElements(part,'measure')) part.removeChild(measure);
    if (leading.compare(0) > 0) appendSpace(part,leading);
    let previous: { controls: WrittenControl[]; copies: Element[]; tail: WrittenControlsTail; setup: SliceSetup | undefined } | undefined;
    for (const plan of slicePlans) {
      const measures = plan.selected.get(id)!;
      if (!measures.length) {
        spaces.set(appendSpace(part,plan.slice.end.sub(plan.slice.start)),{role:'async',at:plan.slice.start,traversal:plan.slice.traversal});
        continue;
      }
      const unique = (value: string) => `ls-window.${plan.slice.traversal}.${value}`;
      const declarations = new Set(Array.from(result.getElementsByTagName('score-instrument')).map(node => node.getAttribute('id')));
      const list = child(result.documentElement!, 'part-list')!;
      for (const node of Array.from(list.getElementsByTagName('*'))) {
        for (const id of [node.getAttribute('id'), node.getAttribute('xml:id')]) if (id) declarations.add(id);
      }
      const address = plan.address;
      const copies: Element[] = [];
      for (const measure of measures) {
        const imported = result.importNode(measure,true), origin = plan.visible.get(measure);
        if (origin) positions.set(imported,origin);
        const wait=plan.waits.get(measure);
        if (wait) spaces.set(imported,{role:'async',at:wait,traversal:plan.slice.traversal});
        const entries = [imported, ...Array.from(imported.getElementsByTagName('*'))];
        for (const entry of entries) {
          const raw = entry.getAttribute('id');
          if (raw && !declarations.has(raw)) {
            const key = unique(raw); entry.setAttribute('id',key);
            const note = plan.routes.get(raw); if (note) notes.set(key,note);
          }
          projectXmlReferences(entry, address);
        }
        part.appendChild(imported); copies.push(imported);
      }
      const controls = plan.retainedControls.get(id) ?? [];
      if (previous) repeatWrittenControls(part,copies[0]!,previous.copies,previous.tail,
        {previous:previous.controls, opening:controls, at:plan.slice.start, address:id => id, channelResets,performedPedals:!!pedalEdges});
      const bounds = plan.staffBounds.get(id);
      if (previous?.setup && bounds) {
        const attrs = childElements(copies[0]!, 'attributes')[0]!;
        restoreMeasureDefaults(attrs,previous.setup.end(),bounds.initial());
        restoreStaffEntry(attrs,previous.setup.tail,bounds.opening);
        writeMeasureSetup(attrs,childElements(attrs));
      }
      previous = { controls, copies, tail:plan.endings.get(id)!, setup:bounds };
    }
    if (slack.compare(0)>0 || !childElements(part,'measure').length) {
      const padding=appendSpace(part,slack.compare(0)>0 ? slack : path.span);
      spaces.set(padding,{role:slices.length?'trailing':'silent',at:first.add(covered)});
    }
  }
  const inheritedAddresses = new Map<string, string>();
  for (const plan of slicePlans) for (const [local, copy] of plan.inheritedAddresses ?? []) {
    inheritedAddresses.set(JSON.stringify([plan.slice.traversal,local]),plan.address(copy));
  }
  let missingPedals:ReturnType<typeof writeRoutedPedalBoundaries> = [];
  if (pedalEdges?.size) {
    const before=indexMusicXml(result), clock=measureTimeline(before);
    missingPedals=writeRoutedPedalBoundaries(result.documentElement!,before,clock,score.groups,pedalEdges,channelResets,
      writtenPlaybackClock(before,clock).writtenControlBeat);
  }
  const index = indexMusicXml(result), clock = measureTimeline(index);
  const metronomes = new Map<string,boolean>();
  if (slicePlans.some(plan => plan.metronomes.size)) {
    const originalDirections = new Map(source.annotations.directions.map(dir => [dir.view.id,dir]));
    for (const {slice, address, metronomes:ids} of slicePlans) for (const id of ids) {
      const original = originalDirections.get(id)!;
      const target = performancePosition(original.element, sourceClock.start(original.measure).add(original.before), original.divisions, original.element);
      const useAnchor = target.compare(slice.start) < 0 || target.compare(slice.controlEnd) > 0;
      metronomes.set(address(id),useAnchor);
    }
  }
  return { root:result.documentElement!, index, clock, notes, positions, spaces, slices:slices.map(s=>({start:s.start,end:s.end,traversal:s.traversal})), inheritedAddresses, channelResets, metronomes, missingPedals };
}

function appendSpace(part: Element, span: Fraction) {
  const measure = appendElement(part,'measure'); measure.setAttribute('number',''); measure.setAttribute('implicit','yes');
  const divisions = new Fraction(span.d); setInitialDivisions(measure,divisions);
  if (span.equals(0)) appendElement(appendElement(child(measure,'attributes')!,'time'),'senza-misura');
  movement(measure,null,new Fraction(0),span,divisions);
  return measure;
}

export function windowCanonicalId(id: string) {
  const match = /^ls-window\.(\d+)\.(.*)$/u.exec(id);
  if (!match) return undefined;
  return { traversal:Number(match[1]), localId:match[2]! };
}

export function invalidWindowPosition(): never {
  throw new ScoreError('invalid-edit', 'Choose a written beat in the score occurrence or open its source.');
}
