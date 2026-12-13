import { engraveHarmonyFrame } from './harmony-frame-engraving.js';
import type { HarmonyFrame } from '../../../score/harmony-frame.js';
import Fraction from 'fraction.js';
import type { HarmonyChordView } from '../../../score/annotation-types.js';
import type { ChordSymbolContainer, MusicSheet, EngravingRules, OpenSheetMusicDisplay, VexFlowVoiceEntry, GraphicalStaffEntry, GraphicalMeasure, GraphicalChordSymbolContainer, GraphicalLabel, MusicSystem, MusicSheetDrawer, PointF2D } from 'opensheetmusicdisplay';
import type { ScoreEngravingSource } from './binding.js';

const owners = new WeakMap<ChordSymbolContainer, string>();
const frames = new WeakMap<ChordSymbolContainer, HarmonyFrame>();
const drawnFrames = new WeakMap<GraphicalLabel, { image: ReturnType<typeof engraveHarmonyFrame>; y: number; inset: number }>();
const labels = new WeakMap<ChordSymbolContainer, string>();
type Arrangement = 'horizontal' | 'vertical' | 'diagonal';
interface HarmonyCell { column: number; text: string; indent: string; separator?: true }
interface HarmonyRows { arrangement: Arrangement; rows: HarmonyCell[][]; columns: number }
interface MeasuredHarmonyRows { layout: HarmonyRows; rules: EngravingRules; offsets: number[][]; textWidth: number }
const layouts = new WeakMap<ChordSymbolContainer, HarmonyRows>();
const stackedLabels = new WeakMap<GraphicalLabel, MeasuredHarmonyRows>();

function harmonyRows(chords: HarmonyChordView[], arrangement: Arrangement): HarmonyRows {
  const groups = chords.map((chord, column) => {
    const stack = chord.stackedDegrees;
    if (!stack) return [{ column, text: chord.symbol, indent: '' }];
    return stack.degrees.map((degree, i) => ({
      column, text: (i === 0 ? stack.lead : '') + degree + (i === stack.degrees.length - 1 ? stack.end : ''), indent: i ? stack.lead : '',
    }));
  });
  const rows: HarmonyCell[][] = [];
  if (arrangement === 'horizontal') {
    for (const [column, group] of groups.entries()) {
      for (const [i, cell] of group.entries()) (rows[i] ??= []).push(cell);
      if (column < groups.length - 1) rows[0]!.push({ column, text: ' / ', indent: '', separator: true });
    }
  } else {
    for (const group of groups) {
      if (rows.length) rows.push([]);
      rows.push(...group.map(cell => [cell]));
    }
  }
  return { arrangement, rows, columns: groups.length };
}
interface HarmonyCalculator {
  calculateChordSymbolsXPositions(measure: GraphicalMeasure, index: number, system: MusicSystem): void;
  calculateMeasureXLayout(measures: GraphicalMeasure[]): number;
  calculateMeasureWidthFromStaffEntries(measures: GraphicalMeasure[], minimum: number): number;
}
export const engravedHarmonyOwner = (chord: ChordSymbolContainer) => owners.get(chord);

/** Supply MusicXML's complete symbol before OSMD measures, spaces and draws its native chord labels. */
export function installHarmonySymbols(sheet: MusicSheet, source: ScoreEngravingSource, rules: EngravingRules, library: typeof import('opensheetmusicdisplay')) {
  for (const measure of sheet.SourceMeasures) for (const column of measure.VerticalSourceStaffEntryContainers)
    for (const entry of column.StaffEntries) if (entry) entry.ChordContainers = [];
  for (const mark of source.renderIndex.annotations) {
    if (mark.kind !== 'harmony' || mark.visible === false) continue;
    const measure = sheet.SourceMeasures[mark.position.measureIndex];
    const staff = sheet.Staves.find(value => value.ParentInstrument.IdString === mark.position.partId && value.Id === (mark.position.staff ?? 1));
    if (!measure || !staff) continue;
    const at = new Fraction(mark.position.offset).div(4);
    const entry = measure.findOrCreateStaffEntry(new library.Fraction(Number(at.n), Number(at.d)), staff.idInMusicSheet, staff).staffEntry;
    const chord = mark.chords[0];
    if (chord) {
      const arrangement = mark.arrangement ?? 'vertical';
      const root = chord.root ?? { step: 'C' as const, alter: 0 };
      const pitch = new library.Pitch(library.NoteEnum[root.step], 1, library.Pitch.AccidentalFromHalfTones(root.alter));
      const container = new library.ChordSymbolContainer(pitch, library.ChordSymbolEnum.major, undefined as never, [], rules,
        mark.placement === 'below' ? 1 : 0); // OSMD's PlacementEnum is a type-only deep export.
      const layout = harmonyRows(mark.chords, arrangement);
      const text = layout.rows.map(row => row.map(cell => cell.text).join('') || ' ').join('\n');
      const frame = mark.printFrame !== false && mark.frame;
      if (!text.trim() && !frame) continue;
      if (frame) frames.set(container, frame);
      // OSMD skips whitespace-only labels during drawing. A zero-width anchor owns frame-only harmonies.
      labels.set(container, text.trim() ? text : '\u200b'); owners.set(container, mark.id); entry.ChordContainers.push(container);
      if (layout.rows.length > 1) layouts.set(container, layout);
    }
  }
}

