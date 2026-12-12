import type { GraphicalMusicSheet, GraphicalStaffEntry, StaffLine, VexFlowGraphicalNote, VexFlowMeasure } from 'opensheetmusicdisplay';
import type { IndexedScoreMeasure, StaffSetup } from '../../../score/index.js';
import { DEFAULT_OSSIA_SIZE } from '../../../score/staff-role-types.js';

function ratio(setup?: StaffSetup) {
  const percent = setup?.size ?? (setup?.role === 'ossia' ? DEFAULT_OSSIA_SIZE : 100);
  // Imported staff sizes have a wider range than the editor's ossia controls.
  return Math.min(200, Math.max(10, percent)) / 100;
}

/** A change of staff space needs a new engraving column, just like a change of meter. */
export function* staffSizeChanges(measure: IndexedScoreMeasure) {
  let previous = measure.contexts[0]!;
  for (const [i, context] of measure.contexts.entries()) {
    if (measure.contexts[i + 1]?.at.equals(context.at)) continue;
    if (context.at.compare(0) > 0 && context.at.compare(measure.span) < 0) {
      for (const [staff, setup] of context.staffSetups) {
        if (ratio(setup) === ratio(previous.staffSetups.get(staff))) continue;
        yield context.at;
        break;
      }
    }
    previous = context;
  }
}

export function staffScales(measures: readonly IndexedScoreMeasure[]) {
  const scales = new Map<string, number>();
  for (const measure of measures) {
    const initial = measure.contexts.findLast(context => context.at.equals(0))!;
    for (const [staff, setup] of initial.staffSetups) {
      const scale = ratio(setup);
      if (scale !== 1) scales.set(JSON.stringify([measure.partId, staff, measure.measureIndex]), scale);
    }
  }
  return scales;
}

type StaffFrame = { scale: number; origin: number };

function measureScale(measure: VexFlowMeasure, scales: ReadonlyMap<string, number>) {
  const staff = measure.ParentStaff;
  const owner = measure.IsExtraGraphicalMeasure ? measure.ExtraGraphicalMeasurePreviousMeasure : measure;
  return scales.size && scales.get(JSON.stringify([staff.ParentInstrument.IdString, staff.Id, owner.parentSourceMeasure.measureListIndex])) || 1;
}

/** Keep the outer edges of an instrument aligned with the system brace and connectors. */
export function staffFrame(measure: VexFlowMeasure, scales: ReadonlyMap<string, number>): StaffFrame {
  const staff = measure.ParentStaff, scale = measureScale(measure, scales);
  if (scale === 1) return { scale, origin: 0 };
  const stave = measure.getVFStave(), last = stave.getNumLines() - 1;
  const staves = staff.ParentInstrument.Staves;
  const lines = measure.ParentStaffLine.ParentMusicSystem.StaffLines;
  let edge = last / 2;
  if (staves.length > 1) edge = staff === staves[0] ? 0 : last;
  else if (lines.length > 1) {
    if (lines[0] === measure.ParentStaffLine) edge = 0;
    if (lines.at(-1) === measure.ParentStaffLine) edge = last;
  }
  return { scale, origin: stave.getYForLine(edge) };
}

export function staffY({ scale, origin }: StaffFrame, y: number) { return origin + (y - origin) * scale; }

/** Staff lines and beams retain their horizontal extent. A glyph scales around its own x anchor. */
export function scaleStaffLayer(layer: Element, { scale, origin }: StaffFrame, x?: number) {
  if (scale === 1) return;
  const sx = x === undefined ? 1 : scale;
  layer.setAttribute('transform', `matrix(${sx} 0 0 ${scale} ${(x ?? 0) * (1 - sx)} ${origin * (1 - scale)})`);
}

/** Imported magnifications can extend beyond the default page and staff spacing.
 * Expand OSMD's collision profile before it places systems and sizes the canvas. */
export function reserveEnlargedStaff(line: StaffLine, scales: ReadonlyMap<string, number>, unit: number) {
  const { SkyLine, BottomLine, SamplingUnit } = line.SkyBottomLineCalculator;
  for (const measure of line.Measures as VexFlowMeasure[]) {
    const frame = staffFrame(measure, scales);
    if (frame.scale <= 1) continue;
    frame.origin = (frame.origin - measure.getVFStave().getYForLine(0)) / unit;
    const box = measure.PositionAndShape, x = box.RelativePosition.x;
    const left = Math.max(0, Math.round(x * SamplingUnit));
    const right = Math.min(SkyLine.length, Math.round((x + box.Size.width) * SamplingUnit));
    for (let i = left; i < right; i++) {
      SkyLine[i] = Math.min(SkyLine[i]!, staffY(frame, SkyLine[i]!));
      BottomLine[i] = Math.max(BottomLine[i]!, staffY(frame, BottomLine[i]!));
    }
  }
}

function scaleGlyphWidth(element: Element, scale: number, x: number) {
  element.setAttribute('transform', `matrix(${scale} 0 0 1 ${x * (1 - scale)} 0)`);
}

/** OSMD draws a shared beam and its stems in the bottom measure. Keep the beam at
 * system coordinates and move only the end of each stem attached to a smaller note. */
function crossStaffStem(note: VexFlowGraphicalNote, group: SVGGElement, frame: StaffFrame) {
  const stem = group.ownerSVGElement?.getElementById('vf-' + note.getSVGId() + '-stem');
  if (!stem) return;
  const { topY, baseY } = note.vfnote[0].getStemExtents();
  const scale = (staffY(frame, baseY) - topY) / (baseY - topY);
  scaleStaffLayer(stem, { scale, origin: topY });
  if (group.contains(stem)) scaleStaffLayer(stem.parentElement!, { scale: 1 / frame.scale, origin: frame.origin });
}

