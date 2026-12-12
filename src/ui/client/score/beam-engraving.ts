import Fraction from 'fraction.js';
import { appendOrderedNoteChild } from '../../../score/score-xml-structure.js';
import { hasBeamFlag } from '../../../score/beam-flags.js';
import { measureKey } from '../../../score/measure-timeline.js';
import type { indexMusicXml, IndexedScoreNote } from '../../../score/index.js';
import type { MarkedTuplet } from '../../../score/rhythm-tuplets.js';
import { beamDepth, beamGroups, beamLevel } from '../../../score/rhythm-beams.js';
import { child, childElements, directText } from '../../../score/xml.js';
import type { Beam, EngravingRules, GraphicalMusicSheet, GraphicalVoiceEntry, MusicSheet, Note, VexFlowGraphicalNote, VexFlowMeasure, VexFlowVoiceEntry } from 'opensheetmusicdisplay';

export function beamMarkAddress(part: string, measure: number, staff: number, voice: string, cue: boolean, offset: string): string {
  return JSON.stringify([part,measure,staff,voice,cue,offset]);
}

/** A cut inside a note creates two tied stems. The left stem keeps the
 * incoming connection, and the right one takes the outgoing connection. */
export function splitBeamMarks(left: IndexedScoreNote, right: IndexedScoreNote) {
  for (const mark of childElements(left.element, 'beam')) {
    const value = directText(mark).trim(), next = appendOrderedNoteChild(right.element, 'beam');
    next.setAttribute('number', String(beamLevel(mark)));
    mark.textContent = value === 'begin' || value.endsWith(' hook') ? 'begin' : 'continue';
    next.textContent = value === 'end' || value.endsWith(' hook') ? 'end' : 'continue';
  }
}

type Index = ReturnType<typeof indexMusicXml>;

type AutomaticLane = { meter?: { start: string; beat: Fraction }; notes: IndexedScoreNote[] };

/** OSMD opens a new run on a metrical beat. VexFlow limits each run to a
 * quarter and carries an overflowing note into the next one. Keep both clocks
 * on the original measure across all its render columns. */
function automaticRuns(lanes: Map<string, AutomaticLane>) {
  const groups: IndexedScoreNote[][] = [];
  for (const { meter, notes } of lanes.values()) {
    let run: IndexedScoreNote[] = [], length = new Fraction(0), end: Fraction | undefined;
    for (const note of notes.sort((a,b) => new Fraction(a.view.at).compare(b.view.at))) {
      const at = new Fraction(note.view.at), duration = new Fraction(note.view.duration);
      if (!end?.equals(at) || meter && (at.sub(meter.start).divisible(meter.beat) || length.add(duration).compare(1) > 0)) {
        run = [];
        length = new Fraction(0);
        groups.push(run);
      }
      run.push(note);
      length = length.add(duration);
      end = at.add(duration);
    }
  }
  return groups;
}

/** OSMD reads tags in file order and closes a beam at each render column.
 * Resolve complete runs on the written measure clock before handing them to OSMD. */
