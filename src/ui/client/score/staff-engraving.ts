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

type Insets = { top: number; bottom: number };

/** A beam within one row has all its coordinates before system placement.
 * Fit the slope in staff-line space so a stem extending beyond the default
 * length also clears the page edge. OSMD lays out multi-row beams separately. */
function reserveRowBeams(line: StaffLine, scales: ReadonlyMap<string, number>, unit: number) {
  const owners = new Map<VexNote, VexFlowMeasure>(), beams = new Set<VexBeam>();
  for (const measure of line.Measures as VexFlowMeasure[]) for (const entry of measure.staffEntries) {
    for (const voice of entry.graphicalVoiceEntries) {
      const note = (voice.notes[0] as VexFlowGraphicalNote | undefined)?.vfnote?.[0] as VexNote | undefined;
      if (!note?.beam?.isCrossStaff) continue;
      owners.set(note, measure);
      beams.add(note.beam);
    }
  }
  for (const beam of beams) {
    const notes = beam.getNotes();
    if (!notes.every(note => owners.has(note))) continue;
    const restore: (() => void)[] = [];
    const top = notes[0]!.getStave().getYForLine(0);
    try {
      for (const note of notes) {
        const measure = owners.get(note)!, stave = measure.getVFStave(), frame = staffFrame(measure, scales);
        const offset = measure.PositionAndShape.RelativePosition.x * unit - stave.getX();
        projectStemX(note, frame.scale, restore, offset);
        projectStemY(note, frame, restore, stave.getYForLine(0) - top);
      }
      beam.postFormat();
      const x = notes.map(note => note.getStemX() / unit), y = notes.map(note => (note.getStemExtents().topY - top) / unit);
      // OSMD defers the tuplet label and bracket along with the beam. Measure
      // that drawing in the same context used for the stave's other glyphs.
      const owner = owners.get(notes.at(-1)!)!;
      for (const tuplet of owner['crossStaffTuplets'] as { getNotes(): VexNote[]; setContext(ctx: unknown): { draw(): void } }[]) {
        if (tuplet.getNotes()[0]!.beam !== beam) continue;
        const context = owner.rules.GeometricSkyBottomLineCaches.linesContext;
        context.initialize(line.PositionAndShape.Size.width * unit);
        tuplet.setContext(context).draw();
        const sky: number[] = [], base: number[] = [];
        context.copyExtentsInto(sky, base);
        sky.forEach((value, i) => y.push((value - top) / unit, (base[i]! - top) / unit));
      }
      const profile = line.SkyBottomLineCalculator;
      profile.updateSkyLineInRange(Math.min(...x), Math.max(...x), Math.min(...y));
      profile.updateBottomLineInRange(Math.min(...x), Math.max(...x), Math.max(...y));
    } finally { for (const reset of restore) reset(); }
  }
}

/** Measure ink in staff spaces before OSMD adds unscaled lyrics, labels and shared beams.
 * Each column has its own scale. The outermost staff lines set the minimum gap for the row. */
function sizeStaffProfile(line: StaffLine, scales: ReadonlyMap<string, number>, unit: number) {
  const { SkyLine, BottomLine, SamplingUnit } = line.SkyBottomLineCalculator;
  let top = Infinity, bottom = Infinity;
  for (const [i, measure] of (line.Measures as VexFlowMeasure[]).entries()) {
    const frame = staffFrame(measure, scales);
    if (frame.scale !== 1) frame.origin = (frame.origin - measure.getVFStave().getYForLine(0)) / unit;
    top = Math.min(top, staffY(frame, 0));
    bottom = Math.min(bottom, line.StaffHeight - staffY(frame, line.StaffHeight));
    if (frame.scale === 1) continue;
    const next = line.Measures[i + 1];
    const left = Math.round(measure.PositionAndShape.RelativePosition.x * SamplingUnit);
    const right = next ? Math.round(next.PositionAndShape.RelativePosition.x * SamplingUnit) : SkyLine.length;
    for (let x = left; x < right; x++) {
      SkyLine[x] = staffY(frame, SkyLine[x]!);
      BottomLine[x] = staffY(frame, BottomLine[x]!);
    }
  }
  return { top, bottom };
}