type VexNote = VexFlowGraphicalNote['vfnote'][0] & { beam?: { isCrossStaff?: boolean } };
type VexTie = VexFlowMeasure['vfTies'][number] & { first_note?: VexNote; render_options: { y_shift: number } };

/** A beam uses the stem's x position before it draws the stems. Keep the note
 * center fixed on its beat and supply the stem edge of the reduced head. */
export function prepareStaffSizes(sheet: GraphicalMusicSheet, scales: ReadonlyMap<string, number>, restore: (() => void)[]) {
  const staves = new Map<ReturnType<VexFlowMeasure['getVFStave']>, VexFlowMeasure>();
  for (const column of sheet.MeasureList) for (const measure of column as VexFlowMeasure[]) {
    if (!measure) continue;
    staves.set(measure.getVFStave(), measure);
    const scale = measureScale(measure, scales);
    if (scale !== 1) for (const entry of measure.staffEntries) for (const voice of entry.graphicalVoiceEntries) {
      const note = voice.notes[0] as VexFlowGraphicalNote | undefined;
      const vex = note?.vfnote?.[0] as VexNote | undefined;
      if (!vex?.beam || note?.sourceNote.IsGraceNote) continue;
      const stemX = vex.getStemX;
      vex.getStemX = function() {
        const center = this.getCenterGlyphX();
        return center + (stemX.call(this) - center) * scale;
      };
      restore.push(() => { vex.getStemX = stemX; });
    }
    // A complete tie belongs to its receiving measure. Express its starting
    // points in that measure's space, including the distance to the notehead.
    for (const tie of measure.vfTies as VexTie[]) {
      if (tie.isPartial()) continue;
      const render = tie.renderTie;
      tie.renderTie = function(params) {
        const start = staves.get(this.first_note!.getStave())!;
        const from = staffFrame(start, scales), to = staffFrame(measure, scales);
        const shift = this.render_options.y_shift * params.direction;
        const first = params.first_ys.map(y => to.origin + (staffY(from, y + shift) - to.origin) / to.scale - shift);
        render.call(this, { ...params, first_ys: first });
      };
      restore.push(() => { tie.renderTie = render; });
    }
  }
}

/** VexFlow draws measures in page coordinates. Apply the staff space once to
 * each newly drawn measure, leaving OSMD's shared beat and bar positions intact. */
export function engraveStaffSizes(sheet: GraphicalMusicSheet, scales: ReadonlyMap<string, number>, unit: number) {
  for (const page of sheet.MusicPages) for (const system of page.MusicSystems) for (const line of system.StaffLines) {
    for (const measure of line.Measures) {
      const frame = staffFrame(measure as VexFlowMeasure, scales);
      if (frame.scale !== 1) engraveMeasure(measure as VexFlowMeasure, frame);
    }
    // OSMD draws these spans on the staff line, outside the measure groups.
    const origin = line.PositionAndShape.AbsolutePosition;
    type Point = { x: number; y: number };
    const span = (glyph: Node, entries: GraphicalStaffEntry[], a: Point, b: Point, yOrigin: number) => {
      if (!(glyph instanceof Element) || !entries.length) return;
      const first = staffFrame(entries[0]!.parentMeasure as VexFlowMeasure, scales);
      const last = staffFrame(entries.at(-1)!.parentMeasure as VexFlowMeasure, scales);
      if (first.scale === last.scale && first.origin === last.origin || a.x === b.x) return scaleStaffLayer(glyph, first);
      // Keep the original curve and interpolate the vertical displacement between endpoints.
      const scale = (first.scale + last.scale) / 2;
      const y1 = (a.y + yOrigin) * unit, y2 = (b.y + yOrigin) * unit;
      const dy = staffY(first, y1) - scale * y1;
      const slope = (staffY(last, y2) - scale * y2 - dy) / ((b.x - a.x) * unit);
      glyph.setAttribute('transform', `matrix(1 ${slope} 0 ${scale} 0 ${dy - slope * (a.x + origin.x) * unit})`);
    };
    for (const slur of line.GraphicalSlurs) span(slur.SVGElement, slur.staffEntries, slur.bezierStartPt, slur.bezierEndPt, origin.y);
    for (const slide of line.GraphicalGlissandi) if (slide.Line) span(slide.Line.SVGElement, slide.staffEntries, slide.Line.Start, slide.Line.End, 0);
  }
}

function engraveMeasure(measure: VexFlowMeasure, frame: StaffFrame) {
  const group = measure.getSVGGElement();
  if (!group) return;
  scaleStaffLayer(group, frame);
  for (const entry of measure.staffEntries) for (const voice of entry.graphicalVoiceEntries) {
    const note = voice.notes[0] as VexFlowGraphicalNote | undefined;
    const glyph = note?.getSVGGElement();
    // Grace notes share the main note's modifier group. Chord heads share one VexFlow note.
    if (!note || glyph?.parentNode !== group) continue;
    const vex = note.vfnote[0] as VexNote;
    const anchor = vex.getCenterGlyphX();
    scaleGlyphWidth(glyph, frame.scale, anchor);
    for (const ledger of note.getLedgerLineSVGs()) scaleGlyphWidth(ledger, frame.scale, anchor);
    if (vex.beam?.isCrossStaff) crossStaffStem(note, group, frame);
  }
  for (const glyph of group.querySelectorAll<SVGGraphicsElement>('.vf-clef, .vf-keysignature, .vf-timesignature')) {
    const box = glyph.getBBox?.();
    if (box) scaleGlyphWidth(glyph, frame.scale, box.x + box.width / 2);
  }
}