export function takeSharedBeams(canonical: Index, rendered: Index, owners: Map<string,string>,
  bounds: Map<string,{left:number;right:number}>, sliced: boolean, tuplets: Iterable<MarkedTuplet>) {
  const notes = rendered.notes, parts = new Map(rendered.view.parts.map(part => [part.id, part.measures]));
  const written: IndexedScoreNote[] = [], automatic = new Map<string, AutomaticLane>();
  // Nested groups own their individual stems. The outer tuplet can still
  // have a continuous run on either side of the inner one.
  const brackets = new Map<string, MarkedTuplet>();
  for (const group of tuplets) for (const member of group.notes) {
    const current = brackets.get(member.view.id);
    if (!current || group.view.depth > current.view.depth) brackets.set(member.view.id, group);
  }
  for (const note of notes.values()) {
    const { element, view } = note;
    if (view.grace || view.chord) continue;
    if (child(element, 'beam')) { written.push(note); continue; }
    const owner = owners.get(view.id)!, group = brackets.get(owner);
    if (!sliced && !group || view.kind === 'rest' || hasBeamFlag(element)) continue;
    const original = canonical.notes.get(owner)!.view;
    const {partId,measureIndex,voice,cue} = original;
    const { left, right } = bounds.get(measureKey(partId, measureIndex))!;
    if (group) {
      if (!group.stop || group.ambiguous || original.duration !== view.duration) continue;
      const first = notes.get(group.notes[0]!.view.id)!, last = notes.get(group.notes.at(-1)!.view.id)!;
      if (first.view.measureIndex === last.view.measureIndex) continue;
    } else if (left === right || child(element, 'time-modification')) continue;
    if (beamDepth(element, new Fraction(view.duration)) < 1) continue;
    const measures = parts.get(partId)!, denominator = measures[view.measureIndex]!.meter?.beatType ?? 4;
    const key = group ? JSON.stringify([group.view.id, cue]) : JSON.stringify([partId,measureIndex,voice,cue,view.staff,denominator]);
    const lane: AutomaticLane = automatic.get(key) ?? (group ? { notes: [] }
      : { meter: { start: measures[left]!.at, beat: new Fraction(4, denominator) }, notes: [] });
    lane.notes.push(note); automatic.set(key,lane);
  }
  const groups = automaticRuns(automatic);
  const carriers = new Set<string>();
  // The aligned clock includes gaps between parts. Resolve written continuations
  // by time, voice and cue class, including simultaneous runs on different staves.
  const primary = (n: IndexedScoreNote) => childElements(n.element,'beam').find(b => beamLevel(b) === 1)!;
  for (const {number,members} of beamGroups(written)) {
    if (number !== 1) continue;
    const first = members[0]!, last = members.at(-1)!;
    if (!members.some(n => n.view.staff !== first.view.staff || n.view.measureIndex !== first.view.measureIndex)) continue;
    if (directText(primary(first)).trim() !== 'begin' || directText(primary(last)).trim() !== 'end') continue;
    groups.push(members);
    for (const n of members) carriers.add(n.view.id);
  }
  if (carriers.size) for (const n of notes.values()) if (carriers.has(n.chordLeaderId)) {
    for (const mark of childElements(n.element,'beam')) n.element.removeChild(mark);
  }
  const columns = new Set<number>();
  const addresses = groups.map(run => run.map(({ view }) => {
    columns.add(view.measureIndex);
    const start = parts.get(view.partId)![view.measureIndex]!.at;
    return beamMarkAddress(view.partId,view.measureIndex,view.staff,view.voice,view.cue,new Fraction(view.at).sub(start).toFraction());
  }));
  return { groups: addresses, columns };
}

/** Install each native source Beam before OSMD creates its graphical measures. */
export function installSharedBeams(sheet: MusicSheet, { groups, columns }: ReturnType<typeof takeSharedBeams>, BeamClass: typeof Beam,
  address: (note: Note) => string | undefined) {
  const stems = new Map<string, Note>(), beams: Beam[] = [];
  for (const index of columns) {
    for (const column of sheet.SourceMeasures[index]!.VerticalSourceStaffEntryContainers) for (const staff of column.StaffEntries) {
      for (const voice of staff?.VoiceEntries ?? []) for (const note of voice.Notes) {
        if (note.IsGraceNote) continue;
        const key = address(note);
        if (key !== undefined && !stems.has(key)) stems.set(key,note);
      }
    }
  }
  for (const group of groups) {
    const members = group.map(key => stems.get(key));
    if (!members.every((n): n is Note => !!n)) continue;
    const beam = new BeamClass();
    for (const member of members) beam.addNoteToBeam(member);
    beams.push(beam);
  }
  return beams;
}

export type WrittenBeamStems = WeakMap<GraphicalVoiceEntry,{owner: VexFlowGraphicalNote; levels: Map<number,string>}>;
type StaveNote = VexFlowGraphicalNote['vfnote'][0];
/** VexFlow uses GraceNote glyphs for measured cue-sized notes as well as for grace notes.
 * OSMD 2.3.1's cross-staff collector accepts only the StaveNote category. */