function measureHarmonyRows(label: GraphicalLabel, measured: MeasuredHarmonyRows) {
  const { layout, rules } = measured, font = label.Label;
  const widthOf = (text: string) => text ? font.fontHeight * rules.TextMeasurer.computeTextWidthToHeightRatio(text, font.font, font.fontStyle, font.fontFamily) : 0;
  const widths = Array<number>(layout.columns).fill(0);
  for (const row of layout.rows) for (const cell of row) if (!cell.separator)
    widths[cell.column] = Math.max(widths[cell.column]!, widthOf(cell.indent) + widthOf(cell.text));
  const widest = Math.max(...widths), gap = layout.arrangement === 'horizontal' ? widthOf(' / ') : rules.ChordSymbolXSpacing;
  let left = 0;
  const starts = widths.map(width => {
    if (layout.arrangement === 'vertical') return (widest - width) / 2;
    const start = left; left += width + gap; return start;
  });
  const oldWidth = Math.max(...label.TextLines.map(line => line.width));
  measured.offsets = layout.rows.map((row, i) => {
    const offsets = row.map(cell => starts[cell.column]! + (cell.separator ? widths[cell.column]! : widthOf(cell.indent)));
    const line = label.TextLines[i]!;
    line.xOffset = offsets[0] ?? (layout.arrangement === 'diagonal' ? starts[layout.rows[i + 1]![0]!.column]! : 0);
    if (row.length) line.width = offsets.at(-1)! + widthOf(row.at(-1)!.text) - line.xOffset;
    return offsets;
  });
  measured.textWidth = Math.max(...label.TextLines.map(line => line.xOffset + line.width));
  const delta = measured.textWidth - oldWidth;
  // OSMD clamps margin getters to the current borders. Move the margin before extending its border.
  label.PositionAndShape.BorderMarginRight += delta;
  label.PositionAndShape.BorderRight += delta;
}

export function withHarmonyLabels(library: typeof import('opensheetmusicdisplay'), interactive: boolean, run: () => void) {
  const calculate = library.ChordSymbolContainer.calculateChordText;
  const factory = library.VexFlowGraphicalSymbolFactory.prototype, create = factory.createChordSymbols;
  library.ChordSymbolContainer.calculateChordText = function(chord, ...args) { return labels.get(chord) ?? calculate(chord, ...args); };
  factory.createChordSymbols = function(source, entry, ...args) {
    create.call(this, source, entry, ...args);
    for (const chord of entry.graphicalChordContainers) {
      const layout = layouts.get(chord.GetChordSymbolContainer), label = chord.GraphicalLabel;
      const frame = frames.get(chord.GetChordSymbolContainer);
      if ((!layout && !frame) || stackedLabels.has(label) || drawnFrames.has(label)) continue;
      const rules = entry.parentMeasure.parentSourceMeasure.Rules;
      const measured: MeasuredHarmonyRows | undefined = layout && { layout, rules, offsets: [], textWidth: 0 };
      const diagram = frame && { image: engraveHarmonyFrame(frame, rules.DefaultColorMusic, rules.PageBackgroundColor, interactive), y: 0, inset: 0 };
      if (measured) stackedLabels.set(label, measured);
      if (diagram) drawnFrames.set(label, diagram);
      const measure = label.setLabelPositionAndShapeBorders;
      label.setLabelPositionAndShapeBorders = function() {
        measure.call(this);
        if (measured) measureHarmonyRows(this, measured);
        if (!diagram) return;
        const box = this.PositionAndShape, { image } = diagram;
        const gap = this.Label.text === '\u200b' ? 0 : .25;
        if (chord.GetChordSymbolContainer.Placement !== 1) {
          box.BorderMarginTop -= image.height + gap; box.BorderTop -= image.height + gap; diagram.y = box.BorderTop;
        } else {
          diagram.y = box.BorderBottom + gap; box.BorderMarginBottom += image.height + gap; box.BorderBottom += image.height + gap;
        }
        const extra = Math.max(0, image.width - diagram.inset - (box.BorderRight - box.BorderLeft));
        box.BorderMarginLeft -= diagram.inset; box.BorderLeft -= diagram.inset;
        box.BorderMarginRight += extra; box.BorderRight += extra;
      };
      label.setLabelPositionAndShapeBorders(); chord.PositionAndShape.calculateBoundingBox();
    }
  };
  try { run(); }
  finally { library.ChordSymbolContainer.calculateChordText = calculate; factory.createChordSymbols = create; }
}

