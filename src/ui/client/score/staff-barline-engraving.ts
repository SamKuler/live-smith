import Fraction from 'fraction.js';
import type { Element as XmlElement } from '@xmldom/xmldom';
import type { AccidentalCalculator, SourceStaffEntry, MusicSheet, GraphicalMusicSheet, VexFlowMeasure, VexFlowVoiceEntry } from 'opensheetmusicdisplay';
import type { Flow } from 'vexflow';
import type { indexMusicXml, IndexedScoreNote } from '../../../score/index.js';
import { measureKey } from '../../../score/measure-timeline.js';
import { staffBarlines } from '../../../score/staff-barlines.js';
import { connectSplitNote, setSplitDuration, type MeasureSegment } from '../../../score/measure-structure.js';
import { measureDivisions, movement, normalizeMeasureDivisions, restoreInheritedDivisions } from '../../../score/rhythm-xml.js';
import { onWrittenGrid, spellDuration } from '../../../score/rhythm-time.js';
import { timeModificationRatio } from '../../../score/rhythm-tuplets.js';
import { appendOrderedNoteChild, continuation, migrateEnd } from '../../../score/score-xml-structure.js';
import { child, childElements } from '../../../score/xml.js';
import type { ScoreEngravingSource } from './binding.js';
import type { ScoreSpacingAnchor } from './spacing-anchors.js';

type Index = ReturnType<typeof indexMusicXml>;
type StaffBar = { inside: Map<string, Fraction>; end?: boolean };
type StaffBars = Map<string, Map<number, StaffBar>>;

/** A staff downbeat can land inside a VexFlow stave or coincide with a cut
 * already required by a different part, a meter change or a staff resize. */
export function staffBarlineColumns({ canonical, timeline, intervals, measureColumns, barlines, leftRepeats }:
  Pick<ScoreEngravingSource, 'canonical' | 'timeline' | 'intervals' | 'measureColumns' | 'barlines' | 'leftRepeats'>): StaffBars {
  const columns: StaffBars = new Map();
  for (const [key, staves] of staffBarlines(canonical, timeline)) {
    const measure = timeline.measureMap.get(key)!, { left, right } = measureColumns.get(key)!;
    const start = timeline.start(measure);
    for (const [staff, local] of staves) {
      function row(column: number) {
        const id = measureKey(measure.partId, column);
        const lines = columns.get(id) ?? new Map<number, StaffBar>();
        let result = lines.get(staff);
        if (!result) { result = { inside: new Map() }; lines.set(staff, result); }
        columns.set(id, lines);
        return result;
      }
      let column = left;
      for (const offset of local.offsets) {
        const at = start.add(offset);
        while (intervals[column]!.end.compare(at) < 0) column++;
        const interval = intervals[column]!, beat = at.sub(interval.start);
        if (interval.end.equals(at)) row(column).end = true;
        else row(column).inside.set(beat.toFraction(), beat);
      }
      // A synthetic cut on a different staff carries the open bar through.
      for (let i = left; i < right; i++) row(i).end ??= false;
      const bar = barlines.get(measureKey(measure.partId, right))!;
      if (local.hideRight && !bar.repeat && bar.style === 'regular' && !leftRepeats.has(measureKey(measure.partId, right + 1)))
        row(right).end = false;
    }
  }
  return columns;
}

/** A chord shares one MusicXML cursor advance. Keep that advance and the
 * other voices intact by inserting each tied continuation as a whole chord. */