function includeMeasuredCueBeamNotes(measure: VexFlowMeasure, rules: EngravingRules) {
  const collector = measure as unknown as {getCrossStaffBeamNotes(beam: Beam): StaveNote[] | undefined};
  const collect = collector.getCrossStaffBeamNotes;
  collector.getCrossStaffBeamNotes = function(beam) {
    const native = collect.call(this, beam);
    if (native || !beam.Notes.some(note => note.IsCueNote)) return native;
    const members = new Set<StaveNote>();
    for (const note of beam.Notes) {
      const staveNote = (rules.GNote(note) as VexFlowGraphicalNote | undefined)?.vfnote?.[0];
      const category = staveNote?.getCategory();
      if (!staveNote || note.IsGraceNote || !(category === 'stavenotes' || category === 'gracenotes' && note.IsCueNote)) return;
      members.add(staveNote);
    }
    return members.size >= 2 ? [...members] : undefined;
  };
}

type BeamEntries = [Beam, VexFlowVoiceEntry[]];
interface MeasureBeams {
  beams: Record<string, BeamEntries[]>;
  vfbeams: Record<string, DrawnBeam[]>;
  crossStaffBeams: [Beam, DrawnBeam][];
  placeBeamBetweenStems(beam: DrawnBeam): void;
}

/** OSMD rebuilds VexFlow beams after breaking the music into systems. Give the last
 * measure on each system the run in onset order. The other measures still register
 * each stem individually so automatic beaming leaves it alone. */
function joinColumns(measure: VexFlowMeasure, runs: Map<Beam, VexFlowVoiceEntry[]>) {
  const native = measure as unknown as MeasureBeams, finalize = measure.finalizeBeams;
  // reserveRowBeams has already measured spans within one staff, including
  // TAB. OSMD's cross-staff reservation reads pitched keys on different rows.
  const reserve = measure.reserveCrossStaffBeamSpace;
  measure.reserveCrossStaffBeamSpace = function() {
    const all = native.crossStaffBeams;
    native.crossStaffBeams = all.filter(([beam]) => beam.Notes.some(n => n.ParentStaff !== measure.ParentStaff));
    try { reserve.call(this); } finally { native.crossStaffBeams = all; }
  };
  measure.finalizeBeams = function() {
    const original = native.beams, delayed = new Map<StaveNote, Beam>();
    native.beams = {};
    try {
      const system = measure.ParentStaffLine?.ParentMusicSystem;
      for (const [voice, groups] of Object.entries(original)) {
        native.beams[voice] = groups.flatMap(([beam, local]): BeamEntries[] => {
          const run = runs.get(beam);
          if (!run) return [[beam, local]];
          const members = run.filter(entry => entry.parentStaffEntry.parentMeasure.ParentStaffLine?.ParentMusicSystem === system);
          // A reflow may leave one stem on its own. VexFlow draws its flag only for a null beam.
          if (members.length === 1) local[0]!.vfStaveNote.setBeam(null as never);
          if (members.length === local.length) return [[beam, local]];
          if (members.at(-1)!.parentStaffEntry.parentMeasure !== measure) return local.map(entry => [beam,[entry]]);
          delayed.set(members[0]!.vfStaveNote, beam);
          return [[beam, members]];
        });
      }
      finalize.call(measure);
    } finally { native.beams = original; }
    // All staves must reach their final position before VexFlow fits the slope
    // and extends stems. Use OSMD's existing skyline and delayed drawing pass.
    for (const [voice, groups] of Object.entries(native.vfbeams)) {
      native.vfbeams[voice] = groups.filter(group => {
        const notes = group.getNotes(), source = delayed.get(notes[0]!);
        if (!source) return true;
        if (notes.some(n => n.getStemDirection() !== notes[0]!.getStemDirection())) native.placeBeamBetweenStems(group);
        group.isCrossStaff = true;
        native.crossStaffBeams.push([source, group]);
        return false;
      });
    }
  };
}