/** Dividers belong to the same measured native label and selectable SVG group as its chord rows. */
export function installHarmonyDividers(drawer: MusicSheetDrawer, library: typeof import('opensheetmusicdisplay')) {
  const draw = drawer.drawLabel;
  const native = drawer as unknown as { applyScreenTransformation(point: PointF2D): PointF2D; drawLine(start: PointF2D, end: PointF2D, color: string, width: number): Node };
  drawer.drawLabel = function(label, layer) {
    const group = draw.call(this, label, layer), measured = stackedLabels.get(label);
    const frame = drawnFrames.get(label);
    if (group && frame) {
      const box = label.PositionAndShape, { image } = frame;
      const origin = native.applyScreenTransformation(new library.PointF2D(box.AbsolutePosition.x + box.BorderLeft, box.AbsolutePosition.y + frame.y));
      const scale = this.calculatePixelDistance(image.scale);
      image.group.setAttribute('transform', `translate(${origin.x - image.originX * scale} ${origin.y - image.originY * scale}) scale(${scale})`);
      group.appendChild(image.group);
    }
    if (!group || !measured) return group;
    const { layout, rules, offsets } = measured;
    if (layout.arrangement === 'horizontal' && layout.columns > 1) {
      const elements = (group as SVGElement).querySelectorAll('text');
      for (const [i, row] of layout.rows.entries()) {
        if (row.length < 2) continue;
        const text = elements[i]!, origin = Number(text.getAttribute('x'));
        text.replaceChildren(...row.map((cell, j) => {
          const span = text.ownerDocument.createElementNS(text.namespaceURI!, 'tspan');
          span.setAttribute('x', String(origin + this.calculatePixelDistance(offsets[i]![j]! - offsets[i]![0]!)));
          span.textContent = cell.text; return span;
        }));
      }
    }
    const box = label.PositionAndShape, height = label.Label.fontHeight, count = label.TextLines.length;
    const alignment = label.Label.textAlignment;
    const above = alignment === library.TextAlignmentEnum.LeftBottom || alignment === library.TextAlignmentEnum.CenterBottom || alignment === library.TextAlignmentEnum.RightBottom;
    const start = box.AbsolutePosition.y - (above ? Math.ceil(height * library.unitInPixels * (.2 + count)) / library.unitInPixels : 0) + height;
    const left = box.AbsolutePosition.x + box.BorderLeft + (frame?.inset ?? 0);
    for (const [i, row] of layout.rows.entries()) {
      if (row.length) continue;
      const y = start + i * (height + rules.SpacingBetweenTextLines / library.unitInPixels) - height * .3;
      const x = left + label.TextLines[i]!.xOffset;
      const first = layout.arrangement === 'vertical' ? new library.PointF2D(left, y) : new library.PointF2D(x - rules.ChordSymbolXSpacing, y + height * .3);
      const last = layout.arrangement === 'vertical' ? new library.PointF2D(left + measured.textWidth, y) : new library.PointF2D(x, y - height * .3);
      group.appendChild(native.drawLine(first, last, label.ColorXML || label.Label.colorDefault || rules.DefaultColorChordSymbol, .08));
    }
    return group;
  };
  return () => { drawer.drawLabel = draw; };
}

function setFrameInset(chord: GraphicalChordSymbolContainer, inset: number) {
  const label = chord.GraphicalLabel, frame = drawnFrames.get(label);
  if (!frame || frame.inset === inset) return;
  frame.inset = inset;
  label.setLabelPositionAndShapeBorders();
  chord.PositionAndShape.calculateBoundingBox();
}