export function splitStaffSustains(index: Index, columns: StaffBars, newId: () => string): MeasureSegment[] {
  const segments: MeasureSegment[] = [];
  for (const [i, measure] of index.measures.entries()) {
    const rows = columns.get(measureKey(measure.partId, measure.measureIndex));
    if (!rows) continue;
    const chords = new Map<string, IndexedScoreNote[]>();
    for (const element of childElements(measure.element, 'note')) {
      const note = index.notes.get(element.getAttribute('id')!)!;
      if (note.view.grace) continue;
      const group = chords.get(note.chordLeaderId) ?? [];
      group.push(note); chords.set(note.chordLeaderId, group);
    }
    const plans = [];
    for (const chord of chords.values()) {
      const start = new Fraction(chord[0]!.view.at).sub(measure.start);
      const members = chord.map(note => {
        const end = start.add(note.view.duration);
        const cuts = [...rows.get(note.view.staff)?.inside.values() ?? []].filter(at => at.compare(start) > 0 && at.compare(end) < 0);
        if (!cuts.length) return { note, ends: [end] };
        const ratio = timeModificationRatio(child(note.element, 'time-modification'));
        const limits = [start, ...cuts, end];
        const ends = limits.slice(1).flatMap((right, j) => {
          const left = limits[j]!, span = right.sub(left);
          if (!onWrittenGrid(span.div(ratio))) return [right];
          return spellDuration(left, right, null, ratio).map(piece => piece.at.add(piece.beats));
        });
        return { note, ends };
      });
      if (members.some(member => member.ends.length > 1)) plans.push({ chord, members, start });
    }
    if (!plans.length) continue;
    const next = index.measures[i + 1];
    if (next?.partId === measure.partId) restoreInheritedDivisions(next);
    const divisions = measureDivisions(measure, plans.flatMap(plan => plan.members.flatMap(member => member.ends)));
    normalizeMeasureDivisions(measure, divisions);
    for (const { chord, members, start } of plans) {
      const prior = chord[0]!.element.previousSibling;
      const attacks = new Map<string, { at: Fraction; heads: { element: XmlElement; end: Fraction }[] }>();
      for (const { note, ends } of members) {
        let at = start, element = note.element;
        measure.element.removeChild(element);
        for (const [j, end] of ends.entries()) {
          if (j) {
            const tail = continuation(element, newId);
            migrateEnd(element, tail); connectSplitNote(element, tail);
            segments.push({ originalId: element.getAttribute('id')!, noteId: tail.getAttribute('id')! });
            element = tail;
          }
          if (ends.length > 1) setSplitDuration(element, end.sub(at), divisions);
          const key = at.toFraction(), group = attacks.get(key) ?? { at, heads: [] };
          group.heads.push({ element, end }); attacks.set(key, group);
          at = end;
        }
      }
      // The longest head carries each onset. A held note on another staff
      // can extend beyond the next onset, requiring a backed-up cursor.
      const before = prior ? prior.nextSibling : measure.element.firstChild;
      let cursor = start;
      for (const { at, heads } of [...attacks.values()].sort((a,b) => a.at.compare(b.at))) {
        movement(measure.element, before, cursor, at, divisions);
        heads.sort((a,b) => b.end.compare(a.end));
        for (const [j, { element }] of heads.entries()) {
          const mark = child(element, 'chord');
          if (j && !mark) appendOrderedNoteChild(element, 'chord');
          if (!j && mark) element.removeChild(mark);
          measure.element.insertBefore(element, before);
        }
        cursor = heads[0]!.end;
      }
      movement(measure.element, before, cursor, start.add(chord[0]!.view.duration), divisions);
    }
  }
  return segments;
}

export function staffBarlineAnchors(index: Index, columns: StaffBars): ScoreSpacingAnchor[] {
  const anchors: ScoreSpacingAnchor[] = [];
  for (const measure of index.measures) {
    const rows = columns.get(measureKey(measure.partId, measure.measureIndex));
    if (!rows) continue;
    const entry = measure.entries.findLast(({ node }) => node.nodeType === 1 && node.localName !== 'barline');
    if (!entry) continue;
    for (const [staff, row] of rows) for (const offset of row.inside.values())
      anchors.push({ measure, staff, offset, carrier: entry.node as XmlElement, after: entry.after });
  }
  return anchors;
}

/** OSMD resets accidentals after each source measure. Give its native
 * calculator one lifetime per visible staff bar, including across columns. */
export function withStaffAccidentals(library: typeof import('opensheetmusicdisplay'), sheet: MusicSheet, columns: StaffBars, build: () => void) {
  const owners = new WeakMap<SourceStaffEntry, AccidentalCalculator>();
  for (const staff of sheet.Staves) {
    let current: AccidentalCalculator | undefined;
    for (const measure of sheet.SourceMeasures) {
      const row = columns.get(measureKey(staff.ParentInstrument.IdString, measure.measureListIndex))?.get(staff.Id);
      if (!row && !current) continue;
      const beats = [...row?.inside.values() ?? []];
      let next = 0;
      for (const vertical of measure.VerticalSourceStaffEntryContainers) {
        const entry = vertical.StaffEntries[staff.idInMusicSheet];
        if (!entry) continue;
        const time = vertical.Timestamp;
        const at = new Fraction(time.GetExpandedNumerator(), time.Denominator).mul(4);
        while (next < beats.length && beats[next]!.compare(at) <= 0) { next++; current = undefined; }
        owners.set(entry, current ??= new library.AccidentalCalculator());
      }
      if (row?.end !== false || next < beats.length) current = undefined;
    }
  }
  const prototype = library.AccidentalCalculator.prototype, check = prototype.checkAccidental;
  prototype.checkAccidental = function(note, pitch) {
    const local = owners.get(note.sourceNote.ParentStaffEntry);
    if (!local) return check.call(this, note, pitch);
    local.Transpose = this.Transpose;
    if (this.ActiveKeyInstruction && local.ActiveKeyInstruction !== this.ActiveKeyInstruction)
      local.ActiveKeyInstruction = this.ActiveKeyInstruction;
    check.call(local, note, pitch);
  };
  try { build(); }
  finally { prototype.checkAccidental = check; }
}