export function installStaffSpacing(sheet: GraphicalMusicSheet, scales: ReadonlyMap<string, number>, library: typeof import('opensheetmusicdisplay')) {
  const calculator = sheet.GetCalculator, builder = library.MusicSystemBuilder.prototype;
  const calculate = calculator['calculateSkyBottomLines'], layout = builder.calculateSystemYLayout;
  const insets = new WeakMap<StaffLine, Insets>();
  calculator['calculateSkyBottomLines'] = function() {
    calculate.call(this);
    for (const system of this['musicSystems']) for (const line of system.StaffLines) {
      if (scales.size) insets.set(line, sizeStaffProfile(line, scales, library.unitInPixels));
      reserveRowBeams(line, scales, library.unitInPixels);
    }
  };

  if (!scales.size) return () => { calculator['calculateSkyBottomLines'] = calculate; };

  builder.calculateSystemYLayout = function() {
    if (this['graphicalMusicSheet'] !== sheet) return layout.call(this);
    const systems = this['musicSystems'], restore: (() => void)[] = [];
    const precision = this['rules'].SnapStafflinesToCrispPixels ? 10 : 20;
    // OSMD measures both the minimum gap and ink clearance against a full-height
    // staff. Normalize the two facing edges, then move each new row back by the
    // same amount. Pagination, braces and cross-staff beams see the final positions.
    for (const [index, system] of systems.entries()) {
      const lines = system.StaffLines;
      for (const line of lines) {
        const { top, bottom } = insets.get(line)!;
        const sky = line.SkyLine, base = line.BottomLine;
        if (top || bottom) {
          line.SkyBottomLineCalculator.setLinesDirectly(
            top && line !== lines[0] ? sky.map(y => y - top) : sky,
            bottom && line !== lines.at(-1) ? base.map(y => y + bottom) : base,
          );
          restore.push(() => line.SkyBottomLineCalculator.setLinesDirectly(sky, base));
        }
      }
      // OSMD adds the final row's height to the requested gap between systems.
      const last = lines.at(-1)!, next = systems[index + 1]?.StaffLines[0];
      if (!next) continue;
      const inset = insets.get(last)!.bottom + insets.get(next)!.top;
      if (!inset) continue;
      const height = last.StaffHeight;
      last['staffHeight'] = height - inset;
      restore.push(() => { last['staffHeight'] = height; });
    }
    const place = this['updateStaffLinesRelativePosition'];
    this['updateStaffLinesRelativePosition'] = function(system, index, y) {
      const above = system.StaffLines[index - 1]!, below = system.StaffLines[index]!;
      const inset = insets.get(above)!.bottom + insets.get(below)!.top;
      place.call(this, system, index, y - Math.round(inset * precision) / precision);
    };
    try { layout.call(this); }
    finally {
      this['updateStaffLinesRelativePosition'] = place;
      for (const reset of restore) reset();
    }
  };
  return () => {
    calculator['calculateSkyBottomLines'] = calculate;
    builder.calculateSystemYLayout = layout;
  };
}

function scaleGlyphWidth(element: Element, scale: number, x: number) {
  element.setAttribute('transform', `matrix(${scale} 0 0 1 ${x * (1 - scale)} 0)`);
}

/** Delayed beams and stems already use page coordinates. Undo the containing
 * measure's vertical scale once on the group OSMD creates for the whole beam. */
function keepBeamInPageSpace(note: VexFlowGraphicalNote, group: SVGGElement, frame: StaffFrame) {
  const stem = group.ownerSVGElement?.getElementById('vf-' + note.getSVGId() + '-stem');
  if (stem && group.contains(stem)) scaleStaffLayer(stem.parentElement!, { scale: 1 / frame.scale, origin: frame.origin });
}

type VexBeam = { isCrossStaff?: boolean; postFormat(): void; getNotes(): VexNote[] };
type VexNote = VexFlowGraphicalNote['vfnote'][0] & { beam?: VexBeam; getStemY?(): number };
type VexTie = VexFlowMeasure['vfTies'][number] & { first_note?: VexNote; render_options: { y_shift: number } };

function projectStemX(note: VexNote, scale: number, restore: (() => void)[], offset = 0) {
  const stemX = note.getStemX;
  note.getStemX = function() {
    const center = this.getCenterGlyphX();
    return offset + center + (stemX.call(this) - center) * scale;
  };
  restore.push(() => { note.getStemX = stemX; });
}

function projectStemY(note: VexNote, frame: StaffFrame, restore: (() => void)[], top = 0) {
  // TAB stems start outside the strings. Their base is independent of fret positions.
  const original = note.getYs(), base = note.getStemY?.();
  const place = (ys: number[], tabY?: number) => {
    note.setYs(ys);
    note.getStem().setYBounds(tabY ?? Math.min(...ys), tabY ?? Math.max(...ys));
  };
  const project = (y: number) => staffY(frame, y) - top;
  place(original.map(project), base === undefined ? undefined : project(base));
  restore.push(() => { place(original, base); note.getStem().setExtension(note.getStemExtension()); });
}

export function prepareStaffSizes(sheet: GraphicalMusicSheet, scales: ReadonlyMap<string, number>, restore: (() => void)[]) {
  const shared = new Set<VexBeam>();
  const staves = new Map<ReturnType<VexFlowMeasure['getVFStave']>, VexFlowMeasure>();
  for (const column of sheet.MeasureList) for (const measure of column as VexFlowMeasure[]) {
    if (!measure) continue;
    staves.set(measure.getVFStave(), measure);
    const scale = measureScale(measure, scales);
    if (scale !== 1) for (const entry of measure.staffEntries) for (const voice of entry.graphicalVoiceEntries) {
      const note = voice.notes[0] as VexFlowGraphicalNote | undefined;
      const vex = note?.vfnote?.[0] as VexNote | undefined;
      if (!vex?.beam || note?.sourceNote.IsGraceNote) continue;
      if (vex.beam.isCrossStaff) shared.add(vex.beam);
      projectStemX(vex, scale, restore);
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
  // Deferred beams fit their slope after the notes reach their final staves.
  // Supply the actual head positions before VexFlow calculates stem lengths.
  for (const beam of shared) {
    const format = beam.postFormat;
    beam.postFormat = function() {
      for (const note of this.getNotes()) {
        const frame = staffFrame(staves.get(note.getStave())!, scales);
        if (frame.scale === 1) continue;
        projectStemY(note, frame, restore);
      }
      format.call(this);
    };
    restore.push(() => { beam.postFormat = format; });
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
    if (vex.beam?.isCrossStaff) keepBeamInPageSpace(note, group, frame);
  }
  for (const glyph of group.querySelectorAll<SVGGraphicsElement>('.vf-clef, .vf-keysignature, .vf-timesignature')) {
    const box = glyph.getBBox?.();
    if (box) scaleGlyphWidth(glyph, frame.scale, box.x + box.width / 2);
  }
}