/** Feed the measured label width to VexFlow's per-note spacing before OSMD fits measures into systems. */
export function installSymbolSpacing(engine: OpenSheetMusicDisplay, unitInPixels: number, figures?: ReadonlyMap<GraphicalStaffEntry, {left: number; right: number}>) {
  const rules = engine.EngravingRules;
  const restore: (() => void)[] = [];
  const padded = new WeakSet<GraphicalStaffEntry>();
  const seen = new Set<VexFlowVoiceEntry['vfStaveNote']>();
  const noteAt = (entry: GraphicalStaffEntry) => (entry.graphicalVoiceEntries.find(voice => !(voice as VexFlowVoiceEntry).parentVoiceEntry?.IsGrace) as VexFlowVoiceEntry | undefined)?.vfStaveNote;
  for (const column of engine.GraphicSheet.MeasureList) for (const measure of column) {
    for (const entry of measure?.staffEntries ?? []) {
      for (const chord of entry.graphicalChordContainers) setFrameInset(chord, 0);
      const note = noteAt(entry);
      const figure = figures?.get(entry);
      if ((!entry.graphicalChordContainers.length && !figure) || !note || seen.has(note)) continue;
      seen.add(note);
      let pixels = 0;
      if (entry.graphicalChordContainers.length) {
        const right = Math.max(...entry.graphicalChordContainers.map(chord => chord.PositionAndShape.BorderMarginRight));
        const left = Math.min(...entry.graphicalChordContainers.map(chord => chord.PositionAndShape.BorderMarginLeft));
        padded.add(entry);
        pixels = (right - left + rules.ChordSymbolXSpacing) * unitInPixels;
      }
      const metrics = note.getMetrics, own = Object.hasOwn(note, 'getMetrics');
      note.getMetrics = function() {
        const value = metrics.call(this), half = value.noteWidth / 2;
        const before = figure ? (figure.left + .15) * unitInPixels - half : 0;
        const after = figure ? (figure.right + .15) * unitInPixels - half : 0;
        return { ...value, extraLeftPx: Math.max(value.extraLeftPx, before), extraRightPx: Math.max(value.extraRightPx, pixels - value.noteWidth, after) };
      };
      restore.push(() => { if (own) note.getMetrics = metrics; else Reflect.deleteProperty(note, 'getMetrics'); });
    }
  }
  const calculator = engine.GraphicSheet.GetCalculator as unknown as HarmonyCalculator, width = calculator.calculateMeasureWidthFromStaffEntries;
  const position = calculator.calculateChordSymbolsXPositions;
  calculator.calculateChordSymbolsXPositions = function(measure, index, system) {
    position.call(this, measure, index, system);
    // OSMD has assigned the staff width and beat positions. Reserve the final frame span in its skyline.
    const right = measure.ParentStaffLine.PositionAndShape.BorderRight;
    for (const entry of measure.staffEntries) for (const chord of entry.graphicalChordContainers) {
      const label = chord.GraphicalLabel, frame = drawnFrames.get(label);
      if (!frame) continue;
      const box = chord.PositionAndShape, text = label.PositionAndShape;
      const left = box.Parent.AbsolutePosition.x + box.RelativePosition.x + text.RelativePosition.x + text.BorderLeft + frame.inset;
      const inset = Math.max(0, Math.min(left, left + frame.image.width - right));
      setFrameInset(chord, inset);
    }
  };
  restore.push(() => { calculator.calculateChordSymbolsXPositions = position; });
  const layout = calculator.calculateMeasureXLayout;
  calculator.calculateMeasureXLayout = function(measures) {
    const multiplier = rules.VoiceSpacingMultiplierVexflow;
    // Compact note spacing can shrink below VexFlow's minimum; chord text keeps its measured size.
    if (measures.some(measure => measure?.staffEntries.some(entry => entry.graphicalChordContainers.length || figures?.has(entry)))) rules.VoiceSpacingMultiplierVexflow = Math.max(1, multiplier);
    try { return layout.call(this, measures); }
    finally { rules.VoiceSpacingMultiplierVexflow = multiplier; }
  };
  calculator.calculateMeasureWidthFromStaffEntries = function(measures, minimum) {
    const retained = measures.flatMap(measure => (measure?.staffEntries ?? []).filter(entry => padded.has(entry)).map(entry => ({ entry, chords: entry.graphicalChordContainers })));
    // The native note formatter already reserved these widths. Its proportional chord stretch would count them twice.
    for (const { entry } of retained) entry.graphicalChordContainers = [];
    try { return width.call(this, measures, minimum); }
    finally { for (const { entry, chords } of retained) entry.graphicalChordContainers = chords; }
  };
  restore.push(() => { calculator.calculateMeasureWidthFromStaffEntries = width; calculator.calculateMeasureXLayout = layout; });
  return () => { for (const reset of restore) reset(); };
}

export function minimumSymbolWidth(engine: OpenSheetMusicDisplay, unitInPixels: number, figures?: ReadonlyMap<GraphicalStaffEntry, unknown>): number {
  let width = 0;
  for (const column of engine.GraphicSheet.MeasureList) for (const measure of column) {
    if (!measure?.staffEntries.some(entry => entry.graphicalChordContainers.length || figures?.has(entry))) continue;
    width = Math.max(width, measure.ParentStaffLine.PositionAndShape.AbsolutePosition.x + measure.beginInstructionsWidth + measure.minimumStaffEntriesWidth + measure.endInstructionsWidth + engine.EngravingRules.PageRightMargin);
  }
  return width * unitInPixels * engine.Zoom;
}