export function prepareSharedBeams(beams: Beam[], rules: EngravingRules) {
  const cues = new Set<VexFlowMeasure>(), measures = new Set<VexFlowMeasure>(), runs = new Map<Beam, VexFlowVoiceEntry[]>();
  for (const beam of beams) {
    const sliced = beam.Notes[0]!.SourceMeasure !== beam.Notes.at(-1)!.SourceMeasure;
    if (!sliced && !beam.Notes.some(note => note.IsCueNote)) continue;
    const entries = beam.Notes.map(note => rules.GNote(note)?.parentVoiceEntry as VexFlowVoiceEntry | undefined);
    if (!entries.every((entry): entry is VexFlowVoiceEntry => !!entry?.vfStaveNote)) continue;
    if (entries.some(entry => entry.parentStaffEntry.parentMeasure.isTabMeasure) &&
        !entries.every(entry => entry.vfStaveNote.getCategory() === 'tabnotes' && entry.parentStaffEntry.parentMeasure.ParentStaff === beam.Notes[0]!.ParentStaff)) continue;
    if (sliced) runs.set(beam, entries);
    for (const entry of entries) (sliced ? measures : cues).add(entry.parentStaffEntry.parentMeasure as VexFlowMeasure);
  }
  for (const measure of cues) includeMeasuredCueBeamNotes(measure, rules);
  for (const measure of measures) joinColumns(measure, runs);
  // Register stems before the first layout measures note widths.
  for (const measure of new Set([...measures, ...cues])) measure.finalizeBeams();
}

type BeamLines = { start: number; end: number; start_note: StaveNote }[];
interface DrawnBeam {
  isCrossStaff?: boolean;
  getNotes(): StaveNote[];
  breakSecondaryAt(indices: number[]): unknown;
  getBeamLines(duration: string): BeamLines;
}

/** VexFlow draws each level separately. Give each draw its written breaks and hook directions. */
export function applyWrittenBeamLevels(sheet: GraphicalMusicSheet, written: WrittenBeamStems, restore: (()=>void)[]) {
  const groups = new Map<DrawnBeam, { levels: Map<StaveNote,Map<number,string>>; original: number[] }>();
  for (const row of sheet.MeasureList) for (const measure of row) if (measure) {
    for (const entry of measure.staffEntries) for (const voice of entry.graphicalVoiceEntries) {
      const record = written.get(voice);
      if (!record) continue;
      const {owner: note,levels: marks} = record;
      const stave = note.vfnote?.[0] as (StaveNote & { beam?: DrawnBeam }) | undefined;
      if (!stave?.beam) continue;
      const group = groups.get(stave.beam) ?? {levels:new Map(),original:note.sourceNote.NoteBeam.SecondaryBreakIndices};
      group.levels.set(stave,marks); groups.set(stave.beam,group);
    }
  }
  for (const [beam,group] of groups) {
    const draw = beam.getBeamLines, members = beam.getNotes();
    beam.getBeamLines = function(duration) {
      const level = Math.log2(Number(duration))-1;
      if (level === 1) return draw.call(this,duration);
      const marks = members.map(note=>group.levels.get(note)?.get(level));
      const breaks = [];
      for (let i=0; i<members.length-1; i++) {
        const left = marks[i], right = marks[i+1];
        if (left === 'end' || left?.endsWith(' hook') || right === 'begin' || right?.endsWith(' hook')) breaks.push(i);
      }
      this.breakSecondaryAt(breaks);
      const lines = draw.call(this,duration);
      for (const line of lines) {
        // OSMD's VexFlow build returns the starting note alongside the measured stem coordinates.
        const value = group.levels.get(line.start_note)?.get(level);
        if (value === 'forward hook' || value === 'backward hook')
          line.end = line.start + (value === 'forward hook' ? 1 : -1) * Math.abs(line.end-line.start);
      }
      return lines;
    };
    restore.push(()=>{ beam.getBeamLines=draw; beam.breakSecondaryAt(group.original); });
  }
}
