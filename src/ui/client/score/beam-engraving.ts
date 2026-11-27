import type { IndexedScoreNote } from '../../../score/index.js';
import { beamGroups, beamLevel } from '../../../score/rhythm-beams.js';
import { childElements, directText } from '../../../score/xml.js';
import type { Beam, EngravingRules, GraphicalMusicSheet, GraphicalVoiceEntry, MusicSheet, Note, VexFlowGraphicalNote, VexFlowMeasure } from 'opensheetmusicdisplay';

export function beamMarkAddress(part: string, measure: number, staff: number, voice: string, cue: boolean, offset: string): string {
  return JSON.stringify([part,measure,staff,voice,cue,offset]);
}

/** MusicXML groups by written voice, cue class and time. OSMD reads beam tags in file order. */
export function takeWrittenCrossStaffBeams(addresses: Map<IndexedScoreNote,string>, notes: Map<string,IndexedScoreNote>) {
  const lanes = new Map<string, IndexedScoreNote[]>();
  for (const note of addresses.keys()) {
    const {partId,measureIndex,voice,cue} = note.view;
    const key = JSON.stringify([partId,measureIndex,voice,cue]);
    const lane = lanes.get(key) ?? [];
    lane.push(note); lanes.set(key,lane);
  }
  const ordered = new Map<number, string[][]>(), carriers = new Set<string>();
  for (const lane of lanes.values()) {
    if (!lane.some(n => n.view.staff !== lane[0]!.view.staff)) continue;
    for (const {number,members} of beamGroups(lane)) {
      const first = members[0]!, last = members.at(-1)!;
      if (number !== 1 || !members.some(n => n.view.staff !== first.view.staff) || members.some(n => n.view.kind === 'rest')) continue;
      const primary = (n: IndexedScoreNote) => childElements(n.element,'beam').find(b => beamLevel(b) === 1)!;
      if (directText(primary(first)).trim() !== 'begin' || directText(primary(last)).trim() !== 'end') continue;
      const groups = ordered.get(first.view.measureIndex) ?? [];
      groups.push(members.map(n => addresses.get(n)!)); ordered.set(first.view.measureIndex,groups);
      for (const n of members) carriers.add(n.view.id);
    }
  }
  if (carriers.size) for (const n of notes.values()) if (carriers.has(n.chordLeaderId)) {
    for (const mark of childElements(n.element,'beam')) n.element.removeChild(mark);
  }
  return ordered;
}

/** Install the native source Beam before OSMD creates its graphical measures and reserves staff space. */
export function installWrittenCrossStaffBeams(sheet: MusicSheet, groupsByMeasure: Map<number, string[][]>, BeamClass: typeof Beam,
  address: (note: Note) => string | undefined) {
  const smallBeamNotes: Note[] = [];
  for (const [index, groups] of groupsByMeasure) {
    const stems = new Map<string, Note>();
    for (const column of sheet.SourceMeasures[index]!.VerticalSourceStaffEntryContainers) for (const staff of column.StaffEntries) {
      for (const voice of staff?.VoiceEntries ?? []) for (const note of voice.Notes) {
        if (note.IsGraceNote || note.isRest()) continue;
        const key = address(note);
        if (key !== undefined && !stems.has(key)) stems.set(key,note);
      }
    }
    for (const group of groups) {
      const members = group.map(key => stems.get(key));
      if (!members.every((n): n is Note => !!n)) continue;
      const beam = new BeamClass();
      for (const member of members) beam.addNoteToBeam(member);
      if (members.some(note => note.IsCueNote)) smallBeamNotes.push(...members);
    }
  }
  return smallBeamNotes;
}

export type WrittenBeamStems = WeakMap<GraphicalVoiceEntry,{owner: VexFlowGraphicalNote; levels: Map<number,string>}>;
type StaveNote = VexFlowGraphicalNote['vfnote'][0];
/** VexFlow uses GraceNote glyphs for measured cue-sized notes as well as for grace notes.
 * OSMD 2.3.1's cross-staff collector accepts only the StaveNote category. */
export function includeMeasuredCueBeamNotes(measure: VexFlowMeasure, rules: EngravingRules) {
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
  // Graphical measures exist before the first layout pass measures flagged or beamed note widths.
  measure.finalizeBeams();
}

type BeamLines = { start: number; end: number; start_note: StaveNote }[];
interface DrawnBeam {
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
