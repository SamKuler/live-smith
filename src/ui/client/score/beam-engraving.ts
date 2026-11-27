import type { GraphicalMusicSheet, GraphicalVoiceEntry, VexFlowGraphicalNote } from 'opensheetmusicdisplay';

export function beamMarkAddress(part: string, measure: number, staff: number, voice: string, cue: boolean, offset: string): string {
  return JSON.stringify([part,measure,staff,voice,cue,offset]);
}

export type WrittenBeamStems = WeakMap<GraphicalVoiceEntry,{owner: VexFlowGraphicalNote; levels: Map<number,string>}>;
type StaveNote = VexFlowGraphicalNote['vfnote'][0];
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