/** Reserve one stave space before all simultaneous heads at a local downbeat.
 * VexFlow shares the largest left inset across voices in the tick context. */
export function installStaffBarlines(sheet: GraphicalMusicSheet, columns: StaffBars, unit: number) {
  const restore: (() => void)[] = [];
  for (const row of sheet.MeasureList) for (const measure of row as VexFlowMeasure[]) {
    if (!measure) continue;
    const staff = measure.ParentStaff;
    const bars = columns.get(measureKey(staff.ParentInstrument.IdString, measure.parentSourceMeasure.measureListIndex))?.get(staff.Id);
    if (!bars?.inside.size) continue;
    for (const entry of measure.staffEntries) {
      const time = entry.relInMeasureTimestamp;
      if (!bars.inside.has(new Fraction(time.GetExpandedNumerator(), time.Denominator).mul(4).toFraction())) continue;
      // Automatic beams stop at the new downbeat. Keep authored beam groups.
      entry.relInMeasureTimestamp = Object.assign(time.clone(), { isOnBeat: () => true });
      restore.push(() => { entry.relInMeasureTimestamp = time; });
      const notes = (entry.graphicalVoiceEntries as VexFlowVoiceEntry[]).filter(voice => !voice.parentVoiceEntry?.IsGrace).map(voice => voice.vfStaveNote);
      for (const note of notes) {
        const metrics = note.getMetrics;
        note.getMetrics = function() {
          const value = metrics.call(this);
          return { ...value, extraLeftPx: value.extraLeftPx + unit };
        };
        restore.push(() => { note.getMetrics = metrics; });
      }
      const carrier = notes[0] as Flow.StaveNote | undefined;
      if (!carrier) continue;
      const draw = carrier.draw;
      carrier.draw = function() {
        const stave = this.getStave(), tick = this.getTickContext();
        const line = stave.getModifiers().find(modifier => modifier.getCategory() === 'barlines') as Flow.Barline;
        const context = stave.getContext();
        context.openGroup('stavebarline');
        line.drawVerticalBar(stave, this.getAbsoluteX() - tick.getMetrics().extraLeftPx + unit / 2);
        context.closeGroup();
        return draw.call(this);
      };
      restore.push(() => { carrier.draw = draw; });
    }
  }
  return () => { for (const reset of restore) reset(); };
}

/** OSMD keeps the inter-staff connector on the instrument's bottom measure,
 * separate from the barline on each stave. Preserve system starts and repeats. */
export function applyStaffBarlineEnds(measure: VexFlowMeasure, source: ScoreEngravingSource, rightConnector: number) {
  const staff = measure.ParentStaff, key = measureKey(staff.ParentInstrument.IdString, measure.parentSourceMeasure.measureListIndex);
  const rows = source.staffBarlines.get(key);
  if (!rows) return;
  const end = rows.get(staff.Id)?.end;
  if (end !== undefined) measure.getVFStave().setEndBarType(end ? 1 : 7);
  const ordinary = source.barlines.has(key);
  if (ordinary && ![...rows.values()].some(row => row.end === false)) return;
  const lines = measure['connectors'];
  measure['connectors'] = lines.filter(line => (line as Flow.StaveConnector & { type: number }).type !== rightConnector);
  if (lines.length === measure['connectors'].length) return;
  let first: VexFlowMeasure | undefined, last: VexFlowMeasure | undefined;
  function finish() {
    if (first && last && first !== last) last.lineTo(first, rightConnector);
    first = last = undefined;
  }
  for (const sibling of measure.parentSourceMeasure.VerticalMeasureList as VexFlowMeasure[]) {
    if (!sibling?.isVisible() || sibling.ParentStaff.ParentInstrument !== staff.ParentInstrument) continue;
    if (rows.get(sibling.ParentStaff.Id)?.end ?? ordinary) { first ??= sibling; last = sibling; }
    else finish();
  }
  finish();
}
