import Fraction from 'fraction.js';
import type { ChordSymbolContainer, MusicSheet, EngravingRules, OpenSheetMusicDisplay, VexFlowVoiceEntry, GraphicalStaffEntry, GraphicalMeasure, GraphicalLabel, MusicSheetDrawer, PointF2D } from 'opensheetmusicdisplay';
import type { ScoreEngravingSource } from './binding.js';

const owners = new WeakMap<ChordSymbolContainer, string>();
const labels = new WeakMap<ChordSymbolContainer, string>();
type Arrangement = 'horizontal' | 'vertical' | 'diagonal';
const arrangements = new WeakMap<ChordSymbolContainer, Arrangement>();
const stackedLabels = new WeakMap<GraphicalLabel, { arrangement: Arrangement; rules: EngravingRules }>();
interface HarmonyCalculator {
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
      const text = mark.chords.map(chord => chord.symbol).join(arrangement === 'horizontal' ? ' / ' : '\n \n');
      if (!text.trim()) continue;
      labels.set(container, text); owners.set(container, mark.id); entry.ChordContainers.push(container);
      if (mark.chords.length > 1 && arrangement !== 'horizontal') arrangements.set(container, arrangement);
    }
  }
}

export function withHarmonyLabels(library: typeof import('opensheetmusicdisplay'), run: () => void) {
  const calculate = library.ChordSymbolContainer.calculateChordText;
  const factory = library.VexFlowGraphicalSymbolFactory.prototype, create = factory.createChordSymbols;
  library.ChordSymbolContainer.calculateChordText = function(chord, ...args) { return labels.get(chord) ?? calculate(chord, ...args); };
  factory.createChordSymbols = function(source, entry, ...args) {
    create.call(this, source, entry, ...args);
    for (const chord of entry.graphicalChordContainers) {
      const arrangement = arrangements.get(chord.GetChordSymbolContainer), label = chord.GraphicalLabel;
      if (!arrangement || stackedLabels.has(label)) continue;
      const rules = entry.parentMeasure.parentSourceMeasure.Rules;
      stackedLabels.set(label, { arrangement, rules });
      const measure = label.setLabelPositionAndShapeBorders;
      label.setLabelPositionAndShapeBorders = function() {
        measure.call(this);
        const width = Math.max(...this.TextLines.map(line => line.width));
        let shift = 0;
        for (const [i, line] of this.TextLines.entries()) {
          if (arrangement === 'vertical') line.xOffset = (width - line.width) / 2;
          else { line.xOffset = shift; if (i % 2 === 0) shift += line.width + rules.ChordSymbolXSpacing; }
        }
        const extent = Math.max(...this.TextLines.map(line => line.xOffset + line.width));
        this.PositionAndShape.BorderRight += extent - width;
        this.PositionAndShape.BorderMarginRight += extent - width;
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
  const native = drawer as unknown as { drawLine(start: PointF2D, end: PointF2D, color: string, width: number): Node };
  drawer.drawLabel = function(label, layer) {
    const group = draw.call(this, label, layer), layout = stackedLabels.get(label);
    if (!group || !layout) return group;
    const box = label.PositionAndShape, height = label.Label.fontHeight, count = label.TextLines.length, rules = layout.rules;
    const alignment = label.Label.textAlignment;
    const above = alignment === library.TextAlignmentEnum.LeftBottom || alignment === library.TextAlignmentEnum.CenterBottom || alignment === library.TextAlignmentEnum.RightBottom;
    const start = box.AbsolutePosition.y - (above ? Math.ceil(height * library.unitInPixels * (.2 + count)) / library.unitInPixels : 0) + height;
    const left = box.AbsolutePosition.x + box.BorderLeft;
    for (let i = 1; i < count; i += 2) {
      const y = start + i * (height + rules.SpacingBetweenTextLines / library.unitInPixels) - height * .3;
      const width = box.BorderRight - box.BorderLeft;
      const x = left + label.TextLines[i]!.xOffset;
      const first = layout.arrangement === 'vertical' ? new library.PointF2D(left, y) : new library.PointF2D(x - rules.ChordSymbolXSpacing, y + height * .3);
      const last = layout.arrangement === 'vertical' ? new library.PointF2D(left + width, y) : new library.PointF2D(x, y - height * .3);
      group.appendChild(native.drawLine(first, last, label.ColorXML || label.Label.colorDefault || rules.DefaultColorChordSymbol, .08));
    }
    return group;
  };
  return () => { drawer.drawLabel = draw; };
}

/** Feed the measured label width to VexFlow's per-note spacing before OSMD fits measures into systems. */
export function installHarmonySpacing(engine: OpenSheetMusicDisplay, unitInPixels: number) {
  const rules = engine.EngravingRules;
  const restore: (() => void)[] = [];
  const padded = new WeakSet<GraphicalStaffEntry>();
  const seen = new Set<VexFlowVoiceEntry['vfStaveNote']>();
  const noteAt = (entry: GraphicalStaffEntry) => (entry.graphicalVoiceEntries.find(voice => !(voice as VexFlowVoiceEntry).parentVoiceEntry?.IsGrace) as VexFlowVoiceEntry | undefined)?.vfStaveNote;
  for (const column of engine.GraphicSheet.MeasureList) for (const measure of column) {
    for (const entry of measure?.staffEntries ?? []) {
      const note = noteAt(entry);
      if (!entry.graphicalChordContainers.length || !note || seen.has(note)) continue;
      seen.add(note);
      const right = Math.max(...entry.graphicalChordContainers.map(chord => chord.PositionAndShape.BorderMarginRight));
      const left = Math.min(...entry.graphicalChordContainers.map(chord => chord.PositionAndShape.BorderMarginLeft));
      padded.add(entry);
      const pixels = (right - left + rules.ChordSymbolXSpacing) * unitInPixels;
      const metrics = note.getMetrics, own = Object.hasOwn(note, 'getMetrics');
      note.getMetrics = function() { const value = metrics.call(this); return { ...value, extraRightPx: Math.max(value.extraRightPx, pixels - value.noteWidth) }; };
      restore.push(() => { if (own) note.getMetrics = metrics; else Reflect.deleteProperty(note, 'getMetrics'); });
    }
  }
  const calculator = engine.GraphicSheet.GetCalculator as unknown as HarmonyCalculator, width = calculator.calculateMeasureWidthFromStaffEntries;
  const layout = calculator.calculateMeasureXLayout;
  calculator.calculateMeasureXLayout = function(measures) {
    const multiplier = rules.VoiceSpacingMultiplierVexflow;
    // Compact note spacing can shrink below VexFlow's minimum; chord text keeps its measured size.
    if (measures.some(measure => measure?.staffEntries.some(entry => entry.graphicalChordContainers.length))) rules.VoiceSpacingMultiplierVexflow = Math.max(1, multiplier);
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

export function minimumHarmonyWidth(engine: OpenSheetMusicDisplay, unitInPixels: number): number {
  let width = 0;
  for (const column of engine.GraphicSheet.MeasureList) for (const measure of column) {
    if (!measure?.staffEntries.some(entry => entry.graphicalChordContainers.length)) continue;
    width = Math.max(width, measure.ParentStaffLine.PositionAndShape.AbsolutePosition.x + measure.beginInstructionsWidth + measure.minimumStaffEntriesWidth + measure.endInstructionsWidth + engine.EngravingRules.PageRightMargin);
  }
  return width * unitInPixels * engine.Zoom;
}
